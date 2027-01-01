# Testing, Simulation & Property Testing

Taut treats deterministic simulation as a first-class testing primitive alongside unit tests, Z3 proofs, and property tests.

## 1. Unit Tests (`test` blocks)
Inline `test "..." = <Bool>` blocks live in `.tt` modules:
```taut
test "transfer rejects overdraft" = try {
  let _ = transfer(from: 10, to: 0, amount: 25)?
  false
} catch { Insufficient { .. } => true, Overflow => false }
```
A test that uses effects names them, and a layer stands in for the outside world:
```taut
test "notes are kept" uses { Write } = match Outcome.attempt(fn() => two_notes()?) { Ok(n) => n == 2, Fail(_why) => false }
```
`Std.Sql.memory(body: …)` gives a test its own database (`tautc docs recipe.sql`).
```sh
tautc test                      # run all test blocks on Bun (default)
tautc test --runtime node       # run on Node (V8)
tautc test --json               # machine-readable report
```

## 2. Deterministic Simulation (`simulate` blocks)
Test async races, timeouts, retries, and fault injection with zero wall-clock sleeps via DPOR + trace shrinking:
```taut
simulate "concurrent increments" uses { Async } = {
  let counter = Ref.new(0)
  with_scope(fn(s) => {
    let f1 = Scope.spawn(s, fn() => increment(counter: counter).await)
    let f2 = Scope.spawn(s, fn() => increment(counter: counter).await)
    let _ = f1.await
    let _ = f2.await
    Ref.get(counter) >= 1
  }).await
}
```
```sh
tautc test --sim --dpor --shrink --seed 0 --max-schedules 256
tautc test --sim --dpor --shrink --faults    # inject transient faults & aborts
```
- Mark shared conflicts with `Scope.step_read("k", ...)` / `Scope.step_write("k", ...)` for DPOR pruning.
- Test browser-boundary interleavings (pre-hydration edits, tab switch, eviction) via `Std.Ui.Sim` and `_taut_sim_e2e.mjs` (`runInterruptedSim`, `shrinkTrace`).

## 3. Built-In Deterministic `Sim*` Layers (`uses {}`, Zero Real I/O)
- **`SimClock`** (`Std.Clock`): Virtual monotonic + wall clock; `Scope.sleep` advances virtual time instantly.
- **`SimRandom`** (`Std.Random`): Seeded xoshiro128** PRNG for reproducible UUIDs/IDs/jitter.
- **`SimHttpClient`** / **`SimHttp`**: Mock HTTP responses, latency, timeouts, SSRF checks.
- **`SimPg`** (`taut-sql-pg`): In-process Postgres sim with pool quarantine & `CommitUnknown`.
- **`SimIntl`** (`taut-intl`): Deterministic ICU-free formatting.
- **`SimLanguageModel`** (`taut-ai`): Zero-token deterministic LLM mock.

## 4. Property Testing & Spec Mutation
- **`tautc add taut-prop`:** Schema-driven property testing, type-directed shrinking, Z3 boundary/inhabitation witness seeding.
- **`tautc mutate-spec <path>`:** Mutates bodies and reports rules that still pass.
- **`tautc add taut-sql-check`:** Verifies SQLite migrations and `Sql.when` variants against real `:memory:` SQLite.
