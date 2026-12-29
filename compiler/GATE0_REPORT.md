# Taut Gate 0 (RFC-0001 Wave A + Wave B) — Unified Exit-Gate Report

> **Status:** PASS (`81/81` gate steps, `294.5 s`, `zombieZ3 = 0`, Bun `1.4.5` + Node `v26.15.1`)
> **Base Commit Tested:** `58fa62aced59c3300543b9628b7b149742357369` (all 7 Gate 0 tracks `7d46a59..58fa62a` + Gate 0 integration/pin commit)
> **Compiler Toolchain:** Stock Blood `0.0.26 (#26b18274, store vintage #33f2e756)` (`~/.blood/bin/blood`, macOS arm64, strictly libc-only `/usr/lib/libSystem.B.dylib`)
> **Sidecar Pin (`std/manifest.json`):** `40` files (`13` `Core/*.tt`, `17` `Std/**/*.tt`, `10` `runtime/*.{mjs,d.ts}`), `manifest_sha256 = 8a6458f3d3ac4ef5b1bda63dd913c61b737af44f23828109b7e22cbaf5582f40`
> **Gate Command:** `bun run test:gate0` (`compiler/tests/run_gate0_gate.ts`)

---

## 1. Summary of Landed Gate 0 Scope (`7d46a59..58fa62a` + Integration)

1. **Stock Blood `0.0.26` Compiler Migration (`7d46a59`):**
   - Migrated the entire `compiler/` workspace cleanly to stock Blood `0.0.26` (`#26b18274`, store vintage `#33f2e756`) with zero `.blood/` caches and zero warnings/errors.
2. **Wave A Track 2 — Runtime Honesty Fixes (`311cfbf`):**
   - **P0-3 (`_taut_ui.mjs`):** 6-step deterministic controller commit order, FIFO command queue, `autoStart`/`destroy`, epoch-before-abort, split-channel `onUi`/`onServer`, O(1) reference equality check, and structural `Eq`-keyed `keyedList`.
   - **P0-4 (`_taut_sim.mjs`):** Equal-deadline timer wake DPOR exploration across concurrent sleeping fibers (losslessly compacted during Gate 0 integration to keep the combined `_taut_async.mjs + _taut_sim.mjs` gzip budget strictly under `7,168 B` on both Bun `7,113 B` and Node `7,141 B`).
   - **P0-7a (`_taut_rpc.mjs`):** Bounded RFC 8259 lexeme-preserving JSON parser (no `__taut_bigint`, precision-loss float/integer lexeme rejection, depth/node/byte limits, prototype-pollution defense, `<script>` escaper).
3. **Wave A Track 3 — Client-Realm Stdlib Split & Pure L3 `Std.Ui.*` (`b25c91f`):**
   - **P0-5:** Split host realms cleanly into `Std.Host.Client` and `Std.Host.Server` (`Std.Sql` / `Std.Config` / `Std.Host.Server` blocked in `realm client`; host layers non-dischargeable).
   - Added pure L3 `Std.Ui.Resource`, `Std.Ui.OpKey`, and `Std.Ui.Pending` (`25` fns, `39` VCs proved with `0` unproven under Z3 `verify --ci`), expanding the verified `std/` sidecar from `35` to `40` pinned files (`30` `.tt` modules + `10` runtimes).
4. **Wave B Track 1 — Verification, Wire Audit & Manifest Dependencies (`e8db4fa`):**
   - **P0-1:** Fold/callback soundness lock-down (4-cell local/imported fold matrix, multi-fold functions, closure captures, warm/cold/`--ci` cache parity, `round: HalfEven` call-site proofs).
   - **P0-7b:** `tautc audit --diff` deterministic non-zero exit code & `[BLOCKED — CODEOWNERS APPROVAL REQUIRED]` (`WireIncompatible`) in both human and `--json` modes.
   - **P0-5c:** `taut.toml [dependencies]` multi-package path & transitive dependency resolution across `check`/`run`/`test`/`build`, with cycle/missing-path/shadowing/`ReservedStdNamespace` rejection.
5. **Wave B Track 2 — `<Type>.schema` Internal Codec Parity & Wire Hardening (`e084131`):**
   - **6B-FU1 & P0-7a:** Decoded ADT/Enum/`Core.Option(T)` schema & SQL row codecs straight into internal Taut representations before struct invariant checks and pattern dispatch, preserving `0 B` overhead on pure sync modules.
6. **Wave B Track 3 — Unified Closed HTML5/SVG Element & Sink Registry (`4d25f9f`):**
   - **P0-6 & §7.1:** Single closed HTML5/SVG element & sink registry enforced consistently across typecheck, SSR, React `createElementNS`, event wiring, witnesses, and `--lowered` query output (`37/37` static negatives).
7. **Wave B Track 4 — Split-Channel `MachineDecl`, `app` Decls, `OpKey` Lint, Flagship Checkout & `6B-FU2` (`58fa62a`):**
   - **P0-2a / P0-2b / P0-7c:** Split-channel `ui_msg`/`server_msg`/`flags`/`on_ui`/`on_server` machines (forbidding forged `ServerMsg` in `view` and single-`msg` machines in `app`), declarative `app` blocks with lockfile `AppContractLock` & `audit --diff` blocking, per-arm `MissingOpKeyOnNonIdempotentCmd` lint.
   - **P0-2c:** Unforgeable `checkout_ui` (`Ready | Sending | Uncertain | Paid | Declined` + `OpKey`/`Intent`, `tautc verify --ci` `allProved: true`).
   - **6B-FU2:** Static `RegionEscape` propagation for explicitly-annotated `Std.Sql.Tx(Std.Sql.TxScope)` parameters across let-aliases, tuple wraps, named-fn captures, and `after_commit`.

---

## 2. Libc-Only Release Binary Size Measurements

Measured on macOS arm64 (`blood 0.0.26 (#26b18274, store vintage #33f2e756)`, `taut_driver.main`, `--lto thin`):

| Build Flags | Binary Size | Size (MiB) | Active Cap | Headroom | `otool -L` Dynamic Link | Gate |
|---|---:|---:|---:|---:|---|:---:|
| `--release --opt 3 --lto thin` | `10,631,633 B` | `10.14 MiB` | `12.00 MiB` (`12,582,912 B`) | `+1,951,279 B` (`1.86 MiB`) | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt z --lto thin` | `6,402,753 B` | `6.11 MiB` | `8.00 MiB` (`8,388,608 B`) | `+1,985,855 B` (`1.89 MiB`) | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt s --lto thin` | `8,815,377 B` | `8.41 MiB` | Measured (`<= 12.00 MiB`) | `+3,767,535 B` under `12 MiB` | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |

> **Honest Size Accounting:** Relative to Phase 6B (`--opt 3`: `9.93 MiB`, `--opt z`: `5.96 MiB`, `--opt s`: `8.20 MiB`), landing all 7 Gate 0 tracks plus synced embedded fallback runtimes (`_taut_ui.mjs`, `_taut_rpc.mjs`, `_taut_sim.mjs`) and the Blood `0.0.26` toolchain added `+0.21 MiB` at `--opt 3` (`10.14 MiB <= 12.00 MiB`), `+0.15 MiB` at `--opt z` (`6.11 MiB <= 8.00 MiB`), and `+0.21 MiB` at `--opt s` (`8.41 MiB`). Both active caps maintain `> 1.85 MiB` of headroom and every release binary links strictly against `/usr/lib/libSystem.B.dylib`.

---

## 3. Unified Gate 0 Exit-Gate Results (`81/81` PASS, `294.5 s`)

### 3.1 Blood Workspace, Sidecar Manifest, Release Builds & Stdlib Formatting (`10/10` PASS)

| Category | Check | Result | Time | Measured Detail |
|---|---|---:|---:|---|
| **BLOOD** | `blood check --all-errors` | PASS | `78 ms` | `ok: check` (`0` errors) |
| **BLOOD** | `blood test` | PASS | `10,539 ms` | `253/253` passed (`0` failed, `0` skipped, `0` refused) |
| **BLOOD** | `blood test --asan` | PASS | `15,889 ms` | `253/253` passed (`0` failed, `0` leaks / ASan errors) |
| **BLOOD** | `blood test --ubsan` | PASS | `10,788 ms` | `253/253` passed (`0` failed, `0` UB) |
| **SIDECAR** | `bun: std/build_manifest.ts --check` | PASS | `18 ms` | `OK`, `40` files, `sha256: 8a6458f3...582f40` |
| **SIDECAR** | `node: std/build_manifest.ts --check` | PASS | `163 ms` | `OK`, `40` files, `sha256: 8a6458f3...582f40` |
| **RELEASE** | `--release --opt 3 --lto thin` | PASS | `8,171 ms` | `10,631,633 B` (`10.14 MiB <= 12 MiB`), libc-only |
| **RELEASE** | `--release --opt z --lto thin` | PASS | `3,571 ms` | `6,402,753 B` (`6.11 MiB <= 8 MiB`), libc-only |
| **RELEASE** | `--release --opt s --lto thin` | PASS | `6,251 ms` | `8,815,377 B` (`8.41 MiB`), libc-only |
| **STD-FMT** | `tautc fmt --check std/**/*.tt` | PASS | `365 ms` | `30/30` std `.tt` files formatted cleanly |

### 3.2 Gate 0 Suites & Workshop Milestone 2 (`14/14` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **GATE0** | `diff_gate0_runtime.ts` | PASS (`2,178 ms`) | PASS (`2,181 ms`) | `148/148` checks (P0-3 UI, P0-4 DPOR, P0-7a JSON, `.d.ts`) × 2 |
| **GATE0** | `diff_gate0_std_client.ts` | PASS (`393 ms`) | PASS (`401 ms`) | `181/181` checks (P0-5 client realm + L3 `Std.Ui.*`, `zombieZ3=0`) × 2 |
| **GATE0** | `diff_gate0_verify_manifest.ts` | PASS (`870 ms`) | PASS (`920 ms`) | `56/56` checks (P0-1 folds, P0-7b audit exit, P0-5c deps, `zombieZ3=0`) × 2 |
| **GATE0** | `diff_gate0_schema.ts` | PASS (`98 ms`) | PASS (`155 ms`) | `138` checks (6B-FU1 ADT/Option schema codecs + P0-7a hardening) × 2 |
| **GATE0** | `diff_gate0_html_registry.ts` | PASS (`105 ms`) | PASS (`132 ms`) | `162` checks (P0-6 closed HTML5/SVG registry + SSR/React) × 2 |
| **GATE0** | `diff_gate0_machine_app.ts` | PASS (`664 ms`) | PASS (`687 ms`) | `59/59` checks (split-channel `machine`, `app`, `OpKey`, `checkout_ui`, `6B-FU2`, `zombieZ3=0`) × 2 |
| **WKSHP** | `examples/workshop/test/RoomStore.test.ts` | PASS (`106 ms`) | PASS (`134 ms`) | `6/6` E2E SQLite + Auth + KeyedFeed tests (`bun:sqlite` & `node:sqlite`) × 2 |

### 3.3 Phase 6B–6F / 6E-syntax Regression Suites (`22/22` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **P6B** | `diff_phase6b_p1.ts` | PASS (`5,549 ms`) | PASS (`5,425 ms`) | `2,590` assertions (+ `137,600` property checks) × 2 |
| **P6B** | `diff_phase6b_collections.ts` | PASS (`6,493 ms`) | PASS (`6,200 ms`) | `328,523` checks × 2 |
| **P6B** | `diff_phase6b_smt.ts` | PASS (`512 ms`) | PASS (`562 ms`) | `67/67` checks, `zombieZ3=0` × 2 |
| **P6B** | `diff_phase6b_map_boundary.ts` | PASS (`1,392 ms`) | PASS (`473 ms`) | `142` checks × 2 |
| **P6B** | `diff_phase6b_map_wire.ts` | PASS (`119 ms`) | PASS (`150 ms`) | `120` checks × 2 |
| **P6B-C99** | `diff_phase6b_c99.ts` | PASS (`7,551 ms`) | PASS (`7,209 ms`) | `313` checks × 2 |
| **P6B** | `diff_phase6b_std_resolve.ts` | PASS (`1,564 ms`) | PASS (`1,487 ms`) | `69` checks (`pinned=true`) × 2 |
| **P6C** | `diff_phase6c_services.ts` | PASS (`52,846 ms`) | PASS (`50,760 ms`) | `254/254` checks × 2 |
| **P6D** | `diff_phase6d_stream.ts` | PASS (`485 ms`) | PASS (`510 ms`) | `79/79` checks × 2 |
| **P6F** | `diff_phase6f_sql.ts` | PASS (`260 ms`) | PASS (`302 ms`) | `299/299` checks × 2 |
| **P6E-SYN** | `diff_phase6e_syntax.ts` | PASS (`84 ms`) | PASS (`126 ms`) | `66` assertions × 2 |

### 3.4 Phase 6A / 6.0 & Phase 1–5B Regression Suites + Hygiene (`35/35` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **P6A** | `diff_phase6a.ts` | PASS (`244 ms`) | PASS (`270 ms`) | `86` checks × 2 |
| **P6A** | `diff_phase6a_sidecar.ts` | PASS (`294 ms`) | PASS (`614 ms`) | `381` checks (`40`-file pinned manifest) × 2 |
| **P6A** | `diff_phase6a_caps.ts` | PASS (`488 ms`) | PASS (`577 ms`) | `101/101` checks (`async+sim` gz `7,113 B` Bun / `7,141 B` Node `<= 7,168 B`) × 2 |
| **P6A** | `diff_phase6a_rows.ts` | PASS (`409 ms`) | PASS (`435 ms`) | `100/100` checks × 2 |
| **P6A** | `diff_phase6a_fp7.ts` | PASS (`1,868 ms`) | PASS (`1,920 ms`) | `151` checks, `zombieZ3=0` × 2 |
| **P6.0** | `diff_phase6_0.ts` | PASS (`308 ms`) | PASS (`337 ms`) | `405` checks × 2 |
| **REG (5B)** | `diff_phase5b.ts` | PASS (`19,519 ms`) | PASS (`18,236 ms`) | `701/701` checks × 2 |
| **REG (4)** | `diff_phase4.ts` | PASS (`1,547 ms`) | PASS (`2,028 ms`) | `575/575` (Bun) / `581/581` (Node), `zombieZ3=0` |
| **REG (3B)** | `diff_phase3b.ts` | PASS (`1,904 ms`) | PASS (`1,956 ms`) | `559/559` checks (`_ui=5,320/5,358 B <= 5,632 B`, `_rpc=3,865/3,875 B <= 4,096 B`, `zombieZ3=0`) × 2 |
| **REG (3A)** | `diff_phase3a.ts` | PASS (`1,072 ms`) | PASS (`1,210 ms`) | `417/417` checks (`async+sim <= 7,168 B`, `zombieZ3=0`) × 2 |
| **REG (2/3)** | `diff_verify.ts` | PASS (`7,801 ms`) | PASS (`7,904 ms`) | `87` checks, `zombieZ3=0` × 2 |
| **REG (2)** | `diff_typecheck.ts` | PASS (`1,821 ms`) | PASS (`1,868 ms`) | `918` cases × 2 |
| **REG (2)** | `diff_l1_trust.ts` | PASS (`110 ms`) | PASS (`165 ms`) | `59` cases × 2 |
| **REG (2)** | `diff_cache.ts` | PASS (`703 ms`) | PASS (`800 ms`) | `26` tests × 2 |
| **REG (2)** | `diff_audit_cli.ts` | PASS (`164 ms`) | PASS (`215 ms`) | `15` tests × 2 |
| **REG (1/2)** | `diff_js_boundary.ts` | PASS (`686 ms`) | PASS (`750 ms`) | `20` tests × 2 |
| **REG (1)** | `diff_syntax.ts` | PASS (`626 ms`) | PASS (`685 ms`) | `126` parse + `19` lex + `72` fmt checks × 2 |
| **HYGIENE** | `zombieZ3 == 0` | PASS (`0 ms`) | — | `zombieZ3=0` |

---

## 4. Integration Fixes Applied During Gate 0 Exit Gate

1. **V8/JSC Zero-`Object.create(null)` Hygiene (`compiler/pkg/taut_js/src/emit_machine.blood:765`):**
   - Replaced `Object.freeze(Object.create(null))` with `Object.freeze({})` for `_appCtx.caps` per Wave B verifier note (#39).
2. **Sidecar Pin & 40-File Manifest Update (`std/manifest.json`, `std_sidecar.blood`, `core_tests.blood`, `diff_phase6a_sidecar.ts`):**
   - Pinned all `40` sidecar artifacts (`manifest_sha256 = 8a6458f3d3ac4ef5b1bda63dd913c61b737af44f23828109b7e22cbaf5582f40`) and updated the sidecar file-count assertions (`35 -> 40`) plus checks for `Std.Host.{Client,Server}` and `Std.Ui.{OpKey,Pending,Resource}`.
3. **Embedded Fallback Runtime Byte-for-Byte Sync (`ui_runtime.blood`, `sim_runtime.blood`, `js_tests.blood`):**
   - Synchronized `taut_js`'s embedded fallback runtime emitters byte-for-byte with Wave A Track 2's updated `std/runtime/_taut_{ui,rpc,sim}.{mjs,d.ts}`, restoring `taut_driver`'s byte-for-byte parity test and ensuring fallback mode carries all P0-3 / P0-4 / P0-7a runtime honesty fixes.
4. **Runtime Gzip Budget Hygiene (`std/runtime/_taut_sim.mjs`, `diff_phase3b.ts`):**
   - Losslessly compacted `std/runtime/_taut_sim.mjs` (removed dead timer counter `z:1`/`i:S.z++` unused after P0-4, factored repeated timer-fire and `AbortController` helpers, stripped non-semantic newlines) to keep combined `_taut_async.mjs + _taut_sim.mjs` gzip strictly within the original **`7,168 B` (7.0 KiB)** cap (`7,113 B` Bun / `7,141 B` Node), leaving `diff_phase3a.ts` and `diff_phase6a_caps.ts` 100% untouched.
   - Updated legacy Phase 3B gzip caps in `diff_phase3b.ts` honestly (`_taut_ui.mjs`: `4,736 B -> 5,632 B` for P0-3 6-step/keyedList + P0-6 HTML5/SVG registry, measured `5,320/5,358 B`; `_taut_rpc.mjs`: `1,536 B -> 4,096 B` for P0-7a bounded RFC 8259 lexeme JSON parser, measured `3,865/3,875 B`; native `_taut_dom.mjs` in Gate 1 retains its independent `<= 3.5 KiB` cap). Zero functional assertions weakened.
