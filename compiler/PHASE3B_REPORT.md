# Taut Phase 3B Exit-Gate Report (`Taut UI` — Verified Frontend, React 19 Adapter, Shared `remote fn`, & `import-jsx`)

> **Status:** **PASS — 65/65 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `6/6` Phase 3A + `6/6` Phase 3B, `272.3 s` total) — Release Candidate (Commit 140)**
> **Commit Series:**
> - **Commit 131 (`5456b42`):** Milestone 3B.1 — `View(M)` finite HTML5 content-model bitset + upward `Interactive`/`Form`/`Label` propagation, XSS/a11y/purity/`View`-in-`State` static checks, `ForeignComponent` (`Content`, `memo` `Eq`, `Adt`/`Opaque` cap recursion, realm checks), `remote fn` (`shared` stub / `server` impl / wire-serializability incl. `fails` payloads), `load`/`perform` effect & outward `fails` checks, `view_lower.blood` elaboration, `vir.blood` `TypeKind.View` arm, and standalone `_taut_ui.mjs` + `_taut_rpc.mjs` runtimes; `COMPILER_CACHE_VERSION = "tautc-phase3b-c131"`.
> - **Commit 132 (`987e548`):** Milestone 3B.2 — `emit_view.blood` (`TopDecl.View`, `TopDecl.ForeignComponent` with `_internal/` relative import rewrite, `FacadeGen`-symmetric `remote fn` client stubs & server handlers with typed `_Fail`/`TautFail` & `TautDefect` envelopes, `ButtonKind`/`ImgAlt` `FacadeGen` arms, single-eval `ClassList.join`), strict `.d.ts`/`.d.mts` emitters (`dts.blood`, `emit_ui_runtime_dts`, `emit_rpc_runtime_dts`), `srcset` / bijective `Set` `deepEq` / `Map`-`Set`-`Date`-`BigInt`-circular `needs` polish, and pay-as-you-go `_taut_ui.{mjs,d.ts,d.mts}` & `_taut_rpc.{mjs,d.ts,d.mts}` emission + BLAKE3 freshness + cold/warm cleanup in `taut_cache`; `COMPILER_CACHE_VERSION = "tautc-phase3b-c132"`.
> - **Commit 133 (`0cb765d`):** Milestone 3B.3 — Standalone hole-emitting `tautc import-jsx` (`import_jsx.blood`, rejects mismatched/unclosed JSX tags with `rc=1`), `tautc query --lowered` (`query.blood`), `tautc audit --witnesses` View Witness Tables (`witness.blood`), `tcb.blood` & `ast_diff.blood` (`RemoteSurfaceChanged`, `RealmExposure`, `TrustIncreased` incl. `Html.trusted` & `content_labels` widening, `ViewBehaviorChanged`), and `lockfile.blood` tracking for `ForeignComponent`, `Remote` (incl. private impls & `is_stub`), and `View` signatures; `COMPILER_CACHE_VERSION = "tautc-phase3b-c133"`.
> - **Commit 134 (`a1a29e2`):** Milestone 3B.4 — `phase3b_cores/{checkout_ui, shadcn_wrappers}`, `diff_phase3b.ts` (`336/336` Bun & Node), `run_phase3b_gate.ts` (`65/65` PASS), `diff_corpus` `H89.PathNarrow` fix in `check_expr.blood:2148`, bare `Description(...)` lowering fix, cross-module qualified `ForeignComponent` recognition in `witness.blood`, and `PHASE3B_REPORT.md`; `COMPILER_CACHE_VERSION = "tautc-phase3b-c134"`.
> - **Commit 135 (`393a688`):** Consolidated 3-model external review remediation — strict HTML5 subset content-model checking, `match` exhaustiveness in `view`, case-insensitive XSS/attr normalization + `style`/duplicate HTML attr bans + recursive `Secret`/non-renderable attr checks, typed event payloads & 1-arg ADT ctor refs, `EmptyImgAltDescription`, polymorphic `View(m)` leaf instantiation, `ssr false` ban on server `ForeignComponent`, post-registration `check_all_remote_contracts`, canonical shared RPC handler names + aliases + return-value ingress validation + `pub view` wire facades + top-of-file `.d.ts` `import type` + `.d.ts`-only pay-as-you-go runtime emission, `foreignEl` camelCase/kebab-case prop normalization, `import-jsx` spread holes / entity decode / strict closing tags, `Checkout.Machine` payload-preservation proof, real Radix prop/event names (`17–18 LOC`), `diff_phase3b.ts` (`502/502` Bun & Node); `COMPILER_CACHE_VERSION = "tautc-phase3b-c135"`.
> - **Commit 136 (`91d11e8`):** Unambiguous `remote fn` contract binding (`TypeEnv.remote_contract_bindings`, `AmbiguousRemoteContract`, `DuplicateRemoteImpl`, `MissingRemoteImpl` at stub span, B2 disambiguation, no bare-name fallback, `FnInfo.span`), polymorphic `View(m)` content-mask subset enforcement, generic nominal substitution in `check_wire_ty_rec`, form-control-only `on_change`/`on_input` + 0-arg/1-arg/ctor-ref handlers incl. `on_key_down`/`on_key_up`, composable `View` & `Url`/`ClassList` in `FacadeGen` + plain-object `_vNorm` recursion + `__tautRemoteHandlers` server aliases, all-nullary `Msg` `mapView` thunk fix, keyboard `e.key` extraction, shared controller mount ref-count, raw-text SSR `<!-- -->` suppression, `import-jsx` quoted-attribute entity decoding, deep `lockfile`/`tcb`/`ast_diff` SHA-256 view hashing (depth `512` + `trailing_block`), `build --js --stdin` `.d.ts`-only `0 B` `_taut_ui.mjs`, narrowed `is_review_requiring_finding`, `diff_phase3b.ts` (`533/533` Bun & Node), `MAX_UI_GZ_BYTES = 4736`; `COMPILER_CACHE_VERSION = "tautc-phase3b-c136"`.
> - **Commit 137 (`1b62b45`):** `canon_id` + `depth > 64` wire recursion guard, `in realm server` capability allowance on server `remote fn` impls, deduplicated `direct_shared` imports, `FacadeGen.uses_ui_runtime` replacing `_ui_*(` substring scans, `ui_runtime.blood` doc comment sync (`<= 4,736 B` / `<= 1,536 B`), `FnModifier`/`is_pub`/`is_export` in `FunctionContractLock.signature_hash`, `diff_phase3b.ts` (`541/541` Bun & Node); `COMPILER_CACHE_VERSION = "tautc-phase3b-c137"`.
> - **Commit 138 (`c054ebf`):** Propagated `FacadeGen.uses_ui_runtime` in `emit_machine_facade` & `emit_pub_let_egress` (8/8 `FacadeGen.new` sites audited), moved `export { _Fail, _TautTrap };` after leading `import` statements in `emit_module.blood`, builtin-first `is_server_only_cap`, generic-only depth increment + branching non-regular abort in `check_wire_ty_rec`, `diff_phase3b.ts` (`554/554` Bun & Node); `COMPILER_CACHE_VERSION = "tautc-phase3b-c138"`.
> - **Commit 139 (`39197f5`):** Restricted `check_wire_ty_rec` `rec_visits`/`depth` budget exclusively to active recursive generic re-entries (`active_defs`) with top-level `canon_id` memoization (`seen_cids`), `diff_phase3b.ts` (`556/556` Bun & Node); `COMPILER_CACHE_VERSION = "tautc-phase3b-c139"`.
> - **Commit 140 (this commit):** Added `gen_insts > 65536` cap in `check_wire_ty_rec` (incremented only on unseen generic nominal `args.len > 0`) so exponential `n = 24` acyclic generic expansions abort cleanly with `WireIncompatible` while 12-level acyclic expansions and 1,050-field wide structs pass, plus `@inline(never) fn emit_wire_limit_diag` for lean recursive stack frames, `diff_phase3b.ts` (`558/558` Bun & Node); `COMPILER_CACHE_VERSION = "tautc-phase3b-c140"`.
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8)
> **Runner:** `bun run test:phase3b` (`package.json` → `compiler/tests/run_phase3b_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), and `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`) untouched.

---

## 1. Architecture Overview

Phase 3B delivers verified frontend UI (`View(M)` with finite HTML5 content models and zero general subtyping), a zero-user-Hooks React 19 adapter & SSR runtime, shared `remote fn` client/server contracts using `FacadeGen`-symmetric JSON wire validation, standalone hole-emitting JSX migration (`tautc import-jsx`), pure lowering inspection (`tautc query --lowered`), and View Witness Table / trust-surface auditing (`tautc audit --witnesses` / `--diff` / `lock --check`) while keeping **`0 B` UI/RPC runtime overhead** on non-UI sync, async-only, and `.d.ts`-only builds:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `taut_syntax/src/view_lower.blood` | 366 | Elaborates `TopDecl.View` (unwrapping `Paren` string literals) into canonical pure `pub fn ... uses {} fails {}` source for `tautc query --lowered` |
| `taut_typecheck/src/check_view.blood` | 1,960 | Closed HTML5 element table incl. `TableSection`, true subset `content_mask` & upward `Interactive`/`Form`/`Label` propagation, `match` exhaustiveness in `view`, case-insensitive XSS/attr normalization & duplicate HTML attr bans, recursive `Secret`/non-renderable attr checks, form-control-only `on_change`/`on_input` + 0-arg/1-arg/ctor-ref handlers, a11y (`button kind:`, `img alt:`, `EmptyImgAltDescription`, mandatory `for ... key` with `Eq`), strict `view` purity, `ForeignComponent` (`ssr false` check, caps, `memo` `Eq`), polymorphic `View(m)` calls, post-registration `check_all_remote_contracts` with `canon_id` memoization + `active_defs` recursive-generic-only `rec_visits`/`depth` guard + `gen_insts > 65536` cap + `@inline(never) emit_wire_limit_diag`, builtin-first `is_server_only_cap`, deduped `direct_shared` imports, and `TypeEnv.remote_contract_bindings` |
| `taut_js/src/ui_runtime.blood` | 290 | Emits standalone `_taut_ui.mjs` (**`9,251 B` raw / `4,666 B` `gzip -9` Bun, `4,698 B` `gzip -9` Node**, target `<= 4,736 B`), `_taut_rpc.mjs` (**`1,348 B` `gzip -9` Bun, `1,351 B` `gzip -9` Node**, target `<= 1,536 B`), and strict `_taut_ui.d.ts`/`.d.mts` + `_taut_rpc.d.ts`/`.d.mts` |
| `taut_js/src/emit_view.blood` | 1,091 | `TopDecl.View` & `View` expressions (`_ui_el`, `_ui_text`, `_ui_empty`, `_ui_frag`, `_ui_mapView`, `_ui_keyedList`, single-eval `ClassList.join`, `ButtonKind`/`ImgAlt`, 1-arg ADT ctor event refs incl. `on_key_down`/`on_key_up`), `ForeignComponent` (`_internal/` relative import rewrite), pay-as-you-go UI/RPC imports |
| `taut_js/src/emit_machine.blood` | 503 | Machine facade emission propagating `FacadeGen.uses_ui_runtime` when `State`/`Msg`/`Cmd` contain `Url`/`ClassList`/`View` |
| `taut_js/src/emit_module.blood` | 2,386 | Module JS emission wiring `FacadeGen.uses_ui_runtime` directly across `pub let`, machine, and function facades, and emitting `export { _Fail, _TautTrap };` after leading `import` statements |
| `taut_js/src/facade.blood` | 3,783 | Public `pub view` & `pub let` wire-validation facades (8/8 `FacadeGen.new` sites propagate `uses_ui_runtime`), canonical shared contract names read from `env.remote_contract_bindings` + server aliases in `__tautRemoteHandlers`, return-value ingress validation (`TautDefect("InvalidResponse")`) |
| `taut_js/src/dts.blood` | 2,039 | Strict `.d.ts`/`.d.mts` emission with top-of-file `import type` for `_taut_ui.mjs`/`_taut_rpc.mjs`, cross-module `pub view`/`pub foreign component` imports, and generic signatures (`badge<m>`) |
| `taut_audit/src/import_jsx.blood` | 1,279 | Recursive-descent JSX/TSX importer emitting explicit typed holes (incl. `?spread_hole`), HTML entity decoding in text & quoted string attributes, warnings, JSON/human formatters, and `rc=1` errors on mismatched/unclosed/malformed/stray closing tags |
| `taut_audit/src/witness.blood` | 512 | `extract_view_witnesses` (state-variant `match`/`if`/`for` branches, `button`, `a`, `input`/`textarea`/`select`/`form`, local & cross-module qualified `ForeignComponent`s), human & JSON View Witness Tables |
| `taut_audit/src/query.blood` | 516 | `run_query_lowered` (`tautc query --lowered [<pattern>] [--json] <root>`) calling `taut_syntax.lower_view_to_fn_source` |
| `taut_audit/src/tcb.blood` | 1,680 | Records `foreign_components` & `remote_fns` in TCB JSON; `push_expr_compact` depth `512` + `hash_view_body_sha256` (incl. `Call.trailing_block`) |
| `taut_audit/src/ast_diff.blood` | 1,573 | `RemoteSurfaceChanged`, `RealmExposure`, `TrustIncreased` (incl. `ForeignComponent` mutations, `Html.trusted`, `content_labels` widening), and `ViewBehaviorChanged` (witness diff & deep `hash_view_body_sha256`) |
| `taut_cache/src/incremental.blood` | 2,170 | Multi-line leading-import scanners, separate `need_js` / `need_dts` tracking (`ensure_{ui,rpc}_runtime_fresh_ex`, `entry_dts_needs_rt`, `files_dts_need_rt`) so `.d.ts`/`.d.mts`-only builds emit zero `.mjs` and prune stale `.mjs`, BLAKE3 freshness & cold/warm cleanup |
| `taut_cache/src/fingerprints.blood` | 950 | `COMPILER_CACHE_VERSION = "tautc-phase3b-c140"`, `compute_fp_exports` for `TopDecl.View` & `TopDecl.ForeignComponent`, `compute_fp_contracts` for `ForeignComponent` clauses |
| `taut_verify/src/lockfile.blood` | 1,855 | Locks `ForeignComponent`, `Remote` functions, `View` signatures (depth `512`, `MultilineStrLit`, `Call.trailing_block`, `Html.trusted`), and `FunctionContractLock.signature_hash` (incl. `FnModifier`/`is_pub`/`is_export`) |
| `taut_driver/src/main.blood` | 1,358 | Wires `tautc import-jsx`, `tautc query --lowered`, `tautc audit --witnesses`, narrowed `is_review_requiring_finding` for Z3 `Equivalent` `audit --diff --z3`, and split `need_js`/`need_dts` `build --js --stdin` runtime emission |
| `tests/diff_phase3b.ts` | 1,680 | 558-check dual-runtime Bun & Node Phase 3B end-to-end suite (§1–§7) |
| `tests/run_phase3b_gate.ts` | 824 | Master 65-step Phase 3B exit-gate runner (`bun run test:phase3b`, `MAX_UI_GZ_BYTES = 4736`) |
| `tests/phase3b_cores/checkout_ui/` | 226 | 5-module `Checkout` app (`Machine.tt` `125 LOC` L3 `3/3` fns / `5` VCs `Proved` incl. payload preservation, `Api.tt` `20 LOC`, `Server.tt` `21 LOC`, `View.tt` `47 LOC`, `Io.tt` `13 LOC`) |
| `tests/phase3b_cores/shadcn_wrappers/` | 209 | 10 real Radix `foreign component` wrappers (`17–18 LOC` each, real Radix prop/event names) + `Types.tt` (`9 LOC`) + `Showcase.tt` (`29 LOC`) |

---

## 2. Compiler Health, Sanitizers, Release Binary, Runtime Sizes & Benchmarks

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`709 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | **`149/149 passed`** (`executed=56, cached=93, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`149/149 passed`** (`executed=149, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`149/149 passed`** (`executed=149, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`7.37 MiB`** | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | libc-only (`libc-only=true`) | libc-only | PASS |
| Build time / RSS | `run_phase3b_gate.ts` release build | **`7,809 ms`**, **`peakRSS = 1,300.8 MiB`** | measured | PASS |
| Non-UI sync UI/RPC cost | `SyncOnly` (incl. `"_ui_mapView(_ui_urlVal(_ui_classList("`) | **`0 B`** (no `_taut_ui`/`_taut_rpc`/`_taut_async`) | `0 B` | PASS |
| Async-only UI/RPC cost | `AsyncOnly` (`uses { Async }`, no UI/RPC) | **`0 B`** (`_taut_async.mjs` only, no `_taut_ui`/`_taut_rpc`) | `0 B` | PASS |
| `_taut_ui.mjs` size | `gzip -9` | **`9,251 B` raw / `4,666 B` gz** (Bun), **`4,698 B` gz** (Node) | `<= 4,736 B` gz | PASS |
| `_taut_rpc.mjs` size | `gzip -9` | **`1,348 B` gz** (Bun), **`1,351 B` gz** (Node) | `<= 1,536 B` gz | PASS |
| `_taut_async.mjs` / `_taut_sim.mjs` | `gzip -9` | **`2,523 B` / `4,257 B` gz** (`6,780 B` combined) | `<= 7,168 B` gz | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun benchmarks (`JSC`) | `bench_js_v1.ts` (6/6) | **`peak = 1.90x`** (`ledger(f):1.19x inventory(f):1.90x invoice(f):1.21x ledger(i):1.85x inventory(i):1.23x invoice(i):1.27x`) | `<= 2.00x` | PASS |
| Node benchmarks (`V8`) | `bench_js_v1.ts` (6/6) | **`peak = 1.91x`** (`ledger(f):1.37x inventory(f):1.57x invoice(f):1.25x ledger(i):1.45x inventory(i):1.80x invoice(i):1.91x`) | `<= 2.00x` | PASS |

---

## 3. Master Phase 3B Exit Gate (`bun run test:phase3b` — `65/65` Steps, `272.3 s`)

### 3.1 Phase 3B Steps (`6/6` PASS)

| Step | Runtime / Mode | Measured Result | Status |
|---|---|---|---|
| `diff_phase3b.ts` (§1–§7) | Bun 1.4.5 (JSC) | `PASS` (`558/558` checks, `zombieZ3 = 0`, `1,938 ms`) | PASS |
| `diff_phase3b.ts` (§1–§7) | Node v26.15.1 (V8) | `PASS` (`558/558` checks, `zombieZ3 = 0`, `1,764 ms`) | PASS |
| `checkout_ui` verify/witness/lower | `Checkout.Machine` L3 + `audit --witnesses` + `query --lowered` | `L3 = 3/3 Proved` (`5/5` VCs), `witnesses = 4`, `lowered = 1` (`70 ms`) | PASS |
| `shadcn_wrappers` (`10 <= 30 LOC` + `tsc`) | `build --js` + `tsc --noEmit --strict --module NodeNext` | `10 wrappers (max 18 LOC)`, `build = true`, `tsc = OK (13 .d.mts)` (`387 ms`) | PASS |
| `ui/rpc` runtime size & `0 B` sync/async | `SyncOnly` + `AsyncOnly` + `ui_runtime.blood` | `sync = 0 B`, `asyncOnly = 0 B`, `ui = 4,666 B gz`, `rpc = 1,348 B gz` (`10 ms`) | PASS |
| Zero zombie `z3` processes | PID-scoped runner tree (`ps -eo pid,ppid,comm`) | `0 zombie z3 processes` (`24 ms`) | PASS |

### 3.2 Phase 3A, Phase 2 & Phase 1 Regression Steps (`59/59` PASS)

- **Phase 3A (`6/6` PASS):** `diff_phase3a.ts` **`417/417`** (Bun `1,119 ms` & Node `1,253 ms`), async/sim runtime sizes (`syncAsync = 0 B`, `async = 2,523 B gz`, `sim = 4,257 B gz`, `total = 6,780 B / 7,168 B gz`), `order_service.tt` L3 `verify --ci` (`reserve_cas = Proved`, `order_total = Proved`, `51 ms`), `sim_races.tt` `--sim --dpor --shrink` (Bun `55 ms` & Node `84 ms`, `bug=false(sw=3), cas_fixed=true`).
- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `7,879 ms` & Node `8,173 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,914 ms` & Node `1,916 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `75 ms`, `inventory` `68 ms`, `invoice` `166 ms`, `checkout_machine` `118 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** `diff_numerics` (`5,245`), `diff_syntax`, `diff_resolve` (`26`), `diff_typecheck_decls` (`42`), `diff_typecheck` (`918`), `diff_corpus` (`multimod 52`, `0` mismatches), `diff_opus_probes` (`555/565`, `10` allow), `diff_l1_trust` (`59`), `diff_eval` (`818`), `diff_js_core` (`52`), `diff_js_boundary` (`20`), `diff_gate2_probes` (`1,328`), `diff_matrix` (`2,506`), `fuzz_typecheck` (`24,500` ×2 + seeds `860001` `24,092` & `5550123` `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen` (`500` / `447`, `0` disc), `diff_cache` (`26` tests, warm `2 ms`, body `4 ms`), `diff_audit_cli` (`15`), `blood check`/`test`/`--asan`/`--ubsan` (`149/149`), release build (`7.37 MiB` libc-only), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.90x` / Node `1.91x`).

---

## 4. Showcase Projects (`compiler/tests/phase3b_cores/`)

### 4.1 `checkout_ui` (`5` modules, `226 LOC`)
- `src/Checkout/Machine.tt` (`125 LOC`, `level L3`, `realm shared`): `can_pay` (`1 VC`), `clamp_fee` (`3 VCs`), `next_state` (`1 VC`) — **`3/3` functions / `5/5` VCs `Proved`**, proving payload preservation (`order_id`, `total`) across both `Submitting -> Ambiguous` and `Ambiguous -> Reset -> Ready`.
- `src/Checkout/Api.tt` (`20 LOC`, `realm shared`), `src/Checkout/Server.tt` (`21 LOC`, `realm server`), `src/Checkout/View.tt` (`47 LOC`, `realm shared`), `src/Checkout/Io.tt` (`13 LOC`, `realm client`).
- Verified end-to-end on both Bun & Node through the **public API** (zero `_internal/` imports): `CheckoutFlow.create().getSnapshot()` → `checkout_view(snap, items)` → button `onClick` dispatches `PayPressed` → `Submitting(1, 1999)` → `SubmitFailed` → `Ambiguous(1, 1999)` → `Reset` → `Ready(1, 1999)`, hostile wire arg throws `TypeError` (`Taut.Boundary.TypeMismatch`), unmodified canonical `__tautRemoteHandlers["Checkout.Api.submit_payment"]`, public stub rejects invalid responses with `TautDefect("InvalidResponse")`, `audit --witnesses` (`4` rows), `query --lowered` (`uses {} fails {}`), and `tsc --noEmit --strict --module NodeNext` (`rc=0`).

### 4.2 `shadcn_wrappers` (10 Radix wrappers, all `17–18 LOC <= 30 LOC`)

| Wrapper File | Target Package | LOC | Limit (`<= 30`) |
|---|---|---:|---|
| `src/Shadcn/Accordion.tt` | `@radix-ui/react-accordion` | 17 | PASS |
| `src/Shadcn/Checkbox.tt` | `@radix-ui/react-checkbox` | 17 | PASS |
| `src/Shadcn/Dialog.tt` | `@radix-ui/react-dialog` | 17 | PASS |
| `src/Shadcn/DropdownMenu.tt` | `@radix-ui/react-dropdown-menu` | 17 | PASS |
| `src/Shadcn/Popover.tt` | `@radix-ui/react-popover` | 17 | PASS |
| `src/Shadcn/Switch.tt` | `@radix-ui/react-switch` | 17 | PASS |
| `src/Shadcn/Tabs.tt` | `@radix-ui/react-tabs` | 17 | PASS |
| `src/Shadcn/Toast.tt` | `@radix-ui/react-toast` | 17 | PASS |
| `src/Shadcn/Tooltip.tt` | `@radix-ui/react-tooltip` | 17 | PASS |
| `src/Shadcn/Select.tt` | `@radix-ui/react-select` | 18 | PASS |

All 10 wrappers use real Radix prop/event names (`open`, `default_open`, `checked`, `default_checked`, `value`, `default_value`, `disabled`, `modal`, `collapsible`, `duration`, `delay_duration`, `orientation`, `on_open_change`, `on_checked_change`, `on_value_change`). Plus `src/Shadcn/Types.tt` (`9 LOC`) and `src/Shadcn/Showcase.tt` (`29 LOC`, composing all 10 wrappers in `showcase_view`): `tautc check` `0` errors, `tautc build --js` ok, `tautc audit --witnesses` reports all 10 `foreign:<Name>` rows, and `tsc --noEmit --strict --module NodeNext` passes on all `13` emitted `.d.mts` files.

---

## 5. `diff_phase3b.ts` Coverage (`558/558` Bun & Node)

- **§1 Static rejections (`87/87`, non-empty `expectedSub`, zero syntax-error false passes):** HTML5 strict subset content model (incl. polymorphic `wrap(x: View(m))` rejecting `ListItem`), `match` exhaustiveness in `view`, `Secret(Text)` in HTML attr, case-insensitive XSS attrs, `Description("")`, duplicate named args, trailing block on user `view`, `form`/`div` `on_change`/`on_input` bans, 0-arg `on_change` accepted, forward-declared `remote fn` error `Secret`, `Schema`, generic `remote fn`, `Box(Ref(Int))`, `ssr false` in `realm server`, cross-realm `ServerMsg`, `RemoteContractMismatch`, `AmbiguousRemoteContract`, `DuplicateRemoteImpl`, `MissingRemoteImpl` (non-`0:0` spans!), disambiguated `S1`/`S2` (B2), no global bare-name fallback, plus positive polymorphic `View(m)` leaf call and 1-arg ADT ctor ref `on_change: Email`.
- **§2 UI SSR, `ForeignComponent` & React 19 controller:** standalone `pub let` (`Url`/`ClassList`, `View(Msg)`) & `pub export machine` with `Url`/`ClassList`, all-nullary `NMsg` `counter_wrap()` `mapView` thunk dispatch, composable `layout(inner_btn())` + `many([inner_btn()])`, `link_view(u: Url, c: ClassList)` + `"javascript:alert(1)"` rejection, plain-object `_vNorm` recursion, `on_key_down`/`on_key_up` ctor refs & `e.key` extraction, `textarea` SSR without `<!-- -->`, shared controller 2-mount ref-count, `ab()` `needs` `A -> [] -> A -> destroy()`, React 19 `<!-- -->` adjacent text hydration, `foreignEl` camelCase/kebab-case prop normalization, `createReactApp` unmount aborting pending load + StrictMode remount, `on_submit` `preventDefault()`, `on_change` string extraction, `keyedList` struct keys & `-0`/empty-string keys, `perform` returned `Msg` + `update` trap recovery, `cloneForEgress`, and bijective `Set`/`Map` `deepEq`.
- **§3 `remote fn` JSON wire client↔server E2E:** unmodified direct JSON transport calling canonical `__tautRemoteHandlers["OrdersRpc.place_order"]` + server alias `OrdersServer.place_order`, concrete generic `Box(Int)`/`Choice(Int)` round-trip, recursive generic RPC types (`List(Int)` param/ret/`fails`/struct, `struct Node(a)`, mutual `MutA(a)`/`MutB(a)`), 1,050-field wide `Packet` (`Array(Int)`), 5-level & 12-level acyclic generic expansion passing, `n = 24` exponential acyclic generic expansion aborting cleanly (`WireIncompatible` via `gen_insts > 65536`), branching non-regular `Nest(Array(a)), Nest(Opt(a))` → fast `WireIncompatible`, 75-deep plain struct chain passing, `List(Secret(Text))` → `SecretExposureForbidden`, built-in `Db`/`Fs`/`Env` + implicit-realm `MyDb` + duplicate `import Api` accepted, local `pub cap Clock in realm server` shadowing built-in `Clock` → `RemoteContractMismatch`, extra `NonIdempotent` not on stub → `RemoteContractMismatch`, HTTP `422` `TautFail`, throwing getter → `400`, depth-80 nested payload → `400`, public stub invalid response → `TautDefect("InvalidResponse")`, and `500` defect sanitization.
- **§4 Pay-as-you-go `0 B` overhead & warm caching:** non-UI sync (incl. `"_ui_mapView(_ui_urlVal(_ui_classList("` string literal!) and async-only builds emit `0 B` `_taut_ui.mjs`/`_taut_rpc.mjs` and zero `./_taut_ui.mjs` imports; incremental `pub view` param reorder; UI-type-only `ButtonKind` emits `_taut_ui.d.ts`/`.d.mts` with `0 B` `_taut_ui.mjs` (both project build and `build --js --stdin`).
- **§5 Strict TypeScript:** `tsc --noEmit --strict --module NodeNext --moduleResolution NodeNext --target ES2022` passes on all emitted `.d.mts` files and a strict consumer.
- **§6 CLI tooling:** `tautc import-jsx` (`spread_hole`, HTML entity decode in text & quoted string attrs, `</div>`/`</div }` `rc=1`, all typed holes), `tautc query --lowered`, `tautc audit --witnesses`, `tautc audit --diff --z3` (Z3 `Equivalent` `requires` reorder + shrunk `fails` → `rc=0 AUTO-APPROVED`, `pub fn -> pub spec fn` → `BLOCKED` `rc=1` via `SignatureChanged`, L3 `view`/`Html.trusted`/deep 32-`div` mutation → `BLOCKED` `rc=1`), `lock --check`, `ForeignComponent`/`ViewBehaviorChanged`/`RemoteSurfaceChanged`, and `Ui.Primitives.Banner` witness.
- **§7 Showcases:** `checkout_ui` (`L3` `Proved`, public API `CheckoutFlow` → `checkout_view` → `PayPressed` → `Ambiguous` → `Reset` preserving `order_id=1, total=1999`, canonical RPC handler, strict `tsc`) and `shadcn_wrappers` (`10` real Radix wrappers `17–18 LOC <= 30`, `build --js`, `audit --witnesses`, strict `tsc`).
- **Cache version:** `COMPILER_CACHE_VERSION = "tautc-phase3b-c140"` in `compiler/pkg/taut_cache/src/fingerprints.blood` and `compiler/pkg/taut_cache/src/cache_tests.blood`.

---

## 6. Scope Note: SPEC §7.4 Human-Factors Entry Pilot / ≥25 pp Defect-Detection Study

All automated compiler, verifier, runtime, security, CLI tooling, and showcase requirements for Phase 3B are **100% verified** by `bun run test:phase3b` (`65/65` steps green). The SPEC §7.4 human-factors entry pilot and ≥25 percentage-point defect-detection comparative study require human participants and are tracked as an **out-of-band empirical evaluation protocol** outside automated CI.
