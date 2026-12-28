# Taut Phase 5A Exit-Gate Report (v1.0 DX, LSP, VLQ v3 Sourcemaps & Packaging)

> **Status:** **PASS — 71/71 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `6/6` Phase 3A + `5/5` Phase 3B + `4/4` Phase 4 + `3/3` Phase 5A, `319.7 s` total) — v1.0 Release Candidate (Commit 148)**
> **Commit Series:**
> - **Commit 146 (`7a36147`):** Initial Phase 5A / v1.0.0 — native `taut_lsp`, VLQ v3 sourcemaps, `--emit-pkg-json` realm-partitioned `"exports"`, `taut.toml` manifest w/ legacy `[project]` alias, `tautc init` (`core`/`async`/`ui`), file/dir `tautc fmt`, `diff_phase5a.ts`, `run_phase5a_gate.ts`, `tautc-phase5a-c146` (`71/71 PASS`, `7.59 MiB` libc-only).
> - **Commit 147 (`5ba3502`):** First 3-model external audit remediation — multiline `Tuple`/`Array` trailing commas + comment-preserving `format_source`; custom `src_dir` & direct dir file discovery; `build_project_incremental_v2` preserving unchanged modules & custom package name in `package.json` + `./_taut_ui` export; sibling/nested `src_dir` sourcemap source-path rewriting (`"sourceRoot":""` preserved); `taut_lsp` FP7 freshness, custom `cache_dir`, UTF-16 `position.character`, `Content-Length: abc` resync, `workspaceFolders[0].uri`, cleaned `Core.*` completions; `tautc test` executing `TopDecl.Test`; `init` full preflight & `fmt --check`-clean templates; `manifest` `sourcemap = true` default, duplicate-key & leading-zero rejection; `tautc-phase5a-c147` (`71/71 PASS`, `7.63 MiB` libc-only).
> - **Commit 148 (this commit):** Final 3-model external audit remediation — O(N) non-comma token-stream aligned comment preservation in `fmt.blood` (all 6 position/re-parse/idempotency reproducers); entry-normalized `eff_src`, exact cwd-aware `rel_root_prefix_with_cwd` via `/bin/pwd -P` (fixing stale `$PWD` & macOS `/private/var/` <-> `/var/`), `lead_up` ordering fix for sibling `_internal`, and `eff_src` + `rel_pfx` cache keying; transitive `.tmi` FP7 freshness (`is_tmi_fresh_transitive`, 0 Z3) + inline `#` comments in `taut_lsp`; `_taut_ui.mjs`/`_taut_rpc.mjs` emission inside `test_runner.blood`; complete `src_dir` wiring across `run`, `query` (incl. `--lowered`), `mutate-spec`, `audit --diff`, and `audit --diff --z3`; `manifest` + `cache clean` safety guards refusing unsafe dirs, project roots (`taut.toml`/`.git`/`src`/`${norm_src}`), and any dir containing `.tt` files (`P148-A`); `tautc-phase5a-c148`.
> **Baseline:** `phase4-freeze` (`7aabe66`, Commit 145, unanimous 3/3 external APPROVE)
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase5a` (`package.json` → `compiler/tests/run_phase5a_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`), and `compiler/PHASE4_REPORT.md` (`phase4-freeze` `7aabe66`) untouched.

---

## 1. Architecture & Deliverables Overview

Phase 5A completes Taut's v1.0 developer experience without altering runtime semantics, proof soundness, or public JS boundary checks, while staying **`351,021 B` under the `8.00 MiB` libc-only binary cap**:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `compiler/pkg/taut_syntax/src/fmt.blood` | 1,735 | Multiline `Tuple`/`Array` trailing commas + O(N) non-comma token-stream aligned `format_source(src)` preserving full-line/inline/EOF `--` comments (skips `--` inside strings, lossless & idempotent) |
| `compiler/pkg/taut_syntax/src/syntax_tests.blood` | 592 | All 6 exact comment-position, multiline tuple, re-parse, and idempotency tests |
| `compiler/pkg/taut_core/src/module_graph.blood` | 273 | `collect_tt_files_in_src(root, src_dir)` and `collect_tt_files_direct(dir)` |
| `compiler/pkg/taut_js/src/sourcemap.blood` | 352 | VLQ v3 sourcemap generator: `"sourceRoot":""`, `_internal` map `"file":"<Mod>.mjs"`, decl spans (`domain`/`opaque`/`fn`/`view`) |
| `compiler/pkg/taut_js/src/emit_module.blood` | 2,487 | Threads `emit_sourcemap` through `build_js_files_only_ex_opt_sm(..., emit_sourcemap)` and prepends `../` on relative `_internal` source paths |
| `compiler/pkg/taut_js/src/js_tests.blood` | 1,726 | Unit tests for sourcemap fields, decl spans, `_internal` paths, and `--no-sourcemap` omission |
| `compiler/pkg/taut_cache/src/incremental.blood` | 2,649 | `build_project_incremental_v2(..., pkg_name, src_dir)`, entry-normalized `eff_src`, exact cwd-aware `rel_root_prefix_with_cwd` (`/bin/pwd -P` when mixing relative/absolute, `strip_macos_private`), `lead_up` ordering fix for sibling `_internal`, `eff_src`+`rel_pfx` cache keying, `emit_package_json_bytes_ex(..., include_ui_runtime)` exporting `./_taut_ui`, `:sm=0` cache key isolation, `prune_stale_tautc_sourcemaps` |
| `compiler/pkg/taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase5a-c148"` |
| `compiler/pkg/taut_cache/src/cache_tests.blood` | 624 | Cache version, `:sm=0` isolation, `package.json` `"exports"`, handwritten map preservation, `dist`/`./out/dist`/sibling/absolute/`lib/` sourcemap tests |
| `compiler/pkg/taut_lsp/package.blood` | 12 | New workspace member package `taut_lsp` (matched by `workspace.blood` `members: ["pkg/*"]`) |
| `compiler/pkg/taut_lsp/src/jsonrpc.blood` | 688 | Zero-dependency JSON-RPC 2.0 `Content-Length` stdio framing with resync recovery on malformed `Content-Length` headers |
| `compiler/pkg/taut_lsp/src/lsp_server.blood` | 1,903 | `taut_lsp.run_lsp_stdio() -> u8` advertising & implementing: `textDocumentSync` (`openClose`/full `change`/`save`) + `publishDiagnostics`, `hover` (transitive `.tmi` v3 FP7 freshness: `Proved (bare)` / `Proved (module)` / `Stale (re-verify)` + `src_dir` + custom `cache_dir` w/ inline `#` comments), `definition`, `documentSymbol`, `completion` (dot-trigger `.` incl. unparseable mid-edit `Mod.`), `formatting` (comment-preserving `format_source`), `codeAction` (comment-preserving format quick-fix), `codeLens` (assurance level + transitive `.tmi` badge), plus `initialize` (`workspaceFolders[0].uri` fallback) / `shutdown` / `exit` (`0u8` after `shutdown`, `1u8` on unexpected EOF) and `-32601` unknown method; UTF-16 `position.character` indexing |
| `compiler/pkg/taut_lsp/src/lsp_tests.blood` | 427 | Unit tests for framing/resync, `workspaceFolders[0].uri`, custom `cache_dir` w/ `#` comment, `src_dir="lib/"`, transitive FP7 staleness (disk & unsaved `didChange`), UTF-16 `"🚀é"` / `"日本語🚀café"`, comment-preserving `formatting`/`codeAction`, and removed nonexistent `Array` builtins |
| `compiler/pkg/taut_audit/src/test_runner.blood` | 1,465 | `run_project_tests_in_src` executes `TopDecl.Test` (via `run_project_sim_tests_in_src` emitting `_taut_ui.mjs`/`_taut_rpc.mjs` when needed, skipping `Simulate` when `enabled: false`), plus `run_project_fn_in_src` |
| `compiler/pkg/taut_audit/src/check_fix.blood` | 1,164 | `check_project_with_fix_in_src` with `real_paths` for accurate `--fix` writes on custom `src_dir` |
| `compiler/pkg/taut_audit/src/query.blood` | 533 | `query_project_in_src` and `run_query_lowered_in_src` |
| `compiler/pkg/taut_driver/package.blood` | 18 | Adds `Dep { name: "taut_lsp" }` |
| `compiler/pkg/taut_driver/src/manifest.blood` | 508 | Zero-dependency `taut.toml` parser (`[package]` + legacy `[project]` alias sharing `seen_pkg`, `[build]`, `[verify]`, `[test]`), normalized `src_dir`/`cache_dir`, rejects unsafe `cache_dir` (`.`, `/`, `..`, overlapping `src_dir`), default `sourcemap = true`, rejects duplicate keys, leading-zero ints (`01`/`0_1`), bad underscores (`_1`/`1_`/`1__0`), unknown sections/keys, bad types, bad `test.runtime`, unterminated strings |
| `compiler/pkg/taut_driver/src/init_cli.blood` | 393 | `tautc init [<dir>] [--name <pkg>] [--template <core\|async\|ui>] [--force] [--json]`, full destination preflight before writing, strict exit `2` on missing values / unknown `-*` flags, `init_json_escape`, 3 `fmt --check`-clean templates (`core` L3 ledger+`test`, `async` L1 server+`Scope`/`Ref`/`simulate`, `ui` L3 counter `machine`+`view`) |
| `compiler/pkg/taut_driver/src/main.blood` | 1,702 | Wires `tautc lsp [--stdio]`, `tautc init`, file/dir `tautc fmt [--check\|--write]`, `taut.toml` defaults + `--no-*` overrides, post-manifest `--erase-proved-checks`, `src_dir` wiring across `check`/`test`/`run`/`query`/`audit`/`build`, safe `cache clean` refusing project roots & `.tt`-containing dirs (`P148-A`), `build_project_incremental_v2`, `--stdin --no-sourcemap` pruning & `--stdin --emit-pkg-json`, `tautc 1.0.0` |
| `compiler/pkg/taut_driver/src/verify_cli.blood` | 1,252 | `load_tt_inputs_auto_src` loading each target's own `taut.toml` `src_dir` and `[verify]` defaults across `verify`, `lock`, `mutate-spec`, and `audit --diff --z3` |
| `compiler/tests/diff_phase5a.ts` | 886 | Dual-runtime Phase 5A suite §1–§4 (`167/167` Bun, `168/168` Node): VLQ v3 sourcemaps (sibling `dist2`, absolute `$PWD/absolute`, `src -> lib` invalidation, `P147-D`), `--stdin` pruning/`package.json`, partial incremental `package.json` + `./_taut_ui` + blocked `_internal/*`, live `tautc lsp --stdio` + 3b transitive FP7 staleness + inline `#` `cache_dir` + `src_dir="lib"`, all 3 `init` templates `fmt --check`-clean, UI `tautc test`, broken `core` `tautc test`, `cache clean` safety guards (incl. `<proj-root>`), `fmt` comment positions & idempotency, full `src_dir="lib"` across all commands, `taut.toml` validation & overrides, `tautc 1.0.0` |
| `compiler/tests/run_phase5a_gate.ts` | 899 | Master 71-step Phase 5A exit-gate runner (`bun run test:phase5a`) |
| `README.md` | 93 | Updated v1.0 quickstart (distinguishing `core`/`ui` L3 vs `async` L1) and measured metrics |

---

## 2. Compiler Health, Sanitizers, Release Binary & Runtime Sizes

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`308 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | **`168/168 passed`** (`executed=43, cached=125, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`168/168 passed`** (`executed=168, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`168/168 passed`** (`executed=168, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`7.67 MiB`** (`8,037,587 B`, **`351,021 B` headroom**) | `<= 8 MiB` (`8,388,608 B`) | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (libc-only=`true`) | libc-only | PASS |
| Build time / RSS (cached incremental Blood build) | `run_phase5a_gate.ts` release build | **`600 ms`** (`599.8 ms`), **`peakRSS = 353.0 MiB`** (`370,147,328 B`) | measured | PASS |
| Non-UI sync UI/RPC cost | `SyncOnly` | **`0 B`** (`syncLeak = false`) | `0 B` | PASS |
| Async-only UI/RPC cost | `AsyncOnly` (`uses { Async }`, no UI/RPC) | **`0 B`** (`asyncHasAsync = true`, `asyncLeakUiRpc = false`) | `0 B` | PASS |
| `_taut_ui.mjs` size | `gzip -9` | **`9,251 B` raw / `4,666 B` gz** | `<= 4,736 B` gz | PASS |
| `_taut_rpc.mjs` size | `gzip -9` | **`2,689 B` raw / `1,348 B` gz** | `<= 1,536 B` gz | PASS |
| `_taut_async.mjs` / `_taut_sim.mjs` | `gzip -9` | **`2,523 B` / `4,257 B` gz** (`6,780 B` combined) | `<= 7,168 B` gz | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun baseline bench (`JSC`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.91x`** (`ledger(f):1.15x inventory(f):1.33x invoice(f):1.17x ledger(i):1.91x inventory(i):1.22x invoice(i):1.01x`) | `<= 2.00x` | PASS |
| Node baseline bench (`V8`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.89x`** (`ledger(f):1.28x inventory(f):1.40x invoice(f):1.25x ledger(i):1.44x inventory(i):1.89x invoice(i):1.36x`) | `<= 2.00x` | PASS |

---

## 3. Phase 4 Optimization Benchmarks (Re-Verified in Gate `71/71`)

### 3.1 Bun `1.4.5` (JSC) — Peak `Opt/Hand = 1.309x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `311.5 ns` | `294.8 ns` | `266.3 ns` | `1.057x` | **`1.107x`** | PASS |
| `inventory.reserve (facade)` | `33.1 ns` | `33.2 ns` | `25.4 ns` | `0.994x` | **`1.309x`** | PASS |
| `invoice.50 items (facade)` | `1,796.9 ns` | `1,816.6 ns` | `1,542.3 ns` | `0.989x` | **`1.178x`** | PASS |
| `ledger (internal fast path)` | `12.3 ns` | `6.2 ns` | `6.3 ns` | **`1.975x`** | **`0.993x`** | PASS |
| `inventory (internal fast path)` | `3.5 ns` | `3.1 ns` | `3.1 ns` | **`1.141x`** | **`0.984x`** | PASS |
| `invoice.50 (internal fast path)` | `51.4 ns` | `48.6 ns` | `52.3 ns` | **`1.057x`** | **`0.929x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `19,453.3 ns` | `780.4 ns` | `763.4 ns` | `0.040x` | **`24.9x` faster** | **`1.022x`** | PASS |
| `map \|> all (1k internal, fused)` | `14,656.3 ns` | `715.6 ns` | `658.2 ns` | `0.049x` | **`20.5x` faster** | **`1.087x`** | PASS |

### 3.2 Node `v26.15.1` (V8 `14.6.202.34-node.59`) — Peak `Opt/Hand = 1.370x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `268.8 ns` | `243.7 ns` | `211.5 ns` | `1.103x` | **`1.152x`** | PASS |
| `inventory.reserve (facade)` | `76.5 ns` | `74.9 ns` | `54.6 ns` | `1.022x` | **`1.370x`** | PASS |
| `invoice.50 items (facade)` | `2,965.9 ns` | `2,953.4 ns` | `2,416.3 ns` | `1.004x` | **`1.222x`** | PASS |
| `ledger (internal fast path)` | `12.3 ns` | `2.8 ns` | `8.9 ns` | **`4.462x`** | **`0.309x`** | PASS |
| `inventory (internal fast path)` | `4.2 ns` | `2.8 ns` | `3.0 ns` | **`1.529x`** | **`0.934x`** | PASS |
| `invoice.50 (internal fast path)` | `56.3 ns` | `30.4 ns` | `45.0 ns` | **`1.851x`** | **`0.675x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `3,722.8 ns` | `556.1 ns` | `585.1 ns` | `0.149x` | **`6.7x` faster** | **`0.950x`** | PASS |
| `map \|> all (1k internal, fused)` | `3,551.3 ns` | `501.1 ns` | `509.8 ns` | `0.141x` | **`7.1x` faster** | **`0.983x`** | PASS |

---

## 4. Master Phase 5A Exit Gate (`bun run test:phase5a` — `71/71` Steps, `319.7 s`)

### 4.1 Phase 5A Steps (`3/3` PASS)

| Step | Runtime / Check | Measured Result | Elapsed | Status |
|---|---|---|---:|---|
| `bun: diff_phase5a.ts` | Bun `1.4.5` (JSC) | `PASS diff_phase5a (bun): 167/167 checks, zombieZ3=0` | `546 ms` | PASS |
| `node: diff_phase5a.ts` | Node `v26.15.1` (V8) | `PASS diff_phase5a (node): 168/168 checks, zombieZ3=0` | `647 ms` | PASS |
| `zero zombie z3 processes` | PID-scoped runner tree | `0 zombie z3 processes (runner PID tree)` | `21 ms` | PASS |

### 4.2 Regression Steps (`68/68` PASS)

- **Phase 4 (`4/4` PASS):** `diff_phase4.ts` (`574/574` Bun `970 ms`, `580/580` Node `1,388 ms`, `0` V8 deopts, `zombieZ3=0`), `bench_phase4.ts` (`peak Opt/Hand`: Bun `1.309x` `60,882 ms`, Node `1.370x` `36,033 ms`, `markers = 2`).
- **Phase 3B (`5/5` PASS):** `diff_phase3b.ts` **`558/558`** (Bun `1,483 ms` & Node `1,539 ms`, `zombieZ3=0`), `checkout_ui` (`L3 = 3/3 Proved`, `witnesses = 4`, `lowered = 1`, `56 ms`), `shadcn_wrappers` (`10` wrappers, max `18 LOC`, `build = true`, `tsc = OK`, `13 .d.mts`, `331 ms`), `ui/rpc` runtime sizes (`sync = 0 B`, `asyncOnly = 0 B`, `ui = 4,666 B gz`, `rpc = 1,348 B gz`, `9 ms`).
- **Phase 3A (`6/6` PASS):** `diff_phase3a.ts` **`417/417`** (Bun `1,006 ms` & Node `1,157 ms`, `zombieZ3=0`), async/sim runtime sizes (`syncAsync = 0 B`, `async = 2,523 B gz`, `sim = 4,257 B gz`, `total = 6,780 B / 7,168 B gz`, `5 ms`), `order_service.tt` L3 `verify --ci` (`reserve_cas = Proved`, `order_total = Proved`, `40 ms`), `sim_races.tt` `--sim --dpor --shrink` (Bun `53 ms` & Node `78 ms`, `bug=false(sw=3), cas_fixed=true`).
- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `6,671 ms` & Node `6,749 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,652 ms` & Node `1,680 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `64 ms`, `inventory` `57 ms`, `invoice` `149 ms`, `checkout_machine` `100 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** `blood check --all-errors` (`308 ms`), `blood test` (`168/168`, `10,342 ms`), `blood test --asan` (`168/168`, `12,343 ms`), `blood test --ubsan` (`168/168`, `6,724 ms`), release build (`7.67 MiB` libc-only, `600 ms`, `peakRSS = 353.0 MiB` cached incremental), `diff_numerics` (`5,245`), `diff_syntax`, `diff_resolve` (`26`), `diff_typecheck_decls` (`42`), `diff_typecheck` (`918`), `diff_corpus` (`multimod 52`, `0` mismatches), `diff_opus_probes` (`555/565`, `10` allow), `diff_l1_trust` (`59`), `diff_eval` (`818`), `diff_js_core` (`52`), `diff_js_boundary` (`20`), `diff_gate2_probes` (`1,328`), `diff_matrix` (`2,506`), `fuzz_typecheck` (`24,500` ×2 + seeds `860001` `24,092` & `5550123` `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen` (`500` / `447`, `0` disc), `diff_cache` (`26` tests, warm `2 ms`, body `3 ms`), `diff_audit_cli` (`15`), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.91x` / Node `1.89x`).

---

## 5. Known Deferred Items / Non-Blocking Notes

- `taut_lsp/src/jsonrpc.blood:226` `jp_parse_num` returns `0i64` on integer overflow (non-blocking nit).
- LSP `references` and `rename` providers are intentionally not implemented in Phase 5A (8 advertised capability groups + lifecycle/`-32601` listed above).
- Carried forward from Phase 4: `Array.filter`/`Array.any` codegen/fusion hooks await wiring in `taut_typecheck`/`taut_interp` (`Array.sum_by` remains contract-only); `vcgen.blood` does not yet emit universal element-domain axioms for `Array(Int)` / `Array(Domain)` parameters on `Array.get` return-range VCs.
