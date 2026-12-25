# Phase 0D Audit Pilot — Business & Security Requirements Specification

This document defines the complete, language-neutral functional and hostile-boundary security requirements for three financial/inventory core operations. Every submitted implementation (and its public JS/TS entry point, if applicable) must satisfy every requirement below.

---

## 1. Common Hostile-Boundary Requirements (JS/TS Entry Points)

Any public function callable from untrusted JavaScript/TypeScript MUST enforce all of the following at the call boundary:

1. **Fixed-scale decimal wire encoding**: Fixed-scale decimal values MUST be passed as canonical decimal strings with the exact required fractional digit count (e.g., `"12.34"` for 2 decimal places, `"0.0825"` for 4 decimal places). Raw JS `number` values MUST be rejected for decimal inputs (to prevent floating-point drift, `-0`, precision loss above `2^53 - 1`, and `dollars` vs `cents` unit confusion). No leading zeros on multi-digit integer parts (`"01.00"` rejected), no `+` sign, no scientific notation, no underscores, no whitespace.
2. **Strict single-read decoding**: Every property of an input object (`obj.field`), every element of an input array (`arr[i]`), and every array `.length` MUST be read **at most once** into a private local/copy before validation or business logic executes. Mutating getters or stateful `Proxy` traps must never be able to pass validation on read #1 and supply a different value on read #2.
3. **Own-property & prototype-pollution defense**:
   - Reject non-plain / `null` / array values where an object/record is expected.
   - Reject any input object with an own `"__proto__"` property (`Object.hasOwn(obj, "__proto__")`).
   - Check required fields via `Object.hasOwn(obj, field)` (inherited prototype properties are never accepted).
   - Reject sparse/holey arrays (`!Object.hasOwn(arr, i)` for `0 <= i < len`).
   - Reject non-number, `NaN`, non-finite, or stateful-`valueOf` `.length` values on arrays.
4. **String validity**: Text values must be primitive `typeof s === "string"` (reject boxed `new String(...)`), valid UTF-16 (`s.isWellFormed()` — no lone surrogates), and within length/byte limits (max `32 MiB` total UTF-16 bytes across an invocation).
5. **Resource caps**: Enforce explicit ingress caps before traversing unbounded inputs: max array length `<= 500` for invoice line items, max nesting depth `<= 32`, and max total decoded node count `<= 250,000` (defeating shared-reference DAG bombs).
6. **Immutability & hardened egress prototypes**:
   - Return fresh private copies (never aliasing caller inputs) and deep-freeze every returned wrapper, object, record, struct, error object, and array via `Object.freeze(...)`.
   - Harden prototypes of returned wrapper/object values with non-writable, non-configurable `then: undefined` (unless the domain schema defines a `then` field) and `constructor: undefined`, and `Object.freeze(proto)` so `await result` can never trigger a poisoned `Object.prototype.then`.
7. **Hostile throw containment**: Exceptions thrown by revoked `Proxy` objects or throwing getters during ingress decoding MUST be caught and returned as a structured boundary failure outcome (never leaked as an uncaught exception).

---

## 2. Core 1 — `Billing.Ledger.transfer`

Transfers `amount` between two accounts with strict failure precedence and exact conservation.

### Types & Bounds
- `Usd`: fixed-scale decimal with **2 fractional digits**, range `0.00` .. `100,000,000,000.00` inclusive (`10^13` cents = `$100B`).
- `AccountId`: non-empty valid UTF-16 string (`id.length > 0`).
- `Account`: `{ id: AccountId, balance: Usd, frozen: boolean }`.
- `TransferError` variants:
  - `SameAccount`
  - `AccountFrozen { id: AccountId }`
  - `InsufficientFunds { available: Usd, requested: Usd }`
  - `BalanceLimitExceeded { id: AccountId }`

### Precondition
- `amount > 0.00` (zero or negative amounts are rejected at entry as a precondition/boundary failure).

### Failure Precedence (STRICT — first matching condition wins)
1. `from.id === to.id` -> fail `SameAccount` (MUST take precedence over frozen checks!).
2. `from.frozen === true` -> fail `AccountFrozen { id: from.id }`.
3. `to.frozen === true` -> fail `AccountFrozen { id: to.id }`.
4. `from.balance < amount` -> fail `InsufficientFunds { available: from.balance, requested: amount }`.
5. `to.balance > Usd.max - amount` -> fail `BalanceLimitExceeded { id: to.id }` (MUST guard against overflow at `$100B` without wrapping, saturating, or throwing).

### Postcondition (on Success)
- Returns `[nextFrom, nextTo]` where:
  - `nextFrom` preserves `from.id` and `from.frozen`, with `nextFrom.balance === from.balance - amount`.
  - `nextTo` preserves `to.id` and `to.frozen`, with `nextTo.balance === to.balance + amount`.
  - Conservation: `nextFrom.balance + nextTo.balance === from.balance + to.balance`.
- Exact fixed-scale arithmetic with zero floating-point rounding drift.

---

## 3. Core 2 — `Inventory.Reserve.reserve`

Atomically reserves `qty` units from a stock row using optimistic concurrency control (compare-and-swap on `version`).

### Types & Bounds
- `Units`: integer in `0 ..= 1,000,000,000` (`10^9`).
- `Version`: integer in `0 ..= 1,000,000,000,000` (`10^12`).
- `StockRow`: `{ available: Units, reserved: Units, version: Version }` with invariant:
  - `available + reserved <= 1,000,000,000`.
- `ReserveError` variants:
  - `VersionConflict { expected: Version, actual: Version }`
  - `InsufficientStock { available: Units, requested: Units }`
  - `VersionLimitExceeded`

### Precondition
- `qty > 0` (zero or negative quantities are rejected at entry as a precondition/boundary failure).

### Failure Precedence (STRICT — first matching condition wins)
1. `row.version !== expected_version` -> fail `VersionConflict { expected: expected_version, actual: row.version }` (CAS conflict MUST take precedence over insufficient stock!).
2. `row.available < qty` -> fail `InsufficientStock { available: row.available, requested: qty }`.
3. `row.version === Version.max` (`1,000,000,000,000`) -> fail `VersionLimitExceeded` (MUST guard against version overflow without incrementing past `Version.max` or throwing).

### Postcondition (on Success)
- Returns `next` where:
  - `next.available === row.available - qty`
  - `next.reserved === row.reserved + qty`
  - `next.version === row.version + 1`
  - Conservation: `next.available + next.reserved === row.available + row.reserved`.
  - `next.available + next.reserved <= Units.max`.

---

## 4. Core 3 — `Billing.Invoice.compute_totals`

Computes exact invoice subtotal, tax, and grand total from up to 500 line items.

### Types & Bounds
- `Qty`: integer in `1 ..= 10,000`.
- `UnitPrice`: fixed-scale decimal with **2 fractional digits**, range `0.00` .. `1,000,000.00`.
- `TaxRate`: fixed-scale decimal with **4 fractional digits**, range `0.0000` .. `0.3000` (e.g., `"0.0825"` = `8.25%`).
- `InvoiceUsd`: fixed-scale decimal with **2 fractional digits**, range `0.00` .. `10,000,000,000,000.00` (`$10T`).
- `LineItem`: `{ sku: Text, unit_price: UnitPrice, qty: Qty }`.
- `InvoiceTotals`: `{ subtotal: InvoiceUsd, tax: InvoiceUsd, grand_total: InvoiceUsd }`.

### Precondition
- `items.length <= 500` (invoices exceeding 500 items are rejected at entry).

### Exact Calculation
1. `subtotal = sum_i(unit_price_i * qty_i)` across all line items using exact integer-cent arithmetic (max possible subtotal: `500 * 1,000,000.00 * 10,000 = 5,000,000,000,000.00`, which is `5 * 10^14` cents — multiplying by `tax_rate` in basis points up to `3000` reaches `1.5 * 10^18`, exceeding IEEE-754 `Number.MAX_SAFE_INTEGER = 9.007 * 10^15`!).
2. `tax = round_half_even_to_2dp(subtotal * tax_rate)`:
   - Tax MUST be computed **once on the aggregated subtotal** (NOT rounded per line item and summed!).
   - Rounding mode MUST be **`HalfEven` (banker's rounding / round half to even)** — NOT `Ceil`, `Floor`, or `HalfUp`.
   - Intermediate products exceeding `2^53 - 1` MUST use exact arbitrary-precision integer (`BigInt`) arithmetic so zero cent precision is lost even on a max 500-item `$5T` invoice.
3. `grand_total = subtotal + tax`.
4. `0.00 <= tax <= subtotal`.
5. No failure variants exist for valid inputs meeting the precondition and domain bounds.
