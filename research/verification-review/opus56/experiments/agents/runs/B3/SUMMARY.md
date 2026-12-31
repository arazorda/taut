Built `src/Shop/Refund.tt` and `src/Shop/Hold.tt` (machine, 5 run rules); both change requests applied. Pre-change copy: `v1/src`.
**NOT ACCEPTED: `./check.sh` never passed. No rule was proved or tested, including "card charged at most once".**
Last errors: `UnhandledFailure` on a line past the end of Refund.tt (looks like checker-generated code); with Refund.tt set aside, the checker crashes on Hold: `no generator for type State`.
Instead: the 14 examples pass under `tautc test` on a temporary copy (rules removed). `tautc verify` proved `decide` (before and after the changes) and the Hold handlers' VCs (0 VCs: no behaviour proof).
`tautc verify` reports Refund FAILED only on the example helper `outcome` (unmodelled); that helper and `make_order` exist only for examples.
Change order was not as asked: v1 never passed first, and its `fails` examples in `v1/src` do not parse under check.sh.
PRODUCT OWNER: `Buy` in `Unknown` sends `Query`, not a second `Charge` (keeps "at most once per hold"). It behaves like `Check`, so it may not cure "stuck".
If the query also gets no answer and no `Timeout` arrives, the hold stays in `Charging` with nothing to press. A real re-charge needs a decision and an idempotent payment key.
Refunds: 45 days; 10% fee from day 14 inclusive. Damaged goods stay fee-free and have no time limit.
Interpreted: `amount >= 0.01` and `refunded <= paid` are `requires`; an over-limit request is checked first; `Cancel` emits `Release`, `Expired` emits nothing.
Interpreted: `Timeout` in `Unknown` is ignored; reopening with an unanswered charge sends no command (the customer presses `Check`).
