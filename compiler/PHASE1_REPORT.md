# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 37/37 exit-gate steps green (`52.3 s` total) — Ready for Final 3-Model Freeze Sign-Off (Commit 62)**
> **Release Baseline:** Commit 62 (Astra `3360fbe` `#620`/`#621`/`#622` + Reviewer `#627`/`#635` + Opus & Neon `3360fbe` `#630`/`#631`) on top of Commit 61 (`3360fbe`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`4 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`4 ms`, `cached=59`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`2,301 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`1,971 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`3.94 MiB`** (`4,134,978 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Incremental build (gate run) | `/usr/bin/time -l` (release + thin LTO) | **`246.2 MiB`** (`258,179,072 B`), **`343 ms`** | measured | PASS |
| Cold build (Commit 61 baseline) | full release rebuild + thin LTO (`c61`) | **`858.4 MiB`** peak RSS, **`3,311 ms`** | measured | PASS |

---

## 2. All 15 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`295 ms`) | PASS `5,245/5,245` (`77 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`479 ms`) | PASS (`524 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`59 ms`) | PASS `26/26` (`99 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`88 ms`) | PASS `42/42` (`152 ms`) | Decls, domains, opaque/struct invariants, errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `113/113` (`168 ms`) | PASS `113/113` (`227 ms`) | Full expr/pattern/region/effect checker incl. `500 + 1 < x` `DomainMismatch`, explicit `idempotent true` on foreign fn |
| 6 | `diff_corpus.ts` | PASS (`1,814 ms`) | PASS (`1,882 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`830 ms`) | PASS `558/565` + `7` allow (`893 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`89 ms`) | PASS `59/59` (`125 ms`) | `Secret(a)`, `StaticText` (incl. 7 sink bypasses: `iframe srcdoc`, `object data`, `&#106;avascript:`, `svg animate`, URL trailing `\r\n`, shell redirect, `${IFS}`), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `85/85` (`244 ms`) | PASS `85/85` (`309 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts`: `sum_nt(500)` (`StackOverflow`, zero `SIGSEGV`), imported-alias annotated `let`, static `Array.fold` `acc_ty`, contract opaque coercion, L→R CBV coercion incl. generic constructors (`Combo`), `pending_expect_ty` propagation (`If`/`Match`/`TryCatch`/`Tuple`/`Array`/`StructLit`), record & generic struct spread narrowing, `Array.push` element coercion, generic fn/struct unification, unnarrowed `D~` preservation, explicit lambda param annotations |
| 10 | `diff_js_core.ts` | PASS `52/52` (`392 ms`) | PASS `52/52` (`455 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `17/17` (`516 ms`) | PASS `17/17` (`595 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, `NestBox` non-regular generic round-trip, R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `217/217` (`1,952 ms`) | PASS `217/217` (`2,018 ms`) | Full Gate #2 + Gate #3 + Commit 60–62 3-way regressions: memoized O(1) `_narrow$<id>`, transitive mutual/via-generic non-regular facade ingress/egress, 20k `QCons`, `Spill`/`Sequence`/`Combo`/`InvChain`/`InvMath`/`InvPost`/`InvDom`/`InvExact`/`InvTail` (incl. tail-rec `_cFn$` return narrowing & exact `BigInt` contract structs w/ domain fields), cross-module `_cFn$`, structural `pending_stmts` isolation across calls/`StructLit`/`RecordLit`/`RecordVariant`/`If`/`Match`/`TryCatch`/fold-with-inv, explicit fold step param 0 annotations, self-tail-call L→R arg narrowing, generic & spread narrowing, exact VLQ v3 sourcemaps (6/6 public `export function` lines + internal `invoice` step line 49) |
| 13 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,595 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,647 ms`) | 24-family 3-way generator (added `exp-ty-if-match-try`, `mutual-via-gen-nonreg`, `ann-fold-acc`, `tail-call-arg-order`, `mixed-d-generics-spreads`; also verified `seed 630` `500/500`, `0` disc) |
| 14 | `diff_cache.ts` | PASS `23/23` (`351 ms`, warm `1 ms` / `3.45 ms` wall, body `3 ms` / `5.16 ms` wall) | PASS `23/23` (`402 ms`, warm `1 ms` / `2.69 ms` wall, body `2 ms` / `4.25 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3), `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached + `--no-cache` builds, failed-unlink `StaleArtifactUnlinkFailed` diagnostic & `.mjs.map` preservation, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 15 | `diff_audit_cli.ts` | PASS `15/15` (`94 ms`) | PASS `15/15` (`140 ms`) | `spec`, `check --fix` (lexer-backed comment detection & `fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Incremental Build Latency Gates:**
> - **10-module diamond DAG** (`diff_cache.ts`, Phase 1 `< 15 ms` warm exit gate):
>   - Warm no-op rebuild: **`1 ms` compiler / `3.45 ms` wall (Bun) · `1 ms` / `2.69 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`3 ms` compiler / `5.16 ms` wall (Bun) · `2 ms` / `4.25 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling observations** (distinct topologies; the `< 15 ms` warm target applies to the 10-module gate above):
>   - **150 independent modules** (no imports, Astra fixture): **`~17 ms` warm / `~19 ms` single-module edit** (Commit 59 `#540` compiler-reported fixture: `140 ms` cold / `8 ms` warm / `9 ms` body edit; both well under the `50 ms` edit budget).
>   - **150-module linear import chain** (Neon/Opus topology): **`~18–23 ms` warm / `~20–25 ms` single-module edit** (both well under the `50 ms` single-module edit budget; per-file `stat` + BLAKE3 content hashing dominates warm wall time across 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `305.1 ns / 254.3 ns` | **`1.20x`** (`1.199`) | `280.0 ns / 208.8 ns` | **`1.34x`** (`1.341`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `44.2 ns / 23.7 ns` | **`1.86x`** (`1.862`) | `83.9 ns / 53.6 ns` | **`1.57x`** (`1.566`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,767.7 ns / 1,451.2 ns` | **`1.22x`** (`1.218`) | `3,008.4 ns / 2,355.1 ns` | **`1.28x`** (`1.277`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `11.8 ns / 6.2 ns` | **`1.89x`** (`1.894`) | `13.1 ns / 8.9 ns` | **`1.46x`** (`1.464`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.8 ns / 3.0 ns` | **`1.25x`** (`1.254`) | `5.5 ns / 2.9 ns` | **`1.87x`** (`1.872`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `62.5 ns / 49.6 ns` | **`1.26x`** (`1.259`) | `84.6 ns / 44.7 ns` | **`1.89x`** (`1.891`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.89x` on JSC `ledger-internal` and `1.89x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`3.94 MiB` / `4,134,978 B <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver.
- [x] Full L0/L1 typechecker with resolved `expr_types`, `Secret(a)`, `StaticText` (7 sink bypass probes closed), `Schema(a, rd, re)`, fail-closed independent `Write`/`NonIdempotent` FFI, `Schedule.retry`, unqualified imported unit/record variants, and `200,000`-mutant fuzz gate (`0` unsound, `0` crashes in Commit 52).
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) matching frozen Phase 0A across `diff_eval.ts` `85/85` (incl. `TrapKind.StackOverflow` on `sum_nt(500)`, imported-alias annotated `let`, static `Array.fold` `acc_ty`, contract opaque coercion, strict L→R CBV coercion incl. generic constructors, `pending_expect_ty` propagation, record/generic-struct spread narrowing, `Array.push` element coercion, generic unification, unnarrowed `D~` preservation, explicit lambda param annotations) + 3-way fuzzer `500/500` across 24 families (`0` skipped, `0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) with strict public-facade-only `<Mod>.mjs` / package-private `_internal/<Mod>.mjs` split, all 5 domain & opaque narrowing points (incl. memoized O(1) `_narrow$<id>`, transitive mutual/via-generic non-regular facade ingress/egress, `pub_ctx` helper draining, structural `pending_stmts` isolation across calls/`StructLit`/`RecordLit`/`RecordVariant`/`If`/`Match`/`TryCatch`/`Lambda`/fold-with-inv, unnarrowed `D~` preservation, wildcard/destructuring `let`, fold `init` & explicit step param 0 annotations, self-tail-call L→R arg narrowing, generic & spread narrowing, `B2InvCallee` default-mode + `_cFn$` same/cross-module contract helpers w/ tail-rec return narrowing & exact `BigInt` contract structs), real `for` loops with loop-invariant checks, strict L→R CBV `?`/domain/opaque evaluation order, Astra pre-traversal hoisted pure `Array.len <= N` caps, strict `.d.mts`/`.d.ts` declarations with generic `<T>` params, and exact public & `_internal/` AST-span VLQ v3 sourcemaps (`export function` exact lines + internal `invoice` step line 49 in both default & `--runtime-check-specs`).
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, `TMI1` + CRC32C + BLAKE3 per-file content hashes, `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, per-artifact ownership pruning across cached & `--no-cache` builds preserving non-Taut files, failed-unlink `StaleArtifactUnlinkFailed` diagnostic & `.mjs.map` preservation, truncated `_runtime.mjs` warm repair, `@complete`/`fd.attrs` invalidation) with `< 15 ms` 10-module DAG warm no-op (`1 ms` / `~2.7–3.5 ms` wall) and `< 50 ms` body-only rebuild (`2–3 ms` / `~4.3–5.2 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff (incl. `ContractChanged`, `RealmWidened`, `RestPatternAffected`, `Secret.expose` move, `uses`/`fails`, deleted exported modules, added required input fields, dropped opaque invariants, changed `spec fn` bodies), lexer-backed comment-preserving private-only `check --fix` (`fd.span.start` targeting, raw strings & escaped `\\`, `-- }`, `fn name (`, `!=`/`<=`/`>=`/`==`/`=>`, `decreases`, post-splice `verify_fn_has_uses`), `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test`.
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [ ] External Final 3-Model Freeze Sign-Off (Neon XHigh + Opus 5.6 High + Astra 6.3 XHigh) on Commit 62 (all Commit 61 findings closed & locked in `diff_gate2_probes.ts` `217/217`, `diff_js_boundary.ts` `17/17`, `fuzz_codegen.ts` `500/500` across 24 families, `diff_cache.ts` `23/23`, `diff_audit_cli.ts` `15/15`, `diff_l1_trust.ts` `59/59`, `diff_eval.ts` `85/85`, `diff_typecheck.ts` `113/113`; awaiting Commit 62 review verdicts).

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
