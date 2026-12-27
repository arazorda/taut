# Taut Phase 2 Exit-Gate Report (`tautc` Native Blood L2/L3 Verifier, Machine Export & Governance CLI)

> **Status:** **PASS — 54/54 exit-gate steps green (`45/45` Phase 1 + `9/9` Phase 2, `204.6 s` total) — Release Candidate (Commit 115)**
> **Commit Series:**
> - **Commit 104 (`8b9a764`):** `taut_verify` SMT-LIB2 / persistent Z3 / Octagon DBM foundation + Phase 2 syntax & L2/L3 static checks (`taut_typecheck/src/l2_checks.blood`)
> - **Commit 105 (`16fc774`):** Native VIR & Z3/Octagon VC generator (`vir.blood`, `vcgen.blood` — 3 Phase 0B cores bare `Proved` L3), `pub export machine` ESM + `.d.ts` (`emit_machine.blood`, `checkout_machine.tt`, `diff_machine.ts`), and Phase 1 §7 backlog cleanups
> - **Commit 106 (`c3d31a8`):** `.tmi` v2 FP#7 proof cache (`taut_cache`), deterministic contract lockfile (`lockfile.blood`), strict `Equivalent`-only Z3 `audit --diff` (`audit_diff.blood`), mutation testing (`mutate.blood`), `Checkout.Machine` bare `Proved` L3 (30/30 VCs), and Phase 2 CLI (`verify_cli.blood`)
> - **Commit 107 (`a863c46`):** Import-alias disambiguation (`resolve_callee_fn`), `Adv.Term` replay divergence guard, `diff_verify.ts`, `run_phase2_gate.ts`, Phase 1 L2/L3 suite adaptations, and `PHASE2_REPORT.md`
> - **Commit 108 (`16acbaa`):** External freeze-audit hardening (fail-closed VCGen, canonical-type `SmtTypeEncoder` keys, Tarjan SCC mutual-recursion `decreases` + project-wide replay guard, transitive `ProvedModulo` + two-phase lemma soundness, `Decimal`/`Int32`/`WrapInt32` numerics, full narrowing incl. `bad_tup` + Z3 inhabitation + `ContractWD`, `ForeignFnDecl` `foreign_clauses` fix, `machine`/private-helper/waiver `audit_diff`, multi-occurrence `mutate-spec`, escaping recursive-`Tot` lambda check, ghost `use_lemma` erasure, `emit_machine` / `dts` fixes, `--ci` codegen cache bypass, and PID-scoped zombie `z3` checks)
> - **Commit 109 (`9df9c74`):** Final Phase 2 soundness & completeness closure (uniform `is_fail`/`may_fail` propagation, negated literals & fail-closed dynamic rounding / `sum_by` callbacks, defining-module-scoped lookups, `Domain` & ADT payload invariants + recursive narrowing + `prefix_sum_by` bounds, contract-recursion SCCs + `taut_interp` call-depth cap, `TopDecl.Machine` verification + full FFI package/signature + transitive `body_deps_hash` lockfile/audit_diff, lexer-aware compact `mutate.blood`, imported recursive-`Tot` lambda check, `dts.blood` primitive `Readonly` fix, and `tautc lock` error exit)
> - **Commit 110 (`d7c2ac2`):** Structural fail-closed closure (centralized `check_subexpr_fail` & `wrap_outcome == false` nested `if/else`, exhaustive `PatKind.StrLit`, user-before-Core builtin resolution, `sym_exec_inv_expr` `mod_idx`/`all_reports` swap, full `resolve_syntax_ty_opt` + quantifier-free `emit_array_ty_check_d` + `TypeKind.Adt` narrowing + generic `Struct`/`Adt` type-arg substitution in `vir.blood`, `TopDecl.Machine` lambdas + `TopDecl.Let` initializers + module failure downgrade + `mod_evidence_tag` `!mrep.all_proved`, non-circular `Domain` WD + named `spec fn` `sum_by`/`prefix_sum_by` callback WD, transitive `machine_fn_target_hash` / `TopDecl.Let` / `TopDecl.Assume` body lockfile & public-fn `L2 -> L3` `audit_diff`, `TypeRejected`-excluded `mutate.blood` with unspaced `b:y` & single-line bodies, `dts.blood` `TypeKind.Opaque` unwrap, and `eval.blood` zero-stmt `CoreExpr.Block` O(1) unwrap enabling `deep(60) == 60`)
> - **Commit 111 (`a1e6d40`):** Final 6 surgical soundness fixes (fail-closed depth caps in `emit_ty_check_vcs_d`/`emit_array_ty_check_d`/`TypeKind.Adt` with depth-free `Outcome` unwrap, recursive `subst_ty_params_pool` + call-site `lookup_call_inst_params` instantiation, effectful `foreign fn` fresh symbols + `ProvedModulo` tainting, remaining `check_subexpr_fail` sites in `sym_exec_fold`/`sym_exec_call_builtin`/`ExprKind.Tuple` fast-paths, `TopDecl.Machine` `init`/`update` return narrowing + `assumed_deps`/`unverified_deps` checks, and `mutate.blood` literal string/bool field mutations)
> - **Commit 112 (`afb06c3`):** All 8 scoped Commit 111 regression fixes + bonus cleanups (recursive lexical `info_idx_s` + `format_type_subst` in `vir.blood` + nullary ADT ctor coercion + `project_ctor_field`/`ite`-splitting/`known_other_ctor`, scoped `is_foreign_fn_callee` + `find_foreign_fn_param_types` arg narrowing + `extra_axioms` return invariants, caller-scoped rigid `TypeVar` pass-through, `TopDecl.Machine` tuple `state` & unannotated tuple-var `update`, `TopDecl.Assume` sig/transitive deps & inline `assume` preservation in `lockfile.blood`, decl-skipping single-line `fn` scanner in `mutate.blood`, `is_known_exact_ty_owner` hardening, and `Array.fold` invariant `check_subexpr_fail`)
> - **Commit 113 (`831f2b7`):** Final 5 tiny surgical fixes (`record_cache` + `Record` in `format_type_subst`/`same_canonical_ty`, `TopDecl.Assume` `requires`/`ensures` transitive helper deps, exact `!is_decl` inline assume dedup, multiline single-expression `fn` scanner in `mutate.blood`, and `ite` recursion in `is_known_exact_ty_owner`)
> - **Commit 114 (`c8ffcdf`):** Final 2 tiny surgical fixes (untruncated single-path `DefId`-qualified `format_type_subst` in `vir.blood` + generic `Struct` record substitution/coercion in `vcgen.blood`, and `mutate.blood` comment/`let`/`assume`/multiline-`->` header guards; `COMPILER_CACHE_VERSION = "tautc-phase2-c114"`)
> - **Commit 115 (this commit):** AST-span `mutate.blood` rewrite (`taut_syntax.parse_module` `TopDecl.Fn` `FnModifier.Fn` body spans + `TopDecl.Error` variant extraction + `--`/`\\`/`"..."` comment/string skipping across all scanners; `COMPILER_CACHE_VERSION = "tautc-phase2-c115"`)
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
| `taut_verify/src/vir.blood` | 1,908 | Target-neutral Verification IR, report types, canonical structurally-cached `SmtTypeEncoder` (`err`/`struct`/`adt`/`outcome`/`tuple`/`record`/`array` via untruncated `DefId`-qualified `format_type_subst` + lexical `info_idx_s`), `SpecMirrorsBody` checker, compact JSON dumpers (`dump_verify_report_json`, `dump_project_verify_json`) |
| `taut_verify/src/vcgen.blood` | 7,465 | Full path-sensitive VC generator & verifier (`verify_source`, `verify_source_fn`, `verify_project`): L2 safety VCs, L3 functional VCs (`ensures`, `proof fn`, `proof law`, `use_lemma`, `@commutative`, per-alternative `PatKind.Or`), `Array.fold` invariants + `prefix_sum_by`/`sum_by`, `Decimal.mul_int`/`mul`/`div` rounding, `ExprKind.Array`, `Match` payload invariants, import-alias-disambiguated cross-module callee lookup, `ProvedModulo` taint, anti-gaming (`vacuity`, `ok_reachable`, `determinacy` w/ `unspecified`), `taut_interp` concrete counterexample replay (`ModularSpecGap`, guarded against unproved `Decreases`) |
| `taut_verify/src/lockfile.blood` | 1,632 | Deterministic canonical `taut.contracts.lock` (`ContractLockfile`, `build_module_lock`, `serialize_lockfile`, `parse_lockfile_checked`, `hash_lockfile`): SHA-256 hashes over `domains`, `structs`, `opaques`, `adts`, `errors`, `machines`, `invariants`, `ffi_approvals`, `is_remote`, `unchecked_export`, `fails`, `uses`, contracts, and deps — excluding private functions & private helper `uses` |
| `taut_verify/src/audit_diff.blood` | 1,057 | Strict `Equivalent`-only Z3 semantic contract differ (`diff_project_contracts`, `diff_source_contracts`, `diff_lockfiles_metadata`, `dump_semantic_diff_json`): dual-entailment queries lowering `old` strictly under `old_tc.env` and `new` strictly under `new_tc.env`; `AUTO-APPROVED` only on `Equivalent` + `Complete` + bare `Proved` L3 + zero metadata/trust widening |
| `taut_verify/src/mutate.blood` | 645 | Multi-module/multi-function contract & body mutation tester (`mutate_spec_project`, `mutate_spec_source`, `dump_mutate_report_json`): AST-span `TopDecl.Fn` (`FnModifier.Fn`) body bounds & `TopDecl.Error` variant extraction, `--`/`\\`/`"..."` comment/string skipping, refuses broken or unproved baselines (`0/0`, never fake `100%`) |
| `taut_verify/src/verify_tests.blood` | 3,125 | 34 unit/integration tests (all 4 cores, 5-seed stability, adversarial/anti-gaming, `lockfile`, `audit_diff`, `mutate`, multi-module alias disambiguation, `Adv.Term` replay guard, c108–c115 soundness & must-prove regressions) |
| `taut_typecheck/src/l2_checks.blood` | 1,398 | Static L2/L3 enforcement (`MissingDecreases`, `NegativeRecursion`, `RecursiveFnAsValueForbidden`, `spec`/`proof`/`law` purity & cycle checks) |
| `taut_cache` (FP#7, `.tmi` v2) | — | `compute_fp_proof_local`, `compute_fp_assurance_transitive`, `can_reuse_local_proof` (`--ci` unconditionally returns `false`; `--z3-only` rejects octagon cache; verify-only `fp_codegen = zero_digest()`) |
| `taut_js/src/emit_machine.blood` | 502 | `pub export machine` ESM + `.d.ts` generator (`getSnapshot`/`getServerSnapshot`/`dispatch`/`subscribe`, `WeakMap` subtree identity, deep-frozen detached snapshots, FIFO re-entrant dispatch, React `useSyncExternalStore` compatible) |
| `taut_driver/src/verify_cli.blood` | 1,085 | Phase 2 CLI subcommands: `tautc verify`, `tautc lock`, `tautc audit --diff`, `tautc mutate-spec`, `tautc build --js --verified` |

---

## 2. Compiler Health, Sanitizers, Release Binary & Benchmarks

| Gate | Command / Metric | Measured Result | Target | Status |
|---|---|---|---|---|
| Static check | `blood check --all-errors` | `ok: check` | 0 errors | PASS |
| Unit tests | `blood test` (incl. `34/34` `taut_verify`, `4/4` `taut_interp`) | **`105/105 passed`** (`0` fail/skip/refused) | 100% pass | PASS |
| ASan | `blood test --asan` | **`105/105 passed`** (`0` leaks/ASan issues) | 0 ASan issues | PASS |
| UBSan | `blood test --ubsan` | **`105/105 passed`** (`0` UB) | 0 UBSan issues | PASS |
| Release binary size | `blood build --release --opt 3 --lto thin taut_driver.main` | **`6.36 MiB`** (`<= 8 MiB`) | `<= 8 MiB` | PASS |
| Dynamic linkage | `otool -L` | `/usr/lib/libSystem.B.dylib` only | libc-only | PASS |
| Build time / RSS | `run_phase2_gate.ts` release build | warm **`595 ms`**, **`peakRSS = 294.5 MiB`** (cold clean-archive: `~15 s`, `~1.3 GiB`) | measured | PASS |
| Zombie Z3 check | PID-scoped descendant check (`ps -eo pid,ppid,comm`) | **`0` zombie processes** | `0` | PASS |
| Bun benchmarks (`JSC`) | `bench_js_v1.ts` (6/6) | **`peak = 1.93x`** (`ledger(f): 1.20x`, `inventory(f): 1.85x`, `invoice(f): 1.23x`, `ledger(i): 1.93x`, `inventory(i): 1.25x`, `invoice(i): 1.21x`) | `<= 2.00x` | PASS |
| Node benchmarks (`V8`) | `bench_js_v1.ts` (6/6) | **`peak = 1.91x`** (`ledger(f): 1.33x`, `inventory(f): 1.58x`, `invoice(f): 1.30x`, `ledger(i): 1.43x`, `inventory(i): 1.82x`, `invoice(i): 1.91x`) | `<= 2.00x` | PASS |

---

## 3. Master Phase 2 Exit Gate (`bun run test:phase2` — `54/54` Steps, `204.6 s`)

### 3.1 Phase 2 Verification & Machine Steps (`9/9` PASS)

| Step | Runtime / Mode | Measured Result | Status |
|---|---|---|---|
| `diff_verify.ts` (incl. §6 c108–§13 c115) | Bun 1.4.5 (JSC) | `PASS` (`87/87`), `zombieZ3: 0` (`6,652 ms`) | PASS |
| `diff_verify.ts` (incl. §6 c108–§13 c115) | Node v26.15.1 (V8) | `PASS` (`87/87`), `zombieZ3: 0` (`6,720 ms`) | PASS |
| `diff_machine.ts` | Bun 1.4.5 (JSC) | `PASS`, `tscStrict = OK` (`1,624 ms`) | PASS |
| `diff_machine.ts` | Node v26.15.1 (V8) | `PASS`, `tscStrict = OK` (`1,689 ms`) | PASS |
| `build --js --verified --ci` | `ledger.tt` (`Billing.Ledger`) | `PASS` (`62 ms`, `node import OK`) | PASS |
| `build --js --verified --ci` | `inventory.tt` (`Inventory.Reserve`) | `PASS` (`55 ms`, `node import OK`) | PASS |
| `build --js --verified --ci` | `invoice.tt` (`Billing.Invoice`) | `PASS` (`150 ms`, `node import OK`) | PASS |
| `build --js --verified --ci` | `checkout_machine.tt` (`Checkout.Machine`) | `PASS` (`101 ms`, `node import OK`) | PASS |
| Zombie `z3` check | PID-scoped runner tree (`ps -eo pid,ppid,comm`) | `PASS` (`0`) | PASS |

### 3.2 Phase 1 Regression Steps (`45/45` PASS, Dual-Runtime Bun & Node)

- `diff_numerics.ts`, `diff_syntax.ts`, `diff_resolve.ts`, `diff_typecheck_decls.ts`, `diff_typecheck.ts`, `diff_corpus.ts`, `diff_opus_probes.ts`, `diff_l1_trust.ts`, `diff_eval.ts` (`818`), `diff_js_core.ts`, `diff_js_boundary.ts`, `diff_gate2_probes.ts` (`1,328`), `diff_matrix.ts` (`2,506`), `fuzz_typecheck.ts` (`4` seeds, `0` uns/`0` fr/`0` cr), `fuzz_codegen.ts` (`500`, `0` disc) & `--no-specs` (`447`, `0` disc), `diff_cache.ts` (warm `1 ms`, body `3 ms`), `diff_audit_cli.ts`, plus `blood check --all-errors`, `blood test`/`--asan`/`--ubsan` (`105/105`), release build (`6.36 MiB` libc-only), and `bench_js_v1.ts` (`12/12 <= 2.00x`).

---

## 4. `SPEC.md` §8 Phase 2 Exit-Gate Checklist

- [x] **4 L3 cores bare `Proved` + 5-seed Z3 stability (`0, 1, 7, 42, 999` → `20/20`)**:
  - `phase0/0b-verify/cores/ledger.tt` (`Billing.Ledger.transfer`, `SpecMirrorsBody`: `[0]`, `hasIndependentEnsures: true`)
  - `phase0/0b-verify/cores/inventory.tt` (`Inventory.Reserve.reserve`, `SpecMirrorsBody`: `[0]`, `hasIndependentEnsures: true`)
  - `phase0/0b-verify/cores/invoice.tt` (`Billing.Invoice.compute_totals`, `Array.fold` + `prefix_sum_by` + `sum_by` + `Decimal.mul_int`/`mul`)
  - `compiler/tests/phase2_cores/checkout_machine.tt` (`Checkout.Machine.init` `6` + `update` `24` = `30/30` VCs, incl. `Array.len(state.items) < Array.MAX_LEN` guard caught during Milestone 2.4)
  - Differential match against frozen `phase0/0b-verify` on the 3 frozen cores (`Proved`, `Complete`).
  - All 4 cores pass under default (Octagon + Z3), `--z3-only` (`0` octagon discharges), and `--ci` (`0` octagon discharges, `0` cache hits).
- [x] **Headless `Checkout.Machine` + React `useSyncExternalStore` + `tsc --noEmit --strict`**: `Object.is` snapshot stability, `WeakMap` subtree identity preservation, deep-frozen detached snapshots (hostile mutation throws `TypeError`), SSR `getServerSnapshot`, FIFO re-entrant dispatch, invalid/proto-polluted rejection, double-pay blocking, stale `(op_key, gen)` rejection, `Ambiguous` retry reusing exact `op_key` & `amount`.
- [x] **Full Adversarial Verifier Suite (`diff_verify.ts` `87/87` on Bun & Node)**: `IntOverflow`, `DivByZero`, `ArrayBounds`, `ArrayMaxLen`, `DomainBound`, `Decimal` div-by-zero, `ContractWD` (`1/x - 1/x`), `MissingDecreases` (direct & mutual), non-decreasing `Decreases` (`Adv.Term`, replay divergence guard), `NegativeRecursion`, `RecursiveFnAsValueForbidden`, circular `spec fn`/`proof fn`/`proof law`, `Vacuous`, unreachable `Ok`, `Underdetermined` `@complete` (and `unspecified` waivers), `ModularSpecGap` concrete `taut_interp` replay, and transitive `ProvedModulo` taint (cold & warm `verify` and `build --js --verified` refuse `ProvedModulo`).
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

## 6. Commit 108 External Freeze-Audit Hardening Summary

- **Fail-closed VCGen (`vcgen.blood`):** added `has_unknown` + `sym_unknown` (eliminated silent `smt_int(0)` fallbacks), modelled `ExprKind.Index`, `Array.set`, and `Int.div_euclid`, fixed standalone `if` fallthrough & statement-position `if/else`/`match` `fail` propagation, fixed `ExprKind.Assume` value return (`assume("id") val`), and failed closed on `!ok_reach.passed` and `DeterminacyStatus.Unknown`.
- **Canonical-type `SmtTypeEncoder` keys (`vir.blood`):** keyed `array_cache`, `struct_cache`, `adt_cache`, `outcome_cache`, and `tuple_cache` by canonical `taut_typecheck.format_type` strings (`Map<str, u32>`), preventing invariant leaks across `Array(Small)`/`Array(Int)` and `(Small, Small)`/`(Int, Int)`.
- **Mutual-recursion SCC `decreases` & replay guard (`vcgen.blood`):** Tarjan SCC (`compute_fn_sccs`) emits `Decreases` VCs on every intra-SCC edge; `verify_project` guards `replay_refuted_vcs_project` project-wide whenever any `Decreases` VC is unproved.
- **Transitive `ProvedModulo` & lemma soundness (`vcgen.blood`):** two-phase verification verifies `proof fn`/`proof law` first so `use_lemma` only injects `ensures` of `Proved`/`ProvedModulo` lemmas (never `Refuted`/`Unknown`); fixed-point pass `propagate_transitive_deps` propagates `assumed_deps`/`unverified_deps`/`ProvedModulo` transitively across the call graph.
- **Exact numerics (`vcgen.blood`):** `Decimal.mul_int`/`Decimal.mul` 53-bit overflow VCs, `Decimal.div` exact `10^(s_to+sb-sa)` rescaling + `divisor != 0` + overflow VC, `Int32.MIN / -1` overflow VC, and `WrapInt32` `bvsdiv`/`bvsrem` with `rhs != 0`.
- **Narrowing, invariants, folds & attributes (`vcgen.blood`):** narrowing `emit_ty_check_vcs` on annotated `let`, call args, positional ADT ctor args, `Array` elements, and `Tuple` elements (incl. `bad_tup` expected-sort handling); cross-module `find_type_decl_invariants` + `StructLit` invariant checks inside `ensures`; real Z3 `ContractWD` + `inhabitation` SAT checks on all `struct`/`opaque` invariants; `Array.fold` `step` safety without `invariant`, invariant `ContractWD`, and path-scoped post-invariant; `Array.sum_by`/`prefix_sum_by` callback WD + `Unary` in `norm_cb_body`; nested `PatKind.Or` Cartesian product; `@complete` without `ensures`; `@commutative` precondition symmetry.
- **Lockfile, audit diff & mutation testing (`lockfile.blood`, `audit_diff.blood`, `mutate.blood`):** fixed `ForeignFnDecl` clause reads (`ast.foreign_clauses`), included `machine` `init`/`update` and `deps_hash`, blocked `ExposureChanged`/`EvidenceNotProved`/`WaiverAdded`/`UnderdeterminedBodyChange` and 0-pub-fn module-level `realm`/`level`/`types`/`invariants` changes, and mutated all relational/arithmetic occurrences per body up to `max_mutants`.
- **Typecheck, interp, JS & driver (`taut_typecheck`, `taut_interp`, `taut_js`, `taut_driver`):** `RecursiveFnAsValueForbidden` for escaping lambdas wrapping recursive `Tot` SCCs (`B14.1`), 1-segment `PathExpr` in mutual `spec`/`proof`/`law` cycle checks, ghost `use_lemma` erasure in both `taut_interp` and `taut_js`, `readonly (${cmd_t})[]` + `Pass 2b` foreign `machine` types in `dts.blood`, nullary mixed-ADT singleton identity + entry-array `_subs` + exception-isolating `_notify` in `emit_machine.blood`, `--ci` complete codegen cache bypass in `main.blood`, and PID-scoped descendant `z3` checks in `diff_verify.ts` and `run_phase2_gate.ts`.
- **Commit 108 cache bump:** `@git-keeper` bumped `COMPILER_CACHE_VERSION` to `"tautc-phase2-c108"` in `16acbaa`.

---

## 7. Commit 109 Final Phase 2 Soundness & Completeness Closure

- **Uniform `is_fail`/`may_fail` propagation (`vcgen.blood`):** propagates `is_fail` and `may_fail` through `StmtKind.Let` (incl. `let _ = ...`), `StmtKind.Expr` (`If`, `Match`, `Block`, `Fail`), and value-position `If`/`Match`, without double-wrapping `Outcome`.
- **Negated literals & fail-closed rounding / callbacks (`vcgen.blood`):** `Unary(Neg)` reads `expr_ty` first to preserve `Decimal53(scale)`, `WrapInt32`, and `Int32`; `parse_round_mode_expr_opt` fails closed to `sym_unknown` (with basic rep bounds via `emit_type_bounds_only` so downstream rep checks stay `Unknown`, not spurious `Refuted`); `canon_cb_key_opt`/`norm_cb_body_opt` assign fresh `CB_FRESH_<n>` for non-lambdas, free/captured vars, or unhandled exprs (and serialize `TupleIndex`).
- **Defining-module-scoped lookups (`vcgen.blood`):** `find_type_decl_invariants` looks up strictly `def_mod_idx` via `path_to_ast` (`0=struct, 1=opaque, 2=domain`); `get_domain_const` and `resolve_syntax_ty_opt` resolve strictly via `ctx.mod_idx` and `ctx.ast.imports` (incl. short-tail aliases & ambiguity guard); UFs named `uf_${def_mod}_${tail}`; `from_int`/`from_decimal` only trigger on real `DomainDef`s and emit `DomainBound`/`ContractWD` inside contracts.
- **Narrowing, `Domain`/ADT invariants, `prefix_sum_by`, contract SCCs & `Machine` (`vcgen.blood`):** `Domain` invariants emitted in both `emit_type_invariants` and `emit_ty_check_vcs_d`, guarded payload invariants for user `TypeKind.Adt` values, recursive `emit_ty_check_vcs_d` into `Struct`/`Tuple`/`Record`, `Array.push` & `RecordLit` & `PatKind.Wildcard` (`let _: Small`) narrowing, `Array.prefix_sum_by` bounds VC, `compute_fn_sccs` scanning `requires`/`ensures`/`decreases`, inhabitation failing closed on `has_unknown`, and `TopDecl.Machine` `init`/`update` safety VCs.
- **Lockfile, audit diff & compact mutation (`lockfile.blood`, `audit_diff.blood`, `mutate.blood`):** full npm `pkg_name` + foreign fn signature (`params`/`positional`/`ret`/`fails`/`uses`) + clauses in `FfiApprovalLock`; transitive `compute_fn_deps_hash_mode` split into `contract_deps_hash` (`req`/`ens`) and `body_deps_hash` (`body`, catching `f -> g -> h` without churning `contract_hash` on private helper `uses`); resolved `machine` `init`/`update` target fn hashing; waiver diff (incl. removal), bidirectional `idempotent`/count `ffi_approvals` diff, and bidirectional 0-pub-fn level checks (`L2 -> L3`); lexer-aware operator scanner mutating spaced & unspaced `y+1`, `+`/`-`/`*`/`/`/`%`, `<`/`<=`/`>`/`>=`/`==`/`!=` while skipping comments, strings, `=>`, `->`, `..`, `&&`, `||`, and unary `-`.
- **Typecheck, interp, JS & driver (`taut_typecheck`, `taut_interp`, `taut_js`, `taut_driver`):** imported recursive `Tot` fn check inside escaping L2/L3 lambdas (`B14.1`), `taut_interp` `MAX_CALL_DEPTH = 64` / `MAX_EVAL_DEPTH = 240` with `@inline(never)` arm outlining (`Astra #1`, zero SIGSEGV), `dts.blood` `dts_is_primitive_or_branded` avoiding `Readonly<...>` on branded primitives (`Decimal53(2)`, `Astra #7`), and `tautc lock` non-zero exit without writing an empty lockfile on parse/typecheck errors (`Opus D`).
- **Commit 109 Hygiene Note:** `@git-keeper` bumped `COMPILER_CACHE_VERSION` to `"tautc-phase2-c109"` in `9df9c74`.

---

## 8. Commit 110 Structural Fail-Closed Closure

- **Fail-closed VCGen & exhaustive patterns (`vcgen.blood`):** centralized `check_subexpr_fail` across call args, `Unary`/`Not`, `&&`/`||`, `Binary`, `Array`, `Tuple`, `Index`, `TupleIndex`, `Field`, `StructLit`/`RecordLit` (incl. spreads/fields), `sym_exec_ctor_call`, and `@commutative` `swapped_r`; failed closed on `wrap_outcome == false` nested-block `if/else` with `may_fail`/failing continuation (`Outcome`-wrapped `ok_cont`); added `PatKind.StrLit` matching in `sym_exec_pat_match` (all 10 variants exhaustive, dead `_ =>` arm removed).
- **Scoping & narrowing (`vcgen.blood`, `vir.blood`):** resolved user callees BEFORE Core builtin matching (unless `Core.` prefixed) so `Lib.Array.len` is never hijacked; fixed `sym_exec_inv_expr` to swap `ctx.mod_idx` and index `all_reports[def_mod_idx]`; extended `resolve_syntax_ty_opt` to `Array`, `Tuple`, `Record`, and generic `Opaque`/`Struct`/`Adt` (explicit `let` annotation resolving to `None` fails closed); added quantifier-free `emit_array_ty_check_d` (walking `store` chains, unwrapping `Outcome_ok_val(Outcome_ok(...))`, skipping exact-type `Sym`/non-`Outcome` field accessors via `is_known_exact_ty_expr`), `TypeKind.Adt` guarded payload narrowing, and `subst_direct_ty_param` for generic `Struct`/`Adt` payload fields in `vir.blood`.
- **Module-level verification & WD (`vcgen.blood`, `verify_cli.blood`):** `TopDecl.Machine` binds lambda params with invariants and checks `has_unknown || cur_fn_uses_assume`; verifies `TopDecl.Let` initializers; downgrades `fn_reports[0].status` on module-level failure; `mod_evidence_tag` returns `EVIDENCE_REFUTED` immediately when `!mrep.all_proved` (blocking FP#7 cache poisoning); `TopDecl.Domain` checks `base_ty` + range bounds only before `ContractWD` on `dd.invariants` (no circular self-assumption); `Array.sum_by`/`prefix_sum_by` check named `spec fn` callback `requires` + body WD (or fail closed if unresolved).
- **Lockfile, audit diff, mutation & JS/interp (`lockfile.blood`, `audit_diff.blood`, `mutate.blood`, `dts.blood`, `eval.blood`):** transitive `machine_fn_target_hash` helper closure (`(start)`, `fn => priv_upd(...)`); `TopDecl.Let` & full `TopDecl.Assume` body hashing + 0-pub-fn `assumes` diff; public-fn `L2 -> L3` upgrade blocked; `TypeRejected` excluded from `mutate.blood` `total`/`killed`/`kill_rate_pct` with unspaced `b:y`, `0`/`""`/`false` variants, and single-line fn bodies; `dts_is_primitive_or_branded` unwraps `TypeKind.Opaque` (primitive/branded opaque states omit `Readonly<...>`); `eval.blood` unwraps zero-stmt `CoreExpr.Block` in O(1) (`deep(60) == 60`, `4/4` `taut_interp` normal/ASan/UBSan).
- **Commit 110 Hygiene Note:** `@git-keeper` bumped `COMPILER_CACHE_VERSION` to `"tautc-phase2-c110"` in `d7c2ac2`.

---

## 9. Commit 111 Final 6 Surgical Soundness Fixes

- **Fail-closed depth caps (`vcgen.blood`):** raised `emit_ty_check_vcs_d` & `emit_array_ty_check_d` caps to `depth > 12u32` and `TypeKind.Adt` cap to `depth <= 8u32` — all set `ctx.has_unknown = true` when exceeded (never silent return); unwrapping `Outcome_ok_val(Outcome_ok(...))` in `emit_array_ty_check_d` no longer burns depth.
- **Recursive generic `TypeVar` substitution (`vir.blood`, `vcgen.blood`):** added `ty_contains_tyvar` and recursive `subst_ty_params_pool` across `Array`, `ArrayBuilder`, `Secret`, `Schema`, `Tuple`, `Record`, `Struct`, `Adt`, and `Opaque` (closing `Box(Small)` w/ `items: Array(a)` and `Nested(Small)` w/ `o: Opt(a)`); `sym_exec_user_fn_call` instantiates call-site parameter types via `TypeEnv.lookup_call_inst_params(ctx.tenv, ctx.mod_idx, expr_id)` and fails closed if any `TypeVar` remains (closing `idr(x: x + 1, n: 3)` returning `Small`).
- **Effectful `foreign fn` calls (`vcgen.blood`):** added `is_foreign_fn_callee` + `sym_exec_foreign_fn_call` in `ExprKind.Call`/`Pipe` — evaluates all args with `check_subexpr_fail`, emits a fresh unconstrained symbol per call (never a deterministic UF, so `Rnd.next(x) == Rnd.next(x)` is NOT `true`), emits basic `emit_type_invariants`, and taints `ctx.assumed_deps` + `ctx.unverified_deps` (`ProvedModulo`, never bare `Proved`).
- **Remaining `check_subexpr_fail` sites (`vcgen.blood`):** wired in `sym_exec_fold` (`arr_r`, `init_r`, `step_r`), all evaluated args of `sym_exec_call_builtin`, and both `ExprKind.Tuple` return fast-paths.
- **`TopDecl.Machine` return narrowing & dep tainting (`vcgen.blood`):** captures `init_r`/`upd_r`, calls `check_subexpr_fail` and `emit_ty_check_vcs` against `mc_state_ty` (skipping bare `Fn` refs) and `(mc_state_ty, Array(mc_cmd_ty))`; fails module verification if `mctx`/`lctx` has `assumed_deps.len() > 0 || unverified_deps.len() > 0`.
- **Literal record/struct field mutations (`mutate.blood`):** mutates literal string fields (`b: "k"` -> `b: ""`) and literal bool fields (`c: true` -> `c: false`, `c: false` -> `c: true`).
- **Commit 111 Hygiene Note:** `@git-keeper` bumped `COMPILER_CACHE_VERSION` to `"tautc-phase2-c111"` in `a1e6d40`.

---

## 10. Commit 112 Scoped Regression Fixes & Bonus Cleanups

- **Recursive lexical `info_idx_s` (`vir.blood`, `vcgen.blood`):** replaces shallow substitution with lexical `subst: [(str, TypeId)]` across `Array`, `Struct`, `Adt`, `Tuple`, and `Record` using `format_type_subst` cache keys (skipping `ty_map` when `has_free_subst`); adds `subst_ty_params_pool` inside `emit_type_invariants` for `Struct`/`Adt`; coerces nullary ADT ctors (`Opt.Non`) to `ef.sort`'s exact ctor symbol inside `sym_exec_struct_lit`; adds `same_canonical_ty`, `project_ctor_field`, `ite`-splitting, and `known_other_ctor` skipping in `emit_ty_check_vcs_d` so `use_nested_int`, `mk_nested_int`, `good_box`, `good_nested`, `pass_box`, `empty_box`, `none_nested`, and `checkout_machine.tt` (`678 ms -> 100 ms`) all prove `Proved`.
- **Scoped `foreign fn` resolution, arg narrowing & `extra_axioms` (`vcgen.blood`):** `is_foreign_fn_callee` restricts `ffi_bindings` match to `fb.mod_idx == ctx.mod_idx` so unrelated modules' `foreign fn Rnd.next` never hijack pure `Lib.Rnd.next`; `find_foreign_fn_param_types` + `emit_ty_check_vcs` narrow every foreign call arg (`Pp.g(x: x + 1)` -> `Refuted`); return type invariants emit into `ctx.extra_axioms` so branch-local calls stay `ProvedModulo`.
- **Caller-scoped rigid `TypeVar` pass-through (`vcgen.blood`):** fails closed only when a generic callee lacks `lookup_call_inst_params` or an instantiated param's `TypeVar` differs from the arg's exact `TypeVar` (`wrap_poly` -> `Proved`, `idr_bad` -> NOT `Proved`).
- **`TopDecl.Machine` tuple `init` & unannotated tuple-var `update` (`vcgen.blood`):** treats `init` as `(state, Array(cmd))` only when `init_r.ty != mc_state_ty` and elem 1 is an `Array` (`state: (Int, Int)` w/ `init: (1, 2)` -> `Proved`); projects tuple elements via `upd_r.ty`/`init_r.ty` accessors against `mc_state_ty` and `Array(mc_cmd_ty)` (no tuple sort mismatch).
- **Lockfile & mutation scanner (`lockfile.blood`, `mutate.blood`):** hashes `TopDecl.Assume` params, return type, and transitive local helper deps via `machine_fn_target_hash` and preserves both `TopDecl.Assume` and inline `assume("...")` entries; skips `domain`/`type`/`opaque`/`error`/`struct` decl lines so a preceding `pub domain Small` never hides a following single-line `weak` function.
- **Bonus cleanups (`vcgen.blood`):** `is_known_exact_ty_owner` ensures `is_known_exact_ty_expr` never trusts field accessors on freshly constructed records/ADTs (`bad_rec` -> NOT `Proved`); adds `check_subexpr_fail(mut ctx, step_r)` on the `Array.fold` with-`invariant` branch.
- **Cache version:** `COMPILER_CACHE_VERSION = "tautc-phase2-c112"` in `afb06c3`.

---

## 11. Commit 113 Final 5 Surgical Fixes

- **Canonical `record_cache` + `Record` typing (`vir.blood`, `vcgen.blood`):** adds `record_cache: Map<str, u32>` keyed by sorted `format_type_subst`, a recursive `TypeKind.Record` arm in `format_type_subst`, and `(Record, Record)` equality in `same_canonical_ty` (`pass_rec`, `wrap_rec`, `empty_rec`, `lit_rec`, `wrap_rec2`, and `wrap_rs` all prove `Proved`; `bad_rec_nest` stays NOT `Proved`).
- **`TopDecl.Assume` `requires`/`ensures` helper deps (`lockfile.blood`):** hashes `ad.req_clauses` and `ad.ens_clauses` via `machine_fn_target_hash` so editing a `spec fn` referenced from an `assume` contract blocks `audit --diff`.
- **Exact inline vs declaration assumption dedup (`lockfile.blood`):** checks `!tenv.assumes[ai].is_decl` and exact name equality (no prefix matching) so `"review"` and `"review:one"` are both retained in `lockfile.assumptions`.
- **Multiline single-expression `fn` scanner (`mutate.blood`):** removes same-line `hdr.contains("fn ")` requirement in `p_eq_sp` while continuing to skip `domain`/`type`/`opaque`/`error`/`struct` decl lines.
- **`ite` recursion in `is_known_exact_ty_owner` (`vcgen.blood`):** checks both `ite` branches recursively so `Row { items: (if b { r } else { q }).items }` proves `Proved`.
- **Cache version:** `COMPILER_CACHE_VERSION = "tautc-phase2-c113"` in `831f2b7`.

---

## 12. Commit 114 Final 2 Tiny Surgical Fixes

- **Untruncated single-path `format_type_subst` (`vir.blood`):** removes the `subst.len() == 0` short-circuit and formats every `TypeKind` directly with no 2,048-byte `MAX_FORMAT_BYTES` cutoff (`depth > 64`), canonical sorted `"{ fnm: ty, ... }"` for `Record`, and `DefId`-qualified nominal names (`Domain#<def>:<name>`, `Struct#<def>:<name>`, `Adt#<def>:<name>`, `Opaque#<def>:<name>`). 140-field records differing only at `z: Small` vs `z: Int` stay distinct (`bad_140` -> `Refuted`).
- **Generic `Struct` record substitution & coercion (`vcgen.blood`):** `sym_exec_struct_lit` substitutes generic `Struct` field types via `subst_ty_params_pool` before calling `emit_ty_check_vcs` and coerces freshly constructed record literals to `ef.sort`'s matching record constructor when field sorts match (`wrap_param`, `wrap_pair` -> `Proved`; `bad_small` -> NOT `Proved`).
- **`mutate.blood` header guards:** `p_eq_sp` requires `fn ` while skipping `--`/`let `/`assume `; `p_eq_line` matches `->` while skipping `--`/decls/`let `/`assume `; `p_eq_nl` and `p_blk` skip `--`/`let `/`assume ` (comments and `pub let` produce `survived == 0`; all multiline single-expr `weak` forms produce `survived >= 1`).
- **Cache version:** `COMPILER_CACHE_VERSION = "tautc-phase2-c114"` in `c8ffcdf`.

---

## 13. Commit 115 AST-Span `mutate.blood` Rewrite

- **AST-driven body spans (`mutate.blood`):** replaces the brittle line-based body-finding loop (`p_eq_line`, `p_eq_sp`, `p_eq_nl`, `p_blk`) and dead `find_substr_after` with `taut_syntax.parse_module(src, false)` (returning empty `Vec.new()` on `SyntaxDiag`, never faking `100%`). Iterates `ast.decls` for executable `TopDecl.Fn(fd)` (`fd.modifier is taut_syntax.FnModifier.Fn && fd.body != taut_syntax.NO_ID`) and restricts all 6 mutant scanners strictly to clamped `ast.exprs[fd.body.to_u64()].span` byte bounds `[body_start..body_end]` (excluding `spec fn`, `proof fn`, `proof law`, `remote`, comments, `pub let`, `pub domain`, and `assume`).
- **Taut comment/string skipping & AST error variants (`mutate.blood`):** adds `skip_comment_or_str` and `find_code_substr_after` to skip Taut `--` line comments, `\\` multiline string lines, and `"..."` string literals (with `\` escapes) across operator scanner 1 and sub-scanners 2–6 (replacing the old `//` check); collects `err_vars` directly from `TopDecl.Error` in `ast.decls` instead of scanning raw `"| "`.
- **Tests (`verify_tests.blood`, `diff_verify.ts`):** fixes invalid `//` comment in `verify_c109` `unsp_src` to `--`; adds `verify_c115_ast_span_mutate_comments_and_multiline` (`34/34` `taut_verify` normal/ASan/UBSan) and `diff_verify.ts` §13 (`commit115`, `87/87` Bun & Node) covering multiline `->\n  Array(Int) = ...`, trailing `--` comments before `\n= ` and inside strong fn bodies, `outlet : Int` / `my_error : Int` params, leading decls/comments, `spec`/`proof` exclusion, and syntax-error rejection.
- **Cache version:** `COMPILER_CACHE_VERSION = "tautc-phase2-c115"` in `compiler/pkg/taut_cache/src/fingerprints.blood` and `compiler/pkg/taut_cache/src/cache_tests.blood`.
