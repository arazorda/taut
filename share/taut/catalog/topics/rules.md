# Executable rules

`tautc init demo` creates a project with executable rules. Run `tautc lock`, review the policy, then `tautc verify --ci`.

`tautc fmt` and editor formatting preserve rule declarations verbatim.

## Choosing evidence

Start with checked code. Add a claim when it can find failures beyond examples or replace repeated tests. A closed rule evaluates once. A rule with inputs requires proof over its full domain. A `check rule` runs a deterministic sample plan. A `summary rule` checks the actual function return. Use `match capture(f(...))` to inspect declared failures. A precondition violation still fails the claim.

`verify` notes a summary that only repeats its body. Delete it or state something the body does not spell out.

A proof about another module tries its summaries first and opens the body when they are not enough. Across packages only `pub` rules and `@transparent pub fn` bodies are visible. Use `@transparent` for small constructors and accessors instead of a summary that repeats them. The body becomes public API, so `audit --diff` reports a change to it.

```taut
pub fn next(_ current: Int, count: Int) -> Int
  requires 0 <= current && current < count
= if current + 1 == count { 0 } else { current + 1 }

rule "wrap exactly at the end" for i: Int, n: Int when 0 <= i && i < n {
  next(i, count: n) == (i + 1) % n
}
```

Use `tautc test` for quick feedback. Local proofs can skip generated cases for unchanged claims. CI rechecks proofs, examples and plans. `[verification].require_safe` can require unconditional operation safety for named functions. `RuntimeGuarded` means safety still depends on executable checks. A checked JS build keeps entry checks even after verification.

For `build --js --verified` or `build --spa --verified`, use the pinned standard library and a reviewed `taut.contracts.lock` in every reachable rules package. The compiler runs each package’s CI gate on the sources used for the build. A rules package can use a dependency's proved public rule or summary after rechecking it. A private or mixed-mode claim gives no premise. The caller unfolds a dependency body only when it is `@transparent`, and still needs that function to be proved. Mixed-mode packages support checked JS builds only.

Unscoped runs execute machine initializers and handlers. A finite profile can check `always` or `leads_to` on a machine, an app with synchronous commands, a dispatcher or a structured async scope. Use an entry in the same package. `ModelChecked` covers only the declared environment. Bounded search cannot certify progress. See `compiler/tests/rules` for examples and limits.

The language server sends `taut/verification` previews for open document versions. The editor shows each verdict and its counterexample above the rule. New edits cancel stale work. Local `test` can skip schedules after exhaustive verification. Use `--no-cache` for a fresh run.

`tautc verify <std-dir>` checks the standard library's own rules.

Compare protected claims against a trusted base with `tautc audit --diff <base> --json`. Regenerating a lock cannot approve a change. A separate comparison can establish equivalence by exhaustion or symbolic reasoning over eligible pure bodies. Differences include inputs and both outcomes.
