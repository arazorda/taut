# Taut

Taut is a work-in-progress language and compiler. Write the implementation once. Add an executable rule when it covers cases examples can miss or replaces a family of tests. Keep tests for behavior the rule cannot observe.

## Build

Install stock Blood, and Z3 5.0.0 or newer (distribution packages are often older; `pip install z3-solver` or a [release](https://github.com/Z3Prover/z3/releases) is not). From the repository root, build the native compiler and point it at this checkout.

```sh
mkdir -p compiler/dist
(cd compiler && blood build --release --opt 3 --lto thin taut_driver.main -o dist/tautc)
export TAUT_HOME="$PWD"
export PATH="$TAUT_HOME/compiler/dist:$PATH"
```

## Try it

```sh
tautc init my-app
cd my-app
tautc check
tautc test
tautc verify
tautc lock
# Review taut.contracts.lock before accepting it.
tautc verify --ci
tautc build --js --verified --out dist
```

Use `tautc docs rules` for examples and `tautc docs` to search the language, standard library and packages. [CAPABILITIES.md](CAPABILITIES.md) lists available commands. See [the verification specification](research/RFC-0003-verification.md) for semantics and [the rules suite](compiler/tests/rules/README.md) for executable examples.

## Compiler checks

Run `bun install` once, then `bun run typecheck:tooling` for the compiler tests and evaluation harnesses. The frozen Phase 0 sources have their own `bun run typecheck` command. The tooling check pairs the published `.mjs` modules with their adjacent `.d.ts` declarations in memory.

Run `bun run test:gate` for native tests, sanitizers, cold verification and the Node and Bun suites. The gate also checks that the UI rules detect nine changes to ordering, membership, status and metadata. Those four rules prove the empty case and the effect of appending one entry to any prefix with room for another entry. Each mutation must also fail an executable check on both engines.

## Sharing a circuit breaker

Create one handle with `Std.HttpClient.new_breaker(cfg: cfg)` for each failure domain. Pass that handle as `breaker` to every `get_with_breaker` or `request_with_breaker` call for the same upstream. Admission reserves a slot before the request starts. Completion reads the current state and ignores obsolete epochs. Cancellation releases a reserved probe.

Use `breaker_snapshot` to observe the current state. The returned state is a snapshot. Keep using the original handle across calls. `reconfigure_breaker` returns false if requests are active or the current state would be invalid under the new configuration. Handles coordinate tasks sharing the same runtime and do not coordinate separate processes.
