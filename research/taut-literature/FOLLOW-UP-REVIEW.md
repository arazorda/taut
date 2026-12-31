# Review of the Taut product and verification follow-up

**28 December 2026 · Discussion notes for the [draft follow-up](FOLLOW-UP.md) · [Vision](../../VISION.md#less-is-more)**

**Start with one question a reviewer can answer. Does the payment request actually charge the amount the checkout shows?** The example already checks several details of the next state. It only counts the commands sent to the payment service. Both reviewers recommend closing that gap with existing Taut contracts before adding new proof syntax.

The reviewers received the same full brief. Their suggestions leave the [current correctness plan](PLAN.md) in place. This note records ideas for the discussion after the final phase.

## What the reviewers would change

- [Opus 5.6 · Review Taut’s formal verification follow-up](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/thread:delegated-task:command%3Amcp%3Adedc7701-a8a1-4d4b-8668-9208bc21f90c%3Adelegate-task%3A9cb8900c-f445-450d-b75f-fb1b565a2cae) (High) would test contracts by deliberately changing business decisions and showing two outcomes that a weak contract permits for the same input. Opus also explored the compiled checkout against a small simulated network and provider. Reloads and different provider rules changed the results. That experiment used a simplified provider, so its traces are candidates for replay against a real integration.
- [Neon 4 · Review Taut’s formal verification follow-up](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/thread:delegated-task:command%3Amcp%3Adedc7701-a8a1-4d4b-8668-9208bc21f90c%3Adelegate-task%3Aaa99e00b-9e7b-4fcb-b882-860c7f69d7c8) (XHigh) would verify the server’s decision to charge, replay or reject a request as a pure function. Neon also identified an exhausted retry counter and lost proof details on cache hits. For the standard library, give every runtime built-in a working example that doubles as documentation and a Node and Bun execution test.

Both favor a pricing module in an existing TypeScript application, proof reuse by module, and one real React checkout. Try a small Solid adapter against the same exported machine after the React rewrite. Build the service library around that application, including a way to substitute clocks and transports in tests.

## What I checked

I used a release build from `cf198a8`, Z3 5.5.0 and temporary copies of the [Phase 2 machine](../../compiler/tests/phase2_cores/checkout_machine.tt#L56). The [Phase 3B UI sample](../../compiler/tests/phase3b_cores/checkout_ui/src/Checkout/Machine.tt#L20) is a different program. It has no operation key. These experiments used no live payments, browser or database. I did not run the full compiler gates.

### One rule can cover every outgoing charge

I ran `tautc verify --ci --no-cache --json` on the original implementation and four deliberately incorrect variants under each contract below. The correct implementation proved in all four cases. Each cell describes the verifier’s verdict on a deliberately wrong implementation.

| Rule added to the original contract | Wrong retry key | Wrong retry amount | Wrong first amount | First amount wrong in both state and command |
|---|---|---|---|---|
| None | Proved | Proved | Proved | Proved |
| Check the retry command against the previous payment | Refuted | Refuted | Proved | Proved |
| Match every charge against the new pending state | Refuted | Refuted | Refuted | Proved |
| Also match the original request or previous payment | Refuted | Refuted | Refuted | Refuted |

For the retry key I substituted the next unused key. For the amount I substituted $1.00. The last variant changed the shared amount used to construct both outputs. **Two outputs can agree and both be wrong.** The last rule checks the first charge against the incoming subtotal and a retry against the unresolved payment.

<details>
<summary>Additional postcondition used for the last row</summary>

Insert this before the existing `ensures` on `update` in a temporary copy of the sample.

```taut
  ensures match outcome {
    Ok((after, sent)) => Array.len(sent) == 0 || (
      Array.len(sent) == 1 && match after.phase {
        Pending { op_key, gen, amount } => sent[0] == Cmd.Charge { op_key: op_key, gen: gen, amount: amount }
          && match state.phase {
            Idle => amount == state.subtotal && op_key == state.next_op_key,
            Ambiguous { op_key: previous_key, amount: previous_amount, .. } => amount == previous_amount && op_key == previous_key,
            Pending { .. } | Paid { .. } | Failed { .. } => false,
          },
        Idle | Ambiguous { .. } | Paid { .. } | Failed { .. } => false,
      }
    ),
    Fail(_) => false,
  }
```

</details>

The verifier still reported `Underdetermined` in every case. The new rule governs what a charge may contain. It leaves open when a charge must be sent, whether the subtotal is correct, and which replies can mark an order paid. The original contract also accepted a matching decline recorded as paid and a success recorded at zero. These are gaps in the stated rules, separate from the [imported-helper false proof](REVIEWS-v2.md#1-the-result-that-changes-the-order).

This is a test of the [less is more principle](../../VISION.md#less-is-more). One shared rule covered four errors. We still need to measure the code a person must read, including helpers and proof annotations, and whether they can explain the guarantee accurately.

### Recovery can stop even when every step follows its contract

I built the unmodified sample with `tautc build --js --opt`. On Node 26.15.1 and Bun 1.4.5 I added a 5¢ item, requested payment, and dispatched a matching timeout followed by a retry for each of one million attempts. At [the counter limit](../../compiler/tests/phase2_cores/checkout_machine.tt#L175), checkout stayed in `Ambiguous`. I tried all six message variants, including a late success with the last key and generation. None changed the state or issued a command.

This is an extreme boundary case. The policy question is ordinary. What should happen when automatic recovery ends while the provider might already have charged the customer? I would preserve the operation identity, reconcile against the durable server record, and expose an explicit path to human review if the outcome remains unknown. A timeout alone cannot establish a decline.

### Faster verification can hide a useful warning

With no cache hit, the original `update` reported `Proved`, `Underdetermined` and 24 verification conditions. The next unchanged local run reported `Proved`, `Unchecked` and zero conditions. A clean CI run restored the original details. [Cache reconstruction](../../compiler/pkg/taut_driver/src/verify_cli.blood#L447) explains the difference. Require the same review evidence on a cache hit before expanding reuse.

## Which formal proposals should advance?

| Proposal | Recommendation |
|---|---|
| Inductive invariants | Start here. Prove the initial state and every transition preserve the rule. Include emitted commands in the transition contract. |
| Temporal contracts | Express safety with existing contracts first. Check that every unresolved state has a recovery path. Eventual recovery still depends on delivery, scheduling and provider behavior. |
| Automatic TLA+ generation | Opus favors exploring compiled JavaScript first. Neon would also trial a small handwritten TLA+ model. Compare both on the same two-tab, lost-reply and reload scenarios. Replay traces against the sandbox before considering a translator. |
| Proof certificates | Defer. Neon suggests optionally comparing two solvers on the same obligations. Both solvers can agree on a mistranslated rule. |
| Rocq formalization | Defer until a proved rule can be checked against the production compiler. Start by testing the actual verifier against independent executions. |

## Additions worth discussing after the final phase

1. **Check the verifier against small programs.** Generate folds with imports, captures and multiple arrays. Evaluate all inputs in tiny domains with the frozen interpreter. A proved contract contradicted by one execution is a failure. Include the original failing fixture and make sure the test can detect it before the repair.
2. **Give reviewers concrete evidence.** Separate changes in this revision, proven unchanged behavior and existing unknowns. Distinguish two outcomes allowed by a contract from two outputs actually replayed on old and new builds. Test whether reviewers catch the wrong payment within five minutes and how often they approve a bad change.
3. **Make recovery survive a deployment.** Define key scope, retention, amount mismatch and how the provider remembers outcomes. Persist the operation before sending. Verify the server’s pure decision rules and separately test durable writes, duplicate requests, restarts, old clients and restored state across releases.
4. **Measure concision at equal coverage.** Compare Taut and strict TypeScript with Effect and Zod on identical behavior and hidden cases. Count repeated decisions, handwritten integration code, proof annotations, tests and places edited for a policy change. Track review accuracy alongside code size so hiding a rule cannot win.
