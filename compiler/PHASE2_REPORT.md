# Taut Phase 2 Exit-Gate Report (`tautc` Native Blood L2/L3 Verifier, Machine Export & Governance CLI)

> **Status:** **PASS — 54/54 exit-gate steps green (`45/45` Phase 1 + `9/9` Phase 2, `220.2 s` total) — Release Candidate (Commit 107)**
> **Commit Series:**
> - **Commit 104 (`8b9a764`):** `taut_verify` SMT-LIB2 / persistent Z3 / Octagon DBM foundation + Phase 2 syntax & L2/L3 static checks (`taut_typecheck/src/l2_checks.blood`)
> - **Commit 105 (`16fc774`):** Native VIR & Z3/Octagon VC generator (`vir.blood`, `vcgen.blood` — 3 Phase 0B cores bare `Proved` L3), `pub export machine` ESM + `.d.ts` (`emit_machine.blood`, `checkout_machine.tt`, `diff_machine.ts`), and Phase 1 §7 backlog cleanups
> - **Commit 106 (`c3d31a8`):** `.tmi` v2 FP#7 proof cache (`taut_cache`), deterministic contract lockfile (`lockfile.blood`), strict `Equivalent`-only Z3 `audit --diff` (`audit_diff.blood`), mutation testing (`mutate.blood`), `Checkout.Machine` bare `Proved` L3 (39/39 VCs), and Phase 2 CLI (`verify_cli.blood`)
> - **Commit 107 (this commit):** Import-alias disambiguation (`resolve_callee_fn`), `Adv.Term` replay divergence guard, `diff_verify.ts` (`52/52` checks on Bun & Node), `run_phase2_gate.ts` (`54/54` steps), Phase 1 L2/L3 suite adaptations, and `PHASE2_REPORT.md` *(cache version bumped to `COMPILER_CACHE_VERSION = "tautc-phase2-c107"` by `@git-keeper` at commit time)*
> **Toolchain:** `blood 0.0.22` · `Z3 5.5.0 - 64 bit` · `darwin/arm64` · `bun 1.4.5` (JSC) · `node v26.15.1` (V8)
> **Runner:** `bun run test:phase2` (`package.json` → `compiler/tests/run_phase2_gate.ts`, automatic temp binary & scratch cleanup)
> **Frozen Baseline:** `compiler/PHASE1_REPORT.md` (Commit 103, `a6b01b5`) and `phase0/` untouched.

---

## 1. Architecture Overview

Phase 2 adds full native L2/L3 formal verification, reactive headless state-machine exports, unforgeable proof caching, and governance tooling inside stock Blood `0.0.22` with zero runtime dependencies outside libc and `z3`:

| Package / File | Lines | Responsibility |
|---|---:|---|
| `taut_verify/src/smt.blood` | 1,025 | Arena-backed SMT-LIB2 builder/serializer (`QF_LIA`, `QF_NIA`, `QF_DT`, `QF_UF`, `QF_AX`, `BV32`), exact `BigInt` truncating div/rem & rounding (`HalfEven`, `Floor`, `Ceil`, `Trunc`), symbol escaping |
| `taut_verify/src/z3.blood` | 647 | Persistent interactive `z3 -in -smt2` `Z3Session` over `std.sys.spawn_io` (`IoChild`), `(reset)` + `:random-seed` + `:rlimit`, S-expr model parser, strict error surfacing, clean shutdown (`0` zombie `z3`) |
| `taut_verify/src/octagon.blood` | 382 | Sound Miné (2006) Octagon/DBM fast prover with overflow-checked `i64` arithmetic and exact `floor_div2_i64` (active when `!z3_only && !ci_mode`) |
| `taut_verify/src/vir.blood` | 1,363 | Target-neutral Verification IR, report types, canonical structurally-cached `SmtTypeEncoder` (`err`/`struct`/`adt`/`outcome`/`tuple`/`array`), `SpecMirrorsBody` checker, compact JSON dumpers (`dump_verify_report_json`, `dump_project_verify_json`) |
| `taut_verify/src/vcgen.blood` | 3,880 | Full path-sensitive VC generator & verifier (`verify_source`, `verify_source_fn`, `verify_project`): L2 safety VCs, L3 functional VCs (`ensures`, `proof fn`, `proof law`, `use_lemma`, `@commutative`, per-alternative `PatKind.Or`), `Array.fold` invariants + `prefix_sum_by`/`sum_by`, `Decimal.mul_int`/`mul`/`div` rounding, `ExprKind.Array`, `Match` payload invariants, import-alias-disambiguated cross-module callee lookup, `ProvedModulo` taint, anti-gaming (`vacuity`, `ok_reachable`, `determinacy` w/ `unspecified`), `taut_interp` concrete counterexample replay (`ModularSpecGap`, guarded against unproved `Decreases`) |
| `taut_verify/src/lockfile.blood` | 1,360 | Deterministic canonical `taut.contracts.lock` (`ContractLockfile`, `build_module_lock`, `serialize_lockfile`, `parse_lockfile_checked`, `hash_lockfile`): SHA-256 hashes over `domains`, `structs`, `opaques`, `adts`, `errors`, `machines`, `invariants`, `ffi_approvals`, `is_remote`, `unchecked_export`, `fails`, `uses`, contracts, and deps — excluding private functions & private helper `uses` |
| `taut_verify/src/audit_diff.blood` | 982 | Strict `Equivalent`-only Z3 semantic contract differ (`diff_project_contracts`, `diff_source_contracts`, `diff_lockfiles_metadata`, `dump_semantic_diff_json`): dual-entailment queries lowering `old` strictly under `old_tc.env` and `new` strictly under `new_tc.env`; `AUTO-APPROVED` only on `Equivalent` + `Complete` + bare `Proved` L3 + zero metadata/trust widening |
| `taut_verify/src/mutate.blood` | 344 | Multi-module/multi-function contract & body mutation tester (`mutate_spec_project`, `mutate_spec_source`, `dump_mutate_report_json`): refuses broken or unproved baselines (`0/0`, never fake `100%`) |
| `taut_verify/src/verify_tests.blood` | 1,454 | 20 unit/integration tests (all 4 cores, 5-seed stability, adversarial/anti-gaming, `lockfile`, `audit_diff`, `mutate`, multi-module alias disambiguation, `Adv.Term` replay guard) |
| `taut_typecheck/src/l2_checks.blood` | — | Static L2/L3 enforcement (`MissingDecreases`, `NegativeRecursion`, `RecursiveFnAsValueForbidden`, `spec`/`proof`/`law` purity & cycle checks) |
| `taut_cache` (FP#7, `.tmi` v2) | — | `compute_fp_proof_local`, `compute_fp_assurance_transitive`, `can_reuse_local_proof` (`--ci` unconditionally returns `false`; `--z3-only` rejects octagon cache; verify-only `fp_codegen = zero_digest()`) |
| `taut_js/src/emit_machine.blood` | 497 | `pub export machine` ESM + `.d.ts` generator (`getSnapshot`/`getServerSnapshot`/`dispatch`/`subscribe`, `WeakMap` subtree identity, deep-frozen detached snapshots, FIFO re-entrant dispatch, React `useSyncExternalStore` compatible) |
| `taut_driver/src/verify_cli.blood` | 1,039 | Phase 2 CLI subcommands: `tautc verify`, `tautc lock`, `tautc audit --diff`, `tautc mutate-spec`, `tautc build --js --verified` |

---

## 2. Compiler Health, Sanitizers, Release Binary & Benchmarks

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` | 0 errors | PASS |
| Unit tests | `blood test` (incl. `20/20` `taut_verify`) | **`86/86 passed`** (`0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | **`86/86 passed`** (`0` leaks/ASan issues) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`86/86 passed`** (`0` UB) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`6.11 MiB`** (`<= 8 MiB`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Build time / RSS | `run_phase2_gate.ts` release build | **`497 ms`**, **`peakRSS = 285.0 MiB`** | measured | PASS |
| Zombie Z3 check | `pgrep -x z3` | **`0` zombie processes** | `0` | PASS |
| Bun benchmarks (`JSC`) | `bench_js_v1.ts` (6/6) | **`peak = 1.90x`** (`ledger(f): 1.18x`, `inventory(f): 1.90x`, `invoice(f): 1.21x`, `ledger(i): 1.85x`, `inventory(i): 1.25x`, `invoice(i): 1.33x`) | `<= 2.00x` | PASS |
| Node benchmarks (`V8`) | `bench_js_v1.ts` (6/6) | **`peak = 1.88x`** (`ledger(f): 1.34x`, `inventory(f): 1.56x`, `invoice(f): 1.29x`, `ledger(i): 1.46x`, `inventory(i): 1.88x`, `invoice(i): 1.75x`) | `<= 2.00x` | PASS |

---

## 3. Master Phase 2 Exit Gate (`bun run test:phase2` — `54/54` Steps, `220.2 s`)

### 3.1 Phase 2 Verification & Machine Steps (`9/9` PASS)

| Step | Runtime / Mode | Measured Result | Status |
|---|---|---|---|
| `diff_verify.ts` (`52` checks) | Bun 1.4.5 (JSC) | `PASS`, `zombieZ3: 0` (`4,492 ms` in gate; standalone `3,603 ms`: `cores 1883`, `adversarial 342`, `lockAndDiff 618`, `mutate 467`, `cacheAndBuild 272`) | PASS |
| `diff_verify.ts` (`52` checks) | Node v26.15.1 (V8) | `PASS`, `zombieZ3: 0` (`4,210 ms` in gate; standalone `3,518 ms`: `cores 1923`, `adversarial 338`, `lockAndDiff 601`, `mutate 396`, `cacheAndBuild 238`) | PASS |
| `diff_machine.ts` | Bun 1.4.5 (JSC) | `PASS`, `tscStrict = OK` (`401 ms`) | PASS |
| `diff_machine.ts` | Node v26.15.1 (V8) | `PASS`, `tscStrict = OK` (`431 ms`) | PASS |
| `build --js --verified --ci` | `ledger.tt` (`Billing.Ledger`) | `PASS` (`64 ms`, `2 .mjs, 1 .d.ts, 3 exports`, `node import OK`) | PASS |
| `build --js --verified --ci` | `inventory.tt` (`Inventory.Reserve`) | `PASS` (`60 ms`, `2 .mjs, 1 .d.ts, 3 exports`, `node import OK`) | PASS |
| `build --js --verified --ci` | `invoice.tt` (`Billing.Invoice`) | `PASS` (`151 ms`, `2 .mjs, 1 .d.ts, 176 exports`, `node import OK`) | PASS |
| `build --js --verified --ci` | `checkout_machine.tt` (`Checkout.Machine`) | `PASS` (`107 ms`, `2 .mjs, 1 .d.ts, 176 exports`, `node import OK`) | PASS |
| Zombie `z3` check | `pgrep -x z3` | `PASS` (`0`) | PASS |

### 3.2 Phase 1 Regression Steps (`45/45` PASS, Dual-Runtime Bun & Node)

- `diff_numerics.ts` (`5,245`), `diff_syntax.ts`, `diff_resolve.ts` (`26`), `diff_typecheck_decls.ts` (`42`), `diff_typecheck.ts` (`918`, incl. Commit 105 §7 backlog closures), `diff_corpus.ts` (`52` multimod, `0` diff), `diff_opus_probes.ts` (`555/565, 10 allow`), `diff_l1_trust.ts` (`59`), `diff_eval.ts` (`818`), `diff_js_core.ts` (`52`), `diff_js_boundary.ts` (`20`), `diff_gate2_probes.ts` (`1,328`), `diff_matrix.ts` (`2,506`), `fuzz_typecheck.ts` (`24,500` × 2 + `24,092` + `24,374`, `0` uns/`0` fr/`0` cr), `fuzz_codegen.ts` (`500`, `0` disc) & `--no-specs` (`447`, `0` disc), `diff_cache.ts` (`26`, warm `1 ms`, body `3 ms`), `diff_audit_cli.ts` (`15`), plus `blood check --all-errors`, `blood test`/`--asan`/`--ubsan` (`86/86`), release build (`6.11 MiB` libc-only), and `bench_js_v1.ts` (`12/12 <= 2.00x`).

---

## 4. `SPEC.md` §8 Phase 2 Exit-Gate Checklist

- [x] **4 L3 cores bare `Proved` + 5-seed Z3 stability (`0, 1, 7, 42, 999` → `20/20`)**:
  - `phase0/0b-verify/cores/ledger.tt` (`Billing.Ledger.transfer`, `SpecMirrorsBody`: `[0]`, `hasIndependentEnsures: true`)
  - `phase0/0b-verify/cores/inventory.tt` (`Inventory.Reserve.reserve`, `SpecMirrorsBody`: `[0]`, `hasIndependentEnsures: true`)
  - `phase0/0b-verify/cores/invoice.tt` (`Billing.Invoice.compute_totals`, `Array.fold` + `prefix_sum_by` + `sum_by` + `Decimal.mul_int`/`mul`)
  - `compiler/tests/phase2_cores/checkout_machine.tt` (`Checkout.Machine.init` + `update` `39/39` VCs, incl. `Array.len(state.items) < Array.MAX_LEN` guard caught during Milestone 2.4)
  - Differential match against frozen `phase0/0b-verify` on the 3 frozen cores (`Proved`, `Complete`).
  - All 4 cores pass under default (Octagon + Z3), `--z3-only` (`0` octagon discharges), and `--ci` (`0` octagon discharges, `0` cache hits).
- [x] **Headless `Checkout.Machine` + React `useSyncExternalStore` + `tsc --noEmit --strict`**: `Object.is` snapshot stability, `WeakMap` subtree identity preservation, deep-frozen detached snapshots (hostile mutation throws `TypeError`), SSR `getServerSnapshot`, FIFO re-entrant dispatch, invalid/proto-polluted rejection, double-pay blocking, stale `(op_key, gen)` rejection, `Ambiguous` retry reusing exact `op_key` & `amount`.
- [x] **Full Adversarial Verifier Suite (`diff_verify.ts` `52/52` on Bun & Node)**: `IntOverflow`, `DivByZero`, `ArrayBounds`, `ArrayMaxLen`, `DomainBound`, `Decimal` div-by-zero, `ContractWD` (`1/x - 1/x`), `MissingDecreases` (direct & mutual), non-decreasing `Decreases` (`Adv.Term`, replay divergence guard), `NegativeRecursion`, `RecursiveFnAsValueForbidden`, circular `spec fn`/`proof fn`/`proof law`, `Vacuous`, unreachable `Ok`, `Underdetermined` `@complete` (and `unspecified` waivers), `ModularSpecGap` concrete `taut_interp` replay, and transitive `ProvedModulo` taint (cold & warm `verify` and `build --js --verified` refuse `ProvedModulo`).
- [x] **Contract Lockfile (`tautc lock`)**: deterministic round-trip, `--check` match/drift/malformed JSON rejection (`parse_lockfile_checked`), private helper `uses` non-churn, complete hashing of `domains`, `structs`, `opaques`, `adts`, `errors`, `machines`, `invariants`, `ffi_approvals`, `is_remote`, `unchecked_export`.
- [x] **Strict `Equivalent`-only Z3 Semantic Diff (`tautc audit --diff --z3`)**: `AUTO-APPROVED` on single- & multi-module equivalent refactors; `BLOCKED` on `DomainWidened`, `Weakened`, `Strengthened`, `UnderdeterminedBodyChange`, `RealmWidened`, `LevelDowngraded`, `EvidenceDowngraded`, `TrustIncreased`, `TypesChanged`, `InvariantChanged`, `FunctionAdded`, `FunctionRemoved` (lowering `old` strictly under `old_tc.env` and `new` strictly under `new_tc.env`).
- [x] **Mutation Testing (`tautc mutate-spec`)**: `ledger.tt` & `inventory.tt` `100%` kill rate (`exit 0`), weak-spec survivor (`exit 1`), broken or unproved baseline `0/0` (`exit 1`, never fake `100%`), multi-module `mutate_spec_project`.
- [x] **`.tmi` v2 FP#7 Proof Cache & Unforgeable `--ci` + `build --js --verified`**: cold/warm hits, `--z3-only` rejects octagon cache, `--ci` unconditionally bypasses local cache, cross-module dep degradation invalidates `fp_proof_transitive`, `ProvedModulo` never laundered to `Proved`, `build --js --verified` refuses unproved & `ProvedModulo` (`0` `.mjs` emitted).
- [x] **Cross-module import-alias disambiguation**: `resolve_callee_fn` resolves exact qualified names first and short-tail aliases strictly via the calling module's `ast.imports` (`App.UseFoo` vs `App.UseBar` sharing tail `Util`).
- [x] **0 zombie `z3` processes**; `phase0/` and `PHASE1_REPORT.md` untouched.

---

## 5. Phase 2 L2/L3 Test-Suite Adaptations (Intentional `SPEC.md` §4.2 Enforcement)

Because Phase 2 enforces `MissingDecreases` and `RecursiveFnAsValueForbidden` on `level L2`/`L3` modules (which frozen Phase 0A did not check), the following Phase 1 test fixtures/allowlists were minimally updated while keeping `phase0/` frozen:

- **Commit 105 (`16fc774`):**
  - `compiler/tests/diff_js_core.ts`: switched `Tco.Sum`, `Tco.Cap`, `Tco.Match` to `level L1`.
  - `compiler/tests/bench_js_v1.ts`: added `decreases n` to the 3 `bench_loop` helpers (cores stay `level L3`; emitted JS byte-identical).
  - `compiler/tests/fuzz_typecheck.ts`: allowlisted `MissingDecreases` / `RecursiveFnAsValueForbidden` when every `tautc` diagnostic is one of those two Phase 2 codes.
- **Commit 107:**
  - `compiler/tests/diff_opus_probes.ts`: allowlisted `MissingDecreases` strictly on the 3 `polyrec` L2/L3 cases (`d:polyrec-swap`, `d:polyrec-swap-ret`, `d:polyrec-grow`).
  - `compiler/tests/diff_gate2_probes.ts`: set `ASTRA_LOOP` / `ASTRA_EXTRA` / `MORECHECKS_SRC` recursive fixtures to `level L1`.
  - `compiler/tests/fuzz_codegen.ts`: set `tco-capture` and `tail-call-arg-order` generator templates to `level L1`.
  - `compiler/tests/fuzz_typecheck.ts`: extended allowlist for L2/L3 `RecursiveFnAsValueForbidden` + direct `'Never'`/`'<error>'` poison cascade.

---

## 6. Pending Commit 107 Hygiene Note

- `@git-keeper` will bump `COMPILER_CACHE_VERSION` from `"tautc-phase2-c106"` to `"tautc-phase2-c107"` in `compiler/pkg/taut_cache/src/fingerprints.blood` and `compiler/pkg/taut_cache/src/cache_tests.blood` when committing Commit 107, then re-run `blood check --all-errors` and `blood test` (`86/86`).
