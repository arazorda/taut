Built `Shop.Refund` and `Shop.Hold` (L3, in `src/Shop/`); `./check.sh` passes with both changes. First version is in `v1/src`.

Product owner, please note:
- Change 2: `Buy` in `Unknown` only queries the charge (same as `Check`); it never charges again, since that could bill twice (rule 3). This replaces "only press Check".
- It may not unstick anyone: if queries also go unanswered, or no `Timeout` ever arrives in `Charging`, the hold still waits. That needs a server-side answer or expiry.
- Change 1: 45-day window; 10% fee from day 14 inclusive, half to even, so a 0.05 request has no fee.

Interpretations and limits:
- A Taut machine `init` cannot take flags. The host MUST start from exported `init(flags)`; the declared machine's own init is an inert `Released(1)`.
- Reopening in `Unknown` sends nothing until the customer presses a button; the host must persist `charge_unanswered`.
- `Rejected` emits no `Release` command; confirm the server frees the seat.
- A request below 0.01 is rejected at the JS boundary as a precondition error, not as a `RefundError`.
- The exact fee percentage is in one helper and tested; the contract on `decide` ties the fee to the days, not to 10%.
