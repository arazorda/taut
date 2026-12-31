# Study protocol • 464088f • before running candidates

This is a purposive study informed by reading the source and our existing suspicion about Popover. It cannot estimate a population defect rate. Keep cases even if a candidate loses.

| Subject | External criterion | Perturbations and independent check |
|---|---|---|
| UiKit.Popover | In Gate 5's consumer the native open state and aria-expanded agree after activation and dismissal. | Run real compiled consumer, click then dismiss. Compare original with a single event source. Verify model separately. |
| UiKit.Tabs.next_tab | For every valid positive count and active index the next is the cyclic successor and count is unchanged. The public state invariant admits counts beyond init's 1000. | Unsafe last index, stuck at wrap, rare interior stall, correlated body + contract change, weaker postcondition, equivalent branch rewrite. Compare normal examples (1,2,3 tabs), broader enumeration, algebraic property, and old/new disagreement search. |
| Checkout.Pricing | VISION's two five-cent items at 10% cost 11 cents. Round once on subtotal, ties to even. | Body rounding drift, matched change to spec and body, wrong rounding site. Compare independent cents examples, Phase 0 arithmetic, generated JS and verifier. |
| Checkout.Payment | SPEC §7.3 and module intent. No fresh charge from uncertainty, stale responses ignored, recovery preserves original operation identity. | Resubmit on status, accept stale reply, replace saved sequence at init. Replay through emitted code. Check selective strengthening. |
| Otel.Client | Browser exporter never attaches beforeunload. | Perturb only JS listener registration. Observe real exporter registration with recording host. Compare to proof of Bool. |

Compare current code, minimum safety obligations, and property-specific evidence without source levels. Build executable slices where possible. Keep native solver settings deterministic. Distinguish failed proof, timeout/unknown, compile errors, and observed wrong behavior. Check if independent requirements still detect jointly wrong changes. Include a legitimate revision and a semantics-preserving rewrite as controls. Never count a build failure as a killed semantic mutant. No frozen or production edits.

Count non-whitespace source characters excluding comments on matched slices including declarations, keep test costs separate, and count independent decision sites. Record cold CLI timings as observations only. Compare specific defects by detector and list blind spots. No test retirement unless the proof entails its full claim at the same boundary with at least the same input coverage. Reject a cheaper design if a previously caught material violation can silently pass its combined gates. For agent work, use existing raw attempts if available. No causal claim about productivity without randomized independent authors and reviewers.
