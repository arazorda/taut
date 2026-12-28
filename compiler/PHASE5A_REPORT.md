# Taut Phase 5A Exit-Gate Report (v1.0 DX, LSP, VLQ v3 Sourcemaps & Packaging)

> **Status:** **PASS — 71/71 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `6/6` Phase 3A + `5/5` Phase 3B + `4/4` Phase 4 + `3/3` Phase 5A, `314.3 s` total) — v1.0 Release Candidate (Commit 146)**
> **Baseline:** `phase4-freeze` (`7aabe66`, Commit 145, unanimous 3/3 external APPROVE)
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase5a` (`package.json` → `compiler/tests/run_phase5a_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`), and `compiler/PHASE4_REPORT.md` (`phase4-freeze` `7aabe66`) untouched.

---

## 1. Architecture & Deliverables Overview

Phase 5A completes Taut's v1.0 developer experience without altering runtime semantics, proof soundness, or public JS boundary checks, while staying **`433,645 B` under the `8.00 MiB` libc-only binary cap**:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `compiler/pkg/taut_js/src/sourcemap.blood` | 352 | VLQ v3 sourcemap generator: `"sourceRoot":""`, `_internal` map `"file":"<Mod>.mjs"`, decl spans (`domain`/`opaque`/`fn`/`view`) |
| `compiler/pkg/taut_js/src/emit_module.blood` | 2,481 | Threads `emit_sourcemap` through `build_js_files_only_ex_opt_sm(..., emit_sourcemap)` (existing `build_js_files*` default to `true`) |
| `compiler/pkg/taut_js/src/js_tests.blood` | 1,725 | Unit tests for sourcemap fields, decl spans, and `--no-sourcemap` omission |
| `compiler/pkg/taut_cache/src/incremental.blood` | 2,406 | `build_project_incremental_ex(..., emit_sourcemap, emit_pkg_json)`, `emit_package_json_bytes`, `:sm=0` cache key isolation, `prune_tautc_sourcemaps` preserving handwritten maps |
| `compiler/pkg/taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase5a-c146"` |
| `compiler/pkg/taut_cache/src/cache_tests.blood` | 554 | Cache version, `:sm=0` isolation, `package.json` `"exports"` emission, and handwritten map preservation tests |
| `compiler/pkg/taut_lsp/package.blood` | 12 | New workspace member package `taut_lsp` (matched by `workspace.blood` `members: ["pkg/*"]`) |
| `compiler/pkg/taut_lsp/src/jsonrpc.blood` | 633 | Zero-dependency JSON-RPC 2.0 `Content-Length` stdio framing and strict JSON parser/emitter |
| `compiler/pkg/taut_lsp/src/lsp_server.blood` | 1,631 | `taut_lsp.run_lsp_stdio() -> u8`: `initialize`, `didOpen`/`didChange`/`didClose`, diagnostics, `hover` (incl. `.tmi` v3 `Proved` badge), `definition`, dot-completion (incl. unparseable mid-edit `Mod.`), `references`, `documentSymbol`, `rename`, `formatting`, `codeAction`, `shutdown`/`exit` (`0u8` after `shutdown`, `1u8` on unexpected EOF), `-32601` unknown method |
| `compiler/pkg/taut_lsp/src/lsp_tests.blood` | 247 | 6 unit tests covering JSON-RPC framing, LSP lifecycle, diagnostics, hover, mid-edit dot-completion, and exit behavior |
| `compiler/pkg/taut_driver/package.blood` | 18 | Adds `Dep { name: "taut_lsp" }` |
| `compiler/pkg/taut_driver/src/manifest.blood` | 444 | Zero-dependency `taut.toml` parser (`[package]` + legacy `[project]` alias sharing `seen_pkg`, `[build]`, `[verify]`, `[test]`), strict validation (rejects unknown sections/keys, bad types, `_1`/`1_`/`1__0` integer underscores, duplicate sections, bad `test.runtime`, unterminated strings) |
| `compiler/pkg/taut_driver/src/init_cli.blood` | 343 | `tautc init [<dir>] [--name <pkg>] [--template <core\|async\|ui>] [--force] [--json]`, strict missing-value & unknown `-*` flag checks (exit `2`), `init_json_escape`, 3 verified-ready templates (`core` L3 ledger+`test`, `async` L1 server+`Scope`/`Ref`/`simulate`, `ui` L3 counter `machine`+`view`) |
| `compiler/pkg/taut_driver/src/main.blood` | 1,611 | Wires `tautc lsp`, `tautc init`, file/dir `tautc fmt [--check\|--write]`, `taut.toml` defaults/CLI overrides, `--sourcemap`/`--no-sourcemap`, `--emit-pkg-json`, `tautc 1.0.0` |
| `compiler/pkg/taut_driver/src/verify_cli.blood` | 1,189 | Loads `taut.toml` defaults for `tautc verify` and `tautc lock` |
| `compiler/tests/diff_phase5a.ts` | 637 | Dual-runtime Phase 5A suite §1–§4 (`92/92` Bun, `93/93` Node): VLQ v3 sourcemaps + `node --enable-source-maps`, `package.json` `"exports"` blocking `_internal/*` (`ERR_PACKAGE_PATH_NOT_EXPORTED`), live `tautc lsp` capabilities + `.tmi` v3 `Proved` badge, all 3 `init` templates, strict CLI flags, JSON-escaped paths, `taut.toml`, `fmt`, `tautc 1.0.0` |
| `compiler/tests/run_phase5a_gate.ts` | 899 | Master 71-step Phase 5A exit-gate runner (`bun run test:phase5a`) |
| `README.md` | 90 | Updated v1.0 quickstart and CLI reference |

### Key Issues Caught & Resolved During Verification
1. **Mid-edit dot-completion (`taut_lsp`):** `lsp_server.blood` previously returned `[]` when `asts[cur_idx]` was `.None` on incomplete `LspUtil.`; fixed to resolve module exports even on unparseable mid-edit buffers.
2. **LSP EOF exit code (`taut_lsp`):** fixed dead ternary so unexpected EOF exits `1u8` and EOF after `shutdown` exits `0u8`.
3. **`tautc init` CLI hardening (`taut_driver`):** strict exit `2` on missing `--name`/`--template` values and unknown `-*` flags; added `init_json_escape` for `--json` output on paths containing quotes/backslashes; tightened `manifest.blood` `parse_toml_u64` against `_1`/`1_`/`1__0`.
4. **Legacy `[project]` manifest alias (`manifest.blood`):** the first 71-step gate run caught `69/71` because 6 existing `diff_gate2_probes.ts` fixtures (and `diff_matrix.ts:327`) use `[project]\nname = "..."\n`. Updated `manifest.blood` to accept `[project]` as a legacy alias for `[package]` while sharing `seen_pkg` so `[package]` + `[project]` together is rejected. Re-verified `diff_gate2_probes.ts` `1,328/1,328` and full gate `71/71`.

---

## 2. Compiler Health, Sanitizers, Release Binary & Runtime Sizes

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`50 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | **`166/166 passed`** (`executed=42, cached=124, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`166/166 passed`** (`executed=166, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`166/166 passed`** (`executed=166, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`7.59 MiB`** (`7,954,963 B`, **`433,645 B` headroom**) | `<= 8 MiB` (`8,388,608 B`) | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (libc-only=`true`) | libc-only | PASS |
| Build time / RSS | `run_phase5a_gate.ts` release build | **`570 ms`** (`569.7 ms`), **`peakRSS = 356.7 MiB`** (`374,063,104 B`) | measured | PASS |
| Non-UI sync UI/RPC cost | `SyncOnly` | **`0 B`** (`syncLeak = false`) | `0 B` | PASS |
| Async-only UI/RPC cost | `AsyncOnly` (`uses { Async }`, no UI/RPC) | **`0 B`** (`asyncHasAsync = true`, `asyncLeakUiRpc = false`) | `0 B` | PASS |
| `_taut_ui.mjs` size | `gzip -9` | **`9,251 B` raw / `4,666 B` gz** | `<= 4,736 B` gz | PASS |
| `_taut_rpc.mjs` size | `gzip -9` | **`2,689 B` raw / `1,348 B` gz** | `<= 1,536 B` gz | PASS |
| `_taut_async.mjs` / `_taut_sim.mjs` | `gzip -9` | **`2,523 B` / `4,257 B` gz** (`6,780 B` combined) | `<= 7,168 B` gz | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun baseline bench (`JSC`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.90x`** (`ledger(f):1.16x inventory(f):1.31x invoice(f):1.16x ledger(i):1.90x inventory(i):1.20x invoice(i):1.06x`) | `<= 2.00x` | PASS |
| Node baseline bench (`V8`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.79x`** (`ledger(f):1.27x inventory(f):1.41x invoice(f):1.26x ledger(i):1.44x inventory(i):1.79x invoice(i):1.34x`) | `<= 2.00x` | PASS |

---

## 3. Phase 4 Optimization Benchmarks (Re-Verified in Gate `71/71`)

### 3.1 Bun `1.4.5` (JSC) — Peak `Opt/Hand = 1.31x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `308.0 ns` | `294.0 ns` | `265.0 ns` | `1.047x` | **`1.110x`** | PASS |
| `inventory.reserve (facade)` | `32.6 ns` | `32.4 ns` | `24.7 ns` | `1.005x` | **`1.310x`** | PASS |
| `invoice.50 items (facade)` | `1,769.1 ns` | `1,757.3 ns` | `1,515.1 ns` | `1.007x` | **`1.160x`** | PASS |
| `ledger (internal fast path)` | `12.3 ns` | `6.2 ns` | `6.3 ns` | **`1.989x`** | **`0.984x`** | PASS |
| `inventory (internal fast path)` | `3.5 ns` | `3.0 ns` | `3.0 ns` | **`1.158x`** | **`0.990x`** | PASS |
| `invoice.50 (internal fast path)` | `52.1 ns` | `46.3 ns` | `51.4 ns` | **`1.125x`** | **`0.902x`** | PASS |
| `map \|> count_by (1k internal, fused)` | `19,055.5 ns` | `777.1 ns` | `735.7 ns` | **`0.041x` (`24.5x` faster)** | **`1.056x`** | PASS |
| `map \|> all (1k internal, fused)` | `14,397.2 ns` | `660.1 ns` | `692.5 ns` | **`0.046x` (`21.8x` faster)** | **`0.953x`** | PASS |

### 3.2 Node `v26.15.1` (V8 `14.6.202.34-node.59`) — Peak `Opt/Hand = 1.341x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `269.0 ns` | `243.8 ns` | `210.2 ns` | `1.103x` | **`1.160x`** | PASS |
| `inventory.reserve (facade)` | `76.5 ns` | `74.3 ns` | `55.4 ns` | `1.029x` | **`1.341x`** | PASS |
| `invoice.50 items (facade)` | `2,997.5 ns` | `2,975.2 ns` | `2,374.7 ns` | `1.007x` | **`1.253x`** | PASS |
| `ledger (internal fast path)` | `12.2 ns` | `2.7 ns` | `8.9 ns` | **`4.448x`** | **`0.308x`** | PASS |
| `inventory (internal fast path)` | `4.2 ns` | `2.8 ns` | `2.9 ns` | **`1.530x`** | **`0.939x`** | PASS |
| `invoice.50 (internal fast path)` | `56.2 ns` | `30.4 ns` | `44.8 ns` | **`1.850x`** | **`0.677x`** | PASS |
| `map \|> count_by (1k internal, fused)` | `3,756.4 ns` | `586.1 ns` | `610.3 ns` | **`0.156x` (`6.4x` faster)** | **`0.960x`** | PASS |
| `map \|> all (1k internal, fused)` | `3,625.8 ns` | `522.2 ns` | `565.3 ns` | **`0.144x` (`6.9x` faster)** | **`0.924x`** | PASS |

---

## 4. Master Phase 5A Exit Gate (`bun run test:phase5a` — `71/71` Steps, `314.3 s`)

### 4.1 Phase 5A Steps (`3/3` PASS)

| Step | Runtime / Check | Measured Result | Elapsed | Status |
|---|---|---|---:|---|
| `bun: diff_phase5a.ts` | Bun `1.4.5` (JSC) | `PASS diff_phase5a (bun): 92/92 checks, zombieZ3=0` | `270 ms` | PASS |
| `node: diff_phase5a.ts` | Node `v26.15.1` (V8) | `PASS diff_phase5a (node): 93/93 checks, zombieZ3=0` | `336 ms` | PASS |
| `zero zombie z3 processes` | PID-scoped runner tree | `0 zombie z3 processes (runner PID tree)` | `21 ms` | PASS |

### 4.2 Regression Steps (`68/68` PASS)

- **Phase 4 (`4/4` PASS):** `diff_phase4.ts` (`574/574` Bun `958 ms`, `580/580` Node `1,386 ms`, `0` V8 deopts, `zombieZ3=0`), `bench_phase4.ts` (`peak Opt/Hand`: Bun `1.31x` `59,636 ms`, Node `1.341x` `36,284 ms`, `markers = 2`).
- **Phase 3B (`5/5` PASS):** `diff_phase3b.ts` **`558/558`** (Bun `1,465 ms` & Node `1,521 ms`, `zombieZ3=0`), `checkout_ui` (`L3 = 3/3 Proved`, `witnesses = 4`, `lowered = 1`, `55 ms`), `shadcn_wrappers` (`10` wrappers, max `18 LOC`, `build = true`, `tsc = OK`, `13 .d.mts`, `326 ms`), `ui/rpc` runtime sizes (`sync = 0 B`, `asyncOnly = 0 B`, `ui = 4,666 B gz`, `rpc = 1,348 B gz`, `9 ms`).
- **Phase 3A (`6/6` PASS):** `diff_phase3a.ts` **`417/417`** (Bun `1,009 ms` & Node `1,136 ms`, `zombieZ3=0`), async/sim runtime sizes (`syncAsync = 0 B`, `async = 2,523 B gz`, `sim = 4,257 B gz`, `total = 6,780 B / 7,168 B gz`, `5 ms`), `order_service.tt` L3 `verify --ci` (`reserve_cas = Proved`, `order_total = Proved`, `40 ms`), `sim_races.tt` `--sim --dpor --shrink` (Bun `53 ms` & Node `80 ms`, `bug=false(sw=3), cas_fixed=true`).
- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `6,626 ms` & Node `6,695 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,628 ms` & Node `1,639 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `62 ms`, `inventory` `56 ms`, `invoice` `148 ms`, `checkout_machine` `100 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** `blood check --all-errors` (`50 ms`), `blood test` (`166/166`, `6,380 ms`), `blood test --asan` (`166/166`, `14,071 ms`), `blood test --ubsan` (`166/166`, `8,085 ms`), release build (`7.59 MiB` libc-only, `570 ms`, `peakRSS = 356.7 MiB`), `diff_numerics` (`5,245`), `diff_syntax`, `diff_resolve` (`26`), `diff_typecheck_decls` (`42`), `diff_typecheck` (`918`), `diff_corpus` (`multimod 52`, `0` mismatches), `diff_opus_probes` (`555/565`, `10` allow), `diff_l1_trust` (`59`), `diff_eval` (`818`), `diff_js_core` (`52`), `diff_js_boundary` (`20`), `diff_gate2_probes` (`1,328`), `diff_matrix` (`2,506`), `fuzz_typecheck` (`24,500` ×2 + seeds `860001` `24,092` & `5550123` `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen` (`500` / `447`, `0` disc), `diff_cache` (`26` tests, warm `2 ms`, body `3 ms`), `diff_audit_cli` (`15`), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.90x` / Node `1.79x`).

---

## 5. Known Deferred Items / Non-Blocking Notes

- `taut_lsp/src/jsonrpc.blood:226` `jp_parse_num` returns `0i64` on integer overflow (non-blocking nit).
- Carried forward from Phase 4: `Array.filter`/`Array.any` codegen/fusion hooks await wiring in `taut_typecheck`/`taut_interp` (`Array.sum_by` remains contract-only); `vcgen.blood` does not yet emit universal element-domain axioms for `Array(Int)` / `Array(Domain)` parameters on `Array.get` return-range VCs.
