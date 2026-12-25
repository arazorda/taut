# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 37/37 exit-gate steps green (`55.2 s` total)**
> **Release Baseline:** Commit 58 (Gate #3 Final Closure — Opus 5.6 High + Astra 6.3 XHigh) on top of Commit 57 (`0a92f9c`)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`, unique temp binary path `/tmp/tautc_phase1_gate_<pid>_<ts>`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`5 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `58/58 passed` (`0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `58/58 passed` (`3,317 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `58/58 passed` (`2,840 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`3.50 MiB`** (`3,672,482 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Cold build peak RSS | `/usr/bin/time -l` (full rebuild) | **`854.9 MiB`** (`896,417,792 B`) | measured | PASS |
| Cold build wall time | full release rebuild + thin LTO | `3,713 ms` | fast rebuild | PASS |

---

## 2. All 15 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`288 ms`) | PASS `5,245/5,245` (`74 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`478 ms`) | PASS (`513 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`59 ms`) | PASS `26/26` (`99 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`89 ms`) | PASS `42/42` (`155 ms`) | Decls, domains, opaque/struct invariants, errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `113/113` (`169 ms`) | PASS `113/113` (`229 ms`) | Full expr/pattern/region/effect checker incl. `500 + 1 < x` `DomainMismatch` |
| 6 | `diff_corpus.ts` | PASS (`1,841 ms`) | PASS (`1,892 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`842 ms`) | PASS `558/565` + `7` allow (`901 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `49/49` (`74 ms`) | PASS `49/49` (`113 ms`) | `Secret(a)`, `StaticText`, `Schema`, `Write`/`NonIdempotent` FFI, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `37/37` (`163 ms`) | PASS `37/37` (`226 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` |
| 10 | `diff_js_core.ts` | PASS `52/52` (`393 ms`) | PASS `52/52` (`463 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `16/16` (`521 ms`) | PASS `16/16` (`579 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, `_internal/` VLQ v3, Astra 501-item `getterCalls === 0`, 100k list, R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `85/85` (`1,152 ms`) | PASS `85/85` (`1,256 ms`) | Full Gate #2 + Gate #3 (Opus + Astra) 3-way regressions (zero silent skips!), NodeNext `.d.mts`, generic `Box<T>`, separate public/`_internal/` sourcemaps, unqualified imported variants, `for` loops, `?` L→R order, public `.mjs` isolation |
| 13 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `500/500`, `0` skip, `0` disc (`2,579 ms`) | PASS `500/500`, `0` skip, `0` disc (`2,648 ms`) | 12-family 3-way generator (Phase 0A vs `taut_interp` vs `taut_js`) |
| 14 | `diff_cache.ts` | PASS `12/12` (`178 ms`) | PASS `12/12` (`240 ms`) | 10-module DAG `.tmi` cache (`TMI1`), alternating `--out`, truncated repair, deleted imported/unimported module handling |
| 15 | `diff_audit_cli.ts` | PASS `9/9` (`47 ms`) | PASS `9/9` (`92 ms`) | `spec`, `check --fix` (comment-preserving), `query`, single-truth `run`/`test`, `audit` TCB, `audit --diff` (incl. `uses`/`fails`, deleted mod, added required field, dropped opaque inv, changed `spec fn`) |

> **Incremental Build Latency Gates (10-module diamond DAG):**
> - Warm no-op rebuild: **`0 ms` compiler / `1.97 ms` wall (Bun) · `0 ms` / `2.11 ms` wall (Node)** — target `< 15 ms` (**PASS**)
> - Single-module body-only rebuild: **`2 ms` compiler / `3.54 ms` wall (Bun) · `2 ms` / `3.62 ms` wall (Node)** — target `< 50 ms` (**PASS**)

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 64-entry varied input ring buffers, 5 interleaved alternating pairs, median paired ratio, all 5 domain narrowing points active, and exact output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines:

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `314.6 ns / 254.9 ns` | **`1.23x`** (`1.234`) | `282.1 ns / 211.4 ns` | **`1.33x`** (`1.334`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `41.1 ns / 24.1 ns` | **`1.71x`** (`1.706`) | `84.6 ns / 54.4 ns` | **`1.56x`** (`1.555`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,755.6 ns / 1,446.9 ns` | **`1.21x`** (`1.213`) | `3,011.3 ns / 2,308.2 ns` | **`1.31x`** (`1.305`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `11.7 ns / 6.2 ns` | **`1.90x`** (`1.901`) | `12.8 ns / 8.9 ns` | **`1.44x`** (`1.440`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.8 ns / 3.0 ns` | **`1.24x`** (`1.238`) | `4.9 ns / 3.0 ns` | **`1.64x`** (`1.635`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `59.2 ns / 45.0 ns` | **`1.31x`** (`1.314`) | `82.0 ns / 44.8 ns` | **`1.83x`** (`1.830`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.90x` on JSC `ledger-internal` and `1.83x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`3.50 MiB <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver.
- [x] Full L0/L1 typechecker with resolved `expr_types`, `Secret(a)`, `StaticText`, `Schema(a, rd, re)`, independent `Write`/`NonIdempotent` FFI, `Schedule.retry`, unqualified imported unit/record variants, and `200,000`-mutant fuzz gate (`0` unsound, `0` crashes in Commit 52).
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) matching frozen Phase 0A `37/37` + 3-way fuzzer `500/500` (`0` skipped, `0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) with strict public-facade-only `<Mod>.mjs` / package-private `_internal/<Mod>.mjs` split, all 5 domain narrowing points, real `for` loops, strict L→R `?` evaluation order, Astra pre-traversal hoisted pure `Array.len <= N` caps, strict `.d.mts`/`.d.ts` declarations with generic `<T>` params, and separate public/`_internal/` AST-span VLQ v3 sourcemaps.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, `TMI1` + CRC32C, `tautc-phase1-c58`, module-list manifest + alternating `--out` repair + stale deletion) with `< 15 ms` warm no-op (`0 ms` / `~2.0 ms` wall) and `< 50 ms` body-only rebuild (`2 ms` / `~3.6 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff (incl. `uses`/`fails`, deleted exported modules, added required input fields, dropped opaque invariants, changed `spec fn` bodies), comment-preserving private-only `check --fix`, `query`, single-truth `run`, and pure transitive-`fp_ast`-cached `test`.
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [x] External Review Gate #2 and Gate #3 (Opus 5.6 High + Astra 6.3 XHigh) regressions closed in Commits 56 & 58 and locked permanently in `diff_gate2_probes.ts`, `fuzz_codegen.ts`, `diff_cache.ts`, `diff_audit_cli.ts`, and `diff_typecheck.ts`.

---

## 5. Blood `0.0.22` Issues & Workarounds Summary (`BLOOD_ISSUES.md`)

All findings are logged locally in [`BLOOD_ISSUES.md`](../BLOOD_ISSUES.md) (none filed externally without review):

| ID | Kind | Summary | Workaround in `tautc` |
|---|---|---|---|
| `BI-001` | `stdlib` / `workaround` | `std.SecureMap.new()` requires `std.sys.Random`, infecting pure passes | Backed `Interner` with deterministic `std.Map<str, u32>` |
| `BI-002` | `stdlib` | `std.hash` lacks SHA-256 (needed for `taut.contracts.lock` parity) | Pure-Blood FIPS 180-4 SHA-256 in `taut_base/src/hash.blood` (BLAKE3 used for `.tmi` cache) |
| `BI-003` | `bug` / `workaround` | `if s.starts_with("./") { s[2u64..s.len()] } else { s.clone() }` misattributes `unsupported ownership` to `s.clone()` | Skipped leading `./` / `.\` directly in byte loop |
| `BI-004` | `bug` / `workaround` | `[lower] unsupported construct: write_shape` calling `.to_u64()` directly on `view u32` from `Map.get_view` | Materialized primitive via `v.to_owned().to_u64()` |

---

## 6. Known Intentional Phase-1 Allowlists

- **`diff_opus_probes.ts` (`7/565` allowlisted):**
  - Phase 1 `cap` extensions: `e:realm-omitted-cap`, `d:cap-private-xmod`
  - Verified frozen Phase 0A oracle soundness bugs (native `tautc` is intentionally stricter): `r:reg-pipe-into-outer-closure`, `y:push-self-let`, `y:push-self-method-inner`, `y:pushval-tuple-escape`, `y:put-pipe`
- **`diff_corpus.ts`:** Phase 1 `foreign npm` / `remote fn` tests (`parser.test.ts:570`, `typecheck.test.ts:1484`, `typecheck.test.ts:2148`).
