# What does one Tabs rule buy?

The [Tabs rule](Tabs.tt) checks that every valid successor advances by one modulo the tab count and preserves that count. All three faulty implementations below still satisfy the state invariant. Both generators missed a stall at tab 733 of 947. The solver found it and the emitted JavaScript reproduced it on both engines.

## Reproduce

From the repository root with a release compiler and Z3 on the path, run the [benchmark](../bench_verification_rules.ts).

```sh
node compiler/tests/bench_verification_rules.ts --bin compiler/dist/tautc
bun compiler/tests/bench_verification_rules.ts --bin compiler/dist/tautc
```

This run used macOS arm64, Blood 0.0.26 with optimization level 3 and ThinLTO, Z3 5.5.0, Node 26.15.1 and Bun 1.4.5. Each runtime launches the same native compiler. Times include CLI startup. Each row below reports the median of seven runs. Cold clears the project cache. The unrelated edit adds a private function. The body edit rewrites the successor comparison while retaining the unrelated function. CI verifies that final version with reuse disabled.

| Operation | Node ms | Bun ms | Cache hits | Cache misses |
|---|---:|---:|---:|---:|
| Typecheck | 6.29 | 6.10 | — | — |
| Quick check with 2,000 admitted inputs | 21.01 | 21.10 | — | — |
| Cold proof | 38.81 | 38.57 | 6 | 17 |
| Unchanged proof | 19.63 | 19.29 | 20 | 3 |
| Quick check after proof | 7.95 | 7.69 | — | — |
| Unrelated edit | 19.90 | 18.77 | 20 | 4 |
| Body edit | 32.73 | 32.28 | 9 | 15 |
| Required CI evidence | 39.67 | 39.36 | — | — |

Each proof reported 20 verification conditions and replayed one admissible input. Cache counts include solver queries for other checks such as inhabitation. A repeated query within one invocation can hit even on a cold run. The version 3 generator rejected 13,145 invalid inputs before admitting 2,000. The subsequent covered test generated zero cases. Peak resident memory reported by the OS for the CI invocation was 31,801,344 bytes under Node and 31,408,128 under Bun. These measurements cover the timed process only.

## Faults and first feedback

The external property loop checks the public JS facade using the same mathematical successor relation. It uses the same 2,000 valid inputs for each variant, including endpoints, midpoints, neighbors of powers of two and seeded interior pairs. The compiler's own quick check uses a separate deterministic stream. Each fault is a single edit to the implementation. Times here are single observations on Node and Bun, in that order.

| Condition causing the tab to stay put | External JS property | Quick check, ms | Required proof, ms | Replayed input (active, count) |
|---|---|---|---|---|
| Last tab when there is more than one | Caught | Refuted 6.02 / 6.21 | Refuted 39.37 / 38.82 | (2, 3) |
| Boundary pair (511, 513) | Caught | Refuted 5.44 / 5.40 | Refuted 38.89 / 38.69 | (511, 513) |
| Interior pair (733, 947) | Missed | Tested 21.79 / 21.62 | Refuted 39.45 / 39.07 | (733, 947) |

The plain JS build took 7.47 / 6.60 ms. The median over 25 warm property loops was 0.40 / 0.26 ms, excluding compilation and module loading. That loop is cheaper. The reason to use this proof is coverage of unsampled inputs. These three mutations demonstrate a specific gap and cannot estimate a general defect rate.

The emitted executable modules totaled 60,132 bytes and were byte-identical with and without the rule. The rule adds zero executable bytes or runtime instructions in this fixture. The measured build retains entry and operation checks.

## Skipping repeated schedules

Each fixture declares two properties over the same entry. Verification explores one graph per fixture and checks both predicates. The figures below show graph sizes once. Local `test` reused the result and explored zero edges. CI reconstructed the full graph. Times are Node / Bun in milliseconds, with single runs for verification and CI and seven-run medians for cached tests.

| Profile | States or prefixes | Step evaluations | Verify | Cached test | CI |
|---|---:|---:|---:|---:|---:|
| [Dispatch](dispatch/src/App.tt) | 5 | 7 | 19.94 / 18.81 | 7.39 / 7.56 | 17.17 / 18.05 |
| [Reservation](async/src/Reservation.tt) | 19 | 18 | 15.58 / 16.42 | 7.16 / 6.87 | 13.28 / 13.18 |
| [Receipts](receipts/src/Reservation.tt) | 59 | 58 | 19.55 / 20.92 | 7.40 / 7.21 | 18.85 / 18.41 |
| [Recovery](../../../examples/checkout/src/Checkout/Recovery.tt) | 1,739 | 15,424 | 118.93 / 118.55 | 7.72 / 7.38 | 116.05 / 115.09 |

Reservation has six complete interleavings. Receipts has 18 because a failed read skips the sale. Recovery counts dispatcher evaluations, including attempts that report a disabled action. These results cover the declared finite profiles.

## Maintenance and retained tests

The pilot has one implementation and one independently written successor relation. The same relation drives sampling, proof and replay. The external property loop is a compiler benchmark only. Application authors do not need to keep a second generator or a JS copy of the rule.

The [browser suite](../diff_gate5_packages.ts) exposed a failure that the old Popover proofs missed. Two clicks in one task can produce a single toggle notification. After the popover closed, the local Boolean still reported it as expanded. UI kit 0.2 removes that duplicate state. Chromium now supplies the expanded state, and the test reads it through the accessibility tree. See the [coverage review](README.md#which-checks-to-keep) for the migration inventory and retained checks.
