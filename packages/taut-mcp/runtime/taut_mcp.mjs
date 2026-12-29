/**
 * Taut Tier-2 Package (`taut-mcp`) — Zero-Dependency Typed MCP JSON-RPC 2.0 Server & Client Toolkit
 * (`runtime/taut_mcp.mjs`)
 *
 * Features:
 *   1. Built on Taut `<Type>.schema` wire codecs + JSON Schema Draft-07/2020-12 generation.
 *   2. `TautAi` tool policy classification (`ReadOnly` vs `Mutating` / `HighRisk` requiring
 *      out-of-band human approval bound to exact `(proposal_id, arg_hash, policy_revision, max_cost_cents)`
 *      + mandatory `OpKey`).
 *   3. Strict ingress size caps (max message bytes, nesting depth, total nodes, max string bytes,
 *      prototype-pollution key rejection).
 *   4. Automatic `Secret(a)` and sensitive-key redaction (`Secret(<redacted>)`) across tool outputs,
 *      errors, and logs.
 *   5. Content-Length (`Content-Length: N\r\n\r\n<json>`) + JSONL (`<json>\n`) stdio framing AND
 *      Fetch-standard HTTP JSON-RPC 2.0 server & client transports (`0` npm deps; Bun & Node parity).
 */

import { canonicalJson, computeArgHashSync, isSecretLike } from "../../taut-ai/runtime/taut_ai.mjs";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
export const REDACTION_PLACEHOLDER = "Secret(<redacted>)";

export const JSONRPC_ERR = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  PAYLOAD_TOO_LARGE: -32001,
  APPROVAL_REQUIRED: -32002,
  POLICY_DENIED: -32003,
  TOO_MANY_PENDING_APPROVALS: -32004,
});

export const DEFAULT_MAX_PENDING_APPROVALS = 128;

export const DEFAULT_INGRESS_CAPS = Object.freeze({
  maxMessageBytes: 1_048_576,
  maxDepth: 32,
  maxNodes: 250_000,
  maxStringBytes: 262_144,
});

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const DEFAULT_SENSITIVE_KEYS = new Set([
  "secret",
  "api_key",
  "apikey",
  "authorization",
  "token",
  "access_token",
  "refresh_token",
  "password",
  "private_key",
  "x-api-key",
  "x-goog-api-key",
]);

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });

// =============================================================================
// 1. Secret(a) & Sensitive-Key Redaction
// =============================================================================

export function redactSecrets(value, opts = {}, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (isSecretLike(value)) return REDACTION_PLACEHOLDER;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactSecrets(item, opts, seen));
    }
    const extraKeys = opts.sensitiveKeys instanceof Set ? opts.sensitiveKeys : null;
    const out = {};
    for (const k of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      const lk = k.toLowerCase();
      if (DEFAULT_SENSITIVE_KEYS.has(lk) || (extraKeys && extraKeys.has(lk))) {
        out[k] = REDACTION_PLACEHOLDER;
      } else {
        out[k] = redactSecrets(value[k], opts, seen);
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

// =============================================================================
// 2. Strict Bounded Ingress JSON Parser
// =============================================================================

export class McpIngressError extends Error {
  constructor(code, kind, message) {
    super(message);
    this.name = "McpIngressError";
    this.code = code;
    this.kind = kind;
  }
}

function validateParsedLimits(val, caps, depth, state) {
  if (depth > caps.maxDepth) {
    throw new McpIngressError(JSONRPC_ERR.INVALID_PARAMS, "DepthLimitExceeded", `JSON nesting depth exceeded ${caps.maxDepth}`);
  }
  state.nodes++;
  if (state.nodes > caps.maxNodes) {
    throw new McpIngressError(JSONRPC_ERR.PAYLOAD_TOO_LARGE, "NodeLimitExceeded", `JSON node count exceeded ${caps.maxNodes}`);
  }
  if (typeof val === "string") {
    if (TEXT_ENCODER.encode(val).byteLength > caps.maxStringBytes) {
      throw new McpIngressError(JSONRPC_ERR.PAYLOAD_TOO_LARGE, "StringTooLarge", `JSON string exceeded ${caps.maxStringBytes} bytes`);
    }
    return;
  }
  if (val === null || typeof val !== "object") return;
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      validateParsedLimits(val[i], caps, depth + 1, state);
    }
    return;
  }
  for (const k of Object.keys(val)) {
    if (FORBIDDEN_KEYS.has(k)) {
      throw new McpIngressError(JSONRPC_ERR.INVALID_PARAMS, "PrototypePollution", `Forbidden property '${k}'`);
    }
    validateParsedLimits(val[k], caps, depth + 1, state);
  }
}

export function parseBoundedMcpJson(input, capsIn = DEFAULT_INGRESS_CAPS) {
  const caps = { ...DEFAULT_INGRESS_CAPS, ...capsIn };
  let text;
  if (input instanceof Uint8Array) {
    if (input.byteLength > caps.maxMessageBytes) {
      throw new McpIngressError(
        JSONRPC_ERR.PAYLOAD_TOO_LARGE,
        "PayloadTooLarge",
        `Message byte length ${input.byteLength} exceeds cap ${caps.maxMessageBytes}`,
      );
    }
    try {
      text = TEXT_DECODER.decode(input);
    } catch {
      throw new McpIngressError(JSONRPC_ERR.PARSE_ERROR, "InvalidUtf8", "Invalid UTF-8 payload");
    }
  } else if (typeof input === "string") {
    const byteLen = TEXT_ENCODER.encode(input).byteLength;
    if (byteLen > caps.maxMessageBytes) {
      throw new McpIngressError(
        JSONRPC_ERR.PAYLOAD_TOO_LARGE,
        "PayloadTooLarge",
        `Message byte length ${byteLen} exceeds cap ${caps.maxMessageBytes}`,
      );
    }
    text = input;
  } else {
    throw new McpIngressError(JSONRPC_ERR.PARSE_ERROR, "InvalidInput", "Expected string or Uint8Array");
  }

  let parsed;
  try {
    parsed = JSON.parse(text, (key, value) => {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new McpIngressError(JSONRPC_ERR.INVALID_PARAMS, "PrototypePollution", `Forbidden property '${key}'`);
      }
      return value;
    });
  } catch (err) {
    if (err instanceof McpIngressError) throw err;
    throw new McpIngressError(
      JSONRPC_ERR.PARSE_ERROR,
      "MalformedJson",
      `Malformed JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  validateParsedLimits(parsed, caps, 0, { nodes: 0 });
  return parsed;
}

// =============================================================================
// 3. JSON Schema Generation + Taut `<Type>.schema` Validation
// =============================================================================

export function tautSchemaToJsonSchema(spec) {
  if (!spec || typeof spec !== "object") {
    return { type: "object", properties: {}, required: [], additionalProperties: false };
  }
  if (spec.type === "object" && spec.properties) {
    return {
      type: "object",
      ...(spec.title ? { title: String(spec.title) } : {}),
      ...(spec.description ? { description: String(spec.description) } : {}),
      properties: spec.properties,
      required: Array.isArray(spec.required) ? spec.required : [],
      additionalProperties: spec.additionalProperties === true,
    };
  }
  const fields = Array.isArray(spec.fields) ? spec.fields : [];
  const properties = {};
  const required = [];
  for (const f of fields) {
    const kind = String(f.type || f.kind || "string").toLowerCase();
    let prop;
    if (kind === "int" || kind === "integer") {
      prop = { type: "integer" };
    } else if (kind === "float64" || kind === "number") {
      prop = { type: "number" };
    } else if (kind === "bool" || kind === "boolean") {
      prop = { type: "boolean" };
    } else if (kind === "array") {
      prop = { type: "array", items: f.items ?? { type: "string" } };
    } else if (kind === "object") {
      prop = { type: "object" };
    } else {
      prop = { type: "string" };
    }
    if (f.description) prop.description = String(f.description);
    if (typeof f.minimum === "number") prop.minimum = f.minimum;
    if (typeof f.maximum === "number") prop.maximum = f.maximum;
    if (typeof f.minLength === "number") prop.minLength = f.minLength;
    if (typeof f.maxLength === "number") prop.maxLength = f.maxLength;
    properties[String(f.name)] = prop;
    if (f.required !== false) required.push(String(f.name));
  }
  return {
    type: "object",
    ...(spec.title ? { title: String(spec.title) } : {}),
    ...(spec.description ? { description: String(spec.description) } : {}),
    properties,
    required,
    additionalProperties: spec.additionalProperties === true,
  };
}

export function validateWithTautSchema(tautSchema, rawValue, capsIn = DEFAULT_INGRESS_CAPS) {
  const caps = { ...DEFAULT_INGRESS_CAPS, ...capsIn };
  if (!tautSchema || typeof tautSchema._decode !== "function") {
    return { ok: true, value: rawValue };
  }
  const budget = {
    depth: 0,
    maxDepth: caps.maxDepth,
    nodes: 0,
    maxNodes: caps.maxNodes,
    bytes: 0,
    maxBytes: caps.maxMessageBytes,
    errors: [],
  };
  let res;
  try {
    res = tautSchema._decode(rawValue, budget, "$");
  } catch (err) {
    return {
      ok: false,
      errors: [
        {
          kind: "SchemaException",
          path: "$",
          message: err instanceof Error ? err.message : String(err),
        },
      ],
    };
  }
  if (res && typeof res === "object" && Object.prototype.hasOwnProperty.call(res, "ok")) {
    if (res.ok === true) {
      return { ok: true, value: res.value };
    }
    const rawErrors = Array.isArray(res.errors) ? res.errors : [];
    return {
      ok: false,
      errors:
        rawErrors.length > 0
          ? rawErrors.map((e) => ({
              kind: String(e?.kind ?? "SchemaError"),
              path: Array.isArray(e?.path) ? e.path.join(".") || "$" : String(e?.path ?? "$"),
              message: String(e?.message ?? "Schema validation failed"),
            }))
          : [{ kind: "SchemaError", path: "$", message: String(res.message ?? "Schema validation failed") }],
    };
  }
  if (budget.errors && budget.errors.length > 0) {
    return {
      ok: false,
      errors: budget.errors.map((e) => ({
        kind: String(e?.kind ?? "SchemaError"),
        path: String(e?.path ?? "$"),
        message: String(e?.message ?? "Schema validation failed"),
      })),
    };
  }
  return { ok: true, value: res };
}

// =============================================================================
// 4. Content-Length & JSONL Stdio Framing
// =============================================================================

export function encodeContentLengthFrame(obj) {
  const body = JSON.stringify(obj);
  const bodyBytes = TEXT_ENCODER.encode(body);
  const header = TEXT_ENCODER.encode(`Content-Length: ${bodyBytes.byteLength}\r\n\r\n`);
  const out = new Uint8Array(header.byteLength + bodyBytes.byteLength);
  out.set(header, 0);
  out.set(bodyBytes, header.byteLength);
  return out;
}

export function encodeJsonlFrame(obj) {
  return TEXT_ENCODER.encode(`${JSON.stringify(obj)}\n`);
}

function concatBytes(a, b) {
  if (a.byteLength === 0) return b;
  if (b.byteLength === 0) return a;
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

function indexOfSubsequence(buf, seq) {
  outer: for (let i = 0; i <= buf.byteLength - seq.byteLength; i++) {
    for (let j = 0; j < seq.byteLength; j++) {
      if (buf[i + j] !== seq[j]) continue outer;
    }
    return i;
  }
  return -1;
}

const CRLF_CRLF = new Uint8Array([13, 10, 13, 10]);
const LF_LF = new Uint8Array([10, 10]);

/**
 * Streaming auto-detecting MCP stdio frame parser supporting BOTH:
 *   - `Content-Length: N\r\n\r\n<utf8-json>`
 *   - Newline-delimited JSONL (`<json>\n`)
 * Enforces `caps.maxMessageBytes` BEFORE buffering oversized payloads!
 */
export function createStdioFrameParser({ caps = DEFAULT_INGRESS_CAPS, onMessage, onError }) {
  const effCaps = { ...DEFAULT_INGRESS_CAPS, ...caps };
  let buf = new Uint8Array(0);

  function push(chunk) {
    try {
      const bytes = chunk instanceof Uint8Array ? chunk : TEXT_ENCODER.encode(String(chunk));
      if (buf.byteLength + bytes.byteLength > effCaps.maxMessageBytes + 4096) {
        buf = new Uint8Array(0);
        if (onError) {
          onError(
            new McpIngressError(
              JSONRPC_ERR.PAYLOAD_TOO_LARGE,
              "PayloadTooLarge",
              `Buffered stdio frame exceeds cap ${effCaps.maxMessageBytes}`,
            ),
          );
        }
        return;
      }
      buf = concatBytes(buf, bytes);
      drain();
    } catch (err) {
      buf = new Uint8Array(0);
      if (onError) {
        onError(
          err instanceof McpIngressError
            ? err
            : new McpIngressError(
                JSONRPC_ERR.PARSE_ERROR,
                "FramingError",
                err instanceof Error ? err.message : String(err),
              ),
        );
      }
    }
  }

  function drain() {
    while (buf.byteLength > 0) {
      // Trim leading whitespace (\r, \n, space, tab)
      let start = 0;
      while (start < buf.byteLength && (buf[start] === 13 || buf[start] === 10 || buf[start] === 32 || buf[start] === 9)) {
        start++;
      }
      if (start > 0) buf = buf.slice(start);
      if (buf.byteLength === 0) return;

      // JSONL frame starts with '{' or '['
      if (buf[0] === 123 || buf[0] === 91) {
        const nl = buf.indexOf(10);
        if (nl === -1) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        try {
          const msg = parseBoundedMcpJson(line, effCaps);
          onMessage(msg, "jsonl");
        } catch (err) {
          if (onError) onError(err);
        }
        continue;
      }

      // Content-Length header framing
      let sepIdx = indexOfSubsequence(buf, CRLF_CRLF);
      let sepLen = 4;
      if (sepIdx === -1) {
        sepIdx = indexOfSubsequence(buf, LF_LF);
        sepLen = 2;
      }
      if (sepIdx === -1) {
        if (buf.byteLength > 8192) {
          buf = new Uint8Array(0);
          if (onError) {
            onError(new McpIngressError(JSONRPC_ERR.PARSE_ERROR, "InvalidHeader", "Unterminated MCP stdio header"));
          }
        }
        return;
      }

      let headerText;
      try {
        headerText = TEXT_DECODER.decode(buf.slice(0, sepIdx));
      } catch {
        buf = buf.slice(sepIdx + sepLen);
        if (onError) {
          onError(new McpIngressError(JSONRPC_ERR.PARSE_ERROR, "InvalidUtf8Header", "Invalid UTF-8 in MCP stdio header"));
        }
        continue;
      }
      const m = /content-length\s*:\s*(\d+)/i.exec(headerText);
      if (!m) {
        buf = buf.slice(sepIdx + sepLen);
        if (onError) {
          onError(new McpIngressError(JSONRPC_ERR.PARSE_ERROR, "MissingContentLength", "Missing Content-Length header"));
        }
        continue;
      }
      const contentLen = Number.parseInt(m[1], 10);
      if (!Number.isSafeInteger(contentLen) || contentLen < 0 || contentLen > effCaps.maxMessageBytes) {
        buf = new Uint8Array(0);
        if (onError) {
          onError(
            new McpIngressError(
              JSONRPC_ERR.PAYLOAD_TOO_LARGE,
              "PayloadTooLarge",
              `Content-Length ${contentLen} exceeds cap ${effCaps.maxMessageBytes}`,
            ),
          );
        }
        return;
      }
      const totalNeeded = sepIdx + sepLen + contentLen;
      if (buf.byteLength < totalNeeded) return;
      const bodyBytes = buf.slice(sepIdx + sepLen, totalNeeded);
      buf = buf.slice(totalNeeded);
      try {
        const msg = parseBoundedMcpJson(bodyBytes, effCaps);
        onMessage(msg, "content-length");
      } catch (err) {
        if (onError) onError(err);
      }
    }
  }

  return { push };
}

// =============================================================================
// 5. Guarded Typed MCP JSON-RPC 2.0 Server
// =============================================================================

function normalizePolicy(policy) {
  if (policy === "ReadOnly" || policy === "Mutating" || policy === "HighRisk") return policy;
  // Fail-closed default: unknown or omitted policy requires human approval!
  return "Mutating";
}

function parseNonNegSafeInt(val, fallback) {
  if (val === undefined) return fallback;
  if (typeof val !== "number" || !Number.isSafeInteger(val) || val < 0) {
    throw new TypeError(`Expected finite non-negative safe integer, got ${String(val)}`);
  }
  return val;
}

function parsePosSafeInt(val, fallback) {
  if (val === undefined) return fallback;
  if (typeof val !== "number" || !Number.isSafeInteger(val) || val < 1) {
    throw new TypeError(`Expected finite positive safe integer, got ${String(val)}`);
  }
  return val;
}

export function createMcpToolkitServer(options = {}) {
  const serverInfo = {
    name: String(options.name || "taut-mcp-server"),
    version: String(options.version || "0.1.0"),
  };
  const caps = { ...DEFAULT_INGRESS_CAPS, ...(options.caps || {}) };
  const budgetCapCents = parseNonNegSafeInt(options.budgetCapCents, 10_000);
  const maxSteps = parsePosSafeInt(options.maxSteps, 100);
  const policyRevision = parsePosSafeInt(options.policyRevision, 1);
  const maxPendingApprovals = parsePosSafeInt(options.maxPendingApprovals, DEFAULT_MAX_PENDING_APPROVALS);
  const installId = String(options.installId || "taut-mcp-install-0");

  let spentCents = 0;
  let stepsTaken = 0;
  let nextOpSeq = 0;
  const tools = new Map();
  const pendingApprovals = new Map(); // proposal_id -> { proposalId, toolName, policy, args, argHash, estimatedCostCents, policyRevision, opKey }
  const approvedTokens = new Map(); // proposal_id -> { proposalId, argHash, maxCostCents, policyRevision, approverId, opKey }

  function registerTool(def) {
    if (!def || typeof def.name !== "string" || !def.name.trim()) {
      throw new TypeError("MCP tool requires a non-empty string 'name'");
    }
    if (typeof def.handler !== "function") {
      throw new TypeError(`MCP tool '${def.name}' requires a handler function`);
    }
    const policy = normalizePolicy(def.policy);
    const estimatedCostCents = parseNonNegSafeInt(def.estimatedCostCents, 0);
    const inputSchema = def.inputSchema
      ? tautSchemaToJsonSchema(def.inputSchema)
      : tautSchemaToJsonSchema(def.schemaSpec);
    tools.set(def.name, {
      name: def.name,
      description: String(def.description || ""),
      policy,
      estimatedCostCents,
      tautSchema: def.tautSchema || null,
      inputSchema,
      handler: def.handler,
    });
    return api;
  }

  /**
   * Out-of-band authenticated human approval channel (mirroring `TautAi.Guard.on_human_approval`).
   * NEVER reachable from untrusted LLM JSON-RPC `tools/call` params!
   */
  function submitHumanApproval(msg) {
    if (!msg || typeof msg !== "object") {
      return { ok: false, reason: "ApprovalMismatch" };
    }
    const proposalId = typeof msg.proposal_id === "string" ? msg.proposal_id : "";
    const pending = pendingApprovals.get(proposalId);
    if (!pending) {
      return { ok: false, reason: "NoPendingProposal" };
    }
    const msgPolicyRev = msg.policy_revision;
    if (
      typeof msg.arg_hash !== "string" ||
      msg.arg_hash !== pending.argHash ||
      typeof msgPolicyRev !== "number" ||
      !Number.isSafeInteger(msgPolicyRev) ||
      msgPolicyRev !== pending.policyRevision ||
      msgPolicyRev !== policyRevision
    ) {
      return { ok: false, reason: "ApprovalMismatch" };
    }
    if (msg.decision === "Denied") {
      pendingApprovals.delete(pending.proposalId);
      approvedTokens.delete(pending.proposalId);
      return { ok: false, reason: "ApprovalDenied" };
    }
    if (msg.decision !== "Approved") {
      return { ok: false, reason: "ApprovalMismatch" };
    }
    const maxCost = msg.max_cost_cents;
    if (
      typeof maxCost !== "number" ||
      !Number.isSafeInteger(maxCost) ||
      maxCost < 0 ||
      maxCost < pending.estimatedCostCents
    ) {
      return { ok: false, reason: "ApprovalMismatch" };
    }
    if (typeof msg.approver_id !== "string" || !msg.approver_id.trim()) {
      return { ok: false, reason: "ApprovalMismatch" };
    }
    approvedTokens.set(pending.proposalId, {
      proposalId: pending.proposalId,
      argHash: pending.argHash,
      maxCostCents: maxCost,
      policyRevision: msgPolicyRev,
      approverId: msg.approver_id,
      opKey: pending.opKey,
    });
    return { ok: true, opKey: pending.opKey, proposalId: pending.proposalId, argHash: pending.argHash };
  }

  function makeRpcOk(id, result) {
    return { jsonrpc: "2.0", id, result: redactSecrets(result) };
  }

  function makeRpcErr(id, code, message, data) {
    const errObj = { code, message: String(message) };
    if (data !== undefined) errObj.data = redactSecrets(data);
    return { jsonrpc: "2.0", id: id ?? null, error: errObj };
  }

  async function handleRequest(req) {
    if (!req || typeof req !== "object" || Array.isArray(req)) {
      return makeRpcErr(null, JSONRPC_ERR.INVALID_REQUEST, "JSON-RPC request must be an object");
    }
    const id = Object.prototype.hasOwnProperty.call(req, "id") ? req.id : null;
    if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
      return makeRpcErr(id, JSONRPC_ERR.INVALID_REQUEST, "Invalid JSON-RPC 2.0 envelope");
    }

    if (req.method === "initialize") {
      return makeRpcOk(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo,
      });
    }

    if (req.method === "notifications/initialized") {
      return null;
    }

    if (req.method === "ping") {
      return makeRpcOk(id, {});
    }

    if (req.method === "tools/list") {
      const list = [];
      for (const t of tools.values()) {
        list.push({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: {
            readOnlyHint: t.policy === "ReadOnly",
            destructiveHint: t.policy !== "ReadOnly",
            tautPolicy: t.policy,
            estimatedCostCents: t.estimatedCostCents,
          },
        });
      }
      return makeRpcOk(id, { tools: list });
    }

    if (req.method === "tools/call") {
      const params = req.params;
      if (!params || typeof params !== "object" || Array.isArray(params)) {
        return makeRpcErr(id, JSONRPC_ERR.INVALID_PARAMS, "tools/call requires params object");
      }
      const name = params.name;
      if (typeof name !== "string" || !tools.has(name)) {
        return makeRpcErr(id, JSONRPC_ERR.METHOD_NOT_FOUND, `Unknown tool: ${String(name)}`);
      }
      const tool = tools.get(name);
      const rawArgs = params.arguments ?? {};
      if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
        return makeRpcErr(id, JSONRPC_ERR.INVALID_PARAMS, "Tool arguments must be an object");
      }

      // 1. Validate with Taut `<Type>.schema` if attached.
      const valRes = validateWithTautSchema(tool.tautSchema, rawArgs, caps);
      if (!valRes.ok) {
        return makeRpcErr(id, JSONRPC_ERR.INVALID_PARAMS, "Schema validation failed", {
          errors: valRes.errors,
        });
      }
      const validatedArgs = valRes.value;

      // 2. Enforce step cap & budget cap.
      if (stepsTaken >= maxSteps) {
        return makeRpcErr(id, JSONRPC_ERR.POLICY_DENIED, "StepCapExceeded", {
          stepsTaken,
          maxSteps,
        });
      }
      if (tool.estimatedCostCents > budgetCapCents - spentCents) {
        return makeRpcErr(id, JSONRPC_ERR.POLICY_DENIED, "BudgetExceeded", {
          estimatedCostCents: tool.estimatedCostCents,
          remainingBudgetCents: budgetCapCents - spentCents,
        });
      }

      const argHash = computeArgHashSync(tool.name, rawArgs);
      const proposalId = typeof params._meta?.proposal_id === "string" && params._meta.proposal_id
        ? params._meta.proposal_id
        : `mcp-prop-${nextOpSeq}`;

      // 3. Enforce split-channel approval for Mutating / HighRisk tools!
      // Any approval fields embedded inside `params` or `arguments` are IGNORED —
      // ONLY out-of-band `submitHumanApproval(...)` grants execution!
      let opKey = null;
      if (tool.policy !== "ReadOnly") {
        const approval = approvedTokens.get(proposalId);
        if (
          !approval ||
          approval.argHash !== argHash ||
          approval.policyRevision !== policyRevision ||
          typeof approval.maxCostCents !== "number" ||
          !Number.isSafeInteger(approval.maxCostCents) ||
          approval.maxCostCents < 0 ||
          approval.maxCostCents < tool.estimatedCostCents
        ) {
          if (!pendingApprovals.has(proposalId)) {
            if (pendingApprovals.size >= maxPendingApprovals) {
              return makeRpcErr(
                id,
                JSONRPC_ERR.TOO_MANY_PENDING_APPROVALS,
                `Too many pending human approvals (cap ${maxPendingApprovals})`,
                {
                  kind: "TooManyPendingApprovals",
                  pendingCount: pendingApprovals.size,
                  maxPendingApprovals,
                },
              );
            }
            const issuedKey = { install_id: installId, seq: nextOpSeq++ };
            pendingApprovals.set(proposalId, {
              proposalId,
              toolName: tool.name,
              policy: tool.policy,
              args: rawArgs,
              argHash,
              estimatedCostCents: tool.estimatedCostCents,
              policyRevision,
              opKey: issuedKey,
            });
          }
          const pending = pendingApprovals.get(proposalId);
          return makeRpcErr(id, JSONRPC_ERR.APPROVAL_REQUIRED, `Human approval required for ${tool.policy} tool '${tool.name}'`, {
            proposal_id: pending.proposalId,
            tool_name: pending.toolName,
            tool_kind: pending.policy,
            arg_hash: pending.argHash,
            estimated_cost_cents: pending.estimatedCostCents,
            policy_revision: pending.policyRevision,
            op_key: pending.opKey,
          });
        }
        // Consume single-use approval token & bind mandatory OpKey
        approvedTokens.delete(proposalId);
        pendingApprovals.delete(proposalId);
        opKey = approval.opKey;
      }

      // 4. Execute tool & reconcile budget/steps; redact all secrets in output!
      stepsTaken++;
      spentCents = Math.min(budgetCapCents, spentCents + tool.estimatedCostCents);
      try {
        const rawOut = await tool.handler(validatedArgs, {
          toolName: tool.name,
          policy: tool.policy,
          argHash,
          opKey,
          canonicalArgsJson: canonicalJson(rawArgs),
        });
        const safeOut = redactSecrets(rawOut);
        return makeRpcOk(id, {
          content: [{ type: "text", text: JSON.stringify(safeOut) }],
          structuredContent: safeOut,
          isError: false,
          ...(opKey ? { _meta: { op_key: opKey, arg_hash: argHash } } : {}),
        });
      } catch (err) {
        const safeErr = redactSecrets({
          error: err instanceof Error ? err.message : String(err),
        });
        return makeRpcOk(id, {
          content: [{ type: "text", text: JSON.stringify(safeErr) }],
          structuredContent: safeErr,
          isError: true,
        });
      }
    }

    return makeRpcErr(id, JSONRPC_ERR.METHOD_NOT_FOUND, `Unknown MCP method: ${req.method}`);
  }

  async function handleRawJson(rawInput) {
    try {
      const req = parseBoundedMcpJson(rawInput, caps);
      return await handleRequest(req);
    } catch (err) {
      if (err instanceof McpIngressError) {
        return makeRpcErr(null, err.code, err.message, { kind: err.kind });
      }
      return makeRpcErr(null, JSONRPC_ERR.INTERNAL_ERROR, err instanceof Error ? err.message : String(err));
    }
  }

  const api = {
    serverInfo,
    caps,
    registerTool,
    submitHumanApproval,
    handleRequest,
    handleRawJson,
    getState() {
      return {
        spentCents,
        budgetCapCents,
        remainingBudgetCents: budgetCapCents - spentCents,
        stepsTaken,
        maxSteps,
        policyRevision,
        pendingCount: pendingApprovals.size,
        maxPendingApprovals,
      };
    },
  };

  if (Array.isArray(options.tools)) {
    for (const t of options.tools) registerTool(t);
  }

  return api;
}

// =============================================================================
// 6. Fetch-Standard HTTP JSON-RPC 2.0 Server & Client Transports
// =============================================================================

function normalizeOriginHeader(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.origin === "null") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function isOriginAllowed(request, opts) {
  const rawOrigin = request.headers.get("origin");
  if (rawOrigin === null) {
    return opts.requireOrigin !== true;
  }
  const normalized = normalizeOriginHeader(rawOrigin);
  if (!normalized) return false;

  if (typeof opts.allowedOrigins === "function") {
    return opts.allowedOrigins(normalized, request) === true;
  }
  if (opts.allowedOrigins !== undefined) {
    const list = opts.allowedOrigins instanceof Set ? opts.allowedOrigins : new Set(
      Array.isArray(opts.allowedOrigins)
        ? opts.allowedOrigins.map((o) => normalizeOriginHeader(o)).filter(Boolean)
        : [],
    );
    return list.has(normalized);
  }
  // Fail-closed default: reject any foreign Origin unless it exactly matches the request URL origin!
  const requestOrigin = normalizeOriginHeader(request.url);
  return requestOrigin !== null && normalized === requestOrigin;
}

async function readStreamedBodyWithCap(request, maxBytes) {
  if (!request.body) {
    return { ok: true, bytes: new Uint8Array(0) };
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += chunk.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel("PayloadTooLarge");
        } catch {}
        return { ok: false, byteLength: total };
      }
      chunks.push(chunk);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
  if (chunks.length === 0) return { ok: true, bytes: new Uint8Array(0) };
  if (chunks.length === 1) return { ok: true, bytes: chunks[0] };
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return { ok: true, bytes: out };
}

export function createMcpHttpHandler(server, opts = {}) {
  const caps = { ...server.caps, ...(opts.caps || {}) };
  const maxBodyBytes =
    opts.maxBodyBytes !== undefined
      ? parseNonNegSafeInt(opts.maxBodyBytes, caps.maxMessageBytes)
      : caps.maxMessageBytes;

  function make413Response(actualBytes) {
    const errResp = {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: JSONRPC_ERR.PAYLOAD_TOO_LARGE,
        message: `HTTP MCP body ${actualBytes} exceeds cap ${maxBodyBytes}`,
      },
    };
    return new Response(JSON.stringify(errResp), {
      status: 413,
      headers: { "content-type": "application/json" },
    });
  }

  return async function handleHttpRequest(request) {
    if (request.method !== "POST") {
      return new Response(JSON.stringify({ error: "Method Not Allowed" }), {
        status: 405,
        headers: { "content-type": "application/json", allow: "POST" },
      });
    }
    if (!isOriginAllowed(request, opts)) {
      if (request.body && typeof request.body.cancel === "function") {
        try {
          await request.body.cancel("ForbiddenOrigin");
        } catch {}
      }
      return new Response(JSON.stringify({ error: "Forbidden Origin" }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }
    const rawCt = request.headers.get("content-type");
    const mediaType = typeof rawCt === "string" ? rawCt.split(";")[0].trim().toLowerCase() : "";
    if (mediaType !== "application/json") {
      if (request.body && typeof request.body.cancel === "function") {
        try {
          await request.body.cancel("UnsupportedMediaType");
        } catch {}
      }
      return new Response(JSON.stringify({ error: "Unsupported Media Type" }), {
        status: 415,
        headers: { "content-type": "application/json" },
      });
    }
    const clHeader = request.headers.get("content-length");
    if (clHeader !== null) {
      const clTrim = clHeader.trim();
      if (!/^\d+$/.test(clTrim)) {
        return new Response(JSON.stringify({ error: "Invalid Content-Length" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      const declaredLen = Number(clTrim);
      if (!Number.isSafeInteger(declaredLen) || declaredLen > maxBodyBytes) {
        if (request.body && typeof request.body.cancel === "function") {
          try {
            await request.body.cancel("PayloadTooLarge");
          } catch {}
        }
        return make413Response(declaredLen);
      }
    }
    const bodyRes = await readStreamedBodyWithCap(request, maxBodyBytes);
    if (!bodyRes.ok) {
      return make413Response(bodyRes.byteLength);
    }
    const rpcResp = await server.handleRawJson(bodyRes.bytes);
    if (rpcResp === null) {
      return new Response(null, { status: 204 });
    }
    const status = rpcResp?.error?.code === JSONRPC_ERR.TOO_MANY_PENDING_APPROVALS ? 429 : 200;
    return new Response(JSON.stringify(rpcResp), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
}

export function createMcpHttpClient(options = {}) {
  const url = String(options.url || "http://127.0.0.1:8787/mcp");
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const baseHeaders = options.headers || {};
  const caps = { ...DEFAULT_INGRESS_CAPS, ...(options.caps || {}) };
  let nextId = 1;

  async function rpc(method, params) {
    const id = `mcp-http-${nextId++}`;
    const body = JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) });
    const resp = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...baseHeaders },
      body,
    });
    const rawBytes = new Uint8Array(await resp.arrayBuffer());
    if (resp.status === 413) {
      return { ok: false, error: { code: JSONRPC_ERR.PAYLOAD_TOO_LARGE, message: "HTTP 413 Payload Too Large" } };
    }
    const parsed = parseBoundedMcpJson(rawBytes, caps);
    if (parsed.error) return { ok: false, error: parsed.error };
    return { ok: true, value: parsed.result };
  }

  return {
    initialize(clientInfo = { name: "taut-mcp-client", version: "0.1.0" }) {
      return rpc("initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo });
    },
    ping() {
      return rpc("ping");
    },
    listTools() {
      return rpc("tools/list");
    },
    async callTool(name, args = {}, opts = {}) {
      const params = {
        name,
        arguments: args,
        ...(opts.proposalId ? { _meta: { proposal_id: opts.proposalId } } : {}),
      };
      const res = await rpc("tools/call", params);
      if (!res.ok) return res;
      if (opts.outputTautSchema && res.value && !res.value.isError) {
        const val = validateWithTautSchema(opts.outputTautSchema, res.value.structuredContent, caps);
        if (!val.ok) {
          return { ok: false, error: { code: JSONRPC_ERR.INVALID_PARAMS, message: "Output schema mismatch", data: val.errors } };
        }
        return { ok: true, value: { ...res.value, decoded: val.value } };
      }
      return res;
    },
  };
}

/**
 * In-memory framed stdio client/server harness (`content-length` or `jsonl`),
 * exercising the exact byte-level stdio framer & parser on BOTH Bun and Node!
 */
export function createFramedStdioClient(server, opts = {}) {
  const framing = opts.framing === "jsonl" ? "jsonl" : "content-length";
  const caps = { ...server.caps, ...(opts.caps || {}) };
  let nextId = 1;
  const pending = new Map();

  const clientParser = createStdioFrameParser({
    caps,
    onMessage(msg) {
      const key = String(msg?.id ?? "");
      const resolver = pending.get(key);
      if (resolver) {
        pending.delete(key);
        resolver(msg);
      }
    },
    onError(err) {
      for (const [k, resolveFn] of pending.entries()) {
        pending.delete(k);
        resolveFn({ jsonrpc: "2.0", id: k, error: { code: err.code ?? JSONRPC_ERR.PARSE_ERROR, message: err.message } });
      }
    },
  });

  const serverParser = createStdioFrameParser({
    caps,
    async onMessage(msg, detectedFraming) {
      const resp = await server.handleRequest(msg);
      if (resp === null) return;
      const outBytes = detectedFraming === "jsonl" ? encodeJsonlFrame(resp) : encodeContentLengthFrame(resp);
      // Feed response back to client parser in two split chunks to stress chunk-boundary reassembly!
      const mid = Math.max(1, Math.floor(outBytes.byteLength / 2));
      clientParser.push(outBytes.slice(0, mid));
      clientParser.push(outBytes.slice(mid));
    },
    onError(err) {
      const errResp = {
        jsonrpc: "2.0",
        id: null,
        error: { code: err.code ?? JSONRPC_ERR.PARSE_ERROR, message: err.message, data: { kind: err.kind } },
      };
      const outBytes = framing === "jsonl" ? encodeJsonlFrame(errResp) : encodeContentLengthFrame(errResp);
      clientParser.push(outBytes);
    },
  });

  function sendRpc(method, params) {
    const id = `mcp-stdio-${nextId++}`;
    const req = { jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) };
    const wireBytes = framing === "jsonl" ? encodeJsonlFrame(req) : encodeContentLengthFrame(req);
    return new Promise((resolvePromise) => {
      pending.set(id, (resp) => {
        if (resp.error) resolvePromise({ ok: false, error: resp.error });
        else resolvePromise({ ok: true, value: resp.result });
      });
      // Split across arbitrary chunk boundary to test incremental framing
      const split = Math.min(wireBytes.byteLength, 17);
      serverParser.push(wireBytes.slice(0, split));
      serverParser.push(wireBytes.slice(split));
    });
  }

  return {
    framing,
    initialize(clientInfo = { name: "taut-mcp-stdio-client", version: "0.1.0" }) {
      return sendRpc("initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo });
    },
    listTools() {
      return sendRpc("tools/list");
    },
    callTool(name, args = {}, callOpts = {}) {
      return sendRpc("tools/call", {
        name,
        arguments: args,
        ...(callOpts.proposalId ? { _meta: { proposal_id: callOpts.proposalId } } : {}),
      });
    },
    sendRawBytes(bytes) {
      return new Promise((resolvePromise) => {
        let settled = false;
        const localClientParser = createStdioFrameParser({
          caps,
          onMessage(msg) {
            if (!settled) {
              settled = true;
              resolvePromise(msg);
            }
          },
          onError(err) {
            if (!settled) {
              settled = true;
              resolvePromise({ jsonrpc: "2.0", id: null, error: { code: err.code, message: err.message } });
            }
          },
        });
        const oneShotServerParser = createStdioFrameParser({
          caps,
          async onMessage(msg, detected) {
            const resp = await server.handleRequest(msg);
            if (!resp) return;
            localClientParser.push(detected === "jsonl" ? encodeJsonlFrame(resp) : encodeContentLengthFrame(resp));
          },
          onError(err) {
            const errResp = {
              jsonrpc: "2.0",
              id: null,
              error: { code: err.code ?? JSONRPC_ERR.PARSE_ERROR, message: err.message, data: { kind: err.kind } },
            };
            localClientParser.push(framing === "jsonl" ? encodeJsonlFrame(errResp) : encodeContentLengthFrame(errResp));
          },
        });
        oneShotServerParser.push(bytes);
      });
    },
  };
}
