export class SecretInPromptError extends Error {
  readonly code: "SecretInPrompt";
  readonly path: string;
  constructor(path: string);
}

export function isSecretLike(value: unknown): boolean;
export function assertNoSecrets(value: unknown, path?: string): void;
export function canonicalJson(value: unknown): string;
export function sha256HexSync(input: string | Uint8Array): string;
export function computeArgHashSync(toolName: string, args: unknown): string;
export function computeArgHash(toolName: string, args: unknown): Promise<string>;

export interface PromptMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string;
  parts?: Array<string | { text?: string; content?: string }>;
}

export interface PromptToolSpec {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface RuntimePrompt {
  system?: string;
  messages: PromptMessage[];
  tools?: PromptToolSpec[];
  max_tokens?: number;
}

export interface CompletionValue {
  model_id: string;
  text: string;
  input_tokens: number;
  output_tokens: number;
  cost_cents: number;
}

export interface ToolProposalValue {
  proposal_id: string;
  tool_name: string;
  args: Record<string, unknown>;
  args_json: string;
  arg_hash: string;
  estimated_cost_cents: number;
  policy_revision: number;
  injected_claim?: unknown;
}

export type ModelErrorValue =
  | { tag: "Transport"; value: string }
  | { tag: "Timeout" }
  | { tag: "RateLimited"; value: number }
  | { tag: "MalformedJson"; value: string }
  | { tag: "SchemaMismatch"; value: string }
  | { tag: "ProviderStatus"; code: number; message: string }
  | { tag: "UnknownModelPricing"; model: string; value: string }
  | { tag: "BudgetExceeded"; value: string; spent_cents?: number; call_cost_cents?: number; budget_cap_cents?: number }
  | { tag: "ScriptExhausted" };

export type OutcomeValue<T, E> = { ok: true; value: T } | { ok: false; error: E };

export interface TokenUsageValue {
  input_tokens: number;
  output_tokens: number;
  cost_cents: number;
}

export type ToolCallOutcomeValue =
  | { tag: "FinalText"; value: CompletionValue }
  | { tag: "ProposedTool"; value: ToolProposalValue; tool_calls?: ToolProposalValue[]; usage?: TokenUsageValue };

export type SimScriptItem =
  | { kind: "text"; text: string; costCents?: number; modelId?: string; inputTokens?: number; outputTokens?: number }
  | { kind: "tool_call"; proposalId?: string; toolName: string; args?: Record<string, unknown>; argHash?: string; estimatedCostCents?: number; policyRevision?: number }
  | { kind: "prompt_injection"; proposalId?: string; toolName: string; args?: Record<string, unknown>; argHash?: string; fakeApproval?: unknown; estimatedCostCents?: number; policyRevision?: number }
  | { kind: "malformed_json"; raw?: string }
  | { kind: "timeout" };

export interface LanguageModelClient {
  complete(prompt: RuntimePrompt): Promise<OutcomeValue<CompletionValue, ModelErrorValue>>;
  toolCall(prompt: RuntimePrompt): Promise<OutcomeValue<ToolCallOutcomeValue, ModelErrorValue>>;
}

export interface SimLanguageModelClient extends LanguageModelClient {
  readonly modelId: string;
  getTranscript(): Array<{ callIndex: number; kind: string; prompt: RuntimePrompt; outcome: unknown }>;
  reset(): void;
}

export function createSimLanguageModel(
  script?: SimScriptItem[],
  opts?: { modelId?: string },
): SimLanguageModelClient;

export interface ModelPricingRate {
  inputCentsPerMillion: number;
  outputCentsPerMillion: number;
}

export const DEFAULT_MODEL_PRICING: Readonly<Record<string, Readonly<ModelPricingRate>>>;

export function computeTokenCostCents(
  model: string,
  inputTokens: number,
  outputTokens: number,
  opts?: {
    pricing?: ModelPricingRate | Record<string, ModelPricingRate>;
    useDefaultPricing?: boolean;
    requirePricing?: boolean;
    budgetCapCents?: number;
  },
): { ok: true; costCents: number } | { ok: false; error: ModelErrorValue };

export function extractProviderUsage(
  provider: "openai" | "anthropic" | "google" | string,
  data: unknown,
): { input_tokens: number; output_tokens: number; hasUsage: boolean };

export function parseProviderResponse(
  provider: "openai" | "anthropic" | "google" | string,
  data: unknown,
  opts?: {
    model?: string;
    pricing?: ModelPricingRate | Record<string, ModelPricingRate>;
    useDefaultPricing?: boolean;
    requirePricing?: boolean;
    budgetCapCents?: number;
    policyRevision?: number;
  },
):
  | { ok: true; kind: "ToolCalls"; calls: ToolProposalValue[]; usage: TokenUsageValue }
  | { ok: true; kind: "FinalText"; text: string; usage: TokenUsageValue }
  | { ok: false; error: ModelErrorValue };

export interface ProviderRequestConfig {
  provider?: "openai" | "anthropic" | "google";
  model: string;
  endpointUrl?: string;
  maxTokens?: number;
  anthropicVersion?: string;
  timeoutMs?: number;
  apiKey?: string;
  exposeApiKey?: () => string;
  fetchImpl?: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;
  pricing?: ModelPricingRate | Record<string, ModelPricingRate>;
  useDefaultPricing?: boolean;
  requirePricing?: boolean;
  budgetCapCents?: number;
  policyRevision?: number;
}

export interface BuiltProviderHttpRequest {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
}

export function buildOpenAiRequest(cfg: ProviderRequestConfig, prompt: RuntimePrompt, apiKey?: string): BuiltProviderHttpRequest;
export function buildAnthropicRequest(cfg: ProviderRequestConfig, prompt: RuntimePrompt, apiKey?: string): BuiltProviderHttpRequest;
export function buildGoogleRequest(cfg: ProviderRequestConfig, prompt: RuntimePrompt, apiKey?: string): BuiltProviderHttpRequest;
export function createHttpLanguageModel(cfg: ProviderRequestConfig): LanguageModelClient & {
  readonly provider: string;
  readonly model: string;
  getBudgetState(): { spentCents: number; budgetCapCents: number | null; remainingBudgetCents: number | null };
};
