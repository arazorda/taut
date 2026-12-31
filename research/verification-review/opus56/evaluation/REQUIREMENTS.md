# Requirements, defects and evaluation criteria

Written on 2026-12-30, before any alternative design was run. Nothing here is taken from a Taut
`ensures` clause. Each requirement names the source it came from. Where the source is silent, the
requirement is marked **unstated**: a person has to decide it, and no tool can.

Changes made after experiments started are listed at the end, so the original can be reconstructed.

## Kinds of correctness

| Kind | Question | Who can answer it |
|---|---|---|
| Mathematical (M) | Does the stated rule follow from the definitions? | A prover |
| Specification (S) | Is the stated rule the one that was wanted? | A person, or an artefact a person supplied |
| Implementation (I) | Does the function do what the stated rule says? | A prover or tests |
| Integration (R) | Does the running system use, and obey, the function? | Execution of the real system |

## Cases

### C1. Popover (trivial UI component): `UiKit.Popover`

Sources: HTML Standard, popover attribute (`popovertarget`, light dismiss, `toggle` event);
WAI-ARIA Authoring Practices, Disclosure pattern (`aria-expanded` reflects visibility).

- P1. Activating the trigger once from hidden shows the popover. Activating it again hides it.
- P2. `aria-expanded` equals real visibility at rest, including after light dismiss (Escape, outside click).
- P3. The state names the element that anchors the popover when shown.

### C2. Money allocation (bounded algorithm): `Money.Allocate`

Sources: the package's own README and header prose; the published definition of the
largest-remainder (Hamilton) method.

- A1. `split_even(total, parts)` returns exactly `parts` shares.
- A2. The shares sum to `total`.
- A3. Largest share minus smallest share is at most 1.
- A4. Earlier slots receive the larger shares.
- A5. `allocate_weighted` returns one share per weight and the shares sum to `total`.
- A6. Quota rule: each share is the floor or the ceiling of `total * w / sum(w)`.
- A7. Spare units go to the largest fractional parts. Ties go to the lower index.
- A8. Each weight is in `1..=10_000` (header prose). A weight outside the range must not silently
  become a different allocation.

### C3. Checkout pricing (critical business rule): `Checkout.Pricing`

Source: RFC-0001 §8.1 and the checkout README.

- B1. Subtotal is the sum of unit price times quantity.
- B2. Tax is computed once, on the subtotal, rounded half-to-even to cents.
- B3. Total is subtotal plus tax.
- B4. The server's own price is authoritative over any client amount (integration).

### C4. Checkout payment (state machine with meaningful failures): `Checkout.Payment` + `Checkout.Server`

Source: RFC-0001 §8.1 and §8.3, and general payment idempotency practice.

- M1. No sequence of user actions alone reaches `Paid`.
- M2. Over any sequence of user and server messages, one intent is submitted at most once.
- M3. A reply for a different intent changes nothing.
- M4. A tab restored with an uncertain payment never submits; it can only look up.
- M5. `Paid` and `Declined` are final.
- M6. From `Uncertain` the user can always ask for the status (no dead end).
- M7. One order version is charged at most once, across tabs, whatever the clients do (integration).
- M8. **Unstated:** may a customer retry after `Declined`? The shipped machine says no.

### C5. WebSocket policy (verified policy related to a runtime): `TautWs.Protocol` + `runtime/taut_ws.mjs`

Sources: RFC 6455 §7.4; the IANA WebSocket Close Code registry; RFC-0002 §5.3; the package header.

- W1. The outbound queue never exceeds its limit; the configured overflow policy decides what happens when full.
- W2. An oversized frame closes with 1009, a rate violation with 1008, an undecodable frame with 1007.
  When several apply, the runtime and the published model agree on which one wins.
- W3. Only codes an endpoint may send are sent. RFC 6455 forbids sending 1005, 1006 and 1015.
  IANA registers 1012, 1013 and 1014 for use.
- W4. A connection closes after the configured number of missed pongs, and a healthy one is not closed.
- W5. Authentication, origin and capacity are checked before the upgrade, in that order.

## Representative defects

`I` = body only. `C` = correlated: the same misconception in body **and** contract, as happens when one
agent writes both. `W` = the contract is too weak to notice. `R` = the model is right and the running
system is wrong. Defects marked *historical* or *live* were found in this repository, not invented.

| Id | Case | Kind | Defect | Violates |
|---|---|---|---|---|
| P-I1 | C1 | I | Toggle while shown stays shown | P1 |
| P-I2 | C1 | I | Hide is ignored | P1 |
| P-I3 | C1 | I | Placement is dropped (always Bottom) | P3 |
| P-C1 | C1 | C | Toggle while shown stays shown, in body and contract | P1 |
| P-R1 | C1 | R | Click and native toggle both dispatch (*suspected live*) | P2 |
| A-W1 | C2 | W | `split_even` returns an empty array | A1, A2 |
| A-W2 | C2 | W | `split_even` gives everything to the first slot | A3 |
| A-I1 | C2 | I | `split_even` drops the remainder | A2 |
| A-I2 | C2 | I | `split_even` gives spare units to the last slots | A4 |
| A-W3 | C2 | W | `allocate_weighted` ranks the smallest remainders first | A7 |
| A-W4 | C2 | W | `allocate_weighted` breaks ties by the higher index | A7 |
| A-W5 | C2 | W | `allocate_weighted` ignores the weights (equal shares) | A6 |
| A-I3 | C2 | I | `allocate_weighted` drops the leftover units | A5 |
| A-W6 | C2 | W | A zero weight silently receives money (*suspected live*) | A8 |
| B-I1..I5 | C3 | I | Tax rounds up / rounds down / quantity ignored / tax per line / tax omitted | B1–B3 |
| B-C1..C5 | C3 | C | The same five, in body and contract | B1–B3 |
| M-I1 | C4 | I | `PayPressed` in `Uncertain` submits again | M2 |
| M-I2 | C4 | I | `CheckStatus` in `Uncertain` submits instead of looking up | M2 |
| M-I3 | C4 | I | Stale reply accepted | M3 |
| M-I4 | C4 | I | `StillUnknown` returns to `Ready` | M2 |
| M-I5 | C4 | I | Restored uncertain tab starts `Ready` | M4 |
| M-I6 | C4 | I | Late reply overwrites `Declined` | M5 |
| M-C1..C6 | C4 | C | The same six, in body and contract | M2–M5 |
| M-R1 | C4 | R | Server loses `UNIQUE(order_id, order_version)` protection | M7 |
| W-I1 | C5 | I | Queue admits one item too many | W1 |
| W-I2 | C5 | I | Rate limit checked before size | W2 |
| W-I3 | C5 | I | Heartbeat closes one pong late | W4 |
| W-C1 | C5 | C | 1012–1014 treated as unsendable (*live*, body, contract and runtime) | W3 |
| W-R1 | C5 | R | Outbound queue never fills in the first released runtime (*historical*) | W1 |
| W-R2 | C5 | R | Runtime checks rate before size (*suspected live*) | W2 |

## Approaches compared

- **T**: types, exhaustiveness and domains only.
- **S**: T plus automatic safety proofs (overflow, bounds, preconditions, invariants), with every
  `ensures`, `@complete` and proof function removed.
- **K**: the shipped contracts, verified as they are today.
- **E**: a few worked examples taken from the requirements above.
- **P**: property-based tests against the requirements, or against a separate reference implementation.
- **U**: the proposed design.

## Criteria

Reported per approach, never combined into one score:

1. Defects detected and missed, split by I / C / W / R. A correct version must also be accepted.
2. Handwritten lines: executable, specification, proof.
3. How many places state the same rule, and how many places one requirement change touches.
4. Whether a rejection shows a concrete, readable failing case.
5. Verification time, and whether it is stable when unrelated code changes.
6. What must still be trusted.

Verification-condition counts, proof volume and the share of modules at a given level are not used.

## Rules for the comparison

- A test or a rule must be justified by a numbered requirement. It may not be written by looking at a mutant.
- Correlated defects apply to every approach. If the author misreads the requirement, the rule or test they
  write is assumed to be misread too. Only artefacts supplied from outside the author are exempt.
- Negative results are reported, including those against the proposed design.

## Changes after experiments started

1. Two defects were added while the matrix was being built. A-W2b: `split_even` returns `[total]`. A-W5b:
   `allocate_weighted` ignores the weights in a way that still type-checks. Both are kind W.
2. The prototype first **missed** M-I4/M-C4 and M-I6/M-C6. It only dropped their rules from "proved" to "tested".
   The input generator was fixed to reuse records already seen in a run. The rules were not changed.
3. The generator was changed twice more after the agent experiment (one-line declarations were not read; plain
   identifiers such as `SeatId` were not reused). The whole matrix was run again afterwards: no cell changed.
4. For C defects, E, P and U rely on examples and properties that come from outside the author. If the source
   itself is misread, all of them miss. This is stated wherever C results are quoted.
5. The agent experiment (E8), the template check (E9) and the memory study (E10) were added after this file was written.
