# Taut Recoverable Full-Stack Checkout (`examples/checkout/`)

Real recoverable full-stack checkout built on **Native Direct Block-DOM (`0 B` React)**, **L3 Z3-proved `Decimal53(2)` `HalfEven` pricing & split-channel `Payment` machine**, and **real SQLite (`Std.Sql`) two-tab-safe durable recovery** (RFC-0001 §8.1 & §11 Gate 2).

## Architecture

| Module | Level | Realm | Responsibility |
|---|---|---|---|
| [`src/Checkout/Domain.tt`](src/Checkout/Domain.tt) | `L3` | `shared` | `Usd = Decimal53(2)`, `TaxRate = Decimal53(4)`, `Qty`, `@derive(Schema)` nominal opaques (`OrderId`, `OrderVersion`, `Receipt`, `DeclineReason`), `LineItem`, `Intent { order_id, order_version, attempt: OpKey, amount: Usd }`, and HTTP wire DTOs. |
| [`src/Checkout/Pricing.tt`](src/Checkout/Pricing.tt) | `L3` | `shared` | 100% Z3-proved `subtotal`, `total(items, tax_rate, round)`, and `total_halfeven` using exact fixed-scale `Decimal53(2)` arithmetic (`round: HalfEven`). |
| [`src/Checkout/Payment.tt`](src/Checkout/Payment.tt) | `L3` | `shared` | 100% Z3-proved split-channel `pub export machine Payment`: `State`, `UiMsg = PayPressed \| CheckStatus`, `ServerMsg`, `Cmd = Submit(Intent) \| LookUp(Intent)`. Proves NO `UiMsg` can forge `Paid` or submit twice from `Uncertain`, and delayed/stale `ServerMsg` replies with mismatched `Intent` are always ignored. |
| [`src/Checkout/Server.tt`](src/Checkout/Server.tt) | `L1` | `server` | Opaque server permit `opaque type AuthorizedOrder` (zero wire decoder), authoritative server pricing (`Pricing.total(..., round: HalfEven)`), real SQLite (`Std.Sql.FileDb`) durable `payment_attempts` table with `UNIQUE(order_id, order_version)`, and atomic two-tab-safe `reserve_or_resume` persisting intents BEFORE calling the payment provider. |
| [`src/Checkout/View.tt`](src/Checkout/View.tt) | `L1` | `shared` | Native Direct Block-DOM view (`0 B` React), accessible labeled form, `aria-live="polite"` status announcements, disabled Pay controls during `Sending`/`Uncertain`, and explicit `Check Status` recovery UI. |
| [`src/Checkout/App.tt`](src/Checkout/App.tt) | `L1` | `client` | `pub export app CheckoutApp` wiring `Payment` + `View` + exhaustive `Std.Http` (`Std.Host.ClientHttp.LiveHttp`) with `OpKey` `Idempotency-Key` headers. |
| [`test/Checkout.test.ts`](test/Checkout.test.ts) | TS | Bun & Node | Full dual-runtime E2E + Real Headless Chromium CDP + 5-scenario deterministic fault & deploy-skew simulation proving `0` double charges. |

## Measured Verification & Dual-Runtime Summary

| Check | Result | Measured Counts |
|---|---|---|
| `tautc fmt --check examples/checkout` | PASS | All 6 `.tt` files |
| `tautc check examples/checkout` | PASS | 0 diagnostics |
| `tautc verify --ci --json examples/checkout` | PASS (100%) | **3 L3 modules (`Domain`, `Pricing`, `Payment`), 26 functions, 439 Z3 VCs** — 100% bare `Proved`, **0 unproven**, `zombieZ3=0` |
| `tautc build --spa --opt --no-sourcemap` (`CheckoutApp`) | PASS | **`0 B` React**, `63,118 B` raw / **`14,669 B` combined gz9** (Bun) / **`14,753 B` combined gz9** (Node) |
| `examples/checkout/test/Checkout.test.ts` (Bun & Node + Chromium CDP) | PASS | **562/562 checks PASS** on Bun (`1.4.5`) & Node (`v26.15.1`), **`0` double charges** across all 5 fault/skew scenarios, `0` browser errors, `zombieZ3=0`, `orphanChromium=0` |

## Verification & Run Commands

```sh
tautc fmt --check examples/checkout
tautc check examples/checkout
tautc verify --ci --json examples/checkout
tautc build --spa --opt --no-sourcemap examples/checkout --out /tmp/checkout-spa
bun run examples/checkout/test/Checkout.test.ts --bin <path-to-tautc>
node examples/checkout/test/Checkout.test.ts --bin <path-to-tautc>
```
