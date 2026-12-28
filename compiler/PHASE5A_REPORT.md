# Taut Phase 5A Exit-Gate Report (v1.0 DX, LSP, VLQ v3 Sourcemaps & Packaging)

> **Status:** **PASS — 71/71 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `6/6` Phase 3A + `5/5` Phase 3B + `4/4` Phase 4 + `3/3` Phase 5A, `317.2 s` total) — v1.0 Release Candidate (Commit 152)**
> **Commit Series:**
> - **Commit 146 (`7a36147`):** Initial Phase 5A / v1.0.0 — native `taut_lsp`, VLQ v3 sourcemaps, `--emit-pkg-json` realm-partitioned `"exports"`, `taut.toml` manifest w/ legacy `[project]` alias, `tautc init` (`core`/`async`/`ui`), file/dir `tautc fmt`, `diff_phase5a.ts`, `run_phase5a_gate.ts`, `tautc-phase5a-c146` (`71/71 PASS`, `7.59 MiB` libc-only).
> - **Commit 147 (`5ba3502`):** First 3-model external audit remediation — multiline `Tuple`/`Array` trailing commas + comment-preserving `format_source`; custom `src_dir` & direct dir file discovery; `build_project_incremental_v2` preserving unchanged modules & custom package name in `package.json` + `./_taut_ui` export; sibling/nested `src_dir` sourcemap source-path rewriting (`"sourceRoot":""` preserved); `taut_lsp` FP7 freshness, custom `cache_dir`, UTF-16 `position.character`, `Content-Length: abc` resync, `workspaceFolders[0].uri`, cleaned `Core.*` completions; `tautc test` executing `TopDecl.Test`; `init` full preflight & `fmt --check`-clean templates; `manifest` `sourcemap = true` default, duplicate-key & leading-zero rejection; `tautc-phase5a-c147` (`71/71 PASS`, `7.63 MiB` libc-only).
> - **Commit 148 (`2bfa827`):** Second 3-model external audit remediation (Neon XHigh `APPROVE`) — O(N) non-comma token-stream aligned comment preservation; entry-normalized `eff_src`, exact cwd-aware `rel_root_prefix_with_cwd` via `/bin/pwd -P` + `strip_macos_private`, `lead_up` ordering fix for sibling `_internal`, `eff_src` + `rel_pfx` cache keying; transitive `.tmi` FP7 freshness (`is_tmi_fresh_transitive`, 0 Z3) + inline `#` comments in `taut_lsp`; `_taut_ui.mjs`/`_taut_rpc.mjs` emission inside `test_runner.blood`; complete `src_dir` wiring across `run`, `query` (incl. `--lowered`), `mutate-spec`, `audit --diff`, and `audit --diff --z3`; `cache clean` safety guards (`P148-A`); `tautc-phase5a-c148` (`71/71 PASS`, `7.67 MiB` libc-only).
> - **Commit 149 (`0c443e1`):** Third 3-model external audit remediation (Neon XHigh `APPROVE`) — inter-token-gap `--` comment extraction + per-declaration `(kind, text)` context alignment; JSON-escaped `pfx`/`eff_src` + `path_has_dotdot` `actual_cwd()`; `TMI_VERSION = 4u32` with CRC32C-checked `TmiEntry.compiler_version`; `taut_lsp` `EVIDENCE_UNCHECKED` -> `"Unchecked"` & `compiler_version` freshness; exact raw path identity in `cache clean`, `.git`/system-root refusal, and restored valid `src_dir = "."`; `tautc-phase5a-c149` (`71/71 PASS`, `7.68 MiB` libc-only).
> - **Commit 150 (`4b4d990`):** Fourth 3-model external audit remediation (Neon XHigh `APPROVE`) — `\\\\` inline-comment safety + string-pool invariant; clause-bucketed `(sec, ord)` alignment + same-line same-`sec` fallback + `+8` `machine` weight; strict O(N) `FmtBuckets` (`2.1 ms`/`2.2 ms`); stale `compiler_version` proof non-promotion guard + `'/'`-only POSIX path splitting; `taut_lsp` quoted `cache_dir` whitespace preservation + `src_dir = "."`; `manifest.blood` POSIX `\\` preservation + case-insensitive `.git` & expanded system-root refusal; `tautc-phase5a-c150` (`71/71 PASS`, `7.70 MiB` libc-only).
> - **Commit 151 (`c6910ff`):** Fifth 3-model external audit remediation (Neon XHigh `APPROVE`) — bounded O(1) `[occ-8..occ+8]` window; `is_drop_prone_hdr_tok` guard; `+12` line-head anchor bonus; newline after `\\\\`; `src` multiset string invariant; monotonic `di_cur`; `module_graph.blood` trailing-`\\` preservation; `%5C` URL encoding; `taut_lsp` `parse_toml_basic_str`; `manifest.blood` case-insensitive system-root checks; `tautc-phase5a-c151` (`71/71 PASS`, `7.70 MiB` libc-only).
> - **Commit 152 (this commit):** Final architectural polish — universal `Fmt.ends_with_ml_str` guard via `fmt_flush_ml_guard` (fixes `match`/`if`/`Array.map` lambda/`.field`/`.await`/`?` universally); O(N) `Map<str, i64>` multiset string invariant run on every file (fallback to `src.to_owned()`, `16,384` alternating strings in `7.5 ms`); exact O(N) clause/field-paired two-pointer walk (`split_decl_blocks` + `align_block_two_pointer`, zero token-alignment `Map` allocations — binary **shrunk 33 KiB** to `7.67 MiB`); full URL percent-encoding (`%`, `\`, `#`, `?`, space) in Source Map v3 `sources`; POSIX `\` preservation in `normalize_rel_path`, `normalize_fix_src_path`, `normalize_virtual_src_path`, and `normalize_vsrc_path`; `tautc-phase5a-c152`.
> **Baseline:** `phase4-freeze` (`7aabe66`, Commit 145, unanimous 3/3 external APPROVE)
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase5a` (`package.json` → `compiler/tests/run_phase5a_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`), and `compiler/PHASE4_REPORT.md` (`phase4-freeze` `7aabe66`) untouched.

---

## 1. Architecture & Deliverables Overview

Phase 5A completes Taut's v1.0 developer experience without altering runtime semantics, proof soundness, or public JS boundary checks, while staying **`350,973 B` under the `8.00 MiB` libc-only binary cap**:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `compiler/pkg/taut_syntax/src/fmt.blood` | 2,323 | Universal `Fmt.ends_with_ml_str` guard (`fmt_flush_ml_guard`), O(N) `Map<str, i64>` multiset string invariant on every file (fallback to `src.to_owned()`), exact O(N) clause/field-paired two-pointer walk (`split_decl_blocks` + `align_block_two_pointer`, zero token-alignment `Map` allocations) |
| `compiler/pkg/taut_syntax/src/syntax_tests.blood` | 871 | Universal `ml_str` (`match`/`if`/`Array.map` lambda), Opus R1–R5, struct closing `}`, positional `_ cb`/`_ task`, multi-param `b: Array(Int)`, alternating strings O(N), re-parse & 3x idempotency tests |
| `compiler/pkg/taut_core/src/module_graph.blood` | 268 | `collect_tt_files_in_src(root, src_dir)`, `collect_tt_files_direct(dir)`, and `normalize_rel_path` (POSIX `\` preserved) |
| `compiler/pkg/taut_js/src/sourcemap.blood` | 352 | VLQ v3 sourcemap generator: `"sourceRoot":""`, `_internal` map `"file":"<Mod>.mjs"`, decl spans (`domain`/`opaque`/`fn`/`view`) |
| `compiler/pkg/taut_js/src/emit_module.blood` | 2,487 | Threads `emit_sourcemap` through `build_js_files_only_ex_opt_sm(..., emit_sourcemap)` and prepends `../` on relative `_internal` source paths |
| `compiler/pkg/taut_js/src/js_tests.blood` | 1,726 | Unit tests for sourcemap fields, decl spans, `_internal` paths, and `--no-sourcemap` omission |
| `compiler/pkg/taut_cache/src/tmi.blood` | 322 | `TMI_VERSION = 4u32` binary format adding CRC32C-checked `compiler_version: str` (rejects v1/v2/v3 headers cleanly) |
| `compiler/pkg/taut_cache/src/incremental.blood` | 2,707 | `build_project_incremental_v2(..., pkg_name, src_dir)`, stale `compiler_version` proof non-promotion guard, `'/'`-only POSIX path splitting, full URL percent-encoding (`%`, `\`, `#`, `?`, space) in Source Map v3 `sources`, `/bin/pwd -P` + `strip_macos_private`, JSON-escaped `pfx`/`eff_src`, `eff_src`+`rel_pfx` cache keying, `emit_package_json_bytes_ex(..., include_ui_runtime)` exporting `./_taut_ui`, `:sm=0` cache key isolation, `prune_stale_tautc_sourcemaps` |
| `compiler/pkg/taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase5a-c152"` |
| `compiler/pkg/taut_cache/src/cache_tests.blood` | 686 | Cache version, `TMI_VERSION = 4` round-trip & v3 rejection, stale `compiler_version` non-promotion, `p%255Cq/sp%20ace%23x%3Fv` URL encoding, `:sm=0` isolation, `package.json` `"exports"`, handwritten map preservation, parent-relative `../sib` tests |
| `compiler/pkg/taut_lsp/package.blood` | 12 | New workspace member package `taut_lsp` (matched by `workspace.blood` `members: ["pkg/*"]`) |
| `compiler/pkg/taut_lsp/src/jsonrpc.blood` | 688 | Zero-dependency JSON-RPC 2.0 `Content-Length` stdio framing with resync recovery on malformed `Content-Length` headers |
| `compiler/pkg/taut_lsp/src/lsp_server.blood` | 1,952 | `taut_lsp.run_lsp_stdio() -> u8` advertising & implementing: `textDocumentSync` (`openClose`/full `change`/`save`) + `publishDiagnostics`, `hover` (`EVIDENCE_UNCHECKED` -> `Unchecked`, `compiler_version` + transitive `.tmi` v4 FP7 freshness), `definition`, `documentSymbol`, `completion` (dot-trigger `.` incl. unparseable mid-edit `Mod.`), `formatting` (comment-preserving `format_source`), `codeAction` (comment-preserving format quick-fix), `codeLens` (assurance level + transitive `.tmi` badge), plus `initialize` (`workspaceFolders[0].uri` fallback) / `shutdown` / `exit` (`0u8` after `shutdown`, `1u8` on unexpected EOF) and `-32601` unknown method; UTF-16 `position.character` indexing, `src_dir = "."`, un-trimmed quoted `cache_dir`, and `parse_toml_basic_str` escape decoding |
| `compiler/pkg/taut_lsp/src/lsp_tests.blood` | 578 | Unit tests for framing/resync, `workspaceFolders[0].uri`, quoted `cache_dir = "proof "` vs `"proof"`, escaped TOML `cache_dir = "c\\d"` / `src_dir = "li\"b"`, `src_dir = "."` root-level imports, inline `#` comment, `EVIDENCE_UNCHECKED` -> `Unchecked`, old `compiler_version` -> `Stale (re-verify)`, transitive FP7 staleness, UTF-16 `"🚀é"` / `"日本語🚀café"`, comment-preserving `formatting`/`codeAction`, and removed nonexistent `Array` builtins |
| `compiler/pkg/taut_audit/src/test_runner.blood` | 1,465 | `run_project_tests_in_src` executes `TopDecl.Test` (emitting `_taut_ui.mjs`/`_taut_rpc.mjs` when needed, skipping `Simulate` when `enabled: false`), `run_project_fn_in_src`, POSIX `\` preservation |
| `compiler/pkg/taut_audit/src/check_fix.blood` | 1,164 | `check_project_with_fix_in_src` with `real_paths` and POSIX `\` preservation |
| `compiler/pkg/taut_audit/src/query.blood` | 533 | `query_project_in_src` and `run_query_lowered_in_src` |
| `compiler/pkg/taut_driver/package.blood` | 18 | Adds `Dep { name: "taut_lsp" }` |
| `compiler/pkg/taut_driver/src/manifest.blood` | 619 | Zero-dependency `taut.toml` parser (`[package]` + legacy `[project]` alias sharing `seen_pkg`, `[build]`, `[verify]`, `[test]`), `'/'`-only POSIX path handling preserving `assets\\`, `canonicalize_posix_for_check`, case-insensitive `.git` segment rejection, `ascii_lower_str(canon)` case-insensitive system-root refusal, valid `src_dir = "."`, default `sourcemap = true`, duplicate-key & leading-zero rejection |
| `compiler/pkg/taut_driver/src/init_cli.blood` | 393 | `tautc init [<dir>] [--name <pkg>] [--template <core\|async\|ui>] [--force] [--json]`, full destination preflight, strict exit `2` on missing values / unknown `-*` flags, `init_json_escape`, 3 `fmt --check`-clean templates (`core` L3 ledger+`test`, `async` L1 server+`Scope`/`Ref`/`simulate`, `ui` L3 counter `machine`+`view`) |
| `compiler/pkg/taut_driver/src/main.blood` | 1,704 | Wires `tautc lsp [--stdio]`, `tautc init`, file/dir `tautc fmt [--check\|--write]`, `taut.toml` defaults + `--no-*` overrides, post-manifest `--erase-proved-checks`, `src_dir` wiring across `check`/`test`/`run`/`query`/`audit`/`build`, exact raw-path `cache clean` (JSON-escaped output), `build_project_incremental_v2`, `--stdin --no-sourcemap` pruning & `--stdin --emit-pkg-json`, `tautc 1.0.0` |
| `compiler/pkg/taut_driver/src/verify_cli.blood` | 1,254 | `load_tt_inputs_auto_src` (POSIX `\` preserved) loading each target's own `taut.toml` `src_dir` and `[verify]` defaults across `verify`, `lock`, `mutate-spec`, and `audit --diff --z3`; populates `TmiEntry.compiler_version` |
| `compiler/tests/diff_phase5a.ts` | 1,117 | Dual-runtime Phase 5A suite §1–§4 (`232/232` Bun, `234/234` Node): VLQ v3 sourcemaps (incl. `a%5Cb`, `p%255Cq`, `sp%20ace%23x` under `node --enable-source-maps`), partial incremental `package.json` + `./_taut_ui`, live `tautc lsp --stdio` + 3b–3e, all 3 `init` templates `fmt --check`-clean, UI `tautc test`, broken `core` `tautc test`, `cache clean` raw path identity + case-insensitive `.git`/system roots, `fmt` universal `ends_with_ml_str` + two-pointer + alternating strings O(N), `src_dir="assets\\"` end-to-end |
| `compiler/tests/run_phase5a_gate.ts` | 899 | Master 71-step Phase 5A exit-gate runner (`bun run test:phase5a`) |
| `README.md` | 93 | Updated v1.0 quickstart (distinguishing `core`/`ui` L3 vs `async` L1) and measured metrics |

---

## 2. Compiler Health, Sanitizers, Release Binary & Runtime Sizes

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`6 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | **`174/174 passed`** (`executed=45, cached=129, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`174/174 passed`** (`executed=174, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`174/174 passed`** (`executed=174, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`7.67 MiB`** (`8,037,635 B`, **`350,973 B` headroom**, `-33 KiB` vs c151!) | `<= 8 MiB` (`8,388,608 B`) | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (libc-only=`true`) | libc-only | PASS |
| Build time / RSS (Blood rebuild after `c152` `fmt`/`core`/`cache` edits) | `run_phase5a_gate.ts` release build | **`686 ms`** (`686.2 ms`), **`peakRSS = 879.8 MiB`** (`922,517,504 B`) | measured | PASS |
| Non-UI sync UI/RPC cost | `SyncOnly` | **`0 B`** (`syncLeak = false`) | `0 B` | PASS |
| Async-only UI/RPC cost | `AsyncOnly` (`uses { Async }`, no UI/RPC) | **`0 B`** (`asyncHasAsync = true`, `asyncLeakUiRpc = false`) | `0 B` | PASS |
| `_taut_ui.mjs` size | `gzip -9` | **`9,251 B` raw / `4,666 B` gz** | `<= 4,736 B` gz | PASS |
| `_taut_rpc.mjs` size | `gzip -9` | **`2,689 B` raw / `1,348 B` gz** | `<= 1,536 B` gz | PASS |
| `_taut_async.mjs` / `_taut_sim.mjs` | `gzip -9` | **`2,523 B` / `4,257 B` gz** (`6,780 B` combined) | `<= 7,168 B` gz | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun baseline bench (`JSC`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.93x`** (`ledger(f):1.16x inventory(f):1.30x invoice(f):1.15x ledger(i):1.93x inventory(i):1.21x invoice(i):1.01x`) | `<= 2.00x` | PASS |
| Node baseline bench (`V8`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.87x`** (`ledger(f):1.29x inventory(f):1.41x invoice(f):1.25x ledger(i):1.44x inventory(i):1.87x invoice(i):1.35x`) | `<= 2.00x` | PASS |

---

## 3. Phase 4 Optimization Benchmarks (Re-Verified in Gate `71/71`)

### 3.1 Bun `1.4.5` (JSC) — Peak `Opt/Hand = 1.321x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `311.8 ns` | `295.9 ns` | `266.4 ns` | `1.054x` | **`1.111x`** | PASS |
| `inventory.reserve (facade)` | `32.6 ns` | `32.9 ns` | `24.9 ns` | `0.988x` | **`1.321x`** | PASS |
| `invoice.50 items (facade)` | `1,790.9 ns` | `1,763.3 ns` | `1,564.7 ns` | `1.016x` | **`1.127x`** | PASS |
| `ledger (internal fast path)` | `12.4 ns` | `6.3 ns` | `6.3 ns` | **`1.983x`** | **`0.990x`** | PASS |
| `inventory (internal fast path)` | `3.5 ns` | `3.0 ns` | `3.0 ns` | **`1.175x`** | **`0.997x`** | PASS |
| `invoice.50 (internal fast path)` | `55.1 ns` | `39.8 ns` | `56.9 ns` | **`1.383x`** | **`0.700x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `19,178.9 ns` | `789.3 ns` | `731.3 ns` | `0.041x` | **`24.3x` faster** | **`1.079x`** | PASS |
| `map \|> all (1k internal, fused)` | `14,661.4 ns` | `637.0 ns` | `675.1 ns` | `0.043x` | **`23.0x` faster** | **`0.944x`** | PASS |

### 3.2 Node `v26.15.1` (V8 `14.6.202.34-node.59`) — Peak `Opt/Hand = 1.344x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `268.0 ns` | `244.7 ns` | `211.5 ns` | `1.095x` | **`1.157x`** | PASS |
| `inventory.reserve (facade)` | `76.1 ns` | `74.7 ns` | `55.6 ns` | `1.018x` | **`1.344x`** | PASS |
| `invoice.50 items (facade)` | `3,048.8 ns` | `3,005.5 ns` | `2,393.9 ns` | `1.014x` | **`1.256x`** | PASS |
| `ledger (internal fast path)` | `12.3 ns` | `2.7 ns` | `9.0 ns` | **`4.481x`** | **`0.306x`** | PASS |
| `inventory (internal fast path)` | `4.3 ns` | `2.8 ns` | `3.0 ns` | **`1.530x`** | **`0.923x`** | PASS |
| `invoice.50 (internal fast path)` | `56.9 ns` | `30.5 ns` | `44.9 ns` | **`1.867x`** | **`0.679x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `3,723.2 ns` | `539.8 ns` | `580.5 ns` | `0.145x` | **`6.9x` faster** | **`0.930x`** | PASS |
| `map \|> all (1k internal, fused)` | `3,524.6 ns` | `513.1 ns` | `504.3 ns` | `0.146x` | **`6.9x` faster** | **`1.017x`** | PASS |

---

## 4. Master Phase 5A Exit Gate (`bun run test:phase5a` — `71/71` Steps, `317.2 s`)

### 4.1 Phase 5A Steps (`3/3` PASS)

| Step | Runtime / Check | Measured Result | Elapsed | Status |
|---|---|---|---:|---|
| `bun: diff_phase5a.ts` | Bun `1.4.5` (JSC) | `PASS diff_phase5a (bun): 232/232 checks, zombieZ3=0` | `759 ms` | PASS |
| `node: diff_phase5a.ts` | Node `v26.15.1` (V8) | `PASS diff_phase5a (node): 234/234 checks, zombieZ3=0` | `855 ms` | PASS |
| `zero zombie z3 processes` | PID-scoped runner tree | `0 zombie z3 processes (runner PID tree)` | `20 ms` | PASS |

### 4.2 Regression Steps (`68/68` PASS)

- **Phase 4 (`4/4` PASS):** `diff_phase4.ts` (`574/574` Bun `965 ms`, `580/580` Node `1,387 ms`, `0` V8 deopts, `zombieZ3=0`), `bench_phase4.ts` (`peak Opt/Hand`: Bun `1.321x` `60,367 ms`, Node `1.344x` `36,150 ms`, `markers = 2`).
- **Phase 3B (`5/5` PASS):** `diff_phase3b.ts` **`558/558`** (Bun `1,474 ms` & Node `1,528 ms`, `zombieZ3=0`), `checkout_ui` (`L3 = 3/3 Proved`, `witnesses = 4`, `lowered = 1`, `56 ms`), `shadcn_wrappers` (`10` wrappers, max `18 LOC`, `build = true`, `tsc = OK`, `13 .d.mts`, `330 ms`), `ui/rpc` runtime sizes (`sync = 0 B`, `asyncOnly = 0 B`, `ui = 4,666 B gz`, `rpc = 1,348 B gz`, `9 ms`).
- **Phase 3A (`6/6` PASS):** `diff_phase3a.ts` **`417/417`** (Bun `1,009 ms` & Node `1,145 ms`, `zombieZ3=0`), async/sim runtime sizes (`syncAsync = 0 B`, `async = 2,523 B gz`, `sim = 4,257 B gz`, `total = 6,780 B / 7,168 B gz`, `5 ms`), `order_service.tt` L3 `verify --ci` (`reserve_cas = Proved`, `order_total = Proved`, `40 ms`), `sim_races.tt` `--sim --dpor --shrink` (Bun `53 ms` & Node `79 ms`, `bug=false(sw=3), cas_fixed=true`).
- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `6,655 ms` & Node `6,741 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,637 ms` & Node `1,655 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `62 ms`, `inventory` `55 ms`, `invoice` `146 ms`, `checkout_machine` `99 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** `blood check --all-errors` (`6 ms`), `blood test` (`174/174`, `10,332 ms`), `blood test --asan` (`174/174`, `11,475 ms`), `blood test --ubsan` (`174/174`, `6,517 ms`), release build (`7.67 MiB` libc-only, `686 ms`, `peakRSS = 879.8 MiB`), `diff_numerics` (`5,245`), `diff_syntax`, `diff_resolve` (`26`), `diff_typecheck_decls` (`42`), `diff_typecheck` (`918`), `diff_corpus` (`multimod 52`, `0` mismatches), `diff_opus_probes` (`555/565`, `10` allow), `diff_l1_trust` (`59`), `diff_eval` (`818`), `diff_js_core` (`52`), `diff_js_boundary` (`20`), `diff_gate2_probes` (`1,328`), `diff_matrix` (`2,506`), `fuzz_typecheck` (`24,500` ×2 + seeds `860001` `24,092` & `5550123` `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen` (`500` / `447`, `0` disc), `diff_cache` (`26` tests, warm `2 ms`, body `3 ms`), `diff_audit_cli` (`15`), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.93x` / Node `1.87x`).

---

## 5. Known Deferred Items / Non-Blocking Notes

- `taut_lsp/src/jsonrpc.blood:226` `jp_parse_num` returns `0i64` on integer overflow (non-blocking nit).
- LSP `references` and `rename` providers are intentionally not implemented in Phase 5A (8 advertised capability groups + lifecycle/`-32601` listed above).
- Carried forward from Phase 4: `Array.filter`/`Array.any` codegen/fusion hooks await wiring in `taut_typecheck`/`taut_interp` (`Array.sum_by` remains contract-only); `vcgen.blood` does not yet emit universal element-domain axioms for `Array(Int)` / `Array(Domain)` parameters on `Array.get` return-range VCs.
