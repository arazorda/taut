# Taut Phase 1 Exit-Gate Report (`tautc` Native Blood Compiler)

> **Status:** **PASS — 37/37 exit-gate steps green (`47.9 s` total)**
> **Baseline Commit:** `9c47ec7` (Commit 56, Gate #2 Structural Closure)
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase1` (`compiler/tests/run_phase1_gate.ts`)

---

## 1. Compiler Health, Sanitizers & Release Binary

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`5 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | `55/55 passed` (`0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | `55/55 passed` (`2,473 ms`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | `55/55 passed` (`1,960 ms`) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`3.41 MiB`** (`3,573,358 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Build peak RSS | `/usr/bin/time -l` | **`228.5 MiB`** (`239,583,232 B`) | low memory | PASS |
| Build wall time | incremental cached release build | `329 ms` | fast rebuild | PASS |

---

## 2. All 15 Differential & Fuzz Suites (Dual-Runtime: Bun 1.4.5 & Node v26.15.1)

| # | Suite | Bun 1.4.5 (JSC) | Node v26.15.1 (V8) | Scope |
|---|---|---|---|---|
| 1 | `diff_numerics.ts --strict-err` | PASS `5,245/5,245` (`290 ms`) | PASS `5,245/5,245` (`75 ms`) | `Int53`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53`, `DecimalBig`, `Float64`, SHA-256 |
| 2 | `diff_syntax.ts --strict-code` | PASS (`489 ms`) | PASS (`510 ms`) | `126` parse, `19` lex, `72` idempotent `fmt` |
| 3 | `diff_resolve.ts --strict-code` | PASS `26/26` (`59 ms`) | PASS `26/26` (`110 ms`) | 1-to-1 resolver, fail-closed `realm` DAG, cycles |
| 4 | `diff_typecheck_decls.ts --strict-code` | PASS `42/42` (`91 ms`) | PASS `42/42` (`153 ms`) | Decls, domains, opaque/struct invariants, errors |
| 5 | `diff_typecheck.ts --strict-code` | PASS `112/112` (`178 ms`) | PASS `112/112` (`243 ms`) | Full expr/pattern/region/effect checker |
| 6 | `diff_corpus.ts` | PASS (`1,810 ms`) | PASS (`1,911 ms`) | Live corpus: `parse 340`, `fmt 320`, `typecheck 302`, `multimod 52` |
| 7 | `diff_opus_probes.ts` | PASS `558/565` + `7` allow (`834 ms`) | PASS `558/565` + `7` allow (`897 ms`) | Gate #1 v2–v4 adversarial probes (`0` unsound/falserej/crash) |
| 8 | `diff_l1_trust.ts` | PASS `49/49` (`81 ms`) | PASS `49/49` (`112 ms`) | `Secret(a)`, `StaticText`, `Schema`, `Write`/`NonIdempotent` FFI, `Schedule.retry` |
| 9 | `diff_eval.ts` | PASS `37/37` (`165 ms`) | PASS `37/37` (`228 ms`) | Native `taut_interp` vs frozen Phase 0A `interpreter.ts` |
| 10 | `diff_js_core.ts` | PASS `52/52` (`382 ms`) | PASS `52/52` (`458 ms`) | 3 cores, 50k TCO+capture, numerics, patterns, mangling, specs, hygiene, determinism |
| 11 | `diff_js_boundary.ts` | PASS `16/16` (`500 ms`) | PASS `16/16` (`568 ms`) | Hostile JS attacks 1–10, `tsc --strict` `.d.ts`, VLQ v3, Astra 501-item `getterCalls === 0`, 100k list, R1/R2/N3/M6/M7/N5/`BigInv` |
| 12 | `diff_gate2_probes.ts` | PASS `63/63` (`839 ms`) | PASS `63/63` (`916 ms`) | All Opus + Astra Gate #2 regressions, NodeNext `.d.mts`, real AST-span VLQ v3, `_internal/` isolation |
| 13 | `fuzz_codegen.ts --seed 42 --programs 500` | PASS `379/379`, `0` disc (`1,917 ms`) | PASS `379/379`, `0` disc (`1,982 ms`) | 3-way randomized generator (Phase 0A vs `taut_interp` vs `taut_js`) |
| 14 | `diff_cache.ts` | PASS `9/9` (`129 ms`) | PASS `9/9` (`183 ms`) | 10-module DAG `.tmi` cache: warm `0 ms` (`1.91`/`1.96 ms` wall), body-only `1 ms` (`3.21`/`3.09 ms` wall) |
| 15 | `diff_audit_cli.ts` | PASS `7/7` (`32 ms`) | PASS `7/7` (`75 ms`) | `spec`, `check --fix`, `query`, single-truth `run`/`test`, `audit` TCB, `audit --diff` (8 findings) |

> **Incremental Build Latency Gates:**
> - Warm no-op rebuild (10-module DAG): **`0 ms` compiler / `1.91 ms` wall (Bun) · `0 ms` / `1.96 ms` wall (Node)** — target `< 15 ms` (**PASS**)
> - Single-module body-only rebuild (10-module DAG): **`1 ms` compiler / `3.21 ms` wall (Bun) · `1 ms` / `3.09 ms` wall (Node)** — target `< 50 ms` (**PASS**)

---

## 3. Dual-Engine V8 & JSC Benchmark Gate (`bench_js_v1.ts` — 12/12 `<= 2.00x`)

Isolated child processes, 64-entry varied input ring buffers, 5 interleaved alternating pairs, median paired ratio, all 5 domain checks active, and output correctness verified outside timing against frozen Phase 0C hand-written exact-arithmetic validated JS baselines:

| Workload | Bun 1.4.5 (JSC) Taut / Hand | Bun Ratio | Node v26.15.1 (V8) Taut / Hand | Node Ratio | Gate |
|---|---|---|---|---|---|
| `ledger.transfer` (facade) | `312.3 ns / 254.8 ns` | **`1.23x`** (`1.226`) | `281.0 ns / 208.8 ns` | **`1.35x`** (`1.346`) | `<= 2.00x` PASS |
| `inventory.reserve` (facade) | `41.1 ns / 23.9 ns` | **`1.72x`** (`1.718`) | `83.4 ns / 52.9 ns` | **`1.58x`** (`1.577`) | `<= 2.00x` PASS |
| `invoice.50 items` (facade) | `1,742.5 ns / 1,440.6 ns` | **`1.21x`** (`1.210`) | `2,988.1 ns / 2,346.8 ns` | **`1.27x`** (`1.273`) | `<= 2.00x` PASS |
| `ledger` (internal fast path) | `11.8 ns / 6.2 ns` | **`1.91x`** (`1.906`) | `12.3 ns / 8.8 ns` | **`1.39x`** (`1.388`) | `<= 2.00x` PASS |
| `inventory` (internal fast path) | `3.4 ns / 3.1 ns` | **`1.11x`** (`1.113`) | `4.4 ns / 3.1 ns` | **`1.40x`** (`1.398`) | `<= 2.00x` PASS |
| `invoice.50` (internal fast path) | `61.0 ns / 54.4 ns` | **`1.12x`** (`1.120`) | `83.2 ns / 44.9 ns` | **`1.85x`** (`1.854`) | `<= 2.00x` PASS |

- **12/12 benchmark gates PASS** (`<= 2.00x` across both V8 and JSC; max ratio `1.91x` on JSC `ledger-internal` and `1.85x` on V8 `invoice-internal`).

---

## 4. `SPEC.md` §8 Phase 1 Exit-Gate Checklist

- [x] Pure stock **Blood `0.0.22+`** implementation (`compiler/pkg/*`: `taut_base`, `taut_syntax`, `taut_core`, `taut_typecheck`, `taut_interp`, `taut_js`, `taut_cache`, `taut_audit`, `taut_driver`).
- [x] Single libc-only native release binary (`3.41 MiB <= 8 MiB`, `/usr/lib/libSystem.B.dylib` only).
- [x] Zero-copy lexer, v3.3 parser, idempotent `tautc fmt`, fail-closed `realm` DAG resolver.
- [x] Full L0/L1 typechecker with resolved `expr_types`, `Secret(a)`, `StaticText`, `Schema(a, rd, re)`, independent `Write`/`NonIdempotent` FFI, `Schedule.retry`, and `200,000`-mutant fuzz gate (`0` unsound, `0` crashes in Commit 52).
- [x] Target-neutral flat-arena `CoreModule` IR & native Reference Interpreter (`taut_interp`) matching frozen Phase 0A `37/37` + 3-way fuzzer `379/379` (`0` discrepancies).
- [x] V8/JSC ESM codegen (`taut_js`) with package-private `_internal/<Mod>.mjs` split, hostile-JS dual-entry public facades, all 5 domain narrowing points, Astra pre-traversal hoisted `Array.len <= N` caps, strict `.d.mts`/`.d.ts` declarations, and real AST-span VLQ v3 sourcemaps.
- [x] Binary 7-fingerprint `.tmi` incremental cache (`taut_cache`, `TMI1` + CRC32C) with `< 15 ms` warm no-op (`0 ms` / `~1.9 ms` wall) and `< 50 ms` body-only rebuild (`1 ms` / `~3.2 ms` wall).
- [x] Transitive TCB ledger, AST/wire diff (`LevelDowngraded`, `RealmWidened`, `ExposureIncreased`, `TrustIncreased`, `SignatureChanged`, `ContractChanged`, `RestPatternAffected`, `WireIncompatible`), private-only `check --fix`, `query`, single-truth `run`, and pure DAG-cached `test` (`taut_audit` + `taut_driver`).
- [x] `phase0/` frozen baseline untouched; `compiler/.blood/` untracked.
- [x] External Review Gate #2 (Opus 5.6 High + Astra 6.3 XHigh) regressions closed in Commit 56 and locked permanently in `diff_gate2_probes.ts` and `fuzz_codegen.ts`.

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
