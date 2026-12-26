# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 45/45 exit-gate steps green (`158.9 s` total) — Final Freeze Release Baseline (Commit 87)**
> **Release Baseline:** Commit 87 (Neon `D1`–`D6`, Astra P0 #4 / P1 #1 / P1 #4, Opus `B1`/`B3`/`B4`/`B5` & `sum_by || fold`, `#1324` unannotated bare imported nullary reject, **`diff_matrix.ts` `1,478/1,478`** across 7 matrices with rejection parity ON & `0` silent skips, `diff_gate2_probes.ts` `1,289/1,289`, `diff_eval.ts` `403/403`, `diff_typecheck.ts` `599/599`, multi-seed `fuzz_typecheck` `48,000` checked mutants in gate + `@reviewer` `#1323` `rev87_audit` `178/178` / `60k` unseen `fuzz_typecheck` **`0/0/0`** / `7,617` unseen `fuzz_codegen` **`0` disc**, `BLOOD_ISSUES.md` triaged, `COMPILER_CACHE_VERSION = "tautc-phase1-c87"`) on top of Commit 86 (`bf2c122`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`314 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`1,223 ms`, `executed=3, cached=56`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`5,538 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`4,069 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`4.61 MiB`** (`4,828,802 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build (gate run) | `/usr/bin/time -l` (release + thin LTO, `c87`) | **`950.2 MiB`** (`996,360,192 B`), **`3,209 ms`** | measured | PASS |
| Incremental build (prior `c79` obs.) | `/usr/bin/time -l` (release + thin LTO, `c79`) | **`264.3 MiB`** (`277,168,128 B`), **`372 ms`** (prior `c86` cold `860.8 MiB` / `1,898 ms`, `c85` cold `984.5 MiB`, `c84` cold `921.9 MiB`, `c83` cold `956.0 MiB`, `c82` cold `1,065.6 MiB`, `c81` cold `1,268.3 MiB`, `c80` cold `973.1 MiB`, `c72` cold `~1,010 MiB`, `c61` `858.4 MiB` / `3,311 ms`) | measured | PASS |

---

## 2. All 18 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`656 ms`) | PASS `5,245/5,245` (`78 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`486 ms`) | PASS (`539 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`62 ms`) | PASS `26/26` (`100 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`92 ms`) | PASS `42/42` (`155 ms`) | Decls, domains, opaque/struct invariants (`if`/`match`/`block`/`pipe` `invariants_desc` fallback), errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `599/599` (`867 ms`) | PASS `599/599` (`875 ms`) | Full expr/pattern/region/effect checker incl. Neon `D1`–`D6` (1-seg imported generic record variant `fresh_rv`/`st_subst_rv`, `ty_contains_array_builder_rec` + `nominal_regions`, `Array.contains` `call_inst_params` & first-class `Array.*`, `ExprKind.Fail` context reset & `unq_ctor_ty_h`, strict `Decimal53`/`DecimalBig` int families & control-flow `DomainMismatch`, `Core.Text`/`Core.Array`/`Core.Int` imports & mixed-kind `ErrorSet` ambiguity), Astra P0 #4 (`Eq`/`Neq` symmetric LHS `hint_only`), P1 #1 (`ctx.in_map_record_cb`), P1 #4 (piped `Array.fold` `init:` `exp_has_op_pfi`), Opus `B1` (`Eq`/`Neq` `Struct` & scalar RHS hints), `B3` (`{ ..r, a: q + q } |> k.push()`), `B5` (`join_dom_unnarrowed` infer var), `#1324` unannotated bare imported nullary reject, plus all Commit 60–86 suites |
| 6 | `diff_corpus.ts` | PASS (`1,845 ms`) | PASS (`1,901 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`837 ms`) | PASS `558/565` + `7` allow (`909 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`87 ms`) | PASS `59/59` (`127 ms`) | `Secret(a)`, `StaticText` (7 sink bypass probes), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `403/403` (`756 ms`) | PASS `403/403` (`825 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` (incl. `nativeOnly` L1 checks + `1` stack check): Neon `D3` (10 cases: `contains` direct/piped `val` & `arr`, first-class `Array.{contains,len,get,slice,set,all}`), Opus `B1` (`Int32`/`BigInt` `== if`), `B3` (`{ ..r, a: q + q } |> k.push()`), `B5` (`if n > 9 { N } else { S(n) }`), Astra P0 #4 (`({ ..r, x: q + q }) == r`), Astra P1 #4 (piped `Array.fold` `init:`), plus all Commit 60–86 suites |
| 10 | `diff_js_core.ts` | PASS `52/52` (`405 ms`) | PASS `52/52` (`468 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `20/20` (`552 ms`) | PASS `20/20` (`646 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` & `NestPh` non-regular round-trips, `c63-1-if-match-inv-facade`, `c64-3-transitive-3mod-facade` (`ModC -> ModB -> ModA`), R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `1,289/1,289` (`12,080 ms`) | PASS `1,289/1,289` (`12,005 ms`) | Gate #2/#3 + Commit 60–87 regressions: Section BX `c1315/*` (`+31`: Neon `D3` `Array.contains` & first-class `Array.*`, `D4` `d4-fail-shadow`, Opus `B1`/`B3`/`B5`, Astra P0 #4 & P1 #4), plus Section BW `c1288/*` and all Commit 60–86 suites |
| 13 | `diff_matrix.ts` | PASS `1,478/1,478` (`0` fail, `684 ms`) | PASS `1,478/1,478` (`0` fail, `754 ms`) | Permanent **7-matrix** parity suite (rejection parity **ON**, `0` silent skips): M1 ctx×shape **`1,084`** (incl. `32` rej), M2 opaque **`162`** (incl. `30` rej), M3 `ArrayBuilder` **`59`**, M4 `b.len`/`b.push`/`Opus R1`/`R2`/`R4`/`R5`/2-field **`44`**, M5 `==`/`!=` equality narrowing **`68`**, M6 C87 symmetric eq/scalars/structs/`Array.contains`/piped `k.push()`/nullary-first joins **`55`** (incl. `1` rej), M7 opaque-wrapped builders **`6`** |
| 14 | `fuzz_typecheck.ts --mutants 12000` (3 seeds in gate) | PASS `4174196`: `24,500` mut (`16,642 ms`); `860001`: `24,092` mut (`16,659 ms`) — `0` uns/`0` fr/`0` cr | PASS `4174196`: `24,500` mut (`16,714 ms`); `5550123`: `24,374` mut (`16,666 ms`) — `0` uns/`0` fr/`0` cr | Multi-seed token-level differential typechecker fuzzer (**`48,000` checked / `97,466` generated** across 4 gate runs, `72,966` unique generated; plus `#1323` **`60,000` unseen mutants** across 5 seeds: `0` unsound/`0` falserej/`0` crashes) |
| 15 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,677 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,750 ms`) | **48-family** 3-way generator with `--runtime-check-specs` (`#1323` **`7,617` unseen programs**, `8/8` runs `0` disc) |
| 16 | `fuzz_codegen.ts --seed 42 --programs 500 --no-specs` | PASS `450/450`, `0` disc (`2,390 ms`) | PASS `450/450`, `0` disc (`2,400 ms`) | Default-mode (without `--runtime-check-specs`) **48-family** 3-way generator (`#1323` `903`/`906`/`903`/`905`, `0` disc) |
| 17 | `diff_cache.ts` | PASS `26/26` (`466 ms`, warm `1 ms` / `2.79 ms` wall, body `2 ms` / `4.50 ms` wall) | PASS `26/26` (`538 ms`, warm `1 ms` / `2.83 ms` wall, body `2 ms` / `4.24 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c87"`**), `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 18 | `diff_audit_cli.ts` | PASS `15/15` (`95 ms`) | PASS `15/15` (`141 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Shared-DAG & Incremental Build Latency Gates:**
> - **Depth-28 shared tuple DAG** (`dag65-direct-28.tt` unnarrowed `Q~` & narrowed `Q` variants):
>   - Typecheck: **`~2.5–2.8 ms`** (memoized `ty_has_unnarrowed_dom`, down from `1,228 ms`)
>   - JS build: **`~3.4 ms` (unnarrowed `Q~`) / `~14.7 ms` (narrowed `Q`)** (keyed `narrow_helper_ids` by `(mode, TypeId.raw)` + memoized `ty_contains_domain_rec`/`ty_needs_cbv_narrow_rec`/`ty_needs_raw_domain_check`, down from `27,425 ms` / `> 4,000 ms`)
>   - Native eval: **`~2.1 ms` (unnarrowed `Q~`) / `~2.8 ms` (narrowed `Q`)** (memoized `coerce_val_to_ty_memo` incl. `TypeKind.Domain`, down from `19,931 ms` / `> 4,000 ms`)
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.79 ms` wall (Bun) · `1 ms` / `2.83 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`2 ms` compiler / `4.50 ms` wall (Bun) · `2 ms` / `4.24 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–30 ms` single-module edit** (matching Opus's `25–30 ms` measurement; well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `317.1 ns / 265.2 ns` | **`1.20x`** (`1.196`) | `287.4 ns / 213.0 ns` | **`1.35x`** (`1.350`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `46.1 ns / 24.9 ns` | **`1.85x`** (`1.854`) | `84.6 ns / 54.5 ns` | **`1.55x`** (`1.553`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,839.4 ns / 1,499.8 ns` | **`1.23x`** (`1.226`) | `3,071.4 ns / 2,386.9 ns` | **`1.29x`** (`1.287`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `12.1 ns / 6.3 ns` | **`1.92x`** (`1.924`) | `12.9 ns / 9.0 ns` | **`1.43x`** (`1.432`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.8 ns / 3.0 ns` | **`1.26x`** (`1.257`) | `5.5 ns / 2.9 ns` | **`1.89x`** (`1.888`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `62.4 ns / 51.7 ns` | **`1.21x`** (`1.207`) | `86.5 ns / 45.0 ns` | **`1.92x`** (`1.922`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.92x` on JSC `ledger-internal` and `1.92x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`4.61 MiB` / `4,828,802 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver (verified on `diff_syntax`, `diff_resolve`, `diff_corpus`).
- [x] L0/L1 typechecker (`diff_typecheck` `599/599`, `diff_typecheck_decls` `42/42`, `diff_l1_trust` `59/59`, `diff_opus_probes` `558/565` + `7` allow, `diff_matrix` **`1,478/1,478`** w/ rejection parity ON & M3 `59`, M6 `55`, M7 `6`, multi-seed `fuzz_typecheck` **`48,000` checked / `97,466` generated** `0` uns/`0` fr/`0` cr in gate + `#1323` **`60,000`** unseen): Neon `D1`–`D6`, Astra P0 #4 (`Eq`/`Neq` symmetric LHS `hint_only`), P1 #1 (`ctx.in_map_record_cb`), P1 #4 (piped `Array.fold` `init:`), Opus `B1`/`B3`/`B5`, `#1324` unannotated bare imported nullary reject.
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) tested across `diff_eval.ts` `403/403` (incl. `nativeOnly` L1 checks + `1` stack check), `diff_matrix.ts` **`1,478/1,478`** + Neon `D3` (`Array.contains` & first-class `Array.*`), Opus `B1`/`B3`/`B5`, Astra P0 #4 / P1 #4, and **48-family** 3-way fuzzer `500/500` specs + `450/450` default-mode `--no-specs` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) verified across `diff_js_core` `52/52`, `diff_js_boundary` `20/20`, `diff_gate2_probes` `1,289/1,289`, `diff_matrix.ts` **`1,478/1,478`**, **48-family** `fuzz_codegen` `500/500` specs + `450/450` default-mode `--no-specs` (`#1323` `8/8` unseen seeds, `7,617` programs, `0` disc), and `bench_js_v1` `12/12 <= 2.00x`: Section BX `c1315/*`, `Neon D3`/`D4`, `Opus B1`/`B3`/`B5`, `Astra P0 #4`/`P1 #4`, and exact VLQ v3 sourcemaps with `"x_tautc":true`.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, verified across `diff_cache` `26/26`): `TMI1` + CRC32C + BLAKE3, **`COMPILER_CACHE_VERSION = "tautc-phase1-c87"`**, `@tdeps:<mod>` transitive import invalidation (`graph65.py`), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds, anchored `is_tautc_sourcemap` (`"x_tautc":true`) map ownership & orphaned map retry recovery, deduplicated `StaleArtifactUnlinkFailed` diagnostics, `@complete` invalidation, truncated `_runtime.mjs` repair, `< 15 ms` 10-module DAG warm no-op (`1 ms` / `2.79–2.83 ms` wall) and `< 50 ms` body-only rebuild (`2 ms` / `4.24–4.50 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff, lexer-backed comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test` (verified across `diff_audit_cli` `15/15`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [x] **45/45 master Phase 1 exit gate green** on Commit 87 (`158.9 s`), with `BLOOD_ISSUES.md` fully triaged (`BI-001`–`BI-006`) and `@reviewer` `#1323` + `@typechecker` `#1325` freeze checks cleared (`0` discrepancies across `rev87_audit` `178/178`, `diff_matrix` `1,478/1,478` w/ rejection parity ON, `60k` unseen `fuzz_typecheck` `0/0/0`, and `7,617` unseen `fuzz_codegen` `0` disc).

---

## 5. Commit 87 Closure Summary (Neon `D1`–`D6`, Astra P0 #4 / P1 #1 / P1 #4, Opus `B1`/`B3`/`B4`/`B5`, Reviewer `#1323`, `#1324`)

- **Neon `D1`–`D6`:** `D1` 1-seg imported generic record variant `fresh_rv`/`st_subst_rv`; `D2` (`Opus B4`) `ty_contains_array_builder_rec` + `nominal_regions` rejecting opaque-wrapped `ArrayBuilder` escapes (`OF`/`OS`/`OneB`/`TwoB`/`OWrap`) while allowing local non-escaping `OS`; `D3` `Array.contains` `call_inst_params` + first-class `Array.*` `param_tys`/eta-wrappers + `resolve_ann_ty_js` `FnTy`; `D4` `ExprKind.Fail` context reset + `unq_ctor_ty_h` (`d4-fail-shadow`); `D5` strict `Decimal53`/`DecimalBig` int families + control-flow `DomainMismatch` allowing `D.from_int`; `D6` `Core.Text`/`Core.Array`/`Core.Int` imports + mixed-kind `ErrorSet` ambiguity.
- **Astra P0 #4, P1 #1, P1 #4:** P0 #4 `Eq`/`Neq` symmetric LHS `hint_only` (`({ ..r, x: q + q }) == r`, `id(v: [q + q]) == [q]`); P1 #1 `ctx.in_map_record_cb` fixing all 17 opaque record map regressions while preserving mixed `{ x: p, d: q }` map acceptance; P1 #4 `exp_has_op_pfi` piped `Array.fold` `init:` opaque hint.
- **Opus `B1`/`B3`/`B5` & `sum_by || fold`:** `B1` `Eq`/`Neq` `Struct` & scalar RHS hints (`Int32`, `WrapInt32`, `BigInt`, `DecimalBig` against `if`/`match`); `B3` `{ ..r, a: q + q } |> k.push()`; `B5` `join_dom_unnarrowed` infer var across nullary-first `if`/`match`/`try`/array/`Array.map`/`fold` joins; `sum_by || fold` (`5550123`).
- **`#1324` & Reviewer `#1323` Audit:** Removed unannotated bare imported nullary constructor fallback (`imps_id` loop in `check_expr.blood`, matching Commit 86 `C2`; `let _z = Z` now rejects `UnknownIdentifier`); kept `Unit` type alias (`check_decls.blood:404`, required by `c913`/`c919`/`c941` `.d.ts` tests). Final audit cleared `rev87_audit` **`178/178`** (`0` runtime diffs), **`60,000`** unseen `fuzz_typecheck` **`0/0/0`**, and **`7,617`** unseen `fuzz_codegen` **`0` disc**.
- **Expanded Gate Suites (`43 -> 45` steps):** Upgraded `diff_matrix.ts` (`1,352 -> 1,478`, **7 matrices**, rejection parity **ON**, `0` silent skips), added Section BX `c1315/*` in `diff_gate2_probes.ts` (`1,258 -> 1,289`), `diff_eval.ts` (`387 -> 403`), `diff_typecheck.ts` (`593 -> 599`), and added 2 extra unseen `fuzz_typecheck.ts` seed steps (`860001` Bun, `5550123` Node) in `run_phase1_gate.ts`.
- **Triage & Cache Bump:** Triaged `BI-001`–`BI-006` in `BLOOD_ISSUES.md`; bumped `COMPILER_CACHE_VERSION` `"tautc-phase1-c86"` -> `"tautc-phase1-c87"`.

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
