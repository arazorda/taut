# Taut Phase 5A Exit-Gate Report (v1.0 DX, LSP, VLQ v3 Sourcemaps & Packaging)

> **Status:** **PASS — 71/71 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `6/6` Phase 3A + `5/5` Phase 3B + `4/4` Phase 4 + `3/3` Phase 5A, `315.9 s` total) — v1.0 Release Candidate (Commit 149)**
> **Commit Series:**
> - **Commit 146 (`7a36147`):** Initial Phase 5A / v1.0.0 — native `taut_lsp`, VLQ v3 sourcemaps, `--emit-pkg-json` realm-partitioned `"exports"`, `taut.toml` manifest w/ legacy `[project]` alias, `tautc init` (`core`/`async`/`ui`), file/dir `tautc fmt`, `diff_phase5a.ts`, `run_phase5a_gate.ts`, `tautc-phase5a-c146` (`71/71 PASS`, `7.59 MiB` libc-only).
> - **Commit 147 (`5ba3502`):** First 3-model external audit remediation — multiline `Tuple`/`Array` trailing commas + comment-preserving `format_source`; custom `src_dir` & direct dir file discovery; `build_project_incremental_v2` preserving unchanged modules & custom package name in `package.json` + `./_taut_ui` export; sibling/nested `src_dir` sourcemap source-path rewriting (`"sourceRoot":""` preserved); `taut_lsp` FP7 freshness, custom `cache_dir`, UTF-16 `position.character`, `Content-Length: abc` resync, `workspaceFolders[0].uri`, cleaned `Core.*` completions; `tautc test` executing `TopDecl.Test`; `init` full preflight & `fmt --check`-clean templates; `manifest` `sourcemap = true` default, duplicate-key & leading-zero rejection; `tautc-phase5a-c147` (`71/71 PASS`, `7.63 MiB` libc-only).
> - **Commit 148 (`2bfa827`):** Second 3-model external audit remediation (Neon XHigh `APPROVE`) — O(N) non-comma token-stream aligned comment preservation; entry-normalized `eff_src`, exact cwd-aware `rel_root_prefix_with_cwd` via `/bin/pwd -P` + `strip_macos_private`, `lead_up` ordering fix for sibling `_internal`, `eff_src` + `rel_pfx` cache keying; transitive `.tmi` FP7 freshness (`is_tmi_fresh_transitive`, 0 Z3) + inline `#` comments in `taut_lsp`; `_taut_ui.mjs`/`_taut_rpc.mjs` emission inside `test_runner.blood`; complete `src_dir` wiring across `run`, `query` (incl. `--lowered`), `mutate-spec`, `audit --diff`, and `audit --diff --z3`; `cache clean` safety guards (`P148-A`); `tautc-phase5a-c148` (`71/71 PASS`, `7.67 MiB` libc-only).
> - **Commit 149 (this commit):** Final 3-model external audit remediation — inter-token-gap `--` comment extraction (never touches `--` inside `\"...\"` or `\\\\...` literals) + per-declaration `(kind, text)` context alignment (handles inserted `|`/`{}`/`fails`/`uses`/`assume` and reordered `machine`/`ensures`/`requires` clauses); JSON-escaped `pfx`/`eff_src` in `patch_sourcemap_src_prefix` + `actual_cwd()` triggered on `path_has_dotdot`; `TMI_VERSION = 4u32` with CRC32C-checked `TmiEntry.compiler_version`; `taut_lsp` `EVIDENCE_UNCHECKED` -> `"Unchecked"` before freshness & `compiler_version != COMPILER_CACHE_VERSION` -> `"Stale (re-verify)"`; exact raw path identity in `cache clean` (never trims `'assets '` or rewrites `.//tmp/...`), `.git`/system-root refusal, and restored valid `src_dir = "."` (allows `.taut-cache` and external `/tmp/...`); `tautc-phase5a-c149`.
> **Baseline:** `phase4-freeze` (`7aabe66`, Commit 145, unanimous 3/3 external APPROVE)
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase5a` (`package.json` → `compiler/tests/run_phase5a_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`), and `compiler/PHASE4_REPORT.md` (`phase4-freeze` `7aabe66`) untouched.

---

## 1. Architecture & Deliverables Overview

Phase 5A completes Taut's v1.0 developer experience without altering runtime semantics, proof soundness, or public JS boundary checks, while staying **`334,493 B` under the `8.00 MiB` libc-only binary cap**:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `compiler/pkg/taut_syntax/src/fmt.blood` | 1,966 | Multiline `Tuple`/`Array` trailing commas + inter-token-gap `--` comment extraction (never touches `--` inside `\"...\"`/`\\\\...` literals) + per-declaration `(kind, text)` context alignment (handles inserted `|`/`{}`/`fails`/`uses`/`assume` and reordered `machine`/`ensures`/`requires` clauses; lossless & idempotent) |
| `compiler/pkg/taut_syntax/src/syntax_tests.blood` | 645 | Comment-position, `\\\\` SQL literal, `pub type Color`, reordered `machine`/`ensures`/`requires`, multiline tuple, re-parse, and 3x idempotency tests |
| `compiler/pkg/taut_core/src/module_graph.blood` | 273 | `collect_tt_files_in_src(root, src_dir)` and `collect_tt_files_direct(dir)` |
| `compiler/pkg/taut_js/src/sourcemap.blood` | 352 | VLQ v3 sourcemap generator: `"sourceRoot":""`, `_internal` map `"file":"<Mod>.mjs"`, decl spans (`domain`/`opaque`/`fn`/`view`) |
| `compiler/pkg/taut_js/src/emit_module.blood` | 2,487 | Threads `emit_sourcemap` through `build_js_files_only_ex_opt_sm(..., emit_sourcemap)` and prepends `../` on relative `_internal` source paths |
| `compiler/pkg/taut_js/src/js_tests.blood` | 1,726 | Unit tests for sourcemap fields, decl spans, `_internal` paths, and `--no-sourcemap` omission |
| `compiler/pkg/taut_cache/src/tmi.blood` | 322 | `TMI_VERSION = 4u32` binary format adding CRC32C-checked `compiler_version: str` (rejects v1/v2/v3 headers cleanly) |
| `compiler/pkg/taut_cache/src/incremental.blood` | 2,695 | `build_project_incremental_v2(..., pkg_name, src_dir)`, entry-normalized `eff_src`, exact cwd-aware `rel_root_prefix_with_cwd` (`/bin/pwd -P` when mixing relative/absolute or containing `..`, `strip_macos_private`), JSON-escaped `pfx`/`eff_src`, `lead_up` ordering fix for sibling `_internal`, `eff_src`+`rel_pfx` cache keying, `emit_package_json_bytes_ex(..., include_ui_runtime)` exporting `./_taut_ui`, `:sm=0` cache key isolation, `prune_stale_tautc_sourcemaps` |
| `compiler/pkg/taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase5a-c149"` |
| `compiler/pkg/taut_cache/src/cache_tests.blood` | 642 | Cache version, `TMI_VERSION = 4` round-trip & v3 rejection, `:sm=0` isolation, `package.json` `"exports"`, handwritten map preservation, JSON-escaping & parent-relative `../sib` sourcemap tests |
| `compiler/pkg/taut_lsp/package.blood` | 12 | New workspace member package `taut_lsp` (matched by `workspace.blood` `members: ["pkg/*"]`) |
| `compiler/pkg/taut_lsp/src/jsonrpc.blood` | 688 | Zero-dependency JSON-RPC 2.0 `Content-Length` stdio framing with resync recovery on malformed `Content-Length` headers |
| `compiler/pkg/taut_lsp/src/lsp_server.blood` | 1,909 | `taut_lsp.run_lsp_stdio() -> u8` advertising & implementing: `textDocumentSync` (`openClose`/full `change`/`save`) + `publishDiagnostics`, `hover` (`EVIDENCE_UNCHECKED` -> `Unchecked`, `compiler_version` + transitive `.tmi` v4 FP7 freshness: `Proved (bare)` / `Proved (module)` / `Stale (re-verify)` + `src_dir` + custom `cache_dir` w/ inline `#` comments), `definition`, `documentSymbol`, `completion` (dot-trigger `.` incl. unparseable mid-edit `Mod.`), `formatting` (comment-preserving `format_source`), `codeAction` (comment-preserving format quick-fix), `codeLens` (assurance level + transitive `.tmi` badge), plus `initialize` (`workspaceFolders[0].uri` fallback) / `shutdown` / `exit` (`0u8` after `shutdown`, `1u8` on unexpected EOF) and `-32601` unknown method; UTF-16 `position.character` indexing |
| `compiler/pkg/taut_lsp/src/lsp_tests.blood` | 448 | Unit tests for framing/resync, `workspaceFolders[0].uri`, custom `cache_dir` w/ `#` comment, `src_dir="lib/"`, `EVIDENCE_UNCHECKED` -> `Unchecked`, old `compiler_version` -> `Stale (re-verify)`, transitive FP7 staleness (disk & unsaved `didChange`), UTF-16 `"🚀é"` / `"日本語🚀café"`, comment-preserving `formatting`/`codeAction`, and removed nonexistent `Array` builtins |
| `compiler/pkg/taut_audit/src/test_runner.blood` | 1,465 | `run_project_tests_in_src` executes `TopDecl.Test` (via `run_project_sim_tests_in_src` emitting `_taut_ui.mjs`/`_taut_rpc.mjs` when needed, skipping `Simulate` when `enabled: false`), plus `run_project_fn_in_src` |
| `compiler/pkg/taut_audit/src/check_fix.blood` | 1,164 | `check_project_with_fix_in_src` with `real_paths` for accurate `--fix` writes on custom `src_dir` |
| `compiler/pkg/taut_audit/src/query.blood` | 533 | `query_project_in_src` and `run_query_lowered_in_src` |
| `compiler/pkg/taut_driver/package.blood` | 18 | Adds `Dep { name: "taut_lsp" }` |
| `compiler/pkg/taut_driver/src/manifest.blood` | 532 | Zero-dependency `taut.toml` parser (`[package]` + legacy `[project]` alias sharing `seen_pkg`, `[build]`, `[verify]`, `[test]`), normalized `src_dir`/`cache_dir`, valid `src_dir = "."`, rejects unsafe `cache_dir` (`.`, `/`, `.git`, system roots, `..`, `.//`, overlapping non-`.` `src_dir`), default `sourcemap = true`, rejects duplicate keys, leading-zero ints (`01`/`0_1`), bad underscores (`_1`/`1_`/`1__0`), unknown sections/keys, bad types, bad `test.runtime`, unterminated strings |
| `compiler/pkg/taut_driver/src/init_cli.blood` | 393 | `tautc init [<dir>] [--name <pkg>] [--template <core\|async\|ui>] [--force] [--json]`, full destination preflight before writing, strict exit `2` on missing values / unknown `-*` flags, `init_json_escape`, 3 `fmt --check`-clean templates (`core` L3 ledger+`test`, `async` L1 server+`Scope`/`Ref`/`simulate`, `ui` L3 counter `machine`+`view`) |
| `compiler/pkg/taut_driver/src/main.blood` | 1,704 | Wires `tautc lsp [--stdio]`, `tautc init`, file/dir `tautc fmt [--check\|--write]`, `taut.toml` defaults + `--no-*` overrides, post-manifest `--erase-proved-checks`, `src_dir` wiring across `check`/`test`/`run`/`query`/`audit`/`build`, exact raw-path `cache clean` refusing unsafe targets/project roots/`.git`/`.tt`-containing dirs (JSON-escaped output), `build_project_incremental_v2`, `--stdin --no-sourcemap` pruning & `--stdin --emit-pkg-json`, `tautc 1.0.0` |
| `compiler/pkg/taut_driver/src/verify_cli.blood` | 1,254 | `load_tt_inputs_auto_src` loading each target's own `taut.toml` `src_dir` and `[verify]` defaults across `verify`, `lock`, `mutate-spec`, and `audit --diff --z3`; populates `TmiEntry.compiler_version` |
| `compiler/tests/diff_phase5a.ts` | 951 | Dual-runtime Phase 5A suite §1–§4 (`186/186` Bun, `187/187` Node): VLQ v3 sourcemaps (sibling `dist2`, parent-relative `../par_sib`, quoted `'a"b'`, absolute `$PWD/absolute`, `src -> lib` invalidation, `P147-D`), `--stdin` pruning/`package.json`, partial incremental `package.json` + `./_taut_ui` + blocked `_internal/*`, live `tautc lsp --stdio` + 3b transitive FP7 staleness + 3c `EVIDENCE_UNCHECKED` -> `Unchecked`, all 3 `init` templates `fmt --check`-clean, UI `tautc test`, broken `core` `tautc test`, `cache clean` raw path identity (`'assets '`, `.git`, `.//tmp/...`, `<proj-root>`), `src_dir = "."`, `fmt` `\\\\` SQL strings & comment positions, full `src_dir="lib"` across all commands (`tautc run` exact `v="4"`), `taut.toml` validation & overrides, `tautc 1.0.0` |
| `compiler/tests/run_phase5a_gate.ts` | 899 | Master 71-step Phase 5A exit-gate runner (`bun run test:phase5a`) |
| `README.md` | 93 | Updated v1.0 quickstart (distinguishing `core`/`ui` L3 vs `async` L1) and measured metrics |

---

## 2. Compiler Health, Sanitizers, Release Binary & Runtime Sizes

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`6 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | **`169/169 passed`** (`executed=43, cached=126, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`169/169 passed`** (`executed=169, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`169/169 passed`** (`executed=169, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`7.68 MiB`** (`8,054,115 B`, **`334,493 B` headroom**) | `<= 8 MiB` (`8,388,608 B`) | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (libc-only=`true`) | libc-only | PASS |
| Build time / RSS (Blood rebuild after `TMI_VERSION = 4`) | `run_phase5a_gate.ts` release build | **`707 ms`** (`707.5 ms`), **`peakRSS = 875.4 MiB`** (`917,929,984 B`) | measured | PASS |
| Non-UI sync UI/RPC cost | `SyncOnly` | **`0 B`** (`syncLeak = false`) | `0 B` | PASS |
| Async-only UI/RPC cost | `AsyncOnly` (`uses { Async }`, no UI/RPC) | **`0 B`** (`asyncHasAsync = true`, `asyncLeakUiRpc = false`) | `0 B` | PASS |
| `_taut_ui.mjs` size | `gzip -9` | **`9,251 B` raw / `4,666 B` gz** | `<= 4,736 B` gz | PASS |
| `_taut_rpc.mjs` size | `gzip -9` | **`2,689 B` raw / `1,348 B` gz** | `<= 1,536 B` gz | PASS |
| `_taut_async.mjs` / `_taut_sim.mjs` | `gzip -9` | **`2,523 B` / `4,257 B` gz** (`6,780 B` combined) | `<= 7,168 B` gz | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun baseline bench (`JSC`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.93x`** (`ledger(f):1.16x inventory(f):1.34x invoice(f):1.15x ledger(i):1.93x inventory(i):1.21x invoice(i):1.17x`) | `<= 2.00x` | PASS |
| Node baseline bench (`V8`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.87x`** (`ledger(f):1.28x inventory(f):1.39x invoice(f):1.25x ledger(i):1.45x inventory(i):1.87x invoice(i):1.35x`) | `<= 2.00x` | PASS |

---

## 3. Phase 4 Optimization Benchmarks (Re-Verified in Gate `71/71`)

### 3.1 Bun `1.4.5` (JSC) — Peak `Opt/Hand = 1.322x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `310.7 ns` | `295.5 ns` | `265.3 ns` | `1.052x` | **`1.114x`** | PASS |
| `inventory.reserve (facade)` | `33.1 ns` | `32.7 ns` | `24.8 ns` | `1.013x` | **`1.322x`** | PASS |
| `invoice.50 items (facade)` | `1,781.2 ns` | `1,759.5 ns` | `1,528.3 ns` | `1.012x` | **`1.151x`** | PASS |
| `ledger (internal fast path)` | `12.5 ns` | `6.2 ns` | `6.3 ns` | **`2.025x`** | **`0.982x`** | PASS |
| `inventory (internal fast path)` | `3.5 ns` | `3.0 ns` | `3.0 ns` | **`1.158x`** | **`0.990x`** | PASS |
| `invoice.50 (internal fast path)` | `55.0 ns` | `42.8 ns` | `50.3 ns` | **`1.284x`** | **`0.851x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `19,186.2 ns` | `790.2 ns` | `752.0 ns` | `0.041x` | **`24.3x` faster** | **`1.051x`** | PASS |
| `map \|> all (1k internal, fused)` | `14,485.4 ns` | `726.8 ns` | `673.6 ns` | `0.050x` | **`19.9x` faster** | **`1.079x`** | PASS |

### 3.2 Node `v26.15.1` (V8 `14.6.202.34-node.59`) — Peak `Opt/Hand = 1.342x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `269.5 ns` | `245.1 ns` | `211.7 ns` | `1.100x` | **`1.158x`** | PASS |
| `inventory.reserve (facade)` | `76.4 ns` | `73.6 ns` | `54.8 ns` | `1.039x` | **`1.342x`** | PASS |
| `invoice.50 items (facade)` | `2,956.3 ns` | `2,959.1 ns` | `2,381.6 ns` | `0.999x` | **`1.242x`** | PASS |
| `ledger (internal fast path)` | `12.2 ns` | `2.7 ns` | `9.0 ns` | **`4.434x`** | **`0.304x`** | PASS |
| `inventory (internal fast path)` | `4.2 ns` | `2.8 ns` | `3.1 ns` | **`1.534x`** | **`0.900x`** | PASS |
| `invoice.50 (internal fast path)` | `56.3 ns` | `30.4 ns` | `45.1 ns` | **`1.849x`** | **`0.675x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `3,764.9 ns` | `602.6 ns` | `577.7 ns` | `0.160x` | **`6.2x` faster** | **`1.043x`** | PASS |
| `map \|> all (1k internal, fused)` | `3,546.0 ns` | `495.6 ns` | `539.8 ns` | `0.140x` | **`7.2x` faster** | **`0.918x`** | PASS |

---

## 4. Master Phase 5A Exit Gate (`bun run test:phase5a` — `71/71` Steps, `315.9 s`)

### 4.1 Phase 5A Steps (`3/3` PASS)

| Step | Runtime / Check | Measured Result | Elapsed | Status |
|---|---|---|---:|---|
| `bun: diff_phase5a.ts` | Bun `1.4.5` (JSC) | `PASS diff_phase5a (bun): 186/186 checks, zombieZ3=0` | `606 ms` | PASS |
| `node: diff_phase5a.ts` | Node `v26.15.1` (V8) | `PASS diff_phase5a (node): 187/187 checks, zombieZ3=0` | `734 ms` | PASS |
| `zero zombie z3 processes` | PID-scoped runner tree | `0 zombie z3 processes (runner PID tree)` | `21 ms` | PASS |

### 4.2 Regression Steps (`68/68` PASS)

- **Phase 4 (`4/4` PASS):** `diff_phase4.ts` (`574/574` Bun `962 ms`, `580/580` Node `1,389 ms`, `0` V8 deopts, `zombieZ3=0`), `bench_phase4.ts` (`peak Opt/Hand`: Bun `1.322x` `60,077 ms`, Node `1.342x` `36,115 ms`, `markers = 2`).
- **Phase 3B (`5/5` PASS):** `diff_phase3b.ts` **`558/558`** (Bun `1,480 ms` & Node `1,527 ms`, `zombieZ3=0`), `checkout_ui` (`L3 = 3/3 Proved`, `witnesses = 4`, `lowered = 1`, `56 ms`), `shadcn_wrappers` (`10` wrappers, max `18 LOC`, `build = true`, `tsc = OK`, `13 .d.mts`, `334 ms`), `ui/rpc` runtime sizes (`sync = 0 B`, `asyncOnly = 0 B`, `ui = 4,666 B gz`, `rpc = 1,348 B gz`, `9 ms`).
- **Phase 3A (`6/6` PASS):** `diff_phase3a.ts` **`417/417`** (Bun `1,009 ms` & Node `1,143 ms`, `zombieZ3=0`), async/sim runtime sizes (`syncAsync = 0 B`, `async = 2,523 B gz`, `sim = 4,257 B gz`, `total = 6,780 B / 7,168 B gz`, `5 ms`), `order_service.tt` L3 `verify --ci` (`reserve_cas = Proved`, `order_total = Proved`, `40 ms`), `sim_races.tt` `--sim --dpor --shrink` (Bun `54 ms` & Node `81 ms`, `bug=false(sw=3), cas_fixed=true`).
- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `6,674 ms` & Node `6,726 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,628 ms` & Node `1,673 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `62 ms`, `inventory` `56 ms`, `invoice` `149 ms`, `checkout_machine` `101 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** `blood check --all-errors` (`6 ms`), `blood test` (`169/169`, `10,413 ms`), `blood test --asan` (`169/169`, `11,385 ms`), `blood test --ubsan` (`169/169`, `6,545 ms`), release build (`7.68 MiB` libc-only, `707 ms`, `peakRSS = 875.4 MiB`), `diff_numerics` (`5,245`), `diff_syntax`, `diff_resolve` (`26`), `diff_typecheck_decls` (`42`), `diff_typecheck` (`918`), `diff_corpus` (`multimod 52`, `0` mismatches), `diff_opus_probes` (`555/565`, `10` allow), `diff_l1_trust` (`59`), `diff_eval` (`818`), `diff_js_core` (`52`), `diff_js_boundary` (`20`), `diff_gate2_probes` (`1,328`), `diff_matrix` (`2,506`), `fuzz_typecheck` (`24,500` ×2 + seeds `860001` `24,092` & `5550123` `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen` (`500` / `447`, `0` disc), `diff_cache` (`26` tests, warm `2 ms`, body `3 ms`), `diff_audit_cli` (`15`), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.93x` / Node `1.87x`).

---

## 5. Known Deferred Items / Non-Blocking Notes

- `taut_lsp/src/jsonrpc.blood:226` `jp_parse_num` returns `0i64` on integer overflow (non-blocking nit).
- LSP `references` and `rename` providers are intentionally not implemented in Phase 5A (8 advertised capability groups + lifecycle/`-32601` listed above).
- Carried forward from Phase 4: `Array.filter`/`Array.any` codegen/fusion hooks await wiring in `taut_typecheck`/`taut_interp` (`Array.sum_by` remains contract-only); `vcgen.blood` does not yet emit universal element-domain axioms for `Array(Int)` / `Array(Domain)` parameters on `Array.get` return-range VCs.
