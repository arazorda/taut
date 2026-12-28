# Taut Phase 6: Standard Library & Full-Stack Platform Blueprint

> **Status:** Authoritative Phase 6 Execution Plan (integrating the Opus 5.6 High plan with Approved Review Revisions 1–8 and Approved Decisions 1–5)
> **Baseline:** `d999452` (Commit 169, `phase5b-freeze`)
> **Spec Baseline:** [`SPEC.md`](../SPEC.md) v3.3 (Frozen Phase-0 Baseline) + [`compiler/SPEC_V3_4_DRAFT.md`](SPEC_V3_4_DRAFT.md) (Phase 6 language amendment draft, ratified before 6A)
> **Compiler Rules:** Stock Blood `0.0.22+` under `compiler/`, 100% differential parity, zero modifications to frozen `phase0/`

---

## Context & Governing Principles

**Goal.** Build a real, audited standard library and full-stack platform for Taut — validating it continuously by porting `Effect-TS/effect-days-2026-workshop` (pinned at `cb92574cd03a7605c05388e777ee29f29ee77714`) into a **private/local** evaluation harness (`examples/workshop/`) and comparing the two fairly. `VISION.md` calls for *"Batteries included"* and *"The standard library can be large; the JavaScript we ship should be as small as the job allows."* `SPEC.md` v3.3 fixes the core semantics; `compiler/SPEC_V3_4_DRAFT.md` defines the exact v3.4 language additions needed for Phase 6.

**Starting point.** `d999452` (`phase5b-freeze`). The language kernel, L0–L3 verifier, JS and C99 backends, deterministic simulator, and React 19 UI runtime exist. Almost no standard library exists, and several surfaces that typecheck today are hollow or broken at runtime.

**Four architectural conclusions drive the plan:**
1. **Foundations come before pillars.** Adding seven stdlib pillars to the current hand-written builtin dispatchers means duplicating edits across six+ switch chains with only ~3.9 KiB free under the Phase 5B `8.00 MiB` cap.
2. **Write the library in Taut.** Keep a minimal intrinsic registry in Blood (`taut_core/src/intrinsics.blood`) and ship `.tt` standard library modules and JS runtimes in a hash-pinned sidecar (`std/<sha256>/`).
3. **Five bounded language additions are unavoidable (SPEC v3.4):** capability operations & `Scope(r)`-bound scoped layers, rank-1 effect-row variables with `sync` kinding & 3-bit specialization, `remote fn` HTTP/auth/status/SSE clauses, `app` & keyed `subscriptions` declarations, and hash-pinned `std/<sha256>/` + `intrinsic fn` + compiler-synthesized `<Type>.schema`.
4. **Continuous integration via a living harness.** Rather than waiting until 6H to test cross-pillar ergonomics, `examples/workshop/` grows incrementally from 6B onward (domain + L3 proofs → room + SQLite → live updates + HTTP/SSE + DPOR → UI → full head-to-head).

**Evidence tags:** **[M]** measured directly on `HEAD` `d999452` (Commit 169, `blood 0.0.25`); **[S]** verified directly in `d999452` source; **[A]** earlier assessment (`46dc63f`/`cf198a8`); **[I]** engineering inference. Budgets marked *target* are proposals until measured.

---

## 1. Ground-Truth Gap Audit (Verified Against `d999452`)

### 1.1 Accepted Today but Broken or Hollow (Fixed First in Phase 6.0)

Seven callable JS surfaces pass `tautc check` + `tautc build --js` on `HEAD` `d999452` and then fail or silently discard values at runtime on Node & Bun (4 newly uncovered beyond the initial audit), plus 5 additional metadata/language gaps:

| Surface | Ground Truth at `d999452` |
|---|---|
| `Json.decode_string` | Typechecks (`compiler/pkg/taut_typecheck/src/check_call.blood:1703–1721`) [S], emits raw `Json.decode_string(...)` → `ReferenceError: Json is not defined` on Node/Bun [M]; `compiler/pkg/taut_js/src/emit_expr.blood` has no lowering [S]. |
| `Decimal.decimal_string_schema` | **Newly discovered hollow surface.** Typechecks (`compiler/pkg/taut_typecheck/src/check_call.blood:1722`) [S], emits raw `Decimal.decimal_string_schema(...)` → `ReferenceError: Decimal is not defined` on Node/Bun [M]. |
| `Sql.query` | Typechecks (`compiler/pkg/taut_typecheck/src/check_call.blood:1638–1700`, `l1_trust.blood:386`) [S], emits raw `Sql.query(...)` → `ReferenceError: Sql is not defined` on Node/Bun [M]. |
| `Html.trusted` | **Newly discovered hollow surface.** Typechecks (`compiler/pkg/taut_typecheck/src/check_call.blood:1640`, `l1_trust.blood:389`) [S], emits raw `Html.trusted(...)` → `ReferenceError: Html is not defined` on Node/Bun [M]. |
| `Shell.arg` | **Newly discovered hollow surface.** Typechecks (`compiler/pkg/taut_typecheck/src/check_call.blood:1640`, `l1_trust.blood:390`) [S], emits raw `Shell.arg(...)` → `ReferenceError: Shell is not defined` on Node/Bun [M]. |
| `Debug.show` | **Newly discovered hollow surface.** Typechecks (`compiler/pkg/taut_typecheck/src/check_call.blood:1617`) [S], emits raw `Debug.show(...)` → `ReferenceError: Debug is not defined` on Node/Bun [M]. |
| `with_layer` | Typechecks (`compiler/pkg/taut_typecheck/src/check_call.blood:4298`) [S]; `compiler/pkg/taut_js/src/emit_expr.blood:12150–12200` invokes `_layer$...` (`await lsym(_ctx);` / `lsym(null);`) and **silently discards the returned `{ Cap: value }` record**; `compiler/pkg/taut_js/src/emit_module.blood:1884–1947` does construct the record [M][S]. |
| Capabilities | `compiler/pkg/taut_typecheck/src/env.blood:173–180,505–532` stores capability names and realm masks only (`CapInfo` has no operations); `Clock.now()` fails with `UnknownIdentifier 'Clock'` ×2 + cascading errors [M][S]. |
| `remote fn` auth | `SPEC.md` §7.2 requires an `auth` policy, but `FnDecl` (`compiler/pkg/taut_syntax/src/ast.blood:398–417`) has no `auth`/`http`/`status` clauses. Only the JS helper `createRemoteHandler` (`compiler/pkg/taut_js/src/ui_runtime.blood:27`) accepts a manual `checkAuth` callback [S]. |
| OpenAPI | `compiler/pkg/taut_typecheck/src/l1_schema.blood:94` (`dump_openapi_json`) lists every exported function as `POST /<Module>/<fn>`, which are not real HTTP routes [S]. |
| Builtin diagnostics | Calling unknown members like `Text.concat`, `Array.filter`, `Int.abs` even with `import Core.*` reports duplicated `UnknownIdentifier 'Text'/'Array'/'Int'` + 3 cascading errors [M]. |
| `tautc spec --json` | Stale metadata in `compiler/pkg/taut_driver/src/spec_json.blood:3–7`: `TAUTC_VERSION = "0.1.0"`, `"phase": "1-bootstrap"` (vs. `tautc --version` `1.0.0`) [M][S]. |

### 1.2 Built vs. Missing Across Subsystems

| Area | Built at `d999452` | Missing or Partial |
|---|---|---|
| **Language** | L0–L3, realms, `uses`/`fails`, `Scope(r)`, `remote fn`, `foreign`, `view`, `machine`, 4 derivable traits, fn-valued struct fields with effects [S] | Capability operations & scoped layers; `uses e`/`uses sync e`/`fails x`; `remote fn` HTTP/auth/status; `app` & `subscriptions`; `<Type>.schema` derivation |
| **Stdlib** | 6 `Text`, 2 `Int`, 1 `Float64`, ~18 `Array`, 6 `Decimal` ops + `Secret`/`Url`/`Html`/`Shell` sinks; hardcoded `Core.*` allow-list at `compiler/pkg/taut_typecheck/src/check_decls.blood:1291–1315` [S] | `Option`/`Outcome` helpers, `Map`, `Set`, `Bytes`, `Time`, `Uuid`, `Config`, `Log`, `Trace`, `Metrics`, `Crypto`, `Http`, `Sql` composition, `Stream`/`Channel`/`PubSub`/`KeyedFeed` |
| **Backend drift** | `taut_interp/src/builtins.blood` has `Text.concat`, `Int.{abs,min,max}`, `Array.reverse`; `taut_c/src/c_emit.blood:1323–1423` has `Array.filter/any`, `Int.{min,max,abs}`; JS runtime has `_arrFilter`/`_arrAny`/`_textConcat` [S] | Typechecker rejects all of them; dispatch is split across 6+ string chains |
| **Verifier** | `compiler/pkg/taut_verify/src/vcgen.blood:3065` (`sym_exec_call_builtin`): `Text.is_empty`, `Array` len/get/set/push/concat/sum_by/prefix_sum_by/fold, `Int.div_euclid`, `Decimal.{mul_int,mul,div}` [S] | `Int.rem_euclid`, `Array.{slice,contains,all,count_by,map,build}`, `++`, other `Text` ops fall back to `Unknown`; missing `Array.get` element-domain assumptions; `SPEC.md` §4.3 `Map.get/insert` and `count_by/all/contains` unimplemented |
| **JS backend** | Sync 0 B overhead, async, sim, UI, and RPC runtimes; pay-as-you-go `ensure_*_runtime_fresh` at `compiler/pkg/taut_cache/src/incremental.blood:405–570` [S] | Whole-program `DefId` reachability pruning; SSE; general HTTP router & server; `_ctx.caps` binding |
| **C99 backend** | Monomorphic pure subset (`compiler/pkg/taut_c/src/c_types.blood:442–544`) [S] | Generic structs/ADTs, recursive RC ADTs + iterative drop, `Array.set`, effectful `uses`, `BigInt`, `DecimalBig`, `Fn`, `Secret`, `Map`/`Set` |
| **Simulator** | Virtual clock, `xoshiro128**`, bounded DPOR, shrinker (`compiler/pkg/taut_js/src/sim_runtime.blood:4–75`) [S] | Conflicts only observed through explicit `Scope.step_read/step_write` keys; stdlib channel/feed/SQL operations invisible to DPOR; no blocked-task deadlock detector |
| **UI** | Closed HTML table (`compiler/pkg/taut_typecheck/src/check_view.blood:39–124`), keyed React 19 adapter, `createTautController` (`compiler/pkg/taut_js/src/ui_runtime.blood:11,194`) [S] | `app` & `subscriptions` decls; SVG; typed `Style.vars`; `progress`/`meter`/`time`; `load`/`perform` rules hardcoded by function name (`compiler/pkg/taut_typecheck/src/check_module.blood:2320–2335`) |
| **Projects** | Single `<root>/src/` root (`compiler/pkg/taut_core/src/resolver.blood:523,989`); `taut.toml` manifest (`compiler/pkg/taut_driver/src/manifest.blood:11–513`) [S] | Ordered multi-root resolution `[std, project]`, Vite dev plugin, `tautc init fullstack` |
| **Proof cache** | `compiler/pkg/taut_driver/src/verify_cli.blood:518–560` FP#7 cache is whole-project, all-or-nothing [S] | Editing 1 of 12 modules triggers full project re-verify (6.7 ms → 270.1 ms, 0 hits [A]) |

### 1.3 Hard Constraints & Invariants
- **Binary & libc-only:** Keep `MAX_BIN_BYTES = 8,388,608 B` (`8.00 MiB`) through Phase 6.0 (measured on `HEAD` `d999452` with `blood 0.0.25` `--opt 3 --lto thin`: **`8,384,635 B`**, **`3,973 B` free**, libc-only `/usr/lib/libSystem.B.dylib` [M]); after 6A, set a deliberate, measured Phase 6 libc-only cap (expected `10–12 MiB`, or lower if adopting `--opt s` / `--opt z` per §2.6) rather than gating 6B on 512 KiB under 8 MiB *(Revision 7, Decision 3)*. Every release binary remains strictly libc-only (`otool -L` / `ldd`).
- **JS zero-cost pure code:** `uses {}` pure functions receive no `_ctx` parameter (`0 B` overhead, byte-identical output for existing pure corpus). UI base runtime stays `<= 4,736 B` gz (`4,666 B` today); RPC transport stays `<= 1,536 B` gz (`1,348 B` today).
- **Differential parity:** Native interpreter = Bun (JSC) = Node (V8) = `--runtime-check-specs` = C99 (where supported). Frozen `phase0/` is never modified; v3.3 subset continues to pass Phase 0–5B differential suites, while v3.4 features are differentially verified against `taut_interp` + dual JS engines.
- **Proof soundness:** Zero spec weakening, zero global quantified axioms, zero unlogged TCB additions. `ProvedModulo` never authorizes check erasure or raw unchecked entry.
- **Greppability & realm hygiene:** Zero barrels, zero module aliases, zero import cycles; `Secret(a)` is never printable/loggable/serializable; realm DAG fails closed.

### 1.4 Additional Capabilities Required by the Workshop Target App
SHA-256, HMAC-SHA256, base64url, constant-time byte compare, JWT HS256/RS256 with explicit algorithm allow-list, outbound HTTP client (for JWKS fetch), metrics + OTLP export, ref-counted keyed feeds (`KeyedFeed`), and Cloudflare Durable Object hosting. These live cleanly in P3, P4, and P6.

---

## 2. Core Architecture & Approved Revisions

### 2.1 Intrinsics vs. Shipped `.tt` Split

| Layer | Implemented In | Contents |
|---|---|---|
| **Intrinsics** | Blood (`taut_core/src/intrinsics.blood`) + runtime helpers | Strictly minimal primitives Taut cannot express: `Text` scalar/UTF-16 primitives, `Array` storage, checked numeric primitives, `Scope`/`Task`, schema codecs, host bindings |
| **`Core.*`** | `.tt`, `realm shared`, `uses {}` | `Option`, `Outcome` (`Result`), `Map`, `Set`, `Bytes`, `Time` arithmetic, extended `Text`/`Array`/`Int`/`Decimal` |
| **`Std.*`** | `.tt` + checked `foreign fn` | `Clock`, `Random`, `Config`, `Log`, `Trace`, `Metrics`, `Crypto`, `Http`, `Sql`, `Stream`, `Ui` |

**Inclusion rule:** A function may be an `intrinsic fn` **only** for: (a) semantic inexpressibility in Taut, (b) a measured `>= 2×` speed win on hot paths, or (c) an SMT model that cannot attach to `.tt`.

### 2.2 Single Intrinsic Registry (`compiler/pkg/taut_core/src/intrinsics.blood`)
One canonical table row per intrinsic containing: integer `IntrinsicId`, canonical module + name, type scheme, trait bounds, `uses`/`fails`, allowed `Realm` bitmask, contract-only flag, `transparent` flag, interpreter opcode, SMT model id, JS helper id, C99 helper id (or explicit named refusal), and 1-line doc string.

It replaces the duplicated string-matching chains in:
- `compiler/pkg/taut_typecheck/src/check_call.blood:1511` (`check_builtin_call`) and its pipe/path dispatchers (`4589`, `4797`, `4929–5130`, `8174–9400`)
- `compiler/pkg/taut_typecheck/src/check_expr.blood:3581–3745` (first-class builtin function/constant references)
- `compiler/pkg/taut_interp/src/builtins.blood:541` (`call_builtin`) and `eval.blood`
- `compiler/pkg/taut_js/src/emit_expr.blood:13521` (`emit_builtin_call`) and other builtin sites
- `compiler/pkg/taut_verify/src/vcgen.blood:3065` (`sym_exec_call_builtin`)
- `compiler/pkg/taut_c/src/c_emit.blood:1299–1423,1637–1640`
- `compiler/pkg/taut_lsp/src/lsp_server.blood:1453–1490` (`builtin_members_for`)

All backends switch exhaustively on `IntrinsicId`, turning a forgotten backend arm into a Blood compile error. `tautc spec --json` (`compiler/pkg/taut_driver/src/spec_json.blood`) is generated directly from the registry. Migrate in groups (`Text`, `Int`, `Decimal`, `Array`, effects/sinks), verifying byte-identical JS, C99, and SMT output at each group boundary before adding new functions.

### 2.3 Distribution: Hash-Pinned Sidecar (`Decision 2`)
```text
tautc
std/<sha256>/
  manifest.json
  Core/*.tt
  Std/*.tt
  runtime/*.mjs
  tmi/*.tmi
```
- `tautc` embeds only the 32-byte SHA-256 root hash of the sidecar tree. Any missing/tampered file raises a hard `StdlibIntegrityError`. A `TAUT_STD_DIR` / `--std-dir` override must match the exact embedded root hash under `--ci`. (Z3 is already distributed as a sidecar per `SPEC.md` §4.3.)
- **Multi-root resolution:** Extend `resolve_files` / `resolve_project` (`compiler/pkg/taut_core/src/resolver.blood:523,989`) to an ordered root list `[std, project]`. `Core.*` and `Std.*` are reserved exclusively for the `std` root; the hardcoded allow-list at `compiler/pkg/taut_typecheck/src/check_decls.blood:1291–1315` becomes a sidecar `manifest.json` lookup. Zero shadowing; every symbol is still imported directly from its declaring module.
- **`intrinsic fn` restriction:** Only modules loaded from the `std` root may declare `intrinsic fn`; any user declaration fails with `IntrinsicForbiddenOutsideStd`.
- **Prebuilt `.tmi`:** Accelerates local checks/builds only. `tautc verify --verified --ci` always re-proves from clean cache, preserving `SPEC.md` §4.3 unforgeable CI guarantees.
- **Runtime externalization:** Move embedded JS runtime sources from `compiler/pkg/taut_js/src/{runtime,async_runtime,sim_runtime,ui_runtime}.blood` — measured at **`76,893 B`** decoded string bytes total (`runtime.blood` `41,803 B`, `async_runtime.blood` `5,980 B`, `sim_runtime.blood` `8,888 B`, `ui_runtime.blood` `20,222 B`; plus `c_runtime.blood` `23,847 B` = `100,740 B` combined, vs. `237,269 B` for the entire binary's `__cstring`) [M] — into `std/<sha256>/runtime/*.mjs` and load them via `compiler/pkg/taut_cache/src/incremental.blood:405–570`.

### 2.4 Shared `TypeEnv` `DefId` Reachability & Per-Module Proof Cache (`Revision 1`)
- **Shared `TypeEnv` `DefId` Call-Graph Reachability (NOT `taut_interp.CoreModule`):**
  `taut_js` emits directly from `Ast` + `TypeEnv` (`compiler/pkg/taut_js/src/emit_module.blood:2290–2455`), never lowering through `taut_interp.CoreModule` (`compiler/pkg/taut_interp/src/core_ir.blood:138`). Therefore, dead-code and reachability pruning MUST run as a shared pass over the resolved `TypeEnv` `DefId` (`compiler/pkg/taut_typecheck/src/types.blood:16`, `env.blood:313`) call and type-dependency graph, consumed uniformly by **`taut_js`**, **`taut_c`**, and **`taut_cache`**.
  - **Roots:** Project `export fn`, `export machine`, `app`, `remote fn` implementations/stubs, `layer` entrypoints referenced by roots, `test`/`simulate` declarations (when building tests), and `main`.
  - **Closure:** Transitive `DefId` edges through function calls, first-class function values, struct/ADT/domain/opaque types, `Schema` definitions, capability operation implementations, and referenced `IntrinsicId` runtime helpers.
  - **Guarantee:** Unreached `Core.*` / `Std.*` functions, schemas, and runtime helpers are omitted from emitted JS and C99 without relying on external JS bundlers. `Core.*` and `Std.*` modules are statically forbidden from having top-level side effects.
- **Per-Module Proof Cache (FP#7 Upgrade):**
  Upgrade `compiler/pkg/taut_driver/src/verify_cli.blood:251–560` and `compiler/pkg/taut_cache/src/tmi.blood` (bump `TMI_VERSION` from `4u32` at L16) so FP#7 caches **per module** rather than whole-project all-or-nothing:
  - Cache key per module = `(module_body_hash, imported_contract_fingerprints, transitive_evidence_tags, solver_version, smt_model_version, verify_opts)`.
  - Editing 1 of 12 modules re-verifies only that module (plus downstream dependents if its public contracts or evidence status changed). `ProvedModulo` is never laundered into `Proved`, and `--ci` still bypasses local `.tmi` reuse.

### 2.5 Language Additions Summary (`SPEC.md` v3.4 Draft — `Decision 1`, `Revisions 2, 3, 8`)
Full formal grammar, typing rules, realm/effect rules, lowering ABI, verification rules, and `taut.contracts.lock` / `taut audit --diff` rules live in [`compiler/SPEC_V3_4_DRAFT.md`](SPEC_V3_4_DRAFT.md). Summary:
- **(A) Capability Operations & `Scope(r)`-Bound Scoped Layers (`Revision 3`):**
  - `pub cap Clock in realm client | server { fn now() -> Instant }` — monomorphic operations only (generic helpers are regular functions built on top); layer values are plain immutable records on `_ctx.caps`.
  - `with_layer(LiveClock, fn() => ...)` binds a child `_ctx` with merged immutable `caps` (never discarding the layer return value).
  - **Scoped layers:** `pub layer LiveDb(scope: Scope(r)) provides { Db } uses { Async, Write } fails DbInitError = { ... }` binds acquisition and teardown directly to `Scope(r)` (`Scope.on_abort`), guaranteeing deterministic LIFO cleanup on `Ok`, `Fail`, `Interrupt`, and `Defect`. Static dependency-order initialization, reverse-order release, compile-time cycle and duplicate-provider rejection.
- **(B) Rank-1 Effect-Row Variables, `sync` Kinding & 3-Bit Specialization (`Revision 2`):**
  - Rank-1 row variables: at most one `uses` row variable (`uses e` or `uses sync e` or `uses { Cap, ..e }`) and one `fails` row variable (`fails x` or `fails { Err, ..x }`) per signature, solved by set difference (no user-level type programming).
  - **Sync-row kinding (`uses sync e`):** Statically forbids `Async` from instantiating `e`. Used by `Option`/`Outcome`/`Array`/`Map` pure/sync combinators and `Sql.transaction`, preserving `SPEC.md` §5.1 explicit `Array.map_seq_async` / `Array.map_par_async` and preventing await-inside-SQLite-transaction bugs.
  - **3-bit JS specialization `(async, has_caps, fallible)`:** Emitted on demand per reached instantiation:
    - `(false, false, false)` (`uses {}`, `fails {}`): **no `_ctx` parameter**, plain sync JS (`0 B` overhead, byte-identical to Phase 5B).
    - `(false, true, *)` (sync capability caller such as `Clock.now`): receives `_ctx` for `_ctx.caps`, **no `async`/`await`**.
    - `(true, *, *)`: `async function(_ctx, ...)` with `_ctx.step` + `_ctx.caps`.
    - `fallible` bit controls whether `_Fail` propagation guards are emitted.
  - **Verification (`transparent` std HOFs):** Std-root HOFs marked `transparent` (user code cannot use `transparent`) are inlined by `vcgen` when the callback is a literal lambda or named total function, preserving `SPEC.md` §4.2.3 L2/L3 soundness.
- **(C) `remote fn` HTTP, Auth, Status & SSE Clauses:** `http GET "/path/{id}"`, `auth Policy | public`, `status { ... }`, streaming `remote fn ... -> Stream(r, a)` over SSE, and real OpenAPI 3.1 emission from route declarations.
- **(D) `app` & Keyed `subscriptions` Declarations (`Taut UI`):** Explicit `pub app Workshop { machine, view, load, perform, subscriptions, route }` replacing brittle function-name checks (`check_module.blood:2320–2335`), emitting `mount(element, flags)` with epoch-guarded keyed `subscriptions`.
- **(E) Sidecar `std/<sha256>/`, `intrinsic fn` Restriction & Compiler-Synthesized `<Type>.schema` (`Revision 8`):** Compiler synthesizes `<Type>.schema : Schema(T, T, T)` automatically for `struct`, `type` (ADT), `opaque type`, and `domain` declarations (reusing `FacadeGen` ingress/egress codecs in `compiler/pkg/taut_js/src/facade.blood:983–1750,2662` and `l1_schema.blood:241–358`), rejecting `Secret(a)` fields at compile time and supporting `@version(n)` wire-compat auditing.

### 2.6 Binary Size Strategy & Measured HEAD Spikes (`Revision 7`, `Decision 3`)
1. **Measured `HEAD` `d999452` baseline (`blood 0.0.25`, macOS arm64, libc-only) [M]:**
   - Baseline `--opt 3 --lto thin`: **`8,384,635 B`** (`7.996 MiB`, **`3,973 B` free** under `8,388,608 B`).
   - Mach-O sections: `__TEXT` `8,273,920 B` (`__text` `7,144,184 B`, `__cstring` `237,269 B`, `__blood_loc` `593,693 B`, `__blood_blame` `278,088 B`, `__const` `17,305 B`, `__stubs` `1,260 B`), `__DATA_CONST` `16,384 B`, `__DATA` `16,384 B`, `__LINKEDIT` `81,920 B`.
   - **Flag & stripping findings (`blood 0.0.25`):** Supports `--opt 0|1|2|3|s|z`, `--lto off|thin|full`, `--symbols` (opt-in). **No** `--strip` flag, **no** flag to drop `__blood_loc`/`__blood_blame`, and **no** per-package opt flags. Running `strip` / `strip -x` / `strip -S` on the release binary saves **`0 B`** (release is already stripped; `strip` cannot remove `__blood_loc`/`__blood_blame`).
   - **Optimization / LTO headroom measurements (all libc-only, pass `check`/`build --js` smoke):**

| Build Flags | Binary Size | Free Under `8.00 MiB` (`8,388,608 B`) | `__text` |
|---|---:|---:|---:|
| `--opt 3 --lto thin` *(Phase 5B baseline)* | `8,384,635 B` | `3,973 B` | `7,144,184 B` |
| `--opt 2 --lto thin` | `8,285,568 B` | `103,040 B` | — |
| `--opt 3 --lto full` | `8,119,568 B` | `269,040 B` | — |
| `--opt s --lto thin` | **`6,684,112 B`** | **`1.63 MiB` (`1,704,496 B`)** | `5,450,304 B` |
| `--opt s --lto full` | **`6,567,344 B`** | **`1.74 MiB` (`1,821,264 B`)** | `5,349,336 B` |
| `--opt z --lto thin` | **`4,862,688 B`** | **`3.36 MiB` (`3,525,920 B`)** | `3,623,784 B` |
| `--opt z --lto full` | **`4,470,576 B`** | **`3.74 MiB` (`3,918,032 B`)** | `3,242,344 B` |

   - **Additional structural savings in 6A:** Externalizing the 4 JS runtime strings saves up to **`76,893 B`** (`100,740 B` including `c_runtime.blood`), and unifying the duplicated builtin dispatchers (`check_call.blood` `263,159 B` / `4,444` lines + `check_expr.blood` `13,741 B` + `emit_expr.blood` `117,320 B` / `1,993` lines + `emit_view.blood` `12,471 B`) shrinks `__text` further.
2. **Through Phase 6.0 (strict `<= 8,388,608 B`):** Keep the Phase 5B `--opt 3 --lto thin` `8.00 MiB` cap (`MAX_BIN_BYTES = 8,388,608 B`) so 6.0 stays compact and regression-free.
3. **After Phase 6A (deliberate measured Phase 6 cap):** Rather than blocking 6B on hitting `512 KiB` free under `8.00 MiB` at `--opt 3`, benchmark `--opt 3` vs `--opt s` / `--opt z` compile latency after 6A dedup + sidecar extraction and set an explicit, justified Phase 6 libc-only cap (e.g., `10–12 MiB` at `--opt 3 --lto thin`, or `<= 8.00 MiB` if `--opt s` meets our `<15 ms` no-op / `<50 ms` edit latency targets) enforced by every `run_phase6*_gate.ts`. Never quietly bump `MAX_BIN_BYTES` without measured data and changelog justification.

---

## 3. Pillar Designs

### P1. Core Data Library (`Core/*.tt`)

**API** (partial operations return `Option`, never trap):
- **`Core.Text` (`Revision 5` — explicit-unit naming preserved from `SPEC.md` §3.3):**
  - *Unit-free operations (preferred):* `is_empty`, `trim`, `trim_start`, `trim_end`, `split`, `split_once`, `lines`, `join`, `contains`, `starts_with`, `ends_with`, `replace_all`, `repeat`, `has_whitespace`, `to_lower_ascii`, `to_upper_ascii`, `scalars`, `from_scalars`, `compare_scalar`.
  - *Explicit-unit operations (zero ambiguous `Text.slice` / `Text.index_of` / `Text.len`):* `utf16_len`, `utf8_byte_len`, `scalar_count`, `compare_utf16`, `slice_utf16(s, start_utf16, end_utf16) -> Option(Text)` (returns `None` if bounds are out-of-range or would split a surrogate pair), `index_of_utf16(s, needle) -> Option(Int)`, `pad_start_scalars(s, target_scalars, pad_scalar) -> Text`.
- **`Core.Int`:** `abs`, `min`, `max`, `clamp`, `parse`, `to_text`, `pow`, `div_euclid`, `rem_euclid`.
- **`Core.Decimal`:** `parse`, `to_text`, `abs`, `min`, `max`, `compare`, plus existing `mul_int`/`mul`/`div`/`rescale`/`from_int`/`neg`.
- **`Core.Option`:** `map`, `and_then`, `with_default`, `to_outcome`, `is_some`, `is_none`, `filter` (all HOFs use `uses sync e fails x`).
- **`Core.Outcome` (Result):** Operates directly on existing `Outcome(a, e)` rather than introducing a duplicate `Result` type: `attempt` (reifies `fails` into `Outcome`), `map`, `map_error`, `and_then`, `recover`, `all` (using `uses sync e fails x`).
- **`Core.Array`:** `filter`, `filter_map`, `flat_map`, `find`, `find_index`, `any`, `index_of`, `first`, `last`, `take`, `drop`, `reverse`, `sort_by` (stable), `zip`, `dedupe_by`, `partition`, `group_by`, `is_permutation_of` (all sync HOFs use `uses sync e fails x`, preserving `SPEC.md` §5.1 explicit `Array.map_seq_async` and `Array.map_par_async` for async callbacks).

**Semantic decisions:**
- **No Unicode casing in `Core.Text`:** `toLowerCase()` tables vary by V8/JSC/ICU version and break cross-engine parity. Full Unicode casing lives in `Std.Intl` gated by `uses { HostIntl }`.
- **`trim`:** Pinned Unicode whitespace code-point table matching ECMAScript `WhiteSpace | LineTerminator`, tested exhaustively on Node, Bun, interpreter, and C99.
- **No ambiguous text indexing:** `slice_utf16` and `index_of_utf16` explicitly name UTF-16 code units, matching `SPEC.md` §3.3's `utf16_len` / `compare_utf16` convention.

**Verification:**

| SMT Status | Operations |
|---|---|
| Full model (`QF_LIA` / `QF_DT`) | `Option`, `Outcome`, `Int` ops (`abs`/`min`/`max`/`clamp`/`div_euclid`), `Array` `len`/`first`/`last`/`take`/`drop` |
| Ground lemmas (instantiated at call sites) | `++` length = sum; `trim`/`slice_utf16`/`filter` length `<=` input; `reverse`/`sort_by` preserve `len` and `sum_by`; `filter(p)` implies `all(p)`; `rem_euclid` range `0 <= r < |d|` |
| Uninterpreted → `Unknown` | `Text` content semantics (`split`, `contains`, `replace_all`, `parse`, ASCII casing) |

Close the `Array.get` element-domain invariant gap in `vcgen.blood`. Every ground lemma carries an explicit TCB id visible in `tautc audit`; until proved via `proof fn`, dependents are marked `ProvedModulo`.

**Lowering (`Revision 6`):**
- **JS:** Native prototype methods captured at module load (immune to monkey-patching/Proxies).
- **C99:** All non-generic P1 operations (`Text`, `Int`, `Decimal`, monomorphic `Array` helpers) wired into `taut_c` in 6B.

---

### P2. Map and Set (`Core.Map`, `Core.Set`)

**Types:** `Map(k, v) where k: Ord`, `Set(k) where k: Ord` — implemented in pure `Core/Map.tt` and `Core/Set.tt` as a persistent weight-balanced binary tree with deterministic sorted iteration.

**Why `Ord`, not `Hash`:** Iteration order is canonical and deterministic across JS, interpreter, and C99; structural equality is canonical; struct and ADT keys work out of the box; zero hash-flooding DoS surface. `Float64`, `Secret`, and functions are already rejected for `Ord` by `compiler/pkg/taut_typecheck/src/traits.blood:155` (`check_trait`). A `HashMap` may be evaluated later only with benchmark evidence.

**API:** `empty`, `from_entries` (last wins), `from_unique_entries` (fails on duplicate keys), `get`, `contains`, `insert`, `remove`, `update`, `size`, `keys`, `values`, `entries`, `fold`, `map_values`, `filter`, `union_with` (all sync HOFs use `uses sync e fails x`); `Set` equivalents; plus region-bound `MapBuilder(r)` for linear-time bulk construction inside a scoped builder.

**SMT model** (attached to opaque `Map`/`Set` types, matching `SPEC.md` §4.3):
- Per `(k, v)` sort: `present: Array K Bool`, `value: Array K V`, `size: Int`. Zero `const-array` axioms (`empty` asserts `¬present[k]` only at ground keys mentioned in the VC).
- Ground facts at each operation: `insert` updates `size' = size + ite(present[k], 0, 1)`; `remove` is symmetric and writes a canonical default value; `size >= 0`; `present[k] => size >= 1`.
- `Map.get` assumes the element invariant (`SPEC.md` §4.2.2). `Map.fold` requires an explicit loop invariant (otherwise `Unknown`).
- Model lemmas carry explicit TCB ids (`ProvedModulo`) until proved inductively against `Core/Map.tt`.

**JS boundary:** `.d.ts` projects `Map(k, v)` as `ReadonlyMap<K, V>`. Ingress uses captured `Map.prototype` intrinsics (defeating Proxies and subclass overrides), enforces `SPEC.md` §5.3 boundary caps, validates every key/value, and rejects structurally duplicate keys. Egress allocates a fresh native `Map`. JSON/wire encoding is a sorted array of `[key, value]` pairs (eliminating `__proto__` / prototype-pollution key hazards).

**C99 (`Revision 6`, `Decision 4`):**
- In **6B**, `taut_c` explicitly refuses `Map` and `Set` by name (`UnsupportedTargetFeature: Core.Map/Core.Set require generic recursive RC (see track 6B-c99)`).
- In parallel track **`6B-c99`**, add generic struct/ADT monomorphization, recursive Perceus RC, and **iterative drop** (preventing stack overflow on deep persistent trees) so the exact same `Core/Map.tt` / `Core/Set.tt` source compiles natively to C99 and passes ASan/UBSan on 1M-entry trees.

---

### P3. Platform Services (`Std.*` + `Core.Time`, `Core.Bytes`)

| Module | Surface | Production Layer | Simulation Layer (`--sim`) |
|---|---|---|---|
| `Std.Clock` | `cap Clock { fn now() -> Instant, fn monotonic() -> MonoTime }`; pure `Duration`, ISO-8601 UTC in `Core.Time` | `Date.now` / `performance.now` | Virtual `S.t` clock |
| `Std.Random` | `cap Random { fn bytes(n: Int) -> Bytes, fn int_range(lo: Int, hi: Int) -> Int, ... }`; `Uuid.v4`/`v7` | Always CSPRNG (`crypto.getRandomValues`) | Seeded `xoshiro128**` |
| `Std.Config` | `load(schema)` accumulating **all** errors; `Secret` fields | Env / Cloudflare Workers `env` bindings | Literal test record |
| `Std.Log` | `cap Log`: `info(message: StaticText, fields: Array(LogField))` etc. | JSON lines or OTLP | Deterministic in-memory sink |
| `Std.Trace` | `cap Trace`: `span(name: StaticText, attrs, body)`, span links, W3C `traceparent` | OTLP/HTTP JSON | Deterministic trace/span IDs |
| `Std.Metrics` | `cap Metrics`: counter, gauge, histogram with bounded label cardinality | OTLP | In-memory collector |
| `Std.Crypto` | SHA-256, HMAC-SHA256, base64url, `equal_constant_time`, JWT HS256/RS256, cached JWKS | WebCrypto (`crypto.subtle`) | Deterministic seeded keys |

**Safety & context rules:**
- Single `Random` capability backed by CSPRNG in production (eliminates weak-PRNG footguns).
- `LogField` / `TraceAttr` have no constructor accepting `Secret(a)`: passing a secret to logging or tracing is a **compile-time type error**. Error/defect formatting always redacts to `Secret(<redacted>)`.
- JWT verification requires an explicit algorithm allow-list (never trusting the JWT header's `alg`), and checks `exp`, `nbf`, `aud`, `iss` against `Std.Clock`.
- Active trace context rides on immutable `_ctx` and propagates automatically to child fibers (`Scope.spawn`) and `Sql.after_commit` callbacks.
- Telemetry exporter failures or full export buffers drop telemetry and increment a drop counter; they **never** fail business requests.

---

### P4. HTTP & Typed Remote Routes (`Std.Http` + `remote fn`)

**Typed routes extend `remote fn`** in `realm shared` modules (formalized in `SPEC_V3_4_DRAFT.md` §C). One declaration drives the server router, client RPC stub, and OpenAPI 3.1 document:
```taut
pub remote fn get_poll(id: PollId) -> PollDetail
  fails  { PollNotFound, Unauthorized }
  http   GET "/api/facilitator/polls/{id}"
  auth   Facilitator
  status { PollNotFound: 404, Unauthorized: 401 }
```
- **Compile-time invariants:** Every `{param}` in the route template names a function parameter with a path codec; remaining `GET`/`HEAD`/`DELETE` parameters bind from query string while `POST`/`PUT`/`PATCH` bind from a validated JSON body (using `<Type>.schema` where available); every declared `fails` error variant maps to an explicit HTTP status; duplicate or ambiguous routes are compile errors; `GET`/`HEAD` implementations statically forbid `Write`.
- **Mandatory auth declaration:** `auth Facilitator` names a server verifier (`Http.Request -> Facilitator uses ... fails Unauthorized`) whose returned principal is passed as an explicit first parameter to the server implementation. Unauthenticated routes must explicitly declare `auth public`. Any change to `http`, `auth`, or `status` flags `RemoteSurfaceChanged` (and `public` widening flags `TrustIncreased`) in `taut audit --diff`.
- **Escape-hatch router:** `Std.Http.route(method, StaticText, handler)` handles non-RPC endpoints (webhooks, static assets, proxies) while preserving `StaticText` path safety.
- **Fetch-standard hosting:** `Http.serve(routes, layer)` exports standard Fetch `fetch(request, env, ctx)` with thin adapters for Bun, Node, Cloudflare Workers, and Cloudflare Durable Objects.
- **Safe-by-default HTTP runtime:** Automatic `404`, `405` (with `Allow`), `413` (body cap), `415` (content type), `422` (schema decode errors), `HEAD`/`OPTIONS`, and opaque `500` with trace ID on defects. Cookies default to `HttpOnly; Secure; SameSite=Lax; Path=/` with header-injection rejection. Unsafe methods using cookie auth require matching `Origin` (CSRF guard). CORS is opt-in per route group; `credentials: true` with wildcard `*` origin is a compile error. Client disconnect cancels the request `Scope(r)`. Bounded body size and header timeouts.
- **Client & OpenAPI:** `Http.request` supports typed `<Type>.schema` decode, timeouts, and `Schedule.retry` gated by `NonIdempotent`. `_taut_rpc.mjs` stays the transport core. `dump_openapi_json` (`compiler/pkg/taut_typecheck/src/l1_schema.blood:94`) is rewritten from route declarations.
- **SMT / C99 / Size:** Handlers are effectful (pure decision cores hold L3 proofs); C99 refuses `Std.Http` with `UnsupportedTargetFeature`; `0 B` emitted for non-HTTP projects.

---

### P5. SQL & Mode-Safe Composed Queries (`Std.Sql` — `Revision 4`)

**Phantom access-mode typing (`Revision 4`):**
To guarantee that `Write`-free read queries stay sound even after dynamic composition (`Sql.concat`, `Sql.when`), `Sql` is phantom-typed by access mode (`SqlRead` vs `SqlWrite`):
```taut
pub type SqlRead  = | SqlRead
pub type SqlWrite = | SqlWrite
pub opaque type Sql(mode)

pub fn read(sql: StaticText, params: Array(SqlParam)) -> Sql(SqlRead)
pub fn write(sql: StaticText, params: Array(SqlParam)) -> Sql(SqlWrite)
pub fn concat(parts: Array(Sql(m))) -> Sql(m)
pub fn when(cond: Bool, piece: Sql(m)) -> Sql(m)
pub fn as_write(q: Sql(SqlRead)) -> Sql(SqlWrite)

pub fn all(q: Sql(SqlRead), row: Schema(a, rd, re)) -> Array(a) uses { Db } fails SqlError
pub fn maybe_one(q: Sql(SqlRead), row: Schema(a, rd, re)) -> Option(a) uses { Db } fails SqlError
pub fn one(q: Sql(SqlRead), row: Schema(a, rd, re)) -> a uses { Db } fails SqlError
pub fn execute(q: Sql(SqlWrite)) -> Int uses { Db, Write } fails SqlError
pub fn all_writing(q: Sql(SqlWrite), row: Schema(a, rd, re)) -> Array(a) uses { Db, Write } fails SqlError
pub fn transaction(body: fn(Tx(r)) -> a uses sync e fails x) -> a uses { Db, Write, ..e } fails { SqlError, ..x }
pub fn after_commit(tx: Tx(r), f: fn() -> Unit uses e) -> Unit
```
- **Creation-time allow-list validation (`Revision 4`):** Extend `compiler/pkg/taut_typecheck/src/l1_trust.blood:458` (`validate_sink_literal`) with a strict SQL lexer/validator invoked at `Sql.read("...", ...)` creation time:
  - For standalone `Sql.read` statements, allow-list strictly `SELECT`, `VALUES`, `EXPLAIN`, and read-only `WITH ... SELECT`.
  - Ban all DML/DDL/admin keywords (`INSERT`, `UPDATE`, `DELETE`, `REPLACE`, `CREATE`, `DROP`, `ALTER`, `PRAGMA`, `ATTACH`, `DETACH`, `VACUUM`, `REINDEX`, `BEGIN`, `COMMIT`, `ROLLBACK`, `SAVEPOINT`) and ban **any unquoted semicolon `;`** (preventing multi-statement smuggling) in **every** `Sql.read` fragment (including fragments composed via `Sql.concat`/`Sql.when`).
  - Because every `Sql(SqlRead)` fragment is validated against this closed allow-list/ban-list at creation time and `Sql.concat`/`Sql.when` cannot upgrade or smuggle `SqlWrite` fragments into `Sql(SqlRead)`, composed queries remain soundly read-only! `RETURNING` queries require `Sql.write(...)` and `all_writing` (`uses { Db, Write }`).
  - `IN` lists bind a single JSON array parameter (`IN (SELECT value FROM json_each(?))`); identifiers are never dynamic.
- **Lossless row decoding:** Rows decode by column name via `Schema(a, rd, re)` (benefiting directly from `<Type>.schema`). Missing columns, type mismatches, or integers outside `Int` 53-bit range return `SqlError.Decode`, never silent precision loss.
- **Synchronous transactions (`Revision 2` + `Decision 5`):** `Sql.transaction` uses **`uses sync e`** (statically forbidding `Async`), matching synchronous `bun:sqlite`, `node:sqlite`, and Cloudflare Durable Object SQLite drivers and eliminating await-inside-transaction bugs. `Tx(r)` is region-bound and cannot escape. Any `Fail` or `Defect` rolls back; nested calls map to SQLite `SAVEPOINT`s.
- **`after_commit`:** Callbacks execute in FIFO order exactly once after commit succeeds, are dropped on rollback, and promote to parent transaction on nested savepoints. Callback failures are logged and cannot alter the committed result. *(Explicit stated limit: a process crash between commit and callback loses the notification; live streams recover via initial snapshots, and durable delivery requires an outbox.)*
- **Migrations:** Ordered `StaticText` list with SHA-256 content hashes; each runs inside a transaction; tampered or missing applied migrations refuse startup.
- **Testing & Simulation:** `Sql.memory()` runs real SQLite `:memory:` with identical migrations. Under `--sim`, every statement or transaction records a database-keyed read/write step for DPOR (coarse, may explore extra schedules, never misses a conflict). C99 refuses `Std.Sql` by name (`UnsupportedTargetFeature`).

---

### P6. Streams, Channels, Keyed Feeds & SSE (`Std.Stream`)

**Types:** Pull-based `Stream(r, a)` bound to `Scope(r)`; `Channel(r, a)`; `PubSub(r, a)`; `KeyedFeed(r, k, a)`.

**API:** `Stream.{next, map, filter, take_until, merge, batch_window, from_channel, each}`; `Channel.bounded(scope, capacity, Suspend | DropOldest | DropNewest | Fail)`; `PubSub.{publish, subscribe}`; `KeyedFeed.{subscribe, publish, end}`; `Feed.snapshot_then_changes(subscribe, load)`. **No unbounded channel/buffer constructor exists.**

**Semantics:**
- `Stream.next` returns `Option.None` on clean completion. Closing `Scope(r)` wakes blocked waiters, runs finalizers, and unsubscribes deterministically.
- `batch_window(ms, max)` flushes on whichever trigger fires first, plus a final flush on end.
- `KeyedFeed` starts a single producer on first subscriber (`0 -> 1`) and tears it down on last unsubscribe (`1 -> 0`); one subscriber's failure cannot disrupt others.
- `Feed.snapshot_then_changes` subscribes **before** executing the initial snapshot load so updates cannot fall into the subscribe/read gap.

**SSE:** A `remote fn` returning `Stream(r, a)` binds to `GET` with `Content-Type: text/event-stream`, schema-encoded JSON `data:` frames, event `id:`, and 25 s keep-alive comments. Auth failure returns a normal HTTP error before opening the stream. Client stubs use `fetch` (supporting `Authorization` headers, unlike browser `EventSource`) with jittered exponential backoff reconnect.

**Simulation & DPOR:** Channel, PubSub, and KeyedFeed operations internally emit `Scope.step_read` / `Scope.step_write` keyed by object ID, making publish/subscribe races, cancellation during `next`, and last-unsubscribe vs. first-subscribe races directly discoverable and shrinkable by `tautc test --sim --dpor`. Extend `sim_runtime` with blocked-task tracking so lost wakeups surface immediately as shrunk deadlock counterexamples.

---

### P7. Taut UI (`Std.Ui` + `app` + `subscriptions`)

**Declarative `app` construct** (formalized in `SPEC_V3_4_DRAFT.md` §D) replaces hand-written `createTautController` glue:
```taut
pub app Workshop {
  machine: Room,
  view: room_view,
  load: load,
  perform: perform,
  subscriptions: subscriptions,
  route: Route.codec,
}
```
Emits `mount(element, flags)`. Static `load` (`!Write`, `!NonIdempotent`, outward `fails {}`) and `perform` (outward `fails {}`) checks move from brittle function-name matching (`compiler/pkg/taut_typecheck/src/check_module.blood:2320–2335`) to the roles declared in `app`.

- **Keyed `subscriptions`:** `subscriptions(state) -> Array(Sub(msg))`, keyed identically to `needs`. Key removal cancels the associated `Scope(r)`; late messages from retired epochs are dropped. Built-in sources: remote SSE stream, interval timer, page visibility, online/offline, storage events. Snapshots with `revision <= last_revision` are ignored.
- **Routing:** User-defined `Route` ADT with `parse`/`print` codec (round-trip property tested), typed links, back/forward history, scroll/focus restoration, and pure route guards.
- **Forms:** `Field(a)` tracks raw text, touched flag, and `Outcome(a, err)`; helpers bind labels, `aria-invalid`, error text, and pending state while preserving input caret and IME composition.
- **Typed styles:** Raw string `style` attributes stay banned. Add `Style.vars([("--pct", Css.percent(n))])` over a closed CSS value ADT (covering poll bar charts and word clouds without CSS injection).
- **SVG & HTML additions:** Extend the closed table in `compiler/pkg/taut_typecheck/src/check_view.blood:39–124` with `progress`, `meter`, `time` and a closed SVG subset (`svg`, `g`, `path`, `rect`, `circle`, `line`, `text`, `title`) with typed attributes; ban `foreignObject`, `<script>`, and external SVG hrefs.
- **Runtime size & tooling:** Router, forms, and SSE stream client ship as separate optional sidecar runtime modules (0 B when unused); base UI runtime keeps its `<= 4,736 B` gz cap. Provide a thin Vite plugin talking to the `tautc` daemon (source maps + state-preserving HMR when machine state type is unchanged) and `tautc init fullstack`. Do not build a custom bundler.
- **Proofs:** `update` remains a pure L3 function; illegal state transitions remain Z3-provable.

---

## 4. Delivery Roadmap, Living Harness & Exit Gates

Sizes are relative (`S < M < L < XL`). No calendar dates are invented without measured velocity.

```text
6.0 ──▶ 6A ──▶ 6B ──────────┬──▶ 6H (Full Workshop + Fair Comparison)
         │      └─▶ 6B-c99  │
         └──▶ 6C ──▶ 6D ──▶ 6E ──▶ 6G ──┘
               └──────▶ 6F ─────────────┘
```

| Phase | Scope | Size | Living `examples/workshop/` Milestone (`Revision 8`) | Main Risk |
|---|---|---|---|---|
| **6.0 Truth & headroom** | §1.1 hollow-surface fixes, `Core.*` diagnostics, `spec --json` refresh, binary headroom spikes, `PHASE6_PLAN.md`, `SPEC_V3_4_DRAFT.md` | M | Pin upstream SHA & recount exact endpoint/use-case inventory | Blood table-stripping limits |
| **6A Foundation** | `intrinsics.blood` registry, hash-pinned `std/<sha256>/` sidecar, multi-root resolver, shared `TypeEnv` `DefId` reachability, cap ops + `Scope(r)` scoped layers, rank-1 effect rows (`sync` kinding + 3-bit specialization + `transparent` VC inlining), per-module FP#7 proof cache, `<Type>.schema` core derivation | XL | — (foundational compiler infrastructure) | Effect-row inference; `check_call.blood` refactor |
| **6B Core data** | P1 (`Core.{Text,Int,Decimal,Option,Outcome,Array}` with explicit-unit `Text` naming + non-generic P1 in `taut_c`), P2 (`Core.{Map,Set}` in JS/interp/SMT; named C99 refusal) | L | **Milestone 1:** Workshop domain types, `<Type>.schema`, poll/response state transitions, and L3 proofs (verified clean) | SMT lemma soundness |
| **6B-c99 (Parallel)** | `taut_c` generic struct/ADT monomorphization, recursive Perceus RC, iterative drop, native `Core.{Map,Set}` C99 parity (`Revision 6`, `Decision 4`) | L | Run Workshop pure domain suite on C99 under ASan/UBSan | C99 ownership & iterative drop |
| **6C Services** | P3 (`Clock`, `Random`, `Config`, `Log`, `Trace`, `Metrics`, `Crypto`/JWT/JWKS) | L | Auth token/JWT verification, config loading, deterministic telemetry | `_ctx` trace propagation |
| **6F SQL** | P5 (phantom `Sql(SqlRead)`/`Sql(SqlWrite)`, creation-time read allow-list validator, sync `Sql.transaction` + `after_commit`, migrations, Bun/Node/DO SQLite drivers) | L | **Milestone 2 (6C+6F):** `WorkshopRoom` ~26 use cases backed by real SQLite `:memory:` + migrations + deterministic tests | Driver edge differences |
| **6D Streams** | P6 without SSE (`Stream`, bounded `Channel`, `PubSub`, `KeyedFeed`, `Feed.snapshot_then_changes`, DPOR internal step hooks + deadlock detection) | L | Live room feed & snapshot-then-changes verified under `--sim --dpor` | Lost wakeups; DPOR state growth |
| **6E HTTP & SSE** | P4 (`remote fn` `http`/`auth`/`status`/SSE, `<Type>.schema` HTTP codecs, OpenAPI 3.1, safe defaults, Fetch/Bun/Node/Workers/DO adapters) | L | **Milestone 3 (6D+6E):** Live HTTP endpoints + 3 SSE streams + presenter-token & facilitator auth end-to-end | Security defaults; Node stream edges |
| **6G UI** | P7 (`app`, keyed `subscriptions`, routing, forms, typed `Style.vars`, closed SVG + `progress`/`meter`/`time`, Vite plugin, `tautc init fullstack`) | L | **Milestone 4:** Dashboard, participant, and presenter UIs wired to live SSE streams | Base UI runtime `<= 4,736 B` gz cap |
| **6H Full Port & Evaluation** | Complete all 31 endpoints + 3 SSE streams + ~26 use cases + head-to-head benchmark & defect-injection evaluation (`Decision 5`: private/local only) | M–L | **Milestone 5:** 100% shared black-box suite parity + reproducible comparison report | Fairness & methodology rigor |

### Common Exit Gate (Every Phase 6.x)
Every phase adds `compiler/tests/diff_phase6x.ts` and `compiler/tests/run_phase6x_gate.ts`. Mandatory invariants:
- All earlier Phase 1–5B + 6.x gates green.
- `blood check --all-errors`, `blood test`, `blood test --asan`, `blood test --ubsan` pass with zero errors.
- Libc-only release binary (`blood build --release --opt 3 --lto thin taut_driver.main`) within the active phase binary cap (`<= 8,388,608 B` in 6.0; measured Phase 6 cap from 6A onward).
- 100% Bun (JSC) and Node (V8) differential parity; `uses {}` pure JS output byte-identical on Phase 1–5B pure corpus.
- Every unsupported C99 feature explicitly refused by name (`UnsupportedTargetFeature`).
- Zero `.blood/` artifacts staged; any Blood compiler quirks logged in `BLOOD_ISSUES.md`.

### Phase-Specific Exit Gates
- **6.0:** Automated enumeration confirms **zero** callable symbols in `taut_typecheck` lack either working lowering or an explicit named refusal. All 7 confirmed hollow JS surfaces (`Json.decode_string`, `Decimal.decimal_string_schema`, `Sql.query`, `Html.trusted`, `Shell.arg`, `Debug.show`, and `with_layer`) are fixed or fail-closed with zero runtime `ReferenceError`; `Core.*` unknown-member diagnostics name the module/function; `tautc spec --json` is current; `--opt 3 --lto thin` binary stays `<= 8,388,608 B` with all headroom spikes measured and recorded (§2.6).
- **6A:** Registry dispatch produces byte-identical JS, C99, and SMT over the full existing corpus. Tampered `std/<sha256>/` files fail with `StdlibIntegrityError`. Shared `TypeEnv` `DefId` reachability emits only the reachable closure of std functions, schemas, and runtime helpers. Scoped and unscoped layers swap behavior, nest, restore, and run `Scope(r)` cleanup on `Fail`/`Interrupt`/`Defect`. Effect-row negatives rejected (hidden `Write`, `Async` passed to `uses sync e`, escaped `Scope(r)`). Per-module FP#7 cache re-verifies only edited modules + changed-contract dependents in a 12-module project. `<Type>.schema` round-trips structs/ADTs/opaque/domains and rejects `Secret(a)`. Measured Phase 6 libc-only binary cap recorded and frozen for 6B–6H.
- **6B:** Every P1 op passes interpreter / Bun / Node / `--runtime-check-specs` / C99 with exhaustive small-domain + `>= 100k` property tests. `Core.Text` uses explicit-unit names (`slice_utf16`, `index_of_utf16`, `pad_start_scalars`). `Core.Map`/`Core.Set` verified against a sorted-array model (JS + interp) including hostile `Map`/Proxy/subclass ingress tests; `taut_c` refuses `Map`/`Set` cleanly by name. **Anti-gaming:** at least one false lemma/claim per modelled operation returns `Refuted` or `Unknown`, never `Proved`. `examples/workshop/` Milestone 1 L3 proofs verify clean.
- **6B-c99:** Generic structs/ADTs + recursive Perceus RC + iterative drop compile `Core/Map.tt` and `Core/Set.tt` natively; 1M-entry tree build + deep drop pass ASan and UBSan with zero leaks or stack overflow; differential parity matches interpreter/Bun/Node.
- **6C:** Same seed produces byte-identical logs, traces, and UUIDs. Secret canary appears in zero logs, traces, errors, or emitted files. JWT negatives rejected (`alg: none`, RS/HS confusion, expired, wrong `aud`/`iss`, rotated key); RFC test vectors pass.
- **6D:** Seeded concurrency bugs (read-before-subscribe, missed unsubscribe, unbounded growth, lost wakeup) are discovered and shrunk by `--sim --dpor`; fixed versions pass. 10k subscribe/cancel cycles leave zero leaked tasks.
- **6E:** Single black-box HTTP/SSE suite passes on Bun, Node, and local Workers; covers 404/405/413/415/422/500, cookie flags, CSRF `Origin`, CORS rules, oversized/slow bodies, disconnect cancellation, and live SSE auth + reconnect. OpenAPI 3.1 matches live routes. Fuzzed requests produce zero unhandled exceptions.
- **6F:** Single SQL conformance suite passes across Bun, Node, and Durable Object drivers. Compile-time negative suite confirms `Sql.read` rejects DML, `PRAGMA`, `ATTACH`, `VACUUM`, `WITH ... DELETE`, and unquoted `;` even across `Sql.concat`/`Sql.when`. Fault injection at every statement leaves atomic commit or rollback, with `after_commit` firing iff committed. Tampered migrations refuse startup. **Integration checkpoint (6C+6E+6F):** Workshop presenter-token flow (create, list, revoke, verify) + `WorkshopRoom` Milestone 2/3 running end-to-end.
- **6G:** Real-browser runs (Chromium, Firefox, WebKit) verify IME composition, caret stability, focus restoration, back/forward routing, SSE reconnect, and HMR. Automated a11y checks pass. *Target* optional-module gz budgets: router `<= 1.5 KB`, forms `<= 1 KB`, SSE client `<= 2 KB` (`0 B` when unused); base UI runtime `<= 4,736 B` gz.
- **6H (Workshop Head-to-Head):**
  - **Port scope:** All 31 HTTP endpoints (facilitator 23, participant 3, results 1, deck 4 — recounted against upstream `Api.ts` at `cb92574cd03a7605c05388e777ee29f29ee77714` in 6.0) + 3 SSE streams; ~26 `WorkshopRoom` use cases; join-code versions; hidden/revealed results; JWT cookie, Cloudflare Access, and presenter-token auth; live feeds; dashboard/participant/presenter UIs; telemetry; Bun/Node + Durable Object hosting.
  - **L3 proofs:** At most one active poll after any transition; responses accepted only for the active poll; polls with responses cannot be edited; reorder is a permutation; hidden results never include vote counts; revision strictly increases per committed mutation.
  - **Fair comparison protocol:** (1) Re-express upstream HTTP/SSE behavior tests as an unchanged black-box `fetch` suite and verify 100% pass on upstream first, then Taut. (2) Identical host, SQLite DB, dataset, runtime, and load generator reporting raw p50/p95/p99, throughput, SSE fan-out latency, and RSS memory across repetitions. (3) Source LOC by category (domain, server, UI, tests), client JS gz per route, cold start, typecheck, and test times. (4) Identical seeded semantic defects injected into both apps, recording detection mechanism (type, proof, DPOR sim, test) and time-to-detect. (5) Full disclosure of every loss, `foreign` dependency, and exclusion (Slidev addon, slides, Alchemy deploy, hosted dashboards).
  - **Gate:** 100% of shared black-box suite, all listed L3 proofs `Proved` or honestly `ProvedModulo` with TCB ids, zero unsafe escape hatches, single-command reproducibility. Performance is reported honestly, not gated on beating Effect.

---

## 5. Approved Decisions & Risk Register

### 5.1 Approved Decisions

| # | Decision | Resolution |
|---|---|---|
| **1** | Amend frozen `SPEC.md` to v3.4? | **Approved.** Formalized in [`compiler/SPEC_V3_4_DRAFT.md`](SPEC_V3_4_DRAFT.md); ratified before 6A starts. Frozen `SPEC.md` v3.3 remains untouched until ratification. |
| **2** | Stdlib distribution model? | **Approved: Hash-pinned sidecar `std/<sha256>/`.** `tautc` embeds only the 32-byte SHA-256 root hash; any tampering fails with `StdlibIntegrityError`. |
| **3** | Binary size cap (`8.00 MiB`)? | **Approved: Measured Phase 6 cap.** Hold `<= 8,388,608 B` through 6.0 while running headroom spikes; after 6A dedup + sidecar extraction, set a deliberate measured libc-only cap (expected `10–12 MiB`) instead of gating 6B on 512 KiB under 8 MiB. |
| **4** | C99 generics & `Map`/`Set` timeline? | **Approved: Parallel `6B-c99` track.** Wire non-generic P1 ops into `taut_c` in 6B, explicitly refuse `Map`/`Set` by name in 6B, and deliver C99 generic monomorphization + recursive Perceus RC + iterative drop in parallel `6B-c99`. |
| **5** | Workshop port licensing & visibility? | **Approved: Private/local evaluation only.** Upstream `effect-days-2026-workshop` has no license file; `examples/workshop/` remains private/local until upstream author permission is granted. |

**Additional settled design choices:**
- Synchronous SQLite transactions (`uses sync e`) for `Std.Sql`; async Postgres (if added later) uses a separate async capability.
- `Core.Map` / `Core.Set` keyed strictly by `Ord` (revisit `HashMap` only with benchmark evidence).
- Keep the audited React 19 adapter (a custom DOM renderer is a separate project).
- Ship Cloudflare Workers + Durable Objects adapters in the first release alongside Bun and Node.
- Commit untracked `VISION.md` before any gate cites it.

### 5.2 Key Risks & Mitigations

| Risk | Mitigation |
|---|---|
| Intrinsic registry refactor shifts existing codegen | Group-by-group migration (`Text`, `Int`, `Decimal`, `Array`, effects) gated on byte-identical JS/C99/SMT output. |
| Effect-row variables creep into type-level programming | Strictly rank-1, at most 1 `uses` row var + 1 `fails` row var per signature, `uses sync e` kinding, set-difference solving only. |
| New SMT collection/text lemmas are unsound | Explicit TCB ids, `ProvedModulo` tainting (zero check erasure), mandatory false-lemma negative suite, Reference Interpreter witness replay. |
| C99 generic RC stalls core stdlib delivery | Decoupled into parallel `6B-c99` track with explicit named refusal in `6B`. |
| DPOR state explosion from library steps | Per-object conflict keys + honest `Bounded(n)` reporting + deadlock detection on blocked tasks. |
| Host driver divergence (Bun/Node/Workers/DO) | Single shared conformance suite per capability run against every supported driver. |
| Stdlib bloat without ergonomics | Living `examples/workshop/` harness exercises every pillar immediately; every public stdlib API requires docs, example, differential parity tests, and size accounting. |

---

## 6. Critical Compiler Files (Verified at `d999452`)

- **Syntax & AST:** `compiler/pkg/taut_syntax/src/ast.blood` (`CapDecl` L388, `FnDecl` L398, `ViewDecl` L419, `MachineDecl` L482, `LayerDecl` L501), `compiler/pkg/taut_syntax/src/parser.blood` (`p_parse_fails_clause` L596, `p_parse_uses_clause` L630, `LayerDecl` L1244, `CapDecl` L1342)
- **Core & Resolver:** `compiler/pkg/taut_core/src/resolver.blood` (`resolve_files` L523, `resolve_project` L989), `compiler/pkg/taut_core/src/module_graph.blood`, new `compiler/pkg/taut_core/src/intrinsics.blood`
- **Typecheck & Schemas:** `compiler/pkg/taut_typecheck/src/{types,env,check_call,check_expr,check_decls,check_module,check_view,l1_schema,l1_trust,traits}.blood` (`DefId` `types.blood:16`; `TypeEnv` `env.blood:313`, `CapInfo` `env.blood:173`, builtin caps `env.blood:505–532`; `check_builtin_call` `check_call.blood:1511`; `Core.*` allow-list `check_decls.blood:1291–1315`; `load`/`perform` name checks `check_module.blood:2320–2335`; HTML table `check_view.blood:39–124`; `dump_openapi_json` `l1_schema.blood:94`; `validate_sink_literal` `l1_trust.blood:458`; `check_trait` `traits.blood:155`)
- **JS Backend & Facades:** `compiler/pkg/taut_js/src/{emit_expr,emit_module,facade,runtime,async_runtime,sim_runtime,ui_runtime}.blood` (`with_layer` `emit_expr.blood:12150–12200`; `emit_builtin_call` `emit_expr.blood:13521`; `LayerDecl` emit `emit_module.blood:1884–1947`; `build_js_*` `emit_module.blood:2290–2455`; `FacadeGen` `facade.blood:27`, ingress/egress codecs `983–1750,2662`; `createRemoteHandler` `ui_runtime.blood:27`)
- **C99 & Interpreter:** `compiler/pkg/taut_c/src/{c_types,c_emit}.blood` (`ensure_c_type` `c_types.blood:442–544`; `emit_call_expr` `c_emit.blood:1299–1423`, `emit_core_modules_c` L1698), `compiler/pkg/taut_interp/src/{builtins,eval,core_ir}.blood` (`call_builtin` `builtins.blood:541`, `CoreModule` `core_ir.blood:138`)
- **Verify, Audit, Cache, LSP, Driver:** `compiler/pkg/taut_verify/src/{vcgen,vir,lockfile,audit_diff}.blood` (`sym_exec_call_builtin` `vcgen.blood:3065`; `BlockReason` `audit_diff.blood:14–39`; `build_module_lock` `lockfile.blood:951`), `compiler/pkg/taut_cache/src/{tmi,incremental}.blood` (`TMI_VERSION` `tmi.blood:16`; `ensure_*_runtime_fresh` `incremental.blood:405–570`), `compiler/pkg/taut_lsp/src/lsp_server.blood` (`builtin_members_for` L1453), `compiler/pkg/taut_driver/src/{verify_cli,manifest,spec_json}.blood` (`verify_with_fp7_cache` `verify_cli.blood:518–560`; `spec_json` `spec_json.blood:3–7`)
- **New Surfaces:** `std/<sha256>/{manifest.json,Core/*.tt,Std/*.tt,runtime/*.mjs,tmi/*.tmi}`, `compiler/tests/{diff,run}_phase6*.ts`, `examples/workshop/` (private/local)
- **Frozen (Never Modified):** `SPEC.md` (until v3.4 ratification), `phase0/0a-kernel/`, `phase0/0b-verify/`, `phase0/0c-js-bench/`
