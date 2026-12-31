# Taut Recoverable Full-Stack Checkout (`examples/checkout/`)

Real recoverable full-stack checkout built on **Native Direct Block-DOM (`0 B` React)**, `Decimal53(2)` `HalfEven` pricing & split-channel `Payment` machine, and **real SQLite (`Std.Sql`) two-tab-safe durable recovery** (RFC-0001 §8.1 & §11 Gate 2).

## Architecture

| Module | Realm | Responsibility |
|---|---|---|
| [`src/Checkout/Domain.tt`](src/Checkout/Domain.tt) | `shared` | `Usd = Decimal53(2)`, `TaxRate = Decimal53(4)`, `Qty`, `@derive(Schema)` nominal opaques (`OrderId`, `OrderVersion`, `Receipt`, `DeclineReason`), `LineItem`, `Intent { order_id, order_version, attempt: OpKey, amount: Usd }`, and HTTP wire DTOs. |
| [`src/Checkout/Pricing.tt`](src/Checkout/Pricing.tt) | `shared` | `subtotal`, `total(items, tax_rate, round)`, and `total_halfeven` using exact fixed-scale `Decimal53(2)` arithmetic (`round: HalfEven`). |
| [`src/Checkout/Payment.tt`](src/Checkout/Payment.tt) | `shared` | split-channel `pub export machine Payment`: `State`, `UiMsg = PayPressed \| CheckStatus`, `ServerMsg`, `Cmd = Submit(Intent) \| LookUp(Intent)`. Proves NO `UiMsg` can forge `Paid` or submit twice from `Uncertain`, and delayed/stale `ServerMsg` replies with mismatched `Intent` are always ignored. |
| [`src/Checkout/Reply.tt`](src/Checkout/Reply.tt) | `client` | Validates reply identity and proves which replies can settle an order. |
| [`src/Checkout/Attempt.tt`](src/Checkout/Attempt.tt) | `server` | Chooses the provider action and operation key for a reservation. |
| [`src/Checkout/Recovery.tt`](src/Checkout/Recovery.tt) | `server` | Executes the finite crash and retry profile. |
| [`src/Checkout/Server.tt`](src/Checkout/Server.tt) | `server` | Opaque server permit `opaque type AuthorizedOrder` (zero wire decoder), authoritative server pricing (`Pricing.total(..., round: HalfEven)`), real SQLite (`Std.Sql.FileDb`) durable `payment_attempts` table with `UNIQUE(order_id, order_version)`, and atomic two-tab-safe `reserve_or_resume` persisting intents BEFORE calling the payment provider. |
| [`src/Checkout/View.tt`](src/Checkout/View.tt) | `shared` | Native Direct Block-DOM view (`0 B` React), accessible labeled form, `aria-live="polite"` status announcements, disabled Pay controls during `Sending`/`Uncertain`, and explicit `Check Status` recovery UI. |
| [`src/Checkout/App.tt`](src/Checkout/App.tt) | `client` | `pub export app CheckoutApp` wiring `Payment` + `View` + exhaustive `Std.Http` (`Std.Host.ClientHttp.LiveHttp`) with `OpKey` `Idempotency-Key` headers. |
| [`test/Checkout.test.ts`](test/Checkout.test.ts) | Bun & Node | Full dual-runtime E2E + Real Headless Chromium CDP + 5-scenario deterministic fault & deploy-skew simulation proving `0` double charges. |

## Reply identity and recovery

[The reply adapter](src/Checkout/Reply.tt) checks the requested order and version before interpreting a payment reply. A different tab can supply the canonical operation key for that same order version. An unrelated reply leaves payment uncertain. The rule exercises the reducer in both sending and uncertain states.

[Checkout.Recovery](src/Checkout/Recovery.tt) calls the [same reservation decision](src/Checkout/Attempt.tt) as the server. Its profile models one order version, two tabs, a serial handler, a three-slot queue, durable storage and an idempotent provider. One crash and one lost reply are allowed. Settlement depends on the fairness assumptions in [taut.toml](taut.toml).


The HTTP example and fault simulations share [one submit handler](test/sandbox.ts). When a tab retries, the handler looks up the operation key saved in SQLite. If the sandbox provider has no record, the handler resumes the charge using that saved key and the server's amount. This relies on the provider retaining the first outcome for each key.

The [verification regression](../../compiler/tests/diff_verification_rules.ts) uses a counterexample from the [finite recovery model](src/Checkout/Recovery.tt) to exercise the compiled SQLite server. It interrupts the handler just before and just after provider acceptance. In both cases the other tab retries first and both clients get the same receipt. This is an integration test of the sandbox. The proof of the pure payment machine does not cover provider behavior or SQLite durability.

## Verification & Run Commands

```sh
tautc fmt --check examples/checkout
tautc check examples/checkout
tautc verify --ci --json examples/checkout
tautc build --spa --opt --no-sourcemap examples/checkout --out /tmp/checkout-spa
bun run examples/checkout/test/Checkout.test.ts --bin <path-to-tautc>
node examples/checkout/test/Checkout.test.ts --bin <path-to-tautc>
```
