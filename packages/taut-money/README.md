# `taut-money`

First-party Tier-2 package for Z3-verified monetary allocation and double-entry ledger accounting (`0 B` added to `tautc` or `std/`, `0` runtime dependencies, `uses {}`, `realm shared`).

## Even shares

The public [split rules](src/Money/Allocate.tt) cover the returned array. For a total of 5 split two ways, only `[3, 2]` satisfies the contract. The prefix of extra pennies comes first and all other shares equal the base. Proof-only folds establish the counts and total without rescanning the prefix inside the runtime loop.

## Installation (`taut.toml`)

```toml
[dependencies]
taut-money = { path = "../packages/taut-money", version = "0.1.0" }
```

## Modules (all `realm shared`, `uses {}`)

- **`Money.Allocate`** — Nominal bounded domains (`Cents = Decimal53(2)`, `SignedCents`, `MinorUnits`, `MinorSum`, `PositiveInt`, `Bps`, `Rate`), `split_even` / `split_even_checked` / `split_even_share` (exact penny conservation `sum(parts) == total`, non-negativity, `max - min <= 1` fairness, deterministic first-remainder distribution), fixed-denominator weighted splits (`split_bps_2`, `split_bps_3`, `split_percent_2`), general N-way Hamilton largest-remainder allocation (`allocate_weighted` with deterministic tie-breaking by ascending input index, pure tail-recursive sort — bare `Proved`), and `tax_half_even` / `discount_capped` / `discount_rate_capped` pure helpers.
- **`Money.Kernel`** — Standalone WebAssembly 1.0 MVP (`tautc build --wasm --verified --opt`), native C99 (`tautc build --native`), and JS scalar/flat-array monetary arithmetic core (`split_even_base`, `split_even_remainder`, `split_even_share`, `sum_minor`, `tax_half_even`, `total_with_tax`, `discount_capped`, `discount_rate_capped`).
- **`Money.Ledger`** — Double-entry `Posting`, `JournalEntry`, `BalanceReceipt`, and `AccountBalance` with `total_debits`, `total_credits`, `is_balanced` (`sum(debits) == sum(credits)`), `net_balance_delta` (exact zero-delta conservation for balanced entries), `account_delta`, `make_transfer_entry`, `validate_balanced`, and zero-overflow checked arithmetic (`apply_delta_checked`, `apply_transfer_checked`) returning typed `LedgerError`.

## Verification & Multi-Target Builds

```sh
tautc fmt --check packages/taut-money
tautc verify --ci --no-cache packages/taut-money
tautc build --js --verified packages/taut-money --out dist-js
tautc build --native packages/taut-money --out dist-c
tautc build --wasm --verified --opt packages/taut-money/src/Money/Kernel.tt --out dist-wasm
```
