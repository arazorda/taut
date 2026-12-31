Built `src/Shop/Refund.tt` and `src/Shop/Hold.tt` (L3), with both changes applied; first version is in `v1/src`. `./check.sh` passes.
Proofs cover `decide`, `init`, `on_ui`, `on_server`; tests are a few examples only. `tautc docs` was unavailable (catalog not found).
Interpretations:
- Fee is rounded half to even; damaged goods never pay it. Window includes day 45; fee includes day 14.
- `machine Hold` declares a `flags: Flags` field, which the compiler required for `init(flags)`.
For the product owner:
- `Buy` in `Unknown` now does what `Check` does (sends a query, never a second charge), to keep "charged at most once".
  A real retry charge would break that rule unless the payment provider deduplicates.
- This may not unstick anyone: if the query also gets no answer they return to `Unknown`, and `Expired` is ignored there.
  If no answer arrives at all they sit in `Charging`, where every button does nothing. Consider a support/reconcile path.
- "At most once" across reloads depends on the host setting `charge_unanswered` before sending the charge, and on
  not starting a fresh `Holding` for an already paid hold. These modules cannot enforce either.
- `requirements.md` still states the old rules (30 days, 15%, only `Check` in `Unknown`).
