UNFINISHED: ./check.sh does not pass. Stopped at the tool-call limit. The two changes in change.md were NOT applied (no v1/ copy).
Built: src/Shop/Hold.tt (machine) and src/Shop/Refund.tt, both declared L3.
Hold: init/on_ui/on_server were PROVED in an earlier run; its test block has not been run.
Hold blocker: `machine` rejects init(flags), so the declaration has a PLACEHOLDER `init: State.Holding(1)` (wrong seat). Do not ship; the exported init(flags) itself is correct.
Refund: the current file typechecks; NOT proved, tests never run. The last verify was killed (signal 9, cause unknown).
Refund blocker: I found no way to turn Decimal.mul's result into Money, so the fee is rebuilt bit by bit (awkward); the verifier does not model Decimal.compare.
The current raw_of widens Money via Decimal.mul(m, 1.00d); it is in the file but has never finished verification.
Interpretations: amount >= 0.01 is a `requires`; refunded <= paid is a struct invariant; days is bounded 0..3650 (field type Days, not Int).
Also: reopening in Unknown sends no query; wrong-state messages are ignored. I did not check that the JS boundary enforces `requires`.
`tautc docs` needed TAUT_HOME set to the scratchpad's repo folder (outside this folder, read only through tautc docs).
Product owner, change 2: Buy in Unknown must not send a new Charge, because the first may have succeeded (double charge, breaks rule 3).
Suggest Buy/Check there only send Query, or add an idempotent charge at the payment provider before allowing a retry.
Product owner, change 1: 45-day window and 10% fee from day 14 are straightforward, but not yet done.
