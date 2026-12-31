Built `src/Shop/Refund.tt` and `src/Shop/Hold.tt`, applied both changes; first version is in `v1/src`. Final `./check.sh`: all pass.
Proof level: the Hold run rules are proved; the three Refund rules are only tested on random inputs (prover not run). Examples hold.
Product owner:
- "Press Buy again in Unknown": Buy there sends a status Query, NOT a new Charge, so it does what Check does. A real second charge would
  break "charged at most once" and could bill twice. If a re-charge was meant, that needs your decision. The button label may need to say this.
- It also replaces requirement Hold 4 ("can only press Check"). Cancel is still not allowed in Unknown, so a never-answered hold stays stuck.
- Refunds now: 45-day window, 10% fee from day 14 inclusive. `requirements.md` still states the old values (30 days, 15%, after day 14).
Interpretations:
- Request minimum 0.01 is a `requires`; `refunded <= paid` and days 0..3650 are `Order` invariants.
- A machine's init cannot take flags: `Hold` starts from a fresh hold; a private machine `Reopened` checks the reopened-tab start.
  Both use fixed seat 1. Host code must call the exported `init(flags)`, not the machine's own start.
- Timeout while already Unknown stays Unknown; answers in Holding other than Expired are ignored.
