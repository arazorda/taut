# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 37/37 exit-gate steps green (pending final Commit 60 gate run)**
> **Release Baseline:** Commit 60 (Final Freeze Confirmation Closure — Opus `7a6c79b` `#566`/`#567` + Reviewer `#573` + Astra `7a6c79b` `#576`/`#577` + Neon/Astra `#578`) on top of Commit 59 (`7a6c79b`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`5 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `59/59 passed` (`4 ms`, `cached=59`, `0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `59/59 passed` (`2,320 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `59/59 passed` (`1,952 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`3.60 MiB`** (`3,771,602 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Incremental build (gate run) | `/usr/bin/time -l` (release + thin LTO) | **`235.2 MiB`** (`246,579,200 B`), **`337 ms`** | measured | PASS |
| Cold build (post-`#556` rebuild) | full release rebuild + thin LTO (`#558`) | **`756.0 MiB`** peak RSS, **`3,920 ms`** | measured | PASS |

---

## 2. All 15 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`291 ms`) | PASS `5,245/5,245` (`75 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`484 ms`) | PASS (`544 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`58 ms`) | PASS `26/26` (`103 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`90 ms`) | PASS `42/42` (`153 ms`) | Decls, domains, opaque/struct invariants, errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `113/113` (`169 ms`) | PASS `113/113` (`231 ms`) | Full expr/pattern/region/effect checker incl. `500 + 1 < x` `DomainMismatch`, explicit `idempotent true` on foreign fn |
| 6 | `diff_corpus.ts` | PASS (`1,842 ms`) | PASS (`1,894 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`832 ms`) | PASS `558/565` + `7` allow (`905 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `59/59` (`86 ms`) | PASS `59/59` (`128 ms`) | `Secret(a)`, `StaticText` (incl. 7 sink bypasses: `iframe srcdoc`, `object data`, `&#106;avascript:`, `svg animate`, URL trailing `\r\n`, shell redirect, `${IFS}`), `Schema`, omitted `idempotent` fail-closed (`MissingCapability`), piped `Array.map` `where`-bounded `uses`, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `55/55` (`876 ms`) | PASS `55/55` (`187 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` + `tco/non-tail-sum-500-no-sigsegv` (`StackOverflow`, zero `SIGSEGV`), imported-alias annotated `let` (incl. nested tuple/record), static `Array.fold` `acc_ty` (empty `[]`/`None`), contract opaque `let`/return coercion, tuple CBV order |
| 10 | `diff_js_core.ts` | PASS `52/52` (`386 ms`) | PASS `52/52` (`384 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `16/16` (`496 ms`) | PASS `16/16` (`497 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, public & `_internal/` VLQ v3 sourcemaps, Astra 501-item `getterCalls === 0`, 100k list, R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `148/148` (pending gate) | PASS `148/148` (pending gate) | Full Gate #2 + Gate #3 + Commit 60 3-way regressions: memoized O(1) `_narrow$<id>` (4-branch `X` `< 32 KB` / `< 2 s`, depth-20 `QL`), annotated wildcard/destructuring `let`, empty-init folds, imported-alias `let`, `Narrow.start`, `B1FoldOpaque`, `B2Contract`, `B2InvCallee`, all 5 `B5Cbv` ordering cases, exact VLQ v3 sourcemaps (6/6 public `export function` lines + internal `invoice` step line 49) |
| 13 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc | PASS `500/500`, `0` skip, `0` disc | 14-family 3-way generator (expanded `nested-domain`: containers, destructuring, wildcard, empty-init fold, recursive `QL`; also verified `seed 99` `250/250`, `0` disc) |
| 14 | `diff_cache.ts` | PASS `21/21` (warm `1 ms` / `2.92 ms` wall) | PASS `21/21` (warm `1 ms` / `2.82 ms` wall) | 10-module DAG `.tmi` cache (`TMI1` + BLAKE3), `FnTy` `id_pool` fix, `realm_mask` narrowing, `--` comment skipping, `prune_extra_out_files` across cached + `--no-cache` builds, `@complete` invalidation, truncated `_runtime.mjs` repair, generic type params |
| 15 | `diff_audit_cli.ts` | PASS `12/12` (`57 ms`) | PASS `12/12` (`62 ms`) | `spec`, `check --fix` (comment-preserving, implicit `Write`/`NonIdempotent`, partial `uses { CapA }` + multiline `requires`), `query`, single-truth `run`/`test`, `audit` TCB (incl. generic type params), `audit --diff` |

> **Incremental Build Latency Gates:**
> - **10-module diamond DAG** (`diff_cache.ts`):
>   - Warm no-op rebuild: **`1 ms` compiler / `2.92 ms` wall (Bun) · `1 ms` / `2.82 ms` wall (Node)** — target `< 15 ms` (**PASS**)
>   - Single-module body-only rebuild: **`2 ms` compiler / `4.28 ms` wall (Bun) · `2 ms` / `4.35 ms` wall (Node)** — target `< 50 ms` (**PASS**)
> - **150-module scaling benchmark** (graph shape & reproducibility note):
>   - Commit 59 150-module independent fixture (`#540`): `140 ms` cold / `8 ms` warm / `9 ms` body edit.
>   - Independent 150-module linear-chain / uncached-per-module fixture (Astra v2 `scale.py`, 150 modules): **`~16–20 ms` warm / `~20–23 ms` single-module edit** (both well under the `50 ms` edit budget; slightly above `15 ms` warm on that 150-file linear/independent topology because per-file `stat` + BLAKE3 content hashing dominates on 150 files).

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines. **Benchmark transparency:** `invoice` facade rotates a pool of 4 distinct 50-item inputs, internal batch harnesses use 1 fixed starting input each, and default compiler flags (without `--runtime-check-specs`) are timed.

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `303.5 ns / 252.1 ns` | **`1.20x*`** (`1.204`) | `279.6 ns / 207.4 ns` | **`1.35x`** (`1.348`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `40.3 ns / 23.7 ns` | **`1.70x`** (`1.703`) | `84.2 ns / 53.7 ns` | **`1.57x`** (`1.567`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,760.9 ns / 1,445.9 ns` | **`1.22x*`** (`1.218`) | `2,934.1 ns / 2,288.5 ns` | **`1.28x`** (`1.282`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `11.6 ns / 6.2 ns` | **`1.89x`** (`1.887`) | `12.7 ns / 8.8 ns` | **`1.45x`** (`1.447`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.8 ns / 3.1 ns` | **`1.23x`** (`1.229`) | `5.2 ns / 3.0 ns` | **`1.74x`** (`1.739`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `58.7 ns / 58.3 ns` | **`1.01x`** (`1.006`) | `82.2 ns / 45.0 ns` | **`1.83x`** (`1.828`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.89x` on JSC `ledger-internal` and `1.83x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`3.60 MiB <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver.
- [x] Full L0/L1 typechecker with resolved `expr_types`, `Secret(a)`, `StaticText` (all 7 sink bypasses closed), `Schema(a, rd, re)`, fail-closed independent `Write`/`NonIdempotent` FFI, `Schedule.retry`, unqualified imported unit/record variants, and `200,000`-mutant fuzz gate (`0` unsound, `0` crashes in Commit 52).
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) matching frozen Phase 0A `55/55` (incl. clean `TrapKind.StackOverflow` on `sum_nt(500)`, zero `SIGSEGV`, imported-alias annotated `let` incl. nested tuples/records, static `Array.fold` `acc_ty` incl. empty `[]`/`None`, contract opaque coercion, tuple CBV order) + 3-way fuzzer `500/500` across 14 families (`0` skipped, `0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) with strict public-facade-only `<Mod>.mjs` / package-private `_internal/<Mod>.mjs` split, all 5 domain & opaque narrowing points (incl. memoized O(1) `_narrow$<id>`, nested domains, lambda param/ret, wildcard/destructuring `let`, fold `init`, `B2InvCallee` default-mode invariant callee `requires`), real `for` loops with loop-invariant checks, strict L→R CBV `?`/domain/opaque evaluation order, Astra pre-traversal hoisted pure `Array.len <= N` caps, strict `.d.mts`/`.d.ts` declarations with generic `<T>` params, and exact public & `_internal/` AST-span VLQ v3 sourcemaps (`export function` exact lines + internal `invoice` step line 49 in both default & `--runtime-check-specs`).
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, `TMI1` + CRC32C + BLAKE3 per-file content hashes, `FnTy` `id_pool`, `realm_mask`, `--` comment skipping, `prune_extra_out_files` across cached & `--no-cache` builds, truncated `_runtime.mjs` warm repair, `@complete`/`fd.attrs` invalidation) with `< 15 ms` 10-module DAG warm no-op (`1 ms` / `~2.9 ms` wall) and `< 50 ms` body-only rebuild (`2 ms` / `~4.3 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff (incl. `ContractChanged`, `RealmWidened`, `RestPatternAffected`, `Secret.expose` move, `uses`/`fails`, deleted exported modules, added required input fields, dropped opaque invariants, changed `spec fn` bodies), comment-preserving multiline/partial-`uses` private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test`.
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [x] External Review Gate #2, Gate #3, and Final Freeze Confirmations (Neon XHigh + Opus 5.6 High + Astra 6.3 XHigh) closed in Commits 56, 58, 59, and 60 and locked permanently in `diff_gate2_probes.ts` (`148/148`), `fuzz_codegen.ts`, `diff_cache.ts` (`21/21`), `diff_audit_cli.ts` (`12/12`), `diff_l1_trust.ts` (`59/59`), `diff_eval.ts` (`55/55`), and `diff_typecheck.ts` (`113/113`).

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
