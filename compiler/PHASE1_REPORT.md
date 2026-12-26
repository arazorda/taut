# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 45/45 exit-gate steps green (`170.3 s` total) — Final Freeze Release Baseline (Commit 93)**
> **Release Baseline:** Commit 93 (wrapped `in_eq_rhs` pass-through + LHS domain gating, `in_contains_arg` structural save/reset, `_COpMis(num, v)` self-eq, scalar invariant fold on `==` RHS, `requires id(v: p) == p`, `pick` invariant/domain coercion, zero double-eval + chained/get/contains/reverse `op_mut` arrays, compositional `try_emit_contains_op_generic_call_js` + `TryCatch` + `Struct`/`Adt` compound generic returns, `callee_returns_compound_typevar` fixing `V(q + q)`/`id([id(p)])`, non-literal `(Array.slice)(xs, ...)`, mixed-domain LHS fold & `c90-neon-b3-rec-fold-req`, `is_callee_fallible_js` `lookup_let_info` + `DECL_KIND_LET` `expr_types`, `check_partial_ret_subst_assign` `Adt`/`Struct`/pipe LHS, `hint_only` spread override parity, **`diff_matrix.ts` `1,789/1,789`** across 7 matrices, **50-family `fuzz_codegen`**, `diff_gate2_probes.ts` `1,328/1,328`, `diff_eval.ts` `651/651`, `diff_typecheck.ts` `740/740`, `@reviewer` `#1488` approved first-try, `COMPILER_CACHE_VERSION = "tautc-phase1-c93"`) on top of Commit 92 (`b255cc4`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`333 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`1,204 ms`, `executed=3, cached=56`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`6,525 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`4,048 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.89 MiB`** (`5,126,130 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build (gate run) | `/usr/bin/time -l` (release + thin LTO, `c93`) | **`1,534.0 MiB`** (`1,608,482,816 B`), **`5,605 ms`** | measured | PASS |
| Incremental build (prior `c79` obs.) | `/usr/bin/time -l` (release + thin LTO, `c79`) | **`264.3 MiB`** (`277,168,128 B`), **`372 ms`** (prior `c92` cold `1,526.3 MiB` / `5,715 ms`, `c91` cold `1,509.2 MiB` / `5,898 ms`, `c90` cold `1,490.3 MiB` / `6,005 ms`, `c89` cold `992.3 MiB` / `4,659 ms`, `c88` cold `943.8 MiB` / `5,250 ms`, warm `286.8 MiB` / `855 ms`, `c87` cold `950.2 MiB` / `3,209 ms`, `c86` cold `860.8 MiB` / `1,898 ms`, `c85` cold `984.5 MiB`, `c84` cold `921.9 MiB`, `c83` cold `956.0 MiB`, `c82` cold `1,065.6 MiB`, `c81` cold `1,268.3 MiB`, `c80` cold `973.1 MiB`, `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 18 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`310 ms`) | PASS `5,245/5,245` (`80 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`510 ms`) | PASS (`554 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`61 ms`) | PASS `26/26` (`104 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`99 ms`) | PASS `42/42` (`161 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `740/740` (`1,065 ms`) | PASS `740/740` (`1,230 ms`) | Full expr/pattern/region/effect checker incl. Commit 93 closures: `DECL_KIND_LET` `expr_types` recording (`C92-B1`) + direct `Array.len` `UnknownField` (`C92-B8` #2), `check_partial_ret_subst_assign` `Adt`/`Struct`/pipe LHS (`P0.7`/`C92-B7`, keeping `(fst2)((p, 1))` accepted), `hint_only` spread override parity (`C92-B8` #1, `oracleCheck: true`), `elem_pa` in `merge_regions_into_expected` (`C92-B8` #3), plus all Commit 60–92 suites |
| 6 | `diff_corpus.ts` | PASS (`1,940 ms`) | PASS (`2,029 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`889 ms`) | PASS `558/565` + `7` allow (`1,052 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`91 ms`) | PASS `59/59` (`135 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `651/651` (`1,225 ms`) | PASS `651/651` (`1,290 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): `+49` C93 cases — wrapped `in_eq_rhs`, `requires id(v: p) == p`, `pick`/`first` invariant & domain coercion, `callee_returns_compound_typevar` (`V(q + q)`, `id([id(p)])`), non-literal `(Array.slice)(xs, ...)`, mixed-domain LHS fold, `op_mut` chaining/`Array.get`/`id`/`Array.contains`/reverse contract, plus all Commit 60–92 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`426 ms`) | PASS `52/52` (`487 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`580 ms`) | PASS `20/20` (`643 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `1,328/1,328` (`12,598 ms`) | PASS `1,328/1,328` (`12,805 ms`) | Gate #2/#3 + Commit 60–93 regressions: Section BY (`+39`), Section BX `c1315/*`, Section BW `c1288/*`, and all Commit 60–86 suites |
| 13 | `diff_matrix.ts` | PASS `1,789/1,789` (`0` fail, `942 ms`) | PASS `1,789/1,789` (`0` fail, `1,018 ms`) | Permanent **7-matrix** parity suite (`{ checkContracts: specs }` on Phase 0A, explicit `-ok`/`-bad` in M3 & M7, rejection parity **ON**, `0` silent skips): M1 ctx×shape **`1,084`**, M2 opaque **`170`**, M3 `ArrayBuilder` **`59`**, M4 `b.len`/`b.push`/`Opus R1`/`R2`/`R4`/`R5`/2-field **`44`**, M5 `==`/`!=` equality narrowing **`68`**, M6 C87–C93 runtime matrix **`315`** (incl. `1` rej), M7 opaque-wrapped & escape builders **`49`** |
| 14 | `fuzz_typecheck.ts --mutants 12000` (3 seeds in gate) | PASS `4174196`: `24,500` mut (`17,501 ms`); `860001`: `24,092` mut (`17,540 ms`) — `0` uns/`0` fr/`0` cr | PASS `4174196`: `24,500` mut (`17,701 ms`); `5550123`: `24,374` mut (`17,412 ms`) — `0` uns/`0` fr/`0` cr | Multi-seed token-level differential typechecker fuzzer (**`48,000` checked / `97,466` generated** across 4 gate runs, `72,966` unique generated; plus `#1488` **`36,000`** unseen mutants `930001–930003`: `0/0/0`) |
| 15 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,768 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,844 ms`) | **50-family** 3-way generator (Family 50 extended `k=0..12`) with `--runtime-check-specs` (`#1488` 8/8 unseen runs `931111–934444`, `0` skip/`0` disc) |
| 16 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `447/447`, `0` disc (`2,521 ms`) | PASS `447/447`, `0` disc (`2,587 ms`) | Default-mode (without `--runtime-check-specs`) **50-family** 3-way generator (`#1488` `0` disc) |
| 17 | `diff_cache.ts` | PASS `26/26` (`481 ms`, warm `1 ms` / `2.89 ms` wall, body `3 ms` / `4.51 ms` wall) | PASS `26/26` (`603 ms`, warm `1 ms` / `2.93 ms` wall, body `3 ms` / `5.25 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c93"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 18 | `diff_audit_cli.ts` | PASS `15/15` (`99 ms`) | PASS `15/15` (`149 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.89 ms` wall (Bun) · `1 ms` / `2.93 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`3 ms` compiler / `4.51 ms` wall (Bun) · `3 ms` / `5.25 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `320.7 ns / 271.4 ns` | **`1.18x`** (`1.182`) | `284.4 ns / 214.2 ns` | **`1.33x`** (`1.327`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `47.0 ns / 25.1 ns` | **`1.87x`** (`1.870`) | `86.0 ns / 54.2 ns` | **`1.59x`** (`1.587`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,862.7 ns / 1,510.7 ns` | **`1.23x`** (`1.233`) | `3,085.9 ns / 2,396.4 ns` | **`1.29x`** (`1.288`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.2 ns / 6.3 ns` | **`1.92x`** (`1.918`) | `13.0 ns / 9.0 ns` | **`1.44x`** (`1.443`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `4.0 ns / 3.1 ns` | **`1.27x`** (`1.272`) | `5.5 ns / 3.2 ns` | **`1.75x`** (`1.749`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `62.9 ns / 57.9 ns` | **`1.09x`** (`1.087`) | `86.4 ns / 45.2 ns` | **`1.91x`** (`1.910`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.92x` on JSC `ledger-internal` and `1.91x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.89 MiB` / `5,126,130 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `740/740`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow, `diff_matrix` **`1,789/1,789`** w/ `{ checkContracts: specs }` & rejection parity ON, M6 `315`, M7 `49`, multi-seed `fuzz_typecheck` **`48,000` checked / `97,466` generated** `0` uns/`0` fr/`0` cr in gate + `#1488` **`36k`** unseen): `DECL_KIND_LET` `expr_types` recording, direct `Array.len` `UnknownField`, `check_partial_ret_subst_assign` (`Adt`/`Struct`/pipe LHS), `hint_only` spread override parity, `elem_pa` in `merge_regions_into_expected`.
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `651/651` (incl. `nativeOnly` L1 checks + `1` stack check), `diff_matrix.ts` **`1,789/1,789`** + wrapped `in_eq_rhs`, `requires id(v: p) == p`, `pick`/`first` invariant & domain coercion, `callee_returns_compound_typevar`, non-literal `(Array.slice)(xs, ...)`, mixed-domain LHS fold, `op_mut` chaining/`Array.get`/`id`/`Array.contains`/reverse contract, and **50-family** 3-way fuzzer `500/500` specs + `447/447` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `1,328/1,328`, `diff_matrix.ts` **`1,789/1,789`**, **50-family** `fuzz_codegen` `500/500` specs + `447/447` default-mode `--no-specs` (`#1488` `8/8` unseen runs, `0` disc), and `bench_js_v1` `12/12 <= 2.00x`: `in_contains_arg` structural save/reset, `_COpMis(num, v)` self-eq, scalar invariant fold on `==` RHS, `is_callee_fallible_js` `lookup_let_info`, zero double-eval `op_mut` companion arrays, compositional `try_emit_contains_op_generic_call_js` + `TryCatch` + `Adt`/`Struct` returns, and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c93"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.89–2.93 ms` wall) and `< 50 ms` body-only rebuild (`3 ms` / `4.51–5.25 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [x] **45/45 master Phase 1 exit gate green** on Commit 93 (`170.3 s`), with `BLOOD_ISSUES.md` fully triaged (`BI-001`–`BI-006`) and `@reviewer` `#1488` approved first-try (`0` discrepancies across `REV93_AUDIT` `30/30`, `diff_matrix` `1,789/1,789`, **50-family `fuzz_codegen`** `0` disc, and `fuzz_typecheck` `0/0/0`).

---

## 5. Commit 93 Closure Summary (Opus, Astra, Neon & `@reviewer` `#1488` First-Try Approval)

- **`in_eq_rhs`, `in_contains_arg` & Fold Guards (`Opus Blockers 1–2`, `Astra P0.6`, `Neon C92-B3`):** Let `in_eq_rhs` pass through `Tuple`/`Array`/`Record`/`StructLit`/generic & variant `Call` (incl. `ExprKind.PathExpr` ctors)/`Domain` `Add`/`Sub` while resetting on block stmts/closures/`If` cond/`Match` scrut/`Field`/`Index`/`Array.len`/non-generic calls/non-`Domain` `BinOp`, gated strictly on `!is_lit(left) && left_ty contains Domain`; added matching structural save/reset for `ctx.in_contains_arg` (`Array.contains` sets it only around arg 1); fixed scalar invariant fold on `==` RHS, mixed-domain LHS fold (`in_eq_lhs`), and `c90-neon-b3-rec-fold-req` (`PreconditionViolation`).
- **Zero Double-Eval `op_mut` Arrays, `_COpMis(num, v)` & Compositional Generic Opaque Parity (`Astra P0.1–P0.5`, `P0.8`, `Neon C92-B2/B5/B6`):** Eliminated double evaluation in `emit_stmt_js` (single temp evaluation shared by `const a` and `const _op`); stored underlying `v` in `_COpMis(num, v)` so `(Array.{push,set})` self-equality returns `true`; extended `op_mut` handling to chained `push`/`set`, `Array.get(a, i) == rhs`, `id(v: a) == [1]`, `Array.contains(a, p)`, and reverse contract `(Array.push)([p], 1) == [p, p]`; replaced `expr_has_generic_call_val` with `callee_returns_compound_typevar` (`V(q + q)` `DBV`, `id([id(p)])` `true`); applied `lookup_inst_params` for `Domain`/`Opaque` inside `in_contains_arg` (`pick`/`first`); made `try_emit_contains_op_generic_call_js` compositional across `Call`, `Pipe`, `TryCatch`, bare `TypeVar`, and `Record`/`Tuple`/`Array`/`Adt`/`Struct` returns; preserved `Value.Opaque` in `requires id(v: p) == p` and gated non-contract `emit_opaque_check_with_base` on `!ctx.contract_mode`.
- **User Modules, `fst2`, `Array.slice` & Spread Override (`Neon C92-B1/B4/B7/B8`, `Astra P0.7`):** Added `lookup_let_info` to `is_callee_fallible_js` + recorded `expr_types` on `DECL_KIND_LET` pipe dispatches (`n |> Foo.f()` inside `try ... catch`); reverted direct `Array.len([1, 2])` to `UnknownField` on user `pub let len`; added `Array.slice` to `is_paren_arr_op` with eager arg 0 narrowing; extended `check_partial_ret_subst_assign` to `Adt`/`Struct`/pipe LHS (keeping `(fst2)((p, 1))` accepted); removed `else if rec_hint_only` spread-override rejection (`oracleCheck: true`); passed `elem_pa` into `merge_regions_into_expected`.
- **Expanded Suites (`45/45` steps):** `diff_typecheck.ts` `733 -> 740`, `diff_eval.ts` `602 -> 651`, `diff_matrix.ts` `1,707 -> 1,789` (M6 `233 -> 315`).
- **Cache Bump:** `COMPILER_CACHE_VERSION` bumped `"tautc-phase1-c92"` -> `"tautc-phase1-c93"`.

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
- **Same-module erased `opaque` vs raw base value mixing in polymorphic containers/functions/contracts (`taut_js` vs Phase 0A boxed interpreter — Option A Phase 2 deferral):** `SPEC.md` specifies zero-cost opaque erasure in JavaScript, whereas frozen `phase0/0a-kernel`'s boxed TypeScript interpreter compares tagged `Opaque` vs base values as unequal (`false` in bodies, `ContractTypeMismatch` in checked contracts). Common single/composite forms (`Array.contains`, `(Array.{set,push})`, `id`/`pick`/`wrap_*`, record short-circuiting) pass 3-way (`651/651` `diff_eval`, `1,789/1,789` `diff_matrix`), while arbitrary deeper same-module compositions mixing erased opaque and raw base values across polymorphic containers/functions are explicitly deferred to Phase 2 spec unification rather than adding runtime boxing overhead in JS.
- **`DecimalBig` scale ceiling & digit limit (Phase 2):** `DecimalBig` scale is stored as `u32` (ceiling `u32::MAX = 4,294,967,295`), and `DecimalDigitLimitExceeded` (`10_000`-digit literal/op cap) is deferred to Phase 2.
