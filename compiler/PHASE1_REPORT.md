# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 45/45 exit-gate steps green (`170.2 s` total) — Final Freeze Release Baseline (Commit 89)**
> **Release Baseline:** Commit 89 (`merge_regions_into_expected`, `record_builder_push_elem` / `propagate_sink_regions_to_builders` / `check_callback_sink_arg`, fresh-cloning `join_dom_rec`/`substitute_rec`/`resolve_infer_deep_memo`/`replace_implicit_builder_reg_rec`, `try`/`catch` opaque conversions, parenthesized `(Array.contains)` directional/eager/contract-spread parity, `(Array.try_map)` `UnknownField`, `Array.contains` opaque equality parity, user-defined module precedence across all 3 packages, `MathInt` `Int.{div_euclid,rem_euclid}` in contracts, `narrow_acc_merge`, `Decimal.{mul_int,mul,div}` / `DecimalBig` scale `>= 1`, `where` bounds on first-class refs, `(Int.div_euclid)`, `fail E(7)` `TypeMismatch`, **`diff_matrix.ts` `1,558/1,558`** across 7 matrices with explicit `-ok`/`-bad` assertions & rejection parity ON, `diff_gate2_probes.ts` `1,328/1,328`, `diff_eval.ts` `447/447`, `diff_typecheck.ts` `678/678`, multi-seed `fuzz_typecheck` `48,000` checked mutants in gate + `@reviewer` `#1385` `rev89_audit` `55/55` / `REV89_R3` `36/36` / `84k` unseen `fuzz_typecheck` **`0/0/0`** / `11,419` unseen `fuzz_codegen` **`0` disc**, `COMPILER_CACHE_VERSION = "tautc-phase1-c89"`) on top of Commit 88 (`5efc7e4`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`1,042 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`2,906 ms`, `executed=6, cached=53`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`6,287 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`4,449 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.67 MiB`** (`4,894,882 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build (gate run) | `/usr/bin/time -l` (release + thin LTO, `c89`) | **`992.3 MiB`** (`1,040,515,072 B`), **`4,659 ms`** | measured | PASS |
| Incremental build (prior `c79` obs.) | `/usr/bin/time -l` (release + thin LTO, `c79`) | **`264.3 MiB`** (`277,168,128 B`), **`372 ms`** (prior `c88` cold `943.8 MiB` / `5,250 ms`, warm `286.8 MiB` / `855 ms`, `c87` cold `950.2 MiB` / `3,209 ms`, `c86` cold `860.8 MiB` / `1,898 ms`, `c85` cold `984.5 MiB`, `c84` cold `921.9 MiB`, `c83` cold `956.0 MiB`, `c82` cold `1,065.6 MiB`, `c81` cold `1,268.3 MiB`, `c80` cold `973.1 MiB`, `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 18 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`316 ms`) | PASS `5,245/5,245` (`83 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`532 ms`) | PASS (`543 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`62 ms`) | PASS `26/26` (`105 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`95 ms`) | PASS `42/42` (`160 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `678/678` (`982 ms`) | PASS `678/678` (`1,031 ms`) | Full expr/pattern/region/effect checker incl. Commit 89 closures: `merge_regions_into_expected`, `record_builder_push_elem`, `propagate_sink_regions_to_builders` (`#1381`), `check_callback_sink_arg` across all `Core.Array` HOFs (`#1384`), fresh-cloning `join_dom_rec`/`substitute_rec`/`resolve_infer_deep_memo`/`replace_implicit_builder_reg_rec`, `(Array.try_map)` `UnknownField`, `Decimal.{mul_int,mul,div}` labels/`Pipe` + `DecimalBig` `to: 39`, bare `ExprKind.Field` user-mod precedence, `fail E(7)` `TypeMismatch`, `Astra P0.4` opaque/base `Array.contains`, plus all Commit 60–88 suites |
| 6 | `diff_corpus.ts` | PASS (`1,945 ms`) | PASS (`1,989 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`888 ms`) | PASS `558/565` + `7` allow (`952 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`92 ms`) | PASS `59/59` (`133 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `447/447` (`866 ms`) | PASS `447/447` (`926 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): `+22` C89 cases incl. `Astra P0.3`/`P0.4`/`P0.5` (`requires` first-class `Int.{div_euclid,rem_euclid}`), contract-mode `(Array.contains)` record-spread & `req_par_tup_div0` (`#1379`), plus all Commit 60–88 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`414 ms`) | PASS `52/52` (`488 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`594 ms`) | PASS `20/20` (`635 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `1,328/1,328` (`12,689 ms`) | PASS `1,328/1,328` (`12,884 ms`) | Gate #2/#3 + Commit 60–89 regressions: Section BY (`+39`), Section BX `c1315/*`, Section BW `c1288/*`, and all Commit 60–86 suites |
| 13 | `diff_matrix.ts` | PASS `1,558/1,558` (`0` fail, `726 ms`) | PASS `1,558/1,558` (`0` fail, `788 ms`) | Permanent **7-matrix** parity suite (explicit `-ok`/`-bad` assertions in M3 & M7, rejection parity **ON**, `0` silent skips): M1 ctx×shape **`1,084`** (incl. `32` rej), M2 opaque **`170`** (incl. `30` rej & `m2/try/*`), M3 `ArrayBuilder` **`59`**, M4 `b.len`/`b.push`/`Opus R1`/`R2`/`R4`/`R5`/2-field **`44`**, M5 `==`/`!=` equality narrowing **`68`**, M6 C87/C88 runtime matrix **`89`** (incl. `1` rej), M7 opaque-wrapped & escape builders **`44`** (incl. `f1`/`f2`/`astra-p0-1`) |
| 14 | `fuzz_typecheck.ts --mutants 12000` (3 seeds in gate) | PASS `4174196`: `24,500` mut (`17,493 ms`); `860001`: `24,092` mut (`17,386 ms`) — `0` uns/`0` fr/`0` cr | PASS `4174196`: `24,500` mut (`17,506 ms`); `5550123`: `24,374` mut (`17,384 ms`) — `0` uns/`0` fr/`0` cr | Multi-seed token-level differential typechecker fuzzer (**`48,000` checked / `97,466` generated** across 4 gate runs, `72,966` unique generated; plus `#1385` **`84,000` unseen mutants** across 7 seeds: `0/0/0`) |
| 15 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,766 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,848 ms`) | **48-family** 3-way generator with `--runtime-check-specs` (`#1385` **`11,419` unseen programs**, `0` skipped / `0` disc) |
| 16 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `450/450`, `0` disc (`2,497 ms`) | PASS `450/450`, `0` disc (`2,545 ms`) | Default-mode (without `--runtime-check-specs`) **48-family** 3-way generator (`#1385` `0` disc) |
| 17 | `diff_cache.ts` | PASS `26/26` (`480 ms`, warm `1 ms` / `2.89 ms` wall, body `2 ms` / `4.50 ms` wall) | PASS `26/26` (`571 ms`, warm `1 ms` / `2.94 ms` wall, body `3 ms` / `4.78 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c89"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 18 | `diff_audit_cli.ts` | PASS `15/15` (`99 ms`) | PASS `15/15` (`148 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.89 ms` wall (Bun) · `1 ms` / `2.94 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`2 ms` compiler / `4.50 ms` wall (Bun) · `3 ms` / `4.78 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `322.8 ns / 270.2 ns` | **`1.20x`** (`1.195`) | `286.4 ns / 211.7 ns` | **`1.35x`** (`1.353`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `46.4 ns / 24.8 ns` | **`1.87x`** (`1.873`) | `85.6 ns / 54.6 ns` | **`1.57x`** (`1.568`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,875.6 ns / 1,546.7 ns` | **`1.21x`** (`1.213`) | `3,030.3 ns / 2,353.8 ns` | **`1.29x`** (`1.287`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.3 ns / 6.4 ns` | **`1.92x`** (`1.923`) | `13.0 ns / 9.0 ns` | **`1.45x`** (`1.445`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.9 ns / 3.0 ns` | **`1.27x`** (`1.271`) | `5.6 ns / 2.9 ns` | **`1.90x`** (`1.902`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `63.5 ns / 64.4 ns` | **`0.98x`** (`0.985`) | `85.8 ns / 45.4 ns` | **`1.89x`** (`1.891`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.92x` on JSC `ledger-internal` and `1.90x` on V8 `inventory-internal`; JSC `invoice-internal` `0.98x`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.67 MiB` / `4,894,882 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `678/678`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow, `diff_matrix` **`1,558/1,558`** w/ explicit `-ok`/`-bad` assertions & rejection parity ON, M7 `44`, multi-seed `fuzz_typecheck` **`48,000` checked / `97,466` generated** `0` uns/`0` fr/`0` cr in gate + `#1385` **`84,000`** unseen): `merge_regions_into_expected`, `record_builder_push_elem`, `propagate_sink_regions_to_builders`, `check_callback_sink_arg`, fresh-cloning `join_dom_rec`/`substitute_rec`/`resolve_infer_deep_memo`/`replace_implicit_builder_reg_rec`, `(Array.try_map)` `UnknownField`, `Decimal.{mul_int,mul,div}` labels/`Pipe` + `DecimalBig` `to: 39`, `where` bounds on first-class refs, `(Int.div_euclid)`, `fail E(7)` `TypeMismatch`.
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `447/447` (incl. `nativeOnly` L1 checks + `1` stack check), `diff_matrix.ts` **`1,558/1,558`** + `Astra P0.3`/`P0.4`/`P0.5`, contract-mode `(Array.contains)` record-spread & `req_par_tup_div0`, `MathInt` `Int.{div_euclid,rem_euclid}` in contracts, user-mod precedence, and **48-family** 3-way fuzzer `500/500` specs + `450/450` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `1,328/1,328`, `diff_matrix.ts` **`1,558/1,558`**, **48-family** `fuzz_codegen` `500/500` specs + `450/450` default-mode `--no-specs` (`#1385` `11,419` unseen programs, `0` disc), and `bench_js_v1` `12/12 <= 2.00x`: eager `(Array.contains)` & contract-mode `req_par_tup_div0`/`P0.3` spread, `P0.4` opaque equality, `P0.2`/`P0.5` user-mod guards (`emit_array_fold*`, `expr_i64_bounds`), `MathInt` `Int.{div_euclid,rem_euclid}`, and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c89"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.89–2.94 ms` wall) and `< 50 ms` body-only rebuild (`2–3 ms` / `4.50–4.78 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [x] **45/45 master Phase 1 exit gate green** on Commit 89 (`170.2 s`), with `BLOOD_ISSUES.md` fully triaged (`BI-001`–`BI-006`) and `@reviewer` `#1385` freeze audit approved (`0` discrepancies across `rev89_audit` `55/55`, `REV89_R3` `36/36`, `diff_matrix` `1,558/1,558` w/ explicit `-ok`/`-bad` assertions & rejection parity ON, `84k` unseen `fuzz_typecheck` `0/0/0`, and `11,419` unseen `fuzz_codegen` `0` disc).

---

## 5. Commit 89 Closure Summary (Opus, Neon, Astra & `@reviewer` `#1385` Approval)

- **Regions, Opaque Wrap/Unwrap & Fresh Cloning:** `merge_regions_into_expected` applied across all expression forms; `record_builder_push_elem` + `propagate_sink_regions_to_builders` (`#1381`, closing piped/parenthesized/first-class `b.push` `A2` escapes) + `check_callback_sink_arg` (`#1384`, closing `Core.Array` HOF callback-value `A2` escapes across `map`/`try_map`/`all`/`count_by`/`sum_by`/`prefix_sum_by`/`fold`); fresh-cloning `join_dom_rec`, `substitute_rec`, `resolve_infer_deep_memo`, and `replace_implicit_builder_reg_rec` without in-place poisoning; `try`/`catch` opaque conversions (`m2/try/*`).
- **`Array.contains` & `(Array.try_map)` Parity:** Parenthesized `(Array.contains)` directional narrowing + eager JS/interp lowering (`#1367`/`#1374`) + contract-mode record-spread & `req_par_tup_div0` parity (`#1379`, `P0.3`); `Array.contains` opaque equality parity (`P0.4`, `coerce_contains_val` & `is_opaque_unwrapped_mismatch` across `taut_interp` & `taut_js`, matching Phase 0A across all 10 same-module + cross-module probes); `(Array.try_map)` / `(Core.Array.try_map)` rejected with `UnknownField` matching Phase 0A (`#1383`/`#1384`).
- **User-Module Precedence, Contracts & Numerics:** User-defined module precedence across `taut_typecheck` (incl. bare `ExprKind.Field` pipe arm), `taut_interp`, and `taut_js` (`P0.2` guarding `emit_array_fold_with_inv_stmt`, `emit_array_fold_stmt`, and `expr_i64_bounds`); `MathInt` `Int.{div_euclid,rem_euclid}` in contracts (`P0.5`); `narrow_acc_merge` for `Array.fold` under `==`; `Decimal.mul_int` (`is_decimal_mul_int_forbidden_dom_expr`), direct/piped `Decimal.{mul,div}` label checks, and `DecimalBig` scale `>= 1` (`to: 39` accepted); `where` bounds on first-class refs; `(Int.div_euclid)` positional call; `fail E(7)` `TypeMismatch`.
- **Expanded Gate Suites (`45/45` steps):** `diff_typecheck.ts` `637 -> 678`, `diff_eval.ts` `425 -> 447`, `diff_matrix.ts` `1,526 -> 1,558` (explicit `-ok`/`-bad` assertions added to M3 & M7; M2 `166 -> 170`, M7 `20 -> 44` incl. `f1`/`f2`/`astra-p0-1`).
- **Reviewer `#1385` Approval:** `rev89_audit.ts` **`55/55`**, `REV89_R3` **`36/36`** (`0` diffs), **`84,000`** unseen `fuzz_typecheck` **`0/0/0`**, **`11,419`** unseen `fuzz_codegen` **`0` disc**.
- **Cache Bump:** `COMPILER_CACHE_VERSION` bumped `"tautc-phase1-c88"` -> `"tautc-phase1-c89"`.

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
