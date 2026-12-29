# `taut-prop`

Zero-dependency Tier-2 optional ecosystem package for **schema-driven deterministic property testing**, type-directed shrinking, and **Z3 boundary/inhabitation witness seeding** (`0` npm dependencies, `0 B` added to `tautc` or `std/`).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-prop = { path = "../packages/taut-prop", version = "0.1.0" }
```

## Taut Modules (`level L3`, 100% Z3 `Proved`)

- **`TautProp.Policy`** (`realm shared`) — Proves Z3-witness-first trial scheduling (`Z3Witness` -> `BoundarySeed` -> `RandomTrial`), canonical integer shrink targets, strict single-step shrinking progress toward target (termination guarantee), and domain clamping.

## Zero-Dependency Runtime (`runtime/taut_prop.mjs`)

- Deterministic SplitMix32 + `xoshiro128**` PRNG (`createRng(seed)`), bit-for-bit identical on Bun (JSC) and Node (V8).
- `Arbitrary` generators & shrinkers derived from Taut `<Type>.schema` descriptors (`Int` domains with `min`/`max`, `Int32`, `Decimal53`, `Text`, `Bool`, `Float64`, `Array`, `Option`, `struct` with invariants, and recursive `ADT`).
- `extractZ3Witnesses` reads `tautc verify --json` / `--witnesses` JSON and runs every Z3 boundary/inhabitation witness **before** random trials.
