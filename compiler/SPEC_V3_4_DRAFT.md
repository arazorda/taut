# Taut Language Specification — v3.4 Amendment Draft

> **Status:** Draft Amendment (Rev 2) to Frozen [`SPEC.md`](../SPEC.md) (**v3.3 — Frozen Phase-0 Baseline**)
> **Verification:** [RFC-0003](../research/RFC-0003-verification.md) replaces the level ladder, `ensures` on ordinary functions, `SpecMirrorsBody` grading, check erasure and automatic approval described here. Follow the RFC wherever they differ.
> **Purpose:** Formalizes the exact five language/compiler additions required for Phase 6 (`tautc` 6A–6H) without modifying frozen `SPEC.md` v3.3 until ratified.
> **Scope Discipline:** Every addition preserves v3.3's core invariants: zero-overhead pure sync JS (`uses {}` = `0 B`), 1-to-1 greppability (no barrels/aliases/cycles), fail-closed realm DAG, zero user type-level programming, zero global quantified SMT axioms, mandatory `UiMsg`/`ServerMsg` isolation, and strict `Equivalent`-only `taut audit --diff` auto-approval.

---

## Summary of Amendments to `SPEC.md` v3.3

| Section | Amends `SPEC.md` v3.3 | Summary |
|---|---|---|
| **§A** | §2.2, §5.1, §5.2, §4.5 | Capability operations (`cap ... { fn ... }`), `CapInfo.realm_mask`, non-dischargeable `Host` marker, `_ctx.caps` threading, `with_layer` / `Layer.merge` / `Layer.compose`, `Scope.on_exit` unconditional finalizers, and `Scope(r)`-bound scoped layers with capability region tainting. |
| **§B** | §2.2, §4.2.3, §4.5, §5.1, §6.2 | Rank-1 effect-row variables (`uses e`, `uses sync e`, `fails x`, `uses { Cap, ..e }`), strict error-row disjointness, call-site `_ctx` callback ABI + eta-adapters + 3-bit row specialization, and ANF `@transparent` inlining for non-recursive loop-free std HOFs. |
| **§C** | §4.5, §5.3, §7.2 | `realm shared` `auth Policy` declarations, `remote fn` `http`/`auth`/`status`/`idempotent` clauses, `Scope(r)`-bound SSE streaming `remote fn`, post-header SSE error/instance-ID framing, strict CSRF, and route-driven OpenAPI 3.1 emission. |
| **§D** | §2.2, §4.5, §7.1, §7.2 | `app` and keyed `subscriptions` declarations for `Taut UI` preserving mandatory `UiMsg`/`ServerMsg` split, `needs`/`on_defect`, `<Flags>.schema` ingress validation, and `(key, source_id)` subscription lifecycle. |
| **§E** | §2.2, §4.3, §4.5, §5.3, §6.1 | In-memory hash-pinned sidecar `std/<sha256>/` (`Core.*` + `Std.*`), std-only `intrinsic fn` with separated model/refinement/TCB tiers, `TMI_VERSION = 5` per-module proof cache, and `<Type>.schema` (`Schema(a, rd, re)`) + decode-only `ConfigSchema(T)`. |

### Contextual Keywords Added in v3.4 (Amends `SPEC.md` §2.2.2)
All new surface keywords are strictly **contextual** so ordinary field/parameter names remain legal:
- `provide` — only inside a `layer` body immediately before `{` (`provide { Cap: ... }`).
- `sync` — only inside a `uses` clause immediately before a row variable (`uses sync e`, `..sync e`).
- `http`, `auth`, `status`, `idempotent` — `auth` at top-level item start (`[pub] auth Policy ...`) and all four in `remote fn` signature clauses after the return type / `fails` / `uses` clauses.
- `public` — only immediately after `auth` in a `remote fn` header (`auth public`).
- `app` — only at top-level item start (`[pub] [export] app Name { ... }`).
- `intrinsic` — only before `fn` at top-level item start (`[pub] intrinsic fn ...`), valid solely in `std` root modules.
- `transparent` — only as a `@transparent` attribute on non-recursive, loop-free functions. Outside `std` the function must be `pub`.

### Comma & List Discipline (`SPEC.md` §2.2.2)
Throughout all v3.4 grammars, delimited comma-separated lists accept optional trailing commas on single-line forms (`(Entry ("," Entry)* [","])?`) and **require mandatory trailing commas** on multiline forms per `SPEC.md` §2.2.2.

---

## §A. Capability Operations, `Scope.on_exit` & `Scope(r)`-Bound Scoped Layers
*Amends `SPEC.md` §5.1 (Capabilities), §5.2 (Scopes & Static Layer DI), and §4.5 (`taut.contracts.lock`).*

### A.1 Grammar
```ebnf
CapDecl         ::= Attr* ["pub"] "cap" Ident [RealmClause] [CapBody]
RealmClause     ::= "in" "realm" RealmAtom ("|" RealmAtom)*
RealmAtom       ::= "shared" | "client" | "server"
CapBody         ::= "{" CapOpDecl* "}"
CapOpDecl       ::= ["pub"] "fn" Ident "(" ParamList? ")" "->" Type [FailsClause] [UsesClause]

LayerDecl       ::= Attr* ["pub"] "layer" Ident [LayerScopeParam]
                    "provides" "{" PathList "}"
                    [UsesClause] [FailsClause]
                    "=" Expr
LayerScopeParam ::= "(" Ident ":" "Scope" "(" LowerIdent ")" ")"
LayerProvide    ::= "provide" "{" (LayerCapEntry ("," LayerCapEntry)* [","])? "}"
LayerCapEntry   ::= Path ":" Expr
```
- Empty/marker capabilities (`pub cap Write in realm server`) remain valid (`CapBody` omitted).
- **Std-private capability ops:** Inside `std` modules, a `CapOpDecl` without `pub` is **std-private** (usable only by modules in the same `std` package, e.g., raw execution ops on `Std.Sql.Db` so user code cannot bypass `Sql(SqlRead)`/`Sql(SqlWrite)` mode safety). In user modules, `CapOpDecl` defaults to matching the visibility of the enclosing `cap`.
- **Unambiguous `provide { ... }` form:** A `layer` body is an ordinary expression or `{ ... }` block whose result expression has a `LayerProvide` record type created by `provide { Cap: { op: fn_val, ... }, }` (or returned by a layer combinator). Using `provide { ... }` eliminates parser ambiguity between blocks and layer records and avoids uppercase keys in general anonymous `RecordLit` expressions.
- **Layer composition:**
  - `Layer.merge(L1, L2)` merges two layers with **disjoint** `provides` sets (compile error `DuplicateLayerProvider` if they overlap). If either is scoped, both bind to the same `Scope(r)`.
  - `Layer.compose(base: L1, over: L2)` wires `L1`'s `provides` into `L2`'s initializer `uses` (topological initialization `L1` then `L2`; LIFO teardown `L2` then `L1` on the shared `Scope(r)`). Explicit capability shadowing is written via nested `with_layer(L1, fn() => with_layer(L2, ...))`.
- Example:
  ```taut
  pub cap Clock in realm client | server {
    pub fn now() -> Instant
    pub fn monotonic() -> MonoTime
  }

  pub layer LiveDb(scope: Scope(r))
    provides { Db }
    uses { Host, Async, Write }
    fails DbInitError
  = {
    let conn = Sqlite.open(scope: scope, path: "app.db").await?
    Scope.on_exit(scope, fn() => Sqlite.close(conn))
    provide {
      Db: Sqlite.as_db_cap(conn),
    }
  }
  ```

### A.2 Unconditional Resource Cleanup (`Scope.on_exit`) vs. Rollback (`Scope.on_abort`)
Frozen `SPEC.md` §5.2 defines `Scope.on_abort(scope, cb)` as **abort-only** (runs LIFO strictly on `Fail`, `Interrupt`, and `Defect`, and is discarded on `Ok`). v3.4 preserves `Scope.on_abort`'s exact rollback-only semantics and adds an unconditional resource finalizer:
```taut
Scope.on_exit(scope: Scope(r), cb: fn() -> Unit uses e fails {}) -> Unit uses e
```
1. **Execution trigger & effect/lifetime rules:** `Scope.on_exit` runs on **every** exit of `Scope(r)`: `Ok`, `Fail`, `Interrupt`, AND `Defect`. `Scope.on_abort` continues to run **only** on `Fail`, `Interrupt`, and `Defect`. Because `cb` runs before `Scope(r)` finishes closing, `cb` MAY reference `r`-bound resources (such as closing `conn`), and its effect row `e` propagates to `Scope.on_exit`'s caller (never dropped per §B.2).
2. **Unified LIFO stack ordering:** Every `Scope(r)` maintains one ordered finalizer stack of `(kind: OnAbort | OnExit, cb)` entries. On `Ok` exit, only `OnExit` entries run (in strict reverse registration order). On `Fail`/`Interrupt`/`Defect`, both `OnAbort` and `OnExit` entries run in exact reverse registration order (LIFO).
3. **Registration atomicity & partial-acquisition rollback:** Resource acquisition followed immediately by `Scope.on_exit` registration executes in the uninterruptible acquire window (`SPEC.md` §5.2). If a scoped layer acquires resource `A`, registers `A`'s `on_exit`, and then fails/aborts acquiring resource `B`, `A`'s already-registered `on_exit`/`on_abort` finalizers execute in LIFO order before propagating the `Fail`/`Interrupt`/`Defect`.
4. **Finalizer failure semantics:** Finalizer callbacks MUST declare outward `fails {}` (typed failures must be handled inside the finalizer). If a finalizer raises a `Defect` (or exceeds `cancel: none(grace: ...)` → `Defect(FinalizerTimeout)`), all remaining earlier-registered finalizers STILL run in LIFO order:
   - If the primary scope outcome was `Ok`, the finalizer `Defect` escalates the scope exit to `Defect`.
   - If the primary scope outcome was `Fail`/`Interrupt`/`Defect`, the primary outcome is preserved and subsequent finalizer `Defect`s are attached to the `Cause` suppressed-defect list.

### A.3 Typing, Scoped Region Tainting & Purity Preservation Rules
1. **Monomorphic capability operations only:** Every `CapOpDecl` MUST be monomorphic (zero type parameters, zero `where` bounds, zero effect-row variables). Polymorphic helpers (such as `Trace.with_span`) are ordinary functions built on top of monomorphic capability ops.
2. **Operation call resolution:** Inside a function whose `uses` set contains `C` (directly or via an instantiated row), `C.op(args...)` resolves to `C`'s `CapOpDecl`, checks visibility (respecting std-private ops), and propagates any additional `uses`/`fails` declared on `CapOpDecl`. Calling `C.op` without `C` in `uses` fails with `MissingCapability`.
3. **Layer typing, exact provider checking & op-implementation effect subsetting:**
   - Every `C` in `provides { ... }` MUST be bound in the resulting `provide { ... }` record (whether `LayerDecl` is a direct `provide { ... }` or a block/expression returning a `LayerProvide` value — never allowing arbitrary expressions like `= 1` to satisfy `provides { Db }`).
   - Duplicate capability providers within one `layer` or `Layer.merge`, or dependency cycles among `layer` declarations, are compile errors (`DuplicateLayerProvider` / `LayerDependencyCycle`).
   - **No hidden `Write`/`NonIdempotent`/`Async` in op implementations:** For every capability operation `op` implemented inside a `layer` with declared `uses U_layer` and `CapOpDecl` signature `(U_op_decl, F_op_decl)`:
     - `F_impl ⊆ F_op_decl` (an implementation cannot introduce undeclared failures).
     - `U_impl ⊆ U_op_decl ∪ (U_layer \ { Write, NonIdempotent, Async })`. In particular, **`Write`, `NonIdempotent`, and `Async` may NEVER be hidden from a `CapOpDecl`** via the layer's `uses` — any op implementation that writes, is non-idempotent, or suspends MUST declare that effect directly on `CapOpDecl` (`CapOpEffectMismatch`).
     - Ambient non-mutation layer dependencies (such as `Host` or `Trace`) used by the op implementation MUST appear in `U_layer`, which propagates to every `with_layer` caller.
4. **Non-dischargeable `Host` effect marker (No impure-via-layer purity bypass):**
   - `Host` (`in realm client | server`) is a compiler-known, runtime-erased marker capability denoting live host I/O or nondeterminism.
   - **No `layer` may include `Host` in `provides { ... }`** (`CannotProvideHostEffect`).
   - Every host-backed layer (`LiveClock`, `LiveRandom`, `LiveDb`, `LiveHttp`, `LiveTrace`, or any layer whose initializer or op implementation calls a live host `foreign fn`) declares `uses { Host, ... }`.
   - Therefore `with_layer(LiveClock, fn() => Clock.now())` discharges `Clock` while **retaining `uses { Host }`** — it can **NEVER** discharge to `uses {}`, preserving purity, `taut test` DAG caching, and SSR determinism!
   - Pure deterministic test/simulation layers (e.g., `FixedClock(t0)` whose initializer and op implementations are `uses {}`) do NOT require `Host`, so `with_layer(FixedClock(t0), fn() => Clock.now())` cleanly discharges to `uses {}`.
5. **Scoped layer (`LayerScopeParam`) & capability region tainting (Tofte–Talpin):**
   - When `layer L(scope: Scope(r))` is declared, `r` is a fresh region bound for the layer body and its provided capabilities.
   - `with_layer(scope, L, fn() => ...)` binds `L`'s provided capabilities to `scope`'s region `r`; `with_scoped_layer(L, fn() => ...)` opens a fresh nested `Scope(r)` around the layer and callback automatically.
   - **Capability-to-region binding:** The typechecker environment maps each in-scope capability `C` to `(CapDefId, Option<RegionId>)`. Whenever `C` is provided by a scoped layer bound to region `r`:
     - Any call `C.op(...)`, any call to a function requiring `C` in its `uses` set, and any closure/first-class function whose `uses` set requires `C` **automatically adds `r` to the enclosing closure's `Fn.regions` set** (and propagates `r` through `Task`, `Ref`, error payloads, and deferred callbacks such as `Sql.after_commit` and `Scope.on_exit`).
     - Returning `fn() => Db.read().await`, storing it in an outer `Ref`, or passing it to `Scope.spawn(outer_s, fn() => Db.read().await)` where `outer_s : Scope(r_outer)` strictly outlives `r` fails statically with **`RegionEscape`** — even though `scope` never appears syntactically inside the closure!
     - Inner `with_layer` shadowing `C` updates the inner lexical binding to the inner provider's region (or `None` if unscoped).
6. **Fallible `with_layer`:**
   - If layer `L` declares `fails E_layer` and the callback declares `fails E_cb`, then `with_layer(..., L, cb)` and `with_scoped_layer(L, cb)` have combined failure set `E_layer ∪ E_cb` and require `?` or `try ... catch` at the call site, identical to any fallible call.

### A.4 Realm Bitmask & Built-In Capability Transition
- **`CapInfo.realm_mask: u8`:** `CapInfo` (`compiler/pkg/taut_typecheck/src/env.blood:173`) stores a 3-bit mask (`SHARED = 1u8`, `CLIENT = 2u8`, `SERVER = 4u8`). `in realm shared` permits all realms (`SHARED | CLIENT | SERVER = 7u8`); `in realm client | server` sets `CLIENT | SERVER = 6u8`; `in realm server` sets `SERVER = 4u8`; `in realm client` sets `CLIENT = 2u8`. `cap_allowed_in_realm` checks `(cap.realm_mask & mod_realm_bit) != 0u8` (fixing the single-realm check at `env.blood:495`).
- Every capability in a `layer`'s `provides` and `uses` MUST be allowed in the declaring module's `realm`.
- **v3.3 backward-compat transition:** Legacy v3.3 built-in capability names (`Clock`, `Random`, `Db`, `Http`, `Fs`, `Net`, `Console`, `Env`, `HostIntl`, `Dom`, `Io`, `Async`, `Write`, `NonIdempotent`, `Div`) remain valid bare capability identifiers in v3.3 `uses { ... }` clauses without explicit `import Std.*`, preserving 100% compatibility with Phase 1–5B tests. Calling v3.4 capability operations (`Clock.now()`, etc.) requires importing the declaring `Std.*` module (or local `cap`).

### A.5 Lowering ABI
- **JS Runtime `_ctx.caps` (Qualified Keys):**
  - `FiberContext` (`_ctx`) carries an immutable frozen dictionary `_ctx.caps` keyed by **fully qualified capability name** (`"Std.Clock.Clock"`, `"ModA.Store"`, `"ModB.Store"`) — NEVER bare names, eliminating cross-module shadowing collisions.
  - `C.op(args...)` lowers to `_ctx.caps["<qname>"].op(args...)` (passing `_ctx` as parameter 0 iff `op`'s `has_caps` bit is `true` per §B.4).
  - `with_layer` (fixing `compiler/pkg/taut_js/src/emit_expr.blood:12150–12200` and `emit_module.blood:1884–1947`):
    1. Flushes any `pending_stmts` before constructing the layer record.
    2. Invokes the layer initializer (with `await` iff the layer initializer is `Async`, tracked across ALL enclosing blocks, matches, conditionals, `Schedule.retry`, and async lambdas).
    3. If the layer is fallible, checks `if (_lv instanceof _Fail) return _lv;` **before** building `_child` or invoking the body callback.
    4. Builds a shallow frozen child context `_child = _ctx ? _ctx.withCaps(_lv) : _makeSyncCapsCtx(_lv)` and invokes the body callback with `_child` (passing `_child` as parameter 0 per §B.4). Outer `_ctx` is never mutated.
  - **Sync capability callers without `Async`:** Lower to synchronous `function f(_ctx, ...)` — zero Promises, zero microtasks.
  - **Pure functions (`uses {}`):** Never receive `_ctx` (`0 B` overhead, byte-identical to Phase 5B).
- **C99:** Any function with non-empty runtime `uses` (including capability ops and `layer`/`with_layer`) is explicitly refused by name (`UnsupportedTargetFeature: capabilities/layers are not supported in taut_c`).

### A.6 Verification, `taut.contracts.lock` & `taut audit --diff` Rules
- Functions whose `uses` contains any capability (including `Host` or capability ops) are effectful and outside pure verification (`SPEC.md` §4.2.3). Pure functions (`uses {}`, including tests running against pure deterministic `FixedClock` layers) retain full rule verification.
- `ModuleContractLock` (`compiler/pkg/taut_verify/src/lockfile.blood:50`) records:
  - For each `pub cap`: qualified name, `realm_mask`, and canonical hashes of all `CapOpDecl` signatures (including visibility, `uses`, `fails`).
  - For each `pub layer`: `provides`, `uses`, `fails`, `is_scoped`, **and the canonical transitive body hash** of the layer initializer and all provided op implementations.
- Widening `realm_mask` emits `RealmWidened`; changing `CapOpDecl` signatures emits `SignatureChanged` / `UsesWidened` / `FailsWidened`; changing a `pub layer`'s `provides`/`uses`/`fails`/`is_scoped` or swapping its transitive body emits `LayerChanged` / `UsesWidened` / `TrustIncreased` (`[BLOCKED — CODEOWNERS APPROVAL REQUIRED]`).

---

## §B. Rank-1 Effect-Row Variables, `sync` Kinding & Callback/Row Specialization ABI
*Amends `SPEC.md` §2.2, §4.2.3 (First-Order + Combinators), §5.1 (Explicit Dual HOFs), and §6.2 (JS Codegen).*

### B.1 Grammar
```ebnf
UsesClause    ::= "uses" UsesSpec
UsesSpec      ::= "{" UsesItems? "}"
                | ["sync"] LowerIdent
UsesItems     ::= Path ("," Path)* ["," ".." ["sync"] LowerIdent] [","]
                | ".." ["sync"] LowerIdent

FailsClause   ::= "fails" FailsSpec
FailsSpec     ::= "{" FailsItems? "}"
                | Path
                | LowerIdent
FailsItems    ::= Path ("," Path)* ["," ".." LowerIdent] [","]
                | ".." LowerIdent
```
- Uppercase `Path` (`SqlError`, `Clock`) denotes a concrete nominal error/capability; lowercase `LowerIdent` (`e`, `x`) denotes an effect-row or failure-row variable.
- Examples:
  ```taut
  pub fn map(o: Option(a), f: fn(a) -> b uses sync e fails x) -> Option(b) uses sync e fails x
  pub fn transaction(
    body: fn(Tx(r)) -> a uses sync e fails x,
  ) -> a uses { Db, Write, ..sync e } fails { SqlError, ..x }
  pub fn after_commit(
    tx: Tx(r),
    f: fn() -> Unit uses sync e fails {},
  ) -> Unit uses { Db, ..sync e }
  pub fn with_span(
    name: StaticText,
    attrs: Array(TraceAttr),
    body: fn() -> a uses e fails x,
  ) -> a uses { Trace, ..e } fails x
  ```

### B.2 Typing, Kinding, Union Solving & Disjointness Rules
1. **Strictly Rank-1, Bounded Arity & Top-Level Callback Restriction:**
   - At most **one** `uses` row variable (`e`) and **one** `fails` row variable (`x`) per `fn` declaration.
   - Row variables may appear **only** in top-level callback parameter `fn(...)` types and the enclosing function's own header `uses`/`fails` clauses — NEVER inside return types, struct/ADT fields, or nested callback-of-callback parameters (`InvalidRowVarPosition`).
   - **Bidirectional Occurrence Rule (No Dropped Rows):** Every row variable appearing in ANY callback parameter MUST appear in the enclosing function's header `uses`/`fails` clause, AND every row variable in the header MUST appear in at least one callback parameter. Omitting a callback's row variable from the header is a compile error **`DroppedEffectRow`** (eliminating hidden deferred-effect leaks).
   - **Deferred callback lifetime (`after_commit`):** `Sql.after_commit(tx: Tx(r), f: fn() -> Unit uses sync e fails {}) -> Unit uses { Db, ..sync e }` enforces `r ∉ regions(f)` (forbidding `f` from capturing `tx` or any `r`-bound resource/scoped capability, `RegionEscape`) while propagating `e` out through the enclosing `Sql.transaction`'s `sync e`. Async follow-up work after commit must capture an explicit outer supervising `scope: Scope(r_outer)` (whose lifetime outlives `r`) and call `Scope.spawn(scope, ...)` so its supervising scope and `uses` remain statically visible.
2. **Two Effect-Row Kinds (`uses e` vs `uses sync e`):**
   - Kind `Row` (`uses e`): May instantiate to any valid capability set (including `Async`).
   - Kind `SyncRow` (`uses sync e`): May instantiate ONLY to capability sets where **`Async ∉ E`**. Passing an `Async` callback to a `uses sync e` parameter fails with `AsyncCallbackForbiddenInSyncRow`.
   - All occurrences of `e` within one function signature must agree on kind (`sync` or unrestricted).
3. **Deterministic Multi-Callback Union Solving:**
   - Suppose a HOF has `k >= 1` callback parameters referencing row variable `e` (with per-parameter fixed sets `C_1, ..., C_k`) and/or `x` (with per-parameter fixed sets `E_1, ..., E_k`), and the call passes concrete callbacks `(U_1, F_1), ..., (U_k, F_k)`:
     - `e := (U_1 \ C_1) ∪ (U_2 \ C_2) ∪ ... ∪ (U_k \ C_k)`
     - `x := (F_1 \ E_1) ∪ (F_2 \ E_2) ∪ ... ∪ (F_k \ E_k)`
   - Every capability in `e` must satisfy `SyncRow` (if `sync`) and be permitted by the caller's `uses` and module `realm`.
4. **Strict Error-Row Disjointness (`SPEC.md` §5.1):**
   - For any HOF with fixed failure set `E_fixed` and row variable `x` (`fails { E_fixed, ..x }`), instantiation **requires `F_cb ∩ E_fixed = ∅`** for every callback parameter carrying `x`. Passing a callback whose failure set overlaps `E_fixed` (e.g., a `Sql.transaction` callback failing with `SqlError` directly) is a compile error **`OverlappingErrorRow`** (requiring the caller to handle or wrap the error in a distinct nominal error type).
   - Inside the HOF body, `try ... catch` may catch ONLY concrete nominal error types in `E_fixed`, NEVER `x`. Together with `F_cb ∩ E_fixed = ∅`, a HOF can **never** hijack a caller's error.
   - **`Outcome.attempt` scope:** `Core.Outcome.attempt` reifies a **single nominal error type** `E` (`pub fn attempt(f: fn() -> a uses sync e fails E) -> Outcome(a, E) uses sync e`), NOT a multi-error row `fails x` (since Taut has no anonymous union types). Multi-error calls use `try ... catch` to map into a nominal error ADT.
5. **No Escaping Uninstantiated Row-Polymorphic Values:** Taking a first-class reference to a row-polymorphic function requires monomorphic instantiation at the reference site.

### B.3 Realm & Effect Rules
- Instantiating `e` with `Write`, `NonIdempotent`, `Host`, or `Div` propagates those markers transitively to the caller (preserving `SPEC.md` §5.4.2 RFC 9110 enforcement inside UI `load`, `GET` routes, `Schedule.retry`, and purity).
- Every capability instantiated into `e` is checked against the caller module's `realm` using `CapInfo.realm_mask` (fail-closed).

### B.4 Lowering ABI — Call-Site `_ctx` Convention, Eta-Adapters & 3-Bit Row Specialization
Define runtime-erased marker capabilities:
```text
ERASED_MARKERS = { Write, NonIdempotent, Div, Host }
has_caps(U)    = (U \ ERASED_MARKERS) ≠ ∅
is_async(U)    = Async ∈ U
```
*(Note: `Async ∉ ERASED_MARKERS`, so `is_async(U) => has_caps(U)` always holds.)*

1. **Canonical First-Class Function ABI (Dynamic `_ctx`, Zero Lexical `_ctx` Capture):**
   - Any first-class function value `Fn` whose type has `has_caps(U) == true` (including `Async`) takes `_ctx` **dynamically as parameter 0 at every call site**: `(_ctx, ...args) => ...` (or `async (_ctx, ...args) => ...`). Closures **NEVER** capture `_ctx` lexically at creation time — guaranteeing that `with_layer(Inner, f)` for a prebuilt function value `f` always delivers `Inner`'s `_ctx.caps`.
   - Any first-class function value whose type has `has_caps(U) == false` uses the zero-overhead ABI `(...args) => ...` (no `_ctx`).
   - **Compiler-inserted call-site eta-adapters:** Whenever a `has_caps == false` function value `cb` is coerced/passed where a `has_caps == true` function type is expected (e.g., passing a pure callback alongside an effectful callback under shared `e`, or passing a pure callback to a `uses { Clock }` parameter), the compiler emits a direct eta-adapter at the widening site: `(_ctx, a0, ..., ak) => cb(a0, ..., ak)`.
   - Coercing an infallible function (`fails {}`) to a fallible callback type (`fails E`) needs no wrapper because non-failing values are never `instanceof _Fail`.
2. **3-Bit Row Specialization `(row_async, row_has_caps, row_fallible)`:**
   Row-polymorphic functions are specialized on demand per reached **`(DefId, row_async, row_has_caps, row_fallible)`** — keyed on the **solved row variables `(e, x)`**, NOT just the outer function's combined bits:

| Bit | Meaning | Determined By |
|---|---|---|
| `row_async` | `Async ∈ instantiated_e` | Adds `async`/`await` to row-carrying callbacks and outer fn |
| `row_has_caps` | `has_caps(instantiated_e)` | Threads `_ctx` to row-carrying callbacks (with eta-adapters on pure args) and outer fn |
| `row_fallible` | `instantiated_x ≠ ∅` | Emits `_Fail` checks on row-carrying callbacks and outer fn |

   - **Why keying on `row_bits` is complete and unambiguous:** For any HOF with fixed header `(C_hdr, E_hdr)` and callback `i` with fixed `(C_i, E_i)`:
     - Outer `async` = `is_async(C_hdr) || row_async`, outer `has_caps` = `has_caps(C_hdr) || row_has_caps`, outer `fallible` = `(E_hdr ≠ ∅) || row_fallible`.
     - Callback `i`'s `async` = `is_async(C_i) || (e ∈ cb_i && row_async)`, `has_caps` = `has_caps(C_i) || (e ∈ cb_i && row_has_caps)`, `fallible` = `(E_i ≠ ∅) || (x ∈ cb_i && row_fallible)`.
     - Thus even when a HOF has fixed outer effects or failures (e.g., `run(f: fn(Int) -> Int uses sync e) -> Int uses { Clock, ..sync e }`), `run(pure_cb)` selects `row_bits = (0,0,0)` (outer takes `_ctx` for `Clock`, calls `f(1)` directly) while `run(clock_cb)` selects `row_bits = (0,1,0)` (outer takes `_ctx`, calls `f(_ctx, 1)`), with **at most 6 valid variants** (`row_async => row_has_caps`) and **zero ABI ambiguity**.
   - **Zero-cost pure specialization:** When `C_hdr \ ERASED_MARKERS == ∅`, `E_hdr == ∅`, and `row_bits == (0,0,0)`: plain sync `function f(a, cb)` with **no `_ctx`, no `async`, no `_Fail` checks (`0 B` overhead, byte-identical to Phase 5B)**.
   - **On-demand emission:** Driven by the shared `TypeEnv` `DefId` reachability pass, only reached `(DefId, row_bits)` pairs are emitted (`_F$$mod$$fn$r000`, `$r010`, `$r111`, etc.; non-polymorphic functions keep clean un-suffixed symbols).
- **C99:** Supports monomorphic `(outer_async=0, outer_has_caps=0, outer_fallible=0|1)` specializations; refuses any specialization with `outer_async == 1` or `outer_has_caps == 1` by name (`UnsupportedTargetFeature`).

### B.5 Verification Rules — Strict ANF `@transparent` Inlining vs. SMT Combinator Models
*Extends `SPEC.md` §4.2.3 (First-Order + Combinators).*
1. **Strict scope of `@transparent`:**
   - Allowed on `std`-root functions and on `pub` functions elsewhere (`TransparentMustBePublic` otherwise) that are **non-recursive, loop-free** (`for`/`while` forbidden → `TransparentMustBeLoopFree`), pure when `e = {}`, and carry zero `assume`s.
   - Eligible examples: `Option.{map, and_then, filter, with_default, to_outcome}`, `Outcome.{map, map_error, and_then, recover}`.
   - **Looping collection HOFs (`Array.filter`, `Array.any`, `Array.find`, `Array.all`, `Array.count_by`, `Array.map`, `Array.fold`, `Map.*`):** Explicitly **NOT** `@transparent`. They use dedicated, TCB-tracked SMT combinator models ( P1/P2) that emit **mandatory symbolic-element callback safety VCs** (e.g., `Array.filter(xs, fn(x) => 100 / x > 0)` generates a division-by-zero VC under `elem_inv(x)`), matching `Array.sum_by` (`vcgen.blood:3268–3282`).
2. **ANF Strict Left-to-Right Inlining Semantics:**
   - When `vcgen.blood` expands a call to a `@transparent` std HOF instantiated with `e = {}` whose callback argument is a literal lambda or named total function, it lowers the call into **A-Normal Form (ANF)** first, binding every argument expression left-to-right **strictly once** (`let _a0 = arg0; let _a1 = arg1; ...`) before substituting the HOF body with alpha-renaming.
   - **Preserved obligations:**
     - Unused arguments STILL execute in left-to-right CBV order, generating every well-definedness / safety VC (e.g., `ignore(1 / n, ...)` at `n = 0` emits the div-by-zero VC).
     - Fallible callbacks (`fails x`) preserve exact `_Fail` short-circuit propagation order and path-sensitive guards.
     - Recursive callers keep all `decreases` termination obligations and transitive evidence tags.
     - `SpecMirrorsBody` checks run against **both** pre-expansion and post-expansion normalized ASTs so callers cannot disguise a tautological body-clone behind `@transparent`.
   - Inlining a `@transparent` std HOF adds zero TCB axioms; downstream proof cache keys include the transitive hash of every inlined `@transparent` body (§E.1).

### B.6 `taut.contracts.lock` & `taut audit --diff` Rules
- `FunctionContractLock` records the **full canonical row-occurrence graph**: for each parameter position `i`, its fixed `uses`/`fails` sets and whether `e` (with kind `Sync | Unrestricted`) and/or `x` occurs at position `i`, plus the header's fixed `uses`/`fails` sets and row variables.
- Moving `e` or `x` from callback parameter `f` to callback parameter `g`, widening `uses sync e` to `uses e`, or widening fixed `uses`/`fails` sets triggers `SignatureChanged` / `UsesWidened` / `FailsWidened` (`[BLOCKED — CODEOWNERS APPROVAL REQUIRED]`).

---

## §C. `realm shared` Auth Policies, `remote fn` HTTP/Status & SSE Clauses
*Amends `SPEC.md` §7.2 (`remote fn` Contracts), §5.3 (OpenAPI 3.1), and §4.5 (`taut.contracts.lock`).*

### C.1 Grammar
```ebnf
AuthDecl         ::= Attr* ["pub"] "auth" Ident ["->" Type] "fails" Path

RemoteClauses    ::= [HttpClause] AuthClause [StatusClause] [IdempotentClause]
HttpClause       ::= "http" HttpMethod StringLit
HttpMethod       ::= "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"
AuthClause       ::= "auth" ("public" | Path)
StatusClause     ::= "status" "{" (StatusEntry ("," StatusEntry)* [","])? "}"
StatusEntry      ::= ("ok" | Path) ":" IntLit
IdempotentClause ::= "idempotent" ("true" | "false")
```
- **`realm shared` `AuthDecl`:** Declaring `pub auth Facilitator fails Unauthorized` (shorthand for `pub auth Facilitator -> Facilitator fails Unauthorized`, where `Facilitator` is a `realm shared` principal type) or `pub auth Facilitator -> FacilitatorPrincipal fails Unauthorized` lives in `realm shared`. This fixes the `shared → server` import prohibition: `realm shared` `remote fn` contracts validate the policy name and failure error without importing any `realm server` module, while `realm server` binds the concrete verifier `fn(Http.Request) -> Principal uses U_auth fails Unauthorized` in `Http.serve`.
- Examples:
  ```taut
  -- In realm shared:
  pub struct Facilitator { id: FacilitatorId, role: Role, }
  pub auth Facilitator fails Unauthorized

  pub remote fn create_poll(input: CreatePollInput) -> PollDetail
    fails  { InvalidPoll, Unauthorized }
    http   POST "/api/facilitator/polls"
    auth   Facilitator
    status { ok: 201, InvalidPoll: 400, Unauthorized: 401, }
    idempotent false

  pub remote fn stream_room(scope: Scope(r), code: JoinCode) -> Stream(r, RoomEvent)
    fails  { RoomNotFound, Unauthorized }
    http   GET "/api/rooms/{code}/events"
    auth   public
    status { RoomNotFound: 404, Unauthorized: 401, }
  ```

### C.2 Typing Rules
1. **Universal mandatory `auth`:** `auth Policy` or `auth public` is **mandatory on EVERY `remote fn`** — including non-HTTP RPC `remote fn`s without an `http` clause (`MissingRemoteAuth`).
2. **Auth binding & server completeness:**
   - When `auth Policy` is non-public, the `remote fn`'s `fails` set MUST include `Policy`'s declared failure error (`Unauthorized`, etc.).
   - The `realm server` implementation of a non-public `remote fn` receives `principal: PrincipalType` as an explicit first parameter.
   - Assembling a server router (`Http.serve`) without binding a verifier function matching every referenced `auth Policy`'s `(PrincipalType, AuthErr)` signature is a hard compile error (**`MissingAuthVerifier`**).
3. **Path template & parameter mapping:**
   - The `http` path MUST be a static string literal starting with `/` containing valid URL path segments and `{ident}` placeholders. Duplicate `{ident}` is a compile error.
   - Every `{ident}` MUST match a declared parameter (excluding any `scope: Scope(r)` parameter) whose type has a canonical path scalar codec (`Text`, `Int`, `Int32`, `Uuid`, `domain`/`opaque` wrapping one of those).
   - Remaining non-`Scope(r)` parameters:
     - For `GET`/`HEAD`/`DELETE`: bound as URL query parameters (scalar or `Option(scalar)` codecs).
     - For `POST`/`PUT`/`PATCH`:
       - `0` remaining params → empty request body.
       - `1` remaining param `p: T` where `T` is a `struct` or anonymous record → decoded directly as the top-level JSON body via `<T>.schema`.
       - `>= 2` remaining params (or a single non-struct/record param) → decoded as a JSON object `{ "p1": ..., "p2": ... }` keyed by exact parameter names using each `<T_i>.schema` (unknown keys rejected with `422`).
4. **Exhaustive status mapping (success + qualified errors):**
   - Optional `ok: 200 | 201 | 204` sets the success HTTP status (default `200`; `204` is allowed only when the return type is `Unit`).
   - Every error variant across every error type in `fails` MUST map to a valid `4xx`/`5xx` status (`400..=599`) via `StatusEntry`:
     - `Path` may name an error type (`Mod.Err` / `Err`) or a specific variant (`Mod.Err.NotFound` / `Err.NotFound` / bare `NotFound` when unambiguous across `fails`).
     - Variant-level entries take precedence over type-level entries; duplicate mappings for the same variant or ambiguous bare names are compile errors (`DuplicateRemoteErrorStatus` / `AmbiguousRemoteErrorStatus`); unmapped variants fail with `UnmappedRemoteErrorStatus`.
5. **Streaming `remote fn` (SSE) & bound `Scope(r)`:**
   - A `remote fn` returning `Stream(r, T)` MUST use `http GET` and MUST declare a `scope: Scope(r)` parameter binding `r` (`UnboundStreamRegion` if `r` is unbound). The `scope` parameter is a lifecycle handle (NOT mapped to HTTP path/query/body): on the server it is the request disconnect scope; on the client stub it is the caller/subscription cancellation scope.
   - `T`, all parameters, and all error payloads MUST be `<Type>.schema`-eligible (`Secret(a)`, `StaticText`, `Url`, `Html`, `ClassList`, `Fn`, handles, and auth principals are forbidden → `SecretInRemoteSignature` / `SchemaForbiddenType`).
6. **Route table uniqueness:** Duplicate `(Method, NormalizedPath)` or ambiguous dynamic segment collisions (`/polls/{id}` vs `/polls/{slug}`) in one router fail with `AmbiguousHttpRoute`.

### C.3 Realm & Effect Rules (Including Auth Verifiers & Middleware)
- `remote fn` contracts and `auth` declarations live in `realm shared`; implementations and auth verifiers live in `realm server`. Client bundles import only generated stubs.
- **`GET` and `HEAD` safety (RFC 9110) — Complete Route Enforcement:**
  - For every `http GET` or `http HEAD` `remote fn` (including SSE `GET`), **BOTH `Write` AND `NonIdempotent`** are statically forbidden in the combined route effect set **`U_handler ∪ U_auth_verifier ∪ U_middleware`** (**`HttpReadMethodEffectForbidden`**). Declaring `idempotent false` on `GET`/`HEAD` is likewise rejected by `HttpReadMethodEffectForbidden`.
  - Thus neither the handler nor its auth verifier/middleware can mutate state or trigger non-idempotent side effects on retries or SSE reconnects.
- `POST`/`PUT`/`PATCH`/`DELETE` handlers may use `Write` and `NonIdempotent`. `POST` defaults to `idempotent false` (`NonIdempotent` on client stub unless `idempotent true` is explicitly declared); `GET`/`HEAD`/`PUT`/`DELETE` default to `idempotent true` unless `idempotent false` is declared.

### C.4 Lowering ABI, SSE Protocol, Strict CSRF & OpenAPI 3.1
- **Server JS (`emit_remote_handler_facade`):** Emits typed Fetch route descriptors plugged into `Http.serve` / `_taut_rpc.mjs`.
  - Automatic `404`, `405` + `Allow`, `413` (body cap), `415` (bad `Content-Type`), `422` (structured `Schema.DecodeError`), `HEAD`/`OPTIONS`, and opaque `500` with trace ID on defects.
  - **Strict CSRF (Fail-Closed):** On cookie-authenticated unsafe methods (`POST`/`PUT`/`PATCH`/`DELETE`), the runtime MUST reject with `403 Forbidden` whenever: (a) `Origin` does not match the allowed origin, (b) `Origin` is `"null"` (sandboxed iframes / `data:` redirects), or (c) `Origin` is absent and `Sec-Fetch-Site` is not `"same-origin"`.
- **SSE Framing, Post-Header Errors & Stream Instance IDs:**
  - Auth, path/query decoding, and initial lookup run **before** HTTP `200` headers flush (returning normal `401`/`403`/`404`/`422`).
  - Once `200 text/event-stream; charset=utf-8` headers commit:
    - The server immediately sends `event: taut_meta\ndata: {"instanceId":"<uuid>"}\n\n` (also in `X-Taut-Stream-Instance`), uniquely identifying the server/Durable Object stream instance so restarts reset client revision tracking.
    - Normal items emit `id: <seq>\ndata: <schema JSON>\n\n` with 25 s `: keep-alive\n\n` comments.
    - Mid-stream declared `fails` emit `event: taut_error\ndata: <schema error JSON>\n\n` and close the stream cleanly; mid-stream `Defect`s emit `event: taut_defect\ndata: {"traceId":"..."}\n\n` and close.
  - Client SSE stub uses streaming `fetch` (supporting `Authorization` headers), treats `401`/`403`/`404`, `taut_error`, and schema decode failures as terminal (delivered to caller/subscription error handler), and reconnects on transport drops / `5xx` with jittered exponential backoff and `Last-Event-ID`.
- **OpenAPI 3.1 (`l1_schema.blood:94`):** Emits real paths, methods, path/query/body schemas, security schemes (from `auth`), success & error status codes (from `status`), `text/event-stream` SSE schemas, and `x-taut-invariant` extensions.
- **C99:** Explicitly refused by name (`UnsupportedTargetFeature: remote fn HTTP/SSE not supported in taut_c`).

### C.5 Verification, `taut.contracts.lock` & `taut audit --diff` Rules
- `FunctionContractLock` stores `remote_http_method`, `remote_http_path`, `remote_auth_policy`, `remote_idempotent`, `remote_status_map` (canonical sorted JSON including `ok`), `remote_is_stream`, **AND the canonical transitive hash + `uses`/`fails` contract of the bound server auth verifier (and route middleware)**.
- Any change to method, path, status map, `idempotent`, or stream flag emits `RemoteSurfaceChanged`; flipping `idempotent false -> true`, weakening `auth Policy -> public`, or modifying a bound auth verifier's transitive implementation emits **`AuthVerifierChanged` / `TrustIncreased`** (`[BLOCKED — CODEOWNERS APPROVAL REQUIRED]`).

---

## §D. `app` & Keyed `subscriptions` Declarations (`Taut UI`)
*Amends `SPEC.md` §7.2 (Pure TEA State Machines Over React 19 Adapter) and §4.5 (`taut.contracts.lock`).*

### D.1 Grammar
```ebnf
AppDecl       ::= Attr* ["pub"] ["export"] "app" Ident "{" (AppField ("," AppField)* [","])? "}"
AppField      ::= ("machine" | "view" | "needs" | "load" | "perform"
                  | "subscriptions" | "on_defect" | "route") ":" Expr
```
- Required fields: `machine`, `view`, `on_defect` (preserving `SPEC.md` §7.2 mandatory defect handling).
- Optional fields: `needs`, `load` (`needs` and `load` must be provided together or both omitted), `perform`, `subscriptions`, `route`. Each field may appear at most once.
- Example:
  ```taut
  pub export app Workshop {
    machine: Room,
    view: room_view,
    needs: room_needs,
    load: load,
    perform: perform,
    subscriptions: subscriptions,
    on_defect: handle_defect,
    route: Std.Ui.Route.app_route(codec: codec, current: current, go: go, title: title),
  }
  ```

### D.2 Typing Rules (Preserving Mandatory `UiMsg` / `ServerMsg` Split)
Let `machine` resolve to a `MachineDecl` with `(Flags, State, UiMsg, ServerMsg, Cmd)` — **strictly preserving frozen `SPEC.md` §7.2's mandatory `UiMsg` / `ServerMsg` separation** (single merged `Msg` sums are NOT permitted in `app`, ensuring `view` can never construct server-originated messages such as `Settled`):
1. `Flags` ingress: `machine.init` has type `fn(Flags) -> (State, Array(Cmd))` (`uses {}`, `fails {}`). Unless `Flags == Unit`, `Flags` MUST be `<Flags>.schema`-eligible (`SchemaForbiddenType` on `Secret`, `StaticText`, functions, handles).
2. `view`: Must have type `fn(State) -> View(UiMsg)` (`uses {}`, `fails {}`, valid HTML/SVG `content { ... }`).
3. `on_defect`: Must have type `fn(Text) -> ServerMsg` or `fn(Text, Option(Cmd)) -> ServerMsg`, where the second argument is the command whose `perform` failed (`uses {}`, `fails {}`), invoked whenever `load`, `perform`, or a `subscription` traps with a `Defect` (treated as `Ambiguous` for writes).
4. `needs` & `load` (optional pair):
   - `needs`: `fn(State) -> Array(Need)` (`uses {}`, `fails {}`), each `Need` carrying a key.
   - `load`: `fn(Need) -> ServerMsg uses E fails {}` where **`Write ∉ E`**, **`NonIdempotent ∉ E`**, and outward `fails` is strictly `{}`. Replaces the fragile function-name check at `check_module.blood:2320–2335` (removed once `app` lands in 6G).
5. `perform` (optional): `fn(Cmd) -> ServerMsg uses E fails {}` with outward `fails {}` (internal errors caught via `try ... catch` into `ServerMsg`).
6. `subscriptions` (optional): `fn(State) -> Array(Sub(ServerMsg))` with **`uses {}`** and **`fails {}`**.
   - Every `Sub(ServerMsg)` carries both a logical `key: Text` and a canonical **`source_id`** derived from the source constructor kind and all source-defining parameters (e.g., route/URL + path/query params, interval ms, storage key).
   - `Sub.stream` takes an explicit pure revision extractor `revision: Option(fn(a) -> Int)` (plus `on_event: fn(a) -> ServerMsg`, `on_error: fn(StreamError) -> ServerMsg`).
   - Duplicate keys within one `subscriptions(state)` result are rejected/logged deterministically by the audited adapter.
7. `route` (optional): `Std.Ui.Route.AppRoute(State, UiMsg)`, made by `app_route(codec: RouteCodec(Route), current: fn(State) -> Route, go: fn(Route) -> UiMsg, title: fn(State) -> Text)`. `codec.parse: fn(UrlPath) -> Option(Route)` and `codec.print: fn(Route) -> UrlPath` are pure. An address that `parse` refuses is loaded from the server.
8. `View` and `Sub` remain banned inside `State`.

### D.3 Realm & Subscription Lifecycle Rules
- `app` declarations live in `realm client`. Referenced `machine` and `view` stay in `realm shared` so SSR and rule verification remain client-free.
- **Deterministic `(key, source_id)` lifecycle & epoch retirement:**
  - Each active subscription tracks `(key, source_id, epoch, scope, instance_id, last_revision)`.
  - New `key` added → opens fresh `Scope(r)` with epoch `ep` and starts source.
  - Same `key` AND identical `source_id` → keeps existing stream/timer alive across renders.
  - Same `key` with **changed `source_id`** (e.g., switching key `"room"` from room A to room B) OR `key` removed OR unmount:
    1. **Retire epoch `ep` FIRST** (before calling abort, so any synchronous callback fired during cancellation is immediately dropped).
    2. Close old `Scope(r)` (aborting SSE fetch / clearing timer / running `Scope.on_exit` LIFO).
    3. If `source_id` changed, open a new `Scope(r')` with fresh epoch `ep' > ep` and start the new source.
  - **Revision deduplication:** When `Sub.stream` supplies `revision: Some(get_rev)`, deduplication is scoped strictly to `(source_id, instance_id)`. Events with `get_rev(ev) <= last_revision` are dropped; whenever `instance_id` changes (e.g., server restart via `taut_meta`) or `source_id` changes, `last_revision` resets cleanly.

### D.4 Lowering ABI
- `export app Name { ... }` (and `pub export app Name { ... }`) emits an audited ESM entry exporting `mount(element, flags)` and `createController(flags)` wired to `createTautController`.
- **Hostile-JS `flags` ingress:** `mount(element, flags)` and `createController(flags)` validate `flags` at ingress through `<Flags>.schema` (single-read, prototype-safe, capped copy) before invoking `machine.init(flags)`; invalid flags return a structured `Schema.DecodeError` / fail-closed mount error without executing `init`.
- Optional runtime chunks (`_taut_router.mjs`, `_taut_forms.mjs`, `_taut_stream_client.mjs`) are imported only when used (`0 B` when omitted); base UI runtime stays `<= 4,736 B` gz.
- **C99:** Explicitly refused by name (`UnsupportedTargetFeature: app/UI not supported in taut_c`).

### D.5 Verification, `taut.contracts.lock` & `taut audit --diff` Rules
- `machine` (`init`/`update`), `needs`, `subscriptions`, and `on_defect` are pure (`uses {}`, `fails {}`) and eligible for rule verification.
- `ModuleContractLock` locks **every `pub app` AND every `export app`**, recording: target symbols (`machine`, `view`, `needs`, `load`, `perform`, `subscriptions`, `on_defect`, `route`), `Flags` wire schema fingerprint, `View` action witness tables (`SPEC.md` §7.3), **and canonical transitive implementation hashes of the `route` codec and `load`/`perform`/`subscriptions`/`on_defect` providers**.
- Modifying any target, witness table, `Flags` schema, route codec, or provider blocks auto-approval (`ExposureChanged` / `ViewWitnessChanged` / `WireIncompatible`).

---

## §E. Hash-Pinned Sidecar `std/<sha256>/`, `intrinsic fn`, Proof Cache & `<Type>.schema`
*Amends `SPEC.md` §2.2.1 (Module Resolution), §4.3 (CI Cache), §4.5 (`taut.contracts.lock`), and §5.3 (Unified Bidirectional Schemas).*

### E.1 Hash-Pinned Sidecar Layout, TOCTOU-Free Trust Chain & `TMI_VERSION = 5`
```text
<tautc-dir>/
  tautc
  std/<sha256>/
    manifest.json
    Core/*.tt
    Std/*.tt
    runtime/*.mjs
    tmi/*.tmi
```
1. **TOCTOU-free in-memory verification of EVERY artifact:**
   - `tautc` embeds the exact 32-byte `std_sha256` root digest of `manifest.json`.
   - `manifest.json` lists **canonical normalized relative paths** (lexicographically sorted, no `..`, no leading `/`, no duplicate entries, no symlinks escaping `std/<sha256>/`) and SHA-256 digests for EVERY `.tt`, `.mjs`, AND precompiled `.tmi` file in the sidecar.
   - At load time, `tautc` reads `manifest.json` and every consumed `.tt`, `.mjs`, and `.tmi` file into immutable in-memory byte buffers, verifies exact SHA-256 hashes over those in-memory bytes, and **never re-opens sidecar files from disk** (zero TOCTOU window in `tautc` CLI or daemon). Any mismatch, missing file, symlink escape, or unhashed file aborts with `StdlibIntegrityError`.
   - **Read-only sidecar & partitioned local cache:** `tautc` NEVER writes local cache updates into `std/<sha256>/` or `std/<sha256>/tmi/`. All local incremental and proof caches live in the project cache directory, **partitioned by `std_sha256`**. Non-CI dev flag `--allow-unpinned-std` (forbidden under `--ci` and `taut audit`) uses a strictly isolated unpinned cache namespace so unpinned dev runs can NEVER poison pinned builds.
2. **Ordered multi-root resolution & trap-free std `let`s:**
   - Resolver (`compiler/pkg/taut_core/src/resolver.blood:523,989`) resolves across `[std, project]`.
   - `Core.*` and `Std.*` are strictly reserved for the `std` root (`ReservedStdNamespace`); zero shadowing, zero barrels, zero aliases, zero cycles.
   - All top-level `let` initializers in `Core.*` and `Std.*` MUST be both **`uses {}`** AND **trap-free** (verified zero overflow/div-by-zero/OOB traps), ensuring reachability pruning of unreached std `let`s is strictly semantics-preserving.
3. **Per-Module FP#7 Proof Cache (`TMI_VERSION = 5`) & `taut.contracts.lock` Pinning:**
   - `TMI_VERSION` bumps from `4u32` to `5u32` (`compiler/pkg/taut_cache/src/tmi.blood:16`).
   - Per-module proof cache key MUST include:
     - `module_body_hash`
     - `std_sha256` (or isolated unpinned digest)
     - `imported_contract_fingerprints` (signatures, `requires`/`ensures`, `uses`/`fails`, realms)
     - **Transitive hashes of all inlined `@transparent` std HOF bodies**
     - **Transitive hashes of all imported `spec fn`, `proof law`, `domain`, `struct`, and `opaque` invariant bodies** referenced by VCs
     - `transitive_evidence_tags`
     - `compiler_semantics_version`, `intrinsic_model_version`, `solver_version`, `verify_opts`
   - `TMI_VERSION = 5` persists the **full `FnVerifyReport`** per function (`evidence`, `determinacy` / under-determined fields, `proved_modulo_deps` / TCB ids, VC summary results) so cache hits produce bit-for-bit identical `taut audit --diff` and erasure decisions (never stubbed reports).
   - `ContractLockfile` pins **`std_sha256`**; any change to `std_sha256` emits `TrustIncreased` (`[BLOCKED — CODEOWNERS APPROVAL REQUIRED]`).

### E.2 `intrinsic fn` Grammar & Separated Intrinsic Trust Model
```ebnf
IntrinsicFnDecl ::= Attr* ["pub"] "intrinsic" "fn" Ident "(" ParamList? ")"
                    "->" Type [WhereClause] [FailsClause] [UsesClause]
                    ReqClause* EnsClause*
```
- **Std-only restriction:** Legal strictly inside modules loaded from the verified `std` root (`IntrinsicForbiddenOutsideStd` in user modules).
- **1-to-1 registry binding:** Every `intrinsic fn` corresponds 1-to-1 to a registered `IntrinsicId` in `compiler/pkg/taut_core/src/intrinsics.blood` with matching arity, types, `uses`, `fails`, and `realm_mask`.
- **Separated model, refinement, and TCB trust tiers:** Because a `proof fn` over a pure `.tt` reference model proves only model consistency (NOT backend JS/C99/interpreter implementation refinement), every intrinsic registry row declares three explicit fields:
  1. `model`: optional pure `.tt` reference model / `proof fn` id.
  2. `refinement`: differential parity + exhaustive/property test suite tying the model to `taut_interp`, `taut_js`, and `taut_c`.
  3. `trust_tier`:
     - **`KernelAxiom`:** Frozen Phase 0–5B core language primitives already in the Phase 0–5B SMT kernel (`Int`, `Int32`, `Decimal53`, `Text.{is_empty, utf16_len}`, `Array.{len, get, set, push, concat, sum_by, prefix_sum_by, fold}`, `Int.div_euclid`, `Decimal.{mul_int, mul, div}`). Preserves existing bare-`Proved` status with **zero accidental downgrade to `ProvedModulo`**.
     - **`CollectionLemma(tcb_id)`:** New Phase 6 SMT ground lemmas (`Map`, `Set`, `Array.{filter, any, find, reverse, sort_by, slice, all, count_by, contains}`, `Text.{trim, slice_utf16}`, `Int.rem_euclid`). Surfaced explicitly in `tautc audit` and taints callers as **`ProvedModulo`** (never authorizing check erasure) until formally promoted.
     - **`Uninterpreted`:** No SMT semantics; returns `Unknown` in proofs (`Text.split`, host I/O intrinsics).

### E.3 Compiler-Synthesized `<Type>.schema` (`Schema(a, rd, re)`) & Decode-Only `ConfigSchema(T)`
*Extends `SPEC.md` §5.3 (Unified Bidirectional Schemas `Schema(a, rd, re)`).*

#### Signature Alignment & Primitive / Parametric Schemas
- Preserves frozen `SPEC.md` §5.3's 3-parameter `Schema(a, rd, re)` (`a` = decoded Taut type, `rd` = decode-error report payload type, `re` = encode-error report payload type; `l1_schema.blood:48–81`).
- Standard alias sugar: `Schema(T)` is shorthand for `Schema(T, Schema.DecodeError, Schema.EncodeError)`.
- **Primitive & container schemas** exposed by `Core.*`:
  - `Bool.schema`, `Int.schema`, `Int32.schema`, `WrapInt32.schema`, `BigInt.schema`, `Float64.schema`, `Text.schema`, `Unit.schema`, `Bytes.schema`, `Decimal.decimal_string_schema(scale)` (all returning `Schema(T, Schema.DecodeError, Schema.EncodeError)`, remaining backward-compatible with v3.3's `Schema(Decimal53(s), Text, Text)` where signatures expect `Text`).
  - Compositional container constructors (polymorphic in inner `rd`/`re` so `Decimal.decimal_string_schema(2)` composes seamlessly!):
    - `Array.schema(elem: Schema(a, rd, re)) -> Schema(Array(a), Schema.DecodeError, Schema.EncodeError)`
    - `Option.schema(inner: Schema(a, rd, re)) -> Schema(Option(a), Schema.DecodeError, Schema.EncodeError)`
    - `Outcome.schema(ok: Schema(a, rd1, re1), err: Schema(e, rd2, re2)) -> Schema(Outcome(a, e), Schema.DecodeError, Schema.EncodeError)`
    - `Map.schema(k: Schema(k, rd1, re1), v: Schema(v, rd2, re2)) -> Schema(Map(k, v), Schema.DecodeError, Schema.EncodeError) where k: Ord`
    - `Set.schema(k: Schema(k, rd, re)) -> Schema(Set(k), Schema.DecodeError, Schema.EncodeError) where k: Ord`
- **User-declared types:** Every schema-eligible `domain`, `struct`, and closed `type` (ADT) exposes `<Type>.schema`:
  - Monomorphic `T`: `T.schema : Schema(T, Schema.DecodeError, Schema.EncodeError)`.
  - Parametric `Box(a)`: `Box.schema(a_schema: Schema(a, rd, re)) -> Schema(Box(a), Schema.DecodeError, Schema.EncodeError)`.
  - `pub opaque type T = Base`: `T.schema` is public **only** when explicitly opted in via `@derive(Schema)` on `T`, preserving encapsulation. `@derive(Schema)` on any type also enforces eligibility at declaration time (and supports `@version(n)`).

#### Eligibility & Trusted-Type Bans
A type `T` is **schema-eligible** iff every transitively contained field/variant payload is schema-eligible:
- **Eligible:** Primitives above, `Decimal53(s)`, `DecimalBig(s)`, compounds (`Array`, `Option`, `Outcome`, `Map`, `Set`, tuples, anonymous records), `domain`, `struct`, `type` (ADT), and `@derive(Schema)` `opaque type`.
- **Strictly Forbidden (`SchemaForbiddenType`):**
  - `Secret(a)` anywhere inside `T` (bidirectional schemas can NEVER serialize or accept secrets).
  - **All trusted sink & security-branded types:** `StaticText`, `Url`, `ClassList`, `Html`, `Sql(m)`, and `auth` principal types (untrusted wire input can NEVER construct a trusted sink or principal without passing through an explicit domain validator/verifier).
  - First-class functions `fn(...) -> ...`, region-bound/runtime handles (`Scope(r)`, `Tx(r)`, `Stream(r, a)`, `Ref(r, a)`, `View(m)`, `Sub(m)`, `opaque foreign type` without custom codec).
- **Separate decode-only `ConfigSchema(T)` for `Std.Config`:**
  - `Std.Config.load(schema: ConfigSchema(T))` uses a distinct **decode-only** `ConfigSchema(T)` type (constructed via `Config.{string, int, bool, secret, optional, record}` or `@derive(ConfigSchema)`).
  - `ConfigSchema(T)` has **NO encode operation**, cannot be passed to `Json.encode`, `remote fn`, or HTTP response encoders, permits `Secret(Text)` fields, accumulates all missing/invalid config errors, and strictly redacts secret values and suggestions in `ConfigError`.

#### Canonical JSON Wire Formats, Finiteness & `Json.decode_string` Contract
- **`Int` / `Int32` / `WrapInt32`:** Lexeme-preserving JSON integer within exact range (rejects `9007199254740991.4`, `1.00000000000000001`, `1e-1000`, and fractional lexemes before JS `number` conversion).
- **`Float64`:** Finite JSON number only — **rejects `NaN` AND `±Infinity`** (including overflowed lexemes like `1e309`; `FacadeGen` JSON codecs pass `reject_non_finite = true`, fixing `facade.blood:858`).
- **`BigInt`:** Canonical base-10 integer string (`"0"`, `"-42"`, `"123456789012345678901234567890"`; no leading zeros except `"0"`, no precision loss).
- **`Decimal53(s)` / `DecimalBig(s)`:** Canonical fixed-scale base-10 decimal string (`"19.99"`, `SPEC.md` §3.2).
- **`Unit`:** JSON `null` (matching OpenAPI `{"type":"null"}` at `l1_schema.blood:353`, fixing `facade.blood:863` for JSON).
- **`Bytes`:** Unpadded base64url string (RFC 4648 §5).
- **`Option(a)`:**
  - When `a`'s wire representation cannot be `null` (most types): JSON `null` for `None`, bare wire encoding of `a` for `Some(v)`.
  - When `a` can serialize to `null` (`Unit` or nested `Option(b)`): canonical tagged object `{"tag":"None"}` / `{"tag":"Some","value":...}` (preventing `Some(None)` / `None` ambiguity; emitted as `oneOf` in OpenAPI 3.1).
  - **HTTP routes** (`remote fn` with `http`) use the same JSON for parameters, results and errors. There, a field or body parameter of an `Option` type may also be absent, which means `None`; the OpenAPI schema does not list it in `required`. Calls without an `http` clause, `export fn` and `.d.ts` types keep `{"tag":...}`.
- **`Map(k, v)` / `Set(k)`:** Sorted JSON arrays `[[k, v], ...]` / `[k, ...]` rejecting duplicate keys/elements on ingress (eliminating `__proto__` pollution).
- **`struct` / anonymous record / `type` (ADT):** Prototype-safe single-read JSON object rejecting duplicate keys and unknown extra properties (`additionalProperties: false` unless explicitly opted in); ADTs use tagged `{"tag":"Variant", ...}`.
- **Fallible `Json.decode_string` contract:**
  ```taut
  pub fn decode_string(schema: Schema(a, rd, re), raw: Text) -> a fails Schema.DecodeError
  ```
  Enforces all `SPEC.md` §5.3 ingress caps (max depth `32`, max nodes `250_000`, max payload `32 MiB`, max array length `1_000_000`, max single string `2^24` UTF-16 units) **during parsing before materialization**, preserves numeric lexemes, validates all nominal `domain`/`struct`/`opaque` invariants on the completed private copy, and accumulates structured `Schema.DecodeError { kind, message, path, suggestions? }` failures returned via `fails` (handleable via `?` / `try ... catch`, never an uncatchable throw).
- **Zero-cost pruning:** Synthesized `<Type>.schema` codecs are emitted only when reachable in the shared `TypeEnv` `DefId` reachability graph (`0 B` when unused).
- **Lockfile & Wire Compatibility:** For any type with `@derive(Schema)` or referenced by `export fn` / `remote fn` / `app` `Flags`, `taut.contracts.lock` records its canonical structural wire fingerprint and `@version(n)`; breaking wire changes emit `WireIncompatible` (`compiler/pkg/taut_audit/src/wire_compat.blood`).

---

## §F. Passing an Error on from `catch`

```ebnf
CatchArm ::= Pattern "=>" (Expr | "?")
```

- `T => ?` stands for one arm `T.V(x..) => fail T.V(x..)` for each variant `V` of the error type `T` that no arm above it matches with every payload. `T.V => ?` passes one variant on. Alternatives may be joined with `|`.
- The left side names an error type or a variant, without a payload. Anything else is `UnknownType`. An arm with nothing left to pass on is `UnreachablePattern`.
- The errors that it passes on are failures of the enclosing function: each must be in `fails` or in an outer `catch`. Zero-wildcard exhaustiveness (`SPEC.md` §2.2.6) stays: the type is named, and a caller sees every variant.
- The expansion takes place before bodies are checked. The checker, the verifier and every backend only see ordinary arms.
- A `catch` with a single arm `name => Expr` binds the whole error, as `Fail(name)` does for an `Outcome`. The body must raise exactly one error type, `name` must not start with `_`, and the function must not have a `fails` row: a caller's error is never caught. Whoever handles `name` still lists every variant.

---

## §G. Views That Load Later

`@lazy` before a `view` declaration permits a browser build to keep the code that only this view needs in a file of its own. It has no effect on types, effects, proofs or what the view renders. A build that is not one script ignores it, and says so.

- A call of the view renders it as soon as its code is there, with the arguments of that moment. Until then the call renders nothing. Every other part of the page keeps working, and a view that has left the page in the meantime is never rendered.
- A page that the server rendered has the view in it. The page runs the code of its lazy views before the app, so the browser takes it over as early as any other page.
- A tap on a page that the server rendered is kept until the app runs, and then handled as if it came at that moment: the first one on each element that the browser does not handle by itself.
- `build --spa --opt` writes `view-<n>-<build>.mjs` and names the view in the `views` of `spa_manifest.json`. What several views use but the app does not goes to a further file of that kind, which names all of them, or to `app.mjs` if it is less than 4 KB. What the app also uses stays in `app.mjs`. A variable that changes is in the same file as all the code that reads it. So each of them exists once. Without linking, the code stays in its module.
- The file of another build never fits. If it cannot be loaded, the page is loaded again, at most once in ten seconds; without a network connection, as soon as there is one. The files of earlier builds stay in the output directory for a week.

An attribute that the compiler does not know, that its declaration cannot have, or whose arguments have the wrong form is `InvalidAttribute`.

---

## Appendix: New `BlockReason` & Diagnostic Codes Introduced in v3.4

| Kind | Code | Trigger |
|---|---|---|
| Compile Error | `MissingCapability` | Calling `Cap.op(...)` without `Cap` in enclosing `uses`. |
| Compile Error | `CannotProvideHostEffect` | A `layer` attempting to include non-dischargeable `Host` in `provides`. |
| Compile Error | `CapOpEffectMismatch` | Layer op implementation using undeclared `Write`/`NonIdempotent`/`Async`, undeclared `fails`, or ambient caps missing from `layer`'s `uses`. |
| Compile Error | `DuplicateLayerProvider` / `LayerDependencyCycle` | Duplicate capability provider or cyclic `layer` graph. |
| Compile Error | `RegionEscape` | Scoped capability `C` (bound to `Scope(r)`), `Tx(r)`, or `Scope(r)` escaping via return, `Ref`, `after_commit`, or outer `Scope.spawn`. |
| Compile Error | `InvalidAttribute` | Unknown attribute, attribute on a declaration that cannot have it, or wrong arguments. |
| Compile Error | `DroppedEffectRow` / `InvalidRowVarPosition` | Callback row variable missing from header, header row variable missing from callbacks, or row var outside top-level callback param. |
| Compile Error | `AsyncCallbackForbiddenInSyncRow` | Passing `Async` callback to a `uses sync e` parameter (e.g., `Option.map`, `Sql.transaction`, `Sql.after_commit`). |
| Compile Error | `OverlappingErrorRow` | Callback failure set intersecting a HOF's fixed `E_fixed` set (`F_cb ∩ E_fixed ≠ ∅`). |
| Compile Error | `TransparentMustBePublic` / `TransparentMustBeLoopFree` | `@transparent` used on a private function outside `std`, or on a recursive/looping function. |
| Compile Error | `MissingRemoteAuth` / `MissingAuthVerifier` | `remote fn` missing `auth` clause, or server router missing verifier binding for an `auth Policy`. |
| Compile Error | `UnmappedRemoteErrorStatus` / `DuplicateRemoteErrorStatus` / `AmbiguousRemoteErrorStatus` | Missing, duplicate, or ambiguous error-variant mapping in `remote fn` `status`. |
| Compile Error | `UnboundStreamRegion` | SSE `remote fn` returning `Stream(r, T)` without a `scope: Scope(r)` parameter. |
| Compile Error | `HttpReadMethodEffectForbidden` | `http GET`/`HEAD` `remote fn` (handler, auth verifier, or middleware) using `Write` or `NonIdempotent`. |
| Compile Error | `AmbiguousHttpRoute` | Duplicate or colliding HTTP route templates in one router. |
| Compile Error | `SecretInRemoteSignature` / `SchemaForbiddenType` | `Secret(a)`, `StaticText`, `Url`, `ClassList`, `Html`, `Sql(m)`, auth principal, `fn`, or handle type in `remote fn` or `<Type>.schema`. |
| Compile Error | `StdlibIntegrityError` | Sidecar `std/<sha256>/` hash mismatch, symlink escape, or missing/tampered `.tt`/`.mjs`/`.tmi` file. |
| Compile Error | `ReservedStdNamespace` / `IntrinsicForbiddenOutsideStd` | User module declaring `Core.*`/`Std.*` or `intrinsic fn`. |
| Audit Block | `LayerChanged` | Change to `pub layer` signature, `is_scoped`, or transitive initializer/op body hash. |
| Audit Block | `RemoteSurfaceChanged` / `AuthVerifierChanged` | Change to `remote fn` `http`/`auth`/`status`/`idempotent`/stream flag or bound auth verifier implementation. |
| Audit Block | `ViewWitnessChanged` | Change to `pub`/`export app` view witness table, `Flags` schema, `route` codec, or `load`/`perform`/`subscriptions`/`on_defect` providers. |
| Audit Block | `WireIncompatible` | Breaking change to `<Type>.schema` / `@derive(Schema)` wire format across versions. |
| Audit Block | `TrustIncreased` | `std_sha256` change, `auth Policy -> public`, `idempotent false -> true`, or auth verifier/layer trust widening. |
