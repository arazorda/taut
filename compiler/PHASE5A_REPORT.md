# Taut Phase 5A Exit-Gate Report (v1.0 DX, LSP, VLQ v3 Sourcemaps & Packaging)

> **Status:** **PASS — 71/71 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `6/6` Phase 3A + `5/5` Phase 3B + `4/4` Phase 4 + `3/3` Phase 5A, `316.6 s` total) — v1.0 Release Candidate (Commit 150)**
> **Commit Series:**
> - **Commit 146 (`7a36147`):** Initial Phase 5A / v1.0.0 — native `taut_lsp`, VLQ v3 sourcemaps, `--emit-pkg-json` realm-partitioned `"exports"`, `taut.toml` manifest w/ legacy `[project]` alias, `tautc init` (`core`/`async`/`ui`), file/dir `tautc fmt`, `diff_phase5a.ts`, `run_phase5a_gate.ts`, `tautc-phase5a-c146` (`71/71 PASS`, `7.59 MiB` libc-only).
> - **Commit 147 (`5ba3502`):** First 3-model external audit remediation — multiline `Tuple`/`Array` trailing commas + comment-preserving `format_source`; custom `src_dir` & direct dir file discovery; `build_project_incremental_v2` preserving unchanged modules & custom package name in `package.json` + `./_taut_ui` export; sibling/nested `src_dir` sourcemap source-path rewriting (`"sourceRoot":""` preserved); `taut_lsp` FP7 freshness, custom `cache_dir`, UTF-16 `position.character`, `Content-Length: abc` resync, `workspaceFolders[0].uri`, cleaned `Core.*` completions; `tautc test` executing `TopDecl.Test`; `init` full preflight & `fmt --check`-clean templates; `manifest` `sourcemap = true` default, duplicate-key & leading-zero rejection; `tautc-phase5a-c147` (`71/71 PASS`, `7.63 MiB` libc-only).
> - **Commit 148 (`2bfa827`):** Second 3-model external audit remediation (Neon XHigh `APPROVE`) — O(N) non-comma token-stream aligned comment preservation; entry-normalized `eff_src`, exact cwd-aware `rel_root_prefix_with_cwd` via `/bin/pwd -P` + `strip_macos_private`, `lead_up` ordering fix for sibling `_internal`, `eff_src` + `rel_pfx` cache keying; transitive `.tmi` FP7 freshness (`is_tmi_fresh_transitive`, 0 Z3) + inline `#` comments in `taut_lsp`; `_taut_ui.mjs`/`_taut_rpc.mjs` emission inside `test_runner.blood`; complete `src_dir` wiring across `run`, `query` (incl. `--lowered`), `mutate-spec`, `audit --diff`, and `audit --diff --z3`; `cache clean` safety guards (`P148-A`); `tautc-phase5a-c148` (`71/71 PASS`, `7.67 MiB` libc-only).
> - **Commit 149 (`0c443e1`):** Third 3-model external audit remediation (Neon XHigh `APPROVE`) — inter-token-gap `--` comment extraction + per-declaration `(kind, text)` context alignment; JSON-escaped `pfx`/`eff_src` + `path_has_dotdot` `actual_cwd()`; `TMI_VERSION = 4u32` with CRC32C-checked `TmiEntry.compiler_version`; `taut_lsp` `EVIDENCE_UNCHECKED` -> `"Unchecked"` & `compiler_version` freshness; exact raw path identity in `cache clean`, `.git`/system-root refusal, and restored valid `src_dir = "."`; `tautc-phase5a-c149` (`71/71 PASS`, `7.68 MiB` libc-only).
> - **Commit 150 (this commit):** Final 3-model external audit remediation — never appends inline comments onto `\\\\` multiline string lines + post-format string-pool equality invariant; clause-bucketed `(sec, ord)` alignment + same-line same-`sec` fallback for dropped `uses {}`/`fails { E }` + `+8` `si - 2` weight for same-type reordered `machine` fields; strict O(N) `FmtBuckets` alignment (`640` stmts: `2.1 ms`, `1,200` stmts: `2.2 ms`); stale `compiler_version` proof non-promotion guard in `incremental.blood` + `'/'`-only POSIX path splitting (`a\\b` preserved); `taut_lsp` preserving quoted `cache_dir` whitespace (`"proof "` vs `"proof"`) + `src_dir = "."` root-level module support; `manifest.blood` POSIX backslash preservation (`assets\\`) + canonicalized case-insensitive `.git` segment & expanded system-root refusal; `tautc-phase5a-c150`.
> **Baseline:** `phase4-freeze` (`7aabe66`, Commit 145, unanimous 3/3 external APPROVE)
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase5a` (`package.json` → `compiler/tests/run_phase5a_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`), and `compiler/PHASE4_REPORT.md` (`phase4-freeze` `7aabe66`) untouched.

---

## 1. Architecture & Deliverables Overview

Phase 5A completes Taut's v1.0 developer experience without altering runtime semantics, proof soundness, or public JS boundary checks, while staying **`317,965 B` under the `8.00 MiB` libc-only binary cap**:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `compiler/pkg/taut_syntax/src/fmt.blood` | 2,231 | Multiline `Tuple`/`Array` trailing commas + inter-token-gap `--` comment extraction + `\\\\` inline-comment safety & post-format string-pool equality invariant + clause-bucketed `(sec, ord)` alignment + same-line same-`sec` fallback + `+8` `machine` tie-break + strict O(N) `FmtBuckets` (`2.2 ms` on 1,200 stmts) |
| `compiler/pkg/taut_syntax/src/syntax_tests.blood` | 715 | All comment-position, `\\\\` comma-comment, interleaved `ensures`/`requires`, dropped `uses {}`, same-type reordered `machine`, 640-stmt linear perf, re-parse, and 3x idempotency tests |
| `compiler/pkg/taut_core/src/module_graph.blood` | 273 | `collect_tt_files_in_src(root, src_dir)` and `collect_tt_files_direct(dir)` |
| `compiler/pkg/taut_js/src/sourcemap.blood` | 352 | VLQ v3 sourcemap generator: `"sourceRoot":""`, `_internal` map `"file":"<Mod>.mjs"`, decl spans (`domain`/`opaque`/`fn`/`view`) |
| `compiler/pkg/taut_js/src/emit_module.blood` | 2,487 | Threads `emit_sourcemap` through `build_js_files_only_ex_opt_sm(..., emit_sourcemap)` and prepends `../` on relative `_internal` source paths |
| `compiler/pkg/taut_js/src/js_tests.blood` | 1,726 | Unit tests for sourcemap fields, decl spans, `_internal` paths, and `--no-sourcemap` omission |
| `compiler/pkg/taut_cache/src/tmi.blood` | 322 | `TMI_VERSION = 4u32` binary format adding CRC32C-checked `compiler_version: str` (rejects v1/v2/v3 headers cleanly) |
| `compiler/pkg/taut_cache/src/incremental.blood` | 2,697 | `build_project_incremental_v2(..., pkg_name, src_dir)`, stale `compiler_version` proof non-promotion guard, `'/'`-only POSIX path splitting (`a\\b`), `/bin/pwd -P` + `strip_macos_private`, JSON-escaped `pfx`/`eff_src`, `eff_src`+`rel_pfx` cache keying, `emit_package_json_bytes_ex(..., include_ui_runtime)` exporting `./_taut_ui`, `:sm=0` cache key isolation, `prune_stale_tautc_sourcemaps` |
| `compiler/pkg/taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase5a-c150"` |
| `compiler/pkg/taut_cache/src/cache_tests.blood` | 684 | Cache version, `TMI_VERSION = 4` round-trip & v3 rejection, stale `compiler_version` non-promotion, POSIX `a\\b` sourcemaps, `:sm=0` isolation, `package.json` `"exports"`, handwritten map preservation, JSON-escaping & parent-relative `../sib` tests |
| `compiler/pkg/taut_lsp/package.blood` | 12 | New workspace member package `taut_lsp` (matched by `workspace.blood` `members: ["pkg/*"]`) |
| `compiler/pkg/taut_lsp/src/jsonrpc.blood` | 688 | Zero-dependency JSON-RPC 2.0 `Content-Length` stdio framing with resync recovery on malformed `Content-Length` headers |
| `compiler/pkg/taut_lsp/src/lsp_server.blood` | 1,919 | `taut_lsp.run_lsp_stdio() -> u8` advertising & implementing: `textDocumentSync` (`openClose`/full `change`/`save`) + `publishDiagnostics`, `hover` (`EVIDENCE_UNCHECKED` -> `Unchecked`, `compiler_version` + transitive `.tmi` v4 FP7 freshness), `definition`, `documentSymbol`, `completion` (dot-trigger `.` incl. unparseable mid-edit `Mod.`), `formatting` (comment-preserving `format_source`), `codeAction` (comment-preserving format quick-fix), `codeLens` (assurance level + transitive `.tmi` badge), plus `initialize` (`workspaceFolders[0].uri` fallback) / `shutdown` / `exit` (`0u8` after `shutdown`, `1u8` on unexpected EOF) and `-32601` unknown method; UTF-16 `position.character` indexing, `src_dir = "."`, and un-trimmed quoted `cache_dir` |
| `compiler/pkg/taut_lsp/src/lsp_tests.blood` | 503 | Unit tests for framing/resync, `workspaceFolders[0].uri`, quoted `cache_dir = "proof "` vs `"proof"`, `src_dir = "."` root-level imports, `cache_dir` inline `#` comment, `EVIDENCE_UNCHECKED` -> `Unchecked`, old `compiler_version` -> `Stale (re-verify)`, transitive FP7 staleness, UTF-16 `"🚀é"` / `"日本語🚀café"`, comment-preserving `formatting`/`codeAction`, and removed nonexistent `Array` builtins |
| `compiler/pkg/taut_audit/src/test_runner.blood` | 1,465 | `run_project_tests_in_src` executes `TopDecl.Test` (via `run_project_sim_tests_in_src` emitting `_taut_ui.mjs`/`_taut_rpc.mjs` when needed, skipping `Simulate` when `enabled: false`), plus `run_project_fn_in_src` |
| `compiler/pkg/taut_audit/src/check_fix.blood` | 1,164 | `check_project_with_fix_in_src` with `real_paths` for accurate `--fix` writes on custom `src_dir` |
| `compiler/pkg/taut_audit/src/query.blood` | 533 | `query_project_in_src` and `run_query_lowered_in_src` |
| `compiler/pkg/taut_driver/package.blood` | 18 | Adds `Dep { name: "taut_lsp" }` |
| `compiler/pkg/taut_driver/src/manifest.blood` | 600 | Zero-dependency `taut.toml` parser (`[package]` + legacy `[project]` alias sharing `seen_pkg`, `[build]`, `[verify]`, `[test]`), `'/'`-only POSIX path handling preserving `assets\\`, `canonicalize_posix_for_check`, case-insensitive `.git` segment rejection, expanded system-root refusal (`/etc`, `/usr`, `/bin`, `/sbin`, `/System`, `/var`, `/tmp`, `/private`, `/private/{tmp,etc,var}`, `/dev`, `/proc`, `/Library`, `/Applications`, `/Users`, `/home`), valid `src_dir = "."`, default `sourcemap = true`, duplicate-key & leading-zero rejection |
| `compiler/pkg/taut_driver/src/init_cli.blood` | 393 | `tautc init [<dir>] [--name <pkg>] [--template <core\|async\|ui>] [--force] [--json]`, full destination preflight before writing, strict exit `2` on missing values / unknown `-*` flags, `init_json_escape`, 3 `fmt --check`-clean templates (`core` L3 ledger+`test`, `async` L1 server+`Scope`/`Ref`/`simulate`, `ui` L3 counter `machine`+`view`) |
| `compiler/pkg/taut_driver/src/main.blood` | 1,704 | Wires `tautc lsp [--stdio]`, `tautc init`, file/dir `tautc fmt [--check\|--write]`, `taut.toml` defaults + `--no-*` overrides, post-manifest `--erase-proved-checks`, `src_dir` wiring across `check`/`test`/`run`/`query`/`audit`/`build`, exact raw-path `cache clean` (JSON-escaped output), `build_project_incremental_v2`, `--stdin --no-sourcemap` pruning & `--stdin --emit-pkg-json`, `tautc 1.0.0` |
| `compiler/pkg/taut_driver/src/verify_cli.blood` | 1,254 | `load_tt_inputs_auto_src` loading each target's own `taut.toml` `src_dir` and `[verify]` defaults across `verify`, `lock`, `mutate-spec`, and `audit --diff --z3`; populates `TmiEntry.compiler_version` |
| `compiler/tests/diff_phase5a.ts` | 1,010 | Dual-runtime Phase 5A suite §1–§4 (`204/204` Bun, `205/205` Node): VLQ v3 sourcemaps, partial incremental `package.json` + `./_taut_ui`, live `tautc lsp --stdio` + 3b transitive FP7 + 3c `Unchecked` + 3d `src_dir="."`/`"proof "`, all 3 `init` templates `fmt --check`-clean, UI `tautc test`, broken `core` `tautc test`, `cache clean` POSIX backslash `'assets\\'` + trailing space `'assets '` + case-insensitive `.git` + system roots + `<proj-root>`, `fmt` `\\\\` SQL & clause buckets & 640-stmt perf, full `src_dir="lib"` across all commands |
| `compiler/tests/run_phase5a_gate.ts` | 899 | Master 71-step Phase 5A exit-gate runner (`bun run test:phase5a`) |
| `README.md` | 93 | Updated v1.0 quickstart (distinguishing `core`/`ui` L3 vs `async` L1) and measured metrics |

---

## 2. Compiler Health, Sanitizers, Release Binary & Runtime Sizes

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`6 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | **`171/171 passed`** (`executed=44, cached=127, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`171/171 passed`** (`executed=171, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`171/171 passed`** (`executed=171, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`7.70 MiB`** (`8,070,643 B`, **`317,965 B` headroom**) | `<= 8 MiB` (`8,388,608 B`) | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (libc-only=`true`) | libc-only | PASS |
| Build time / RSS (cached incremental Blood build) | `run_phase5a_gate.ts` release build | **`599 ms`** (`599.3 ms`), **`peakRSS = 354.1 MiB`** (`371,310,592 B`) | measured | PASS |
| Non-UI sync UI/RPC cost | `SyncOnly` | **`0 B`** (`syncLeak = false`) | `0 B` | PASS |
| Async-only UI/RPC cost | `AsyncOnly` (`uses { Async }`, no UI/RPC) | **`0 B`** (`asyncHasAsync = true`, `asyncLeakUiRpc = false`) | `0 B` | PASS |
| `_taut_ui.mjs` size | `gzip -9` | **`9,251 B` raw / `4,666 B` gz** | `<= 4,736 B` gz | PASS |
| `_taut_rpc.mjs` size | `gzip -9` | **`2,689 B` raw / `1,348 B` gz** | `<= 1,536 B` gz | PASS |
| `_taut_async.mjs` / `_taut_sim.mjs` | `gzip -9` | **`2,523 B` / `4,257 B` gz** (`6,780 B` combined) | `<= 7,168 B` gz | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun baseline bench (`JSC`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.93x`** (`ledger(f):1.17x inventory(f):1.32x invoice(f):1.15x ledger(i):1.93x inventory(i):1.21x invoice(i):1.08x`) | `<= 2.00x` | PASS |
| Node baseline bench (`V8`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.88x`** (`ledger(f):1.27x inventory(f):1.40x invoice(f):1.24x ledger(i):1.44x inventory(i):1.88x invoice(i):1.34x`) | `<= 2.00x` | PASS |

---

## 3. Phase 4 Optimization Benchmarks (Re-Verified in Gate `71/71`)

### 3.1 Bun `1.4.5` (JSC) — Peak `Opt/Hand = 1.325x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `308.2 ns` | `294.0 ns` | `264.8 ns` | `1.048x` | **`1.111x`** | PASS |
| `inventory.reserve (facade)` | `32.5 ns` | `32.8 ns` | `24.8 ns` | `0.992x` | **`1.325x`** | PASS |
| `invoice.50 items (facade)` | `1,759.1 ns` | `1,771.9 ns` | `1,519.0 ns` | `0.993x` | **`1.166x`** | PASS |
| `ledger (internal fast path)` | `12.3 ns` | `6.1 ns` | `6.2 ns` | **`2.015x`** | **`0.983x`** | PASS |
| `inventory (internal fast path)` | `3.5 ns` | `3.0 ns` | `3.0 ns` | **`1.172x`** | **`0.993x`** | PASS |
| `invoice.50 (internal fast path)` | `53.7 ns` | `42.4 ns` | `57.8 ns` | **`1.267x`** | **`0.733x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `18,962.4 ns` | `812.9 ns` | `729.4 ns` | `0.043x` | **`23.3x` faster** | **`1.115x`** | PASS |
| `map \|> all (1k internal, fused)` | `14,526.2 ns` | `659.4 ns` | `674.6 ns` | `0.045x` | **`22.0x` faster** | **`0.978x`** | PASS |

### 3.2 Node `v26.15.1` (V8 `14.6.202.34-node.59`) — Peak `Opt/Hand = 1.364x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `271.3 ns` | `243.4 ns` | `213.1 ns` | `1.115x` | **`1.142x`** | PASS |
| `inventory.reserve (facade)` | `77.4 ns` | `74.5 ns` | `54.6 ns` | `1.039x` | **`1.364x`** | PASS |
| `invoice.50 items (facade)` | `2,989.8 ns` | `2,962.5 ns` | `2,435.9 ns` | `1.009x` | **`1.216x`** | PASS |
| `ledger (internal fast path)` | `12.3 ns` | `2.7 ns` | `9.1 ns` | **`4.470x`** | **`0.303x`** | PASS |
| `inventory (internal fast path)` | `4.2 ns` | `2.8 ns` | `2.9 ns` | **`1.527x`** | **`0.950x`** | PASS |
| `invoice.50 (internal fast path)` | `56.2 ns` | `30.4 ns` | `44.9 ns` | **`1.847x`** | **`0.678x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `3,739.8 ns` | `582.2 ns` | `598.5 ns` | `0.156x` | **`6.4x` faster** | **`0.973x`** | PASS |
| `map \|> all (1k internal, fused)` | `3,524.7 ns` | `485.6 ns` | `523.4 ns` | `0.138x` | **`7.3x` faster** | **`0.928x`** | PASS |

---

## 4. Master Phase 5A Exit Gate (`bun run test:phase5a` — `71/71` Steps, `316.6 s`)

### 4.1 Phase 5A Steps (`3/3` PASS)

| Step | Runtime / Check | Measured Result | Elapsed | Status |
|---|---|---|---:|---|
| `bun: diff_phase5a.ts` | Bun `1.4.5` (JSC) | `PASS diff_phase5a (bun): 204/204 checks, zombieZ3=0` | `638 ms` | PASS |
| `node: diff_phase5a.ts` | Node `v26.15.1` (V8) | `PASS diff_phase5a (node): 205/205 checks, zombieZ3=0` | `745 ms` | PASS |
| `zero zombie z3 processes` | PID-scoped runner tree | `0 zombie z3 processes (runner PID tree)` | `21 ms` | PASS |

### 4.2 Regression Steps (`68/68` PASS)

- **Phase 4 (`4/4` PASS):** `diff_phase4.ts` (`574/574` Bun `964 ms`, `580/580` Node `1,414 ms`, `0` V8 deopts, `zombieZ3=0`), `bench_phase4.ts` (`peak Opt/Hand`: Bun `1.325x` `59,906 ms`, Node `1.364x` `36,362 ms`, `markers = 2`).
- **Phase 3B (`5/5` PASS):** `diff_phase3b.ts` **`558/558`** (Bun `1,474 ms` & Node `1,523 ms`, `zombieZ3=0`), `checkout_ui` (`L3 = 3/3 Proved`, `witnesses = 4`, `lowered = 1`, `55 ms`), `shadcn_wrappers` (`10` wrappers, max `18 LOC`, `build = true`, `tsc = OK`, `13 .d.mts`, `329 ms`), `ui/rpc` runtime sizes (`sync = 0 B`, `asyncOnly = 0 B`, `ui = 4,666 B gz`, `rpc = 1,348 B gz`, `8 ms`).
- **Phase 3A (`6/6` PASS):** `diff_phase3a.ts` **`417/417`** (Bun `1,008 ms` & Node `1,149 ms`, `zombieZ3=0`), async/sim runtime sizes (`syncAsync = 0 B`, `async = 2,523 B gz`, `sim = 4,257 B gz`, `total = 6,780 B / 7,168 B gz`, `5 ms`), `order_service.tt` L3 `verify --ci` (`reserve_cas = Proved`, `order_total = Proved`, `40 ms`), `sim_races.tt` `--sim --dpor --shrink` (Bun `53 ms` & Node `78 ms`, `bug=false(sw=3), cas_fixed=true`).
- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `6,625 ms` & Node `6,666 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,633 ms` & Node `1,641 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `61 ms`, `inventory` `55 ms`, `invoice` `148 ms`, `checkout_machine` `99 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** `blood check --all-errors` (`6 ms`), `blood test` (`171/171`, `10,309 ms`), `blood test --asan` (`171/171`, `11,446 ms`), `blood test --ubsan` (`171/171`, `6,527 ms`), release build (`7.70 MiB` libc-only, `599 ms`, `peakRSS = 354.1 MiB` cached incremental), `diff_numerics` (`5,245`), `diff_syntax`, `diff_resolve` (`26`), `diff_typecheck_decls` (`42`), `diff_typecheck` (`918`), `diff_corpus` (`multimod 52`, `0` mismatches), `diff_opus_probes` (`555/565`, `10` allow), `diff_l1_trust` (`59`), `diff_eval` (`818`), `diff_js_core` (`52`), `diff_js_boundary` (`20`), `diff_gate2_probes` (`1,328`), `diff_matrix` (`2,506`), `fuzz_typecheck` (`24,500` ×2 + seeds `860001` `24,092` & `5550123` `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen` (`500` / `447`, `0` disc), `diff_cache` (`26` tests, warm `2 ms`, body `3 ms`), `diff_audit_cli` (`15`), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.93x` / Node `1.88x`).

---

## 5. Known Deferred Items / Non-Blocking Notes

- `taut_lsp/src/jsonrpc.blood:226` `jp_parse_num` returns `0i64` on integer overflow (non-blocking nit).
- LSP `references` and `rename` providers are intentionally not implemented in Phase 5A (8 advertised capability groups + lifecycle/`-32601` listed above).
- Carried forward from Phase 4: `Array.filter`/`Array.any` codegen/fusion hooks await wiring in `taut_typecheck`/`taut_interp` (`Array.sum_by` remains contract-only); `vcgen.blood` does not yet emit universal element-domain axioms for `Array(Int)` / `Array(Domain)` parameters on `Array.get` return-range VCs.
