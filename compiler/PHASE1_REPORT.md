# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 39/39 exit-gate steps green (`81.3 s` total) — Ready for Final 3-Model Freeze Confirmation (Commit 79)**
> **Release Baseline:** Commit 79 (Opus 5.6 High `fa50fd9` `B24a`/`B24b`/struct-lit/`g1`/`Array((D, a))`, Astra 6.3 XHigh `#1`–`#11`, Neon XHigh `C78-1`–`C78-6`, `COMPILER_CACHE_VERSION = "tautc-phase1-c79"`, Reviewer `#1077` PASS zero bugs) on top of Commit 78 (`fa50fd9`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`469 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`1,964 ms`, `executed=3, cached=56`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`5,350 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`3,953 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.35 MiB`** (`4,564,513 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Incremental build (gate run) | `/usr/bin/time -l` (release + thin LTO) | **`264.3 MiB`** (`277,168,128 B`), **`372 ms`** | measured | PASS |
| Cold build (Commit 72 obs.) | full release rebuild + thin LTO (`c72`) | **`~1,010 MiB`** peak RSS (vs `~256 MiB` incremental; prior c61 baseline `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 16 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`298 ms`) | PASS `5,245/5,245` (`76 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`487 ms`) | PASS (`514 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`60 ms`) | PASS `26/26` (`102 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`93 ms`) | PASS `42/42` (`154 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `389/389` (`531 ms`) | PASS `389/389` (`600 ms`) | Full expr/pattern/region/effect checker incl. Opus `g1` generic concrete-param `hint_only` & nested `(D, a)` (`Array`/`Struct`), Astra `#5` (concrete ADT payload OOB reject), `#6` (record-shape hint preservation), `#7` (`fn_slot_compatible_memo`, depth-18 3-field record DAG), `#11` (`FloatLit` `FiniteFloat` cmp literal), Neon `C78-4.1` (`call_hint_only` nested generic calls), `C78-5` (`unnarrow_hint_rec` stops at `Opaque`), `C78-6a` (restrict `prior_x` widening to direct `Fn`/`Lambda`), `C78-6b` (unannotated `>53`-bit contract decimals), plus all Commit 60–78 suites |
| 6 | `diff_corpus.ts` | PASS (`1,868 ms`) | PASS (`1,887 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`840 ms`) | PASS `558/565` + `7` allow (`899 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`88 ms`) | PASS `59/59` (`127 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `266/266` (`578 ms`) | PASS `266/266` (`623 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): `callee_is_generic` (`pending_callee_is_generic`, 65-param generic fn), cycle-safe iterative `ty_has_narrowed_domain` (depth-15/20 closure return) & `ty_has_typevar`, memoized `unnarrow_domains_ty_memo` (depth-14 4-tuple DAG, `Array^16(D)`), `DecimalBig` `.min`/`.max`/`.zero` (`Astra #10`), contract-mode `narrow_closure_call_ret` & HOF callback narrowing (`C78-2`), plus all Commit 60–78 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`401 ms`) | PASS `52/52` (`465 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`558 ms`) | PASS `20/20` (`617 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `759/759` (`9,233 ms`) | PASS `759/759` (`9,384 ms`) | Gate #2/#3 + Commit 60–79 regressions: Section BB `c1054/*` (`B24a`/`B24b`/`StructLit` trap order + `g1`), Section BC `c1060/*` (Astra `#1` `maybe_wrap_hof_cb_js`, `#3`, `#9` `Array^8`/`Array^16`), Section BD `c1069/*` (`C78-2` contract-mode closure & `sum_by`/`prefix_sum_by` narrowing + `C78-3e..3g` `StructLit` spread/reord/try-spill), Section BE `c1074/*` (`C78-4.1`, `C78-5`, `Astra #10`/`#11`), plus all Commit 60–78 suites |
| 13 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,625 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,710 ms`) | **37-family** 3-way generator with `--runtime-check-specs` (expanded `case 35` to 10 shapes & `case 32` to 7 shapes incl. `Array.map([n], g)` & `requires g(1) > 0`; also verified `seed 1054`/`1060`/`1069`/`1074` `500/500`, `0` disc) |
| 14 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `434/434`, `0` disc (`2,290 ms`) | PASS `434/434`, `0` disc (`2,259 ms`) | Default-mode (without `--runtime-check-specs`) **37-family** 3-way generator (`seed 1069` `454/454`, `seed 1074` `438/438`, `0` disc) |
| 15 | `diff_cache.ts` | PASS `26/26` (`457 ms`, warm `1 ms` / `2.74 ms` wall, body `2 ms` / `4.54 ms` wall) | PASS `26/26` (`546 ms`, warm `1 ms` / `2.84 ms` wall, body `2 ms` / `4.31 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c79"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 16 | `diff_audit_cli.ts` | PASS `15/15` (`96 ms`) | PASS `15/15` (`144 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.74 ms` wall (Bun) · `1 ms` / `2.84 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`2 ms` compiler / `4.54 ms` wall (Bun) · `2 ms` / `4.31 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `312.8 ns / 263.5 ns` | **`1.19x`** (`1.187`) | `284.6 ns / 213.6 ns` | **`1.33x`** (`1.333`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `46.5 ns / 24.7 ns` | **`1.88x`** (`1.883`) | `86.4 ns / 54.8 ns` | **`1.58x`** (`1.577`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,836.0 ns / 1,507.3 ns` | **`1.22x`** (`1.218`) | `3,035.3 ns / 2,330.4 ns` | **`1.30x`** (`1.303`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.0 ns / 6.3 ns` | **`1.91x`** (`1.905`) | `12.9 ns / 8.9 ns` | **`1.44x`** (`1.441`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.8 ns / 3.0 ns` | **`1.25x`** (`1.249`) | `5.5 ns / 2.9 ns` | **`1.90x`** (`1.897`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `61.9 ns / 51.1 ns` | **`1.21x`** (`1.212`) | `86.2 ns / 45.0 ns` | **`1.92x`** (`1.917`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.91x` on JSC `ledger-internal` and `1.92x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.35 MiB` / `4,564,513 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `389/389`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow): resolved `expr_types`, `TypeEnv.call_inst_params` single source of truth, Opus `g1` generic concrete-param `hint_only` & nested `(D, a)`, Astra `#5` (concrete ADT payload OOB reject), `#6` (record-shape hint preservation), `#7` (`fn_slot_compatible_memo`, depth-18 record DAG), `#11` (`FloatLit` `FiniteFloat` cmp literal), Neon `C78-4.1` (`call_hint_only` nested generic calls), `C78-5` (`unnarrow_hint_rec` stops at `Opaque`), `C78-6a` (direct `Fn`/`Lambda` widening), `C78-6b` (unannotated `>53`-bit contract decimals), DAG-memoized `ty_has_unnarrowed_dom`, and `200,000`-mutant fuzz gate (`0` unsound, `0` crashes in Commit 52).
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `266/266` (incl. `nativeOnly` L1 checks + `1` stack check) + `callee_is_generic` (65-param generic fn), cycle-safe iterative `ty_has_narrowed_domain` & `ty_has_typevar`, memoized `unnarrow_domains_ty_memo` (`Array^16(D)`, depth-14 4-tuple DAG), `DecimalBig` `.min`/`.max`/`.zero`, contract-mode `narrow_closure_call_ret` & HOF callback narrowing (`C78-2`), and **37-family** 3-way fuzzer `500/500` specs + `434/434` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `759/759`, **37-family** `fuzz_codegen` `500/500` specs + `434/434` default-mode `--no-specs`, and `bench_js_v1` `12/12 <= 2.00x`: `B24a`/`B24b`/`StructLit` trap order, `maybe_wrap_hof_cb_js` (exec & contract mode, `C78-2`), cycle-safe memoized depth-limit removal (`Astra #9`), `C78-3e..3g` `StructLit` spread/reord/try-spill, and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c79"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.74–2.84 ms` wall) and `< 50 ms` body-only rebuild (`2 ms` / `4.31–4.54 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [ ] External Final 3-Model Freeze Confirmation (Neon XHigh + Opus 5.6 High + Astra 6.3 XHigh) on Commit 79 (all Commit 78 findings closed & locked in `diff_typecheck.ts` `389/389`, `diff_eval.ts` `266/266`, `diff_gate2_probes.ts` `759/759`, `diff_js_boundary.ts` `20/20`, 37-family `fuzz_codegen.ts` `500/500` specs + `434/434` default-mode `--no-specs`, `diff_cache.ts` `26/26`, `diff_audit_cli.ts` `15/15`, `diff_l1_trust.ts` `59/59`; awaiting Commit 79 review verdicts).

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
