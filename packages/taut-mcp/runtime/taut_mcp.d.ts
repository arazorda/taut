export const MCP_PROTOCOL_VERSION: "2024-11-05";
export const REDACTION_PLACEHOLDER: "Secret(<redacted>)";

export const JSONRPC_ERR: Readonly<{
  PARSE_ERROR: -32700;
  INVALID_REQUEST: -32600;
  METHOD_NOT_FOUND: -32601;
  INVALID_PARAMS: -32602;
  INTERNAL_ERROR: -32603;
  PAYLOAD_TOO_LARGE: -32001;
  APPROVAL_REQUIRED: -32002;
  POLICY_DENIED: -32003;
  TOO_MANY_PENDING_APPROVALS: -32004;
}>;

export const DEFAULT_MAX_PENDING_APPROVALS: number;

export interface McpIngressCaps {
  maxMessageBytes?: number;
  maxDepth?: number;
  maxNodes?: number;
  maxStringBytes?: number;
}

export const DEFAULT_INGRESS_CAPS: Readonly<Required<McpIngressCaps>>;

export class McpIngressError extends Error {
  readonly code: number;
  readonly kind: string;
  constructor(code: number, kind: string, message: string);
}

export type ToolPolicyKind = "ReadOnly" | "Mutating" | "HighRisk";

export interface TautSchemaDescriptor {
  readonly _tautSchema: string;
  readonly _mode: string;
  _decode(raw: unknown, budget: Record<string, unknown>, path: string): unknown;
  _encode?(val: unknown, path: string): unknown;
}

export interface JsonSchemaFieldSpec {
  name: string;
  type?: "string" | "int" | "integer" | "float64" | "number" | "bool" | "boolean" | "array" | "object";
  description?: string;
  required?: boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  items?: Record<string, unknown>;
}

export interface JsonSchemaSpec {
  title?: string;
  description?: string;
  fields?: JsonSchemaFieldSpec[];
  additionalProperties?: boolean;
  type?: "object";
  properties?: Record<string, unknown>;
  required?: string[];
}

export interface McpToolExecutionContext {
  toolName: string;
  policy: ToolPolicyKind;
  argHash: string;
  opKey: { install_id: string; seq: number } | null;
  canonicalArgsJson: string;
}

export interface McpToolRegistration {
  name: string;
  description?: string;
  policy?: ToolPolicyKind;
  estimatedCostCents?: number;
  tautSchema?: TautSchemaDescriptor | null;
  schemaSpec?: JsonSchemaSpec;
  inputSchema?: JsonSchemaSpec;
  handler: (validatedArgs: any, ctx: McpToolExecutionContext) => unknown | Promise<unknown>;
}

export interface HumanApprovalInput {
  proposal_id: string;
  arg_hash: string;
  max_cost_cents: number;
  policy_revision: number;
  approver_id: string;
  decision: "Approved" | "Denied";
}

export interface McpToolkitServer {
  readonly serverInfo: { name: string; version: string };
  readonly caps: Required<McpIngressCaps>;
  registerTool(def: McpToolRegistration): McpToolkitServer;
  submitHumanApproval(msg: HumanApprovalInput): {
    ok: boolean;
    reason?: string;
    opKey?: { install_id: string; seq: number };
    proposalId?: string;
    argHash?: string;
  };
  handleRequest(req: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  handleRawJson(rawInput: string | Uint8Array): Promise<Record<string, unknown> | null>;
  getState(): {
    spentCents: number;
    budgetCapCents: number;
    remainingBudgetCents: number;
    stepsTaken: number;
    maxSteps: number;
    policyRevision: number;
    pendingCount: number;
    maxPendingApprovals: number;
  };
}

export function redactSecrets<T>(value: T, opts?: { sensitiveKeys?: Set<string> }): T;
export function parseBoundedMcpJson(input: string | Uint8Array, caps?: McpIngressCaps): unknown;
export function tautSchemaToJsonSchema(spec: JsonSchemaSpec | undefined): Record<string, unknown>;
export function validateWithTautSchema(
  tautSchema: TautSchemaDescriptor | null | undefined,
  rawValue: unknown,
  caps?: McpIngressCaps,
): { ok: true; value: unknown } | { ok: false; errors: Array<{ kind: string; path: string; message: string }> };

export function encodeContentLengthFrame(obj: unknown): Uint8Array;
export function encodeJsonlFrame(obj: unknown): Uint8Array;
export function createStdioFrameParser(opts: {
  caps?: McpIngressCaps;
  onMessage: (msg: unknown, framing: "content-length" | "jsonl") => void;
  onError?: (err: Error) => void;
}): { push(chunk: Uint8Array | string): void };

export function createMcpToolkitServer(options?: {
  name?: string;
  version?: string;
  caps?: McpIngressCaps;
  budgetCapCents?: number;
  maxSteps?: number;
  policyRevision?: number;
  maxPendingApprovals?: number;
  installId?: string;
  tools?: McpToolRegistration[];
}): McpToolkitServer;

export function createMcpHttpHandler(
  server: McpToolkitServer,
  opts?: {
    caps?: McpIngressCaps;
    maxBodyBytes?: number;
    allowedOrigins?: string[] | Set<string> | ((origin: string, request: Request) => boolean);
    requireOrigin?: boolean;
  },
): (request: Request) => Promise<Response>;

export interface McpRpcOutcome<T = any> {
  ok: boolean;
  value?: T;
  error?: { code: number; message: string; data?: any };
}

export interface McpClient {
  initialize(clientInfo?: { name: string; version: string }): Promise<McpRpcOutcome>;
  listTools(): Promise<McpRpcOutcome>;
  callTool(
    name: string,
    args?: Record<string, unknown>,
    opts?: { proposalId?: string; outputTautSchema?: TautSchemaDescriptor },
  ): Promise<McpRpcOutcome>;
}

export function createMcpHttpClient(options?: {
  url?: string;
  fetchImpl?: (...args: Parameters<typeof fetch>) => ReturnType<typeof fetch>;
  headers?: Record<string, string>;
  caps?: McpIngressCaps;
}): McpClient & { ping(): Promise<McpRpcOutcome> };

export function createFramedStdioClient(
  server: McpToolkitServer,
  opts?: { framing?: "content-length" | "jsonl"; caps?: McpIngressCaps },
): McpClient & {
  readonly framing: "content-length" | "jsonl";
  sendRawBytes(bytes: Uint8Array): Promise<Record<string, unknown>>;
};
