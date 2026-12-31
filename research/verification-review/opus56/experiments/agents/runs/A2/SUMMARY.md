UNFINISHED: stopped on the tool-call budget (exceeded). Neither module is verified at L3; change.md was not opened.
Built: src/Shop/Refund.tt (decision logic, contract, 1 test) and src/Shop/Hold.tt (handlers, machine, contracts, 1 test).
Refund: the last ./check.sh passed `check`, then `verify` was killed (exit 137, cause not diagnosed). Its test never ran.
Refund: I found no Decimal -> Money conversion, so the fee is rebuilt by 21 chained additions (to_money/bit). Likely cause of the kill; unconfirmed.
Hold: verify REFUTES init, on_ui and on_server (ensures #1). Cause not diagnosed (contract encoding or code). Its test never ran.
Hold: the compiler rejects a machine whose init takes Flags; I added `flags: Flags` to the machine block, which type-checks. Its runtime effect is untested.
Interpreted: request >= 0.01 is a `requires` (no error variant for it; boundary enforcement untested).
Interpreted: refunded <= paid and days 0..3650 are Order invariants. Damaged goods pay no restocking fee.
Interpreted: Rejected ends as Failed with no Release command, so check whether the seat then stays held.
Interpreted: reopening in Unknown sends nothing until the customer presses Check.
Note: `tautc docs` needed TAUT_HOME set to the scratchpad repo folder; I read it only through `tautc docs`.
