# Verification (L0-L3 & Z3)

Taut scales verification per module (`level L0|L1|L2|L3`) with deterministic Z3 (`random_seed=0`, deterministic `rlimit`, fresh `(reset)` per VC) and offline `.tmi` FP7 proof caching.

## Levels
| Level | Checked By | Guarantees |
|---|---|---|
| `L0` | Type + realm/effect checker | Type safety, hostile-JS boundary validation, no Z3 |
| `L1` | + capability/sink/async checks | Typed sinks (`Sql`/`Url`/`ClassList`), `Scope(r)`, `Secret`, HTTP/SSE |
| `L2` | + Z3 contract verification | `requires`, `ensures`, `invariant`, overflow/div-by-zero/bounds |
| `L3` | + totality & full-outcome | Every `Ok`/`Fail` constrained, `decreases`, bare-`Proved` check erasure |

## Contracts, Invariants & Termination
```taut
pub domain Share = Int in 1..=100

pub struct Split { a: Int, b: Int }
  invariant self.a >= 0 && self.b >= 0

pub fn split_amount(total: Int, pct: Share) -> Split
  requires total >= 0 && total <= 1_000_000_000
  ensures match outcome {
    Ok(s) => s.a + s.b == total && s.a >= 0 && s.b >= 0,
    Fail(_) => false,
  }
= {
  let a = Int.div_euclid(total * pct, 100)
  Split { a: a, b: total - a }
}
```
- **Recursion:** add `decreases n` (`Int >= 0` or structural ADT).
- **Folds:** pass `invariant` to `Array.fold(xs, init: ..., invariant ..., step: ...)`.
- **Lemmas:** instantiate verified facts with `use_lemma(...)` (zero runtime cost).
- **Annotations:** `@complete` enforces full-outcome postconditions; `@transparent` inlines body into caller VCs.

## Trust Tiers & Check Erasure
- **`Proved` (bare):** Uses only `KernelAxiom` SMT models; eligible for `--verified --opt` check erasure in pure sync `L2`/`L3` (`1.0x–1.38x` vs hand-JS; `3.4–43.7x` faster in `--native`).
- **`ProvedModulo`:** Depends on `assume`, `foreign fn`, or `CollectionLemma` (`tcb:*`); never promoted to bare `Proved`.
- **`Tested` / `Unproved`:** Runtime safety checks remain intact.

## CLI Workflow
```sh
tautc verify                          # Z3 verify + FP7 proof cache
tautc verify --ci                     # fail closed on Unknown/Timeout/unpinned std
tautc verify --rlimit 2000000 --json  # deterministic rlimit + JSON report
tautc mutate-spec src/App/Ledger.tt   # mutation-test specs against vacuous ensures
tautc lock --contracts --check        # verify pinned contract lockfile
tautc audit --ci --diff main          # fail if contracts weakened or wire ABI broke
```
Never weaken a contract or add `assume` to make Z3 pass. Inspect counterexamples, fix logic/preconditions, and run `mutate-spec`.
