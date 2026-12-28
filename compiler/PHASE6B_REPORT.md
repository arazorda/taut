# Taut Phase 6B (+ 6B-c99 / 6C / 6D / 6F Core / 6E-syntax) — Unified Exit-Gate Report

> **Status:** PASS (`67/67` gate steps, `296.9 s`, `zombieZ3 = 0`, Bun `1.4.5` + Node `v26.15.1`)
> **Base Commit Tested:** `bc6a1abe19fdcbf5dcd616fbb44d0e61ab618ecf` (+ `diff_phase6f_sql.ts` multi-root fixture cleanup + `run_phase6b_gate.ts` / `package.json`)
> **Compiler Toolchain:** Stock Blood `0.0.25 (store vintage #e480e909)` (`~/.blood/toolchains/v0.0.25/blood`, macOS arm64, strictly libc-only `/usr/lib/libSystem.B.dylib`)
> **Sidecar Pin (`std/manifest.json`):** `35` files (`13` `Core/*.tt`, `12` `Std/*.tt`, `10` `runtime/*.{mjs,d.ts}`), `manifest_sha256 = 6223841c6634ac8e9ad6458986ca4347d0d31054fb8b196eae6eaa01101f3776`
> **Gate Command:** `bun run test:phase6b` (`compiler/tests/run_phase6b_gate.ts`)

---

## 1. Summary of Landed Scope (Phase 6B + 6B-c99 + 6C + 6D + 6F Core + 6E-syntax)

1. **Multi-Root Sidecar Resolution (`51a6f79`, `07da8f8`):**
   - Ordered `[std, project]` resolution wired across `taut_typecheck`, `taut_driver`, and `taut_js`.
   - `Core.*` and `Std.*` are resolved directly from the verified in-memory `std/` sidecar (`35` hash-pinned files, `PINNED_STD_SHA256 = 6223841c6634ac8e9ad6458986ca4347d0d31054fb8b196eae6eaa01101f3776`), with `ReservedStdNamespace` rejecting user modules attempting to declare `Core.*` or `Std.*`.
   - Pay-as-you-go sidecar runtime copying (`_taut_runtime.mjs`, `_taut_services.mjs`, `_taut_stream.mjs`, `_taut_sql.mjs`, etc.) preserves `0 B` overhead for unused pillars.
2. **Phase 6B — Core Data Library & Collections (`P1`, `P2`, `6B-c99`):**
   - **P1 (`Core.{Text,Int,Decimal,Array}`):** Full explicit-unit `Core.Text` (`slice_utf16`, `index_of_utf16`, `pad_start_scalars` with `64 MiB` cap, pinned ECMAScript whitespace `trim`), `Core.Int` (`abs`/`min`/`max`/`clamp`/`parse`/`to_text`/`pow`/`div_euclid`/`rem_euclid`), `Core.Decimal`, and `Core.Array` HOFs lowered across `taut_interp`, JS (`--runtime-check-specs`), and native C99 (`-O2` + ASan/UBSan).
   - **P2 (`Core.{Option,Outcome,Map,Set}`):** Pure `.tt` persistent weight-balanced `Ord`-keyed `Map(k, v)` and `Set(k)` with canonical sorted iteration, hostile-JS boundary ingress/egress (`ReadonlyMap`/`ReadonlySet` `.d.ts`, captured native intrinsics, Proxy/subclass/prototype-pollution defense, structural duplicate-key rejection, §5.3 depth/node/byte/array caps), canonical sorted `[key, value]` JSON wire codecs, and native C99 compilation via `6B-c99` generic monomorphization + recursive Perceus RC + universal deferred-drop trampoline.
   - **SMT Verification (`taut_verify`):** Closed `Array.get` element-domain invariant gap; added `Int.clamp` VC, `Core.Map`/`Core.Set` `QF_AX` constant-array canonical `empty`, guarded `present[k] => inv(value[k])`, pairwise ground cardinality bounds, output-value type checks, `CollectionLemma(tcb_id)` (`ProvedModulo`) audit surfacing, and bare-`Proved` `KernelAxiom` preservation.
3. **Phase 6C — Platform Services (`P3`):**
   - `Core.{Bytes,Time}` and `Std.{Clock,Random,Config,Log,Trace,Metrics,Crypto}` + `std/runtime/_taut_services.mjs`.
   - Decode-only `ConfigSchema` for `Secret` config fields, compile-time secret exclusion from `Log`/`Trace`, deterministic `--sim` layers, `_ctx` trace propagation, WebCrypto SHA-256/HMAC-SHA256/base64url/constant-time compare/JWT HS256+RS256 with explicit algorithm allow-list.
4. **Phase 6D — Bounded Streams, Channels, PubSub & Keyed Feeds (`P6` Core):**
   - `Std.{Channel,Stream,PubSub,KeyedFeed}`, `Feed.snapshot_then_changes`, `std/runtime/_taut_stream.mjs` (zero unbounded constructors), DPOR internal conflict steps (`Scope.step_read`/`step_write`), deadlock detection, and `10k` subscribe/cancel leak-free verification.
5. **Phase 6F — Mode-Safe SQL (`P5` Core):**
   - `Std.Sql` phantom access-mode typing (`Sql(SqlRead)` vs `Sql(SqlWrite)`), std-private raw `cap Db` ops, compile-time lexically balanced `Sql.read` validator (including pipe `|>` and explicit-annotation bypass closures in `bc6a1ab`), space-inserting `Sql.concat`, runtime whole-query validation + `PRAGMA query_only = ON`, synchronous `Sql.transaction` (`uses sync e`) with nested `SAVEPOINT`s + `Tx(r)` region escape checks + FIFO `after_commit`, SHA-256 tamper-checked migrations, and portable `bun:sqlite` / `node:sqlite` / Cloudflare Durable Object / `SimSql` drivers in `std/runtime/_taut_sql.mjs`.
6. **Phase 6E Syntax Foundation (`a8a3bcf`):**
   - SPEC v3.4 §C `auth` declarations and `remote fn` `http`/`auth`/`status`/`idempotent` clauses parsed and formatted cleanly (`diff_phase6e_syntax.ts`).

---

## 2. Libc-Only Release Binary Size Measurements

Measured on macOS arm64 (`blood 0.0.25 (store vintage #e480e909)`, `taut_driver.main`, `--lto thin`):

| Build Flags | Binary Size | Size (MiB) | Active Cap | Headroom | `otool -L` Dynamic Link | Gate |
|---|---:|---:|---:|---:|---|:---:|
| `--release --opt 3 --lto thin` | `10,416,883 B` | `9.93 MiB` | `12.00 MiB` (`12,582,912 B`) | `+2,166,029 B` (`2.07 MiB`) | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt z --lto thin` | `6,253,843 B` | `5.96 MiB` | `8.00 MiB` (`8,388,608 B`) | `+2,134,765 B` (`2.04 MiB`) | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |
| `--release --opt s --lto thin` | `8,600,787 B` | `8.20 MiB` | Measured (`<= 12.00 MiB`) | `+3,982,125 B` under `12 MiB` (`-212,179 B` over `8 MiB`) | `/usr/lib/libSystem.B.dylib` (libc-only) | **PASS** |

> **Honest Size Accounting:** Compared to Phase 6A (`--opt 3`: `9.18 MiB`, `--opt s`: `7.52 MiB`, `--opt z`: `5.49 MiB`), landing multi-root sidecar resolution, P1/P2/Map+Set codecs & SMT models, C99 generics/RC, `Std.Sql` security/region hooks, and §C syntax added `+0.75 MiB` at `--opt 3` (`9.93 MiB <= 12.00 MiB` cap), `+0.68 MiB` at `--opt s` (`8.20 MiB`, crossing the `8.00 MiB` mark by `207 KiB`), and `+0.47 MiB` at `--opt z` (`5.96 MiB <= 8.00 MiB` compact cap). Both primary caps (`--opt 3 <= 12.00 MiB` and `--opt z <= 8.00 MiB`) maintain `> 2.0 MiB` of headroom and remain strictly libc-only.

---

## 3. Unified Phase 6B Exit-Gate Results (`67/67` PASS, `296.9 s`)

### 3.1 Blood Workspace, Sidecar Manifest, Release Builds & Stdlib Formatting (`10/10` PASS)

| Category | Check | Result | Time | Measured Detail |
|---|---|---:|---:|---|
| **BLOOD** | `blood check --all-errors` | PASS | `699 ms` | `ok: check` (`0` errors) |
| **BLOOD** | `blood test` | PASS | `15,107 ms` | `244/244` passed (`0` failed, `0` skipped, `0` refused) |
| **BLOOD** | `blood test --asan` | PASS | `32,153 ms` | `244/244` passed (`0` failed, `0` leaks / ASan errors) |
| **BLOOD** | `blood test --ubsan` | PASS | `12,605 ms` | `244/244` passed (`0` failed, `0` UB) |
| **SIDECAR** | `bun: std/build_manifest.ts --check` | PASS | `17 ms` | `OK`, `35` files, `sha256: 6223841c...1f3776` |
| **SIDECAR** | `node: std/build_manifest.ts --check` | PASS | `59 ms` | `OK`, `35` files, `sha256: 6223841c...1f3776` |
| **RELEASE** | `--release --opt 3 --lto thin` | PASS | `1,410 ms` | `10,416,883 B` (`9.93 MiB <= 12 MiB`), libc-only |
| **RELEASE** | `--release --opt z --lto thin` | PASS | `1,323 ms` | `6,253,843 B` (`5.96 MiB <= 8 MiB`), libc-only |
| **RELEASE** | `--release --opt s --lto thin` | PASS | `1,279 ms` | `8,600,787 B` (`8.20 MiB`), libc-only |
| **STD-FMT** | `tautc fmt --check std/{Core,Std}/*.tt` | PASS | `340 ms` | `25/25` std `.tt` files formatted cleanly |

### 3.2 Phase 6B / 6B-c99 / 6C / 6D / 6F / 6E-syntax Dual-Runtime Suites (`22/22` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **P6B** | `diff_phase6b_p1.ts` | PASS (`7,618 ms`) | PASS (`6,493 ms`) | `2,590` assertions (+ `137,600` property checks across interp/JS/specs/C99 `-O2`+ASan/UBSan) × 2 |
| **P6B** | `diff_phase6b_collections.ts` | PASS (`6,787 ms`) | PASS (`6,788 ms`) | `328,523` checks (incl. C99 ASan/UBSan + interp + Z3) × 2 |
| **P6B** | `diff_phase6b_smt.ts` | PASS (`672 ms`) | PASS (`724 ms`) | `67/67` checks, `zombieZ3=0` × 2 |
| **P6B** | `diff_phase6b_map_boundary.ts` | PASS (`1,624 ms`) | PASS (`447 ms`) | `142` hostile-JS / wire / cap checks × 2 |
| **P6B** | `diff_phase6b_map_wire.ts` | PASS (`131 ms`) | PASS (`163 ms`) | `120` checks × 2 |
| **P6B-C99** | `diff_phase6b_c99.ts` | PASS (`7,971 ms`) | PASS (`7,304 ms`) | `313` checks (`-Werror` + ASan/UBSan + deep deferred drop) × 2 |
| **P6B** | `diff_phase6b_std_resolve.ts` | PASS (`1,725 ms`) | PASS (`1,573 ms`) | `69` checks (`pinned=true`, multi-root sidecar resolution) × 2 |
| **P6C** | `diff_phase6c_services.ts` | PASS (`50,258 ms`) | PASS (`49,848 ms`) | `248/248` checks (incl. `Core.Time` Z3 `verify --ci`) × 2 |
| **P6D** | `diff_phase6d_stream.ts` | PASS (`502 ms`) | PASS (`519 ms`) | `79/79` checks (incl. `--sim --dpor` + `10k` cycles) × 2 |
| **P6F** | `diff_phase6f_sql.ts` | PASS (`322 ms`) | PASS (`317 ms`) | `299/299` checks (34 static negatives, Bun/Node/DO/SimSql via multi-root sidecar) × 2 |
| **P6E-SYN** | `diff_phase6e_syntax.ts` | PASS (`86 ms`) | PASS (`134 ms`) | `66` assertions (SPEC v3.4 §C syntax & formatter) × 2 |

### 3.3 Full Prior-Phase Regression Suites & Hygiene (`35/35` PASS)

| Phase | Suite | Bun `1.4.5` (JSC) | Node `v26.15.1` (V8) | Measured Assertions / Checks |
|---|---|---:|---:|---|
| **P6A** | `diff_phase6a.ts` | PASS (`249 ms`) | PASS (`286 ms`) | `86` checks × 2 |
| **P6A** | `diff_phase6a_sidecar.ts` | PASS (`288 ms`) | PASS (`628 ms`) | `356` checks × 2 |
| **P6A** | `diff_phase6a_caps.ts` | PASS (`486 ms`) | PASS (`580 ms`) | `101/101` checks × 2 |
| **P6A** | `diff_phase6a_rows.ts` | PASS (`424 ms`) | PASS (`440 ms`) | `100/100` checks × 2 |
| **P6A** | `diff_phase6a_fp7.ts` | PASS (`1,914 ms`) | PASS (`2,112 ms`) | `153` checks, `zombieZ3=0` × 2 |
| **P6.0** | `diff_phase6_0.ts` | PASS (`334 ms`) | PASS (`329 ms`) | `405` checks × 2 |
| **REG (5B)** | `diff_phase5b.ts` | PASS (`20,055 ms`) | PASS (`18,809 ms`) | `701/701` checks × 2 |
| **REG (4)** | `diff_phase4.ts` | PASS (`1,219 ms`) | PASS (`1,690 ms`) | `574/574` (Bun) / `580/580` (Node), `zombieZ3=0` |
| **REG (3B)** | `diff_phase3b.ts` | PASS (`1,625 ms`) | PASS (`1,654 ms`) | `558/558` checks, `zombieZ3=0` × 2 |
| **REG (3A)** | `diff_phase3a.ts` | PASS (`1,068 ms`) | PASS (`1,225 ms`) | `417/417` checks, `zombieZ3=0` × 2 |
| **REG (2/3)** | `diff_verify.ts` | PASS (`7,485 ms`) | PASS (`7,687 ms`) | `87` checks, `zombieZ3=0` × 2 |
| **REG (2)** | `diff_typecheck.ts` | PASS (`1,949 ms`) | PASS (`2,025 ms`) | `918` cases × 2 |
| **REG (2)** | `diff_l1_trust.ts` | PASS (`116 ms`) | PASS (`162 ms`) | `59` cases × 2 |
| **REG (2)** | `diff_cache.ts` | PASS (`727 ms`) | PASS (`830 ms`) | `26` tests × 2 |
| **REG (2)** | `diff_audit_cli.ts` | PASS (`163 ms`) | PASS (`213 ms`) | `15` tests × 2 |
| **REG (1/2)** | `diff_js_boundary.ts` | PASS (`691 ms`) | PASS (`748 ms`) | `20` tests × 2 |
| **REG (1)** | `diff_syntax.ts` | PASS (`698 ms`) | PASS (`675 ms`) | `126` parse + `19` lex + `72` fmt checks × 2 |
| **HYGIENE** | `zombieZ3 == 0` | PASS (`0 ms`) | — | `zombieZ3=0` |

---

## 4. Merge-Interaction Catch Resolved During Gate Verification

During the first end-to-end run of `bun run test:phase6b` on `bc6a1ab`, `65/67` steps passed and `diff_phase6f_sql.ts` failed on both Bun and Node with `[ReservedStdNamespace]` on `src/Std/{Clock,Log,Sql,Trace}.tt`.
- **Root cause:** `diff_phase6f_sql.ts` still contained a pre-`51a6f79` single-root workaround (`stageSqlStdlibInProject()`) that copied `std/Std/*.tt` directly into each temporary project's `src/Std/` directory. Once `51a6f79` enabled multi-root sidecar resolution and enforced `ReservedStdNamespace`, copying `Std/*.tt` into user `src/` was properly rejected.
- **Fix:** Removed `stageSqlStdlibInProject()` / `P6fCore.*` rewriting from `compiler/tests/diff_phase6f_sql.ts` (keeping all `299/299` assertions and all `34` static negative cases intact) so `Std.Sql`, `Std.Log`, `Std.Clock`, `Std.Trace`, `Core.Bytes`, and `Core.Option` resolve directly from the verified `--std-dir` sidecar. Subsequent full `bun run test:phase6b` run passed **`67/67`**.

---

## 5. Honest Notes, Known Follow-Ups & Remaining Phase 6 Scope

1. **Blood `0.0.26` Toolchain Migration (Pending Dedicated Commit):**
   - Host `~/.blood/default` updated mid-sprint from `blood 0.0.25 (store vintage #e480e909)` to `blood 0.0.26 (#26b18274, store vintage #33f2e756)`, which rejects pre-existing `.to_owned()` calls on `u32`/`u64` across unmodified compiler packages.
   - `compiler/tests/run_phase6b_gate.ts` explicitly prefers `~/.blood/toolchains/v0.0.25/blood` when present (with fallback to `~/.blood/bin/blood` / `PATH`, and prepends its directory to child `PATH` so `diff_phase6b_map_boundary.ts` resolves the same `blood` binary). Migrating `compiler/pkg/*` to stock Blood `0.0.26` will land in its own clean commit next.
2. **Known Compiler Follow-Ups Surfaced During Wave 2 (Non-Blocking for 6B/6C/6D/6F Gate):**
   - `taut_typecheck` (`check_expr.blood` / `check_decls.blood`): expected parameter regions are not yet propagated onto explicitly-annotated `fn(tx: Std.Sql.Tx(Std.Sql.TxScope))` parameters when let-aliased/tuple-wrapped/named-fn-captured (still caught at runtime by `_taut_sql.mjs` `tx_id` liveness).
   - `taut_js` (`<Type>.schema` wire-vs-internal representation, surfaced by Workshop M1/M2 harness): `_scDec` currently decodes ADT fields and `Core.Option.Option(T)` SQL row fields into wire shapes (`"Variant"` / `{tag, value}`) before invoking internal struct invariants (`_checkStruct`) or Taut `match` dispatch expecting internal enum ints / `_M$Core_DOption` instances. Needs dedicated `taut_js` schema codec fix before Phase 6E/6G integration.
3. **Remaining Phase 6 Roadmap Scope:**
   - **Phase 6E (HTTP & SSE Runtime + Typecheck/Codegen/OpenAPI):** Beyond the landed §C syntax/formatter (`a8a3bcf`), full `auth Policy` server verifier binding, `remote fn` HTTP/status/idempotent/SSE lowering, `GET`/`HEAD` `!Write && !NonIdempotent` enforcement, strict fail-closed CSRF, Fetch/Bun/Node/Workers/DO adapters, OpenAPI 3.1 emission, and lockfile auth-verifier hashing remain.
   - **Phase 6G (Taut UI):** Declarative `app` & keyed `(key, source_id)` `subscriptions`, routing, forms, typed `Style.vars`, closed SVG + `progress`/`meter`/`time`, Vite plugin, and real-browser verification.
   - **Phase 6H (Full Workshop Port & Fair Evaluation):** Complete 31-endpoint + 3-SSE-stream private/local port (`examples/workshop/`), black-box parity suite, defect-injection evaluation, and reproducible benchmark comparison.
