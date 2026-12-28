# Taut Phase 5A Exit-Gate Report (v1.0 DX, LSP, VLQ v3 Sourcemaps & Packaging)

> **Status:** **PASS — 71/71 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `6/6` Phase 3A + `5/5` Phase 3B + `4/4` Phase 4 + `3/3` Phase 5A, `316.0 s` total) — v1.0 Release Candidate (Commit 151)**
> **Commit Series:**
> - **Commit 146 (`7a36147`):** Initial Phase 5A / v1.0.0 — native `taut_lsp`, VLQ v3 sourcemaps, `--emit-pkg-json` realm-partitioned `"exports"`, `taut.toml` manifest w/ legacy `[project]` alias, `tautc init` (`core`/`async`/`ui`), file/dir `tautc fmt`, `diff_phase5a.ts`, `run_phase5a_gate.ts`, `tautc-phase5a-c146` (`71/71 PASS`, `7.59 MiB` libc-only).
> - **Commit 147 (`5ba3502`):** First 3-model external audit remediation — multiline `Tuple`/`Array` trailing commas + comment-preserving `format_source`; custom `src_dir` & direct dir file discovery; `build_project_incremental_v2` preserving unchanged modules & custom package name in `package.json` + `./_taut_ui` export; sibling/nested `src_dir` sourcemap source-path rewriting (`"sourceRoot":""` preserved); `taut_lsp` FP7 freshness, custom `cache_dir`, UTF-16 `position.character`, `Content-Length: abc` resync, `workspaceFolders[0].uri`, cleaned `Core.*` completions; `tautc test` executing `TopDecl.Test`; `init` full preflight & `fmt --check`-clean templates; `manifest` `sourcemap = true` default, duplicate-key & leading-zero rejection; `tautc-phase5a-c147` (`71/71 PASS`, `7.63 MiB` libc-only).
> - **Commit 148 (`2bfa827`):** Second 3-model external audit remediation (Neon XHigh `APPROVE`) — O(N) non-comma token-stream aligned comment preservation; entry-normalized `eff_src`, exact cwd-aware `rel_root_prefix_with_cwd` via `/bin/pwd -P` + `strip_macos_private`, `lead_up` ordering fix for sibling `_internal`, `eff_src` + `rel_pfx` cache keying; transitive `.tmi` FP7 freshness (`is_tmi_fresh_transitive`, 0 Z3) + inline `#` comments in `taut_lsp`; `_taut_ui.mjs`/`_taut_rpc.mjs` emission inside `test_runner.blood`; complete `src_dir` wiring across `run`, `query` (incl. `--lowered`), `mutate-spec`, `audit --diff`, and `audit --diff --z3`; `cache clean` safety guards (`P148-A`); `tautc-phase5a-c148` (`71/71 PASS`, `7.67 MiB` libc-only).
> - **Commit 149 (`0c443e1`):** Third 3-model external audit remediation (Neon XHigh `APPROVE`) — inter-token-gap `--` comment extraction + per-declaration `(kind, text)` context alignment; JSON-escaped `pfx`/`eff_src` + `path_has_dotdot` `actual_cwd()`; `TMI_VERSION = 4u32` with CRC32C-checked `TmiEntry.compiler_version`; `taut_lsp` `EVIDENCE_UNCHECKED` -> `"Unchecked"` & `compiler_version` freshness; exact raw path identity in `cache clean`, `.git`/system-root refusal, and restored valid `src_dir = "."`; `tautc-phase5a-c149` (`71/71 PASS`, `7.68 MiB` libc-only).
> - **Commit 150 (`4b4d990`):** Fourth 3-model external audit remediation (Neon XHigh `APPROVE`) — `\\\\` inline-comment safety + string-pool invariant; clause-bucketed `(sec, ord)` alignment + same-line same-`sec` fallback + `+8` `machine` weight; strict O(N) `FmtBuckets` (`2.1 ms`/`2.2 ms`); stale `compiler_version` proof non-promotion guard + `'/'`-only POSIX path splitting; `taut_lsp` quoted `cache_dir` whitespace preservation + `src_dir = "."`; `manifest.blood` POSIX `\\` preservation + case-insensitive `.git` & expanded system-root refusal; `tautc-phase5a-c150` (`71/71 PASS`, `7.70 MiB` libc-only).
> - **Commit 151 (this commit):** Final 3-model external audit remediation — bounded O(1) window `[occ-8..occ+8]` in `match_decl_tok_indexed`; `is_drop_prone_hdr_tok` requiring `best_score >= 4` + `uses {}` fallback skip; `+12` line-head anchor bonus (scalar & parameterized `Array(Int)` same-type reordered `machine` fields); newline+indent after `\\\\` in `Binary`/`Pipe`/`Tuple`/`Array`/`Call`; post-format sorted multiset string invariant against `tokenize(src)`; monotonic decl cursor `di_cur`; `module_graph.blood` stops stripping trailing `\\`; `%5C` URL percent-encoding in Source Map v3 `sources` (`node --enable-source-maps` resolves `a%5Cb` -> `a\\b/src/Demo.tt`); `taut_lsp` `parse_toml_basic_str` decoding TOML basic-string escapes; `manifest.blood` `ascii_lower_str(canon)` case-insensitive system-root check (`/TMP`, `/ETC`, `/users`, `/PRIVATE/TMP`, `/SYSTEM`); `tautc-phase5a-c151`.
> **Baseline:** `phase4-freeze` (`7aabe66`, Commit 145, unanimous 3/3 external APPROVE)
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase5a` (`package.json` → `compiler/tests/run_phase5a_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`), and `compiler/PHASE4_REPORT.md` (`phase4-freeze` `7aabe66`) untouched.

---

## 1. Architecture & Deliverables Overview

Phase 5A completes Taut's v1.0 developer experience without altering runtime semantics, proof soundness, or public JS boundary checks, while staying **`317,949 B` under the `8.00 MiB` libc-only binary cap**:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `compiler/pkg/taut_syntax/src/fmt.blood` | 2,325 | Multiline `Tuple`/`Array` trailing commas + inter-token-gap `--` comment extraction + `\\\\` safety & newline+indent in `Binary`/`Pipe`/`Tuple`/`Array`/`Call` + sorted multiset string invariant vs `tokenize(src)` + clause-bucketed `(sec, ord)` alignment + bounded O(1) `[occ-8..occ+8]` window + `is_drop_prone_hdr_tok` guard + `+12` line-head anchor bonus + monotonic decl cursor `di_cur` |
| `compiler/pkg/taut_syntax/src/syntax_tests.blood` | 779 | All comment-position, `\\\\` comma/concat, 16-record `uses {}`, 8-`if` dropped `uses {}`, `uses {}` vs `uses { Db }`, parameterized `Array(Int)` reordered `machine`, 640-stmt linear perf, re-parse, and 3x idempotency tests |
| `compiler/pkg/taut_core/src/module_graph.blood` | 273 | `collect_tt_files_in_src(root, src_dir)` and `collect_tt_files_direct(dir)` (preserves trailing `\\` on POSIX) |
| `compiler/pkg/taut_js/src/sourcemap.blood` | 352 | VLQ v3 sourcemap generator: `"sourceRoot":""`, `_internal` map `"file":"<Mod>.mjs"`, decl spans (`domain`/`opaque`/`fn`/`view`) |
| `compiler/pkg/taut_js/src/emit_module.blood` | 2,487 | Threads `emit_sourcemap` through `build_js_files_only_ex_opt_sm(..., emit_sourcemap)` and prepends `../` on relative `_internal` source paths |
| `compiler/pkg/taut_js/src/js_tests.blood` | 1,726 | Unit tests for sourcemap fields, decl spans, `_internal` paths, and `--no-sourcemap` omission |
| `compiler/pkg/taut_cache/src/tmi.blood` | 322 | `TMI_VERSION = 4u32` binary format adding CRC32C-checked `compiler_version: str` (rejects v1/v2/v3 headers cleanly) |
| `compiler/pkg/taut_cache/src/incremental.blood` | 2,699 | `build_project_incremental_v2(..., pkg_name, src_dir)`, stale `compiler_version` proof non-promotion guard, `'/'`-only POSIX path splitting, `%5C` URL percent-encoding in Source Map v3 `sources`, `/bin/pwd -P` + `strip_macos_private`, JSON-escaped `pfx`/`eff_src`, `eff_src`+`rel_pfx` cache keying, `emit_package_json_bytes_ex(..., include_ui_runtime)` exporting `./_taut_ui`, `:sm=0` cache key isolation, `prune_stale_tautc_sourcemaps` |
| `compiler/pkg/taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase5a-c151"` |
| `compiler/pkg/taut_cache/src/cache_tests.blood` | 684 | Cache version, `TMI_VERSION = 4` round-trip & v3 rejection, stale `compiler_version` non-promotion, `%5C` URL-encoded `a%5Cb` sourcemaps, `:sm=0` isolation, `package.json` `"exports"`, handwritten map preservation, JSON-escaping & parent-relative `../sib` tests |
| `compiler/pkg/taut_lsp/package.blood` | 12 | New workspace member package `taut_lsp` (matched by `workspace.blood` `members: ["pkg/*"]`) |
| `compiler/pkg/taut_lsp/src/jsonrpc.blood` | 688 | Zero-dependency JSON-RPC 2.0 `Content-Length` stdio framing with resync recovery on malformed `Content-Length` headers |
| `compiler/pkg/taut_lsp/src/lsp_server.blood` | 1,952 | `taut_lsp.run_lsp_stdio() -> u8` advertising & implementing: `textDocumentSync` (`openClose`/full `change`/`save`) + `publishDiagnostics`, `hover` (`EVIDENCE_UNCHECKED` -> `Unchecked`, `compiler_version` + transitive `.tmi` v4 FP7 freshness), `definition`, `documentSymbol`, `completion` (dot-trigger `.` incl. unparseable mid-edit `Mod.`), `formatting` (comment-preserving `format_source`), `codeAction` (comment-preserving format quick-fix), `codeLens` (assurance level + transitive `.tmi` badge), plus `initialize` (`workspaceFolders[0].uri` fallback) / `shutdown` / `exit` (`0u8` after `shutdown`, `1u8` on unexpected EOF) and `-32601` unknown method; UTF-16 `position.character` indexing, `src_dir = "."`, un-trimmed quoted `cache_dir`, and `parse_toml_basic_str` escape decoding |
| `compiler/pkg/taut_lsp/src/lsp_tests.blood` | 578 | Unit tests for framing/resync, `workspaceFolders[0].uri`, quoted `cache_dir = "proof "` vs `"proof"`, escaped TOML `cache_dir = "c\\d"` / `src_dir = "li\"b"`, `src_dir = "."` root-level imports, inline `#` comment, `EVIDENCE_UNCHECKED` -> `Unchecked`, old `compiler_version` -> `Stale (re-verify)`, transitive FP7 staleness, UTF-16 `"🚀é"` / `"日本語🚀café"`, comment-preserving `formatting`/`codeAction`, and removed nonexistent `Array` builtins |
| `compiler/pkg/taut_audit/src/test_runner.blood` | 1,465 | `run_project_tests_in_src` executes `TopDecl.Test` (via `run_project_sim_tests_in_src` emitting `_taut_ui.mjs`/`_taut_rpc.mjs` when needed, skipping `Simulate` when `enabled: false`), plus `run_project_fn_in_src` |
| `compiler/pkg/taut_audit/src/check_fix.blood` | 1,164 | `check_project_with_fix_in_src` with `real_paths` for accurate `--fix` writes on custom `src_dir` |
| `compiler/pkg/taut_audit/src/query.blood` | 533 | `query_project_in_src` and `run_query_lowered_in_src` |
| `compiler/pkg/taut_driver/package.blood` | 18 | Adds `Dep { name: "taut_lsp" }` |
| `compiler/pkg/taut_driver/src/manifest.blood` | 619 | Zero-dependency `taut.toml` parser (`[package]` + legacy `[project]` alias sharing `seen_pkg`, `[build]`, `[verify]`, `[test]`), `'/'`-only POSIX path handling preserving `assets\\`, `canonicalize_posix_for_check`, case-insensitive `.git` segment rejection, `ascii_lower_str(canon)` case-insensitive system-root refusal (`/TMP`, `/ETC`, `/users`, `/PRIVATE/TMP`, `/SYSTEM`, etc.), valid `src_dir = "."`, default `sourcemap = true`, duplicate-key & leading-zero rejection |
| `compiler/pkg/taut_driver/src/init_cli.blood` | 393 | `tautc init [<dir>] [--name <pkg>] [--template <core\|async\|ui>] [--force] [--json]`, full destination preflight before writing, strict exit `2` on missing values / unknown `-*` flags, `init_json_escape`, 3 `fmt --check`-clean templates (`core` L3 ledger+`test`, `async` L1 server+`Scope`/`Ref`/`simulate`, `ui` L3 counter `machine`+`view`) |
| `compiler/pkg/taut_driver/src/main.blood` | 1,704 | Wires `tautc lsp [--stdio]`, `tautc init`, file/dir `tautc fmt [--check\|--write]`, `taut.toml` defaults + `--no-*` overrides, post-manifest `--erase-proved-checks`, `src_dir` wiring across `check`/`test`/`run`/`query`/`audit`/`build`, exact raw-path `cache clean` (JSON-escaped output), `build_project_incremental_v2`, `--stdin --no-sourcemap` pruning & `--stdin --emit-pkg-json`, `tautc 1.0.0` |
| `compiler/pkg/taut_driver/src/verify_cli.blood` | 1,254 | `load_tt_inputs_auto_src` loading each target's own `taut.toml` `src_dir` and `[verify]` defaults across `verify`, `lock`, `mutate-spec`, and `audit --diff --z3`; populates `TmiEntry.compiler_version` |
| `compiler/tests/diff_phase5a.ts` | 1,068 | Dual-runtime Phase 5A suite §1–§4 (`217/217` Bun, `219/219` Node): VLQ v3 sourcemaps (incl. `a%5Cb` under `node --enable-source-maps`), partial incremental `package.json` + `./_taut_ui`, live `tautc lsp --stdio` + 3b transitive FP7 + 3c `Unchecked` + 3d `src_dir="."`/`"proof "` + 3e escaped `cache_dir="c\\d"`, all 3 `init` templates `fmt --check`-clean, UI `tautc test`, broken `core` `tautc test`, `cache clean` raw path identity + case-insensitive `.git`/system roots, `fmt` `\\\\` concat + `uses {}` siblings + parameterized `machine` + 640-stmt perf, full `src_dir="lib"` across all commands |
| `compiler/tests/run_phase5a_gate.ts` | 899 | Master 71-step Phase 5A exit-gate runner (`bun run test:phase5a`) |
| `README.md` | 93 | Updated v1.0 quickstart (distinguishing `core`/`ui` L3 vs `async` L1) and measured metrics |

---

## 2. Compiler Health, Sanitizers, Release Binary & Runtime Sizes

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`7 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | **`173/173 passed`** (`executed=45, cached=128, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`173/173 passed`** (`executed=173, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`173/173 passed`** (`executed=173, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`7.70 MiB`** (`8,070,659 B`, **`317,949 B` headroom**) | `<= 8 MiB` (`8,388,608 B`) | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (libc-only=`true`) | libc-only | PASS |
| Build time / RSS (Blood rebuild after `c151` & `module_graph`/`fmt` edits) | `run_phase5a_gate.ts` release build | **`694 ms`** (`694.2 ms`), **`peakRSS = 879.5 MiB`** (`922,255,360 B`) | measured | PASS |
| Non-UI sync UI/RPC cost | `SyncOnly` | **`0 B`** (`syncLeak = false`) | `0 B` | PASS |
| Async-only UI/RPC cost | `AsyncOnly` (`uses { Async }`, no UI/RPC) | **`0 B`** (`asyncHasAsync = true`, `asyncLeakUiRpc = false`) | `0 B` | PASS |
| `_taut_ui.mjs` size | `gzip -9` | **`9,251 B` raw / `4,666 B` gz** | `<= 4,736 B` gz | PASS |
| `_taut_rpc.mjs` size | `gzip -9` | **`2,689 B` raw / `1,348 B` gz** | `<= 1,536 B` gz | PASS |
| `_taut_async.mjs` / `_taut_sim.mjs` | `gzip -9` | **`2,523 B` / `4,257 B` gz** (`6,780 B` combined) | `<= 7,168 B` gz | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun baseline bench (`JSC`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.94x`** (`ledger(f):1.15x inventory(f):1.33x invoice(f):1.17x ledger(i):1.94x inventory(i):1.17x invoice(i):1.05x`) | `<= 2.00x` | PASS |
| Node baseline bench (`V8`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.90x`** (`ledger(f):1.27x inventory(f):1.40x invoice(f):1.25x ledger(i):1.45x inventory(i):1.90x invoice(i):1.35x`) | `<= 2.00x` | PASS |

---

## 3. Phase 4 Optimization Benchmarks (Re-Verified in Gate `71/71`)

### 3.1 Bun `1.4.5` (JSC) — Peak `Opt/Hand = 1.319x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `309.7 ns` | `298.0 ns` | `264.9 ns` | `1.039x` | **`1.125x`** | PASS |
| `inventory.reserve (facade)` | `32.7 ns` | `32.7 ns` | `24.8 ns` | `0.998x` | **`1.319x`** | PASS |
| `invoice.50 items (facade)` | `1,787.8 ns` | `1,776.8 ns` | `1,523.8 ns` | `1.006x` | **`1.166x`** | PASS |
| `ledger (internal fast path)` | `12.1 ns` | `6.1 ns` | `6.2 ns` | **`1.968x`** | **`0.982x`** | PASS |
| `inventory (internal fast path)` | `3.4 ns` | `3.0 ns` | `3.0 ns` | **`1.132x`** | **`0.989x`** | PASS |
| `invoice.50 (internal fast path)` | `54.4 ns` | `42.0 ns` | `57.7 ns` | **`1.295x`** | **`0.728x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `19,013.5 ns` | `800.2 ns` | `715.7 ns` | `0.042x` | **`23.8x` faster** | **`1.118x`** | PASS |
| `map \|> all (1k internal, fused)` | `14,358.5 ns` | `706.0 ns` | `566.4 ns` | `0.049x` | **`20.3x` faster** | **`1.246x`** | PASS |

### 3.2 Node `v26.15.1` (V8 `14.6.202.34-node.59`) — Peak `Opt/Hand = 1.340x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `268.2 ns` | `246.1 ns` | `212.2 ns` | `1.090x` | **`1.160x`** | PASS |
| `inventory.reserve (facade)` | `76.9 ns` | `73.7 ns` | `55.0 ns` | `1.043x` | **`1.340x`** | PASS |
| `invoice.50 items (facade)` | `2,941.6 ns` | `2,948.0 ns` | `2,348.4 ns` | `0.998x` | **`1.255x`** | PASS |
| `ledger (internal fast path)` | `12.2 ns` | `2.7 ns` | `9.0 ns` | **`4.435x`** | **`0.304x`** | PASS |
| `inventory (internal fast path)` | `4.2 ns` | `2.8 ns` | `2.9 ns` | **`1.530x`** | **`0.956x`** | PASS |
| `invoice.50 (internal fast path)` | `56.3 ns` | `30.4 ns` | `44.9 ns` | **`1.851x`** | **`0.677x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `3,691.2 ns` | `554.1 ns` | `578.2 ns` | `0.150x` | **`6.7x` faster** | **`0.958x`** | PASS |
| `map \|> all (1k internal, fused)` | `3,522.8 ns` | `463.9 ns` | `567.1 ns` | `0.132x` | **`7.6x` faster** | **`0.818x`** | PASS |

---

## 4. Master Phase 5A Exit Gate (`bun run test:phase5a` — `71/71` Steps, `316.0 s`)

### 4.1 Phase 5A Steps (`3/3` PASS)

| Step | Runtime / Check | Measured Result | Elapsed | Status |
|---|---|---|---:|---|
| `bun: diff_phase5a.ts` | Bun `1.4.5` (JSC) | `PASS diff_phase5a (bun): 217/217 checks, zombieZ3=0` | `691 ms` | PASS |
| `node: diff_phase5a.ts` | Node `v26.15.1` (V8) | `PASS diff_phase5a (node): 219/219 checks, zombieZ3=0` | `782 ms` | PASS |
| `zero zombie z3 processes` | PID-scoped runner tree | `0 zombie z3 processes (runner PID tree)` | `21 ms` | PASS |

### 4.2 Regression Steps (`68/68` PASS)

- **Phase 4 (`4/4` PASS):** `diff_phase4.ts` (`574/574` Bun `1,050 ms`, `580/580` Node `1,380 ms`, `0` V8 deopts, `zombieZ3=0`), `bench_phase4.ts` (`peak Opt/Hand`: Bun `1.319x` `59,899 ms`, Node `1.340x` `36,003 ms`, `markers = 2`).
- **Phase 3B (`5/5` PASS):** `diff_phase3b.ts` **`558/558`** (Bun `1,501 ms` & Node `1,571 ms`, `zombieZ3=0`), `checkout_ui` (`L3 = 3/3 Proved`, `witnesses = 4`, `lowered = 1`, `56 ms`), `shadcn_wrappers` (`10` wrappers, max `18 LOC`, `build = true`, `tsc = OK`, `13 .d.mts`, `329 ms`), `ui/rpc` runtime sizes (`sync = 0 B`, `asyncOnly = 0 B`, `ui = 4,666 B gz`, `rpc = 1,348 B gz`, `9 ms`).
- **Phase 3A (`6/6` PASS):** `diff_phase3a.ts` **`417/417`** (Bun `1,005 ms` & Node `1,143 ms`, `zombieZ3=0`), async/sim runtime sizes (`syncAsync = 0 B`, `async = 2,523 B gz`, `sim = 4,257 B gz`, `total = 6,780 B / 7,168 B gz`, `5 ms`), `order_service.tt` L3 `verify --ci` (`reserve_cas = Proved`, `order_total = Proved`, `40 ms`), `sim_races.tt` `--sim --dpor --shrink` (Bun `54 ms` & Node `81 ms`, `bug=false(sw=3), cas_fixed=true`).
- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `6,609 ms` & Node `6,664 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,626 ms` & Node `1,670 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `62 ms`, `inventory` `55 ms`, `invoice` `149 ms`, `checkout_machine` `100 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** `blood check --all-errors` (`7 ms`), `blood test` (`173/173`, `10,327 ms`), `blood test --asan` (`173/173`, `11,408 ms`), `blood test --ubsan` (`173/173`, `6,477 ms`), release build (`7.70 MiB` libc-only, `694 ms`, `peakRSS = 879.5 MiB`), `diff_numerics` (`5,245`), `diff_syntax`, `diff_resolve` (`26`), `diff_typecheck_decls` (`42`), `diff_typecheck` (`918`), `diff_corpus` (`multimod 52`, `0` mismatches), `diff_opus_probes` (`555/565`, `10` allow), `diff_l1_trust` (`59`), `diff_eval` (`818`), `diff_js_core` (`52`), `diff_js_boundary` (`20`), `diff_gate2_probes` (`1,328`), `diff_matrix` (`2,506`), `fuzz_typecheck` (`24,500` ×2 + seeds `860001` `24,092` & `5550123` `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen` (`500` / `447`, `0` disc), `diff_cache` (`26` tests, warm `2 ms`, body `3 ms`), `diff_audit_cli` (`15`), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.94x` / Node `1.90x`).

---

## 5. Known Deferred Items / Non-Blocking Notes

- `taut_lsp/src/jsonrpc.blood:226` `jp_parse_num` returns `0i64` on integer overflow (non-blocking nit).
- LSP `references` and `rename` providers are intentionally not implemented in Phase 5A (8 advertised capability groups + lifecycle/`-32601` listed above).
- Carried forward from Phase 4: `Array.filter`/`Array.any` codegen/fusion hooks await wiring in `taut_typecheck`/`taut_interp` (`Array.sum_by` remains contract-only); `vcgen.blood` does not yet emit universal element-domain axioms for `Array(Int)` / `Array(Domain)` parameters on `Array.get` return-range VCs.
