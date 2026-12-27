# Taut Phase 3B Exit-Gate Report (`Taut UI` — Verified Frontend, React 19 Adapter, Shared `remote fn`, & `import-jsx`)

> **Status:** **PASS — 65/65 exit-gate steps green (`45/45` Phase 1 + `8/8` Phase 2 + `6/6` Phase 3A + `6/6` Phase 3B, `228.4 s` total) — Release Candidate (Commit 134)**
> **Commit Series:**
> - **Commit 131 (`5456b42`):** Milestone 3B.1 — `View(M)` finite HTML5 content-model bitset + upward `Interactive`/`Form`/`Label` propagation, XSS/a11y/purity/`View`-in-`State` static checks, `ForeignComponent` (`Content`, `memo` `Eq`, `Adt`/`Opaque` cap recursion, realm checks), `remote fn` (`shared` stub / `server` impl / wire-serializability incl. `fails` payloads), `load`/`perform` effect & outward `fails` checks, `view_lower.blood` elaboration, `vir.blood` `TypeKind.View` arm, and standalone `_taut_ui.mjs` + `_taut_rpc.mjs` runtimes; `COMPILER_CACHE_VERSION = "tautc-phase3b-c131"`.
> - **Commit 132 (`987e548`):** Milestone 3B.2 — `emit_view.blood` (`TopDecl.View`, `TopDecl.ForeignComponent` with `_internal/` relative import rewrite, `FacadeGen`-symmetric `remote fn` client stubs & server handlers with typed `_Fail`/`TautFail` & `TautDefect` envelopes, `ButtonKind`/`ImgAlt` `FacadeGen` arms, single-eval `ClassList.join`), strict `.d.ts`/`.d.mts` emitters (`dts.blood`, `emit_ui_runtime_dts`, `emit_rpc_runtime_dts`), `srcset` / bijective `Set` `deepEq` / `Map`-`Set`-`Date`-`BigInt`-circular `needs` polish, and pay-as-you-go `_taut_ui.{mjs,d.ts,d.mts}` & `_taut_rpc.{mjs,d.ts,d.mts}` emission + BLAKE3 freshness + cold/warm cleanup in `taut_cache`; `COMPILER_CACHE_VERSION = "tautc-phase3b-c132"`.
> - **Commit 133 (`0cb765d`):** Milestone 3B.3 — Standalone hole-emitting `tautc import-jsx` (`import_jsx.blood`, rejects mismatched/unclosed JSX tags with `rc=1`), `tautc query --lowered` (`query.blood`), `tautc audit --witnesses` View Witness Tables (`witness.blood`), `tcb.blood` & `ast_diff.blood` (`RemoteSurfaceChanged`, `RealmExposure`, `TrustIncreased` incl. `Html.trusted` & `content_labels` widening, `ViewBehaviorChanged`), and `lockfile.blood` tracking for `ForeignComponent`, `Remote` (incl. private impls & `is_stub`), and `View` signatures; `COMPILER_CACHE_VERSION = "tautc-phase3b-c133"`.
> - **Commit 134 (this commit):** Milestone 3B.4 — `phase3b_cores/{checkout_ui, shadcn_wrappers}` (10 real Radix wrappers at `15–16 LOC` each, `Checkout.Machine` L3 `8/8` VCs `Proved`), `diff_phase3b.ts` (`336/336` Bun & Node), `run_phase3b_gate.ts` (`65/65` PASS), `diff_corpus` `H89.PathNarrow` fix in `check_expr.blood:2148`, bare `Description(...)` lowering fix in `emit_view.blood`/`emit_expr.blood`, cross-module qualified `ForeignComponent` recognition in `witness.blood`, and `PHASE3B_REPORT.md`; `COMPILER_CACHE_VERSION = "tautc-phase3b-c134"`.
> **Toolchain:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` · `Z3 version 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8)
> **Runner:** `bun run test:phase3b` (`package.json` → `compiler/tests/run_phase3b_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baselines:** `phase0/` (`phase0-freeze` `163a220`), `compiler/PHASE1_REPORT.md` (`phase1-freeze` `a6b01b5`), `compiler/PHASE2_REPORT.md` (`phase2-freeze` `af9252a`), and `compiler/PHASE3A_REPORT.md` (`phase3a-freeze` `e2c06ac`) untouched.

---

## 1. Architecture Overview

Phase 3B delivers verified frontend UI (`View(M)` with finite HTML5 content models and zero general subtyping), a zero-user-Hooks React 19 adapter & SSR runtime, shared `remote fn` client/server contracts using `FacadeGen`-symmetric JSON wire validation, standalone hole-emitting JSX migration (`tautc import-jsx`), pure lowering inspection (`tautc query --lowered`), and View Witness Table / trust-surface auditing (`tautc audit --witnesses` / `--diff` / `lock --check`) while keeping **`0 B` UI/RPC overhead** on non-UI sync and async-only builds:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `taut_syntax/src/view_lower.blood` | 366 | Elaborates `TopDecl.View` (unwrapping `Paren` string literals) into canonical pure `pub fn ... uses {} fails {}` source for `tautc query --lowered` |
| `taut_typecheck/src/check_view.blood` | 1,114 | Closed HTML5 element table, finite `content_mask` subset & upward `Interactive`/`Form`/`Label` propagation, XSS bans (`dangerouslySetInnerHTML`, `outerHTML`, `formAction`, `srcset`, `action`, `xlink:href`, string `on*`, `href`/`src` requiring `Url`/`Route`, `class` requiring `ClassList`/`StaticText`), a11y (`button kind:`, `img alt:`, `on_click` only on interactive, mandatory `for ... key` with `Eq`), strict `view` purity, `View`-in-`State` ban, `ForeignComponent` (`Adt`/`Opaque` cap recursion, `memo` `Eq`, realm), `remote fn` wire check (incl. `fails` payloads), `load`/`perform` rules |
| `taut_js/src/ui_runtime.blood` | 277 | Emits standalone `_taut_ui.mjs` (**`8,690 B` raw / `4,381 B` `gzip -9`**), `_taut_rpc.mjs` (**`2,381 B` raw / `1,234 B` `gzip -9`**), and strict `_taut_ui.d.ts`/`.d.mts` + `_taut_rpc.d.ts`/`.d.mts`: XSS-escaped SSR, `srcset` `data:image/*;base64,` parser, tag/attr validation, `keyedList` duplicate-key `TautDefect`, bijective `Set`/`Map` `deepEq`, copy-on-egress `cloneForEgress`, React 19 `createTautController` & `createReactApp` (`Object.is` frozen snapshots, `(key, generation)` A→B→A rejection, StrictMode double-mount scope tokens, `perform` `onDefect`), `BigInt`-safe RPC client/handler |
| `taut_js/src/emit_view.blood` | 1,049 | `TopDecl.View` & `View` expressions (`_ui_el`, `_ui_text`, `_ui_empty`, `_ui_frag`, `_ui_mapView`, `_ui_keyedList`, single-eval `ClassList.join`, `ButtonKind`/`ImgAlt` incl. bare `Description(...)`), `ForeignComponent` (`_internal/` relative import rewrite), pay-as-you-go UI/RPC imports |
| `taut_audit/src/import_jsx.blood` | 1,213 | Recursive-descent JSX/TSX importer emitting explicit typed holes (`?alt_hole`, `?button_kind_hole`, `?key_hole`, `?cond_hole`, `?expr_hole`, `?unsafe_html_hole`, `?interactive_hole`, `?class_hole`, `?url_hole`, `?msg_hole`), warnings, JSON/human formatters, and `rc=1` errors on mismatched/unclosed tags |
| `taut_audit/src/witness.blood` | 522 | `extract_view_witnesses` (state-variant `match`/`if`/`for` branches, `button`, `a`, `input`/`textarea`/`select`/`form`, local & cross-module qualified `ForeignComponent`s), human & JSON View Witness Tables |
| `taut_audit/src/query.blood` | 516 | `run_query_lowered` (`tautc query --lowered [<pattern>] [--json] <root>`) calling `taut_syntax.lower_view_to_fn_source` |
| `taut_audit/src/tcb.blood` | 1,643 | Records `foreign_components` (`from`, `props`, `events`, `content`, `retains`, `memo`, `ssr`, `trusted`) and `remote_fns` (`realm`, `is_stub`, `fails`, `uses`) in TCB JSON |
| `taut_audit/src/ast_diff.blood` | 1,317 | `RemoteSurfaceChanged`, `RealmExposure`, `TrustIncreased` (incl. `ForeignComponent` mutations, `Html.trusted`, `content_labels` widening), and `ViewBehaviorChanged` (witness diff & `content_labels` change) — all `requires_review = true`, never auto-approved |
| `taut_cache/src/incremental.blood` | 2,098 | Multi-line leading-import scanners (`leading_imports_have_{async,ui,rpc}`, ignoring body string literals), BLAKE3 freshness checks & cold/warm cleanup for `_taut_ui.{mjs,d.ts,d.mts}` and `_taut_rpc.{mjs,d.ts,d.mts}` |
| `taut_verify/src/lockfile.blood` | 1,729 | Locks `ForeignComponent` (all clauses, realm, `sig`), `Remote` functions (incl. private impls & `is_stub`), and `View` signatures (`realm`, `pub`, `params`, `ret_type`, sorted `content_labels`) |
| `taut_driver/src/main.blood` | 1,102 | Wires `tautc import-jsx`, `tautc query --lowered`, and `tautc audit --witnesses` (standalone & combined with `--diff`) |
| `tests/diff_phase3b.ts` | 826 | 336-check dual-runtime Bun & Node Phase 3B end-to-end suite (§1–§7) |
| `tests/run_phase3b_gate.ts` | 824 | Master 65-step Phase 3B exit-gate runner (`bun run test:phase3b`) |
| `tests/phase3b_cores/checkout_ui/` | 199 | 5-module `Checkout` app (`Machine.tt` L3 `8/8` VCs `Proved`, `Api.tt` `shared` remote stub, `Server.tt` `server` impl, `View.tt` 4-state `view`, `Io.tt` `client` caller) |
| `tests/phase3b_cores/shadcn_wrappers/` | 195 | 10 real Radix `foreign component` wrappers (`15–16 LOC` each) + `Types.tt` (`9 LOC`) + `Showcase.tt` (`29 LOC`) |

---

## 2. Compiler Health, Sanitizers, Release Binary, Runtime Sizes & Benchmarks

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` (`405 ms`) | 0 errors | PASS |
| Unit tests | `blood test` | **`137/137 passed`** (`executed=40, cached=97, 0 fail/skip/refused`) | 100% pass | PASS |
| ASan | `blood test --asan` | **`137/137 passed`** (`executed=137, 0 leaks/ASan issues`) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`137/137 passed`** (`executed=137, 0 UB`) | 0 UB | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`7.22 MiB`** (`7,574,611 B`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Build time / RSS | `run_phase3b_gate.ts` release build | **`9,172 ms`**, **`peakRSS = 1,505.6 MiB`** (`1,578,696,704 B`) | measured | PASS |
| Non-UI sync UI/RPC cost | `SyncOnly` (incl. `"from './_taut_ui.mjs' and './_taut_rpc.mjs'"`) | **`0 B`** (no `_taut_ui`/`_taut_rpc`/`_taut_async`) | `0 B` | PASS |
| Async-only UI/RPC cost | `AsyncOnly` (`uses { Async }`, no UI/RPC) | **`0 B`** (`_taut_async.mjs` only, no `_taut_ui`/`_taut_rpc`) | `0 B` | PASS |
| `_taut_ui.mjs` size | `gzip -9` | **`8,690 B` raw / `4,381 B` gz** | `<= 4,608 B` gz | PASS |
| `_taut_rpc.mjs` size | `gzip -9` | **`2,381 B` raw / `1,234 B` gz** | `<= 1,536 B` gz | PASS |
| `_taut_async.mjs` / `_taut_sim.mjs` | `gzip -9` | **`2,523 B` / `4,257 B` gz** (`6,780 B` combined) | `<= 7,168 B` gz | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun benchmarks (`JSC`) | `bench_js_v1.ts` (6/6) | **`peak = 1.93x`** (`ledger(f):1.21x inventory(f):1.89x invoice(f):1.21x ledger(i):1.93x inventory(i):1.26x invoice(i):1.23x`) | `<= 2.00x` | PASS |
| Node benchmarks (`V8`) | `bench_js_v1.ts` (6/6) | **`peak = 1.92x`** (`ledger(f):1.36x inventory(f):1.62x invoice(f):1.30x ledger(i):1.44x inventory(i):1.79x invoice(i):1.92x`) | `<= 2.00x` | PASS |

---

## 3. Master Phase 3B Exit Gate (`bun run test:phase3b` — `65/65` Steps, `228.4 s`)

### 3.1 Phase 3B Steps (`6/6` PASS)

| Step | Runtime / Mode | Measured Result | Status |
|---|---|---|---|
| `diff_phase3b.ts` (§1–§7) | Bun 1.4.5 (JSC) | `PASS` (`336/336` checks, `zombieZ3 = 0`, `770 ms`) | PASS |
| `diff_phase3b.ts` (§1–§7) | Node v26.15.1 (V8) | `PASS` (`336/336` checks, `zombieZ3 = 0`, `797 ms`) | PASS |
| `checkout_ui` verify/witness/lower | `Checkout.Machine` L3 + `audit --witnesses` + `query --lowered` | `L3 = 3/3 Proved` (`8/8` VCs in `22 ms`), `witnesses = 4`, `lowered = 1` (`53 ms`) | PASS |
| `shadcn_wrappers` (`10 <= 30 LOC` + `tsc`) | `build --js` + `tsc --noEmit --strict --module NodeNext` | `10 wrappers (max 16 LOC)`, `build = true`, `tsc = OK (13 .d.mts)` (`326 ms`) | PASS |
| `ui/rpc` runtime size & `0 B` sync/async | `SyncOnly` + `AsyncOnly` + `ui_runtime.blood` | `sync = 0 B`, `asyncOnly = 0 B`, `ui = 4,381 B gz`, `rpc = 1,234 B gz` (`9 ms`) | PASS |
| Zero zombie `z3` processes | PID-scoped runner tree (`ps -eo pid,ppid,comm`) | `0 zombie z3 processes` (`20 ms`) | PASS |

### 3.2 Phase 3A, Phase 2 & Phase 1 Regression Steps (`59/59` PASS)

- **Phase 3A (`6/6` PASS):** `diff_phase3a.ts` **`417/417`** (Bun `1,017 ms` & Node `1,160 ms`), async/sim runtime sizes (`syncAsync = 0 B`, `async = 2,523 B gz`, `sim = 4,257 B gz`, `total = 6,780 B / 7,168 B gz`), `order_service.tt` L3 `verify --ci` (`reserve_cas = Proved`, `order_total = Proved`), `sim_races.tt` `--sim --dpor --shrink` (Bun `55 ms` & Node `80 ms`, `bug=false(sw=3), cas_fixed=true`).
- **Phase 2 (`8/8` PASS):** `diff_verify.ts` PASS (Bun `6,664 ms` & Node `6,739 ms`), `diff_machine.ts` PASS (`tscStrict = OK`, Bun `1,640 ms` & Node `1,684 ms`), all 4 L3 cores `build --js --verified --ci` PASS (`ledger` `63 ms`, `inventory` `57 ms`, `invoice` `149 ms`, `checkout_machine` `99 ms`).
- **Phase 1 (`45/45` PASS, dual-runtime Bun & Node):** `diff_numerics` (`5,245`), `diff_syntax`, `diff_resolve` (`26`), `diff_typecheck_decls` (`42`), `diff_typecheck` (`918`), `diff_corpus` (`340` parse / `320` fmt / **`302/302` typecheck** / `52` multimod — `0` mismatches), `diff_opus_probes` (`555/565`, `10` allow), `diff_l1_trust` (`59`), `diff_eval` (`818`), `diff_js_core` (`52`), `diff_js_boundary` (`20`), `diff_gate2_probes` (`1,328`), `diff_matrix` (`2,506`), `fuzz_typecheck` (`24,500` ×2 + seeds `860001` `24,092` & `5550123` `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen` (`500` / `447`, `0` disc), `diff_cache` (`26` tests, warm `2 ms`, body `3 ms`), `diff_audit_cli` (`15`), `blood check`/`test`/`--asan`/`--ubsan` (`137/137`), release build (`7.22 MiB` libc-only), and `bench_js_v1.ts` (`12/12 <= 2.00x`, Bun `1.93x` / Node `1.92x`).

---

## 4. Showcase Projects (`compiler/tests/phase3b_cores/`)

### 4.1 `checkout_ui` (`5` modules, `199 LOC`)
- `src/Checkout/Machine.tt` (`98 LOC`, `level L3`, `realm shared`): `can_pay` (`1 VC / 6 ms`), `clamp_fee` (`3 VCs / 8 ms`), `next_state` (`4 VCs / 8 ms`) — **`3/3` functions / `8/8` VCs `Proved` in `22 ms`** (`tautc verify --ci`).
- `src/Checkout/Api.tt` (`20 LOC`, `realm shared`), `src/Checkout/Server.tt` (`21 LOC`, `realm server`), `src/Checkout/View.tt` (`47 LOC`, `realm shared`), `src/Checkout/Io.tt` (`13 LOC`, `realm client`).
- Verified end-to-end on both Bun & Node: all 4 SSR states (`Ready`, `Submitting`, `Confirmed`, `Ambiguous`), HTML escaping, `tautc audit --witnesses` (`4` rows), `tautc query --lowered` (`uses {} fails {}`), client→server RPC round-trip (`submit_payment(101, 1999)` → `ok`, `submit_payment(101, 600000)` → `PaymentErr.Declined`), and `tsc --noEmit --strict --module NodeNext` (`rc=0`).

### 4.2 `shadcn_wrappers` (10 Radix wrappers, all `15–16 LOC <= 30 LOC`)

| Wrapper File | Target Package | LOC | Limit (`<= 30`) |
|---|---|---:|---|
| `src/Shadcn/Accordion.tt` | `@radix-ui/react-accordion` | 15 | PASS |
| `src/Shadcn/Tabs.tt` | `@radix-ui/react-tabs` | 15 | PASS |
| `src/Shadcn/Tooltip.tt` | `@radix-ui/react-tooltip` | 15 | PASS |
| `src/Shadcn/Checkbox.tt` | `@radix-ui/react-checkbox` | 16 | PASS |
| `src/Shadcn/Dialog.tt` | `@radix-ui/react-dialog` | 16 | PASS |
| `src/Shadcn/DropdownMenu.tt` | `@radix-ui/react-dropdown-menu` | 16 | PASS |
| `src/Shadcn/Popover.tt` | `@radix-ui/react-popover` | 16 | PASS |
| `src/Shadcn/Select.tt` | `@radix-ui/react-select` | 16 | PASS |
| `src/Shadcn/Switch.tt` | `@radix-ui/react-switch` | 16 | PASS |
| `src/Shadcn/Toast.tt` | `@radix-ui/react-toast` | 16 | PASS |

Plus `src/Shadcn/Types.tt` (`9 LOC`) and `src/Shadcn/Showcase.tt` (`29 LOC`, composing all 10 wrappers in `showcase_view`): `tautc check` `0` errors, `tautc build --js` ok, `tautc audit --witnesses` reports all 10 `foreign:<Name>` rows, and `tsc --noEmit --strict --module NodeNext` passes on all `13` emitted `.d.mts` files.

---

## 5. `diff_phase3b.ts` Coverage (`336/336` Bun & Node)

- **§1 Static rejections (`50/50`, non-empty `expectedSub`, zero syntax-error false passes):** HTML5 content model (`button`/`a`/`p`/`p>a>div`/`form`/`label`/`ul`/`li`/`table`, `content { Flow }`, `View.fragment`, `if`/`else`, `ForeignComponent content { Interactive }`, unknown elem, trailing block outside `view`), XSS & a11y (`href`/`src`/`class`, `dangerously_set_inner_html`, `outerHTML`, `formAction`, `srcset`, missing `kind`/`alt`, `div`/`span`/`p` `on_click`, unkeyed `for`, `View` in `State` direct & nested, impure `view`), `ForeignComponent` caps (`Ref`/`ADT`/`Opaque`), `remote fn` realm & wire (incl. `Secret` in `fails`), `load`/`perform` (`Write`/`NonIdempotent`/outward `fails`).
- **§2 UI SSR, `ForeignComponent` & React 19 controller:** local `from "./local_widget.mjs"` (`_internal/` rewrite, `retains: true`, `memo: true`), HTML escaping, void elements, `button kind:` → `type`, `img Decorative` → `alt=""` & bare `Description("...")`, `ClassList.join`, `Url.parse_literal`, `if`-without-`else`, `View.map`, `View.fragment`, `ButtonKind`/`ImgAlt` facade, `DuplicateKey` trap, `Object.is` snapshot caching, A→B→A stale rejection, unmount revocation, StrictMode double-mount scope tokens, `perform` `onDefect` → `Ambiguous`, `cloneForEgress`, and bijective `Set`/`Map` `deepEq`.
- **§3 `remote fn` JSON wire client↔server E2E:** `Decimal53`, `Domain`, nullary & multi-arg tuple ADT, `Struct`, `try/catch` typed domain `fails`, **9/9 hostile inputs rejected `400 InvalidInput`**, and `500` defect sanitization (never `{ ok: true }`).
- **§4 Pay-as-you-go `0 B` overhead & warm caching:** non-UI sync (incl. misleading import string literals) and async-only builds emit `0` UI/RPC files cold & warm; warm rebuilds preserve `_taut_ui.{mjs,d.ts,d.mts}` & `_taut_rpc.{mjs,d.ts,d.mts}`; gzip budgets verified.
- **§5 Strict TypeScript:** `tsc --noEmit --strict --module NodeNext --moduleResolution NodeNext --target ES2022` passes on all emitted `.d.mts` files and a strict consumer.
- **§6 CLI tooling:** `tautc import-jsx` (all typed holes + warnings + hole-free parse + malformed `rc=1`), `tautc query --lowered` (all flag orders + JSON), `tautc audit --witnesses` (human & JSON), `tautc audit --diff` (`RemoteSurfaceChanged`, `RealmExposure`, `TrustIncreased` incl. `Html.trusted` & `content_labels` widening, `ViewBehaviorChanged`), and `tautc lock --check`.
- **§7 Showcases:** `checkout_ui` (`L3` `Proved`, SSR, RPC, `audit --witnesses`, strict `tsc`) and `shadcn_wrappers` (`10` wrappers `<= 30 LOC`, `build --js`, `audit --witnesses` reporting all `10` `foreign:` rows, strict `tsc`).
- **Cache version:** `COMPILER_CACHE_VERSION = "tautc-phase3b-c134"` in `compiler/pkg/taut_cache/src/fingerprints.blood` and `compiler/pkg/taut_cache/src/cache_tests.blood`.
