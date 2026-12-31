Built `src/Shop/Refund.tt` and `src/Shop/Hold.tt` (first version in `v1/src`), both changes applied; `./check.sh` passes.
Checks: all Hold rules are proved; the three Refund rules are only tested on random inputs ("prover: not run").
**Change 2 is not done as literally worded:** `Buy` in `Unknown` sends a `Query`, like `Check`, and never a second `Charge`.
A second charge would break Hold item 3 (at most one charge) and could bill a customer twice.
So a customer whose answer never comes is still stuck (no cancel or expiry there). Product owner to decide the way out.
Change 1: day 45 is still inside the window; the 10% fee starts on day 14; damaged goods still pay no fee.
Interpreted: the machine cannot take `Flags`, so `init(flags)` is wrapped as `Hold` (fresh) and `HoldReopened` (unanswered), seat 1.
Interpreted: "amount at least 0.01" is a `requires`; days 0..3650 and refunded <= paid are `Order` invariants.
The fee uses `Money.from_decimal(...)`, found by trial (not seen in the docs); confirm it is supported and what it does out of range.
"Once per hold" relies on the host passing `charge_unanswered: true` on reopen; otherwise the tab starts fresh and can charge again.
