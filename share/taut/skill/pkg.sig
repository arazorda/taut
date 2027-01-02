# Taut Official Packages Public Signature Grep Index (auto-generated)
# Format: [<pkg>] <id> :: <signature>

[taut-ai] TautAi.Guard.ApprovalDecision :: pub type ApprovalDecision = | Approved | Denied
[taut-ai] TautAi.Guard.GuardCmd :: pub type GuardCmd = | RequestHumanApproval(PendingProposal) | ExecuteReadOnly { proposal_id: Text, tool_name: Text, arg_hash: Text } | ExecuteMutating { proposal_id: Text, tool_name: Text, arg_hash: Text, op_key: Std....
[taut-ai] TautAi.Guard.GuardPhase :: pub type GuardPhase = | Idle | AwaitingApproval(PendingProposal) | Executing(PendingProposal) | Refused(RefusalReason) | Completed
[taut-ai] TautAi.Guard.GuardState :: pub struct GuardState { install_id: Text, next_op_seq: Int, budget_cap_cents: Int, spent_cents: Int, reserved_cents: Int, max_steps: Int, steps_taken: Int, policy_revision: Int, phase: GuardPhase, last_refusal: Refusa...
[taut-ai] TautAi.Guard.HumanApprovalMsg :: pub struct HumanApprovalMsg { proposal_id: Text, arg_hash: Text, max_cost_cents: Int, policy_revision: Int, approver_id: Text, decision: ApprovalDecision, }
[taut-ai] TautAi.Guard.ModelProposalMsg :: pub struct ModelProposalMsg { proposal_id: Text, tool_name: Text, tool_kind: ToolKind, arg_hash: Text, estimated_cost_cents: Int, policy_revision: Int, }
[taut-ai] TautAi.Guard.PendingProposal :: pub struct PendingProposal { proposal_id: Text, tool_name: Text, tool_kind: ToolKind, arg_hash: Text, estimated_cost_cents: Int, policy_revision: Int, op_key: Std.Ui.OpKey.OpKey, }
[taut-ai] TautAi.Guard.RefusalReason :: pub type RefusalReason = | NoneRefused | BudgetExceeded | StepCapExceeded | PolicyRevisionMismatch | ApprovalMismatch | ApprovalDenied | InvalidTransition | CostOverrun
[taut-ai] TautAi.Guard.ToolKind :: pub type ToolKind = | ReadOnly | Mutating | HighRisk
[taut-ai] TautAi.Guard.ToolResultMsg :: pub struct ToolResultMsg { proposal_id: Text, arg_hash: Text, actual_cost_cents: Int, succeeded: Bool, }
[taut-ai] TautAi.Guard.can_accept_proposal :: pub export fn can_accept_proposal(state: GuardState) -> Bool uses {}
[taut-ai] TautAi.Guard.cmd_has_valid_op_key :: pub export fn cmd_has_valid_op_key(cmd: GuardCmd) -> Bool uses {}
[taut-ai] TautAi.Guard.complete_session :: pub export fn complete_session(state: GuardState) -> GuardState uses {}
[taut-ai] TautAi.Guard.init :: pub export fn init(install_id: Text, budget_cap_cents: Int, max_steps: Int, policy_revision: Int) -> GuardState uses {}
[taut-ai] TautAi.Guard.is_awaiting_approval :: pub export fn is_awaiting_approval(state: GuardState) -> Bool uses {}
[taut-ai] TautAi.Guard.is_execute_mutating_cmd :: pub export fn is_execute_mutating_cmd(cmd: GuardCmd) -> Bool uses {}
[taut-ai] TautAi.Guard.is_executing :: pub export fn is_executing(state: GuardState) -> Bool uses {}
[taut-ai] TautAi.Guard.is_refused :: pub export fn is_refused(state: GuardState) -> Bool uses {}
[taut-ai] TautAi.Guard.on_human_approval :: pub export fn on_human_approval(state: GuardState, msg: HumanApprovalMsg) -> (GuardState, Array(GuardCmd)) uses {}
[taut-ai] TautAi.Guard.on_model_proposal :: pub export fn on_model_proposal(state: GuardState, msg: ModelProposalMsg) -> (GuardState, Array(GuardCmd)) uses {}
[taut-ai] TautAi.Guard.on_tool_result :: pub export fn on_tool_result(state: GuardState, msg: ToolResultMsg) -> (GuardState, Array(GuardCmd)) uses {}
[taut-ai] TautAi.Guard.remaining_budget_cents :: pub export fn remaining_budget_cents(state: GuardState) -> Int uses {}
[taut-ai] TautAi.Guard.remaining_steps :: pub export fn remaining_steps(state: GuardState) -> Int uses {}
[taut-ai] TautAi.Guard.requires_approval :: pub export fn requires_approval(kind: ToolKind) -> Bool uses {}
[taut-ai] TautAi.Model.AnthropicMessageWire :: pub struct AnthropicMessageWire { role: Text, content: Text, }
[taut-ai] TautAi.Model.AnthropicRequestWire :: pub struct AnthropicRequestWire { model: Text, max_tokens: Int, system: Text, messages: Array(AnthropicMessageWire), }
[taut-ai] TautAi.Model.CompletionResult :: pub struct CompletionResult { model_id: Text, text: Text, input_tokens: Int, output_tokens: Int, cost_cents: Int, }
[taut-ai] TautAi.Model.GoogleContentWire :: pub struct GoogleContentWire { role: Text, parts: Array(GooglePartWire), }
[taut-ai] TautAi.Model.GooglePartWire :: pub struct GooglePartWire { text: Text, }
[taut-ai] TautAi.Model.GoogleRequestWire :: pub struct GoogleRequestWire { contents: Array(GoogleContentWire), }
[taut-ai] TautAi.Model.LanguageModel :: pub cap LanguageModel in realm server
[taut-ai] TautAi.Model.Message :: pub struct Message { role: Role, parts: Array(PromptPart), }
[taut-ai] TautAi.Model.ModelError :: pub type ModelError = | Transport(Text) | Timeout | RateLimited(Int) | MalformedJson(Text) | SchemaMismatch(Text) | ProviderStatus { code: Int, message: Text } | ScriptExhausted
[taut-ai] TautAi.Model.OpenAiChatRequestWire :: pub struct OpenAiChatRequestWire { model: Text, max_tokens: Int, messages: Array(OpenAiMessageWire), }
[taut-ai] TautAi.Model.OpenAiMessageWire :: pub struct OpenAiMessageWire { role: Text, content: Text, }
[taut-ai] TautAi.Model.Prompt :: pub struct Prompt { system: Text, messages: Array(Message), tools: Array(ToolSpec), max_tokens: Int, temperature_millis: Int, }
[taut-ai] TautAi.Model.PromptPart :: pub type PromptPart = | PlainText(Text) | ToolCallRef { call_id: Text, tool_name: Text, args_json: Text } | ToolOutput { call_id: Text, tool_name: Text, content: Text }
[taut-ai] TautAi.Model.ProviderConfig :: pub struct ProviderConfig { kind: ProviderKind, endpoint_url: Text, model: Text, timeout_ms: Int, }
[taut-ai] TautAi.Model.ProviderKind :: pub type ProviderKind = | OpenAI | Anthropic | Google
[taut-ai] TautAi.Model.Role :: pub type Role = | System | User | Assistant | Tool
[taut-ai] TautAi.Model.SimLanguageModel :: pub layer SimLanguageModel provides { LanguageModel } = provide { LanguageModel: { complete: sim_default_complete, tool_call: sim_default_tool_call } }
[taut-ai] TautAi.Model.SimMalformedJsonModel :: pub layer SimMalformedJsonModel provides { LanguageModel } = provide { LanguageModel: { complete: sim_malformed_complete, tool_call: sim_malformed_tool_call } }
[taut-ai] TautAi.Model.SimScriptStep :: pub type SimScriptStep = | ReplyText { text: Text, cost_cents: Int } | ReplyToolCall(ToolCallProposal) | InjectPromptAttack { fake_approval_json: Text, tool_name: Text, args_json: Text, arg_hash: Text, estimated_cost_...
[taut-ai] TautAi.Model.SimTimeoutModel :: pub layer SimTimeoutModel provides { LanguageModel } = provide { LanguageModel: { complete: sim_timeout_complete, tool_call: sim_timeout_tool_call } }
[taut-ai] TautAi.Model.ToolCallProposal :: pub struct ToolCallProposal { proposal_id: Text, tool_name: Text, args_json: Text, arg_hash: Text, estimated_cost_cents: Int, }
[taut-ai] TautAi.Model.ToolCallResult :: pub type ToolCallResult = | FinalText(CompletionResult) | ProposedTool(ToolCallProposal)
[taut-ai] TautAi.Model.ToolSpec :: pub struct ToolSpec { name: Text, description: Text, input_schema_json: Text, tool_kind: TautAi.Guard.ToolKind, }
[taut-ai] TautAi.Model.append_message :: pub export fn append_message(prompt: Prompt, msg: Message) -> Prompt
[taut-ai] TautAi.Model.assistant_message :: pub export fn assistant_message(text: Text) -> Message
[taut-ai] TautAi.Model.build_anthropic_request_json :: pub export fn build_anthropic_request_json(model: Text, prompt: Prompt) -> Text
[taut-ai] TautAi.Model.build_google_request_json :: pub export fn build_google_request_json(prompt: Prompt) -> Text
[taut-ai] TautAi.Model.build_openai_request_json :: pub export fn build_openai_request_json(model: Text, prompt: Prompt) -> Text
[taut-ai] TautAi.Model.build_provider_request_json :: pub export fn build_provider_request_json(cfg: ProviderConfig, prompt: Prompt) -> Text
[taut-ai] TautAi.Model.complete :: pub fn complete(prompt: Prompt) -> Outcome(CompletionResult, ModelError) uses { LanguageModel, Async }
[taut-ai] TautAi.Model.eval_sim_script :: pub export fn eval_sim_script(script: Array(SimScriptStep), step_index: Int) -> Outcome(ToolCallResult, ModelError)
[taut-ai] TautAi.Model.invoke_provider_http :: pub fn invoke_provider_http(cfg: ProviderConfig, api_key: Secret(Text), prompt: Prompt) -> Outcome(Std.Http.HttpResponse, ModelError) uses { Std.Http.HttpClient, Async }
[taut-ai] TautAi.Model.make_prompt :: pub export fn make_prompt(system: Text, messages: Array(Message), tools: Array(ToolSpec), max_tokens: Int) -> Prompt
[taut-ai] TautAi.Model.system_message :: pub export fn system_message(text: Text) -> Message
[taut-ai] TautAi.Model.text_part :: pub export fn text_part(text: Text) -> PromptPart
[taut-ai] TautAi.Model.tool_call :: pub fn tool_call(prompt: Prompt) -> Outcome(ToolCallResult, ModelError) uses { LanguageModel, Async }
[taut-ai] TautAi.Model.tool_message :: pub export fn tool_message(call_id: Text, tool_name: Text, content: Text) -> Message
[taut-ai] TautAi.Model.user_message :: pub export fn user_message(text: Text) -> Message
[taut-ai] TautAi.Permit.Authorized :: pub opaque type Authorized = AuthorizedInner
[taut-ai] TautAi.Permit.AuthorizedAction :: pub opaque type AuthorizedAction = AuthorizedActionInner
[taut-ai] TautAi.Permit.EgressDestination :: pub type EgressDestination = | Internal | AllowlistedExternal(Text) | UnlistedExternal(Text)
[taut-ai] TautAi.Permit.PermitMeta :: pub struct PermitMeta { principal_id: Text, tenant_id: Text, arg_hash: Text, }
[taut-ai] TautAi.Permit.PermitSeal :: pub opaque type PermitSeal = PermitMeta
[taut-ai] TautAi.Permit.PolicyContext :: pub struct PolicyContext { principal_id: Text, tenant_id: Text, resource_tenant_id: Text, has_private_data: Bool, has_untrusted_input: Bool, destination: EgressDestination, destination_allowlisted: Bool, }
[taut-ai] TautAi.Permit.PolicyDenial :: pub error PolicyDenial = | EmptyPrincipal | EmptyTenant | TenantMismatch | DestinationNotAllowlisted | LethalTrifectaBlocked | ArgHashMismatch
[taut-ai] TautAi.Permit.PolicyVerdict :: pub type PolicyVerdict = | Allowed | Denied(PolicyDenial)
[taut-ai] TautAi.Permit.ProposalMeta :: pub struct ProposalMeta { source_model: Text, arg_hash: Text, has_untrusted_input: Bool, }
[taut-ai] TautAi.Permit.ProposalSeal :: pub opaque type ProposalSeal = ProposalMeta
[taut-ai] TautAi.Permit.Proposed :: pub opaque type Proposed = ProposedInner
[taut-ai] TautAi.Permit.ProposedAction :: pub opaque type ProposedAction = ProposedActionInner
[taut-ai] TautAi.Permit.action_args_json :: pub export fn action_args_json(action: AuthorizedAction) -> Text uses {}
[taut-ai] TautAi.Permit.action_meta :: pub export fn action_meta(action: AuthorizedAction) -> PermitMeta uses {}
[taut-ai] TautAi.Permit.action_tool_name :: pub export fn action_tool_name(action: AuthorizedAction) -> Text uses {}
[taut-ai] TautAi.Permit.authorize :: pub export fn authorize(proposed: Proposed, ctx: PolicyContext) -> Authorized fails PolicyDenial uses {}
[taut-ai] TautAi.Permit.authorize_action :: pub export fn authorize_action(proposed: ProposedAction, expected_tool_name: Text, expected_args_json: Text, expected_arg_hash: Text, ctx: PolicyContext) -> AuthorizedAction fails PolicyDenial uses {}
[taut-ai] TautAi.Permit.authorized_meta :: pub export fn authorized_meta(permit: Authorized) -> PermitMeta uses {}
[taut-ai] TautAi.Permit.evaluate_policy :: pub export fn evaluate_policy(ctx: PolicyContext) -> PolicyVerdict uses {}
[taut-ai] TautAi.Permit.evaluate_proposal_policy :: pub export fn evaluate_proposal_policy(meta: ProposalMeta, ctx: PolicyContext) -> PolicyVerdict uses {}
[taut-ai] TautAi.Permit.extract_authorized :: pub export fn extract_authorized(permit: Authorized) -> Text uses {}
[taut-ai] TautAi.Permit.fn :: pub spec fn proposal_seal_meta_raw(
[taut-ai] TautAi.Permit.fn :: pub spec fn permit_seal_meta_raw(
[taut-ai] TautAi.Permit.fn :: pub spec fn proposed_inner_raw(
[taut-ai] TautAi.Permit.fn :: pub spec fn authorized_inner_raw(
[taut-ai] TautAi.Permit.fn :: pub spec fn proposed_meta_raw(
[taut-ai] TautAi.Permit.fn :: pub spec fn proposed_value_raw(
[taut-ai] TautAi.Permit.fn :: pub spec fn authorized_meta_raw(
[taut-ai] TautAi.Permit.fn :: pub spec fn authorized_value_raw(
[taut-ai] TautAi.Permit.fn :: pub spec fn proposed_action_inner_raw(
[taut-ai] TautAi.Permit.fn :: pub spec fn action_inner_raw(
[taut-ai] TautAi.Permit.is_destination_allowed :: pub export fn is_destination_allowed(dest: EgressDestination, allowlisted: Bool) -> Bool uses {}
[taut-ai] TautAi.Permit.is_external_egress :: pub export fn is_external_egress(dest: EgressDestination) -> Bool uses {}
[taut-ai] TautAi.Permit.is_lethal_trifecta :: pub export fn is_lethal_trifecta(has_private_data: Bool, has_untrusted_input: Bool, dest: EgressDestination) -> Bool uses {}
[taut-ai] TautAi.Permit.propose :: pub export fn propose(value: Text, source_model: Text, arg_hash: Text, has_untrusted_input: Bool) -> Proposed uses {}
[taut-ai] TautAi.Permit.propose_action :: pub export fn propose_action(tool_name: Text, args_json: Text, source_model: Text, arg_hash: Text, has_untrusted_input: Bool) -> ProposedAction uses {}
[taut-ai] TautAi.Permit.proposed_meta :: pub export fn proposed_meta(proposed: Proposed) -> ProposalMeta uses {}
[taut-ai] TautAi.Permit.verify_action_binding :: pub export fn verify_action_binding(action: AuthorizedAction, tool_name: Text, args_json: Text, arg_hash: Text) -> Bool uses {}
[taut-cli] TautCli.Help.format_error :: pub fn format_error(_ err: TautCli.Spec.CliError) -> Text
[taut-cli] TautCli.Help.format_help :: pub fn format_help(_ spec: TautCli.Spec.CliSpec) -> Text
[taut-cli] TautCli.Help.format_subcommand_help :: pub fn format_subcommand_help(spec: TautCli.Spec.CliSpec, sub: TautCli.Spec.SubcommandDef) -> Text
[taut-cli] TautCli.Parse.ParsedCli :: pub struct ParsedCli { command: Text, subcommand: Core.Option.Option(Text), flags: Array(ParsedFlag), positionals: Array(Text), }
[taut-cli] TautCli.Parse.ParsedFlag :: pub struct ParsedFlag { name: Text, value: TautCli.Spec.FlagValue, }
[taut-cli] TautCli.Parse.edit_distance :: pub fn edit_distance(a: Text, b: Text) -> Int
[taut-cli] TautCli.Parse.exit_code_for_parse :: pub fn exit_code_for_parse(_ res: Outcome(ParsedCli, TautCli.Spec.CliError)) -> Int
[taut-cli] TautCli.Parse.get_bool :: pub fn get_bool(parsed: ParsedCli, name: Text) -> Core.Option.Option(Bool)
[taut-cli] TautCli.Parse.get_int :: pub fn get_int(parsed: ParsedCli, name: Text) -> Core.Option.Option(Int)
[taut-cli] TautCli.Parse.get_positional :: pub fn get_positional(parsed: ParsedCli, index: Int) -> Core.Option.Option(Text)
[taut-cli] TautCli.Parse.get_text :: pub fn get_text(parsed: ParsedCli, name: Text) -> Core.Option.Option(Text)
[taut-cli] TautCli.Parse.parse :: pub fn parse(spec: TautCli.Spec.CliSpec, argv: Array(Text)) -> Outcome(ParsedCli, TautCli.Spec.CliError)
[taut-cli] TautCli.Parse.suggest_closest :: pub fn suggest_closest(needle: Text, candidates: Array(Text), prefix: Text) -> Core.Option.Option(Text)
[taut-cli] TautCli.Spec.ArgDef :: pub struct ArgDef { name: Text, required: Bool, variadic: Bool, description: Text, }
[taut-cli] TautCli.Spec.CliError :: pub error CliError = | HelpRequested { command: Text, text: Text } | VersionRequested { text: Text } | UnknownFlag { flag: Text, suggestion: Core.Option.Option(Text) } | UnknownSubcommand { name: Text, suggestion: Cor...
[taut-cli] TautCli.Spec.CliSpec :: pub struct CliSpec { name: Text, version: Text, summary: Text, flags: Array(FlagDef), args: Array(ArgDef), subcommands: Array(SubcommandDef), }
[taut-cli] TautCli.Spec.ExitCode :: pub type ExitCode = | OkExit | RuntimeErrorExit | UsageErrorExit
[taut-cli] TautCli.Spec.FlagDef :: pub struct FlagDef { long_name: Text, short_name: Core.Option.Option(Text), kind: FlagKind, required: Bool, default_value: Core.Option.Option(FlagValue), value_name: Text, description: Text, }
[taut-cli] TautCli.Spec.FlagKind :: pub type FlagKind = | BoolFlag | TextFlag | IntFlag
[taut-cli] TautCli.Spec.FlagValue :: pub type FlagValue = | BoolVal(Bool) | TextVal(Text) | IntVal(Int)
[taut-cli] TautCli.Spec.SubcommandDef :: pub struct SubcommandDef { name: Text, summary: Text, flags: Array(FlagDef), args: Array(ArgDef), }
[taut-cli] TautCli.Spec.arg_def :: pub fn arg_def(name: Text, required: Bool, variadic: Bool, description: Text) -> ArgDef
[taut-cli] TautCli.Spec.bool_flag :: pub fn bool_flag(long_name: Text, short_name: Core.Option.Option(Text), description: Text) -> FlagDef
[taut-cli] TautCli.Spec.cli_spec :: pub fn cli_spec(name: Text, version: Text, summary: Text, flags: Array(FlagDef), args: Array(ArgDef), subcommands: Array(SubcommandDef)) -> CliSpec
[taut-cli] TautCli.Spec.exit_code_for_error :: pub fn exit_code_for_error(_ err: CliError) -> ExitCode
[taut-cli] TautCli.Spec.exit_code_for_error_int :: pub fn exit_code_for_error_int(_ err: CliError) -> Int
[taut-cli] TautCli.Spec.exit_code_int :: pub fn exit_code_int(_ code: ExitCode) -> Int
[taut-cli] TautCli.Spec.int_flag :: pub fn int_flag(long_name: Text, short_name: Core.Option.Option(Text), required: Bool, default_value: Core.Option.Option(Int), value_name: Text, description: Text) -> FlagDef
[taut-cli] TautCli.Spec.runtime_error_exit_code :: pub fn runtime_error_exit_code() -> Int
[taut-cli] TautCli.Spec.subcommand :: pub fn subcommand(name: Text, summary: Text, flags: Array(FlagDef), args: Array(ArgDef)) -> SubcommandDef
[taut-cli] TautCli.Spec.text_flag :: pub fn text_flag(long_name: Text, short_name: Core.Option.Option(Text), required: Bool, default_value: Core.Option.Option(Text), value_name: Text, description: Text) -> FlagDef
[taut-cron] TautCron.Clause.CronClause :: pub struct CronClause { lo: Int, hi: Int, step: Int, }
[taut-cron] TautCron.Clause.CronError :: pub error CronError = | EmptyExpression | WrongFieldCount | EmptyField | InvalidCharacter | NumberOutOfRange | InvalidRange | InvalidStep | InvalidList
[taut-cron] TautCron.Clause.ParsedItem :: pub struct ParsedItem { err_code: Int, first: CronClause, has_second: Bool, second: CronClause, }
[taut-cron] TautCron.Clause.apply_clause :: pub fn apply_clause(allowed: Array(Bool), c: CronClause) -> Array(Bool)
[taut-cron] TautCron.Clause.clause_matches :: pub fn clause_matches(c: CronClause, v: Int) -> Bool
[taut-cron] TautCron.Clause.code_to_cron_error :: pub fn code_to_cron_error(_ code: Int) -> CronError
[taut-cron] TautCron.Clause.default_clause :: pub fn default_clause() -> CronClause
[taut-cron] TautCron.Clause.empty_allowed :: pub fn empty_allowed() -> Array(Bool)
[taut-cron] TautCron.Clause.parse_item_clauses :: pub fn parse_item_clauses(item: Array(Int), min_val: Int, max_val: Int, allow_dow7: Bool) -> ParsedItem
[taut-cron] TautCron.Clause.split_on_char :: pub fn split_on_char(xs: Array(Int), sep: Int) -> (Array(Array(Int)), Int)
[taut-cron] TautCron.Expr.CronExpr :: pub struct CronExpr { minute: TautCron.Field.CronField, hour: TautCron.Field.CronField, dom: TautCron.Field.CronField, month: TautCron.Field.CronField, dow: TautCron.Field.CronField, }
[taut-cron] TautCron.Expr.day_of_week_utc :: pub fn day_of_week_utc(year: Int, month: Int, day: Int) -> Int
[taut-cron] TautCron.Expr.matches :: pub fn matches(expr: CronExpr, minute: Int, hour: Int, dom: Int, month: Int, dow: Int) -> Bool
[taut-cron] TautCron.Expr.next_tick_epoch_ms :: pub fn next_tick_epoch_ms(expr: CronExpr, after_ms: Int, max_scan_minutes: Int) -> Core.Option.Option(Int)
[taut-cron] TautCron.Expr.parse_scalars :: pub fn parse_scalars(cps: Array(Int)) -> Outcome(CronExpr, TautCron.Clause.CronError)
[taut-cron] TautCron.Field.CronField :: pub struct CronField { min_val: Int, max_val: Int, is_wildcard: Bool, allowed: Array(Bool), }
[taut-cron] TautCron.Field.field_matches :: pub fn field_matches(f: CronField, v: Int) -> Bool
[taut-cron] TautCron.Field.parse_field_scalars :: pub fn parse_field_scalars(field_cps: Array(Int), min_val: Int, max_val: Int, allow_dow7: Bool) -> Outcome(CronField, TautCron.Clause.CronError)
[taut-cron] TautCron.Lease.CronLease :: pub struct CronLease { job_id: Text, holder_id: Text, fencing_token: Int, expires_at_ms: Int, last_fired_tick_ms: Int, }
[taut-cron] TautCron.Lease.LeaseAcquireOutcome :: pub type LeaseAcquireOutcome = | Acquired { lease: CronLease, token: Int } | HeldByOther { lease: CronLease, current_holder: Text }
[taut-cron] TautCron.Lease.LeaseRenewOutcome :: pub type LeaseRenewOutcome = | Renewed { lease: CronLease } | LeaseLost { lease: CronLease }
[taut-cron] TautCron.Lease.TickClaimOutcome :: pub type TickClaimOutcome = | Claimed { lease: CronLease, token: Int, tick_ms: Int } | AlreadyFired { lease: CronLease } | NotLeader { lease: CronLease }
[taut-cron] TautCron.Lease.acquire_lease :: pub fn acquire_lease(lease: CronLease, node_id: Text, now_ms: Int, ttl_ms: Int) -> LeaseAcquireOutcome
[taut-cron] TautCron.Lease.empty_lease :: pub fn empty_lease(job_id: Text) -> CronLease
[taut-cron] TautCron.Lease.is_lease_holder :: pub fn is_lease_holder(lease: CronLease, node_id: Text, now_ms: Int) -> Bool
[taut-cron] TautCron.Lease.mutual_exclusion_holds :: pub fn mutual_exclusion_holds(lease: CronLease, node_a: Text, node_b: Text, now_ms: Int) -> Bool
[taut-cron] TautCron.Lease.release_lease :: pub fn release_lease(lease: CronLease, node_id: Text, token: Int) -> CronLease
[taut-cron] TautCron.Lease.renew_lease :: pub fn renew_lease(lease: CronLease, node_id: Text, token: Int, now_ms: Int, ttl_ms: Int) -> LeaseRenewOutcome
[taut-cron] TautCron.Lease.try_claim_tick :: pub fn try_claim_tick(lease: CronLease, node_id: Text, token: Int, tick_ms: Int, now_ms: Int) -> TickClaimOutcome
[taut-cron] TautCron.Parse.matches :: pub fn matches(expr: TautCron.Expr.CronExpr, minute: Int, hour: Int, dom: Int, month: Int, dow: Int) -> Bool
[taut-cron] TautCron.Parse.next_tick_epoch_ms :: pub fn next_tick_epoch_ms(expr: TautCron.Expr.CronExpr, after_ms: Int, max_scan_minutes: Int) -> Core.Option.Option(Int)
[taut-cron] TautCron.Parse.parse :: pub fn parse(spec: Text) -> Outcome(TautCron.Expr.CronExpr, TautCron.Clause.CronError)
[taut-cron] TautCron.Runner.FiredTick :: pub struct FiredTick { node_id: Text, job_id: Text, tick_ms: Int, fencing_token: Int, }
[taut-cron] TautCron.Runner.InMemoryLeaseStore :: pub layer InMemoryLeaseStore(scope: Scope(r)) provides { LeaseStore } =
[taut-cron] TautCron.Runner.LeaseStore :: pub cap LeaseStore in realm shared
[taut-cron] TautCron.Runner.RunnerConfig :: pub struct RunnerConfig { job_id: Text, node_id: Text, lease_ttl_ms: Int, poll_interval_ms: Int, max_scan_minutes: Int, }
[taut-cron] TautCron.Runner.run_node_until :: pub fn run_node_until(cfg: RunnerConfig, expr: TautCron.Expr.CronExpr, until_ms: Int, max_steps: Int, on_fire: fn(FiredTick) -> Unit uses { Async }) -> Unit uses { Std.Clock.Clock, LeaseStore, Async }
[taut-cron] TautCron.Runner.try_execute_due_tick :: pub fn try_execute_due_tick(cfg: RunnerConfig, scheduled_tick_ms: Int, now_ms: Int, current_token: Int) -> (Int, Core.Option.Option(FiredTick)) uses { LeaseStore }
[taut-dts-gen] TautDts.Abi.IntMode :: pub type IntMode = | Int53Number | ExactBigInt
[taut-dts-gen] TautDts.Abi.PrimitiveKind :: pub type PrimitiveKind = | TInt | TBigInt | TFloat64 | TBool | TText | TBytes | TUnit | TNever
[taut-dts-gen] TautDts.Abi.VariantShape :: pub type VariantShape = | UnitVariant | SingleTuple | MultiTuple | RecordVariant
[taut-dts-gen] TautDts.Abi.escape_variant_field :: pub fn escape_variant_field(name: Text) -> Text
[taut-dts-gen] TautDts.Abi.map_primitive_ts :: pub fn map_primitive_ts(prim: PrimitiveKind, int_mode: IntMode) -> Text
[taut-dts-gen] TautDts.Abi.needs_param_escape :: pub fn needs_param_escape(name: Text) -> Bool
[taut-dts-gen] TautDts.Abi.wraps_in_promise :: pub fn wraps_in_promise(has_async: Bool) -> Bool
[taut-edge] Edge.Cache.CacheTagPlan :: pub struct CacheTagPlan { tags: Array(Text), max_tags: Int, }
[taut-edge] Edge.Cache.EarlyHint :: pub struct EarlyHint { href: Text, rel: HintRel, as_kind: Text, crossorigin: Bool, }
[taut-edge] Edge.Cache.EarlyHintsPlan :: pub struct EarlyHintsPlan { status_code: Int, hints: Array(EarlyHint), }
[taut-edge] Edge.Cache.HintRel :: pub type HintRel = | Preload | ModulePreload | Preconnect
[taut-edge] Edge.Cache.SpeculationDecision :: pub type SpeculationDecision = | Denied | Allowed { eagerness: Text, urls: Array(Text) }
[taut-edge] Edge.Cache.SpeculationPolicy :: pub struct SpeculationPolicy { has_write: Bool, has_non_idempotent: Bool, opt_in: Bool, prerendering: Bool, }
[taut-edge] Edge.Cache.add_cache_tag :: pub fn add_cache_tag(_ plan: CacheTagPlan, tag: Text) -> CacheTagPlan
[taut-edge] Edge.Cache.add_early_hint :: pub fn add_early_hint(_ plan: EarlyHintsPlan, hint: EarlyHint) -> EarlyHintsPlan
[taut-edge] Edge.Cache.build_speculation_rules :: pub fn build_speculation_rules(policy: SpeculationPolicy, urls: Array(Text), eagerness: Text) -> SpeculationDecision
[taut-edge] Edge.Cache.cache_tag_count :: pub fn cache_tag_count(_ plan: CacheTagPlan) -> Int
[taut-edge] Edge.Cache.can_speculate :: pub fn can_speculate(_ policy: SpeculationPolicy) -> Bool
[taut-edge] Edge.Cache.early_hint :: pub fn early_hint(href: Text, rel: HintRel, as_kind: Text, crossorigin: Bool) -> EarlyHint
[taut-edge] Edge.Cache.empty_cache_tags :: pub fn empty_cache_tags(max_tags: Int) -> CacheTagPlan
[taut-edge] Edge.Cache.empty_early_hints :: pub fn empty_early_hints() -> EarlyHintsPlan
[taut-edge] Edge.Cache.hint_rel_token :: pub fn hint_rel_token(_ rel: HintRel) -> Text
[taut-edge] Edge.Cache.is_speculation_allowed :: pub fn is_speculation_allowed(_ decision: SpeculationDecision) -> Bool
[taut-edge] Edge.Cache.should_send_early_hints :: pub fn should_send_early_hints(_ plan: EarlyHintsPlan) -> Bool
[taut-edge] Edge.Causal.CommittedPos :: pub struct CommittedPos { source_id: Text, restart_epoch: Int, seq: Int, }
[taut-edge] Edge.Causal.ReadOutcome :: pub type ReadOutcome(a) = | Fresh(a) | Unavailable | TimedOut
[taut-edge] Edge.Causal.ReadStatus :: pub type ReadStatus = | FreshStatus | UnavailableStatus | TimedOutStatus
[taut-edge] Edge.Causal.advance_pos :: pub fn advance_pos(_ pos: CommittedPos, next_seq: Int) -> CommittedPos
[taut-edge] Edge.Causal.committed_pos :: pub fn committed_pos(source_id: Text, restart_epoch: Int, seq: Int) -> CommittedPos
[taut-edge] Edge.Causal.is_fresh :: pub fn is_fresh(_ res: ReadOutcome(a)) -> Bool
[taut-edge] Edge.Causal.is_same_lineage :: pub fn is_same_lineage(_ a: CommittedPos, _ b: CommittedPos) -> Bool
[taut-edge] Edge.Causal.is_timed_out :: pub fn is_timed_out(_ res: ReadOutcome(a)) -> Bool
[taut-edge] Edge.Causal.resolve_read :: pub fn resolve_read(observed: CommittedPos, required: CommittedPos, value: a, elapsed_ms: Int, deadline_ms: Int) -> ReadOutcome(a)
[taut-edge] Edge.Causal.resolve_status :: pub fn resolve_status(observed: CommittedPos, required: CommittedPos, elapsed_ms: Int, deadline_ms: Int) -> ReadStatus
[taut-edge] Edge.Causal.satisfies_pos :: pub fn satisfies_pos(observed: CommittedPos, required: CommittedPos) -> Bool
[taut-errors] TautErrors.Policy.ExitCauseKind :: pub type ExitCauseKind = | Succeeded | ExpectedFail | InterruptedCaller | InterruptedDeadline | Defect
[taut-errors] TautErrors.Policy.QueueDecision :: pub type QueueDecision = | Enqueued(Int) | DroppedFull(Int)
[taut-errors] TautErrors.Policy.ReportDisposition :: pub type ReportDisposition = | SkipSucceeded | RecordTelemetryOnly | ReportErrorEvent
[taut-errors] TautErrors.Policy.ReporterConfig :: pub struct ReporterConfig { max_queue_size: Int, max_frames: Int, max_breadcrumbs: Int, timeout_ms: Int, redact_secrets: Bool, server_only_sourcemaps: Bool, }
[taut-errors] TautErrors.Policy.classify_exit_cause :: pub fn classify_exit_cause(kind: ExitCauseKind) -> ReportDisposition
[taut-errors] TautErrors.Policy.decide_enqueue :: pub fn decide_enqueue(cfg: ReporterConfig, queued: Int) -> QueueDecision
[taut-errors] TautErrors.Policy.default_config :: pub fn default_config() -> ReporterConfig
[taut-errors] TautErrors.Policy.is_sensitive_header :: pub fn is_sensitive_header(header_lower: Text) -> Bool
[taut-errors] TautErrors.Policy.reporter_failure_fails_business_request :: pub fn reporter_failure_fails_business_request(is_queue_full: Bool, is_network_down: Bool) -> Bool
[taut-errors] TautErrors.Policy.vlq_from_unsigned :: pub fn vlq_from_unsigned(raw: Int) -> Int
[taut-intl] TautIntl.Browser.time_zone :: pub fn time_zone() -> Text uses { Host }
[taut-intl] TautIntl.Intl.CollatorSensitivity :: pub type CollatorSensitivity = | Base | Accent | Case | Variant
[taut-intl] TautIntl.Intl.CurrencyCode :: pub opaque type CurrencyCode = CurrencyInner
[taut-intl] TautIntl.Intl.DateStyle :: pub type DateStyle = | Full | Long | Medium | Short | None
[taut-intl] TautIntl.Intl.Intl :: pub cap Intl in realm shared
[taut-intl] TautIntl.Intl.IntlError :: pub error IntlError = | InvalidLocale(Text) | InvalidTimeZone(Text) | InvalidCurrency(Text) | FormatError(Text)
[taut-intl] TautIntl.Intl.LiveIntl :: pub layer LiveIntl provides { Intl } = provide
[taut-intl] TautIntl.Intl.Locale :: pub opaque type Locale = LocaleInner
[taut-intl] TautIntl.Intl.NumberStyle :: pub type NumberStyle = | Decimal | Percent | Currency(CurrencyCode)
[taut-intl] TautIntl.Intl.PluralType :: pub type PluralType = | Cardinal | Ordinal
[taut-intl] TautIntl.Intl.RelativeStyle :: pub type RelativeStyle = | Long | Short | Narrow
[taut-intl] TautIntl.Intl.RelativeUnit :: pub type RelativeUnit = | Second | Minute | Hour | Day | Week | Month | Quarter | Year
[taut-intl] TautIntl.Intl.SimIntl :: pub layer SimIntl provides { Intl } = provide
[taut-intl] TautIntl.Intl.TimeStyle :: pub type TimeStyle = | Full | Long | Medium | Short | None
[taut-intl] TautIntl.Intl.TimeZone :: pub opaque type TimeZone = TimeZoneInner
[taut-intl] TautIntl.Intl.currency_code :: pub fn currency_code(_ c: CurrencyCode) -> Text
[taut-intl] TautIntl.Intl.format_currency :: pub fn format_currency(locale: Locale, currency: CurrencyCode, value: Float64) -> Outcome(Text, IntlError) uses { Intl }
[taut-intl] TautIntl.Intl.format_decimal :: pub fn format_decimal(locale: Locale, value: Float64, min_frac: Int, max_frac: Int) -> Outcome(Text, IntlError) uses { Intl }
[taut-intl] TautIntl.Intl.format_percent :: pub fn format_percent(locale: Locale, value: Float64, max_frac: Int) -> Outcome(Text, IntlError) uses { Intl }
[taut-intl] TautIntl.Intl.locale_tag :: pub fn locale_tag(_ loc: Locale) -> Text
[taut-intl] TautIntl.Intl.parse_currency :: pub fn parse_currency(code: Text) -> Outcome(CurrencyCode, IntlError)
[taut-intl] TautIntl.Intl.parse_locale :: pub fn parse_locale(tag: Text) -> Outcome(Locale, IntlError)
[taut-intl] TautIntl.Intl.parse_timezone :: pub fn parse_timezone(iana: Text) -> Outcome(TimeZone, IntlError)
[taut-intl] TautIntl.Intl.timezone_iana :: pub fn timezone_iana(_ tz: TimeZone) -> Text
[taut-intl] TautIntl.Intl.utc_timezone :: pub fn utc_timezone() -> TimeZone
[taut-intl] TautIntl.Locale.PluralCategory :: pub type PluralCategory = | Zero | One | Two | Few | Many | Other
[taut-intl] TautIntl.Locale.is_valid_currency_scalars :: pub fn is_valid_currency_scalars(cps: Array(Int)) -> Bool
[taut-intl] TautIntl.Locale.is_valid_locale_scalars :: pub fn is_valid_locale_scalars(cps: Array(Int)) -> Bool
[taut-intl] TautIntl.Locale.is_valid_timezone_scalars :: pub fn is_valid_timezone_scalars(cps: Array(Int)) -> Bool
[taut-intl] TautIntl.Locale.select_cardinal_plural :: pub fn select_cardinal_plural(lang_family: Int, n: Int) -> PluralCategory
[taut-intl] TautIntl.Locale.select_en_ordinal_plural :: pub fn select_en_ordinal_plural(n: Int) -> PluralCategory
[taut-intl] TautIntl.Show.DayStyle :: pub type DayStyle = | Full | Long | Medium | Short
[taut-intl] TautIntl.Show.Digits :: pub domain Digits = Int in 0..=4
[taut-intl] TautIntl.Show.MonthStyle :: pub type MonthStyle = | LongMonth | ShortMonth
[taut-intl] TautIntl.Show.day :: pub fn day(locale: Text, style: DayStyle, iso: Text) -> Text
[taut-intl] TautIntl.Show.day_at :: pub fn day_at(zone: Text, at: Int) -> Text
[taut-intl] TautIntl.Show.money :: pub fn money(locale: Text, currency: Text, digits: Digits, minor: Int) -> Text
[taut-intl] TautIntl.Show.money_with :: pub fn money_with(locale: Text, symbol: Text, digits: Digits, minor: Int) -> Text
[taut-intl] TautIntl.Show.month :: pub fn month(locale: Text, style: MonthStyle, has_year: Bool, iso: Text) -> Text
[taut-intl] TautIntl.Show.percent :: pub fn percent(locale: Text, part: Int, whole: Int) -> Text
[taut-intl] TautIntl.Show.plural :: pub fn plural(locale: Text, n: Int) -> Text
[taut-intl] TautIntl.Show.time :: pub fn time(locale: Text, zone: Text, at: Int) -> Text
[taut-intl] TautIntl.Show.whole_money :: pub fn whole_money(locale: Text, currency: Text, symbol: Text, digits: Digits, minor: Int) -> Text
[taut-local] Local.Outbox.OutboxEntry :: pub struct OutboxEntry { install_id: Text, payload_json: Text, }
[taut-local] Local.Outbox.OutboxOutcome :: pub type OutboxOutcome = | Applied | Conflict | Evicted
[taut-local] Local.Outbox.OutboxState :: pub struct OutboxState { install_id: Text, ack_seq: Int, next_seq: Int, max_retries: Int, head_attempts: Int, status: OutboxStatus, last_outcome: OutboxOutcome, entries: Array(OutboxEntry), }
[taut-local] Local.Outbox.OutboxStatus :: pub type OutboxStatus = | Idle | Flushing | Backoff | NeedsRecovery
[taut-local] Local.Outbox.ack_through :: pub fn ack_through(_ state: OutboxState, watermark: Int) -> OutboxState
[taut-local] Local.Outbox.backoff_ms :: pub fn backoff_ms(attempt: Int, base_ms: Int, cap_ms: Int) -> Int
[taut-local] Local.Outbox.classify_outcome :: pub fn classify_outcome(storage_evicted: Bool, version_conflict: Bool) -> OutboxOutcome
[taut-local] Local.Outbox.enqueue :: pub fn enqueue(_ state: OutboxState, payload_json: Text) -> (OutboxState, Std.Ui.OpKey.OpKey)
[taut-local] Local.Outbox.init :: pub fn init(install_id: Text, max_retries: Int) -> OutboxState
[taut-local] Local.Outbox.pending_count :: pub fn pending_count(_ state: OutboxState) -> Int
[taut-local] Local.Outbox.record_outcome :: pub fn record_outcome(_ state: OutboxState, outcome_kind: OutboxOutcome) -> OutboxState
[taut-local] Local.Outbox.record_retry :: pub fn record_retry(_ state: OutboxState) -> OutboxState
[taut-local] Local.Sync.ReconcileDecision :: pub type ReconcileDecision = | KeepLocal | AcceptRemote | MergeWithReplay | FullResyncFromServer
[taut-local] Local.Sync.SyncPhase :: pub type SyncPhase = | Idle | Syncing | DegradedMultiTab | RecoveryRequired
[taut-local] Local.Sync.SyncState :: pub struct SyncState { phase: SyncPhase, durability: Std.Ui.Storage.DurabilityTier, local_rev: Int, remote_rev: Int, ack_seq: Int, has_leader_lock: Bool, itp_days_idle: Int, }
[taut-local] Local.Sync.apply_remote_snapshot :: pub fn apply_remote_snapshot(_ state: SyncState, remote_rev: Int, server_ack_seq: Int, remaining_pending: Int) -> SyncState
[taut-local] Local.Sync.claims_unconditional_durability :: pub fn claims_unconditional_durability(_ state: SyncState) -> Bool
[taut-local] Local.Sync.decide_reconcile :: pub fn decide_reconcile(durability: Std.Ui.Storage.DurabilityTier, local_rev: Int, remote_rev: Int, pending_ops: Int) -> ReconcileDecision
[taut-local] Local.Sync.init :: pub fn init() -> SyncState
[taut-local] Local.Sync.is_itp_eviction_risk :: pub fn is_itp_eviction_risk(days_idle: Int, durability: Std.Ui.Storage.DurabilityTier) -> Bool
[taut-local] Local.Sync.on_lock_lost :: pub fn on_lock_lost(_ state: SyncState) -> SyncState
[taut-local] Local.Sync.on_storage_evicted :: pub fn on_storage_evicted(_ state: SyncState, days_idle: Int) -> SyncState
[taut-local] Local.Tabs.TabCoordState :: pub struct TabCoordState { tab_id: Text, role: TabRole, active_peers: Int, bfcache_safe: Bool, }
[taut-local] Local.Tabs.TabEvent :: pub type TabEvent = | LockAcquired | LockReleasedForBfcache | PeerAnnounced | PeerClosed | LockUnavailable
[taut-local] Local.Tabs.TabRole :: pub type TabRole = | Leader | Follower | SoloFallback
[taut-local] Local.Tabs.init :: pub fn init(tab_id: Text) -> TabCoordState
[taut-local] Local.Tabs.is_bfcache_safe :: pub fn is_bfcache_safe(_ state: TabCoordState) -> Bool
[taut-local] Local.Tabs.should_run_sync :: pub fn should_run_sync(_ state: TabCoordState) -> Bool
[taut-local] Local.Tabs.transition :: pub fn transition(_ state: TabCoordState, _ ev: TabEvent) -> TabCoordState
[taut-mcp] TautMcp.Client.JsonRpcEnvelopeWire :: pub struct JsonRpcEnvelopeWire { jsonrpc: Text, id: Text, method: Text, }
[taut-mcp] TautMcp.Client.McpClientConfig :: pub struct McpClientConfig { endpoint_url: Text, timeout_ms: Int, caps: TautMcp.Schema.IngressCaps, }
[taut-mcp] TautMcp.Client.McpClientError :: pub type McpClientError = | Transport(Text) | Timeout | HttpStatus(Int) | ResponseTooLarge | DecodeFailed(Text)
[taut-mcp] TautMcp.Client.build_jsonrpc_request :: pub export fn build_jsonrpc_request(id: Text, method: Text, params_json: Text) -> Text
[taut-mcp] TautMcp.Client.call_tool_typed :: pub fn call_tool_typed(cfg: McpClientConfig, bearer_token: Core.Option.Option(Secret(Text)), request_id: Text, tool_name: Text, args: a, input_schema: Schema(a, rdi, rei), output_schema: Schema(b, rdo, reo)) -> Outcom...
[taut-mcp] TautMcp.Client.default_client_config :: pub export fn default_client_config(endpoint_url: Text) -> McpClientConfig
[taut-mcp] TautMcp.Client.send_jsonrpc_http :: pub fn send_jsonrpc_http(cfg: McpClientConfig, bearer_token: Core.Option.Option(Secret(Text)), id: Text, method: Text, params_json: Text) -> Outcome(Text, McpClientError) uses { Std.Http.HttpClient, Async }
[taut-mcp] TautMcp.Protocol.GuardedDispatchOutcome :: pub type GuardedDispatchOutcome = | ExecuteReadOnlyNow { tool_name: Text, arg_hash: Text, next_state: TautAi.Guard.GuardState } | AwaitingHumanApproval { pending: TautAi.Guard.PendingProposal, next_state: TautAi.Guard...
[taut-mcp] TautMcp.Protocol.JsonRpcErrorCode :: pub type JsonRpcErrorCode = | ParseError | InvalidRequest | MethodNotFound | InvalidParams | InternalError | PayloadTooLarge | ApprovalRequired | PolicyDenied
[taut-mcp] TautMcp.Protocol.McpServerInfo :: pub struct McpServerInfo { name: Text, version: Text, protocol_version: Text, }
[taut-mcp] TautMcp.Protocol.McpToolCallRequest :: pub struct McpToolCallRequest { request_id: Text, proposal_id: Text, tool_name: Text, args_json: Text, arg_hash: Text, policy_revision: Int, }
[taut-mcp] TautMcp.Protocol.McpToolDef :: pub struct McpToolDef { name: Text, description: Text, tool_kind: TautAi.Guard.ToolKind, estimated_cost_cents: Int, input_schema_json: Text, }
[taut-mcp] TautMcp.Protocol.McpTransportKind :: pub type McpTransportKind = | StdioContentLength | StdioJsonl | HttpJsonRpc
[taut-mcp] TautMcp.Protocol.default_server_info :: pub export fn default_server_info(name: Text, version: Text) -> McpServerInfo
[taut-mcp] TautMcp.Protocol.dispatch_guarded_tool_call :: pub export fn dispatch_guarded_tool_call(state: TautAi.Guard.GuardState, tools: Array(McpToolDef), req: McpToolCallRequest, caps: TautMcp.Schema.IngressCaps) -> GuardedDispatchOutcome
[taut-mcp] TautMcp.Protocol.error_code_int :: pub export fn error_code_int(code: JsonRpcErrorCode) -> Int
[taut-mcp] TautMcp.Protocol.find_tool :: pub export fn find_tool(tools: Array(McpToolDef), name: Text) -> Core.Option.Option(McpToolDef)
[taut-mcp] TautMcp.Protocol.frame_stdio_message :: pub export fn frame_stdio_message(transport: McpTransportKind, json_body: Text, byte_length: Int) -> Text
[taut-mcp] TautMcp.Protocol.protocol_version :: pub export fn protocol_version() -> Text
[taut-mcp] TautMcp.Protocol.tool_requires_approval :: pub export fn tool_requires_approval(tool: McpToolDef) -> Bool
[taut-mcp] TautMcp.Schema.IngressCaps :: pub struct IngressCaps { max_message_bytes: Int, max_depth: Int, max_nodes: Int, max_string_bytes: Int, }
[taut-mcp] TautMcp.Schema.IngressCheckError :: pub type IngressCheckError = | MessageTooLarge { actual_bytes: Int, max_bytes: Int } | EmptyPayload
[taut-mcp] TautMcp.Schema.JsonSchemaDoc :: pub struct JsonSchemaDoc { title: Text, description: Text, properties: Array(JsonSchemaProp), additional_properties: Bool, }
[taut-mcp] TautMcp.Schema.JsonSchemaKind :: pub type JsonSchemaKind = | StringKind | IntegerKind | NumberKind | BooleanKind | ArrayKind(Text) | ObjectKind
[taut-mcp] TautMcp.Schema.JsonSchemaProp :: pub struct JsonSchemaProp { name: Text, kind: JsonSchemaKind, description: Text, required: Bool, }
[taut-mcp] TautMcp.Schema.check_ingress_size :: pub export fn check_ingress_size(payload: Text, caps: IngressCaps) -> Outcome(Unit, IngressCheckError)
[taut-mcp] TautMcp.Schema.decode_typed :: pub fn decode_typed(schema: Schema(a, rd, re), raw: Text, caps: IngressCaps) -> Outcome(a, Text)
[taut-mcp] TautMcp.Schema.default_ingress_caps :: pub export fn default_ingress_caps() -> IngressCaps
[taut-mcp] TautMcp.Schema.encode_typed :: pub fn encode_typed(schema: Schema(a, rd, re), value: a) -> Text
[taut-mcp] TautMcp.Schema.is_sensitive_key :: pub export fn is_sensitive_key(key: Text) -> Bool
[taut-mcp] TautMcp.Schema.redact_field_value :: pub export fn redact_field_value(key: Text, value: Text) -> Text
[taut-mcp] TautMcp.Schema.redaction_placeholder :: pub export fn redaction_placeholder() -> Text
[taut-mcp] TautMcp.Schema.render_json_schema :: pub export fn render_json_schema(doc: JsonSchemaDoc) -> Text
[taut-money] Money.Allocate.Bps :: pub domain Bps = Int in 0..=10_000
[taut-money] Money.Allocate.Cents :: pub domain Cents = Decimal53(2) in 0.00d..=10_000_000_000.00d
[taut-money] Money.Allocate.EvenSplitAcc :: pub struct EvenSplitAcc { items: Array(Int), count: Int, target_parts: Int, total: Int, base_share: Int, remainder: Int, allocated_sum: Int, min_share: Int, max_share: Int, }
[taut-money] Money.Allocate.HamiltonTable :: pub struct HamiltonTable { floors: Array(Int), keys: Array(Int), floor_sum: Int, }
[taut-money] Money.Allocate.MinorSum :: pub domain MinorSum = Int in -1_000_000_000_000_000..=1_000_000_000_000_000
[taut-money] Money.Allocate.MinorUnits :: pub domain MinorUnits = Int in 0..=100_000_000_000
[taut-money] Money.Allocate.PositiveInt :: pub domain PositiveInt = Int in 1..=10_000
[taut-money] Money.Allocate.Rate :: pub domain Rate = Decimal53(4) in 0.0000d..=1.0000d
[taut-money] Money.Allocate.SignedCents :: pub domain SignedCents = Decimal53(2) in -10_000_000_000.00d..=10_000_000_000.00d
[taut-money] Money.Allocate.allocate_weighted :: pub export fn allocate_weighted(total: Int, weights: Array(Int)) -> Array(Int) uses {}
[taut-money] Money.Allocate.discount_capped :: pub export fn discount_capped(amount: Cents, discount: Cents, max_discount: Cents) -> Cents uses {}
[taut-money] Money.Allocate.discount_rate_capped :: pub export fn discount_rate_capped(amount: Cents, rate: Rate, max_discount: Cents) -> Cents uses {}
[taut-money] Money.Allocate.fn :: pub spec fn count_if_equal(
[taut-money] Money.Allocate.fn :: pub spec fn distributed(
[taut-money] Money.Allocate.minor_to_cents :: pub export fn minor_to_cents(units: MinorUnits) -> Cents uses {}
[taut-money] Money.Allocate.split_bps_2 :: pub export fn split_bps_2(total: Int, bps0: Int, bps1: Int) -> Array(Int) uses {}
[taut-money] Money.Allocate.split_bps_3 :: pub export fn split_bps_3(total: Int, bps0: Int, bps1: Int, bps2: Int) -> Array(Int) uses {}
[taut-money] Money.Allocate.split_even :: pub export fn split_even(total: Int, parts: Int) -> Array(Int) uses {}
[taut-money] Money.Allocate.split_even_checked :: pub export fn split_even_checked(total: Int, parts: Int) -> EvenSplitAcc uses {}
[taut-money] Money.Allocate.split_even_share :: pub export fn split_even_share(total: Int, parts: Int, index: Int) -> Int uses {}
[taut-money] Money.Allocate.split_percent_2 :: pub export fn split_percent_2(total: Int, pct0: Int) -> Array(Int) uses {}
[taut-money] Money.Allocate.sum_minor :: pub export fn sum_minor(xs: Array(Int)) -> Int uses {}
[taut-money] Money.Allocate.sum_minor_units :: pub export fn sum_minor_units(xs: Array(MinorUnits)) -> MinorSum uses {}
[taut-money] Money.Allocate.sum_weights :: pub fn sum_weights(weights: Array(Int)) -> Int uses {}
[taut-money] Money.Allocate.tax_half_even :: pub export fn tax_half_even(subtotal: Cents, tax_rate: Rate) -> Cents uses {}
[taut-money] Money.Kernel.WasmCents :: pub domain WasmCents = Decimal53(2) in 0.00d..=10_000_000_000.00d
[taut-money] Money.Kernel.WasmMinor :: pub domain WasmMinor = Int in 0..=100_000_000_000
[taut-money] Money.Kernel.WasmParts :: pub domain WasmParts = Int in 1..=10_000
[taut-money] Money.Kernel.WasmRate :: pub domain WasmRate = Decimal53(4) in 0.0000d..=1.0000d
[taut-money] Money.Kernel.WasmSum :: pub domain WasmSum = Int in -1_000_000_000_000_000..=1_000_000_000_000_000
[taut-money] Money.Kernel.discount_capped :: pub export fn discount_capped(amount: WasmCents, discount: WasmCents, max_discount: WasmCents) -> WasmCents uses {}
[taut-money] Money.Kernel.discount_rate_capped :: pub export fn discount_rate_capped(amount: WasmCents, rate: WasmRate, max_discount: WasmCents) -> WasmCents uses {}
[taut-money] Money.Kernel.split_even_base :: pub export fn split_even_base(total: WasmMinor, parts: WasmParts) -> WasmMinor uses {}
[taut-money] Money.Kernel.split_even_remainder :: pub export fn split_even_remainder(total: WasmMinor, parts: WasmParts) -> WasmSum uses {}
[taut-money] Money.Kernel.split_even_share :: pub export fn split_even_share(total: WasmMinor, parts: WasmParts, index: Int) -> WasmMinor uses {}
[taut-money] Money.Kernel.sum_minor :: pub export fn sum_minor(xs: Array(WasmMinor)) -> WasmSum uses {}
[taut-money] Money.Kernel.tax_half_even :: pub export fn tax_half_even(subtotal: WasmCents, tax_rate: WasmRate) -> WasmCents uses {}
[taut-money] Money.Kernel.total_with_tax :: pub export fn total_with_tax(subtotal: WasmCents, tax_rate: WasmRate) -> WasmCents uses {}
[taut-money] Money.Ledger.AccountBalance :: pub struct AccountBalance { account_id: Text, balance: Int, }
[taut-money] Money.Ledger.BalanceReceipt :: pub struct BalanceReceipt { entry_id: Text, posting_count: Int, total_debits: Int, total_credits: Int, }
[taut-money] Money.Ledger.EntrySide :: pub type EntrySide = | Debit | Credit
[taut-money] Money.Ledger.JournalEntry :: pub struct JournalEntry { entry_id: Text, postings: Array(Posting), }
[taut-money] Money.Ledger.LedgerError :: pub error LedgerError = | EmptyEntry | UnbalancedEntry { debits: Int, credits: Int } | BalanceOverflow { balance: Int, delta: Int }
[taut-money] Money.Ledger.Posting :: pub struct Posting { account_id: Text, side: EntrySide, amount: Int, }
[taut-money] Money.Ledger.account_delta :: pub export fn account_delta(_ entry: JournalEntry, account_id: Text) -> Int uses {}
[taut-money] Money.Ledger.apply_delta_checked :: pub export fn apply_delta_checked(account: AccountBalance, delta: Int) -> AccountBalance fails LedgerError uses {}
[taut-money] Money.Ledger.apply_transfer_checked :: pub export fn apply_transfer_checked(from: AccountBalance, to: AccountBalance, amount: Int) -> (AccountBalance, AccountBalance) fails LedgerError uses {}
[taut-money] Money.Ledger.is_balanced :: pub export fn is_balanced(_ entry: JournalEntry) -> Bool uses {}
[taut-money] Money.Ledger.make_transfer_entry :: pub export fn make_transfer_entry(entry_id: Text, from_account: Text, to_account: Text, amount: Int) -> JournalEntry uses {}
[taut-money] Money.Ledger.net_balance_delta :: pub export fn net_balance_delta(_ entry: JournalEntry) -> Int uses {}
[taut-money] Money.Ledger.posting_credit :: pub export fn posting_credit(_ p: Posting) -> Int uses {}
[taut-money] Money.Ledger.posting_debit :: pub export fn posting_debit(_ p: Posting) -> Int uses {}
[taut-money] Money.Ledger.posting_signed_delta :: pub export fn posting_signed_delta(_ p: Posting) -> Int uses {}
[taut-money] Money.Ledger.total_credits :: pub export fn total_credits(_ entry: JournalEntry) -> Int uses {}
[taut-money] Money.Ledger.total_debits :: pub export fn total_debits(_ entry: JournalEntry) -> Int uses {}
[taut-money] Money.Ledger.validate_balanced :: pub export fn validate_balanced(_ entry: JournalEntry) -> BalanceReceipt fails LedgerError uses {}
[taut-os] TautOs.Fs.Fs :: pub cap Fs in realm server
[taut-os] TautOs.Fs.FsError :: pub error FsError = | PathEscape(Text) | NotFound(Text) | PermissionDenied(Text) | NotADirectory(Text) | IsADirectory(Text) | InvalidRoot(Text) | IoError(Text)
[taut-os] TautOs.Fs.LiveFs :: pub layer LiveFs provides { Fs } uses { Host } = provide { Fs: { open_root: live_open_root, close_root: fn(root: RootDir) => OsRt.live_fs_close_root(root_id: unwrap_root(root).id), read_text: live_read_text, write_tex...
[taut-os] TautOs.Fs.RootDir :: pub opaque type RootDir = RootDirInner
[taut-os] TautOs.Fs.SimFs :: pub layer SimFs provides { Fs } =
[taut-os] TautOs.Fs.close_root :: pub fn close_root(root: RootDir) -> Unit uses { Fs }
[taut-os] TautOs.Fs.exists :: pub fn exists(root: RootDir, rel_path: Text) -> Outcome(Bool, FsError) uses { Fs }
[taut-os] TautOs.Fs.list_dir :: pub fn list_dir(root: RootDir, rel_path: Text) -> Outcome(Array(Text), FsError) uses { Fs }
[taut-os] TautOs.Fs.mkdir_p :: pub fn mkdir_p(root: RootDir, rel_path: Text) -> Outcome(Unit, FsError) uses { Fs, Write }
[taut-os] TautOs.Fs.open_root :: pub fn open_root(root_path: Text) -> Outcome(RootDir, FsError) uses { Fs }
[taut-os] TautOs.Fs.read_bytes :: pub fn read_bytes(root: RootDir, rel_path: Text) -> Outcome(Core.Bytes.Bytes, FsError) uses { Fs }
[taut-os] TautOs.Fs.read_text :: pub fn read_text(root: RootDir, rel_path: Text) -> Outcome(Text, FsError) uses { Fs }
[taut-os] TautOs.Fs.remove :: pub fn remove(root: RootDir, rel_path: Text) -> Outcome(Unit, FsError) uses { Fs, Write }
[taut-os] TautOs.Fs.root_id_raw :: pub fn root_id_raw(_ root: RootDir) -> Int
[taut-os] TautOs.Fs.root_label :: pub fn root_label(_ root: RootDir) -> Text
[taut-os] TautOs.Fs.write_bytes :: pub fn write_bytes(root: RootDir, rel_path: Text, data: Core.Bytes.Bytes) -> Outcome(Unit, FsError) uses { Fs, Write }
[taut-os] TautOs.Fs.write_text :: pub fn write_text(root: RootDir, rel_path: Text, content: Text) -> Outcome(Unit, FsError) uses { Fs, Write }
[taut-os] TautOs.Kv.CasResult :: pub type CasResult = | Swapped { new_version: Int } | Conflict { current_version: Int }
[taut-os] TautOs.Kv.FileKv :: pub layer FileKv provides { Kv } uses { FileKvRoot, TautOs.Fs.Fs, Std.Clock.Clock } = provide { Kv: { get: fn(key: Text) => file_get(root: FileKvRoot.root(), key: key), set: fn(key: Text, value: Text, ttl_ms: Core.Opt...
[taut-os] TautOs.Kv.FileKvRoot :: pub cap FileKvRoot in realm server
[taut-os] TautOs.Kv.Kv :: pub cap Kv in realm server
[taut-os] TautOs.Kv.KvEntry :: pub struct KvEntry { value: Text, version: Int, expires_at_ms: Core.Option.Option(Int), }
[taut-os] TautOs.Kv.KvError :: pub error KvError = | InvalidKey(Text) | InvalidTtl(Int) | StorageError(Text)
[taut-os] TautOs.Kv.MemoryKv :: pub layer MemoryKv provides { Kv } uses { Std.Clock.Clock } =
[taut-os] TautOs.Kv.SimKv :: pub layer SimKv provides { Kv } uses { Std.Clock.Clock } =
[taut-os] TautOs.Kv.cas :: pub fn cas(key: Text, expected_version: Int, new_value: Text, ttl_ms: Core.Option.Option(Int)) -> Outcome(CasResult, KvError) uses { Kv, Write }
[taut-os] TautOs.Kv.delete :: pub fn delete(key: Text) -> Outcome(Bool, KvError) uses { Kv, Write }
[taut-os] TautOs.Kv.file_cas :: pub fn file_cas(root: TautOs.Fs.RootDir, key: Text, expected_version: Int, new_value: Text, ttl_ms: Core.Option.Option(Int)) -> Outcome(CasResult, KvError) uses { TautOs.Fs.Fs, Std.Clock.Clock, Write }
[taut-os] TautOs.Kv.file_delete :: pub fn file_delete(root: TautOs.Fs.RootDir, key: Text) -> Outcome(Bool, KvError) uses { TautOs.Fs.Fs, Std.Clock.Clock, Write }
[taut-os] TautOs.Kv.file_get :: pub fn file_get(root: TautOs.Fs.RootDir, key: Text) -> Outcome(Core.Option.Option(KvEntry), KvError) uses { TautOs.Fs.Fs, Std.Clock.Clock }
[taut-os] TautOs.Kv.file_set :: pub fn file_set(root: TautOs.Fs.RootDir, key: Text, value: Text, ttl_ms: Core.Option.Option(Int)) -> Outcome(Int, KvError) uses { TautOs.Fs.Fs, Std.Clock.Clock, Write }
[taut-os] TautOs.Kv.get :: pub fn get(key: Text) -> Outcome(Core.Option.Option(KvEntry), KvError) uses { Kv }
[taut-os] TautOs.Kv.set :: pub fn set(key: Text, value: Text, ttl_ms: Core.Option.Option(Int)) -> Outcome(Int, KvError) uses { Kv, Write }
[taut-os] TautOs.Path.PathError :: pub error PathError = | EmptyPath | NullByteForbidden | BackslashForbidden | AbsolutePath | DriveLetterForbidden | TraversalForbidden
[taut-os] TautOs.Path.SafeRelPath :: pub struct SafeRelPath { scalars: Array(Int), }
[taut-os] TautOs.Path.basename :: pub fn basename(_ cps: Array(Int)) -> Array(Int)
[taut-os] TautOs.Path.classify_scalars :: pub fn classify_scalars(_ cps: Array(Int)) -> Int
[taut-os] TautOs.Path.extname :: pub fn extname(_ cps: Array(Int)) -> Array(Int)
[taut-os] TautOs.Path.has_dotdot_scalars :: pub fn has_dotdot_scalars(cps: Array(Int)) -> Bool
[taut-os] TautOs.Path.has_drive_prefix :: pub fn has_drive_prefix(cps: Array(Int)) -> Bool
[taut-os] TautOs.Path.has_leading_slash :: pub fn has_leading_slash(cps: Array(Int)) -> Bool
[taut-os] TautOs.Path.is_traversing :: pub fn is_traversing(_ cps: Array(Int)) -> Bool
[taut-os] TautOs.Path.is_traversing_segments :: pub fn is_traversing_segments(_ segs: Array(Text)) -> Bool
[taut-os] TautOs.Path.join_safe :: pub fn join_safe(base: Array(Int), rel: Array(Int)) -> Array(Int) fails PathError
[taut-os] TautOs.Path.normalize_scalars :: pub fn normalize_scalars(_ cps: Array(Int)) -> Array(Int) fails PathError
[taut-os] TautOs.Path.normalize_segments :: pub fn normalize_segments(_ segs: Array(Text)) -> Array(Text) fails PathError
[taut-os] TautOs.Path.validate_rel :: pub fn validate_rel(_ cps: Array(Int)) -> SafeRelPath fails PathError
[taut-os] TautOs.PathText.basename :: pub fn basename(_ path: Text) -> Text
[taut-os] TautOs.PathText.extname :: pub fn extname(_ path: Text) -> Text
[taut-os] TautOs.PathText.is_traversing :: pub fn is_traversing(_ path: Text) -> Bool
[taut-os] TautOs.PathText.join_safe :: pub fn join_safe(base: Text, rel: Text) -> Outcome(Text, TautOs.Path.PathError)
[taut-os] TautOs.PathText.normalize_rel :: pub fn normalize_rel(_ path: Text) -> Outcome(Text, TautOs.Path.PathError)
[taut-os] TautOs.Process.LiveProcess :: pub layer LiveProcess provides { Process } uses { Host } =
[taut-os] TautOs.Process.Process :: pub cap Process in realm server
[taut-os] TautOs.Process.ProcessError :: pub error ProcessError = | SpawnFailed(Text) | TimedOut { timeout_ms: Int, stdout: Text, stderr: Text } | Aborted { stdout: Text, stderr: Text } | InvalidOption(Text)
[taut-os] TautOs.Process.ProcessInvocation :: pub struct ProcessInvocation { exe: Text, args: Array(Text), timeout_ms: Int, max_output_bytes: Int, }
[taut-os] TautOs.Process.ProcessOptions :: pub struct ProcessOptions { timeout_ms: Int, grace_ms: Int, max_output_bytes: Int, cwd: Core.Option.Option(TautOs.Fs.RootDir), }
[taut-os] TautOs.Process.ProcessOutput :: pub struct ProcessOutput { exit_code: Int, stdout: Text, stderr: Text, stdout_truncated: Bool, stderr_truncated: Bool, signal: Text, }
[taut-os] TautOs.Process.ShellArg :: pub opaque type ShellArg = ShellArgInner
[taut-os] TautOs.Process.SimProcess :: pub layer SimProcess provides { Process } =
[taut-os] TautOs.Process.arg :: pub fn arg(_ value: StaticText) -> ShellArg
[taut-os] TautOs.Process.arg_from_safe_path :: pub fn arg_from_safe_path(_ path: TautOs.Path.SafeRelPath) -> ShellArg
[taut-os] TautOs.Process.arg_text :: pub fn arg_text(_ value: Text) -> Outcome(ShellArg, ProcessError)
[taut-os] TautOs.Process.arg_to_text :: pub fn arg_to_text(_ a: ShellArg) -> Text
[taut-os] TautOs.Process.default_options :: pub fn default_options() -> ProcessOptions
[taut-os] TautOs.Process.recorded_invocations :: pub fn recorded_invocations() -> Array(ProcessInvocation) uses { Process }
[taut-os] TautOs.Process.run :: pub fn run(exe: StaticText, args: Array(ShellArg), opts: ProcessOptions) -> Outcome(ProcessOutput, ProcessError) uses { Process, Async }
[taut-os] TautOs.Process.run_in_scope :: pub fn run_in_scope(scope: Scope(r), exe: StaticText, args: Array(ShellArg), opts: ProcessOptions) -> Outcome(ProcessOutput, ProcessError) uses { Process, Async }
[taut-os] TautOs.Process.stub_response :: pub fn stub_response(exe: Text, args: Array(Text), result: Outcome(ProcessOutput, ProcessError)) -> Unit uses { Process }
[taut-otel] Otel.Client.ClientConfig :: pub struct ClientConfig { service_name: Text, max_queue_size: Int, max_batch_size: Int, max_keepalive_bytes: Int, }
[taut-otel] Otel.Client.ClientFlushMode :: pub type ClientFlushMode = | ForegroundFetch | KeepaliveVisibilityHidden
[taut-otel] Otel.Client.ClientSignal :: pub type ClientSignal = | Traces | Logs
[taut-otel] Otel.Client.allow_client_attr :: pub fn allow_client_attr(key: Text) -> Bool
[taut-otel] Otel.Client.can_send_keepalive_chunk :: pub fn can_send_keepalive_chunk(cfg: ClientConfig, utf8_bytes: Int) -> Bool
[taut-otel] Otel.Client.default_config :: pub fn default_config(service_name: Text) -> ClientConfig
[taut-otel] Otel.Client.select_flush_mode :: pub fn select_flush_mode(page_hidden: Bool) -> ClientFlushMode
[taut-otel] Otel.Client.supports_browser_metrics :: pub fn supports_browser_metrics() -> Bool
[taut-otel] Otel.Client.uses_beforeunload_hook :: pub fn uses_beforeunload_hook() -> Bool
[taut-otel] Otel.Client.uses_compression_in_pagehide :: pub fn uses_compression_in_pagehide() -> Bool
[taut-otel] Otel.Policy.IngestGate :: pub type IngestGate = | AdmitIngest | DenyDisabled | DenyOrigin | DenyContentEncoding | DenyPayloadTooLarge | DenyBudgetExceeded
[taut-otel] Otel.Policy.PartialSummary :: pub struct PartialSummary { accepted: Int, rejected: Int, should_replay: Bool, }
[taut-otel] Otel.Policy.RelayConfig :: pub struct RelayConfig { enabled: Bool, max_body_bytes: Int, max_batch_items: Int, max_attrs: Int, status_ttl_ms: Int, probe_timeout_ms: Int, daily_byte_budget: Int, }
[taut-otel] Otel.Policy.RelayRoute :: pub type RelayRoute = | IngestTraces | IngestLogs | StatusProbe | Rejected
[taut-otel] Otel.Policy.StatusCacheDecision :: pub type StatusCacheDecision = | ServeCached(Bool) | JoinInFlight | StartProbe
[taut-otel] Otel.Policy.cap_attr_count :: pub fn cap_attr_count(cfg: RelayConfig, raw_count: Int) -> Int
[taut-otel] Otel.Policy.cap_batch_items :: pub fn cap_batch_items(cfg: RelayConfig, raw_count: Int) -> Int
[taut-otel] Otel.Policy.check_ingest_request :: pub fn check_ingest_request(cfg: RelayConfig, origin_allowed: Bool, has_content_encoding: Bool, body_bytes: Int, daily_bytes_used: Int) -> IngestGate
[taut-otel] Otel.Policy.classify_route :: pub fn classify_route(enabled: Bool, method: Text, path: Text, has_query: Bool) -> RelayRoute
[taut-otel] Otel.Policy.decide_status_cache :: pub fn decide_status_cache(now_ms: Int, cached_until_ms: Int, cached_accepting: Bool, has_cached: Bool, in_flight: Bool) -> StatusCacheDecision
[taut-otel] Otel.Policy.default_relay_config :: pub fn default_relay_config() -> RelayConfig
[taut-otel] Otel.Policy.is_client_attr_allowed :: pub fn is_client_attr_allowed(key: Text) -> Bool
[taut-otel] Otel.Policy.is_keepalive_chunk_valid :: pub fn is_keepalive_chunk_valid(utf8_bytes: Int) -> Bool
[taut-otel] Otel.Policy.reconcile_partial_success :: pub fn reconcile_partial_success(sent: Int, rejected: Int) -> PartialSummary
[taut-otel] Otel.Policy.should_gzip_server_batch :: pub fn should_gzip_server_batch(utf8_bytes: Int, gzip_enabled: Bool) -> Bool
[taut-otel] Otel.Server.ServerConfig :: pub struct ServerConfig { service_name: Text, lock_sha256: Text, build_id: Text, runtime: ServerRuntime, gzip_enabled: Bool, flush_interval_ms: Int, shutdown_deadline_ms: Int, max_queue_size: Int, max_batch_size: Int, }
[taut-otel] Otel.Server.ServerRuntime :: pub type ServerRuntime = | NodeOrBun | CloudflareWorker | DurableObject
[taut-otel] Otel.Server.ServerSignal :: pub type ServerSignal = | Traces | Metrics | Logs
[taut-otel] Otel.Server.ShutdownOutcome :: pub type ShutdownOutcome = | FlushedCleanly | CollectorTimedOutSwallowed | CollectorFailedSwallowed
[taut-otel] Otel.Server.default_config :: pub fn default_config(service_name: Text, lock_sha256: Text, build_id: Text, runtime: ServerRuntime) -> ServerConfig
[taut-otel] Otel.Server.relay_default_disabled :: pub fn relay_default_disabled() -> Otel.Policy.RelayConfig
[taut-otel] Otel.Server.should_gzip_batch :: pub fn should_gzip_batch(cfg: ServerConfig, utf8_bytes: Int) -> Bool
[taut-otel] Otel.Server.should_spawn_idle_timer :: pub fn should_spawn_idle_timer(cfg: ServerConfig) -> Bool
[taut-otel] Otel.Server.should_use_workers_wait_until :: pub fn should_use_workers_wait_until(cfg: ServerConfig) -> Bool
[taut-otel] Otel.Server.shutdown_causes_defect :: pub fn shutdown_causes_defect(_ outcome_kind: ShutdownOutcome) -> Bool
[taut-prom] TautProm.Policy.CacheMetricsSnapshot :: pub struct CacheMetricsSnapshot { entries: Int, inflight: Int, negative_entries: Int, capacity: Int, hits: Int, misses: Int, evictions: Int, }
[taut-prom] TautProm.Policy.CumulativeBuckets4 :: pub struct CumulativeBuckets4 { le0: Int, le1: Int, le2: Int, le_inf: Int, }
[taut-prom] TautProm.Policy.ExpositionFormat :: pub type ExpositionFormat = | OpenMetrics1 | Prometheus004
[taut-prom] TautProm.Policy.PoolMetricsSnapshot :: pub struct PoolMetricsSnapshot { idle: Int, leased: Int, opening: Int, draining: Int, quarantined: Int, capacity: Int, }
[taut-prom] TautProm.Policy.PromConfig :: pub struct PromConfig { access_mode: ScrapeAccessMode, metrics_path: Text, scrape_port: Int, max_label_len: Int, max_buckets: Int, include_eof: Bool, }
[taut-prom] TautProm.Policy.ScrapeAccessMode :: pub type ScrapeAccessMode = | Disabled | BearerAuth | SeparatePort | PublicOptIn
[taut-prom] TautProm.Policy.ScrapeGateDecision :: pub type ScrapeGateDecision = | AllowScrape | DenyDisabled | DenyMethod | DenyPath | DenyUnauthorized | DenyWrongPort
[taut-prom] TautProm.Policy.accumulate_histogram_buckets :: pub fn accumulate_histogram_buckets(c0: Int, c1: Int, c2: Int, c_inf: Int) -> CumulativeBuckets4
[taut-prom] TautProm.Policy.authorize_scrape :: pub fn authorize_scrape(cfg: PromConfig, method: Text, path: Text, has_valid_bearer: Bool, request_port: Int) -> ScrapeGateDecision
[taut-prom] TautProm.Policy.cache_total_lookups :: pub fn cache_total_lookups(snap: CacheMetricsSnapshot) -> Int
[taut-prom] TautProm.Policy.classify_bucket_index :: pub fn classify_bucket_index(value: Int, b0: Int, b1: Int, b2: Int) -> Int
[taut-prom] TautProm.Policy.default_config :: pub fn default_config() -> PromConfig
[taut-prom] TautProm.Policy.pool_available_capacity :: pub fn pool_available_capacity(snap: PoolMetricsSnapshot) -> Int
[taut-prom] TautProm.Policy.select_exposition_format :: pub fn select_exposition_format(accept_openmetrics: Bool) -> ExpositionFormat
[taut-prop] TautProp.Policy.PropConfig :: pub struct PropConfig { seed: Int, num_trials: Int, max_shrinks: Int, max_depth: Int, max_collection_len: Int, }
[taut-prop] TautProp.Policy.TrialPhase :: pub type TrialPhase = | Z3Witness | BoundarySeed | RandomTrial
[taut-prop] TautProp.Policy.clamp_domain_int :: pub fn clamp_domain_int(val: Int, lo: Int, hi: Int) -> Int
[taut-prop] TautProp.Policy.default_config :: pub fn default_config(seed: Int) -> PropConfig
[taut-prop] TautProp.Policy.int_shrink_target :: pub fn int_shrink_target(lo: Int, hi: Int) -> Int
[taut-prop] TautProp.Policy.select_trial_phase :: pub fn select_trial_phase(trial_idx: Int, num_witnesses: Int, num_boundaries: Int) -> TrialPhase
[taut-prop] TautProp.Policy.shrink_int_step :: pub fn shrink_int_step(val: Int, target: Int) -> Int
[taut-regex] Regex.Limits.RegexError :: pub error RegexError = | PatternTooLong { len: Int, max: Int } | TooManyStates { states: Int, max: Int } | RepetitionTooLarge { count: Int, max: Int } | InvalidRepetitionBounds { min: Int, max: Int } | NestingTooDeep ...
[taut-regex] Regex.Limits.check_group_depth :: pub export fn check_group_depth(depth: Int) -> Int fails RegexError uses {}
[taut-regex] Regex.Limits.check_pattern_len :: pub export fn check_pattern_len(len: Int) -> Int fails RegexError uses {}
[taut-regex] Regex.Limits.check_repeat_bounds :: pub export fn check_repeat_bounds(min_rep: Int, max_rep: Int) -> (Int, Int) fails RegexError uses {}
[taut-regex] Regex.Limits.check_state_budget :: pub export fn check_state_budget(states: Int) -> Int fails RegexError uses {}
[taut-regex] Regex.Limits.max_group_depth :: pub export fn max_group_depth() -> Int uses {}
[taut-regex] Regex.Limits.max_pattern_len :: pub export fn max_pattern_len() -> Int uses {}
[taut-regex] Regex.Limits.max_repeat :: pub export fn max_repeat() -> Int uses {}
[taut-regex] Regex.Limits.max_states :: pub export fn max_states() -> Int uses {}
[taut-regex] Regex.Nfa.CharRange :: pub struct CharRange { lo: Int, hi: Int, }
[taut-regex] Regex.Nfa.CompiledRegex :: pub opaque type CompiledRegex = (Text, (Int, Int, Int, Int, Int, Int, Int, Int, Int, Int), Array(Int), Array(Int), Array(Int), Array(Int))
[taut-regex] Regex.Nfa.MatchSpan :: pub struct MatchSpan { start: Int, end: Int, text: Text, }
[taut-regex] Regex.Nfa.NfaState :: pub struct NfaState { kind_tag: Int, code: Int, negated: Bool, ranges: Array(CharRange), out1: Int, out2: Int, }
[taut-regex] Regex.Nfa.compile :: pub export fn compile(pattern: Text) -> CompiledRegex fails Regex.Limits.RegexError uses {}
[taut-regex] Regex.Nfa.compile_and_find_first :: pub export fn compile_and_find_first(pattern: Text, input: Text) -> Core.Option.Option(MatchSpan) fails Regex.Limits.RegexError uses {}
[taut-regex] Regex.Nfa.compile_and_is_match :: pub export fn compile_and_is_match(pattern: Text, input: Text) -> Bool fails Regex.Limits.RegexError uses {}
[taut-regex] Regex.Nfa.find_first :: pub export fn find_first(_ re: CompiledRegex, input: Text) -> Core.Option.Option(MatchSpan) uses {}
[taut-regex] Regex.Nfa.is_match :: pub export fn is_match(_ re: CompiledRegex, input: Text) -> Bool uses {}
[taut-regex] Regex.Nfa.pattern_text :: pub export fn pattern_text(_ re: CompiledRegex) -> Text uses {}
[taut-regex] Regex.Nfa.state_count :: pub export fn state_count(_ re: CompiledRegex) -> Int uses {}
[taut-sql-check] TautSqlCheck.Model.BranchEnumerationPlan :: pub struct BranchEnumerationPlan { variant_count: Int, truncated: Bool, }
[taut-sql-check] TautSqlCheck.Model.CheckStatus :: pub type CheckStatus = | Verified | PartialNullability | Error
[taut-sql-check] TautSqlCheck.Model.classify_column_match :: pub fn classify_column_match(col_exists: Bool, affinity_compatible: Bool, schema_nullable: Bool, col_known_not_null: Bool, is_outer_join: Bool, is_dynamic_or_untyped: Bool) -> CheckStatus
[taut-sql-check] TautSqlCheck.Model.cli_exit_code :: pub fn cli_exit_code(status: CheckStatus, strict_nullability: Bool) -> Int
[taut-sql-check] TautSqlCheck.Model.combine_status :: pub fn combine_status(a: CheckStatus, b: CheckStatus) -> CheckStatus
[taut-sql-check] TautSqlCheck.Model.param_count_matches :: pub fn param_count_matches(expected: Int, actual: Int) -> Bool
[taut-sql-check] TautSqlCheck.Model.plan_when_enumeration :: pub fn plan_when_enumeration(branch_count: Int, max_variants: Int) -> BranchEnumerationPlan
[taut-sql-pg] TautPg.Delivery.Action :: pub type Action = | ClaimA | ClaimB | AckA | AckB | Expire | LateAck | LateFailure | FailCurrent
[taut-sql-pg] TautPg.Delivery.PoisonEvent :: pub type PoisonEvent = | TryA | TryB | ExpireEarly | RejectDelivery
[taut-sql-pg] TautPg.Delivery.World :: pub struct World { owner: Text, row: Std.Outbox.OutboxStatus, token: Int, expired_owner: Text, expired_token: Int, deadline: Int, clock: Int, stale: Bool, }
[taut-sql-pg] TautPg.Delivery.init :: pub export fn init() -> World
[taut-sql-pg] TautPg.Delivery.poison_step :: pub export fn poison_step(s: World, a: PoisonEvent) -> (Bool, World)
[taut-sql-pg] TautPg.Delivery.step :: pub export fn step(s: World, a: Action) -> (Bool, World)
[taut-sql-pg] TautPg.Driver.LivePg :: pub layer LivePg(scope: Scope(r)) provides { Std.SqlAsync.AsyncDb } uses { Host } fails Std.Sql.SqlError =
[taut-sql-pg] TautPg.Driver.PgError :: pub error PgError = | InvalidConfig(Text) | DriverUnavailable(Text) | ConnectionFailed(Text)
[taut-sql-pg] TautPg.Driver.SimPg :: pub layer SimPg(scope: Scope(r)) provides { Std.SqlAsync.AsyncDb } uses { Host } fails Std.Sql.SqlError =
[taut-sql-pg] TautPg.Driver.close_registered_pool :: pub fn close_registered_pool(key: Text) -> Unit uses { Host, Async }
[taut-sql-pg] TautPg.Driver.register_pool_from_url :: pub fn register_pool_from_url(key: Text, url: Secret(Text), max_conns: Int) -> Outcome(Unit, PgError) uses { Host, Async }
[taut-sql-pg] TautPg.Driver.sim_clear_query_log :: pub fn sim_clear_query_log(key: Text) -> Unit
[taut-sql-pg] TautPg.Driver.sim_inject_commit_drop :: pub fn sim_inject_commit_drop(key: Text, apply_before_drop: Bool) -> Unit
[taut-sql-pg] TautPg.Driver.sim_inject_statement_crash :: pub fn sim_inject_statement_crash(key: Text, after_n_stmts: Int) -> Unit
[taut-sql-pg] TautPg.Driver.sim_pool_stats :: pub fn sim_pool_stats(key: Text) -> Std.Pool.PoolStats
[taut-sql-pg] TautPg.Driver.sim_query_log :: pub fn sim_query_log(key: Text) -> Array(Text)
[taut-sql-pg] TautPg.Driver.sim_reset :: pub fn sim_reset(key: Text) -> Unit
[taut-sql-pg] TautPg.Driver.with_live_pg :: pub fn with_live_pg(adapter_name: Text, body: fn() -> a fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Async, ..e }) -> a fails Std.Sql.SqlError uses { Host, Async, ..e }
[taut-sql-pg] TautPg.Driver.with_sim_pg :: pub fn with_sim_pg(key: Text, body: fn() -> a fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Async, ..e }) -> a fails Std.Sql.SqlError uses { Host, Async, ..e }
[taut-sql-pg] TautPg.Lexer.PgReadLead :: pub type PgReadLead = | LeadSelect | LeadValues | LeadTable | LeadWith | LeadExplain | LeadOther
[taut-sql-pg] TautPg.Lexer.classify_lead_keyword :: pub fn classify_lead_keyword(_ kw0: Text) -> PgReadLead
[taut-sql-pg] TautPg.Lexer.is_ascii_alpha :: pub fn is_ascii_alpha(_ c: Int) -> Bool
[taut-sql-pg] TautPg.Lexer.is_ascii_digit :: pub fn is_ascii_digit(_ c: Int) -> Bool
[taut-sql-pg] TautPg.Lexer.is_banned_pg_read_function :: pub fn is_banned_pg_read_function(_ lower_tok: Text) -> Bool
[taut-sql-pg] TautPg.Lexer.is_banned_pg_read_keyword :: pub fn is_banned_pg_read_keyword(_ lower_tok: Text) -> Bool
[taut-sql-pg] TautPg.Lexer.is_dollar_tag_cont :: pub fn is_dollar_tag_cont(_ c: Int) -> Bool
[taut-sql-pg] TautPg.Lexer.is_dollar_tag_start :: pub fn is_dollar_tag_start(_ c: Int) -> Bool
[taut-sql-pg] TautPg.Lexer.is_ident_cont :: pub fn is_ident_cont(_ c: Int) -> Bool
[taut-sql-pg] TautPg.Lexer.is_ident_start :: pub fn is_ident_start(_ c: Int) -> Bool
[taut-sql-pg] TautPg.Lexer.is_sql_ws :: pub fn is_sql_ws(_ c: Int) -> Bool
[taut-sql-pg] TautPg.Lexer.is_valid_read_statement_lead :: pub fn is_valid_read_statement_lead(lead: PgReadLead, kw1: Text, saw_select_or_values: Bool) -> Bool
[taut-sql-pg] TautPg.Lexer.to_ascii_lower :: pub fn to_ascii_lower(_ c: Int) -> Int
[taut-sql-pg] TautPg.Outbox.DlqRow :: pub struct DlqRow { id: Int, outbox_id: Int, tenant: Text, op_key: Text, event_type: Text, event_seq: Int, payload_json: Text, trace_ctx: Core.Option.Option(Text), attempts: Int, last_error: Text, failed_at_ms: Int, }
[taut-sql-pg] TautPg.Outbox.OutboxRow :: pub struct OutboxRow { id: Int, tenant: Text, op_key: Text, event_type: Text, event_seq: Int, payload_json: Text, trace_ctx: Core.Option.Option(Text), status_code: Int, attempts: Int, max_retries: Int, fencing_token: ...
[taut-sql-pg] TautPg.Outbox.migrations :: pub fn migrations() -> Array(Std.Sql.Migration)
[taut-sql-pg] TautPg.Outbox.pg_ack :: pub fn pg_ack(id: Int, worker_id: Text, fencing_token: Int, now_ms: Int) -> Std.Outbox.AckDecision fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Write, Async }
[taut-sql-pg] TautPg.Outbox.pg_claim_batch :: pub fn pg_claim_batch(worker_id: Text, now_ms: Int, cfg: Std.Outbox.OutboxConfig) -> Array(OutboxRow) fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Write, Async }
[taut-sql-pg] TautPg.Outbox.pg_enqueue :: pub fn pg_enqueue(tx: Std.SqlAsync.AsyncTx(r), key: Std.Outbox.OutboxKey, payload_json: Text, trace_ctx: Core.Option.Option(Text), max_retries: Int, now_ms: Int) -> Int fails Std.Sql.SqlError uses { Std.SqlAsync.Async...
[taut-sql-pg] TautPg.Outbox.pg_fail_or_dlq :: pub fn pg_fail_or_dlq(id: Int, worker_id: Text, fencing_token: Int, error_msg: Text, now_ms: Int, cfg: Std.Outbox.OutboxConfig) -> Std.Outbox.FailureDecision fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Write, ...
[taut-sql-pg] TautPg.Outbox.pg_list_dlq :: pub fn pg_list_dlq() -> Array(DlqRow) fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Async }
[taut-sql-pg] TautPg.Outbox.pg_migrations :: pub fn pg_migrations() -> Array(Std.Sql.Migration)
[taut-sql-pg] TautPg.Outbox.pg_record_consumer_dedup :: pub fn pg_record_consumer_dedup(consumer_id: Text, key: Std.Outbox.OutboxKey, now_ms: Int) -> Std.Outbox.DedupDecision fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Write, Async }
[taut-sql-pg] TautPg.Outbox.pg_record_consumer_dedup_tx :: pub fn pg_record_consumer_dedup_tx(tx: Std.SqlAsync.AsyncTx(r), consumer_id: Text, key: Std.Outbox.OutboxKey, now_ms: Int) -> Std.Outbox.DedupDecision fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Write, Async }
[taut-sql-pg] TautPg.Outbox.sqlite_ack :: pub fn sqlite_ack(id: Int, worker_id: Text, fencing_token: Int, now_ms: Int) -> Std.Outbox.AckDecision fails Std.Sql.SqlError uses { Std.Sql.Db, Write }
[taut-sql-pg] TautPg.Outbox.sqlite_claim_batch :: pub fn sqlite_claim_batch(worker_id: Text, now_ms: Int, cfg: Std.Outbox.OutboxConfig) -> Array(OutboxRow) fails Std.Sql.SqlError uses { Std.Sql.Db, Write }
[taut-sql-pg] TautPg.Outbox.sqlite_enqueue :: pub fn sqlite_enqueue(_tx: Std.Sql.Tx(r), key: Std.Outbox.OutboxKey, payload_json: Text, trace_ctx: Core.Option.Option(Text), max_retries: Int, now_ms: Int) -> Int fails Std.Sql.SqlError uses { Std.Sql.Db, Write }
[taut-sql-pg] TautPg.Outbox.sqlite_fail_or_dlq :: pub fn sqlite_fail_or_dlq(id: Int, worker_id: Text, fencing_token: Int, error_msg: Text, now_ms: Int, cfg: Std.Outbox.OutboxConfig) -> Std.Outbox.FailureDecision fails Std.Sql.SqlError uses { Std.Sql.Db, Write }
[taut-sql-pg] TautPg.Outbox.sqlite_list_dlq :: pub fn sqlite_list_dlq() -> Array(DlqRow) fails Std.Sql.SqlError uses { Std.Sql.Db }
[taut-sql-pg] TautPg.Outbox.sqlite_migrations :: pub fn sqlite_migrations() -> Array(Std.Sql.Migration)
[taut-sql-pg] TautPg.Outbox.sqlite_record_consumer_dedup :: pub fn sqlite_record_consumer_dedup(consumer_id: Text, key: Std.Outbox.OutboxKey, now_ms: Int) -> Std.Outbox.DedupDecision fails Std.Sql.SqlError uses { Std.Sql.Db, Write }
[taut-sql-pg] TautPg.Outbox.sqlite_record_consumer_dedup_tx :: pub fn sqlite_record_consumer_dedup_tx(_tx: Std.Sql.Tx(r), consumer_id: Text, key: Std.Outbox.OutboxKey, now_ms: Int) -> Std.Outbox.DedupDecision fails Std.Sql.SqlError uses { Std.Sql.Db, Write }
[taut-sql-pg] TautPg.Validator.RewriteResult :: pub struct RewriteResult { sql: Text, param_count: Int, }
[taut-sql-pg] TautPg.Validator.rewrite_pg_placeholders :: pub fn rewrite_pg_placeholders(sql: Text) -> Outcome(RewriteResult, Text)
[taut-sql-pg] TautPg.Validator.validate_pg_read_sql :: pub fn validate_pg_read_sql(sql: Text, require_leading_read_kw: Bool) -> Outcome(Unit, Text)
[taut-ui-kit] UiKit.Checkbox.checkbox :: pub view checkbox(field_id: Text, label_text: Text, checked: Bool, disabled: Bool, on_toggle: fn(Bool) -> m) -> View(m) content { Flow, Phrasing, Interactive, Label }
[taut-ui-kit] UiKit.Checkbox.checkbox_group :: pub view checkbox_group(group_id: Text, legend_text: Text, choices: Array(UiKit.Select.Choice), picked: Array(Text), on_toggle: fn(Text, Bool) -> m) -> View(m) content { Flow, Phrasing, Interactive, Label }
[taut-ui-kit] UiKit.Checkbox.toggle :: pub fn toggle(_ values: Array(Text), value: Text, on: Bool) -> Array(Text)
[taut-ui-kit] UiKit.Combobox.ComboMsg :: pub type ComboMsg = | Entered | Typed(Text) | Key(Text) | Held | Released | Picked(UiKit.Select.Choice) | Left
[taut-ui-kit] UiKit.Combobox.ComboPhase :: pub type ComboPhase = | Closed
[taut-ui-kit] UiKit.Combobox.ComboState :: pub struct ComboState { chosen: Option(UiKit.Select.Choice), text: Text, phase: ComboPhase, }
[taut-ui-kit] UiKit.Combobox.combobox :: pub view combobox(field_id: Text, label_text: Text, placeholder: Text, empty_text: Text, state: ComboState, choices: Array(UiKit.Select.Choice), on_msg: fn(ComboMsg) -> m) -> View(m) content { Flow, Phrasing, Interact...
[taut-ui-kit] UiKit.Combobox.init :: pub fn init(chosen: Option(UiKit.Select.Choice)) -> ComboState
[taut-ui-kit] UiKit.Combobox.is_open :: pub fn is_open(_ state: ComboState) -> Bool
[taut-ui-kit] UiKit.Combobox.matching :: pub fn matching(_ choices: Array(UiKit.Select.Choice), search: Text) -> Array(UiKit.Select.Choice)
[taut-ui-kit] UiKit.Combobox.search_text :: pub fn search_text(_ state: ComboState) -> Text
[taut-ui-kit] UiKit.Combobox.transition :: pub fn transition(_ state: ComboState, choices: Array(UiKit.Select.Choice), _ msg: ComboMsg) -> ComboState
[taut-ui-kit] UiKit.Combobox.value_of :: pub fn value_of(_ state: ComboState) -> Text
[taut-ui-kit] UiKit.Dialog.DialogMsg :: pub type DialogMsg = | OpenFrom(Text) | RequestClose | Dismissed
[taut-ui-kit] UiKit.Dialog.DialogState :: pub type DialogState = | Closed | Open { trigger_id: Text }
[taut-ui-kit] UiKit.Dialog.close :: pub fn close(_ state: DialogState) -> DialogState
[taut-ui-kit] UiKit.Dialog.initial :: pub fn initial() -> DialogState
[taut-ui-kit] UiKit.Dialog.is_open :: pub fn is_open(_ state: DialogState) -> Bool
[taut-ui-kit] UiKit.Dialog.modal_shell :: pub view modal_shell(dialog_id: Text, trigger_label: Text, title_text: Text, body_text: Text, close_label: Text, state: DialogState, on_open_msg: m, on_close_msg: m) -> View(m) content { Flow, Heading, Phrasing, Inter...
[taut-ui-kit] UiKit.Dialog.open :: pub fn open(_ state: DialogState, trigger_id: Text) -> DialogState
[taut-ui-kit] UiKit.Dialog.transition :: pub fn transition(_ state: DialogState, _ msg: DialogMsg) -> DialogState
[taut-ui-kit] UiKit.Dialog.trigger_of :: pub fn trigger_of(_ state: DialogState) -> Option(Text)
[taut-ui-kit] UiKit.Drawer.Side :: pub type Side = | Left | Right | Bottom
[taut-ui-kit] UiKit.Drawer.drawer :: pub view drawer(drawer_id: Text, title_text: Text, close_label: Text, side: Side, open: Bool, on_close: m, body: View(m)) -> View(m) content { Flow, Heading, Phrasing, Interactive, Form, Label }
[taut-ui-kit] UiKit.Menu.MenuItem :: pub struct MenuItem(m) { index: Int, label: Text, on_pick: m, }
[taut-ui-kit] UiKit.Menu.MenuPhase :: pub type MenuPhase = | Closed | Open { highlighted: Int }
[taut-ui-kit] UiKit.Menu.MenuSelection :: pub type MenuSelection = | NoSelection | Selected(Int)
[taut-ui-kit] UiKit.Menu.MenuState :: pub struct MenuState { phase: MenuPhase, item_count: Int, last_selected: MenuSelection, }
[taut-ui-kit] UiKit.Menu.close_menu :: pub fn close_menu(_ state: MenuState) -> MenuState
[taut-ui-kit] UiKit.Menu.highlighted_index :: pub fn highlighted_index(_ state: MenuState) -> Option(Int)
[taut-ui-kit] UiKit.Menu.init :: pub fn init(item_count: Int) -> MenuState
[taut-ui-kit] UiKit.Menu.is_highlighted :: pub fn is_highlighted(_ state: MenuState, index: Int) -> Bool
[taut-ui-kit] UiKit.Menu.is_open :: pub fn is_open(_ state: MenuState) -> Bool
[taut-ui-kit] UiKit.Menu.menu_view :: pub view menu_view(menu_id: Text, trigger_label: Text, state: MenuState, items: Array(MenuItem(m)), on_toggle_msg: m, on_keydown_msg: fn(Text) -> m) -> View(m) content { Flow, Phrasing, Interactive }
[taut-ui-kit] UiKit.Menu.move_next :: pub fn move_next(_ state: MenuState) -> MenuState
[taut-ui-kit] UiKit.Menu.move_prev :: pub fn move_prev(_ state: MenuState) -> MenuState
[taut-ui-kit] UiKit.Menu.on_key :: pub fn on_key(_ state: MenuState, key: Text) -> MenuState
[taut-ui-kit] UiKit.Menu.open_menu :: pub fn open_menu(_ state: MenuState) -> MenuState
[taut-ui-kit] UiKit.Menu.select_highlighted :: pub fn select_highlighted(_ state: MenuState) -> MenuState
[taut-ui-kit] UiKit.Popover.anchored_popover :: pub view anchored_popover(popover_id: Text, trigger_label: Text, content_text: Text) -> View(m) content { Flow, Phrasing, Interactive }
[taut-ui-kit] UiKit.Select.Choice :: pub struct Choice { value: Text, label: Text, }
[taut-ui-kit] UiKit.Select.find :: pub fn find(_ choices: Array(Choice), value: Text) -> Option(Choice)
[taut-ui-kit] UiKit.Select.select_field :: pub view select_field(field_id: Text, label_text: Text, choices: Array(Choice), value: Text, placeholder: Text, error_text: Text, on_pick: fn(Text) -> m) -> View(m) content { Flow, Phrasing, Interactive, Label }
[taut-ui-kit] UiKit.Tabs.TabItem :: pub struct TabItem(m) { index: Int, label: Text, on_select: m, }
[taut-ui-kit] UiKit.Tabs.TabState :: pub struct TabState { active: Int, count: Int, }
[taut-ui-kit] UiKit.Tabs.first_tab :: pub fn first_tab(_ state: TabState) -> TabState
[taut-ui-kit] UiKit.Tabs.init :: pub fn init(count: Int) -> TabState
[taut-ui-kit] UiKit.Tabs.last_tab :: pub fn last_tab(_ state: TabState) -> TabState
[taut-ui-kit] UiKit.Tabs.next_tab :: pub fn next_tab(_ state: TabState) -> TabState
[taut-ui-kit] UiKit.Tabs.on_key :: pub fn on_key(_ state: TabState, key: Text) -> TabState
[taut-ui-kit] UiKit.Tabs.prev_tab :: pub fn prev_tab(_ state: TabState) -> TabState
[taut-ui-kit] UiKit.Tabs.roving_tabindex :: pub fn roving_tabindex(_ state: TabState, index: Int) -> Int
[taut-ui-kit] UiKit.Tabs.select_tab :: pub fn select_tab(_ state: TabState, index: Int) -> TabState
[taut-ui-kit] UiKit.Tabs.tab_list :: pub view tab_list(tablist_id: Text, aria_label: Text, state: TabState, items: Array(TabItem(m)), on_keydown_msg: fn(Text) -> m) -> View(m) content { Flow, Phrasing, Interactive }
[taut-ui-kit] UiKit.Toast.ToastItem :: pub struct ToastItem { key: Text, message: Text, tone: ToastTone, }
[taut-ui-kit] UiKit.Toast.ToastQueue :: pub struct ToastQueue { max_visible: Int, next_id: Int, items: Array(ToastItem), }
[taut-ui-kit] UiKit.Toast.ToastTone :: pub type ToastTone = | Info | Success | Warning | Error
[taut-ui-kit] UiKit.Toast.clear :: pub fn clear(_ queue: ToastQueue) -> ToastQueue
[taut-ui-kit] UiKit.Toast.dismiss :: pub fn dismiss(_ queue: ToastQueue, key: Text) -> ToastQueue
[taut-ui-kit] UiKit.Toast.dismiss_at :: pub fn dismiss_at(_ queue: ToastQueue, idx: Int) -> ToastQueue
[taut-ui-kit] UiKit.Toast.dismiss_oldest :: pub fn dismiss_oldest(_ queue: ToastQueue) -> ToastQueue
[taut-ui-kit] UiKit.Toast.find_toast_index :: pub fn find_toast_index(_ queue: ToastQueue, key: Text) -> Int
[taut-ui-kit] UiKit.Toast.init :: pub fn init(max_visible: Int) -> ToastQueue
[taut-ui-kit] UiKit.Toast.push :: pub fn push(_ queue: ToastQueue, key: Text, message: Text, tone: ToastTone) -> ToastQueue
[taut-ui-kit] UiKit.Toast.toast_region :: pub view toast_region(region_id: Text, queue: ToastQueue, clear_label: Text, on_clear_msg: m) -> View(m) content { Flow, Phrasing, Interactive }
[taut-ui-kit] UiKit.Toast.visible_count :: pub fn visible_count(_ queue: ToastQueue) -> Int
[taut-ws] TautWs.Protocol.IngressDecision :: pub type IngressDecision = | AdmitFrame | CloseTooBig1009 | CloseRateLimited1008 | CloseInvalidPayload1007
[taut-ws] TautWs.Protocol.OutboundDecision :: pub type OutboundDecision = | Enqueued(Int) | WaitBackpressure(Int) | DroppedOldest(Int) | DroppedNewest(Int) | FailedFull(Int) | ConnectionClosed
[taut-ws] TautWs.Protocol.OverflowPolicy :: pub type OverflowPolicy = | Suspend | DropOldest | DropNewest | Fail
[taut-ws] TautWs.Protocol.UpgradeDecision :: pub type UpgradeDecision = | AcceptUpgrade | RejectUnauthorized401 | RejectOrigin403 | RejectCapacity503
[taut-ws] TautWs.Protocol.WsConfig :: pub struct WsConfig { mode: WsMode, max_frame_bytes: Int, max_outbound_queue: Int, max_connections: Int, max_attachment_bytes: Int, heartbeat_interval_ms: Int, heartbeat_timeout_ms: Int, max_missed_pongs: Int, }
[taut-ws] TautWs.Protocol.WsMode :: pub type WsMode = | ScopedLongLived | DoHibernatable
[taut-ws] TautWs.Protocol.authorize_upgrade :: pub fn authorize_upgrade(cfg: WsConfig, authenticated: Bool, origin_allowed: Bool, active_connections: Int) -> UpgradeDecision
[taut-ws] TautWs.Protocol.check_hibernatable_attachment :: pub fn check_hibernatable_attachment(cfg: WsConfig, encoded_bytes: Int) -> Bool
[taut-ws] TautWs.Protocol.check_ingress_frame :: pub fn check_ingress_frame(cfg: WsConfig, frame_bytes: Int, within_rate_limit: Bool, schema_valid: Bool) -> IngressDecision
[taut-ws] TautWs.Protocol.decide_outbound_enqueue :: pub fn decide_outbound_enqueue(cfg: WsConfig, policy: OverflowPolicy, queued: Int, is_closed: Bool) -> OutboundDecision
[taut-ws] TautWs.Protocol.default_hibernatable_config :: pub fn default_hibernatable_config() -> WsConfig
[taut-ws] TautWs.Protocol.default_scoped_config :: pub fn default_scoped_config() -> WsConfig
[taut-ws] TautWs.Protocol.heartbeat_should_close :: pub fn heartbeat_should_close(cfg: WsConfig, missed_pongs: Int) -> Bool
[taut-ws] TautWs.Protocol.is_sendable_close_code :: pub fn is_sendable_close_code(code: Int) -> Bool
[taut-ws] TautWs.Protocol.preserves_in_memory_scope :: pub fn preserves_in_memory_scope(mode: WsMode) -> Bool
[taut-ws] TautWs.Protocol.sanitize_close_code :: pub fn sanitize_close_code(code: Int) -> Int
