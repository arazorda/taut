# Taut Phase 6A — Foundation Exit-Gate Report

> **Status:** PASS (`45/45` gate steps, `zombieZ3 = 0`, Bun 1.4.5 + Node v26.15.1)
> **Compiler Toolchain:** Stock Blood `0.0.25` (macOS arm64, libc-only `/usr/lib/libSystem.B.dylib`)
> **Gate Command:** `bun run test:phase6a` (`compiler/tests/run_phase6a_gate.ts`)

---

## 1. Summary of Landed Phase 6A Foundation

1. **Single Canonical Intrinsic Registry (`taut_core/src/intrinsics.blood`):**
   - 70 canonical entries (60 callable builtins across 21 namespaces including `Scope.on_exit`, 4 special forms, 6 constants) with separated trust metadata (`model`, `refinement`, `trust_tier: KernelAxiom | CollectionLemma(tcb_id) | Uninterpreted`).
   - Preserves bare-`Proved` `KernelAxiom` status on all Phase 1–5B cores and Workshop Milestone 1.
   - Wired through `taut_typecheck/src/check_call.blood`, `taut_js/src/emit_expr.blood`, `taut_interp/src/builtins.blood`, `taut_verify/src/vcgen.blood`, `taut_c/src/c_emit.blood`, `taut_lsp`, and `tautc spec --json`.
   - `Array.set` synced to `c99_supported = true` following `6B-c99` Perceus COW support; unsupported intrinsics continue refusing cleanly by name (`UnsupportedTargetFeature`).
2. **TOCTOU-Free Hash-Pinned Sidecar (`std/<sha256>/`) & Lockfile Pinning:**
   - 14 hash-pinned sidecar artifacts (`7 Core/*.tt` + `7 runtime/*.mjs/.d.ts`) verified in memory (`StdlibIntegrityError` on tamper, symlink escape, or unhashed files).
   - `tautc lock` writes active `std_sha256` via `build_lockfile_with_std`; `tautc audit --diff` detects `std_sha256` drift and blocks with `TrustIncreased`.
   - `--allow-unpinned-std` isolated to unpinned FP#7 cache namespace and hard-rejected under `--ci` and `tautc audit`.
3. **Shared `TypeEnv` `DefId` Reachability Pruning (`reachability.blood`):**
   - Wired into `taut_js/src/emit_module.blood` (`keep_library_pubs: true`, `include_tests`, `include_runtime_specs`) and `taut_c/src/c_emit.blood`.
   - Prunes unreached `Core.*`/`Std.*` functions, L2 trap-free std `let`s, and std layers while preserving 100% of pure corpus output, library `pub fn`/`pub let`, `export fn` `requires` helpers, facades, and `--runtime-check-specs` helpers.
4. **Capabilities, Scoped Layers & Rank-1 Effect Rows (`SPEC_V3_4_DRAFT.md` §A–§B):**
   - Capability operations (`Cap.op`), multi-realm `CapInfo.realm_mask`, non-dischargeable `Host` marker, unconditional LIFO `Scope.on_exit` (preserving rollback-only `Scope.on_abort`), `Scope(r)` scoped layers with capability region tainting (`RegionEscape`), `Layer.merge`/`Layer.compose`.
   - Rank-1 effect rows (`uses e`, `uses sync e`, `fails x`), strict error-row disjointness (`OverlappingErrorRow`), call-site `_ctx` callback ABI + eta-adapters + 3-bit row specialization, and ANF `@transparent` inlining.
5. **Per-Module FP#7 Proof Cache (`TMI_VERSION = 6`):**
   - Full `FnVerifyReport` persistence (zero stub reconstruction, zero `ProvedModulo` laundering), partitioned by `std_sha256`; single-module body edit on 12-module DAG yields `11` hits / `1` miss matching cold verification bit-for-bit.
6. **End-to-End `<Type>.schema` & Decode-Only `ConfigSchema(T)` (`SPEC_V3_4_DRAFT.md` §E.3):**
   - Wired end-to-end across `check_decls`, `l1_schema`, `unify`, `check_expr`, `check_call`, `schema_synth`, `schema_codec`, `emit_expr`, `emit_module`, `facade`, and `dts`.
   - Supports primitive, container (`Array.schema`, `Option.schema`, `Outcome.schema`), nominal (`Domain`/`Struct`/`Adt`/`@derive(Schema)` `Opaque`), parametric (`Box.schema(Int.schema)`), and decode-only `ConfigSchema(T)` / `<Type>.config_schema`.
   - Enforces `Secret`/`StaticText`/`Url`/`ClassList`/`Html`/`ShellArg`/un-derived `opaque` bans, `Float64` finiteness (`±Infinity`/`NaN` rejected on decode & encode), nullable-vs-tagged `Option`, nominal invariants, single-read TOCTOU, depth-32 cap, `Secret` redaction, and `ConfigSchemaEncodeForbidden`.
7. **Parallel `6B-c99` Native C99 Generics & Recursive RC:**
   - Generic struct/ADT/fn monomorphization, recursive Perceus RC with universal deferred-drop trampoline (250k-node lists & 50k-node trees under ASan/UBSan with 0 leaks / 0 stack overflow), and `Array.set` COW support.

---

## 2. Binary Size & Compile Latency Comparison (`PHASE6_PLAN.md` §2.6)

Measured on macOS arm64 (`blood 0.0.25`, `taut_driver.main`, workload: `examples/workshop`, median of 5 runs):

| Build Flags | Binary Size | Size (MiB) | Libc-Only | `tautc check` (med) | `tautc build --js --no-cache` (med) |
|---|---:|---:|:---:|---:|---:|
| `--opt 3 --lto thin` | `9,624,036 B` | `9.18 MiB` | Yes (`libSystem.B.dylib`) | `4.96 ms` | `10.40 ms` |
| `--opt s --lto thin` | **`7,890,500 B`** | **`7.52 MiB`** | Yes (`libSystem.B.dylib`) | **`4.63 ms`** | **`10.17 ms`** |
| `--opt z --lto thin` | `5,757,124 B` | `5.49 MiB` | Yes (`libSystem.B.dylib`) | `5.48 ms` | `11.35 ms` |

### Frozen Phase 6 Binary Cap Decision (`PHASE6_PLAN.md` §2.6, Decision 3)
- `--opt s --lto thin` stays under **`8.00 MiB`** (`7.52 MiB`, `498 KiB` headroom) while being **slightly faster** than `--opt 3` on real CLI workloads (`4.63 ms` vs `4.96 ms` on `tautc check`, `10.17 ms` vs `10.40 ms` on `tautc build --js --no-cache`, well within the `< 15 ms` no-op / `< 50 ms` edit targets) thanks to reduced I-cache pressure.
- `--opt 3 --lto thin` is `9.18 MiB` (`2.82 MiB` headroom under `12.00 MiB`).
- **Frozen Phase 6B–6H Gate Caps (enforced by `run_phase6*_gate.ts`):**
  - `--opt 3 --lto thin`: **`<= 12.00 MiB` (`12,582,912 B`)**, strictly libc-only.
  - `--opt s --lto thin`: **`<= 8.00 MiB` (`8,388,608 B`)**, strictly libc-only (recommended distribution build).

---

## 3. Unified Phase 6A Exit-Gate Results (`45/45` PASS, `136.1 s`)

| Category | Suite / Check | Result | Measured Detail |
|---|---|---:|---|
| **Blood Workspace** | `blood check --all-errors` | PASS | `0` errors (`12 ms`) |
| **Blood Workspace** | `blood test` | PASS | `227/227` passed (`0` failed) |
| **Blood Workspace** | `blood test --asan` | PASS | `227/227` passed (`0` leaks / errors) |
| **Blood Workspace** | `blood test --ubsan` | PASS | `227/227` passed (`0` UB) |
| **Release Builds** | `--opt 3 --lto thin` / `--opt s --lto thin` | PASS | `9.18 MiB <= 12 MiB` & `7.52 MiB <= 8 MiB`, libc-only |
| **Phase 6A** | `diff_phase6a.ts` (Bun & Node) | PASS | `86` checks × 2 engines |
| **Phase 6A** | `diff_phase6a_sidecar.ts` (Bun & Node) | PASS | `207` checks × 2 engines |
| **Phase 6A** | `diff_phase6a_fp7.ts` (Bun & Node) | PASS | 12-module FP#7 DAG + `ProvedModulo` + `--ci` × 2 engines |
| **Phase 6A** | `diff_phase6a_caps.ts` (Bun & Node) | PASS | `101/101` checks × 2 engines |
| **Phase 6A** | `diff_phase6a_rows.ts` (Bun & Node) | PASS | `100/100` checks × 2 engines |
| **Phase 6B-c99** | `diff_phase6b_c99.ts` (Bun & Node) | PASS | `313` checks × 2 engines (gcc/clang `-Werror` + ASan/UBSan) |
| **Phase 6.0** | `diff_phase6_0.ts` (Bun & Node) | PASS | `329` checks × 2 engines |
| **Workshop M1** | `check`, `fmt --check`, `verify --ci`, `build --verified --opt`, `Polling.test.ts` (Bun & Node) | PASS | `100%` bare `Proved`, `13/13` facade tests × 2 engines |
| **Regressions** | `diff_typecheck`, `diff_cache`, `diff_l1_trust`, `diff_audit_cli`, `diff_verify`, `diff_phase3a` (`417`), `diff_phase3b` (`558`), `diff_phase4` (`574`/`580`), `diff_phase5b` (`701`) (Bun & Node) | PASS | All 18 regression steps green |
| **Hygiene** | `zombieZ3 == 0` | PASS | `zombieZ3=0` |
