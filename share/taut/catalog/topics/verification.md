# Verification

Use `tautc check` while editing. Types, domains, effects and boundary checks apply throughout a project.

Write a rule for a property that examples could miss. A summary gives callers a reusable fact about a function. Use a local rule when only the implementation needs the claim. See `tautc docs rules` for syntax and commands.

Run `tautc verify --json` to inspect each claim and the safety of its dependencies. Only a proved claim with checked dependencies supplies unconditional proof. A passing sample describes the inputs exercised. An unknown result, missing witness or assumption is a reason to inspect the report.

Run `tautc lock` and review the changes to the protected claims before using `tautc verify --ci`. Keep tests for observable behavior outside the property, such as host integration or rendering.

Use `[verification]` with `require_safe = ["Money.Allocate.allocate_weighted"]` to require a static safety proof for a specific function. An effectful body can have an unreplayed solver candidate. Inspect its failed conditions and exercise the host boundary before treating the candidate as a defect. A solver diagnostic fails the run with `SolverError`, including when the query belongs to an optional check. At its step limit the solver leaves a claim undecided, and the message says so. `rlimit = 10000000` under `[verification]` in `taut.toml` allows ten times the default. Each claim still gets the default first, so the rest stays fast.

## Ordered array properties

For a transformation that processes entries independently, check its result on the empty input and the effect of appending one entry to an arbitrary prefix. Use `Array.len(xs) < 4_294_967_295` when the rule appends. Comparing the whole result also checks ordering and unchanged fields. The verifier can reduce a single push through `Array.filter` or `Array.map` by running the lambda on the appended element. It leaves the prefix contents symbolic and checks callback safety separately. The predicate bridge from filtering to `Array.all` still reports its assumption.

The release report separates pure bodies from effects and proof helpers. An open condition is a generated obligation the solver did not discharge. A body can also remain unknown because an operation has no solver model, even when all its generated conditions passed.

## What `verify --ci` accepts

| Result | `--ci` | What to do |
|---|---|---|
| `ProvedSafe`, `Proved`, `Evaluated`, `Tested`, `Unchecked` | accepts | `Unchecked` is a function with effects. Test it |
| `RuntimeGuarded` | accepts | A check stays at run time. A `requires` or a `domain` can remove it |
| `Refuted` | refuses | The printed input breaks the claim |
| `Unknown` | refuses | The next line names the condition or operation that is open |
| `ProvedModulo` | refuses a rule, accepts a function | The proof rests on a named assumption. A function keeps its run-time checks. Write a rule another way |

Two forms cause most `Unknown` results:

- A pure function builds a struct with an `invariant` from values that the types do not bound, such as the columns of a database row. Put the same `invariant` on the row struct: a row that breaks it then fails to decode, and the function has its fact.
- A claim needs a fact about a function that the solver sees only as a symbol. Give that function a `summary rule`.

## What the solver knows about lists

| Result | Functions |
|---|---|
| Exact | literals, `len`, `xs[i]`, `push`, `set`, `take`, `slice`, `first`, `last`, `concat` when one side is a literal |
| Some facts | `concat` (length), `drop`, `sum_by`, `contains`, `index_of`, and `map` and `filter`, which are exact for one pushed element |
| Some facts, under an assumption (`ProvedModulo`, refused by `--ci`) | `all`, `any`, `count_by`, `find`, `reverse`, `sort_by` |
| Nothing | `find_index`, `fold` without `inv`, `zip`, `partition`, `group_by`, `flat_map`, `filter_map`, `dedupe_by`, `is_permutation_of` |

When a claim needs more, write a recursive function with `decreases` over a position. A rule sees the body of such a function for the arguments in the rule, one call deep. So the first case and one step can be proved as rules, and a `summary rule` carries a fact through all steps:

```taut
fn total(xs: Array(Int), n: Int) -> Int
  requires n >= 0 && n <= Array.len(xs)
  decreases n
= if n == 0 { 0 } else { total(xs: xs, n: n - 1) + 1 }
summary rule "no more than the list" for total { result >= 0 && result <= n }
rule "starts at zero" for xs: Array(Int) { total(xs: xs, n: 0) == 0 }
```

A claim about every element needs induction. A `proof fn` has the claim in its `ensures` and calls itself with `use_lemma` and a smaller `decreases`. That call is the step already proved. A rule then uses it:

```taut
proof fn bounds_all(xs: Array(Pct), from: Int, so_far: Pct, i: Int) -> Unit
  requires 0 <= from && from <= i && i < Array.len(xs)
  ensures lowest(xs: xs, from: from, so_far: so_far) <= xs[i]
  decreases i - from
= if from == i { () } else { use_lemma(bounds_all(xs: xs, from: from + 1, so_far: lower(so_far, value: xs[from]), i: i)) }
rule "no value is below the lowest" for xs: Array(Pct), i: Int when 0 <= i && i < Array.len(xs) {
  let _ = use_lemma(bounds_all(xs: xs, from: 0, so_far: 100, i: i))
  lowest(xs: xs, from: 0, so_far: 100) <= xs[i]
}
```

Here `lowest` is recursive over `from`, and a `summary rule` says that its result is at most `so_far`.

These operations have no solver model: `Text.split`, `Text.lines`, `Text.join`, `Text.replace_all`, `Text.repeat`, `Text.from_scalars`, `Text.pad_start_scalars`, `Text.parse`, and a call of a function parameter. `Text.contains`, `Text.split_once`, `Int.parse`, `Int.to_text`, `Decimal.to_text` and similar calls give an unknown result that is the same for the same arguments. Keep such calls at the edge, and write rules about the function that takes the parsed value.
