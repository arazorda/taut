# Phase 0A — Semantic Kernel & Executable Reference Interpreter

Implements the authoritative executable definition of Taut v3.3's core subset (`SPEC.md` §2–§4):

1. **Throwaway Frontend (`src/lexer.ts`, `src/parser.ts`, `src/typecheck.ts`):**
   - Statement-termination rules (same-line postfix `(`, `[`, `{`; leading `-` starts new expr; block `if`/`match`/`for` ends statement).
   - `HeadExpr` trailing-brace rule (forbids unparenthesized struct literals & trailing-block calls in `if`/`match`/`for ... in`/`key` heads).
   - Contextual keywords (`realm`, `view`, `remote`, `component`, `key`).
   - `pub domain`, `pub opaque type`, `pub struct` (with `invariant`), `pub type` (ADTs with paren generics), `pub error`, `fails { ... }`, `uses { ... }`, Zig `\\` strings, mandatory trailing commas.
   - Shared typed pattern decision tree (`src/patterns.ts`) supporting or-patterns (`A | B =>`), rest patterns (`{ .. }`), exhaustiveness, and `unreachable`.
2. **Executable Reference Interpreter (`src/interpreter.ts`, `src/numerics.ts`):**
   - Exact checked `Int` (53-bit), `Int32`, `WrapInt32`, `BigInt`, `Decimal53(s)` (fast `number` path + exact integer quotient/remainder `div` + `BigInt` fallback), `DecimalBig(s)`, `Float64`/`FiniteFloat`.
   - `-0` canonicalization, truncating `/` & `%`, `Int32.MIN / -1` trap, `Int32.MIN % -1 == 0`.
   - `D`-tagged unnarrowed domain intermediates with narrowing checks at `annotated let`/arg/field/return.
   - `MathInt` / `MathDecimal(s)` contract evaluator (`--runtime-check-specs` oracle).
3. **Adversarial Conformance Suite (`tests/`):**
   - Tests every numeric, text, array, pattern, and contract corner case on both Node (V8) and Bun (JSC).
