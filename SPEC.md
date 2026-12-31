# Taut — Architecture & Language Specification (v3.3, Frozen Phase-0 Baseline)

> **Working Name:** `Taut` (source `.tt`, generated lockfile `taut.contracts.lock`, binary cache `.tmi`) — *working name, swappable*
> **Compiler Implementation:** Native single binary written directly in stock **Blood `0.0.22+`** (reusing `bpurs`'s proven incremental arena/worker/cache engine architecture)
> **Primary Target (v1):** Ultra-performant modern JavaScript (ES Modules + `.d.ts` + VLQ v3 sourcemaps), tuned for V8 and JavaScriptCore
> **Initial Product Wedge (v1):** Verified Decision Cores embedded in TypeScript/React applications (billing, ledgers, inventory, RBAC, AI-agent guardrails, headless UI state machines), expanding to full headless services in Phase 3 and native verified UI (`Taut UI`) post-Phase 3
> **Target-Neutrality Contract:** Core operational semantics and Verification IR are strictly target-agnostic so a future native (C + Perceus RC) or WebAssembly backend can be added without altering source semantics

> **Verification amended by [RFC-0003](research/RFC-0003-verification.md):** executable rules replace the L0–L3 ladder, `ensures` on ordinary functions, `@complete`, `unspecified`, check erasure and automatic approval. The compiler follows the RFC wherever this frozen text differs.

---

## 1. Executive Charter, Formal Guarantee & Explicit Non-Goals

### 1.1 Core Thesis
AI coding agents invert programming language economics:
- **Writing verbosity is now nearly free** — agents effortlessly write explicit signatures, named arguments, frame conditions, exhaustive matches, and capability sets.
- **Hidden behavior and non-local context are maximally expensive** — every implicit coercion, barrel re-export, import alias, ambient global, clever operator chain, overloaded typeclass dispatch, or LSP-only inferred type burns both agent iterations and human audit attention.

`Taut` is a **clean-break, human-auditable, AI-authored verified language** compiling to hand-written-grade JavaScript. It combines PureScript's pure algebraic semantics, Elm/Gleam's surface minimalism, Go's greppability & DAG-cached builds/tests, Zig's line-prefixed multiline strings, Ada/SPARK's graded assurance and bounded numerics, Koka/Effect's explicit failure/capability discipline, and FoundationDB's deterministic simulation—on top of `bpurs`'s sub-50 ms incremental native compiler engine.

### 1.2 Scoped Verification Guarantee (Replacing "Zero-Runtime-Error")
`Taut` makes a scoped, mechanically auditable guarantee over its **verified pure subset** (first-order functions plus built-in combinators with inlined literal lambdas / named total functions; synchronous, immutable, total):

> **The Taut Pure Verification Guarantee (L3):** For every accepted bare-`Proved` function in the verified pure subset and every well-formed input satisfying its `requires` and nominal type `invariant`s, evaluation under Taut's Reference Operational Semantics terminates in finite steps with exactly one `Ok` or declared `Fail` outcome (never `Defect` or `Interrupt`), encounters no arithmetic overflow, division by zero, or out-of-bounds access, performs no external side effects, and satisfies its complete outcome `ensures` contract—**conditional on** the explicitly enumerated Trusted Computing Base (TCB: VC generator, pinned SMT solver, native octagon prover when enabled without CI Z3 re-check, any unproved built-in collection axioms, compiler/runtime, trusted unmodified JS realm intrinsics such as `Object.prototype`, and any `Assumed` foreign bindings listed in `taut audit`).

**Separately tracked guarantees & explicit exclusions:**
- **Compiled JS conformance:** Validated continuously via differential testing against the Executable Reference Interpreter and `--runtime-check-specs`.
- **JS/TS boundary safety:** Enforced by validated public ESM facades and copy-on-ingress/egress FFI decoders (§5.4).
- **Effectful/Async code & host failures:** Explicitly excluded from termination proofs (`Async` carries `Div`); out-of-memory, engine-specific array ceilings below `Array.MAX_LEN` (e.g., V8's `FixedArray::kMaxLength`), host crashes, external service bugs, and non-tail stack exhaustion on hostile input sizes are outside the static guarantee.

### 1.3 Graded Assurance Ladder (Static Enforcement Only; Separated from Testing Evidence)
Every `.tt` module explicitly declares its assurance level via `level L0 | L1 | L2 | L3` in the module header (recorded in `taut.contracts.lock` so L3→L0 downgrades are caught in CI). Testing and simulation are tracked separately as falsification evidence (§4.4):

| Level | Mode | Static Guarantees Enforced | Available In |
|---|---|---|---|
| **L0** | `checked` | Sound types, nominal invariants (runtime-checked), checked numerics (runtime guards), exhaustive ADTs, audited syntax, explicit `fails`. | Phase 1 |
| **L1** | `audited` | L0 + explicit capability sets (`uses`), `Secret`/sink-safe types, copy-on-ingress/egress Checked FFI, `taut audit` TCB ledger & AST contract diff. | Phase 1 |
| **L2** | `safe` | L1 + SMT-proved runtime-error freedom (overflow, div-by-zero, bounds, `unreachable`) AND discharging callee `requires` for pure total functions; bans unapproved FFI. | Phase 2 |
| **L3** | `verified` | L2 + SMT-proved functional `requires`/`ensures` postconditions, nominal `invariant` preservation, vacuity, inhabitation, & determinacy audit, Z3 semantic diff & `taut.contracts.lock` CI gate. | Phase 2 |

### 1.4 Explicit Non-Goals (Cut from v1)
1. **Whole-program monomorphization** (replaced by bounded, hot-site `.tmi` specialization).
2. **Perceus in-place mutation in JS** (JS lacks runtime reference counts; replaced by verified-pure loop fusion and scoped `Array.build`).
3. **Full linear/affine types & borrow checking** (collides with `Interrupt`/`Fail`; replaced by pure return values, Tofte–Talpin `Scope(r)` regions, and DB-level transactional APIs).
4. **Honda/Wadler session types** (brittle under disconnects & rolling deploys; replaced by versioned `RD`/`RE` schemas + explicit ADT state machines).
5. **General multi-shot algebraic effect handlers** (replaced by direct sync calls + typed `fails` + one-shot `FiberContext`-threaded `Async`).
6. **Asynchronous STM with undo logs** (corrupts concurrent commits; replaced by private local builders and DB transactions, with synchronous `Ref`-only `atomic` deferred to Phase 5).
7. **Macros, angle-bracket JSX syntax, custom infix operators, point-free golf, monad transformers, type-level programming (`RowToList`, fundeps, polykinds, type-level strings), barrel re-export files, import aliasing (`as`), React Server Components (RSC), `Partial`, `unsafeCoerce`, `Coercible`, and PureScript 0.15 compatibility.**
8. **Multi-target transpilation in v1.**

---

## 2. Language Design: "AI Writes, Human Audits"

### 2.1 Flagship Verified Example (Conforming to All v3.3 Rules)
The entire grammar and core API fit cleanly inside ~10k tokens (`taut spec --json`), formatted by a zero-option, diff-stable `taut fmt` with mandatory trailing commas on multiline lists/records/args.

```taut
module Billing.Ledger
level L3

import Core.Text

-- Nominal bounded numeric domain (exposes built-in numeric ops & range to importers)
-- Decimal-literal bounds eliminate 100x coefficient-vs-value ambiguity!
pub domain Usd = Decimal53(2) in 0.00d..=100_000_000_000.00d

-- Encapsulated opaque type (representation & construction hidden outside this module)
pub opaque type AccountId = Text
  invariant !Text.is_empty(self)

-- Nominal struct (struct != anonymous structural record): invariants enforced on every construction/update
pub struct Account {
  id: AccountId,
  balance: Usd,
  frozen: Bool,
}

-- Distinct nominal error type (guaranteed unique runtime class tag; NEVER erased to raw SMIs)
pub error TransferError =
  | SameAccount
  | AccountFrozen { id: AccountId }
  | InsufficientFunds { available: Usd, requested: Usd }
  | BalanceLimitExceeded { id: AccountId }

-- CONTRACT: inline source of truth; transitive hash, level & evidence locked in `taut.contracts.lock`
@complete
pub export fn transfer(
  from: Account,
  to: Account,
  amount: Usd,
) -> (Account, Account)
  fails    TransferError
  uses     {}
  requires amount > 0.00d
  -- Contracts preserve domain typing (`MathDecimal(2)`, `MathInt`) and drop only range bounds.
  -- Partial ops & nominal constructions inside contracts carry path-sensitive well-definedness VCs.
  ensures  outcome ==
    if from.id == to.id {
      Fail(SameAccount)
    } else if from.frozen {
      Fail(AccountFrozen { id: from.id })
    } else if to.frozen {
      Fail(AccountFrozen { id: to.id })
    } else if from.balance < amount {
      Fail(InsufficientFunds { available: from.balance, requested: amount })
    } else if to.balance > Usd.max - amount {
      Fail(BalanceLimitExceeded { id: to.id })
    } else {
      Ok((
        Account { ..from, balance: from.balance - amount },
        Account { ..to,   balance: to.balance + amount },
      ))
    }
  ensures  match outcome {
    Ok((next_from, next_to)) =>
      next_from.balance + next_to.balance == from.balance + to.balance,
    Fail(_) => true,
  }
= {
  if from.id == to.id { fail SameAccount }
  if from.frozen { fail AccountFrozen { id: from.id } }
  if to.frozen { fail AccountFrozen { id: to.id } }
  if from.balance < amount {
    fail InsufficientFunds { available: from.balance, requested: amount }
  }
  if to.balance > Usd.max - amount {
    fail BalanceLimitExceeded { id: to.id }
  }
  (
    Account { ..from, balance: from.balance - amount },
    Account { ..to,   balance: to.balance + amount },
  )
}
```

### 2.2 Syntactic, Agent-Ergonomic & Greppability Rules
1. **Zero-LSP 1-to-1 Greppability (No Barrels, No Aliases, No Import Cycles):**
   - Strict **1-to-1 mapping** between module path and file path (`Billing.Ledger` ALWAYS lives at `src/Billing/Ledger.tt`). Import cycles are compile errors.
   - **Zero barrel re-export files** (`pub use` / re-exporting foreign symbols is forbidden). Every symbol is imported from the exact module that declares it.
   - **Qualified Go-style usage by default** (`Text.is_empty`, `Ledger.transfer`) and **module import aliasing (`as`) is forbidden** (when two imported modules share a leaf name, disambiguate via full module path `A.User.fn`; `foreign npm "pkg" as Name` is a package binding, not a module alias).
   - Zero wildcard imports; zero variable shadowing; mandatory full signatures on all `pub` declarations (`taut check --fix` can annotate non-obvious local `let` bindings, but never inserts narrowing annotations on unnarrowed domain expressions).
2. **Line-Prefixed Multiline Strings, Statement Termination, Grammar Disambiguation & Diff Stability:**
   - Brace-delimited `{ ... }` blocks (never significant whitespace). **Contextual keywords** for core + future UI extensions: `realm` (module header only), `view` (item start only), `remote` (before `fn` only), `component` (after `foreign` only), `key` (after `for p in e` only)—so ordinary field/parameter names like `key: IdempotencyKey` and `pub fn view(...)` remain legal.
   - **Statement-termination rule:** Postfix `(`, `[`, and trailing `{` must start on the **same line** as the preceding token; a line starting with unary `-` begins a new expression; a block-form `if`/`match`/`for` in statement position terminates its statement (so `if ... { fail ... }\n(a, b)` parses unambiguously).
   - **Unambiguous `HeadExpr` trailing-brace rule:** Unparenthesized `if`, `match`, `for ... in`, and `key` heads accept `HeadExpr`, which forbids **both** struct literals **and** trailing-block calls unless enclosed in `(...)` or `[...]` (e.g., `if (x == Foo { a: 1 }) { ... }`). Trailing-block calls are legal only inside `view` child blocks.
   - **Zig-style `\\` line-prefixed multiline strings** (raw literal lines, no escapes, CRLF-normalized, joined with `\n`, no triple-quoted `"""..."""` blocks) so agents reading a 20-line slice of a large file can never confuse embedded SQL/JSON/code for Taut code:
     ```taut
     let sql =
       \\SELECT id, balance_cents, active
       \\FROM gift_cards
       \\WHERE id = $1
     ```
   - **Mandatory trailing commas** on all multiline delimited lists (structs, arrays, parameter/argument lists, match arms); pipe-prefixed ADT/`error` variant lists (`| VariantA`) and sibling statements in `view` child blocks are explicit exceptions. When the last item in a delimited list is a `\\` string, the trailing comma sits on the following line (compiler lints against accidental trailing commas inside `\\` lines); `taut fmt` preserves line-level diff stability.
3. **Functions & Declaration-Controlled Named Arguments:**
   - Uncurried multi-argument functions (`fn f(a: A, b: B) -> C`).
   - Named arguments are required at call sites by default. Declarations may opt parameters into positional calls via `_` (`pub fn get(_ arr: Array(a), _ i: Int)`), **except** the compiler rejects two positional `_` parameters of the same type unless the function is marked `@commutative` (which at L3 checks both precondition symmetry `requires(a, b) => requires(b, a)` and outcome symmetry `outcome(a, b) == outcome(b, a)`).
   - Arguments must be passed in declaration order (preserving obvious left-to-right evaluation; internal lowering evaluates arguments left-to-right into temporaries). `|>` supplies the first parameter. First-class `fn(A, B) -> C` types erase parameter labels.
4. **Control Flow, Postfix `.await` & `?`, Loops & Tail Calls:**
   - `fail expr` has bottom type `Never` (early-exit within enclosing function or `try` block). Calling a `fails` function requires explicit `?` propagation or `try expr catch { ... }`.
   - **Uniform postfix precedence:** Both `.await` and `?` are postfix operators at field/call precedence (`Payments.authorize(amount: total).await?.id`), eliminating all ambiguity between `await`, `?`, and `.field`.
   - Guaranteed self-tail-call compilation to JS `while (true)` loops + explicit `for` / `Array.fold` / `Array.build` forms.
5. **Nominal ADTs (`type`), `domain`, `opaque type`, `struct` vs. Anonymous Structural Records:**
   - `pub type Name(a) = | VariantA { ... } | VariantB` declares a nominal Algebraic Data Type (parametric generics always use parentheses `Name(a)`, never `<T>`).
   - `pub domain Name = BaseNumeric in lo..=hi` defines a nominal bounded numeric domain whose arithmetic operators and `.min`/`.max` (and `.zero` **only** when `0 ∈ lo..=hi`) are visible to importers; conversion from `BaseNumeric` requires checked narrowing.
   - `pub opaque type Name = Base` encapsulates its representation completely outside its defining module (external callers cannot use `+`/`<` or see internal bounds unless the module exports functions).
   - `struct Name { ... }` is nominal and may carry `invariant`s (fresh obligation at every construction, update, conversion, FFI decode, and deserialization). Anonymous records `{ x: Int, y: Int }` and tuples cannot carry invariants.
6. **Exhaustiveness, Or-Patterns, Bare Constructors & Verified `unreachable`:**
   - Wildcard `_` is forbidden on domain ADTs and `error` types in executable code (allowed in `match outcome { Ok(...) => ..., Fail(_) => true }` specs, open primitives, or `open type` wire enums). An unrestricted variable pattern cannot bypass the closed-ADT wildcard prohibition.
   - **Or-patterns (`A | B => ...`) and rest patterns (`Variant { .. }`):** Every alternative in an or-pattern must bind identical variable names at identical declared types (no joining of narrowed and unnarrowed domains); overlapping alternatives within one arm are a compile error; `..` must appear last with no comma and ignores payload fields only (never absorbing future constructors); `taut audit --diff` lists every `{ .. }` site whenever a variant gains a new field. Interpreter, exhaustiveness, Verification IR, and JS lowering share **one typed pattern decision tree**: VC generation emits **one VC and reachability check per alternative** (never merging refinement assumptions across `A { n } | B { n } => 100 / n`), and `unreachable` requires proving **every** alternative impossible.
   - **Bare constructors & `fails` sets:** Bare variant constructors (`SameAccount`, `HalfEven`, `Button`) resolve against the expected type, otherwise require qualification. Multi-error failure sets use set syntax `fails { AuthError, DbError }` (matching `uses { ... }`; single-error shorthand `fails TransferError` is equivalent to `fails { TransferError }`).
7. **4 Coherent Traits + Built-In Numeric Dispatch:**
   - Exactly **4 compiler-coherent derivable traits**: `Eq`, `Ord`, `Hash`, `Debug` (diagnostics/tests only, never wire formats), with generic bounds (`where k: Ord`).
   - **`Codec` is NOT a trait** (versioned `RD`/`RE` schemas are first-class values).
   - Numeric operators use closed compiler-built-in dispatch (no user-defined overloading, no implicit cross-type coercion).

---

## 3. Target-Neutral Operational, Numeric & Text Semantics

The **Executable Reference Interpreter** built in Phase 0A *is* the executable definition of the operational semantics below.

### 3.1 Evaluation, Equality & Recursion
- Strict left-to-right call-by-value everywhere.
- Computable `Eq` (`==` in code; unavailable on `Float64` and `Secret`) is strictly distinct from logical equality (`==` in contracts).
- Cyclic non-function top-level values are compile errors.

### 3.2 Exact Numeric Domains (Fixed Type-Determined ABI)
Runtime representation is determined **solely by the declared type**. **In Phases 1–3, all runtime bounds/overflow checks remain emitted; Phase 4 erases checks ONLY on bare-`Proved` safety VCs after differential validation.**

- **Intermediate vs. Narrowing Rule for Bounded Domains (`in lo..=hi`):** Every arithmetic operation checks and traps on base representation overflow (`53-bit` / `32-bit`). Arithmetic on a nominal domain `D` produces a **`D`-tagged unnarrowed value** (never mixing `Usd` with `Eur` or raw `Decimal53(2)` without an explicit conversion, including in contracts!). Nominal `lo..=hi` bounds are checked at narrowing points (annotated `let`, function argument, struct field, return, and post-rounding on `*`/`/`). Unannotated `let` bindings retain the unnarrowed `D` type, and `taut check --fix` never inserts narrowing annotations—ensuring `a - b + c` behaves identically at L0–L3 and `Usd.max / 0.01d` cannot escape nominal bounds.

| Type | Exact Semantic Domain | Division / Rounding / Edge Rules | Contract Type & Encoding | JS Runtime Representation |
|---|---|---|---|---|
| `Int` *(default)* | Checked 53-bit signed safe int `[-(2^53-1), 2^53-1]`, optional `in lo..=hi`. | Truncating `/` and `%` (`-7 / 3 == -2`, `-7 % 3 == -1`); explicit `div_euclid`/`rem_euclid`. **`-0` canonicalized to `0`** (`+ 0`). Cold trap helper on overflow/div-by-zero. | `MathInt` (`ℤ` in `QF_LIA`) + range VCs + truncating-div axioms (variable divisor → bounded encoding or `Unknown`). | JS `number` (SMI paths are a backend optimization, never a semantic guarantee). |
| `Int32` | Checked 32-bit `[-2^31, 2^31-1]`. | Truncating `/` and `%`; **`Int32.MIN / -1` and `-Int32.MIN` trap; `Int32.MIN % -1 == 0`** (matches JS & WASM for Phase 5 neutrality); `-0` canonicalized. | `MathInt` + 32-bit range VCs. | JS `number` / `| 0` where proven in-range. |
| `WrapInt32` | Exact wrapping 32-bit (hashing/bitmasks). | `(a + b) | 0`, `Math.imul(a, b)`, shifts `& 31`. | Explicit `QF_BV(32)` only. | JS 32-bit bitwise ops & `Math.imul`. |
| `BigInt` | Unbounded exact int. | Truncating `/` and `%`; div-by-zero traps. | `MathInt` (zero overflow VCs). | Native JS `BigInt`. |
| `Decimal53(s)` | Fixed-scale decimal (`s in 1..=6`), scaled integer coefficient in `[-(2^53-1), 2^53-1]` (bounds written as decimal literals `0.00d..=100_000_000_000.00d`). | `+`/`-` at identical scale `s`. Explicit `Decimal.mul_int(a, n)`, `Decimal.mul(a, b, to: s_out, round: HalfEven\|Floor\|Ceil\|Trunc)`, `Decimal.div(a, divisor: b, to: s_out, round: ...)` (checks zero divisor, rounds `a*b/10^k` or `a*10^k/b`, then checks **both 53-bit rep and nominal `lo..=hi` bounds**!). Fast `number` path: `mul` when `|a*b| <= 2^53-1` (0 mismatches in 3M checks, 5.9× faster on Bun); **`div` ONLY when `|a*10^k| <= 2^53-1` using exact integer quotient & remainder (`|r|` comparison, NEVER float quotient)**, else exact `BigInt` intermediate. `-0` canonicalized. | **`MathDecimal(s)`** (preserves domain & scale typing in specs; never conflates `Usd` with `Eur`, `Decimal53(4)`, or `Int`!). | Fixed JS `number` internally; branded decimal string (`"19.99"`) at `.d.ts` boundary. |
| `DecimalBig(s)` | Fixed-scale exact decimal (`s >= 1`), unbounded coefficient. | Same explicit rescaling & rounding. | `MathDecimal(s)`. | Fixed JS `BigInt`. |
| `Float64` | IEEE-754 binary64. **No `Eq`/`Ord`.** Use `Float64.total_cmp` or `FiniteFloat` (canonicalizes `-0.0`). | Standard IEEE-754. | Uninterpreted / interval bounds in v1. | Native JS `number`. |

**Optimizer legality:** Never simplify `(x + 1) - 1` to `x` unless `x + 1` is bare-`Proved` non-overflowing.

### 3.3 `Text` & `Array(a)` Semantics
- **`Text`:** Valid immutable Unicode scalar sequence (`typeof s === "string" && s.isWellFormed()` at FFI ingress; zero implicit normalization). No ambiguous `Text.len` or `O(n)` `text[i]`:
  - `Text.is_empty(s)` (`O(1)`), `Text.utf16_len(s)` (`O(1)` on JS), `Text.utf8_byte_len(s)`, `Text.scalar_count(s)` (`O(n)`), `Text.compare_scalar(lhs: a, rhs: b)` (canonical `Ord`), `Text.compare_utf16(lhs: a, rhs: b)`.
- **`Array(a)`:** Strictly dense immutable sequence with logical bound `0 <= Array.len(xs) <= Array.MAX_LEN` (`Array.MAX_LEN = 2^32 - 1`).
  - **`Array.push` and `ArrayBuilder.push` require `Array.len(xs) < Array.MAX_LEN`, and `Array.concat(xs, ys)` requires `Array.len(xs) + Array.len(ys) <= Array.MAX_LEN` in `MathInt`** (every length-increasing builtin states its exact result-length bound with a matching runtime check), closing the `MAX_LEN` SMT contradiction.
  - Scoped `Array.build` uses a strictly synchronous `Build(r)` region effect (`r` absent from result type, `fails`, and ambient environment) preventing escaped closures from mutating finished arrays.

---

## 4. Verification IR, Sound SMT Pipeline & Anti-Gaming Defenses

### 4.1 Dual-Branch Compiler Pipeline
```text
Source (.tt)
  ↓
SIMD Lexer + Parser + Resolver (1-to-1 files, no barrels/aliases) + Audited Rules + Type/Effect Checker
  ↓
Checked Semantic IR
  ├──▶ [Branch A: Verification IR]  (typed MathInt/MathDecimal(s) contracts, path-sensitive
  │      │                           well-definedness VCs, unified termination graph, TCB provenance)
  │      ├── Strict Positivity, Well-Founded `decreases` (`>= 0`/structural/lex), & `Tot` Combinator Check
  │      ├── Fast Native Blood Octagon / Difference-Bound Prover (<2 ms; re-checked in Z3 on CI or in TCB)
  │      ├── Modular VC Generator (opaque callees; explicit ground `use_lemma`; inlined fold/sum_by lambdas)
  │      ├── Isolated Z3 Workers (fresh `(reset)` per VC, pinned version/seed, deterministic `rlimit`)
  │      ├── Vacuity, Inhabitation (replayed!), Reachability, & Full-Outcome Determinacy Audit
  │      ├── Concrete Counterexample Replayer (with `ModularSpecGap` diagnosis)
  │      └── `taut audit` (Transitive TCB, `ProvedModulo`, Exact Z3 `Equivalent`-Only Semantic PR Diff)
  │
  └──▶ [Branch B: Executable Core IR]  (ANF + join points + composable effect flags + rep regions)
         ├── Per-Pass Structural IR Verifier (`--verify-ir`)
         ├── Dual-Entry Boundary Lowering (module-private raw entry + checked public ESM facade)
         ├── V8/JSC-Tuned Optimization Passes (Phase 4 only on bare-`Proved` VCs + differential sign-off)
         ├── `--runtime-check-specs` Mode (`MathInt`/`MathDecimal`-aware BigInt deep spec evaluation)
         └── Direct-Bytes ESM + `.d.ts` + VLQ v3 Sourcemap Emitter
```

### 4.2 Complete Soundness Closures
1. **Typed Contract Domains + Path-Sensitive Well-Definedness:**
   - Contracts keep full domain typing (`MathInt`, `MathDecimal(s)`) and drop only range bounds.
   - Every partial operation inside a contract (`/`, `%`, array indexing, nominal construction `Account { .. }`, callee `requires`) generates a **path-sensitive well-definedness obligation** under its enclosing guards (closing `ensures outcome == Ok(1/x - 1/x)` at `x = 0`).
   - `--runtime-check-specs` AND all runtime `requires`/`invariant` checks at `export fn` and L0/L1 boundaries use `MathInt`/`MathDecimal`-exact (`BigInt`-fallback) deep evaluation (bridging JS `BigInt` `100n` vs `number` `100` and preventing float precision loss on hostile inputs like `a = 2^53 - 1, b = 2`).
   - All runtime-checked `requires` on `export fn` AND all nominal type `invariant`s (at L0/L1, `export fn`, `Schema`, `foreign fn`) must be runtime-computable (forbidding logical `==` on functions or `Secret`).
2. **Inhabitation, Element Invariants & Canonical Array Equality:**
   - Every invariant-bearing type checks `exists x. well_formed(x) && inv(x)` AND **replays the witness on the Reference Interpreter** (preventing spurious witnesses over uninterpreted `Text` functions).
   - Element invariants are assumed automatically on `xs[i]`, `Map.get`, `Array.fold`/`for`, and ADT/struct destructuring.
   - `QF_AX` arrays use canonical out-of-range defaults (or in-range extensional equality) so two equal arrays never trigger false determinacy alarms through out-of-range slots.
3. **Unified Termination Graph & Well-Founded `decreases`:**
   - Every recursive `fn`, `spec fn`, `proof fn`, `proof law`, and `use_lemma` participates in one **unified call/dependency graph**—preventing circular lemmas or non-terminating `spec fn bad(x) = bad(x) + 1`.
   - Every recursive edge requires a **well-founded `decreases`** (`0 <= m_next < m_cur` for integers/`BigInt`/`DecimalBig`, structural subterms for ADTs, or lexicographic tuples).
   - `spec fn` and `proof fn` must be pure (`uses {}`), infallible (`fails {}`), and terminating; `proof fn` cannot yield bare `Proved` if it depends on `Assumed`/`Unchecked` callees.
   - **First-order + combinators rule:** L2/L3 verified pure functions may call built-in combinators (`Array.fold`, `sum_by`, `map`) with literal lambdas or named total functions (inlined by the VC generator). Functions in any recursive `Tot` SCC cannot escape as first-class values/closures; coercing a function with `requires` to `fn(A) -> B` is rejected unless `requires` follows from `A`; reading a function from a `Ref` carries `Div`.
   - `L3` functional proofs apply strictly to pure (`uses {}`) code; `Ref` reads are havoced in effectful code.

### 4.3 Decidable SMT Fragment, Collections, Nonlinear Bounds & Unforgeable CI Cache
- **Ordinary typechecking NEVER calls Z3.**
- **Automated v1 SMT Fragment:** `QF_LIA + QF_DT + QF_UF + QF_AX` + **bounded nonlinear multiplication** (when operands carry constant/interval bounds, e.g., `price * qty`, verified in `<5 ms`) + **explicit `HalfEven`/rounding bound axioms** (noting general nonlinear rounding monotonicity may return `Unknown` without a helper lemma, validated directly in Phase 0B). Variable-divisor integer arithmetic outside `QF_LIA` uses bounded encodings or returns `Unknown`.
- **Collection Measures (Phase 2):** Curated `Array.len`, `sum_by`, `prefix_sum_by`, `count_by`, `all`, `contains`, `Map.get`/`insert` with compiler-instantiated ground lemmas at `push`/`set`/`concat`/`slice` (either proved inductively via `proof fn` or explicitly listed in TCB!), plus explicit ghost loop invariants on `for`/`Array.fold`.
- **Zero Global Quantified Axioms:** Parameterized `proof law`s are instantiated solely at ground terms via `use_lemma(...)`.
- **Z3 Determinism & Unforgeable CI:** Fresh Z3 `(reset)` per VC, pinned Z3 version + canonical SMT-LIB2 + `random_seed=0` + deterministic `rlimit` (sidecar ~45 MiB binary). `.tmi` Fingerprint #7 separates **Local Proof Validity** from **Transitive Assurance Validity**. Local `.tmi` hits accelerate dev only; `taut build --verified --ci` re-proves from clean cache (including octagon-discharged VCs if not trusted in TCB) or verifies CI-signed attestations.

### 4.4 Transitive Evidence Taxonomy
| Declaration | Evidence Statuses | Transitive & Optimizer Rule |
|---|---|---|
| `ensures` / `invariant` | `Proved`, `ProvedModulo { unverified, assumed }`, `Exhaustive`, `Refuted`, `Unknown`, `ResourceLimit`, `Unchecked` | Bare `Proved` ONLY if every transitive callee is `Proved`/`Exhaustive` with 0 `Assumed` TCB. **`ProvedModulo` NEVER authorizes raw unchecked entry or Phase 4 check erasure.** |
| `proof law` / `proof fn` | `Proved`, `Exhaustive` (compiler-derived finite domain), `Refuted`, `Unknown`, `ResourceLimit` | Ground `use_lemma(...)` only when bare `Proved`/`Exhaustive`. |
| `check property` / `simulate model` | `Tested(n)`, `Bounded(schedules)`, `Refuted(counterexample/trace)` | **NEVER** enters SMT context or optimizer legality. |
| `assume` *(TCB)* | `Assumed(id)` (approval lives solely in `taut.contracts.lock`) | Taints all callers as `ProvedModulo`. |

### 4.5 Anti-Gaming Defenses & Exact `taut audit --diff` Algorithm
1. **Full-Outcome Determinacy Audit (L3):** Z3 checks uniqueness over the **entire `Outcome(T, E)` sum type** (discriminant + `Ok` fields + `Fail` variants/payloads) per L3 function. Reported as a **mandatory L3 audit checklist** (listing every under-determined field unless waived with `unspecified <field>`); functions marked `@complete` enforce full determinacy as a hard compile error (avoiding forcing tautological body-cloning on functions that only need partial invariants).
2. **Vacuity, Reachability & `ModularSpecGap` Replay:** Z3 checks `requires` satisfiability and `Ok`/branch reachability (replayed on Reference Interpreter). When a Z3 counterexample fails to reproduce because an opaque callee's real body is stronger than its `ensures`, Taut reports **`ModularSpecGap(callee, runtime, solver_model)`**.
3. **Wide Contract Mutation Testing & `SpecMirrorsBody` Audit (`taut mutate-spec`):** Mutates relational ops, arithmetic ops, guard deletion/reordering, record-base swaps (`..from`↔`..to`), field swaps, and error-variant swaps. In Phase 0B+, `taut audit` also computes a **`SpecMirrorsBody`** check comparing normalized ASTs of `ensures` against the body—flagging tautological body-clones and encouraging independent laws (e.g. conservation).
4. **Repo Lockfile (`taut.contracts.lock`) & Strict `Equivalent`-Only Auto-Approval (`taut audit --diff`):**
   - `taut.contracts.lock` (protected by **GitHub `CODEOWNERS`**, recomputed & diffed against merge base in CI) stores every module's **`level`**, **`realm`**, **`export` / `remote` exposure**, **`@unchecked_export`**, **`evidence`**, **determinacy status & `@complete` flag**, **`waivers`**, **FFI & `foreign component` approvals** (including `read`/`write`, `idempotent`, and all foreign clauses), and **transitive hashes** of public signatures, contracts, `spec fn`s, types, invariants, and `assume`s (explicitly excluding private helper `uses` sets so private `taut check --fix` propagation never churns the lockfile).
   - Dual-entailment Z3 queries (with input/output `inv` included and `old`/`new` symbols alpha-renamed):
     - Precondition check: `inv(x) ∧ P_old(x) ⇒ P_new(x)` AND reverse `inv(x) ∧ P_new(x) ⇒ P_old(x)`
     - Outcome check: `inv(x) ∧ inv(out) ∧ P_old(x) ∧ Q_new(x, out) ⇒ Q_old(x, out)` AND reverse
     - Sets & invariants: `fails_new ⊆ fails_old`, `uses_new ⊆ uses_old`, `inv_old ⇔ inv_new`
   - **Auto-Approve Policy (Security-First):**
     - **`[AUTO-APPROVED]` ONLY** if **`Equivalent`** (`P_old ⇔ P_new` AND `Q_old ⇔ Q_new`), **full-outcome determinacy is Z3-proved (`@complete`-equivalent, zero under-determined outcome fields)**, `fails`/`uses` unchanged or shrunk, `realm`/exposure/level/evidence/waivers unchanged, zero new TCB, and bare-`Proved` L3.
     - **`[BLOCKED — CODEOWNERS APPROVAL REQUIRED]`** on **`UnderdeterminedBodyChange`** (any body edit to an under-determined L3 function!), **`RealmWidened` / `RealmExposure`** (e.g., `server → shared`), **`ExposureIncreased` / `RemoteSurfaceChanged`**, **`WireIncompatible`**, **`DomainWidened`** (`P_old ⇒ P_new` strictly — stops an AI from silently deleting spending caps or auth guards!), **`Weakened`**, **`Strengthened`** (unreviewed new business rule on `unspecified` fields), **`Incomparable`**, **`Unknown`** (no concrete witness claimed), **`LevelDowngraded`**, **`EvidenceDowngraded`**, or **`TrustIncreased`** (including any foreign clause flip such as `idempotent: false -> true`).

---

## 5. Capabilities, Scopes, Unified Schemas, Checked FFI & Deterministic Sim

### 5.1 Capabilities, Typed Failures, Sink-Safe Types & Agent Auto-Fix
- **Nominal Capabilities & Errors:** `uses` and `fails` are unordered sets; `fails` requires distinct nominal `error` types; nominal capability interfaces (`cap StripeHttp in realm server`, `cap OrdersDb in realm server`, `cap HostIntl in realm client | server`) may carry a **realm tag** and are attenuated once in the root static `layer`; runtime tenants use value-level `TenantToken`s.
- **Private-Only Mechanical `uses` Propagation (`taut check --fix`):** Adding a capability (e.g., `Clock`) inside an internal helper can be mechanically propagated up **private/internal** callers by `taut check --fix` (zero tedious manual churn for agents), while **NEVER** auto-updating `pub`/`export` signatures or `taut.contracts.lock`—so capability expansion at any public boundary always blocks in `taut audit --diff` for human approval!
- **Explicit Dual HOFs + Error Disjointness:** `Array.map`, `Array.try_map`, `Array.map_seq_async`, `Array.map_par_async(concurrency: n)` (~6 core combinators) with error-variable disjointness so HOFs cannot capture callback `fails e`.
- **Honest Confidentiality & Sink Safety:** `Secret(a)` is strictly opaque (prevents **accidental disclosure** via logging/Debug/Schema/Defect dumps, not timing/control-flow noninterference). Injection safety uses compile-time literal `StaticText` (closed under `match` and literal join, with a **closed compiler-provided set** of literal validators—no arbitrary compile-time user code!) + typed sinks: `Sql.query(sql: StaticText, params: Array(SqlParam))`, scheme-validated `Url` (validating final composed URLs against allowlists), whole-token space-joined `ClassList` (for Tailwind Oxide detection), opaque `Html` values (constructed only by safe typed combinators in `Taut.Ui` / sanitized constructors—no raw HTML string templates!), and `Shell.arg`.
- **Module Execution Realms (Fail-Closed, Enforced in Phase 1 DAG):** Modules declare `realm shared | server | client`; an **omitted `realm` fails closed as non-client-importable** (`server`/internal—never defaulting to `shared`!). Legal import matrix: `shared → shared`; `client → shared | client`; `server → shared | server`. Every capability in a module's `uses` must be compatible with its `realm` (making `HostIntl` forbidden in `uses {}` pure `view`s automatically without ad-hoc lints!). Internal `_fn$raw` runtime chunks are partitioned by `realm`.

### 5.2 `Async` Compilation Model, Scopes & Structured Cancellation (Phase 3)
- **`FiberContext`-Threaded Lowering (Prod == Sim):** `async function f(_ctx, ...)` with `await _ctx.step(...)` and mandatory `return await` in `try/finally` (preventing microtask use-after-release). Identical control flow in prod and `taut test --sim`.
- **Thenable Safety:** Unconditionally mangle any Taut struct/record field named `then` (covering generic `async fn id(x: a) -> a`), box `opaque foreign type` values across `async` returns (preventing Knex/Prisma/Drizzle thenable assimilation), and state unmodified `Object.prototype` as part of the trusted JS realm assumption.
- **Tofte–Talpin `Scope(r)`:** Region `r` is tracked in closure effect sets, mutable cells, and pending tasks (cannot escape `with_scope`). Uninterruptible acquire; **`Scope.on_abort` executes on `Fail`, `Interrupt`, AND `Defect`**; `cancel: none(grace: ...)` detaches hung non-cancellable npm Promises after grace timeout (`Defect(FinalizerTimeout)`). Static Layer DI compiles to flat JS init code.

### 5.3 Unified Bidirectional Schemas (`RD` / `RE`) & Concrete Boundary Caps
- `Schema(a, rd, re)` is a first-class value (`@version(n)`, `errors: "all"`, OpenAPI 3.1 + `x-taut-invariant`, lexeme-preserving `Json.decode_string` / `Decimal.decimal_string_schema`). Phase 1+ `taut audit --diff` includes **wire-compatibility checks** (verifying new decoders accept old encoders' output and vice versa across rolling deploys; breaking changes block with `WireIncompatible`).
- **Concrete Default Ingress Safety Caps** (overridable per schema): max nesting depth **`32`**, max decoded nodes **`250_000`** (defeating 32-object `2^32`-node DAG OOMs), max decoded byte/string payload **`32 MiB`**, max array elements **`1_000_000`** (or tighter schema `max_len`), max single string **`2^24` UTF-16 code units** (O(1) pre-scan rejection before `isWellFormed()`). Exceeding a cap returns structured `Schema.DecodeError { kind, message, path, suggestions? }` (values and `suggestions` are strictly redacted for `Secret(a)` fields).

### 5.4 Complete Two-Way JS/TS Trust Boundary, `export machine` & Transitive `Write`/`NonIdempotent` FFI
1. **Dual-Entry Export ABI (`L0`/TS → `L2`/`L3`):**
   - `L2`/`L3` (bare `Proved` only!) → `L2`/`L3`: **package-internal** raw entry (`_fn$raw`, realm-partitioned and omitted from `package.json` `"exports"`; note Node documents that `package.json` `"exports"` is advisory rather than a hard security sandbox—for Phase 4 check erasure against hostile local JS imports, keep unchecked entries inside truly module-private closures/bundles or document trusted internal package loading in the TCB).
   - `L0`/`L1`/`ProvedModulo` → `L2`/`L3`: compiler-inserted call-site runtime checks for `requires` and nominal invariants.
   - `export fn` (external JS/TS entry): validated public ESM facade validating shapes, decimal strings, `requires`, and invariants (using `MathInt`-exact checks), copying on ingress & egress, and returning `{ ok: true, value: T } | { ok: false, error: { kind, message, details, suggestions? } }` where `kind` is **qualified by error type** (`"Billing.Ledger.TransferError.SameAccount"`) with a reserved `"Taut.Boundary.*"` namespace. (`@unchecked_export` flagged in `taut audit` TCB.)
   - **First-Class `pub export machine` (Phase 2+):** Rather than ad-hoc mutable stores, a single declarative `pub export machine Checkout { state: State, msg: Msg, cmd: Cmd, init: init, update: update }` generates an audited runtime-authenticated opaque store handle, serialized dispatch queue, **deep-frozen detached snapshots cached per immutable internal subtree** (returning the bare cached snapshot from `get_snapshot()`—never a fresh `{ ok, value }` wrapper—so `Object.is` memoization works and hostile JS `snap.items.sort()` throws `TypeError` instead of poisoning other subscribers), plus `getServerSnapshot` for SSR.
2. **First-Class Checked FFI Syntax (Independent `Write` & `NonIdempotent` Effects):**
   ```taut
   foreign npm "stripe" as StripeJs

   foreign fn StripeJs.create_charge(req: StripeWireReq) -> StripeWireRes
     via        Promise
     uses       { Async, StripeHttp }
     fails      StripeApiError
     access     write                 -- Independent of idempotency! (`read` required for UI `load`)
     idempotent false                 -- Implicitly adds `NonIdempotent` to `uses` (propagates transitively!)
     cancel     AbortSignal           -- or `none(grace: 5_seconds)`
     retains    none                  -- future UI/callback FFI extends to `scope(r)`
     encode     StripeWireReq.schema  -- Copy-on-Egress
     decode     StripeWireRes.schema  -- Copy-on-Ingress (single-read, dense, well-formed, capped)
     timeout    10_seconds
   ```
   - **Two independent transitive effects (RFC 9110):** `access write` adds `Write` (forbidding idempotent `DELETE`/overwrite calls inside UI `load`!), while `idempotent false` adds `NonIdempotent` (forbidding `Schedule.retry` unless an audited `idempotent true` signature with `IdempotencyKey` is bound; hand-written retry loops remain outside `Schedule.retry`'s gate). Both propagate transitively through wrappers, closures, capabilities, and remote stubs; flipping either triggers `TrustIncreased` in `taut.contracts.lock`.
   - *(Approval status lives **solely** in `taut.contracts.lock`—zero `status` line inside `.tt` source; unapproved bindings fail compilation in L2/L3 and block CI in `taut audit`.)*
3. **Hostile-JS Ingress & 3-Tier Perf Escape:** Single-read `Object.hasOwn` into private frozen-shape classes (NEVER `Object.create(null)`!), `typeof s === "string" && s.isWellFormed()`, `-0` normalization, sparse-array rejection, relational invariants checked strictly on the completed private copy. Fast paths: (1) 1-pass `Json.decode_string`, (2) `Bytes.from_transferred` via `ArrayBuffer.prototype.transfer()` (copy fallback for pooled Node `Buffer`s), (3) `opaque foreign type` handles.

---

## 6. Compiler Engine, Unified Agent CLI & V8/JSC Codegen

### 6.1 Compiler Core & Single-Truth Agent CLI
- Reuses `bpurs`'s proven Blood `0.0.22+` engine (~5–8 MiB native binary, libc-only, packed-struct arenas, credit-bounded multi-worker DAG, 7-fingerprint `.tmi`, `<15 ms` no-op / `<50 ms` edit daemon).
- **One Single Truth (Cannot Gaslight the Agent):**
  - `taut run` and `taut test` **refuse to execute** any module failing typecheck or lint.
  - `taut check --fix` performs all mechanical fixes (formatting, import sorting, non-obvious local annotations, private-only `uses` propagation) in one unified command.
  - **Pure & Simulated DAG-Cached `taut test`:** `taut test` caches results per `.tmi` DAG hash + compiler flags + JS engine version + simulation seed **strictly for pure tests (`uses {}`) and `taut test --sim`**—never caching live host-I/O tests (`Fs`/`Http`/`Db`/`Clock`/live `foreign`).
  - `taut spec --json`, `taut query <pattern> --json`, `taut check/verify --json` (concrete replayed counterexamples, typed-hole candidates, `suggestions`), `taut audit [--diff <base>] [--witnesses]`.

### 6.2 Empirically Verified V8 & JSC Codegen Rules
1. **Frozen-Shape ES Classes (NEVER `Object.create(null)`):** Structs & multi-ctor ADTs emit ES classes staying in V8 Fast Properties (6.6×–20× faster than dictionary mode). Nullary *data* enums emit contiguous SMIs (`0, 1, 2...`). **Error types are NEVER erased to raw SMIs**—nullary error variants emit zero-alloc singleton instances of their distinct `error` class (`const SameAccount = new TransferError(0)`), preventing `fails AuthError | DbError` collisions.
2. **`PACKED` Array Emission (NEVER `new Array(n)`):** Loop builders emit `const out = []; for (...) out.push(...);` preserving V8 `PACKED_*_ELEMENTS`.
3. **Cold Out-of-Line Trap Helpers:** Checked arithmetic calls `_trapOverflow()` out-of-line (avoiding 4× V8 inline-`throw` regression).
4. **Zero-Alloc Internal `fails` ABI:** Raw return value on `Ok` + **package-internal** shared `new _Fail(e)` sentinel (2.8× faster on JSC, 1.45× on V8 than boxed `_Ok`/`_Fail`, preserving cross-module `instanceof _Fail` inside the package); public `export fn` converts to `{ ok, value } | { ok, error }`.
5. **Uncurried Multi-Arg Direct Calls:** Clean JS stack traces, `.d.ts`, and VLQ v3 sourcemaps.
6. **Phase 4 Composable-Effect Fusion & Bare-`Proved` Check Erasure:** Fusion requires totality, zero `fails`/`Div`/mutation, and alias safety; check erasure requires bare `Proved` (never `ProvedModulo`) + differential validation against `--runtime-check-specs` and Reference Interpreter.
7. **Pay-As-You-Go Runtime:** `0 B` sync (`/* #__PURE__ */`); `1–3 kB` gzipped simple async; `4–7 kB` gzipped full structured concurrency + cancellation + `Cause`.

---

## 7. Verified Frontend & Native UI Architecture (Phase 3B, After Phase 3A — `Taut UI`)

> **Scope Discipline:** Phases 0–2 contain **zero UI syntax and zero DOM runtime**. At the end of Phase 2, teams adopt Taut in React frontends via **`pub export machine`** (`Checkout.Machine` L3 + deep-frozen `useSyncExternalStore` in standard TSX). Native `Taut UI` is an independent **Phase 3B** deliverable after Phase 3A (`Async`, `Scope(r)`, `taut test --sim`)—never blocking Phase 4—documented in a separate ≤2.5k-token UI spec chapter loaded only for UI work.

### 7.1 Syntax: Brace-Balanced `view` Blocks (Elaborated to Ordinary Pure Functions)
- **Why not angle-bracket JSX:** JSX induces React `useState`/`useEffect`/`{...props}`/`count && <X/>` hallucinations, breaks 20-line-slice greppability, bloats the spec by ~2k tokens, and creates closing-tag diff churn.
- **Exact `view` elaboration rules:**
  - `pub view screen(state: State) -> View(UiMsg) content { Flow }` elaborates directly to a total `pub fn` with `uses {}` and `fails {}` (inspectable via **`taut query --lowered`**!).
  - Braces in child position collect a child fragment (evaluated once left-to-right, **no commas between sibling children**, no implicit whitespace); braces in argument position are ordinary expressions.
  - Plain string literals become escaped text nodes; dynamic text requires explicit `text(Usd.format(state.total))` (zero implicit `Text`-to-`View` coercion). `if` without `else` yields an empty fragment; `for x in xs key x.id` yields a keyed fragment.
  - A closed compiler element namespace (`main`, `button`, `a`, `ul`, `li`, ...) with element-intrinsic optional defaults is valid strictly in child position. Leaf views are polymorphic (`View(m)`) accepting messages or constructor refs (`on_change: EmailChanged`) as props; stateful children compose via `View.map`.
  ```taut
  pub view screen(state: State) -> View(UiMsg) content { Flow } = {
    main(class: "mx-auto max-w-md space-y-4") {
      for line in state.items key line.id {
        Cart.row(line: line, on_remove: RemoveLine { id: line.id })
      }
      match state.phase {
        Ready => button(kind: Button, class: "btn", on_press: PayPressed) {
          "Pay "
          text(Usd.format(state.total))
        },
        Paying => Ui.busy(label: "Processing payment"),
        Paid { receipt } => Receipt.panel(id: receipt),
      }
    }
  }
  ```
- **Tailwind `ClassList` & Standalone `taut import-jsx`:** `class:` takes a whole-token, space-joined **`ClassList`** (preventing `"text-" ++ "red-500"` from fooling Tailwind v4 Oxide). JSX migration lives in a **separate `taut import-jsx` CLI tool** (not `taut check --fix`) that emits explicit **typed holes**—never guessing `alt: Decorative`, `<button>` type, or unsoundly converting `{count && <Badge />}`.

### 7.2 Architecture: Pure L3 TEA State Machines Over a Zero-User-Hooks React 19 Adapter
Because `level` and `realm` are per-module, a UI feature splits cleanly across 3 focused modules: `Checkout.Machine` (`level L3, realm shared`), `Checkout.View` (`level L1, realm shared` — shared so SSR can import it!), and `Checkout.Io` (`level L1, realm client`):

| Function | Effects & Failure Contract | Role |
|---|---|---|
| `init`, `update`, `view` | `uses {}`, `fails {}` | 100% pure — `update` is **L3 Z3-provable**; `view` is SSR-deterministic (`HostIntl` is a realm capability, so `uses {}` automatically excludes it!) |
| `needs(state) -> Array(Need)` | `uses {}`, `fails {}` | Declares keyed, cancellable data reads required by `state` |
| `load(need) -> ServerMsg` | `Async`, **no `Write`, no `NonIdempotent`**, outward `fails {}` | Repeatable reads; internal failures exhaustively caught via `try/catch`; adapter tracks **`(key, generation)`** to defeat A→B→A stale responses! |
| `perform(cmd) -> ServerMsg` | `Async`, may use `Write`/`NonIdempotent`, outward `fails {}` | One-shot writes executed **outside rendering** by the audited adapter (React StrictMode safe!) with mandatory `on_defect` mapping (treated as `Ambiguous` for writes). App-level scope + persisted idempotency keys survive remounts/reloads. |

- **Mandatory `UiMsg` / `ServerMsg` split:** `view` produces `View(UiMsg)` while `load`/`perform` emit `ServerMsg`—views structurally cannot forge `Settled` messages. Event props hold plain data or constructor refs (zero stale closures, zero user-authored Hooks!).
- **React 19 as Renderer & Ecosystem Bridge:** One small audited adapter owns serialized dispatch, deep-frozen revision-cached snapshots (`useSyncExternalStore` + `getServerSnapshot`), `Scope(r)` cleanup + retained-callback revocation on unmount, and `foreign component` wrappers (audited props/event schemas, defaulting to unrestricted `View`, memoized via `Eq` reuse).
- **Skip RSC → Shared `remote fn` Contracts:** Declare `remote fn` signature, versioned `RD`/`RE` schemas, `auth` policy, `access`, `idempotent`, and `RemoteError` in a `realm shared` module; implement in a `realm server` module (client bundles import only the generated stub, never server code; server always treats callers as hostile and re-authorizes).

### 7.3 Compile-Time, Runtime & Z3 Frontend Guarantees (vs. Explicit Non-Guarantees)
- **Compile-time impossible (0 ms Z3, zero general subtyping):**
  - **XSS & dangerous URLs:** No raw HTML, `srcDoc`, raw `on*` strings (only controlled typed handlers like `on_press`), or SVG `animate` sinks; `href`/`src` require scheme-validated `Url` or typed `Route` ADTs.
  - **Transitive HTML5 content models via finite label sets:** Views track a finite `content { ... }` set (checked via `child.content ⊆ slot.permits` at child slots and declared returns—same solver as `uses`/`fails`, **zero general subtyping!**). `Interactive`, `Form`, and `Label` propagate upward; `a` is transparent minus `Interactive` (allowing legal `a { div { ... } }` while banning nested links/buttons transitively); `ul`/`ol` absorb `ListItem`; `View` is banned inside `State`.
  - **Structural a11y & keys:** Mandatory `alt: Decorative | Description(NonEmptyText)`, mandatory `button(kind: Button | Submit | Reset)`, `div` has zero click handlers, mandatory `for x in xs key x.id`.
  - **SSR hydration & secret/`realm` isolation:** `uses {}` pure `view` + `Secret(a)` non-serializability + fail-closed `realm` DAG + **`taut audit --diff` View Witness Tables** (printing per state variant each button's label and dispatched `UiMsg`, e.g. `Ready: "Pay $19.99" -> PayPressed`, alongside `RealmExposure`, `RemoteSurfaceChanged`, and `TrustIncreased`).
  - **Client↔Server drift:** Shared `Route` ADTs, `RawForm` vs `ValidatedForm`, exhaustive matching on server `fails` errors, and `WireIncompatible` schema checks.
- **Runtime-enforced (audited adapter / collections):** `(key, generation)` stale-response rejection, `Scope(r)` unmount cancellation + foreign callback revocation, and `Keyed` collection duplicate-key validation (for dynamic keys outside SMT).
- **Z3-proved at L3 (within one machine instance):** Pending states cannot emit a second independent charge command; timeout recovery (`Ambiguous`) reuses the exact operation key & payload; mismatched `(key, generation)` responses leave state unchanged; exact cart/pricing math. *(End-to-end payment safety remains conditional on server-side deduplication.)*
- **Explicit non-guarantees (never oversold):** Visual CSS layout/overlap, responsive aesthetics, copy quality, browser/extension quirks, third-party `foreign component` internals (e.g. Radix `asChild`), and server-side security (the attacker controls the client).

### 7.4 Frontend Phase Gates (Phase 3B Entry & Exit)
- **3B Entry Gate (before implementing `view` blocks):** Pre-registered statistically powered syntax pilot comparing brace `view` blocks vs. JSX across 3 frontier models (adopt JSX only if it beats `view` blocks by `>10 pp` Pass@1 after `taut import-jsx`).
- **3B Exit Gate:** Achieve **≥25 pp** higher defect detection than **strict TypeScript + React Compiler + hooks/a11y lints + Zod**, and wrap **≥10 real shadcn/Radix components** at **≤30 LOC** of glue each.

---

## 8. Phased Roadmap & Hard Falsifiable Gates

### Phase 0 — Semantic Kernel, 3 Verified Cores & 4-Arm Pilot *(Authorized First — Zero Blood Compiler Code Yet)*
- **0A (Semantic Kernel & Throwaway Frontend — ~4 days):** Minimal throwaway parser + typechecker (also powering LLM Pass@3, enforcing v3.3 statement termination, `HeadExpr`, contextual keywords, `pub type`/or-patterns/shared pattern decision tree, `fails { ... }`, bare constructors) + **Executable Reference Interpreter** (the authoritative semantics) covering `Int`, `Int32`, `Decimal53`, `BigInt`, `Text`, `Array`, nominal `domain`/`struct`/`opaque`, ADTs, `error`/`fails`/`?`, `Array.fold`, typed `MathInt`/`MathDecimal(s)` contracts + adversarial edge-case suite. **Immediate fast check:** paper audit of `transfer` right after 0A (including testing `SpecMirrorsBody`) to verify humans catch subtle bugs in complete specs.
- **0B (Z3 VC Generator & 3 Real Cores — ~5 days):** VC generator → SMT-LIB2 + pinned Z3 (`4.13+` / `4.15.x`, `(reset)`, pinned seed & `rlimit`, per-alternative or-pattern VCs, path-sensitive well-definedness, full-outcome determinacy, `SpecMirrorsBody`, Z3 `audit --diff`) proving:
  1. `Billing.Ledger.transfer`
  2. `Inventory.reserve` (pure versioned CAS state transition)
  3. `Billing.Invoice.compute_totals` (bounded `price * qty`, `sum_by` fold invariant, `HalfEven` tax bounds — with exact provable clauses fixed upfront)
- **0C (ESM/TS Boundary & V8/JSC Benchmark — ~4 days):** Emit ESM + `.d.ts` + validated public facades for the 3 cores; run hostile JS boundary suite (Proxies, sparse arrays, lone surrogates, `9007199254740991.4` JSON, egress mutation, `typeof s === "string"`, `then` fields, 32-object DAG OOM) and benchmark on Node (V8) & Bun (JSC) vs. **hand-written exact-arithmetic validated JS** and strict TypeScript.
- **0D (Pre-Registered 4-Arm Blinded Pilot — Hard Split Kill Criteria):**
  - **4 Arms:** `TS+Effect`, `TS+contracts`, **`Dafny-to-JS`**, `Taut` (+ ~10k-token `taut spec --json`).
  - **12 Seeded Defects across the 3 cores** (4 per core, including **≥4 defects inside the contracts themselves**) evaluated via a pre-registered blinded Latin-square pilot with independent non-author reviewers (explicit **`"inconclusive → extend"`** branch with pre-registered non-inferiority margin & sample size; ~58 observations/arm for 25 pp power vs TS, ~230 for a 10 pp non-inferiority margin vs Dafny) + frontier LLM Pass@3 repair runs.
  - **Hard Split Go / Pivot / Kill Gate:**
    - **vs. Best TypeScript arm (`TS+Effect` / `TS+contracts`):** **≥25 pp** higher seeded-defect detection;
    - **vs. Dafny-to-JS:** non-inferior defect detection (within pre-registered margin) **AND** clear wins on JS/TS boundary defect detection, median human review time (`≤2 min/fn`), runtime speed (`≤2×` hand-written exact-arithmetic validated JS), and frontier LLM Pass@3 within `15 pp` of TypeScript.

### Phase 1 — Native Blood Compiler, Audited Frontend, Synchronous Capabilities & Fast ESM Backend (L0 + L1)
- Reusable `bpurs`-derived engine (`taut_base`, `taut_cache` `.tmi`, `taut_syntax`, `taut_typecheck`, `taut_core`, `taut_js`, `taut_driver`).
- Full L0 + L1, 1-to-1 greppable modules, `\\` strings, `taut check --fix` (with private-only `uses` propagation), DAG-cached `taut test`, `fails` + static `uses`, `Secret`/sink-safe `StaticText`, `RD`/`RE` schemas + concrete ingress caps, Checked FFI (`idempotent`), dual-entry ESM + `.d.ts`, `--runtime-check-specs`, `taut audit` (TCB + AST diff).
- **Exit Gate:** Compiles synchronous 3-core suite (`<50 ms` edits), 100% differential agreement with 0A Reference Interpreter on Node & Bun.

### Phase 2 — Native Verification IR, Decidable SMT, Collections & Anti-Gaming (L2 + L3)
- Dedicated Verification IR, octagon native prover, isolated `(reset)` Z3 workers (`QF_LIA + QF_DT + QF_UF + QF_AX` + bounded nonlinear + collection measures + fold invariants + `proof fn`), `ProvedModulo`, unforgeable CI `--verified`, full-outcome determinacy, `SpecMirrorsBody`, `ModularSpecGap`, `taut mutate-spec`, `taut.contracts.lock` + strict `Equivalent`-only Z3 `taut audit --diff`, and `pub export machine` (generating deep-frozen subtree-cached snapshots for `useSyncExternalStore`).
- **Exit Gate:** All 3 cores (plus a headless `Checkout.Machine` L3 state machine consumed by React TSX via `pub export machine`) reach bare `Proved` L3 stably across solver seeds; adversarial verifier suite catches overflow, `Array.MAX_LEN`, negative recursion, `Ref` knot, circular `spec fn`/`proof fn`, vacuous specs, frame omissions, `DomainWidened`, and `RealmWidened` attacks.

### Phase 3 — Structured Async Concurrency, Static Layers, Deterministic Sim & Independent `Taut UI`
- **3A (Core Async & Simulation — Independent Exit Gate):** `FiberContext` Async, Tofte–Talpin `Scope(r)`, static Layer DI, structured cancellation (`Defect`-safe `on_abort`, `cancel: none` grace timeouts, transitive `Write` & `NonIdempotent` gating), thenable-safe payloads, and `taut test --sim` (virtual clock, fault injection, bounded DPOR, minimal schedule shrinking). **Exit Gate (3A):** Full async service runs on Node/Bun (`0 B` sync / `≤7 kB` gzipped async); simulator discovers and shrinks concurrent double-reservation and cleanup bugs. *(Phase 4 depends ONLY on 3A, never on 3B!)*
- **3B (`Taut UI` — Independent Track After 3A, Gated by §7.4):** Brace-balanced `view` blocks + `taut query --lowered`, standalone hole-emitting `taut import-jsx`, `ClassList`, `content { ... }` finite label sets, zero-user-Hooks React 19 adapter (`init`/`update`/`view`/`needs`/`load`/`perform` with `(key, generation)` & `on_defect`), `remote fn` (`shared` contract / `server` impl), `foreign component` wrappers, and frontend `taut audit --diff` View Witness Tables.

### Phase 4 — Profile- & Proof-Guided V8/JSC Optimization
- Bounded hot-site specialization, composable-effect-certified loop fusion, bare-`Proved` check erasure, V8/JSC `--trace-deopt` audit vs. hand-written JS.
- **Exit Gate:** Measured V8 & JSC throughput closing in on hand-written JS with zero deopt regressions and 100% differential equivalence.

### Phase 5 — Earned Post-v1 Extensions
- Optional native (C + Perceus RC) or WebAssembly backend sharing the target-neutral Verification & Core IR; synchronous `atomic` only if real workloads prove scoped builders + DB transactions insufficient.
