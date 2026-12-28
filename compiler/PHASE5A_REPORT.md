# Taut Phase 5A Exit-Gate Report (v1.0 DX, LSP, VLQ v3 Sourcemaps & Packaging)

> **Status:** **PASS — 71/71 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `6/6` Phase 3A + `5/5` Phase 3B + `4/4` Phase 4 + `3/3` Phase 5A, `319.3 s` total) — v1.0 Release Candidate (Commit 158)**
> **Commit Series:**
> - **Commit 146 (`7a36147`):** Initial Phase 5A / v1.0.0 — native `taut_lsp`, VLQ v3 sourcemaps, `--emit-pkg-json` realm-partitioned `"exports"`, `taut.toml` manifest w/ legacy `[project]` alias, `tautc init` (`core`/`async`/`ui`), file/dir `tautc fmt`, `diff_phase5a.ts`, `run_phase5a_gate.ts`, `tautc-phase5a-c146` (`71/71 PASS`, `7,954,963 B` / `7.59 MiB` libc-only).
> - **Commit 147 (`5ba3502`):** First 3-model external audit remediation — multiline `Tuple`/`Array` trailing commas + comment-preserving `format_source`; custom `src_dir` & direct dir file discovery; `build_project_incremental_v2` preserving unchanged modules & custom package name in `package.json` + `./_taut_ui` export; sibling/nested `src_dir` sourcemap source-path rewriting (`"sourceRoot":""` preserved); `taut_lsp` FP7 freshness, custom `cache_dir`, UTF-16 `position.character`, `Content-Length: abc` resync, `workspaceFolders[0].uri`, cleaned `Core.*` completions; `tautc test` executing `TopDecl.Test`; `init` full preflight & `fmt --check`-clean templates; `manifest` `sourcemap = true` default, duplicate-key & leading-zero rejection; `tautc-phase5a-c147` (`71/71 PASS`, `8,004,547 B` / `7.63 MiB` libc-only).
> - **Commit 148 (`2bfa827`):** Second 3-model external audit remediation (Neon XHigh `APPROVE`) — O(N) non-comma token-stream aligned comment preservation; entry-normalized `eff_src`, exact cwd-aware `rel_root_prefix_with_cwd` via `/bin/pwd -P` + `strip_macos_private`, `lead_up` ordering fix for sibling `_internal`, `eff_src` + `rel_pfx` cache keying; transitive `.tmi` FP7 freshness (`is_tmi_fresh_transitive`, 0 Z3) + inline `#` comments in `taut_lsp`; `_taut_ui.mjs`/`_taut_rpc.mjs` emission inside `test_runner.blood`; complete `src_dir` wiring across `run`, `query` (incl. `--lowered`), `mutate-spec`, `audit --diff`, and `audit --diff --z3`; `cache clean` safety guards (`P148-A`); `tautc-phase5a-c148` (`71/71 PASS`, `8,037,587 B` / `7.67 MiB` libc-only).
> - **Commit 149 (`0c443e1`):** Third 3-model external audit remediation (Neon XHigh `APPROVE`) — inter-token-gap `--` comment extraction + per-declaration `(kind, text)` context alignment; JSON-escaped `pfx`/`eff_src` + `path_has_dotdot` `actual_cwd()`; `TMI_VERSION = 4u32` with CRC32C-checked `TmiEntry.compiler_version`; `taut_lsp` `EVIDENCE_UNCHECKED` -> `"Unchecked"` & `compiler_version` freshness; exact raw path identity in `cache clean`, `.git`/system-root refusal, and restored valid `src_dir = "."`; `tautc-phase5a-c149` (`71/71 PASS`, `8,054,115 B` / `7.68 MiB` libc-only).
> - **Commit 150 (`4b4d990`):** Fourth 3-model external audit remediation (Neon XHigh `APPROVE`) — `\\\\` inline-comment safety + string-pool invariant; clause-bucketed `(sec, ord)` alignment + same-line same-`sec` fallback + `+8` `machine` weight; strict O(N) `FmtBuckets` (`2.1 ms`/`2.2 ms`); stale `compiler_version` proof non-promotion guard + `'/'`-only POSIX path splitting; `taut_lsp` quoted `cache_dir` whitespace preservation + `src_dir = "."`; `manifest.blood` POSIX `\\` preservation + case-insensitive `.git` & expanded system-root refusal; `tautc-phase5a-c150` (`71/71 PASS`, `8,070,643 B` / `7.70 MiB` libc-only).
> - **Commit 151 (`c6910ff`):** Fifth 3-model external audit remediation (Neon XHigh `APPROVE`) — bounded O(1) `[occ-8..occ+8]` window; `is_drop_prone_hdr_tok` guard; `+12` line-head anchor bonus; newline after `\\\\`; `src` multiset string invariant; monotonic `di_cur`; `module_graph.blood` trailing-`\\` preservation; `%5C` URL encoding; `taut_lsp` `parse_toml_basic_str`; `manifest.blood` case-insensitive system-root checks; `tautc-phase5a-c151` (`71/71 PASS`, `8,070,659 B` / `7.70 MiB` libc-only).
> - **Commit 152 (`1da2480`):** Universal `Fmt.ends_with_ml_str` guard (`fmt_flush_ml_guard`), O(N) `Map<str, i64>` multiset string invariant on every file (fallback to `src.to_owned()`, `16,384` alternating strings in `7.5 ms`), clause/field-paired two-pointer comment alignment (`split_decl_blocks` + `align_block_two_pointer` with 1–2 token resync, binary `-33,024 B` vs c151), full URL percent-encoding (`%`, `\`, `#`, `?`, space) in Source Map v3 `sources`, and POSIX `\` preservation across `module_graph.blood`/`check_fix.blood`/`test_runner.blood`/`verify_cli.blood`; `tautc-phase5a-c152` (`71/71 PASS`, `8,037,635 B` / `7.67 MiB` libc-only).
> - **Commit 153 (`6f1e228`):** Single-pass `item_buf` formatting across `fmt_attrs`, `fmt_field_inits`, `Tuple`, `Array`, and `Call` (`24` nested calls in `2.2 ms`); `ExprKind.Lambda` in `fmt_expr_ends_with_ml_str`; post-format `parse_module` invariant; leading `@attr` skip in `is_machine_decl`; empty `uses {}`/`fails {}` & `fc:<kw>` foreign clause blocks; reordered `uses`/`fails` alignment with guarded comma-skip; `tautc-phase5a-c153` (`71/71 PASS`, `8,054,163 B` / `7.68 MiB` libc-only, `+16,528 B` vs c152).
> - **Commit 154 (`08ab74b`):** Final `fmt.blood` remediation — `in_fn_ty` tracking in `has_top_level_contract`/`split_contract_blocks` (skips empty `uses {}`/`fails {}` only inside `FnTy`, retaining decl-level keys on `Fn`/`ForeignFn`/`Test`/`Simulate`); bidirectional reordered `uses`/`fails` check before dropped-empty arms in `align_block_two_pointer`; `seen_arrow` tracking preventing `foreign fn` names (e.g. `Ext.timeout`) from matching `is_foreign_clause_kw`; shared `skip_leading_attrs` helper fixing record-valued `@doc({ label: "counter" })` machines; restored c152 single-line width behavior on `Tuple`/`Array`/`Call` (dropped `total_w <= 80` break while keeping single-pass `item_buf` speed: `24` nested calls in `2.1 ms`); `tautc-phase5a-c154` (`71/71 PASS`, `8,037,651 B`, `-16,512 B` vs c153).
> - **Commit 155 (`cbf8572`):** Final 3-model `fmt.blood` audit polish — reset `in_fn_ty = false` on `TokenKind.KwWhere` and skip **all** `uses`/`fails` (empty and non-empty) while `in_fn_ty == true` (fixing Astra `where a: Eq` + `uses {}`/`fails {}` and Opus `guard` + `after()`); parenthesize return `TypeKind.FnTy` as `-> (fn(...) -> ...)` in `fmt_decl` when the decl itself has decl-level `uses`/`fails` (or foreign clauses on `ForeignFn`), without wrapping `ret_empty`; defensive `last_matched_fi` fallback for unmatched source `TokBlock` keys in `format_source`; `foreign fn` value-position guard (`is_foreign_arg_clause_kw`) fixing `cancel timeout` + `timeout 5_s`; `tautc-phase5a-c155` (`71/71 PASS`, `8,054,163 B`, `+16,512 B` vs c154; `500/500` randomized stress test, `50/50` LSP parity).
> - **Commit 156 (`30b55e5`):** Final nested-`FnTy` & foreign/return-comment polish — nested `fmt_ret_type` inside `fmt_type`'s `TypeKind.FnTy` arm; reset `in_fn_ty = false` on matching foreign clause keywords and contextual `unspecified` (`!is_for && seen_arrow && w == "unspecified"`, splitting `c:8:<ord>`); stateful `skip_foreign_arg: bool` replacing stateless `is_prev_foreign_arg_clause` (fixes `cancel timeout` followed by `fails E` / `timeout 5_s` / `via` / `trusted`); skip `wrap_ret` when `where_bounds.len > 0` and keep leading/inline comments on `) -> ...` lines instead of lifting into params (`only_added_rparen` + `starts_with(") ->")`, fixing `idx: 182` `retCmtDrift`); removed dead `is_empty_braced_clause`; `tautc-phase5a-c156` (`71/71 PASS`, `8,054,163 B`, `+0 B` vs c155; `600/600` randomized stress test: `400` `fn` + `200` `foreign fn`, `0` `retCmtDrift`, `60/60` LSP parity).
> - **Commit 157 (`31cc4b9`):** Final `unspecified`/call/`) ->` comment scoping — `is_unspecified_clause` requires `toks[i + 1].kind == TokenKind.Ident` and no preceding `.` (fixes `unspecified` params & `r.unspecified`); `tok_is_after_substr_on_line` scopes `only_added_rparen` to `"-> ("` (fixes `id(x)` arg/call comments) and `) ->` guards to tokens strictly after `") ->"` (keeps last-param own-line & inline comments inside params while preserving `idx: 182`); guarded `,`-skip in `align_block_two_pointer` (fixes `k: (fn(Int) -> Int), -- callback`); `README.md` quickstart distinguishes L3 `--verified --opt` vs L1 `--opt` (all 3 templates verified exit `0`); `tautc-phase5a-c157` (`71/71 PASS`, `8,054,163 B`, `+0 B` vs c156; `600/600` stress test: `360 fn` + `120 foreign` + `120 unspec`, `0` drift/loss/escape, `60/60` LSP parity).
> - **Commit 158 (this commit):** Exact `unspecified`/RParen-run/arrow-adjacent polish — `can_end_prev_clause` in `is_unspecified_clause` (fixes mixed `unspecified` operand + `unspecified <field>` clauses); restored c156 `fmt` `,`-skip with exact `rparen_run_before_comma` guard (fixes `[{ x }],`, `B { a: { x }, b: x },`, `({ x }, x),`, match arms, AND double-paren `b: (fn(Int) -> (fn(Int) -> Int)), -- about b`); broadened `only_added_rparen` to `"-> "` (fixes `-> Array(\n  Int, -- elements\n)` while preserving `id(x: x)` arg/call split); changed `) ->` guards to `")"` (keeps arrow-adjacent `-> -- identity\n  Int` on `) ->` while last-param comments stay inside params); `README.md:34` `tautc verify` note clarified; `tautc-phase5a-c158` (`8,054,163 B`, `+0 B` vs c157; `600/600` stress test: `0` drift/loss/escape/mismatch, `60/60` LSP parity).
> **Baseline:** `phase4-freeze` (`7aabe66`, Commit 145, unanimous 3/3 external APPROVE)
> **Toolchain:** `blood 0.0.25 (store vintage #e480e909)` · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8 `14.6.202.34-node.59`)
> **Runner:** `bun run test:phase5a` (`package.json` → `compiler/tests/run_phase5a_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`), `compiler/PHASE3B_REPORT.md` (`phase3b-freeze` `5441241`), and `compiler/PHASE4_REPORT.md` (`phase4-freeze` `7aabe66`) untouched.

---

## 1. Architecture & Deliverables Overview

Phase 5A completes Taut's v1.0 developer experience without altering runtime semantics, proof soundness, or public JS boundary checks, while staying **`334,445 B` under the `8.00 MiB` libc-only binary cap**:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `compiler/pkg/taut_syntax/src/fmt.blood` | 2,669 | Single-pass `item_buf` formatting (`fmt_attrs`, `fmt_field_inits`, `Tuple`, `Array`, `Call`; c152 single-line width preserved), universal `Fmt.ends_with_ml_str` guard (`fmt_flush_ml_guard`, incl. `Lambda`), O(N) `Map<str, i64>` multiset string + `parse_module` invariant (fallback to `src.to_owned()`), shared `skip_leading_attrs` helper, `in_fn_ty`-aware (`KwWhere`/foreign/`is_unspecified_clause` w/ `can_end_prev_clause` reset, skipping all `FnTy` `uses`/`fails`) decl-level clause handling, nested `fmt_ret_type` parens inside `fmt_type` & `fmt_decl` (skipping `wrap_ret` when `where_bounds.len > 0`), `seen_arrow` + stateful `skip_foreign_arg` guarded `fc:<kw>` foreign clause keys, `tok_is_after_substr_on_line`-scoped `only_added_rparen` (`"-> "`) & `) ->` (`")"`) return-type comment guards, defensive `last_matched_fi` fallback, clause/field-paired two-pointer comment alignment (`split_decl_blocks` + `align_block_two_pointer` with bidirectional reordered `uses`/`fails`, dropped `FnTy` `uses {}`/`fails {}`, `rparen_run_before_comma` + `fmt` `,`-skip, and 1–2 token resync) |
| `compiler/pkg/taut_syntax/src/syntax_tests.blood` | 1,200 | Single-pass 24-nested calls, `Box`/`{ f }`/`@doc` `\\\\` literals, decl-level `uses {} fails {}` & `test "empty eff" fails {} uses {}`, `foreign fn Ext.timeout`, `@doc({ label })` machine, `-> fn uses {}`, `>80`-char single-line width, Commits 155–158 (`where`/`guard`/`q` parens/combo `FnTy`/`cancel timeout`/nested `FnTy`/foreign reset/stateful `skip_foreign_arg`/mixed `unspecified` operand & clause/`[{ x }],`+`B { a: { x }, b: x },`+`({ x }, x),`+match arms/`b: (fn(Int) -> (fn(Int) -> Int)),`/`-> Array(\n  Int, -- elements\n)`/`-> -- identity\n  Int`/`id(x)` arg & call/last-param own-line & `callback`/`idx: 182`), Opus R1–R3, alternating strings O(N), re-parse & 3x idempotency tests |
| `compiler/pkg/taut_core/src/module_graph.blood` | 268 | `collect_tt_files_in_src(root, src_dir)`, `collect_tt_files_direct(dir)`, and `normalize_rel_path` (POSIX `\` preserved) |
| `compiler/pkg/taut_js/src/sourcemap.blood` | 352 | VLQ v3 sourcemap generator: `"sourceRoot":""`, `_internal` map `"file":"<Mod>.mjs"`, decl spans (`domain`/`opaque`/`fn`/`view`) |
| `compiler/pkg/taut_js/src/emit_module.blood` | 2,487 | Threads `emit_sourcemap` through `build_js_files_only_ex_opt_sm(..., emit_sourcemap)` and prepends `../` on relative `_internal` source paths |
| `compiler/pkg/taut_js/src/js_tests.blood` | 1,726 | Unit tests for sourcemap fields, decl spans, `_internal` paths, and `--no-sourcemap` omission |
| `compiler/pkg/taut_cache/src/tmi.blood` | 322 | `TMI_VERSION = 4u32` binary format adding CRC32C-checked `compiler_version: str` (rejects v1/v2/v3 headers cleanly) |
| `compiler/pkg/taut_cache/src/incremental.blood` | 2,707 | `build_project_incremental_v2(..., pkg_name, src_dir)`, stale `compiler_version` proof non-promotion guard, `'/'`-only POSIX path splitting, full URL percent-encoding (`%`, `\`, `#`, `?`, space) in Source Map v3 `sources`, `/bin/pwd -P` + `strip_macos_private`, JSON-escaped `pfx`/`eff_src`, `eff_src`+`rel_pfx` cache keying, `emit_package_json_bytes_ex(..., include_ui_runtime)` exporting `./_taut_ui`, `:sm=0` cache key isolation, `prune_stale_tautc_sourcemaps` |
| `compiler/pkg/taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase5a-c158"` |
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
| `compiler/tests/diff_phase5a.ts` | 1,656 | Dual-runtime Phase 5A suite §1–§4 (`301/301` Bun, `303/303` Node): VLQ v3 sourcemaps, partial incremental `package.json` + `./_taut_ui`, live `tautc lsp --stdio` + 3b–3e, all 3 `init` templates `fmt --check`-clean, UI `tautc test`, broken `core` `tautc test`, `cache clean` raw path identity + case-insensitive `.git`/system roots, `fmt` single-pass 24-nested + Commits 154–158 (mixed `unspecified`, nested outer-comma structs/tuples/arrays/match-arms, double-paren `fn`, `-> Array(Int)  -- elements`, `-> -- identity\n  Int`) + pre/post `tautc check` (CLI + LSP identical), `src_dir="assets\\"` end-to-end |
| `compiler/tests/run_phase5a_gate.ts` | 899 | Master 71-step Phase 5A exit-gate runner (`bun run test:phase5a`) |
| `README.md` | 94 | Updated v1.0 quickstart (L3 `--verified --opt` vs L1 `--opt`, all 3 templates verified exit `0`) and measured metrics |

---

## 2. Compiler Health, Sanitizers, Release Binary & Runtime Sizes

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`6 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | **`180/180 passed`** (`executed=45, cached=135, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`180/180 passed`** (`executed=180, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`180/180 passed`** (`executed=180, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`7.68 MiB`** (`8,054,163 B`, **`334,445 B` headroom**, `+0 B` vs c157) | `<= 8 MiB` (`8,388,608 B`) | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` (libc-only=`true`) | libc-only | PASS |
| Build time / RSS (cached incremental Blood build) | `run_phase5a_gate.ts` release build | **`573 ms`** (`572.6 ms`), **`peakRSS = 355.2 MiB`** (`372,473,856 B`) | measured | PASS |
| Non-UI sync UI/RPC cost | `SyncOnly` | **`0 B`** (`syncLeak = false`) | `0 B` | PASS |
| Async-only UI/RPC cost | `AsyncOnly` (`uses { Async }`, no UI/RPC) | **`0 B`** (`asyncHasAsync = true`, `asyncLeakUiRpc = false`) | `0 B` | PASS |
| `_taut_ui.mjs` size | `gzip -9` | **`9,251 B` raw / `4,666 B` gz** | `<= 4,736 B` gz | PASS |
| `_taut_rpc.mjs` size | `gzip -9` | **`2,689 B` raw / `1,348 B` gz** | `<= 1,536 B` gz | PASS |
| `_taut_async.mjs` / `_taut_sim.mjs` | `gzip -9` | **`2,523 B` / `4,257 B` gz** (`6,780 B` combined) | `<= 7,168 B` gz | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun baseline bench (`JSC`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.87x`** (`ledger(f):1.16x inventory(f):1.32x invoice(f):1.17x ledger(i):1.87x inventory(i):1.18x invoice(i):0.97x`) | `<= 2.00x` | PASS |
| Node baseline bench (`V8`) | `bench_js_v1.ts` (6/6, default mode) | **`peak = 1.86x`** (`ledger(f):1.27x inventory(f):1.40x invoice(f):1.27x ledger(i):1.45x inventory(i):1.86x invoice(i):1.34x`) | `<= 2.00x` | PASS |

---

## 3. Phase 4 Optimization Benchmarks (Re-Verified in Gate `71/71`)

### 3.1 Bun `1.4.5` (JSC) — Peak `Opt/Hand = 1.332x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `310.6 ns` | `297.4 ns` | `265.8 ns` | `1.044x` | **`1.119x`** | PASS |
| `inventory.reserve (facade)` | `32.4 ns` | `33.1 ns` | `24.9 ns` | `0.979x` | **`1.332x`** | PASS |
| `invoice.50 items (facade)` | `1,776.4 ns` | `1,758.5 ns` | `1,531.6 ns` | `1.010x` | **`1.148x`** | PASS |
| `ledger (internal fast path)` | `12.5 ns` | `6.5 ns` | `6.5 ns` | **`1.941x`** | **`0.997x`** | PASS |
| `inventory (internal fast path)` | `3.6 ns` | `3.1 ns` | `3.1 ns` | **`1.167x`** | **`0.989x`** | PASS |
| `invoice.50 (internal fast path)` | `55.7 ns` | `45.6 ns` | `52.4 ns` | **`1.221x`** | **`0.871x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `19,484.2 ns` | `771.8 ns` | `755.8 ns` | `0.040x` | **`25.2x` faster** | **`1.021x`** | PASS |
| `map \|> all (1k internal, fused)` | `14,737.4 ns` | `636.0 ns` | `676.1 ns` | `0.043x` | **`23.2x` faster** | **`0.941x`** | PASS |

### 3.2 Node `v26.15.1` (V8 `14.6.202.34-node.59`) — Peak `Opt/Hand = 1.379x`, `markers = 2` (stretch `<= 1.50x`: YES)

| Workload | Default | `--verified --opt` | Hand JS | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---|
| `ledger.transfer (facade)` | `269.2 ns` | `246.5 ns` | `212.2 ns` | `1.092x` | **`1.162x`** | PASS |
| `inventory.reserve (facade)` | `76.4 ns` | `74.8 ns` | `54.3 ns` | `1.020x` | **`1.379x`** | PASS |
| `invoice.50 items (facade)` | `3,023.7 ns` | `2,976.8 ns` | `2,370.8 ns` | `1.016x` | **`1.256x`** | PASS |
| `ledger (internal fast path)` | `12.3 ns` | `2.8 ns` | `9.0 ns` | **`4.453x`** | **`0.306x`** | PASS |
| `inventory (internal fast path)` | `4.3 ns` | `2.8 ns` | `3.0 ns` | **`1.532x`** | **`0.941x`** | PASS |
| `invoice.50 (internal fast path)` | `56.6 ns` | `30.6 ns` | `45.2 ns` | **`1.849x`** | **`0.676x`** | PASS |

| Fusion Workload | Unfused | Fused (`--opt`) | Hand JS | `Opt/Def` Ratio | Speedup (`Def/Opt`) | `Opt/Hand` | Status |
|---|---:|---:|---:|---:|---:|---:|---|
| `map \|> count_by (1k internal, fused)` | `3,745.0 ns` | `544.2 ns` | `510.1 ns` | `0.145x` | **`6.9x` faster** | **`1.067x`** | PASS |
| `map \|> all (1k internal, fused)` | `3,580.7 ns` | `512.5 ns` | `514.6 ns` | `0.143x` | **`7.0x` faster** | **`0.996x`** | PASS |

---

## 4. Master Phase 5A Exit Gate (`bun run test:phase5a` — `71/71` Steps, `319.3 s`)

### 4.1 Phase 5A Steps (`3/3` PASS)

| Step | Runtime / Check | Measured Result | Elapsed | Status |
|---|---|---|---:|---|
| `bun: diff_phase5a.ts` | Bun `1.4.5` (JSC) | `PASS diff_phase5a (bun): 301/301 checks, zombieZ3=0` | `819 ms` | PASS |
| `node: diff_phase5a.ts` | Node `v26.15.1` (V8) | `PASS diff_phase5a (node): 303/303 checks, zombieZ3=0` | `955 ms` | PASS |
| `zero zombie z3 processes` | PID-scoped runner tree | `0 zombie z3 processes (runner PID tree)` | `21 ms` | PASS |

### 4.2 Regression Steps (`68/68` PASS)

- **Phase 4 (`4/4` PASS):** `diff_phase4.ts` (`574/574` Bun `981 ms`, `580/580` Node `1,416 ms`, `0` V8 deopts, `zombieZ3=0`), `bench_phase4.ts` (`peak Opt/Hand`: Bun `1.332x` `61,020 ms`, Node `1.379x` `35,983 ms`, `markers = 2`).
- **Phase 3B (`5/5` PASS):** `diff_phase3b.ts` **`558/558`** (Bun `1,504 ms` & Node `1,575 ms`, `zombieZ3=0`), `checkout_ui` (`L3 = 3/3 Proved`, `witnesses = 4`, `lowered = 1`, `56 ms`), `shadcn_wrappers` (`10` wrappers, max `18 LOC`, `build = true`, `tsc = OK`, `13 .d.mts`, `336 ms`), `ui/rpc` runtime sizes (`sync = 0 B`, `asyncOnly = 0 B`, `ui = 4,666 B gz`, `rpc = 1,348 B gz`, `9 ms`).
- **Phase 3A (`6/6` PASS):** `diff_phase3a.ts` **`417/417`** (Bun `1,026 ms` & Node `1,176 ms`, `zombieZ3=0`), async/sim runtime sizes (`syncAsync = 0 B`, `async = 2,523 B gz`, `sim = 4,257 B gz`, `total = 6,780 B / 7,168 B gz`, `5 ms`), `order_service.tt` L3 `verify --ci` (`reserve_cas = Proved`, `order_total = Proved`, `41 ms`), `sim_races.tt` `--sim --dpor --shrink` (Bun `53 ms` & Node `82 ms`, `bug=false(sw=3), cas_fixed=true`).
- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `6,978 ms` & Node `7,027 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,685 ms` & Node `1,755 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `63 ms`, `inventory` `57 ms`, `invoice` `150 ms`, `checkout_machine` `101 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** `blood check --all-errors` (`6 ms`), `blood test` (`180/180`, `10,523 ms`), `blood test --asan` (`180/180`, `11,793 ms`), `blood test --ubsan` (`180/180`, `6,869 ms`), release build (`7.68 MiB` libc-only, `573 ms`, `peakRSS = 355.2 MiB` cached incremental), `diff_numerics` (`5,245`), `diff_syntax`, `diff_resolve` (`26`), `diff_typecheck_decls` (`42`), `diff_typecheck` (`918`), `diff_corpus` (`multimod 52`, `0` mismatches), `diff_opus_probes` (`555/565`, `10` allow), `diff_l1_trust` (`59`), `diff_eval` (`818`), `diff_js_core` (`52`), `diff_js_boundary` (`20`), `diff_gate2_probes` (`1,328`), `diff_matrix` (`2,506`), `fuzz_typecheck` (`--seed 4174196` `12,000` mut -> `24,500` ×2 + seeds `860001` `24,092` & `5550123` `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen` (`--seed 42 --programs 500`: `500` tested, `0` disc; `--no-specs --seed 42 --programs 500`: `447` tested, `0` disc), `diff_cache` (`26` tests, warm `2 ms`, body `3 ms`), `diff_audit_cli` (`15`), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.87x` / Node `1.86x`).

---

## 5. Known Deferred Items / Non-Blocking Notes

- `taut_lsp/src/jsonrpc.blood:226` `jp_parse_num` returns `0i64` on integer overflow (non-blocking nit).
- LSP `references` and `rename` providers are intentionally not implemented in Phase 5A (8 advertised capability groups + lifecycle/`-32601` listed above).
- Carried forward from Phase 4: `Array.filter`/`Array.any` codegen/fusion hooks await wiring in `taut_typecheck`/`taut_interp` (`Array.sum_by` remains contract-only); `vcgen.blood` does not yet emit universal element-domain axioms for `Array(Int)` / `Array(Domain)` parameters on `Array.get` return-range VCs.
