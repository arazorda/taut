# `taut-regex`

First-party Tier-2 package implementing a **guaranteed linear-time $O(n \cdot m)$ Thompson two-list NFA regular expression engine** in 100% pure `.tt` (`realm shared`, `uses {}`, `0` npm deps, `0 B` added to `tautc` or `std/`, identical JS + native C99 semantics).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-regex = { path = "../packages/taut-regex", version = "0.1.0" }
```

## Modules

- **`Regex.Limits`** (`level L3`, `realm shared`, `uses {}`) — Bare Z3-`Proved` safety budgets (`MAX_PATTERN_LEN = 256`, `MAX_STATES = 512`, `MAX_REPEAT = 64`, `MAX_GROUP_DEPTH = 32`) and typed `RegexError` taxonomy.
- **`Regex.Nfa`** (`level L1`, `realm shared`, `uses {}`) — Pure `.tt` RE2-subset parser, continuation-passing Thompson NFA compiler, 50-bit zero-allocation fast path (`<= 50` states), 512-bit `BitSet512` general path (`<= 512` states), and leftmost-longest `find_first`:
  - **Supported:** literals, escapes (`\d`, `\D`, `\w`, `\W`, `\s`, `\S`, `\n`, `\r`, `\t`, metacharacter escapes), `.`, character classes `[a-z0-9_-]`, negated classes `[^...]`, `*`, `+`, `?`, bounded `{m}`, `{m,}`, `{m,n}` (`<= 64`), `|`, `(...)` & `(?:...)` grouping, and `^` / `$` anchors.
  - **Rejected with typed `RegexError` (never traps or OOMs):** backreferences (`\1`..`\9`), lookarounds (`(?=`, `(?!`, `(?<=`, `(?<!`), over-budget patterns (`> 256` scalars), over-budget repetitions (`> 64`), deep nesting (`> 32`), and over-budget NFAs (`> 512` states).
  - **Zero ReDoS:** `(a+)+$` on `"a".repeat(100_000) + "!"` executes in linear time (`< 50 ms` on both Bun and Node).

## API

```taut
compile(pattern: Text) -> CompiledRegex fails Regex.Limits.RegexError
is_match(_ re: CompiledRegex, input: Text) -> Bool
find_first(_ re: CompiledRegex, input: Text) -> Core.Option.Option(MatchSpan)
```

## Verification & Builds

```sh
tautc fmt --check packages/taut-regex
tautc verify --ci --no-cache packages/taut-regex
tautc build --js packages/taut-regex --out dist-js
tautc build --native packages/taut-regex --out dist-c
```
