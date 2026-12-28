# Taut Language Specification — v3.4 Amendment Draft

> **Status:** Draft Amendment to Frozen [`SPEC.md`](../SPEC.md) (**v3.3 — Frozen Phase-0 Baseline**)
> **Purpose:** Formalizes the exact five language/compiler additions required for Phase 6 (`tautc` 6A–6H) without modifying frozen `SPEC.md` v3.3 until ratified.
> **Scope Discipline:** Every addition preserves v3.3's core invariants: zero-overhead pure sync JS (`uses {}` = `0 B`), 1-to-1 greppability (no barrels/aliases/cycles), fail-closed realm DAG, zero user type-level programming, zero global quantified SMT axioms, and strict `Equivalent`-only `taut audit --diff` auto-approval.

---

## Summary of Amendments to `SPEC.md` v3.3

| Section | Amends `SPEC.md` v3.3 | Summary |
|---|---|---|
| **§A** | §2.2, §5.1, §5.2, §4.5 | Capability operations (`cap ... { fn ... }`), `_ctx.caps` threading, `with_layer`, and `Scope(r)`-bound scoped layers (`layer Name(scope: Scope(r)) ...`). |
| **§B** | §2.2, §4.2.3, §4.5, §5.1, §6.2 | Rank-1 effect-row variables (`uses e`, `uses sync e`, `fails x`, `uses { Cap, ..e }`), 3-bit `(async, has_caps, fallible)` lowering specialization, and `transparent` std HOF inlining in VC generation. |
| **§C** | §4.5, §5.3, §7.2 | `remote fn` `http`, `auth`, and `status` clauses, streaming `remote fn -> Stream(r, a)` (SSE), and route-driven OpenAPI 3.1 emission. |
| **§D** | §2.2, §4.5, §7.1, §7.2 | `app` and keyed `subscriptions` declarations for `Taut UI`, replacing name-based `load`/`perform` rules. |
| **§E** | §2.2, §4.3, §4.5, §5.3, §6.1 | Hash-pinned sidecar `std/<sha256>/` (`Core.*` + `Std.*`), std-only `intrinsic fn`, and compiler-synthesized `<Type>.schema` derivation. |

### Contextual Keywords Added in v3.4 (Amends `SPEC.md` §2.2.2)
All new surface keywords are strictly **contextual** so ordinary field/parameter names remain legal:
- `sync` — only inside a `uses` clause immediately before a row variable (`uses sync e`).
- `http`, `auth`, `status` — only in `remote fn` signature clauses after the return type / `fails` / `uses` clauses.
- `public` — only immediately after `auth` in a `remote fn` header (`auth public`).
- `app` — only at top-level item start (`[pub] app Name { ... }`).
- `intrinsic` — only before `fn` at top-level item start (`[pub] intrinsic fn ...`), valid solely in `std` root modules.
- `transparent` — only as a `@transparent` attribute (or modifier) on `std`-root HOFs; forbidden in user modules.

---

## §A. Capability Operations & `Scope(r)`-Bound Scoped Layers
*Amends `SPEC.md` §5.1 (Capabilities), §5.2 (Scopes & Static Layer DI), and §4.5 (`taut.contracts.lock`).*

### A.1 Grammar
```ebnf
CapDecl       ::= Attr* ["pub"] "cap" Ident [RealmClause] [CapBody]
RealmClause   ::= "in" "realm" RealmAtom ("|" RealmAtom)*
RealmAtom     ::= "shared" | "client" | "server"
CapBody       ::= "{" CapOpDecl* "}"
CapOpDecl     ::= "fn" Ident "(" ParamList? ")" "->" Type [FailsClause] [UsesClause]

LayerDecl     ::= Attr* ["pub"] "layer" Ident [LayerScopeParam]
                  "provides" "{" PathList "}"
                  [UsesClause] [FailsClause]
                  "=" (LayerRecord | Expr)
LayerScopeParam ::= "(" Ident ":" "Scope" "(" LowerIdent ")" ")"
LayerRecord   ::= "{" (Ident ":" Expr ",")* "}"
```
- Empty/marker capabilities (`pub cap Write in realm server`) remain valid (`CapBody` omitted).
- Mandatory trailing commas apply inside `LayerRecord` and multiline `ParamList` per `SPEC.md` §2.2.2.
- Example:
  ```taut
  pub cap Clock in realm client | server {
    fn now() -> Instant
    fn monotonic() -> MonoTime
  }

  pub layer LiveDb(scope: Scope(r))
    provides { Db }
    uses { Async, Write }
    fails DbInitError
  = {
    let conn = Sqlite.open(scope: scope, path: "app.db").await?
    Scope.on_abort(scope, fn() => Sqlite.close(conn))
    { Db: Sqlite.as_db_cap(conn) }
  }
  ```

### A.2 Typing Rules
1. **Monomorphic operations only:** Every `CapOpDecl` MUST be monomorphic (zero type parameters, zero `where` bounds, zero effect-row variables). Generic convenience helpers are written as ordinary functions calling the capability operations. This guarantees every capability value is a flat record of functions with zero dictionary/vtable overhead.
2. **Operation call resolution:** Inside a function whose `uses` set contains capability `C` (either directly or via an instantiated row), `C.op(args...)` resolves to the declared `CapOpDecl` of `C`, requires `C` to be in the caller's `uses` set, and propagates any additional `uses`/`fails` declared on `CapOpDecl` (for example, an async capability op declares `uses { Async }` on its signature). Calling `C.op` without `C` in `uses` fails with `MissingCapability`.
3. **Layer typing & well-formedness:**
   - Every capability `C` in `provides { ... }` MUST be provided by exactly one binding in `LayerRecord` (or matching record type in `Expr`), where each field `{ op: fn_val, ... }` matches `C`'s `CapOpDecl` signatures exactly.
   - **Duplicate provider / cycle check:** Providing the same capability twice in one `layer` or composing layers with overlapping `provides` without explicit shadowing via nested `with_layer`, or forming a dependency cycle among `layer` declarations, is a compile-time error (`DuplicateLayerProvider` / `LayerDependencyCycle`).
   - **Scoped layer (`LayerScopeParam`):** When `layer L(scope: Scope(r))` is declared:
     - `r` is a fresh region variable bound for the layer initializer body and `provides` values.
     - `with_layer` for a scoped layer accepts the active `Scope(r)` as its first argument (`with_layer(scope, LiveDb, fn() => ...)`), or `with_scoped_layer(LiveDb, fn() => ...)` opens a fresh nested `Scope(r)` around the callback automatically.
     - **Region escape prevention (Tofte–Talpin):** Region `r` MUST NOT appear free in the return type, `fails` types, or ambient captured state escaping `Scope(r)` (enforced by existing `compiler/pkg/taut_typecheck/src/regions.blood`).
   - **Fallible layer (`fails E`):** Invoking a layer with `fails E` via `with_layer` requires `?` propagation or `try ... catch` in the caller, exactly like a fallible function call.

### A.3 Realm & Effect Rules
- Every capability in a `layer`'s `provides` and `uses` MUST be legal in the declaring module's `realm` (`cap_allowed_in_realm`, `compiler/pkg/taut_typecheck/src/env.blood:495`).
- A `layer` initializer's own `uses` (dependencies on other capabilities such as `Config`, `Clock`, `Async`, `Write`) MUST be satisfied by the enclosing `with_layer` context.
- Construction order for composed layers is topological dependency order; cleanup callbacks registered on `Scope(r)` execute in strict reverse (LIFO) order on `Ok`, `Fail`, `Interrupt`, and `Defect` (per `SPEC.md` §5.2 `Scope.on_abort`).

### A.4 Lowering ABI
- **JS Runtime `_ctx.caps`:**
  - `FiberContext` (`_ctx`) carries an immutable frozen dictionary field `_ctx.caps` mapping qualified capability keys (`"Std.Clock.Clock"`) to frozen operation records (`{ now, monotonic }`).
  - `C.op(args...)` lowers to `_ctx.caps["<qname>"].op(args...)` (passing `_ctx` to `op` only when `op` itself needs `_ctx` per §B.4).
  - `with_layer` (fixing `compiler/pkg/taut_js/src/emit_expr.blood:12150–12200`) invokes the layer initializer, checks for `_Fail` if fallible, constructs a shallow child context `_child = _ctx ? _ctx.withCaps(layerVal) : _makeSyncCapsCtx(layerVal)`, and executes the body callback with `_child`. On scope exit (or callback completion for unscoped layers), outer `_ctx` is untouched because `_ctx.caps` is never mutated in place.
  - **Sync capability callers without `Async`:** A function with `uses { Clock }` (no `Async`) lowers to a synchronous JS function `function f(_ctx, ...)` — zero Promises, zero microtasks!
  - **Pure functions (`uses {}`):** Never receive `_ctx` (`0 B` overhead, byte-identical to Phase 5B).
- **C99:** Any function with non-empty `uses` (including capability operations and `layer`/`with_layer`) is explicitly refused by name (`UnsupportedTargetFeature: capabilities/layers are not supported in taut_c`).

### A.5 Verification Rules
- Functions whose `uses` contains any capability (including capability operations) are effectful and outside the L3 pure verification subset (`SPEC.md` §4.2.3). Pure helpers invoked by them retain full L2/L3 verification.
- `layer` declarations are excluded from L3 functional proofs; their types, realms, failure sets, and `Scope(r)` region discipline are statically verified at L0/L1.

### A.6 `taut.contracts.lock` & `taut audit --diff` Rules
- `ModuleContractLock` (`compiler/pkg/taut_verify/src/lockfile.blood:50`) records for each `pub cap`: qualified name, `realm_mask`, and canonical hashes of all `CapOpDecl` signatures; and for each `pub layer`: `provides`, `uses`, `fails`, and `is_scoped` boolean.
- Changing a `pub cap`'s `realm_mask` to widen exposure flags `RealmWidened`; adding/altering `CapOpDecl` signatures flags `SignatureChanged` / `UsesWidened` / `FailsWidened`; changing a `pub layer`'s `provides`/`uses`/`fails` or removing `Scope(r)` binding blocks auto-approval (`[BLOCKED — CODEOWNERS APPROVAL REQUIRED]`).

---

## §B. Rank-1 Effect-Row Variables, `sync` Kinding & 3-Bit Specialization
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
- **Syntactic disambiguation:** Uppercase `Path` (`TransferError`, `Clock`) denotes a concrete nominal error/capability; lowercase `LowerIdent` (`e`, `x`) denotes an effect-row or failure-row variable.
- Examples:
  ```taut
  pub fn map(o: Option(a), f: fn(a) -> b uses sync e fails x) -> Option(b) uses sync e fails x
  pub fn transaction(body: fn(Tx(r)) -> a uses sync e fails x) -> a uses { Db, Write, ..sync e } fails { SqlError, ..x }
  pub fn with_span(name: StaticText, body: fn() -> a uses e fails x) -> a uses { Trace, ..e } fails x
  ```

### B.2 Typing & Kinding Rules
1. **Strictly Rank-1, Bounded Arity:**
   - Row variables are introduced implicitly by appearing in a `fn` declaration's parameter function types and return/header clauses.
   - At most **one** `uses` row variable and **one** `fails` row variable per `fn` declaration (zero higher-rank polymorphism, zero row-level type operators, zero user-defined row aliases).
   - Every row variable appearing in a function's header `uses`/`fails` MUST appear in at least one callback parameter type (no unconstrained phantom effect variables).
2. **Two Effect-Row Kinds (`uses e` vs `uses sync e`):**
   - Kind `Row` (`uses e`): May instantiate to any valid capability set (including `Async`).
   - Kind `SyncRow` (`uses sync e`): May instantiate ONLY to capability sets where **`Async ∉ E`**. Passing an `Async` callback to a `uses sync e` parameter fails with `AsyncCallbackForbiddenInSyncRow` (pointing users to explicit `Array.map_seq_async` / `Array.map_par_async` per `SPEC.md` §5.1, or explaining why `Sql.transaction` is synchronous).
   - When a row variable `e` appears in both parameter and header clauses, all occurrences must agree on kind (`sync` or unrestricted).
3. **Set-Difference Solving (Deterministic, Zero Backtracking):**
   - At a call site `hof(cb)` where `cb` has concrete `uses U_cb` and `fails F_cb`, and parameter expects `uses { C_fixed..., ..e }` / `fails { E_fixed..., ..x }`:
     - `e := U_cb \ { C_fixed... }` (must satisfy `SyncRow` if `sync`; any capability in `e` must be allowed by the caller's `uses` and module `realm`).
     - `x := F_cb \ { E_fixed... }` (propagated to caller; caller must handle via `?` or `try ... catch` if resulting `fails` is non-empty).
   - **Error-variable disjointness (`SPEC.md` §5.1):** Inside the body of a row-polymorphic HOF, `try ... catch` may catch ONLY concrete nominal error types declared explicitly in the HOF's fixed set — NEVER the abstract row variable `x` (preventing HOFs from silently swallowing caller errors).
4. **No Escaping Row-Polymorphic First-Class Values:** A row-polymorphic function cannot be stored uninstantiated in a struct/ADT field or returned as a polymorphic value; taking a first-class reference requires monomorphic instantiation at the reference site.

### B.3 Realm & Effect Rules
- Instantiating `e` with `{ Write }` or `{ NonIdempotent }` propagates `Write` and `NonIdempotent` transitively to the caller (preserving `SPEC.md` §5.4.2 RFC 9110 enforcement inside UI `load` and `Schedule.retry`).
- Every capability instantiated into `e` is checked against the caller module's `realm` (fail-closed).

### B.4 Lowering ABI — 3-Bit Specialization `(async, has_caps, fallible)`
Row-polymorphic functions are specialized on demand per reached instantiation across **3 orthogonal boolean bits**:

| Bit | Meaning | Determined By |
|---|---|---|
| `async` | `Async ∈ instantiated_uses` | Emits `async function` + `await` + `_ctx.step` |
| `has_caps` | `(instantiated_uses \ { Write, NonIdempotent }) ≠ ∅` | Passes `_ctx` parameter so `_ctx.caps` (and `FiberContext` when `async`) is available |
| `fallible` | `instantiated_fails ≠ ∅` | Emits `_Fail` sentinel checks (`if (_r instanceof _Fail) return _r;`) |

- **Critical combinations (at most 6 valid variants, since `async = true` implies `has_caps = true` for `_ctx`):**
  1. `(0, 0, 0)` — Pure sync infallible (`uses {}`, `fails {}`): `function f(a, cb)` — **no `_ctx`, no `async`, no `_Fail` checks (`0 B` overhead, byte-identical to Phase 5B)**.
  2. `(0, 0, 1)` — Pure sync fallible (`uses {}`, `fails E`): `function f(a, cb)` with `_Fail` checks, **no `_ctx`, no `async`**.
  3. `(0, 1, 0)` — Sync capability caller (`uses { Clock }`, `fails {}`): `function f(_ctx, a, cb)` — threads `_ctx` for `_ctx.caps`, **no `async`/`await`**.
  4. `(0, 1, 1)` — Sync capability + fallible: `function f(_ctx, a, cb)` with `_Fail` checks, **no `async`/`await`**.
  5. `(1, 1, 0)` — Async infallible: `async function f(_ctx, a, cb)` with `await`.
  6. `(1, 1, 1)` — Async fallible: `async function f(_ctx, a, cb)` with `await` and `_Fail` checks.
- **On-demand emission:** Driven by the shared `TypeEnv` `DefId` reachability pass (`PHASE6_PLAN.md` §2.4), only `(DefId, bits)` pairs actually reached by project roots are emitted (`_F$$mod$$fn$s000`, `$s010`, `$s111`, etc., with `$s000` keeping the clean un-suffixed symbol when non-polymorphic).
- **C99:** Supports `(0, 0, 0)` and `(0, 0, 1)` specializations when monomorphic (and generic types via `6B-c99`); refuses any specialization with `async = true` or `has_caps = true` by name (`UnsupportedTargetFeature`).

### B.5 Verification Rules — `transparent` Std HOF Inlining
*Extends `SPEC.md` §4.2.3 (First-Order + Combinators).*
- A function declared in the hash-pinned `std` root with `@transparent` (e.g., `Option.map`, `Option.and_then`, `Outcome.map`, `Array.filter`, `Array.any`, `Array.find`) MUST be pure when instantiated with `e = {}`, total (terminating, non-recursive or bounded by a verified loop measure), and carry no `assume`.
- User modules CANNOT apply `@transparent` (hard compile error `TransparentForbiddenOutsideStd`).
- During L2/L3 VC generation (`compiler/pkg/taut_verify/src/vcgen.blood`), a call to a `@transparent` std HOF instantiated with `e = {}` whose callback argument is a literal lambda or a named total function is **syntactically beta-inlined** (with alpha-renaming and `requires` / well-definedness obligations preserved) before SMT encoding.
- If the callback is an opaque function value or recursive `Tot` SCC member, VC generation rejects or falls back to `Unknown` per `SPEC.md` §4.2.3.
- Inlining a `@transparent` std HOF adds **zero** new TCB axioms (the `.tt` body itself is verified). Any collection lemma attached to an opaque std primitive still carries an explicit TCB id (`ProvedModulo`) until proved via `proof fn`.

### B.6 `taut.contracts.lock` & `taut audit --diff` Rules
- `FunctionContractLock` encodes `uses_row_kind: None | Sync | Unrestricted` and `has_fails_row: bool` in canonical signatures.
- Changing `uses sync e` to `uses e` (allowing `Async`) or widening fixed `uses`/`fails` sets triggers `UsesWidened` / `FailsWidened` (`[BLOCKED — CODEOWNERS APPROVAL REQUIRED]`).

---

## §C. `remote fn` HTTP, Auth, Status & SSE Clauses
*Amends `SPEC.md` §7.2 (`remote fn` Contracts), §5.3 (OpenAPI 3.1), and §4.5 (`taut.contracts.lock`).*

### C.1 Grammar
```ebnf
RemoteClauses ::= HttpClause AuthClause [StatusClause]
HttpClause    ::= "http" HttpMethod StringLit
HttpMethod    ::= "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"
AuthClause    ::= "auth" ("public" | Path)
StatusClause  ::= "status" "{" (Ident ":" IntLit ",")* "}"
```
- `RemoteClauses` appear only on `remote fn` declarations (both in `realm shared` contract stubs and validated against `realm server` implementations).
- Example (JSON RPC route):
  ```taut
  pub remote fn get_poll(id: PollId) -> PollDetail
    fails  { PollNotFound, Unauthorized }
    http   GET "/api/facilitator/polls/{id}"
    auth   Facilitator
    status { PollNotFound: 404, Unauthorized: 401 }
  ```
- Example (SSE streaming route):
  ```taut
  pub remote fn stream_room(code: JoinCode) -> Stream(r, RoomEvent)
    fails  { RoomNotFound, Unauthorized }
    http   GET "/api/rooms/{code}/events"
    auth   public
    status { RoomNotFound: 404, Unauthorized: 401 }
  ```

### C.2 Typing Rules
1. **Path template validation:**
   - The `http` path MUST be a static string literal starting with `/` containing only valid URL path segments and `{ident}` placeholders.
   - Every `{ident}` placeholder MUST match a declared parameter of the `remote fn` whose type has a canonical scalar/path codec (`Text`, `Int`, `Int32`, `Uuid`, `domain`/`opaque` wrapping one of those). Duplicate `{ident}` in one path is a compile error.
   - Remaining parameters: for `GET`/`HEAD`/`DELETE`, bound as URL query parameters (must have scalar/optional-scalar codecs); for `POST`/`PUT`/`PATCH`, bound as a single validated JSON request body (using `<Type>.schema` / `FacadeGen`).
2. **Auth binding (`auth Policy | public`):**
   - `auth` is **mandatory** on every HTTP `remote fn` (omitting `auth` is a compile error `MissingRemoteAuth`; unauthenticated endpoints must write `auth public`).
   - When `auth Policy` is written in a `realm shared` contract, `Policy` names a principal type (or auth policy) whose verifier function (`Http.Request -> Policy uses ... fails Unauthorized`) is bound on the `realm server` router. The `realm server` implementation of the `remote fn` receives `principal: Policy` as an explicit first parameter, statically preventing unauthenticated handler execution.
   - When `auth Policy` is non-public, the `remote fn`'s `fails` set MUST include the auth policy's failure error (e.g., `Unauthorized`) unless mapped globally by the auth policy.
3. **Exhaustive status mapping:**
   - Every error variant across every error type in `fails` MUST map to a valid `4xx`/`5xx` HTTP status code (`400..=599`) in `status { ... }` (error-type-level or variant-level mapping; duplicate or unmapped variants are compile errors `UnmappedRemoteErrorStatus`).
   - `Secret(a)` is forbidden in `remote fn` parameters, return types, error payloads, and `Stream(r, a)` item types (`SecretInRemoteSignature`).
4. **Route table uniqueness:** Across all `remote fn` routes registered in an `Http.serve` router, duplicate `(Method, NormalizedPath)` or ambiguous dynamic segment collisions (e.g. `/polls/{id}` vs `/polls/{slug}`) are compile errors (`AmbiguousHttpRoute`).
5. **Streaming `remote fn` (SSE):** A `remote fn` returning `Stream(r, T)` MUST use `http GET`, and `T` must be schema-serializable (no `Secret`, no `Fn`).

### C.3 Realm & Effect Rules
- `remote fn` contracts live in `realm shared` (no body); implementations live in `realm server`. Client modules import only the generated client stub (zero server code in client bundles).
- **`GET` and `HEAD` safety (RFC 9110):** Server implementations of `http GET` or `http HEAD` `remote fn`s statically forbid `Write` in their `uses` set (`HttpReadMethodWriteForbidden`).
- `POST`/`PUT`/`PATCH`/`DELETE` handlers may use `Write` and `NonIdempotent`. Client stubs for `GET`/`HEAD`/`PUT`/`DELETE` without `NonIdempotent` may be retried via `Schedule.retry`; `POST` defaults to `NonIdempotent` unless explicitly declared `idempotent true`.

### C.4 Lowering ABI & OpenAPI 3.1
- **Server JS (`emit_remote_handler_facade`, `compiler/pkg/taut_js/src/facade.blood:3972`):** Compiles each `remote fn` to a typed Fetch route descriptor `{ method, pattern, decodePath, decodeQueryOrBody, authPolicy, statusMap, encodeResult, isStream, impl }` plugged into `Http.serve` / `_taut_rpc.mjs`.
  - Decode errors → `422` JSON (`Schema.DecodeError`); wrong method → `405` + `Allow`; body over cap → `413`; bad `Content-Type` → `415`; unhandled `Defect` → opaque `500` with trace ID.
  - SSE routes stream `Content-Type: text/event-stream; charset=utf-8` with schema-encoded `data:` lines, `id:` sequence numbers, 25 s `: keep-alive\n\n` comments, and abort-signal cancellation of the handler `Scope(r)`. Auth runs **before** headers flush (returning `401`/`403` normally).
- **Client JS (`emit_remote_stub_facade`, `compiler/pkg/taut_js/src/facade.blood:3812`):** Emits typed `fetch` calls (for SSE: streaming `fetch` reader with bearer auth + jittered backoff reconnect) decoding response JSON via `<Type>.schema` into `Ok(T)` or `_Fail(ErrorVariant)`.
- **OpenAPI 3.1 (`compiler/pkg/taut_typecheck/src/l1_schema.blood:94`):** `dump_openapi_json` emits real paths, methods, path/query/body schemas, security schemes (from `auth`), response status codes (from `status`), `text/event-stream` media types for SSE routes, and `x-taut-invariant` extensions.
- **C99:** Explicitly refused by name (`UnsupportedTargetFeature: remote fn HTTP/SSE not supported in taut_c`).

### C.5 Verification Rules
- `remote fn` server handlers are effectful (`uses { Async, ... }`), so L3 proofs live on the pure domain/decision functions they call.
- Wire compatibility of request/response/stream schemas is checked statically by `taut audit --diff` (`WireIncompatible`, `SPEC.md` §5.3).

### C.6 `taut.contracts.lock` & `taut audit --diff` Rules
- `FunctionContractLock` stores `remote_http_method`, `remote_http_path`, `remote_auth_policy` (`"public"` or qualified policy name), `remote_status_map` (canonical sorted JSON), and `remote_is_stream`.
- Any change to method, path, status map, or stream flag emits `RemoteSurfaceChanged` (`[BLOCKED — CODEOWNERS APPROVAL REQUIRED]`).
- Changing `auth Policy` → `auth public` (or relaxing a policy) emits BOTH `RemoteSurfaceChanged` AND `TrustIncreased`.

---

## §D. `app` & Keyed `subscriptions` Declarations (`Taut UI`)
*Amends `SPEC.md` §7.2 (Pure L3 TEA State Machines Over React 19 Adapter) and §4.5 (`taut.contracts.lock`).*

### D.1 Grammar
```ebnf
AppDecl       ::= Attr* ["pub"] ["export"] "app" Ident "{" AppField+ "}"
AppField      ::= ("machine" | "view" | "load" | "perform" | "subscriptions" | "route")
                  ":" Expr ","
```
- Required fields: `machine`, `view`.
- Optional fields: `load`, `perform`, `subscriptions`, `route`. Each field may appear at most once; trailing commas are mandatory.
- Example:
  ```taut
  pub export app Workshop {
    machine: Room,
    view: room_view,
    load: load,
    perform: perform,
    subscriptions: subscriptions,
    route: Route.codec,
  }
  ```

### D.2 Typing Rules
Let `machine` resolve to a `MachineDecl` (`compiler/pkg/taut_syntax/src/ast.blood:482`) with `(State, Msg, Cmd)`, where `Msg` is either a single sum type or split `(UiMsg, ServerMsg)` (per `SPEC.md` §7.2):
1. `view`: Must have type `fn(State) -> View(UiMsg)` (pure, `uses {}`, `fails {}`, valid HTML/SVG `content { ... }`).
2. `load` (optional): Must have type `fn(Need) -> ServerMsg uses E fails {}` where **`Write ∉ E`**, **`NonIdempotent ∉ E`**, and outward `fails` is strictly `{}`. Replaces the fragile function-name check at `compiler/pkg/taut_typecheck/src/check_module.blood:2320–2335` (which is deprecated and removed once `app` lands in 6G).
3. `perform` (optional): Must have type `fn(Cmd) -> ServerMsg uses E fails {}` where outward `fails` is strictly `{}` (all internal errors caught via `try ... catch` into `ServerMsg`).
4. `subscriptions` (optional): Must have type `fn(State) -> Array(Sub(ServerMsg))` with **`uses {}`** and **`fails {}`** (pure declarative subscription list, evaluated from `State` just like `needs`).
   - Every `Sub(msg)` value carries a mandatory `key: Text` (or `Eq`-derivable key) and a declarative source constructor (`Sub.stream`, `Sub.interval`, `Sub.visibility`, `Sub.online`, `Sub.storage`).
   - Duplicate keys at runtime are rejected/logged deterministically by the audited adapter.
5. `route` (optional): Must have type `RouteCodec(Route)` providing pure `parse: fn(UrlPath) -> Option(Route)` and `print: fn(Route) -> Text`, plus a `State <-> Route` bridge msg constructor.
6. `View` and `Sub` remain banned inside `State`.

### D.3 Realm & Effect Rules
- `app` declarations live in `realm client` (since they wire client IO `load`/`perform`/`subscriptions` and emit DOM `mount`). The referenced `machine` and `view` stay in `realm shared` so SSR and L3 verification remain completely client-free.
- Subscription lifecycle is bound to an adapter-managed `Scope(r)` per active key:
  - New key added → opens `Scope(r)` and starts source with epoch `ep`.
  - Key unchanged → keeps existing stream/timer alive across renders.
  - Key removed or app unmounted → closes `Scope(r)` (cancelling SSE fetch / clearing timer) and increments epoch; any late message carrying an old epoch is dropped before reaching `update`.
  - Snapshots/events with `revision <= last_applied_revision` are ignored by `Sub.stream` deduplication.

### D.4 Lowering ABI
- `pub export app Name { ... }` emits an audited ESM entry exporting `mount(element, flags)` (and `createController(flags)` for headless tests) wired to `createTautController` (`compiler/pkg/taut_js/src/ui_runtime.blood:194`), automatically importing only the optional sidecar runtime chunks actually used (`route` → `_taut_router.mjs`, `subscriptions` SSE → `_taut_stream_client.mjs`, `0 B` when omitted).
- Base UI runtime budget stays `<= 4,736 B` gz.
- **C99:** Explicitly refused by name (`UnsupportedTargetFeature: app/UI not supported in taut_c`).

### D.5 Verification Rules
- `machine`'s `init` and `update` remain pure `uses {}`, `fails {}` L3-verifiable functions.
- `subscriptions(state)` is pure (`uses {}`, `fails {}`) and eligible for L2/L3 verification (e.g., proving that a logged-out state returns `[]` — zero active subscriptions!).

### D.6 `taut.contracts.lock` & `taut audit --diff` Rules
- `ModuleContractLock` records each `pub app`'s `machine`, `view`, `load`, `perform`, `subscriptions`, and `route` target symbols and `View` witness tables (`SPEC.md` §7.3).
- Adding/removing `load`/`perform`/`subscriptions` targets or changing `View` action witnesses blocks auto-approval (`ExposureChanged` / `RemoteSurfaceChanged` / `ViewWitnessChanged`).

---

## §E. Hash-Pinned Sidecar `std/<sha256>/`, `intrinsic fn` & `<Type>.schema` Derivation
*Amends `SPEC.md` §2.2.1 (Module Resolution), §4.3 (CI Cache), §4.5 (`taut.contracts.lock`), and §5.3 (Unified Bidirectional Schemas).*

### E.1 Hash-Pinned Sidecar Layout & Integrity Rules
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
1. **Integrity check:** `tautc` embeds the exact 32-byte SHA-256 Merkle/manifest hash of `std/<sha256>/`. At startup (before parsing user code), `tautc` verifies `manifest.json` and every loaded `.tt`/`.mjs` file against the pinned hash. Any mismatch, missing file, or extra unhashed file in `std/` aborts compilation with `StdlibIntegrityError`.
2. **Override discipline:** `--std-dir <path>` / `TAUT_STD_DIR` is permitted for packaging/relocation, and MUST still match the embedded SHA-256 under `--ci` (non-CI dev flag `--allow-unpinned-std` is explicitly logged in `taut audit` TCB and forbidden under `--ci`).
3. **Ordered multi-root resolution:** Resolver (`compiler/pkg/taut_core/src/resolver.blood:523,989`) resolves modules across `[std, project]`:
   - `Core.*` and `Std.*` are **strictly reserved** for the `std` root. Any user module declaring `module Core.*` or `module Std.*` fails with `ReservedStdNamespace`.
   - Zero shadowing: a project module cannot share a module path with a `std` module.
   - Zero barrels, zero aliases, zero cycles still hold across the unified DAG.
   - `Core.*` and `Std.*` modules MUST have zero top-level side effects (`uses {}` on all top-level `let` initializers).

### E.2 `intrinsic fn` Grammar & Restriction
```ebnf
IntrinsicFnDecl ::= Attr* ["pub"] "intrinsic" "fn" Ident "(" ParamList? ")"
                    "->" Type [WhereClause] [FailsClause] [UsesClause]
                    ReqClause* EnsClause*
```
- **Std-only restriction:** `intrinsic fn` is legal **strictly** inside modules loaded from the verified `std` root. In any project/user module, `intrinsic fn` is a hard compile error (`IntrinsicForbiddenOutsideStd`).
- **Registry binding:** Every `intrinsic fn` MUST correspond 1-to-1 to a registered `IntrinsicId` in `compiler/pkg/taut_core/src/intrinsics.blood` (new in Phase 6A) with matching arity, parameter types, return type, `uses`, `fails`, and `realm`. Mismatches fail `tautc`'s internal consistency check during stdlib verification.
- **Contracts & TCB:** Any `ensures` clause on an `intrinsic fn` that is not backed by a `proof fn` over a pure `.tt` model is recorded as an explicit TCB axiom id (surfacing in `tautc audit` and tainting callers as `ProvedModulo` per `SPEC.md` §4.4).

### E.3 Compiler-Synthesized `<Type>.schema` Derivation
*Extends `SPEC.md` §5.3 (Unified Bidirectional Schemas `Schema(a, rd, re)`).*

#### Grammar & Opt-In / Automatic Availability
- Every `domain`, `opaque type`, `struct`, and closed `type` (ADT) declared in a module automatically exposes a compiler-synthesized value `<Type>.schema` of type `Schema(Type, Type, Type)` **when eligible**, OR via explicit `@derive(Schema)` (and optional `@version(n)` per `compiler/pkg/taut_typecheck/src/l1_schema.blood:14`) when the author wants compile-time verification that eligibility is never broken:
  - Concrete monomorphic types: `PollDetail.schema : Schema(PollDetail, PollDetail, PollDetail)`.
  - Parametric types `Box(a)`: `Box.schema(a_schema: Schema(a, a, a)) -> Schema(Box(a), Box(a), Box(a))` (compositional schema constructor).
  - Visibility follows the type's visibility: for `pub opaque type T = Base`, `T.schema` is public ONLY if the module exports it (`@derive(Schema)` on `pub opaque type`) so encapsulation is never bypassed accidentally!

#### Typing & Eligibility Rules
A type `T` is **schema-eligible** iff every transitively contained field/variant payload is schema-eligible:
- **Eligible primitives:** `Bool`, `Int`, `Int32`, `WrapInt32`, `BigInt`, `Decimal53(s)` (wire: branded decimal string per `SPEC.md` §3.2), `DecimalBig(s)`, `Float64` (finite JSON number only; `NaN`/`±Infinity` rejected), `Text` (well-formed UTF-16 scalar string), `Unit`, `Bytes` (base64url string).
- **Eligible compounds:** `Array(a)`, `Option(a)`, `Outcome(a, e)`, `Map(k, v)` (wire: sorted `[[k, v], ...]`), `Set(k)` (wire: sorted `[k, ...]`), tuples, anonymous records, `domain`, `struct`, `type` (ADT, tagged `{ "tag": "Variant", ... }`), and `opaque type` (when `@derive(Schema)` is declared on the `opaque type`).
- **Strictly Forbidden (compile error `SchemaForbiddenType`):**
  - `Secret(a)` anywhere inside `T` (preserving `SPEC.md` §5.1 confidentiality — secrets can NEVER be serialized via `<Type>.schema`!).
  - First-class function types `fn(...) -> ...`.
  - Region-bound / capability / runtime-handle types (`Scope(r)`, `Tx(r)`, `Stream(r, a)`, `Ref(r, a)`, `View(m)`, `Sub(m)`, `opaque foreign type` without custom codec).

#### Runtime Codec Semantics & Ingress Safety Caps
- `<Type>.schema` reuses `FacadeGen`'s single-read, prototype-safe ingress and deep-copy egress codecs (`compiler/pkg/taut_js/src/facade.blood:983–1750,2662`) and `l1_schema.blood`'s OpenAPI 3.1 emitters (`241–358`).
- Enforces all `SPEC.md` §5.3 default ingress safety caps (max depth `32`, max nodes `250_000`, max payload `32 MiB`, max array length `1_000_000`, max single string `2^24` UTF-16 units), all nominal `domain` `lo..=hi` bounds, and all `struct`/`opaque` `invariant`s (using `MathInt`/`MathDecimal`-exact evaluation on the completed private copy).
- Accumulates structured `Schema.DecodeError { kind, message, path, suggestions? }` errors (redacting values on error paths if ever nested near sensitive config decoding).
- **Zero-cost pruning:** Synthesized `<Type>.schema` codecs are emitted **only** when `<Type>.schema` is reachable in the `TypeEnv` `DefId` call graph (e.g., passed to `Json.decode_string`, `Sql.all`, `Http`, or `remote fn`). Unused types pay `0 B`.

#### Verification, Lockfile & Wire-Compatibility Rules
- `<Type>.schema` validation checks are runtime boundary checks (L0/L1); they enforce every L2/L3 nominal invariant at the wire boundary so verified pure cores can assume well-formed inputs.
- For any type with `@derive(Schema)` or referenced by a `pub export` / `remote fn`, `taut.contracts.lock` stores its canonical structural wire fingerprint and `@version(n)`. Breaking wire edits (renaming/removing fields, removing ADT variants, narrowing domain bounds on decode, changing decimal scale) trigger `WireIncompatible` in `taut audit --diff` (`compiler/pkg/taut_audit/src/wire_compat.blood`).

---

## Appendix: New `BlockReason` & Diagnostic Codes Introduced in v3.4

| Kind | Code | Trigger |
|---|---|---|
| Compile Error | `MissingCapability` | Calling `Cap.op(...)` without `Cap` in enclosing `uses`. |
| Compile Error | `DuplicateLayerProvider` / `LayerDependencyCycle` | Duplicate capability provider or cyclic `layer` graph. |
| Compile Error | `AsyncCallbackForbiddenInSyncRow` | Passing `Async` callback to a `uses sync e` parameter (e.g., `Option.map`, `Sql.transaction`). |
| Compile Error | `MissingRemoteAuth` / `UnmappedRemoteErrorStatus` | `remote fn` missing `auth` clause or unmapped `fails` variant in `status`. |
| Compile Error | `HttpReadMethodWriteForbidden` | `http GET`/`HEAD` `remote fn` implementation using `Write`. |
| Compile Error | `AmbiguousHttpRoute` | Duplicate or colliding HTTP route templates in one router. |
| Compile Error | `SecretInRemoteSignature` / `SchemaForbiddenType` | `Secret(a)` (or `fn`/`Scope`/`View`) in `remote fn` or `<Type>.schema`. |
| Compile Error | `StdlibIntegrityError` | Sidecar `std/<sha256>/` hash mismatch or missing/tampered file. |
| Compile Error | `ReservedStdNamespace` / `IntrinsicForbiddenOutsideStd` / `TransparentForbiddenOutsideStd` | User module declaring `Core.*`/`Std.*`, `intrinsic fn`, or `@transparent`. |
| Audit Block | `RemoteSurfaceChanged` | Any change to `remote fn` `http`, `auth`, `status`, or streaming flag. |
| Audit Block | `ViewWitnessChanged` | Any change to `app` view action witness table or `load`/`perform`/`subscriptions` bindings. |
| Audit Block | `WireIncompatible` | Breaking change to `<Type>.schema` / `@derive(Schema)` wire format across versions. |
