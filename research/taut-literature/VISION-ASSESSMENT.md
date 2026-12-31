# How far is Taut from the vision?

**28 December 2026 · Product assessment · [Vision](../../VISION.md) · [Compiler correctness plan](PLAN.md)**

Taut is close to a useful first product for a team that already ships TypeScript. Give it one decision such as the price of an order. Let the existing app handle the rest. Today I would run that module alongside the current implementation, compare outcomes and keep independently chosen examples. The [confirmed false proof](REVIEWS-v2.md#1-the-result-that-changes-the-order) rules out relying on the verifier alone for release decisions.

There is substantially more work between that first product and trusting an agent to replace checkout from one prompt. **The missing experience is the path from a business rule to a running application and back to a short, reliable explanation of what changed.** We can test that path on one checkout long before we match the breadth of TypeScript.

## Three questions a reviewer needs answered

### Can I see the rule?

The [three lines in the vision](../../VISION.md#code-i-can-read-like-prose) ran on both JavaScript engines. Two 5¢ items at 10% tax came to **11¢**. An accountant can tell where rounding happens just by reading the call.

In a more rigorously specified version, passing `round: HalfEven` visibly at the call site prevented verification. Moving that choice inside the helper let the verified build pass. This is exactly the tradeoff Taut should remove. Preserve the readable call as a regression case. Put the reusable arithmetic bounds and loop reasoning in library code so each application can state its policy once.

### What does a green result actually guarantee?

Three different problems call for different remedies.

- **The verifier can be wrong.** In the [imported-helper example](REVIEWS-v2.md#1-the-result-that-changes-the-order), a function returns 7 where a contract requires 2. Native verification accepted it. The first repair in the current plan stays first. The investigation did not demonstrate an incorrectly erased runtime check.
- **The contract can leave a decision open.** In the [checkout](../../compiler/tests/phase3b_cores/checkout_ui/src/Checkout/Machine.tt#L78), the rule for a ready order limits the number of commands. It leaves the next state unspecified. Opus changed the example so one click displayed confirmation without a server result. The transition still proved. The original application does wait for a response, and the audit flagged the change. The type system rejected the invalid event once Opus separated the message types. Make the [required distinction between UI requests and server results](../../SPEC.md#L395) the default enforced design. Show the reviewer which transitions remain open.
- **The contract can specify the wrong policy precisely.** [Three altered rules](README.md#what-i-measured) proved, determined a unique result and passed mutation testing. Each contradicted an example derived from the business requirements. An approved baseline helped on later revisions. First approval still needs independent judgment.

That distinction tells us which tests to retire. Once the proof is trustworthy, retire repetitive cases that merely sample a proved property. Keep the accountant’s 11¢ example, tests of external behavior, and recovery tests for interrupted payments. These answer questions the proof cannot settle on its own.

### Can I tell what changed?

I changed only “Pay Now” to “Place order”. The audit showed both labels and the same `PayPressed` action. That is exactly the sort of evidence a reviewer needs. But the project-level decision blocked even when comparing the original checkout to itself. The project mixes verified decisions with partially specified behavior and ordinary application code.

The review should separate **what changed**, **what stayed the same with evidence**, and **what remains unknown**. For example, a label edit should show the unchanged command. A move to per-line rounding should show the same cart changing from 11¢ to 10¢. If pricing depends on an unresolved helper, say that equivalence could not be established. Keep the conservative approval decision intact.

## What building the rest of the app demands

**The standard library is the biggest product gap.** Taut has scopes, cancellation, deadlines, retry and typed failures. A service author still needs a consistent way to load configuration, call HTTP, decode a response, log and trace the operation, and swap a real dependency for a test one. In the [order example](../../compiler/tests/phase3a_cores/order_service.tt#L25), both service bindings are integers. The [JavaScript emitter](../../compiler/pkg/taut_js/src/emit_expr.blood#L12180) calls the layer and discards its return value. A capability can describe permission to use a service while leaving its implementation to the host. Even a small typed JSON price decoder built successfully and failed at runtime on both engines.

**A library needs a way to grow.** The [project manifest](../../compiler/pkg/taut_driver/src/manifest.blood#L352) has no section for Taut package dependencies. The [latest release build](../../compiler/PHASE5B_REPORT.md#L46) leaves 4,013 bytes under the compiler’s 8 MiB limit. That limit concerns the compiler executable, separate from what a browser downloads. I would distribute ordinary library code, examples and their searchable index alongside the compiler, with explicit versions and imports. Keep language support focused on guarantees a library cannot express by itself.

**Framework support has a working starting point.** I rendered the checkout in real React and drove a simulated payment through the generated client and handler in process. Opus exercised React hydration and a Radix Switch in a simulated DOM. Both runs needed manual integration. The sample returns a fixed receipt. An actual browser, server, durable transaction and recovery after an ambiguous timeout remain to be demonstrated together. We found no equivalent shipped Solid adapter.

**Failure handling needs an end-to-end test.** In Opus’s HTTP wrapper, a timeout, a malformed response and an HTTP 500 all surfaced as rejected JavaScript promises. A declared application error alone did not make those outcomes available as typed values. A supported adapter needs an explicit contract for each case. Test it against both a real server and a controllable clock. The [equal-deadline simulation results](REVIEWS-v2.md#3-simulation-and-the-remaining-choices) give us a reason to check which schedules the simulator actually explored.

**Agents need better feedback after the first edit.** Checking the sample took about 3 ms. In Opus’s synthetic 100-module project, one leaf edit cost 9.8 seconds to verify, about as long as a cold run. My smaller independent test confirmed that every module lost proof reuse after one edit. The compiler can also search project declarations, while an agent looking up a built-in still lacks a complete, current reference with runnable examples. Both costs recur throughout a feature.

**JavaScript performance is promising for small modules.** My minified invoice bundled to 2,678 bytes gzipped without the optional runtimes. The [published measurements](../../README.md#L54) put three validated entry points within roughly 12–38% of hand-written JavaScript on those workloads. We still need browser startup, interaction latency, server latency under load, throughput and memory figures for a real app with equivalent guarantees.

**The user benefit is unmeasured.** The [early pilot](../../phase0/0d-audit-pilot/REPORT.md#L11) automatically caught eight of twelve distinct planted defects, missing all four policy mistakes. Model reviewers reached the same ceiling in Taut and both TypeScript arms. The small repair trial tied at nine of nine. Fewer findings are promising, but the study did not time humans or measure a feature from one request through review. The [frontend study](../../compiler/PHASE3B_REPORT.md#L133) also remains open.

## What I would prioritize

Keep the [final plan](PLAN.md) as the correctness track. It covers false proofs, valid proofs, audit decisions, runtime behavior and a test of independent examples. Its explicit exclusions leave product work to plan separately.

1. **Make one price rule dependable.** Close the imported-helper defect, keep the explicit rounding call readable, and prove the intended total against its own contract. Run it from a normal TypeScript package. Compare with independent examples and the existing implementation. Require proof reuse to preserve the same evidence and verdicts as a clean run.
2. **Build one real checkout and extract the library it needs.** Start with React, an HTTP endpoint, a persistent order store and a sandbox payment provider. Use typed, replaceable clients for validation, time, configuration, logging and tracing. Simulate a timeout after the provider accepts payment. Recover across a reload without charging twice. Require that only a validated result for the current order can confirm it. Ship the necessary collection and text operations, package imports and tested API examples as part of that work.
3. **Make a second change cheap.** Recheck only affected proofs and tests. Give agents searchable signatures, small working examples and diagnostics that name the unmet rule. Show a concrete before-and-after result for a policy change. Then try the same order logic with Solid to reveal any dependency on React. I would defer further backend expansion while testing this JavaScript workflow.

### The experiment that decides whether to expand

Give a fresh agent the shipped tools and one request.

> Replace the checkout experience. Keep the amount charged and payment recovery behavior unchanged.

Run several unseen tasks against strict TypeScript with Effect and Zod, using the same models, time budgets and hidden acceptance cases. Include a clean redesign, a rounding regression, malformed responses, delayed confirmations, a timeout after a successful charge, and a separate explicitly authorized pricing change. Include a task where the policy is genuinely undecided and asking the owner is correct.

Record hidden failures, agent time, human interventions, hand-written integration code and runtime costs. Ask independent reviewers to decide **within five minutes** whether the amount changed and explain why. Count mistaken approvals and unnecessary blocks separately. Five minutes is a proposed product target. This experiment complements the human study in the existing plan.

I would expand toward full-stack adoption if the workflow preserves payment behavior, matches a strong TypeScript baseline on task completion and agent time, and helps people reach the right review decision more reliably. If the advantage appears only in pricing and state transitions, ship those modules first and keep the rest of the app in TypeScript.

## How the assessments fit together

[Neon 4 · How far is Taut from the vision?](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/thread:delegated-task:command%3Amcp%3A3d327134-e6c1-4792-bd95-55e8863b5597%3Adelegate-task%3A20979910-4d44-466e-8a5c-72c31c5cfd33) used XHigh and emphasized runtime library coverage and replaceable services. [Opus 5.6 · How far is Taut from the vision?](t3-thread://v2/638f9825-df66-4e14-8471-71f821f1aefb/thread:delegated-task:command%3Amcp%3A3d327134-e6c1-4792-bd95-55e8863b5597%3Adelegate-task%3A312b5951-0381-447a-ad35-b517724bcc0d) used High and tested the invoice, UI, and larger proof workloads. Both received the same full question. Neon proposed building service foundations early. Opus would start with proof reuse and derive the library from a real app. I would use the checkout to choose the first APIs and measure verification after every meaningful edit. The real React checks add evidence beyond the repository’s [mock-based tests](../../compiler/tests/diff_phase3b.ts#L528).

## Local measurements

I built release compilers from clean archives of `46dc63f` and `cf198a8` with Blood 0.0.25 on macOS arm64. Measurements use `46dc63f` unless stated otherwise. I used Node 26.15.1, Bun 1.4.5, Z3 5.5.0 and React 19.3.1. These were targeted JavaScript checks. I did not rerun the full release gates.

### A three-line invoice

I used the expression in [the vision](../../VISION.md) in a three-module L1 project. I supplied both helpers. The subtotal was a decimal fold starting at zero. The tax helper called `Decimal.mul` at scale two with the supplied rounding mode. After `tautc build --js --opt`, Bun bundled and minified the `Billing.Checkout` entry for the browser. The bundle measured 9,531 bytes, or 2,678 bytes with gzip at level 9. The compiler emitted no optional async, UI, RPC or simulation runtime for this example. This is the size of one small facade and its dependencies, excluding the host application.

Node and Bun both returned 11¢ for two 5¢ items at 10% tax. Single lines of 5¢ and 15¢ produced 5¢ and 17¢ respectively. These examples exercised the generated code. The helpers had no contracts proving the intended policy. Compare the [full invoice](../../phase0/0b-verify/cores/invoice.tt#L25), which spells out bounds, units, obligations and a fold invariant. Making that rigor reusable behind a readable API is an open design task.

### Keeping the rounding rule visible

I reran the four-module L3 invoice from the Opus review on `cf198a8`. The input has at most 500 lines, bounded prices and quantities, and a tax rate from 0% through 30%. The subtotal helper maintains a fold invariant. The tax helper contracts for scaled decimal multiplication. Only the rounding parameter and its uses varied between runs.

- **Pass `round: HalfEven` at the call site.** The subtotal proved. The compiler reported `Refuted` for the tax helper and its caller, including domain-bound obligations. The verified build failed.
- **Also require `round == HalfEven` in the helper.** The same two functions still failed verification.
- **Remove the parameter and put `HalfEven` in the helper body and contract.** All three functions proved and the verified build succeeded.

All three versions typechecked and returned 11¢ for the two-line example on Node and Bun. This isolates a difference in what the verifier can establish for these programs. It does not diagnose the solver or prove the general implementation correct. The top-level function had no independent pricing postcondition, so its determinacy was `Unchecked` even in the successful version.

### Following a checkout through the stack

I built the [five-module checkout](../../compiler/tests/phase3b_cores/checkout_ui/src/Checkout) and used React DOM server rendering on Node and Bun. I dispatched the pay message, took the generated command, passed it to the generated payment client and dispatched the successful result back to the machine. I rendered the ready, submitting and confirmed states, including the receipt. I supplied JavaScript to connect those pieces and route the serialized request directly to the generated handler. The [server](../../compiler/tests/phase3b_cores/checkout_ui/src/Checkout/Server.tt) returns a fixed receipt for accepted amounts. This run used no browser hydration, real network, durable database or payment provider.

Clean verification reported all three pure machine functions as proved. Only `can_pay` was fully determined. `clamp_fee` and `next_state` admit multiple results under their contracts. The L1 payment functions remained outside the pure proof. The overall project reported `allProved: false`. A mixed-level application needs a review experience that makes these boundaries clear.

I changed only the label “Pay Now” to “Place order” in a temporary copy. Structural audit reported `ViewBehaviorChanged`. Its witnesses showed that both labels dispatched `PayPressed`. The semantic project audit blocked both the self-comparison and the label edit. The existing L1 modules and partial contracts explain why automatic approval was unavailable. A useful review should show what changed separately from the standing reasons the project needs human review.

### Compiler feedback

Each timing includes a new CLI process, local filesystem activity and JSON output. I discarded two warm-ups and measured 15 invocations per case. Edit timings exclude writing the edit. No model, package install or deployment time is included.

| Task | Median |
|---|---:|
| Typecheck the five-module checkout | 3.4 ms |
| Rebuild the unchanged checkout with warm cache and optimization | 4.4 ms |
| Verify the single-module ledger starter with cache reuse | 5.6 ms |
| Verify the ledger starter with clean CI settings | 29.2 ms |
| Edit and rebuild one of 100 independent L1 modules | 24.9 ms |
| Edit and rebuild one of 500 independent L1 modules | 103.5 ms |

The synthetic projects each contained independent modules exporting one integer division function. I alternated one divisor between 11 and 12 and confirmed one cache miss per build. This isolates the cost of handling many files. Shared dependencies, realistic contract proofs and full agent repair loops need separate measurements.

### What an agent can discover

The CLI identified itself as 1.0.0. The [machine-readable reference](../../compiler/pkg/taut_driver/src/spec_json.blood#L7) returned 733 bytes identifying compiler 0.1.0 and phase 1-bootstrap. [Project search](../../compiler/pkg/taut_audit/src/query.blood#L3) found the application helper `calculate` but returned no entry for `Decimal.mul`, even in the project that used it. A project index and a standard library manual serve different purposes.

Small L1 modules with explicit core imports passed for `Array.map` and `Text.is_empty`. The corresponding calls to `Array.filter`, `Array.any`, `Text.trim` and `Text.split` failed typechecking. The initial diagnostic blamed the module name. This makes API discovery and self-correction harder. The [Phase 5A report](../../compiler/PHASE5A_REPORT.md#L142) also records the two array operations as unfinished.

### A price decoder that builds and fails at runtime

The [typechecker](../../compiler/pkg/taut_typecheck/src/check_call.blood#L1702) recognizes both calls below. The existing [schema tests](../../compiler/tests/diff_l1_trust.ts#L427) check these operations separately. I joined them in an exported function in `src/Price.tt`.

```taut
module Price
level L1
realm shared

pub export fn parse_price(raw: Text) -> Decimal53(2)
  uses {}
= Json.decode_string(Decimal.decimal_string_schema(2), raw)
```

`tautc check` and `tautc build --js --opt` both succeeded on `46dc63f` and `cf198a8`. Calling `parse_price(JSON.stringify("12.34"))` raised `ReferenceError: Json is not defined` in both Node and Bun. An unoptimized build with the cache disabled on `cf198a8` failed the same way. The generated internal module calls `Json.decode_string` without a binding for `Json`. The failure happens before validation. This result concerns that specific source API. It says nothing about the separate generated RPC codec, which worked in the checkout run.

### What happens after a small proof edit

On `cf198a8` I copied the generated ledger starter into 12 independent modules, giving each a distinct module name. I alternated the order of the operands in one addition in one module. After an initial build of proof evidence and one warm/edit pair, I measured five more pairs of `tautc verify --json`. The median was 6.7 ms unchanged and 270.1 ms after the edit. Every edited run reported zero cache hits and returned 96 proof obligations across all 12 modules. Every unchanged run hit all 12. This agrees with the [whole-project cache check](../../compiler/pkg/taut_driver/src/verify_cli.blood#L540). The JavaScript build timings above measure a different operation with different reuse behavior.
