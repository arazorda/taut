# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 45/45 exit-gate steps green (`235.6 s` total under host load) — Final Freeze Release Baseline (Commit 88)**
> **Release Baseline:** Commit 88 (Neon `E1`–`E5` + §4, Opus Blockers 1–4 & small gap, Astra P0 #1–#5 & P1 #1–#7, `#1348` seed `447213` `{ { boom }()? }`, **`diff_matrix.ts` `1,526/1,526`** across 7 matrices with rejection parity ON & `0` silent skips, `diff_gate2_probes.ts` `1,328/1,328`, `diff_eval.ts` `425/425`, `diff_typecheck.ts` `637/637`, multi-seed `fuzz_typecheck` `48,000` checked mutants in gate + `@reviewer` `#1349` `REV88_AUDIT` `64/64` / `72k` unseen `fuzz_typecheck` **`0` unsound/`0` real falserej/`0` crashes** / `7,600` unseen `fuzz_codegen` **`0` disc**, `COMPILER_CACHE_VERSION = "tautc-phase1-c88"`) on top of Commit 87 (`d713551`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`1,051 ms` cold / `62 ms` warm) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`3,184 ms` cold `executed=6, cached=53` / `14 ms` warm `cached=59`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`2,977 ms` gate / `6,177 ms` cold) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`2,275 ms` gate / `4,238 ms` cold) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.64 MiB`** (`4,861,842 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build (first `c88` run) | `/usr/bin/time -l` (release + thin LTO, `c88`) | **`943.8 MiB`**, **`5,250 ms`** (warm gate rebuild: `286.8 MiB` / `300,679,168 B`, `855 ms`) | measured | PASS |
| Incremental build (prior `c79` obs.) | `/usr/bin/time -l` (release + thin LTO, `c79`) | **`264.3 MiB`** (`277,168,128 B`), **`372 ms`** (prior `c87` cold `950.2 MiB` / `3,209 ms`, `c86` cold `860.8 MiB` / `1,898 ms`, `c85` cold `984.5 MiB`, `c84` cold `921.9 MiB`, `c83` cold `956.0 MiB`, `c82` cold `1,065.6 MiB`, `c81` cold `1,268.3 MiB`, `c80` cold `973.1 MiB`, `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 18 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`285 ms`) | PASS `5,245/5,245` (`113 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`817 ms`) | PASS (`909 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`91 ms`) | PASS `26/26` (`149 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`142 ms`) | PASS `42/42` (`224 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `637/637` (`1,461 ms`) | PASS `637/637` (`1,664 ms`) | Full expr/pattern/region/effect checker incl. Neon `E1`–`E5` + §4 (`join_dom_unnarrowed`/`resolve_builder_elem_tys_rec` `nominal_regions`, `merge_reg_rec` fresh-`TypeId` cloning + `ty_contains_raw_array_builder`, `Decimal.mul`/`div` mix forbid + piped `DecimalBig` return + `Decimal.mul_int` named-arg/expr checks, scoped `ctx.in_map_record_cb`, strict first-class `Array.contains`, first-class `Text`/`Int`/`Float64` & `Core.{Int,Int32,Array}` constants), Opus Blockers 1–4 (`check_if_expr`/`check_match_expr` region merge, local opaque wraps, `narrow_if_either_dom`, `check_callback_2` `hint_only` reset), Astra P0 #2/#4 & P1 #2/#4–#7 (`(Array.contains)`, `TryProp` `cur_hint_only`, piped fold opaque `==`, user-mod shadowing), `#1348` seed `447213` `{ { boom }()? }`, plus all Commit 60–87 suites |
| 6 | `diff_corpus.ts` | PASS (`3,079 ms`) | PASS (`3,345 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`1,513 ms`) | PASS `558/565` + `7` allow (`1,542 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`147 ms`) | PASS `59/59` (`188 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `425/425` (`1,309 ms`) | PASS `425/425` (`1,381 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): `+22` C88 cases — piped `DecimalBig`, first-class `Text`/`Int`/`Float64` & 3-seg `Core.{Int,Int32,Array}` constants, `Opus B3` all 4 `Array.contains`, `Opus B4` `Array.fold` under `==`/`Array.get`, `Astra P0 #1` nested `Array.len`, `Astra P0 #2` `(Array.contains)` & spread, `Astra P0 #4` `TryProp` `==`, `Astra P1 #2` piped fold opaque `==`, plus all Commit 60–87 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`543 ms`) | PASS `52/52` (`624 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`735 ms`) | PASS `20/20` (`782 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `1,328/1,328` (`16,543 ms`) | PASS `1,328/1,328` (`18,030 ms`) | Gate #2/#3 + Commit 60–88 regressions: Section BY (`+39`: `Neon E3a` piped `DecimalBig`, §4 first-class `Core.*` & constants, `Opus B3`/`B4` + small gap `Array.get`, `Astra P0 #1`/`P0 #2`/`P0 #4`/`P0 #5`/`P1 #2`), plus Section BX `c1315/*`, Section BW `c1288/*`, and all Commit 60–86 suites |
| 13 | `diff_matrix.ts` | PASS `1,526/1,526` (`0` fail, `1,035 ms`) | PASS `1,526/1,526` (`0` fail, `1,089 ms`) | Permanent **7-matrix** parity suite (rejection parity **ON**, `0` silent skips): M1 ctx×shape **`1,084`** (incl. `32` rej), M2 opaque **`162`** (incl. `30` rej), M3 `ArrayBuilder` **`59`**, M4 `b.len`/`b.push`/`Opus R1`/`R2`/`R4`/`R5`/2-field **`44`**, M5 `==`/`!=` equality narrowing **`68`**, M6 C87/C88 runtime matrix **`89`** (incl. `1` rej), M7 opaque-wrapped & escape builders **`20`** |
| 14 | `fuzz_typecheck.ts --mutants 12000` (3 seeds in gate) | PASS `4174196`: `24,500` mut (`29,985 ms`); `860001`: `24,092` mut (`29,526 ms`) — `0` uns/`0` fr/`0` cr | PASS `4174196`: `24,500` mut (`30,784 ms`); `5550123`: `24,374` mut (`30,699 ms`) — `0` uns/`0` fr/`0` cr | Multi-seed token-level differential typechecker fuzzer (**`48,000` checked / `97,466` generated** across 4 gate runs, `72,966` unique generated; plus `#1349` **`72,000` unseen mutants** across 6 seeds: `0` unsound/`0` real falserej/`0` crashes — `264575` & `987123` hit only intentional `@version(n)` 0-arg `InvalidSchema`) |
| 15 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`4,603 ms`) | PASS `500/500`, `0` skip, `0` disc (`4,609 ms`) | **48-family** 3-way generator with `--runtime-check-specs` (`#1349` **`7,600` unseen programs**, `8/8` runs `0` disc) |
| 16 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `450/450`, `0` disc (`3,788 ms`) | PASS `450/450`, `0` disc (`3,923 ms`) | Default-mode (without `--runtime-check-specs`) **48-family** 3-way generator (`#1349` `901`/`902`/`901`/`896`, `0` disc) |
| 17 | `diff_cache.ts` | PASS `26/26` (`661 ms`, warm `1 ms` / `4.12 ms` wall, body `3 ms` / `5.77 ms` wall) | PASS `26/26` (`748 ms`, warm `1 ms` / `4.31 ms` wall, body `3 ms` / `6.11 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c88"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 18 | `diff_audit_cli.ts` | PASS `15/15` (`153 ms`) | PASS `15/15` (`197 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `4.12 ms` wall (Bun) · `1 ms` / `4.31 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`3 ms` compiler / `5.77 ms` wall (Bun) · `3 ms` / `6.11 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `371.9 ns / 312.0 ns` | **`1.19x`** (`1.192`) | `306.2 ns / 227.1 ns` | **`1.35x`** (`1.348`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `56.3 ns / 28.7 ns` | **`1.96x`** (`1.964`) | `91.1 ns / 58.0 ns` | **`1.57x`** (`1.570`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `2,133.2 ns / 1,751.6 ns` | **`1.22x`** (`1.218`) | `3,181.8 ns / 2,516.7 ns` | **`1.26x`** (`1.264`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `15.1 ns / 8.2 ns` | **`1.85x`** (`1.852`) | `14.1 ns / 9.7 ns` | **`1.46x`** (`1.459`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `4.4 ns / 3.9 ns` | **`1.13x`** (`1.133`) | `5.7 ns / 3.0 ns` | **`1.89x`** (`1.893`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `67.6 ns / 48.6 ns` | **`1.39x`** (`1.390`) | `91.0 ns / 47.7 ns` | **`1.91x`** (`1.910`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.96x` on JSC `inventory-facade` and `1.91x` on V8 `invoice-internal`). *(Note: earlier first C88 run under heavy Spotlight/Chrome CPU contention — load avg `5.3`–`6.9` — hit transient `2.17x` on V8 `inventory-internal`; standalone `bench_js_v1.ts` passed `12/12` and this full `45/45` gate run passed `12/12` at `1.89x`.)*

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.64 MiB` / `4,861,842 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `637/637`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow, `diff_matrix` **`1,526/1,526`** w/ rejection parity ON & M6 `89`, M7 `20`, multi-seed `fuzz_typecheck` **`48,000` checked / `97,466` generated** `0` uns/`0` fr/`0` cr in gate + `#1349` **`72,000`** unseen): Neon `E1`–`E5` + §4, Opus Blockers 1–4, Astra P0 #2/#4 & P1 #2/#4–#7, `#1348` seed `447213` `{ { boom }()? }`.
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `425/425` (incl. `nativeOnly` L1 checks + `1` stack check), `diff_matrix.ts` **`1,526/1,526`** + Neon §4 first-class builtins & 3-seg `Core.*` constants, Opus Blockers 3–4, Astra P0 #1/#2/#4/#5/P1 #2, and **48-family** 3-way fuzzer `500/500` specs + `450/450` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `1,328/1,328`, `diff_matrix.ts` **`1,526/1,526`**, **48-family** `fuzz_codegen` `500/500` specs + `450/450` default-mode `--no-specs` (`#1349` `8/8` unseen seeds, `7,600` programs, `0` disc), and `bench_js_v1` `12/12 <= 2.00x`: Section BY (`+39`), Neon §4 first-class builtins & `Core.*` constants, `Opus B3`/`B4` + small gap `Array.get`, `Astra P0 #1`/`P0 #5`, and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c88"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `4.12–4.31 ms` wall) and `< 50 ms` body-only rebuild (`3 ms` / `5.77–6.11 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [x] **45/45 master Phase 1 exit gate green** on Commit 88 (`235.6 s` under load), with `BLOOD_ISSUES.md` fully triaged (`BI-001`–`BI-006`) and `@reviewer` `#1349` freeze audit cleared (`0` discrepancies across `REV88_AUDIT` `64/64`, `diff_matrix` `1,526/1,526` w/ rejection parity ON, `72k` unseen `fuzz_typecheck` `0` unsound/`0` real falserej/`0` crashes, and `7,600` unseen `fuzz_codegen` `0` disc).

---

## 5. Commit 88 Closure Summary (Neon `E1`–`E5` + §4, Opus Blockers 1–4, Astra P0 #1–#5 & P1 #1–#7, Reviewer `#1349`)

- **Neon `E1`–`E5` + §4:** `E1` `join_dom_unnarrowed` & `resolve_builder_elem_tys_rec` preserve merged `nominal_regions` on rebuild (`ExploitA1` rejects `TypeMismatch`); `E2` `merge_reg_rec` clones nominal `Struct`/`Adt`/`Opaque`/`Error` into fresh `TypeId` (no in-place `expected` mutation) + `ty_contains_raw_array_builder` (`ExploitB1`, `OF`/`OT`/`ORec` escapes reject; local non-escaping `OT`/`ORec`/`C1P` accept); `E3a`/`E3b` direct & piped `Decimal.mul`/`div` forbid mixing `Decimal53`/`DecimalBig`, piped `DecimalBig` returns `DecimalBig`, `Decimal.mul_int` rejects named args and checks `Array.get`/`Pipe`/`Block`/`If`/`Match`/`TryCatch`/`TryProp`; `E4` `ctx.in_map_record_cb` saved/reset in `check_call_expr_ex`, `check_binary_expr`, and `check_block_expr` non-tail statements; `E5` strict first-class `Array.contains` (`type_eq_strict(elem, t1)`, `er == TY_BOOL`, `Eq` trait); §4 first-class `(Text | Core.Text).{utf16_len,utf8_byte_len,scalar_count,compare_scalar,compare_utf16}`, `(Int | Core.Int).{div_euclid,rem_euclid}`, `(Float64 | Core.Float64).total_cmp` and `Core.{Int,Int32}.{MIN,MAX}` / `Core.Array.MAX_LEN` across all 3 packages (incl. 3-seg `CoreExpr.Path` in `eval.blood`).
- **Opus Blockers 1–4 & Small Gap:** Blocker 1 `check_if_expr` (all 4 sites) & `check_match_expr` merge arm regions via `merge_regions_into_expected`; Blocker 2 valid local opaque wraps (`CB`, `Array(SB)`, `(SB, Int)`, `OT`, `ORec`) verified in Matrix 7; Blocker 3 `narrow_if_either_dom` + deferred `Array.contains` eval (`taut_interp` & `taut_js`) closing all 4 `Array.contains` probes; Blocker 4 `check_callback_2` clears `ctx.hint_only`, `eval_hof` (`fold`) clears `in_generic_arg_hint` during `step` and honors narrower static `init`; JS small gap `ExprKind.Array` sets `arr_ho` / skips CBV when any element is `expr_is_hint_only` (`Array.get([{ a: q, b: S(q+q) }, { a: q+q, b: N }], 0)` -> `OK`).
- **Astra P0 #1–#5 & P1 #1–#7:** P0 #1 nested first-class `Array.*` eta-wrapper prioritizes `expr_recorded_expected` (`taut_interp` & `taut_js`); P0 #2 `(Array.contains)` skips direct narrowing & record-spread `Array.contains` returns `1`; P0 #4 `ExprKind.TryProp` preserves `cur_hint_only`; P0 #5 / P1 #7 `is_user_mod_prefix_js` / `is_user_mod_sym_js` + `check_builtin_call` / `eval.blood` prevent stdlib shadowing of user-defined `Array`/`Int`/`Text`/`Decimal`/`Float64`; P1 #1 scoped `in_map_record_cb`; P1 #2 piped `Array.fold` `init` opaque `P -> Int` (`({ x: n }) == (... init: { x: p })`); P1 #4–#6 `Decimal.mul_int` & `Array.contains` labeled-arg parity.
- **Reviewer `#1349` Audit & Seed `447213` Fix (`#1348`):** Fixed `make_fn_type_from_info` (`collect_rigid_var_ids_rec`) so un-`where`-bounded return-only rigid `TypeVar`s instantiate with fresh infer vars (`{ { boom }()? }`). Final audit: `REV88_AUDIT` **`64/64`**, `72,000` unseen `fuzz_typecheck` **`0` unsound/`0` real falserej/`0` crashes**, `7,600` unseen `fuzz_codegen` **`0` disc**.
- **Expanded Gate Suites (`45/45` steps):** `diff_typecheck.ts` `599 -> 637`, `diff_eval.ts` `403 -> 425`, `diff_gate2_probes.ts` `1,289 -> 1,328` (Section BY), `diff_matrix.ts` `1,478 -> 1,526` (M6 `55 -> 89`, M7 `6 -> 20`, rejection parity ON, `0` silent skips).
- **Cache Bump:** `COMPILER_CACHE_VERSION` bumped `"tautc-phase1-c87"` -> `"tautc-phase1-c88"`.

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
