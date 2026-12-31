Built Shop.Refund and Shop.Hold in src/ with both changes applied; v1/src is the pre-change snapshot.
NOT PASSING: ./check.sh on the real files stops with UnhandledFailure, apparently because the checker cannot handle the fallible `decide`.
With `decide` temporarily removed, all current rules are proved, examples hold and nothing is left unsettled. `decide` itself is unchecked.
So the logic sits in total `judge` (returns Verdict); `decide` only maps it to Refund/errors. v1 was never verified (checker crashed).
Changes: 45-day window; 10% fee, now from day 14 itself. Fee rounds half to even; request limit 0.01 is not enforced in code (Money allows 0.00).
PRODUCT OWNER: Buy in Unknown does NOT charge again; it sends the same status query as Check, to avoid a double charge.
This replaces "only Check" (item 4). It will not unstick a customer if queries also get no answer; that needs a product decision.
If a real second charge was meant, it conflicts with "charged at most once per hold" (item 3).
