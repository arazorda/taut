# Two small modules

## 1. `Shop.Refund` in `src/Shop/Refund.tt`

Decides how much money goes back to a customer.

An order has: `paid` (money, up to 100,000.00), `refunded` (money already returned, never more than `paid`),
`days` (whole days since delivery, 0 to 3650), `final_sale` and `damaged` (yes/no).
The request is an amount of money of at least 0.01.

1. Nobody gets back more than is left on the order. A request above `paid` minus `refunded` is refused as
   `ExceedsRemaining`, whatever else is true of the order.
2. Damaged goods can always be refunded, even on final sale and however late.
3. Final-sale goods that are not damaged are refused as `FinalSale`.
4. Other goods can be refunded within 30 days of delivery. Later requests are refused as `TooLate`.
5. A restocking fee of 15% of the request is kept back when undamaged goods are returned after day 14.
   The fee is rounded to the cent, half to even.
6. The customer receives the request minus the fee.

Interface (names and order matter; everything else is yours):

```taut
pub domain Money = Decimal53(2) in 0.00d..=100_000.00d
pub struct Order { paid: Money, refunded: Money, days: Int, final_sale: Bool, damaged: Bool }
pub struct Refund { payout: Money, fee: Money }
pub error RefundError = | ExceedsRemaining | FinalSale | TooLate
pub export fn decide(order: Order, amount: Money) -> Refund fails RefundError
```

## 2. `Shop.Hold` in `src/Shop/Hold.tt`

The browser side of buying a held seat. It is a Taut `machine` named `Hold` with pure handlers.

1. It starts in `Holding`. If the tab is reopened while a charge had no answer, it starts in `Unknown`.
2. `Buy` while holding charges the card and moves to `Charging`.
3. The card is charged at most once per hold.
4. A `Timeout` answer while charging moves to `Unknown`. In `Unknown` the customer can only press `Check`,
   which sends a query and moves back to `Charging`.
5. `Charged` confirms the seat. `Rejected` ends the hold as `Failed`. Both may arrive while charging or unknown.
6. `Cancel` works only while holding. It releases the seat and ends in `Released`.
7. `Expired` releases the hold (state `Released`, no command) only while holding. Once a charge may have
   happened, `Expired` is ignored.
8. Answers about another seat are ignored.
9. `Confirmed`, `Failed` and `Released` are final.

Interface:

```taut
pub domain SeatId = Int in 1..=100_000
pub struct Flags { seat: SeatId, charge_unanswered: Bool }
pub type State = | Holding(SeatId) | Charging(SeatId) | Unknown(SeatId) | Confirmed(SeatId) | Failed(SeatId) | Released(SeatId)
pub type UiMsg = | Buy | Check | Cancel
pub type Answer = | Charged | Rejected | Timeout | Expired
pub struct ServerMsg { seat: SeatId, answer: Answer }
pub type Cmd = | Charge(SeatId) | Query(SeatId) | Release(SeatId)
pub export fn init(flags: Flags) -> (State, Array(Cmd))
pub export fn on_ui(state: State, msg: UiMsg) -> (State, Array(Cmd))
pub export fn on_server(state: State, msg: ServerMsg) -> (State, Array(Cmd))
```
