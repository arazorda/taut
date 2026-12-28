# Taut Phase 5A Exit-Gate Report (v1.0 DX, LSP, VLQ v3 Sourcemaps & Packaging)

> **Status:** **PASS — 71/71 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `6/6` Phase 3A + `5/5` Phase 3B + `4/4` Phase 4 + `3/3` Phase 5A, `317.9 s` total) — v1.0 Release Candidate (Commit 147)**
> **Commit Series:**
> - **Commit 146 (`7a36147`):** Initial Phase 5A / v1.0.0 — native `taut_lsp`, VLQ v3 sourcemaps, `--emit-pkg-json` realm-partitioned `"exports"`, `taut.toml` manifest w/ legacy `[project]` alias, `tautc init` (`core`/`async`/`ui`), file/dir `tautc fmt`, `diff_phase5a.ts`, `run_phase5a_gate.ts`, `tautc-phase5a-c146` (`71/71 PASS`, `7.59 MiB` libc-only).
> - **Commit 147 (this commit):** 3-model external Phase 5A Freeze Confirmation remediation — multiline `Tuple`/`Array` trailing commas + comment-preserving idempotent `format_source`; custom `src_dir` & direct dir file discovery; `build_project_incremental_v2` preserving unchanged modules & custom package name in `package.json` + `./_taut_ui` export; sibling/nested `src_dir` sourcemap source-path rewriting (`../src/...`, `../../src/...`, `../../lib/...`, `../../../lib/...` with `"sourceRoot":""` preserved); `taut_lsp` `.tmi` FP7 freshness (`Stale (re-verify)` on disk/unsaved `didChange`), custom `cache_dir`, `Proved (bare)` vs `Proved (module)`, UTF-16 `position.character` indexing, `Content-Length: abc` resync, `workspaceFolders[0].uri` fallback, removed unimplemented `Core.*` completions, `format_source` integration; `tautc test` executing `TopDecl.Test`; `init` full-file preflight & `fmt --check`-clean templates; `manifest` defaulting `sourcemap = true`, rejecting duplicate keys & leading-zero ints; `tautc fmt`/`lsp --stdio`/`lock`/`cache clean`/`--no-*` overrides/`--stdin --no-sourcemap` pruning; `tautc-phase5a-c147`.
> **Baseline:** `phase4-freeze` (`7aabe66`, Commit 145, unanimous 3/3 external APPROVE)
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase5a` (`package.json` → `compiler/tests/run_phase5a_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`), and `compiler/PHASE4_REPORT.md` (`phase4-freeze` `7aabe66`) untouched.

---

## 1. Architecture & Deliverables Overview

Phase 5A completes Taut's v1.0 developer experience without altering runtime semantics, proof soundness, or public JS boundary checks, while staying **`384,061 B` under the `8.00 MiB` libc-only binary cap**:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `compiler/pkg/taut_syntax/src/fmt.blood` | 1,728 | Multiline `Tuple`/`Array` trailing commas + `format_source(src)` preserving full-line/inline/EOF `--` comments (skips `--` inside strings, idempotent) |
| `compiler/pkg/taut_syntax/src/syntax_tests.blood` | 520 | Tests for multiline tuple formatting, `--` comment preservation, and idempotency |
| `compiler/pkg/taut_core/src/module_graph.blood` | 273 | `collect_tt_files_in_src(root, src_dir)` and `collect_tt_files_direct(dir)` |
| `compiler/pkg/taut_js/src/sourcemap.blood` | 352 | VLQ v3 sourcemap generator: `"sourceRoot":""`, `_internal` map `"file":"<Mod>.mjs"`, decl spans (`domain`/`opaque`/`fn`/`view`) |
| `compiler/pkg/taut_js/src/emit_module.blood` | 2,487 | Threads `emit_sourcemap` through `build_js_files_only_ex_opt_sm(..., emit_sourcemap)` and prepends `../` on relative `_internal` source paths |
| `compiler/pkg/taut_js/src/js_tests.blood` | 1,726 | Unit tests for sourcemap fields, decl spans, `_internal` paths, and `--no-sourcemap` omission |
| `compiler/pkg/taut_cache/src/incremental.blood` | 2,570 | `build_project_incremental_v2(..., pkg_name, src_dir)`, `emit_package_json_bytes_ex(..., include_ui_runtime)` exporting `./_taut_ui`, `:sm=0` cache key isolation, `prune_stale_tautc_sourcemaps`, `rel_root_prefix`/`patch_sourcemap_src_prefix` (handles `./` and custom `src_dir`) |
| `compiler/pkg/taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase5a-c147"` |
| `compiler/pkg/taut_cache/src/cache_tests.blood` | 610 | Cache version, `:sm=0` isolation, `package.json` `"exports"`, handwritten map preservation, and `P147-D` nested `src_dir`/`out_dir` sourcemap tests |
| `compiler/pkg/taut_lsp/package.blood` | 12 | New workspace member package `taut_lsp` (matched by `workspace.blood` `members: ["pkg/*"]`) |
| `compiler/pkg/taut_lsp/src/jsonrpc.blood` | 688 | Zero-dependency JSON-RPC 2.0 `Content-Length` stdio framing with resync recovery on malformed `Content-Length` headers |
| `compiler/pkg/taut_lsp/src/lsp_server.blood` | 1,755 | `taut_lsp.run_lsp_stdio() -> u8` advertising & implementing: `textDocumentSync` (`openClose`/full `change`/`save`) + `publishDiagnostics`, `hover` (`.tmi` v3 FP7 freshness: `Proved (bare)` / `Proved (module)` / `Stale (re-verify)` + custom `cache_dir`), `definition`, `documentSymbol`, `completion` (dot-trigger `.` incl. unparseable mid-edit `Mod.`), `formatting` (comment-preserving `format_source`), `codeAction` (comment-preserving format quick-fix), `codeLens` (assurance level + `.tmi` badge), plus `initialize` (`workspaceFolders[0].uri` fallback) / `shutdown` / `exit` (`0u8` after `shutdown`, `1u8` on unexpected EOF) and `-32601` unknown method; UTF-16 `position.character` indexing |
| `compiler/pkg/taut_lsp/src/lsp_tests.blood` | 329 | Unit tests covering JSON-RPC framing & resync, `workspaceFolders[0].uri`, custom `cache_dir`, `Proved (bare)` vs `Proved (module)`, unsaved `didChange` -> `Stale (re-verify)`, UTF-16 `"🚀é"` / `"日本語🚀café"`, comment-preserving `formatting`/`codeAction`, and removed nonexistent `Array` builtins |
| `compiler/pkg/taut_audit/src/test_runner.blood` | 1,428 | `run_project_tests_in_src` executes `TopDecl.Test` declarations (via `run_project_sim_tests_in_src` with `enabled: false`, skipping `Simulate`) and supports custom `src_dir` |
| `compiler/pkg/taut_audit/src/check_fix.blood` | 1,164 | `check_project_with_fix_in_src` with `real_paths` for accurate `--fix` writes on custom `src_dir` |
| `compiler/pkg/taut_driver/package.blood` | 18 | Adds `Dep { name: "taut_lsp" }` |
| `compiler/pkg/taut_driver/src/manifest.blood` | 457 | Zero-dependency `taut.toml` parser (`[package]` + legacy `[project]` alias sharing `seen_pkg`, `[build]`, `[verify]`, `[test]`), default `sourcemap = true`, rejects duplicate keys, leading-zero ints (`01`/`0_1`), bad underscores (`_1`/`1_`/`1__0`), unknown sections/keys, bad types, bad `test.runtime`, unterminated strings |
| `compiler/pkg/taut_driver/src/init_cli.blood` | 393 | `tautc init [<dir>] [--name <pkg>] [--template <core\|async\|ui>] [--force] [--json]`, full destination preflight before writing, strict exit `2` on missing values / unknown `-*` flags, `init_json_escape`, 3 `fmt --check`-clean templates (`core` L3 ledger+`test`, `async` L1 server+`Scope`/`Ref`/`simulate`, `ui` L3 counter `machine`+`view`) |
| `compiler/pkg/taut_driver/src/main.blood` | 1,653 | Wires `tautc lsp [--stdio]`, `tautc init`, file/dir `tautc fmt [--check\|--write]` (rejects unknown `-*` flags & missing dir, uses `collect_tt_files_direct` + `format_source`), `taut.toml` defaults + `--no-opt`/`--no-verified`/`--no-emit-pkg-json`/`--no-z3-only`/`--no-sourcemap` overrides, post-manifest `--erase-proved-checks` check, `src_dir`/`cache_dir` wiring across `check`/`test`/`audit`/`build`/`cache clean`, `build_project_incremental_v2`, `--stdin --no-sourcemap` pruning & `--stdin --emit-pkg-json`, `tautc 1.0.0` |
| `compiler/pkg/taut_driver/src/verify_cli.blood` | 1,230 | Loads `taut.toml` `src_dir` and `[verify]` defaults (`seed`/`rlimit`/`z3_only` + `--no-z3-only`) for both `tautc verify` and `tautc lock` |
| `compiler/tests/diff_phase5a.ts` | 778 | Dual-runtime Phase 5A suite §1–§4 (`141/141` Bun, `142/142` Node): VLQ v3 sourcemaps + real-file resolution (incl. `P147-D` nested `out/dist` + `src_dir="lib"`) + `--stdin` pruning/`package.json`, partial incremental `package.json` + `./_taut_ui` + blocked `_internal/*`, live `tautc lsp --stdio` + stale `.tmi` + UTF-16 + comment formatting + `Content-Length: abc` resync, all 3 `init` templates `fmt --check`-clean, broken `core` `tautc test` exit `1`, `taut.toml` validation & overrides, `fmt`, `cache clean`, `tautc 1.0.0` |
| `compiler/tests/run_phase5a_gate.ts` | 899 | Master 71-step Phase 5A exit-gate runner (`bun run test:phase5a`) |
| `README.md` | 93 | Updated v1.0 quickstart (distinguishing `core`/`ui` L3 vs `async` L1) and measured metrics |

---

## 2. Compiler Health, Sanitizers, Release Binary & Runtime Sizes

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`6 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | **`167/167 passed`** (`executed=42, cached=125, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`167/167 passed`** (`executed=167, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`167/167 passed`** (`executed=167, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`7.63 MiB`** (`8,004,547 B`, **`384,061 B` headroom**) | `<= 8 MiB` (`8,388,608 B`) | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (libc-only=`true`) | libc-only | PASS |
| Build time / RSS (cached incremental Blood build) | `run_phase5a_gate.ts` release build | **`592 ms`** (`592.2 ms`), **`peakRSS = 355.7 MiB`** (`373,014,528 B`) | measured | PASS |
| Non-UI sync UI/RPC cost | `SyncOnly` | **`0 B`** (`syncLeak = false`) | `0 B` | PASS |
| Async-only UI/RPC cost | `AsyncOnly` (`uses { Async }`, no UI/RPC) | **`0 B`** (`asyncHasAsync = true`, `asyncLeakUiRpc = false`) | `0 B` | PASS |
| `_taut_ui.mjs` size | `gzip -9` | **`9,251 B` raw / `4,666 B` gz** | `<= 4,736 B` gz | PASS |
| `_taut_rpc.mjs` size | `gzip -9` | **`2,689 B` raw / `1,348 B` gz** | `<= 1,536 B` gz | PASS |
| `_taut_async.mjs` / `_taut_sim.mjs` | `gzip -9` | **`2,523 B` / `4,257 B` gz** (`6,780 B` combined) | `<= 7,168 B` gz | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun baseline bench (`JSC`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.91x`** (`ledger(f):1.15x inventory(f):1.31x invoice(f):1.17x ledger(i):1.91x inventory(i):1.21x invoice(i):0.95x`) | `<= 2.00x` | PASS |
| Node baseline bench (`V8`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.88x`** (`ledger(f):1.29x inventory(f):1.41x invoice(f):1.25x ledger(i):1.44x inventory(i):1.88x invoice(i):1.36x`) | `<= 2.00x` | PASS |

---

## 3. Phase 4 Optimization Benchmarks (Re-Verified in Gate `71/71`)

### 3.1 Bun `1.4.5` (JSC) — Peak `Opt/Hand = 1.309x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `310.2 ns` | `294.4 ns` | `264.8 ns` | `1.054x` | **`1.112x`** | PASS |
| `inventory.reserve (facade)` | `33.0 ns` | `32.6 ns` | `24.9 ns` | `1.013x` | **`1.309x`** | PASS |
| `invoice.50 items (facade)` | `1,781.5 ns` | `1,766.2 ns` | `1,549.8 ns` | `1.009x` | **`1.140x`** | PASS |
| `ledger (internal fast path)` | `12.4 ns` | `6.2 ns` | `6.3 ns` | **`1.997x`** | **`0.987x`** | PASS |
| `inventory (internal fast path)` | `3.5 ns` | `3.0 ns` | `3.1 ns` | **`1.169x`** | **`0.969x`** | PASS |
| `invoice.50 (internal fast path)` | `52.4 ns` | `43.3 ns` | `51.0 ns` | **`1.211x`** | **`0.848x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `19,011.0 ns` | `739.8 ns` | `749.2 ns` | `0.039x` | **`25.7x` faster** | **`0.988x`** | PASS |
| `map \|> all (1k internal, fused)` | `14,544.3 ns` | `715.6 ns` | `663.5 ns` | `0.049x` | **`20.3x` faster** | **`1.078x`** | PASS |

### 3.2 Node `v26.15.1` (V8 `14.6.202.34-node.59`) — Peak `Opt/Hand = 1.382x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `268.3 ns` | `243.1 ns` | `211.8 ns` | `1.104x` | **`1.148x`** | PASS |
| `inventory.reserve (facade)` | `77.0 ns` | `74.7 ns` | `54.1 ns` | `1.030x` | **`1.382x`** | PASS |
| `invoice.50 items (facade)` | `2,996.8 ns` | `3,028.6 ns` | `2,385.7 ns` | `0.989x` | **`1.270x`** | PASS |
| `ledger (internal fast path)` | `12.1 ns` | `2.8 ns` | `9.0 ns` | **`4.412x`** | **`0.307x`** | PASS |
| `inventory (internal fast path)` | `4.2 ns` | `2.7 ns` | `2.9 ns` | **`1.546x`** | **`0.938x`** | PASS |
| `invoice.50 (internal fast path)` | `56.3 ns` | `30.5 ns` | `45.1 ns` | **`1.846x`** | **`0.677x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `3,854.9 ns` | `553.6 ns` | `559.3 ns` | `0.144x` | **`7.0x` faster** | **`0.990x`** | PASS |
| `map \|> all (1k internal, fused)` | `3,559.2 ns` | `560.3 ns` | `569.1 ns` | `0.157x` | **`6.4x` faster** | **`0.985x`** | PASS |

---

## 4. Master Phase 5A Exit Gate (`bun run test:phase5a` — `71/71` Steps, `317.9 s`)

### 4.1 Phase 5A Steps (`3/3` PASS)

| Step | Runtime / Check | Measured Result | Elapsed | Status |
|---|---|---|---:|---|
| `bun: diff_phase5a.ts` | Bun `1.4.5` (JSC) | `PASS diff_phase5a (bun): 141/141 checks, zombieZ3=0` | `400 ms` | PASS |
| `node: diff_phase5a.ts` | Node `v26.15.1` (V8) | `PASS diff_phase5a (node): 142/142 checks, zombieZ3=0` | `473 ms` | PASS |
| `zero zombie z3 processes` | PID-scoped runner tree | `0 zombie z3 processes (runner PID tree)` | `21 ms` | PASS |

### 4.2 Regression Steps (`68/68` PASS)

- **Phase 4 (`4/4` PASS):** `diff_phase4.ts` (`574/574` Bun `959 ms`, `580/580` Node `1,386 ms`, `0` V8 deopts, `zombieZ3=0`), `bench_phase4.ts` (`peak Opt/Hand`: Bun `1.309x` `60,015 ms`, Node `1.382x` `36,199 ms`, `markers = 2`).
- **Phase 3B (`5/5` PASS):** `diff_phase3b.ts` **`558/558`** (Bun `1,489 ms` & Node `1,525 ms`, `zombieZ3=0`), `checkout_ui` (`L3 = 3/3 Proved`, `witnesses = 4`, `lowered = 1`, `56 ms`), `shadcn_wrappers` (`10` wrappers, max `18 LOC`, `build = true`, `tsc = OK`, `13 .d.mts`, `327 ms`), `ui/rpc` runtime sizes (`sync = 0 B`, `asyncOnly = 0 B`, `ui = 4,666 B gz`, `rpc = 1,348 B gz`, `9 ms`).
- **Phase 3A (`6/6` PASS):** `diff_phase3a.ts` **`417/417`** (Bun `1,017 ms` & Node `1,146 ms`, `zombieZ3=0`), async/sim runtime sizes (`syncAsync = 0 B`, `async = 2,523 B gz`, `sim = 4,257 B gz`, `total = 6,780 B / 7,168 B gz`, `5 ms`), `order_service.tt` L3 `verify --ci` (`reserve_cas = Proved`, `order_total = Proved`, `40 ms`), `sim_races.tt` `--sim --dpor --shrink` (Bun `53 ms` & Node `82 ms`, `bug=false(sw=3), cas_fixed=true`).
- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `6,650 ms` & Node `6,704 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,653 ms` & Node `1,654 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `63 ms`, `inventory` `55 ms`, `invoice` `148 ms`, `checkout_machine` `99 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** `blood check --all-errors` (`6 ms`), `blood test` (`167/167`, `10,089 ms`), `blood test --asan` (`167/167`, `13,490 ms`), `blood test --ubsan` (`167/167`, `6,929 ms`), release build (`7.63 MiB` libc-only, `592 ms`, `peakRSS = 355.7 MiB` cached incremental), `diff_numerics` (`5,245`), `diff_syntax`, `diff_resolve` (`26`), `diff_typecheck_decls` (`42`), `diff_typecheck` (`918`), `diff_corpus` (`multimod 52`, `0` mismatches), `diff_opus_probes` (`555/565`, `10` allow), `diff_l1_trust` (`59`), `diff_eval` (`818`), `diff_js_core` (`52`), `diff_js_boundary` (`20`), `diff_gate2_probes` (`1,328`), `diff_matrix` (`2,506`), `fuzz_typecheck` (`24,500` ×2 + seeds `860001` `24,092` & `5550123` `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen` (`500` / `447`, `0` disc), `diff_cache` (`26` tests, warm `2 ms`, body `3 ms`), `diff_audit_cli` (`15`), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.91x` / Node `1.88x`).

---

## 5. Known Deferred Items / Non-Blocking Notes

- `taut_lsp/src/jsonrpc.blood:226` `jp_parse_num` returns `0i64` on integer overflow (non-blocking nit).
- LSP `references` and `rename` providers are intentionally not implemented in Phase 5A (8 advertised capability groups + lifecycle/`-32601` listed above).
- Carried forward from Phase 4: `Array.filter`/`Array.any` codegen/fusion hooks await wiring in `taut_typecheck`/`taut_interp` (`Array.sum_by` remains contract-only); `vcgen.blood` does not yet emit universal element-domain axioms for `Array(Int)` / `Array(Domain)` parameters on `Array.get` return-range VCs.
