# `taut-ai`

Zero-compiler-tax Tier-2 first-party package for **capability-sandboxed AI agent guardrails**, **L3 Z3-proved approval & budget state machines**, **opaque permits**, and **deterministic zero-token `SimLanguageModel` testing** (`0` npm deps, `0 B` added to `tautc` or `std/`).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-ai = { path = "../packages/taut-ai", version = "0.1.0" }
```

## Modules

- **`TautAi.Guard`** (`level L3`, `realm shared`, `uses {}`, 100% bare Z3 `Proved`, `0` `ProvedModulo`):
  - Split-channel approval & budget guardrail machine: `ModelProposalMsg` vs. `HumanApprovalMsg` (bound to exact `(proposal_id, arg_hash, max_cost_cents, policy_revision)`) vs. `ToolResultMsg`.
  - **Z3-proved invariants:**
    - `ModelProposalMsg` can NEVER directly transition a `Mutating` or `HighRisk` tool into `Executing` without a matching `HumanApprovalMsg`.
    - Spending cap invariant `0 <= spent_cents <= budget_cap_cents` (and `spent_cents + reserved_cents <= budget_cap_cents`) strictly preserved on every transition; proposals exceeding remaining budget are refused with `BudgetExceeded`.
    - Step cap invariant `0 <= steps_taken <= max_steps` strictly preserved on every transition.
    - Mandatory `Std.Ui.OpKey.OpKey` on every `ExecuteMutating` command.
- **`TautAi.Permit`** (`level L3`, `realm shared`, `uses {}`, 100% bare Z3 `Proved`, `0` `ProvedModulo`):
  - Truly opaque `Proposed` / `ProposedAction` wrappers for untrusted model outputs and truly opaque `Authorized` / `AuthorizedAction` execution permits (all omit `@derive(Schema)` -> **zero wire decoder**, statically rejecting `<Type>.schema` with `SchemaForbiddenType`, and statically preventing external construction or field swapping).
  - Audited `authorize(proposed, ctx)` and `authorize_action(proposed, expected_tool_name, expected_args_json, expected_arg_hash, ctx)` check principal, tenant isolation, payload/`arg_hash` binding, destination allowlist, and the **lethal-trifecta rule** (`has_private_data && has_untrusted_input => external_egress_denied`).
- **`TautAi.Model`** (`level L1`, `realm server`):
  - `Prompt` / `Message` / `PromptPart` constructors statically excluding `Secret(a)` (zero `Secret` constructors).
  - Capability-scoped `LanguageModel` (`complete`, `tool_call`), deterministic zero-token `SimLanguageModel` / `SimMalformedJsonModel` / `SimTimeoutModel` + `eval_sim_script`, and zero-SDK OpenAI / Anthropic / Google HTTP request builders over `Std.Http`.
- **`runtime/taut_ai.mjs` + `runtime/taut_ai.d.ts`**:
  - Zero-dependency ESM runtime providing canonical JSON + SHA-256 `arg_hash`, runtime `assertNoSecrets`, deterministic `createSimLanguageModel` replay, and Fetch provider adapters.

## Verification

```sh
tautc fmt --check packages/taut-ai
tautc verify --ci --no-cache packages/taut-ai
```
