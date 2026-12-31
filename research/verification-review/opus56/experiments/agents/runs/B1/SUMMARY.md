Built `src/Shop/Refund.tt` and `src/Shop/Hold.tt`, with both change requests applied; first version is in `v1/src`.
UNFINISHED: `./check.sh` never passed. No rule was proved or tested by it, and its safety checks and undecided-decision list never ran.
It stops on `[UnhandledFailure]` for `decide` (in every Refund variant tried), and with Refund moved aside, on `no generator for type State`. Both look like checker limits.
Fallback: on a temporary copy (`level L2` added, rules removed, examples rewritten as tests), `tautc check` passed and all 7 final examples passed. v1 was not tested this way.
Interpreted: amount under 0.01 is a caller precondition, not a refusal; day and `refunded <= paid` limits are a record invariant.
Interpreted: a reopened tab sends nothing until `Check`; `Expired` is ignored in `Unknown`.
Owner: `Buy` in `Unknown` only re-asks (same as `Check`) and never charges again, to keep "charged at most once".
Owner: so a customer whose answer never comes is still stuck. A real second charge needs idempotent payments and a changed requirement.
Owner: this replaces "only `Check`" in requirement 4. Refunds: 45-day window, 10% fee from day 14 inclusive.
