// Taut Tier-2 Package (`taut-mcp`) — Zero-Dependency Typed MCP JSON-RPC 2.0 Server & Client Toolkit.

import { canonicalJson, computeArgHashSync, isSecretLike } from "../../taut-ai/runtime/taut_ai.mjs";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
export const REDACTION_PLACEHOLDER = "Secret(<redacted>)";
export const DEFAULT_MAX_PENDING_APPROVALS = 128;

export const JSONRPC_ERR = Object.freeze({
  PARSE_ERROR: -32700, INVALID_REQUEST: -32600, METHOD_NOT_FOUND: -32601, INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603, PAYLOAD_TOO_LARGE: -32001, APPROVAL_REQUIRED: -32002,
  POLICY_DENIED: -32003, TOO_MANY_PENDING_APPROVALS: -32004,
});

export const DEFAULT_INGRESS_CAPS = Object.freeze({
  maxMessageBytes: 1_048_576, maxDepth: 32, maxNodes: 250_000, maxStringBytes: 262_144,
});

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const DEFAULT_SENSITIVE_KEYS = new Set([
  "secret", "api_key", "apikey", "authorization", "token", "access_token",
  "refresh_token", "password", "private_key", "x-api-key", "x-goog-api-key",
]);
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });
const CRLF_CRLF = new Uint8Array([13, 10, 13, 10]);
const LF_LF = new Uint8Array([10, 10]);

export function redactSecrets(value, opts = {}, seen = new WeakSet()) {
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (isSecretLike(value)) return REDACTION_PLACEHOLDER;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => redactSecrets(item, opts, seen));
    const extraKeys = opts.sensitiveKeys instanceof Set ? opts.sensitiveKeys : null;
    const out = {};
    for (const k of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      const lk = k.toLowerCase();
      out[k] = DEFAULT_SENSITIVE_KEYS.has(lk) || extraKeys?.has(lk) ? REDACTION_PLACEHOLDER : redactSecrets(value[k], opts, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export class McpIngressError extends Error {
  constructor(code, kind, message) {
    super(message);
    this.name = "McpIngressError";
    this.code = code;
    this.kind = kind;
  }
}

function validateParsedLimits(val, caps, depth, state) {
  if (depth > caps.maxDepth) throw new McpIngressError(JSONRPC_ERR.INVALID_PARAMS, "DepthLimitExceeded", `JSON nesting depth exceeded ${caps.maxDepth}`);
  if (++state.nodes > caps.maxNodes) throw new McpIngressError(JSONRPC_ERR.PAYLOAD_TOO_LARGE, "NodeLimitExceeded", `JSON node count exceeded ${caps.maxNodes}`);
  if (typeof val === "string") {
    if (TEXT_ENCODER.encode(val).byteLength > caps.maxStringBytes) {
      throw new McpIngressError(JSONRPC_ERR.PAYLOAD_TOO_LARGE, "StringTooLarge", `JSON string exceeded ${caps.maxStringBytes} bytes`);
    }
    return;
  }
  if (val === null || typeof val !== "object") return;
  if (Array.isArray(val)) { for (const x of val) validateParsedLimits(x, caps, depth + 1, state); return; }
  for (const k of Object.keys(val)) {
    if (FORBIDDEN_KEYS.has(k)) throw new McpIngressError(JSONRPC_ERR.INVALID_PARAMS, "PrototypePollution", `Forbidden property '${k}'`);
    validateParsedLimits(val[k], caps, depth + 1, state);
  }
}

export function parseBoundedMcpJson(input, capsIn = DEFAULT_INGRESS_CAPS) {
  const caps = { ...DEFAULT_INGRESS_CAPS, ...capsIn };
  let text;
  if (input instanceof Uint8Array) {
    if (input.byteLength > caps.maxMessageBytes) throw new McpIngressError(JSONRPC_ERR.PAYLOAD_TOO_LARGE, "PayloadTooLarge", `Message byte length ${input.byteLength} exceeds cap ${caps.maxMessageBytes}`);
    try { text = TEXT_DECODER.decode(input); }
    catch { throw new McpIngressError(JSONRPC_ERR.PARSE_ERROR, "InvalidUtf8", "Invalid UTF-8 payload"); }
  } else if (typeof input === "string") {
    const byteLen = TEXT_ENCODER.encode(input).byteLength;
    if (byteLen > caps.maxMessageBytes) throw new McpIngressError(JSONRPC_ERR.PAYLOAD_TOO_LARGE, "PayloadTooLarge", `Message byte length ${byteLen} exceeds cap ${caps.maxMessageBytes}`);
    text = input;
  } else {
    throw new McpIngressError(JSONRPC_ERR.PARSE_ERROR, "InvalidInput", "Expected string or Uint8Array");
  }

  let parsed;
  try {
    parsed = JSON.parse(text, (key, value) => {
      if (FORBIDDEN_KEYS.has(key)) throw new McpIngressError(JSONRPC_ERR.INVALID_PARAMS, "PrototypePollution", `Forbidden property '${key}'`);
      return value;
    });
  } catch (err) {
    if (err instanceof McpIngressError) throw err;
    throw new McpIngressError(JSONRPC_ERR.PARSE_ERROR, "MalformedJson", `Malformed JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  validateParsedLimits(parsed, caps, 0, { nodes: 0 });
  return parsed;
}

const JSON_TYPE_MAP = { int: "integer", integer: "integer", float64: "number", number: "number", bool: "boolean", boolean: "boolean", array: "array", object: "object" };

export function tautSchemaToJsonSchema(spec) {
  if (!spec || typeof spec !== "object") return { type: "object", properties: {}, required: [], additionalProperties: false };
  const meta = { ...(spec.title ? { title: String(spec.title) } : {}), ...(spec.description ? { description: String(spec.description) } : {}) };
  if (spec.type === "object" && spec.properties) {
    return { type: "object", ...meta, properties: spec.properties, required: Array.isArray(spec.required) ? spec.required : [], additionalProperties: spec.additionalProperties === true };
  }
  const properties = {}, required = [];
  for (const f of Array.isArray(spec.fields) ? spec.fields : []) {
    const kind = JSON_TYPE_MAP[String(f.type || f.kind || "string").toLowerCase()] || "string";
    const prop = { type: kind, ...(kind === "array" ? { items: f.items ?? { type: "string" } } : {}) };
    if (f.description) prop.description = String(f.description);
    for (const k of ["minimum", "maximum", "minLength", "maxLength"]) if (typeof f[k] === "number") prop[k] = f[k];
    properties[String(f.name)] = prop;
    if (f.required !== false) required.push(String(f.name));
  }
  return { type: "object", ...meta, properties, required, additionalProperties: spec.additionalProperties === true };
}

export function validateWithTautSchema(tautSchema, rawValue, capsIn = DEFAULT_INGRESS_CAPS) {
  const caps = { ...DEFAULT_INGRESS_CAPS, ...capsIn };
  if (typeof tautSchema?._decode !== "function") return { ok: true, value: rawValue };
  const budget = { depth: 0, maxDepth: caps.maxDepth, nodes: 0, maxNodes: caps.maxNodes, bytes: 0, maxBytes: caps.maxMessageBytes, errors: [] };
  let res;
  try { res = tautSchema._decode(rawValue, budget, "$"); }
  catch { return { ok: false, errors: [{ kind: "SchemaException", path: "$", message: "Schema validation error" }] }; }

  const fmtErrs = (errs, fallbackMsg) =>
    errs?.length
      ? errs.map((e) => ({ kind: String(e?.kind ?? "SchemaError"), path: Array.isArray(e?.path) ? e.path.join(".") || "$" : String(e?.path ?? "$"), message: String(e?.message ?? "Schema validation failed") }))
      : [{ kind: "SchemaError", path: "$", message: String(fallbackMsg ?? "Schema validation failed") }];

  if (res && typeof res === "object" && Object.hasOwn(res, "ok")) {
    return res.ok === true ? { ok: true, value: res.value } : { ok: false, errors: fmtErrs(res.errors, res.message) };
  }
  if (budget.errors?.length) return { ok: false, errors: fmtErrs(budget.errors) };
  return { ok: true, value: res };
}

// ---------------------------------------------------------------------------
// 4. Content-Length & JSONL Stdio Framing
// ---------------------------------------------------------------------------

export function encodeContentLengthFrame(obj) {
  const bodyBytes = TEXT_ENCODER.encode(JSON.stringify(obj));
  const header = TEXT_ENCODER.encode(`Content-Length: ${bodyBytes.byteLength}\r\n\r\n`);
  const out = new Uint8Array(header.byteLength + bodyBytes.byteLength);
  out.set(header, 0);
  out.set(bodyBytes, header.byteLength);
  return out;
}

export const encodeJsonlFrame = (obj) => TEXT_ENCODER.encode(`${JSON.stringify(obj)}\n`);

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
    for (let j = 0; j < seq.byteLength; j++) if (buf[i + j] !== seq[j]) continue outer;
    return i;
  }
  return -1;
}

export function createStdioFrameParser({ caps = DEFAULT_INGRESS_CAPS, onMessage, onError }) {
  const effCaps = { ...DEFAULT_INGRESS_CAPS, ...caps };
  let buf = new Uint8Array(0);
  const emitErr = (err) => onError?.(err);

  function drain() {
    while (buf.byteLength > 0) {
      let start = 0;
      while (start < buf.byteLength && (buf[start] === 13 || buf[start] === 10 || buf[start] === 32 || buf[start] === 9)) start++;
      if (start > 0) buf = buf.slice(start);
      if (buf.byteLength === 0) return;

      if (buf[0] === 123 || buf[0] === 91) {
        const nl = buf.indexOf(10);
        if (nl === -1) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        try { onMessage(parseBoundedMcpJson(line, effCaps), "jsonl"); } catch (err) { emitErr(err); }
        continue;
      }

      let sepIdx = indexOfSubsequence(buf, CRLF_CRLF), sepLen = 4;
      if (sepIdx === -1) { sepIdx = indexOfSubsequence(buf, LF_LF); sepLen = 2; }
      if (sepIdx === -1) {
        if (buf.byteLength > 8192) { buf = new Uint8Array(0); emitErr(new McpIngressError(JSONRPC_ERR.PARSE_ERROR, "InvalidHeader", "Unterminated MCP stdio header")); }
        return;
      }
      let headerText;
      try { headerText = TEXT_DECODER.decode(buf.slice(0, sepIdx)); }
      catch { buf = buf.slice(sepIdx + sepLen); emitErr(new McpIngressError(JSONRPC_ERR.PARSE_ERROR, "InvalidUtf8Header", "Invalid UTF-8 in MCP stdio header")); continue; }
      const m = /content-length\s*:\s*(\d+)/i.exec(headerText);
      if (!m) { buf = buf.slice(sepIdx + sepLen); emitErr(new McpIngressError(JSONRPC_ERR.PARSE_ERROR, "MissingContentLength", "Missing Content-Length header")); continue; }
      const contentLen = Number.parseInt(m[1], 10);
      if (!Number.isSafeInteger(contentLen) || contentLen < 0 || contentLen > effCaps.maxMessageBytes) {
        buf = new Uint8Array(0);
        return emitErr(new McpIngressError(JSONRPC_ERR.PAYLOAD_TOO_LARGE, "PayloadTooLarge", `Content-Length ${contentLen} exceeds cap ${effCaps.maxMessageBytes}`));
      }
      const totalNeeded = sepIdx + sepLen + contentLen;
      if (buf.byteLength < totalNeeded) return;
      const bodyBytes = buf.slice(sepIdx + sepLen, totalNeeded);
      buf = buf.slice(totalNeeded);
      try { onMessage(parseBoundedMcpJson(bodyBytes, effCaps), "content-length"); } catch (err) { emitErr(err); }
    }
  }

  return {
    push(chunk) {
      try {
        const bytes = chunk instanceof Uint8Array ? chunk : TEXT_ENCODER.encode(String(chunk));
        if (buf.byteLength + bytes.byteLength > effCaps.maxMessageBytes + 4096) {
          buf = new Uint8Array(0);
          return emitErr(new McpIngressError(JSONRPC_ERR.PAYLOAD_TOO_LARGE, "PayloadTooLarge", `Buffered stdio frame exceeds cap ${effCaps.maxMessageBytes}`));
        }
        buf = concatBytes(buf, bytes);
        drain();
      } catch (err) {
        buf = new Uint8Array(0);
        emitErr(err instanceof McpIngressError ? err : new McpIngressError(JSONRPC_ERR.PARSE_ERROR, "FramingError", err instanceof Error ? err.message : String(err)));
      }
    },
  };
}

// ---------------------------------------------------------------------------
// 5. Guarded Typed MCP JSON-RPC 2.0 Server
// ---------------------------------------------------------------------------

const normalizePolicy = (p) => (p === "ReadOnly" || p === "Mutating" || p === "HighRisk" ? p : "Mutating");
const parseSafeIntMin = (val, fallback, min) => {
  if (val === undefined) return fallback;
  if (typeof val !== "number" || !Number.isSafeInteger(val) || val < min) {
    throw new TypeError(`Expected finite ${min > 0 ? "positive" : "non-negative"} safe integer, got ${String(val)}`);
  }
  return val;
};

export function createMcpToolkitServer(options = {}) {
  const serverInfo = { name: String(options.name || "taut-mcp-server"), version: String(options.version || "0.1.0") };
  const caps = { ...DEFAULT_INGRESS_CAPS, ...(options.caps || {}) };
  const budgetCapCents = parseSafeIntMin(options.budgetCapCents, 10_000, 0);
  const maxSteps = parseSafeIntMin(options.maxSteps, 100, 1);
  const policyRevision = parseSafeIntMin(options.policyRevision, 1, 1);
  const maxPendingApprovals = parseSafeIntMin(options.maxPendingApprovals, DEFAULT_MAX_PENDING_APPROVALS, 1);
  const installId = String(options.installId || "taut-mcp-install-0");

  let spentCents = 0, stepsTaken = 0, nextOpSeq = 0;
  const tools = new Map(), pendingApprovals = new Map(), approvedTokens = new Map();

  function registerTool(def) {
    if (!def || typeof def.name !== "string" || !def.name.trim()) throw new TypeError("MCP tool requires a non-empty string 'name'");
    if (typeof def.handler !== "function") throw new TypeError(`MCP tool '${def.name}' requires a handler function`);
    tools.set(def.name, {
      name: def.name,
      description: String(def.description || ""),
      policy: normalizePolicy(def.policy),
      estimatedCostCents: parseSafeIntMin(def.estimatedCostCents, 0, 0),
      tautSchema: def.tautSchema || null,
      inputSchema: tautSchemaToJsonSchema(def.inputSchema ?? def.schemaSpec),
      handler: def.handler,
    });
    return api;
  }

  function submitHumanApproval(msg) {
    if (!msg || typeof msg !== "object") return { ok: false, reason: "ApprovalMismatch" };
    const pending = pendingApprovals.get(typeof msg.proposal_id === "string" ? msg.proposal_id : "");
    if (!pending) return { ok: false, reason: "NoPendingProposal" };
    if (msg.arg_hash !== pending.argHash || !Number.isSafeInteger(msg.policy_revision) || msg.policy_revision !== pending.policyRevision || msg.policy_revision !== policyRevision) {
      return { ok: false, reason: "ApprovalMismatch" };
    }
    if (msg.decision === "Denied") { pendingApprovals.delete(pending.proposalId); approvedTokens.delete(pending.proposalId); return { ok: false, reason: "ApprovalDenied" }; }
    if (msg.decision !== "Approved" || !Number.isSafeInteger(msg.max_cost_cents) || msg.max_cost_cents < pending.estimatedCostCents || typeof msg.approver_id !== "string" || !msg.approver_id.trim()) {
      return { ok: false, reason: "ApprovalMismatch" };
    }
    approvedTokens.set(pending.proposalId, {
      proposalId: pending.proposalId, argHash: pending.argHash, maxCostCents: msg.max_cost_cents,
      policyRevision: msg.policy_revision, approverId: msg.approver_id, opKey: pending.opKey,
    });
    return { ok: true, opKey: pending.opKey, proposalId: pending.proposalId, argHash: pending.argHash };
  }

  const rpcOk = (id, result) => ({ jsonrpc: "2.0", id, result: redactSecrets(result) });
  const rpcErr = (id, code, message, data) => ({
    jsonrpc: "2.0", id: id ?? null,
    error: { code, message: String(message), ...(data !== undefined ? { data: redactSecrets(data) } : {}) },
  });

  async function handleRequest(req) {
    if (!req || typeof req !== "object" || Array.isArray(req)) return rpcErr(null, JSONRPC_ERR.INVALID_REQUEST, "JSON-RPC request must be an object");
    const hasId = Object.hasOwn(req, "id") && req.id !== undefined;
    const id = hasId ? req.id : null;
    if (req.jsonrpc !== "2.0" || typeof req.method !== "string") return rpcErr(id, JSONRPC_ERR.INVALID_REQUEST, "Invalid JSON-RPC 2.0 envelope");
    if (!hasId || req.method === "notifications/initialized") return null;

    if (req.method === "initialize") return rpcOk(id, { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo });
    if (req.method === "ping") return rpcOk(id, {});
    if (req.method === "tools/list") {
      return rpcOk(id, {
        tools: [...tools.values()].map((t) => ({
          name: t.name, description: t.description, inputSchema: t.inputSchema,
          annotations: { readOnlyHint: t.policy === "ReadOnly", destructiveHint: t.policy !== "ReadOnly", tautPolicy: t.policy, estimatedCostCents: t.estimatedCostCents },
        })),
      });
    }
    if (req.method !== "tools/call") return rpcErr(id, JSONRPC_ERR.METHOD_NOT_FOUND, `Unknown MCP method: ${req.method}`);

    const params = req.params;
    if (!params || typeof params !== "object" || Array.isArray(params)) return rpcErr(id, JSONRPC_ERR.INVALID_PARAMS, "tools/call requires params object");
    const tool = typeof params.name === "string" ? tools.get(params.name) : null;
    if (!tool) return rpcErr(id, JSONRPC_ERR.METHOD_NOT_FOUND, `Unknown tool: ${String(params.name)}`);
    const rawArgs = params.arguments ?? {};
    if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) return rpcErr(id, JSONRPC_ERR.INVALID_PARAMS, "Tool arguments must be an object");

    const valRes = validateWithTautSchema(tool.tautSchema, rawArgs, caps);
    if (!valRes.ok) return rpcErr(id, JSONRPC_ERR.INVALID_PARAMS, "Schema validation failed", { errors: valRes.errors });
    if (stepsTaken >= maxSteps) return rpcErr(id, JSONRPC_ERR.POLICY_DENIED, "StepCapExceeded", { stepsTaken, maxSteps });
    if (tool.estimatedCostCents > budgetCapCents - spentCents) {
      return rpcErr(id, JSONRPC_ERR.POLICY_DENIED, "BudgetExceeded", { estimatedCostCents: tool.estimatedCostCents, remainingBudgetCents: budgetCapCents - spentCents });
    }

    const argHash = computeArgHashSync(tool.name, rawArgs);
    const proposalId = typeof params._meta?.proposal_id === "string" && params._meta.proposal_id ? params._meta.proposal_id : `mcp-prop-${nextOpSeq}`;

    let opKey = null;
    if (tool.policy !== "ReadOnly") {
      const approval = approvedTokens.get(proposalId);
      if (!approval || approval.argHash !== argHash || approval.policyRevision !== policyRevision || !Number.isSafeInteger(approval.maxCostCents) || approval.maxCostCents < tool.estimatedCostCents) {
        if (!pendingApprovals.has(proposalId)) {
          if (pendingApprovals.size >= maxPendingApprovals) {
            return rpcErr(id, JSONRPC_ERR.TOO_MANY_PENDING_APPROVALS, `Too many pending human approvals (cap ${maxPendingApprovals})`, { kind: "TooManyPendingApprovals", pendingCount: pendingApprovals.size, maxPendingApprovals });
          }
          pendingApprovals.set(proposalId, {
            proposalId, toolName: tool.name, policy: tool.policy, args: rawArgs, argHash,
            estimatedCostCents: tool.estimatedCostCents, policyRevision, opKey: { install_id: installId, seq: nextOpSeq++ },
          });
        }
        const p = pendingApprovals.get(proposalId);
        return rpcErr(id, JSONRPC_ERR.APPROVAL_REQUIRED, `Human approval required for ${tool.policy} tool '${tool.name}'`, {
          proposal_id: p.proposalId, tool_name: p.toolName, tool_kind: p.policy, arg_hash: p.argHash,
          estimated_cost_cents: p.estimatedCostCents, policy_revision: p.policyRevision, op_key: p.opKey,
        });
      }
      approvedTokens.delete(proposalId);
      pendingApprovals.delete(proposalId);
      opKey = approval.opKey;
    }

    stepsTaken++;
    spentCents = Math.min(budgetCapCents, spentCents + tool.estimatedCostCents);
    try {
      const safeOut = redactSecrets(await tool.handler(valRes.value, { toolName: tool.name, policy: tool.policy, argHash, opKey, canonicalArgsJson: canonicalJson(rawArgs) }));
      return rpcOk(id, { content: [{ type: "text", text: JSON.stringify(safeOut) }], structuredContent: safeOut, isError: false, ...(opKey ? { _meta: { op_key: opKey, arg_hash: argHash } } : {}) });
    } catch {
      const safeErr = { error: "Internal tool execution error" };
      return rpcOk(id, { content: [{ type: "text", text: JSON.stringify(safeErr) }], structuredContent: safeErr, isError: true });
    }
  }

  async function handleRawJson(rawInput) {
    try { return await handleRequest(parseBoundedMcpJson(rawInput, caps)); }
    catch (err) {
      return err instanceof McpIngressError
        ? rpcErr(null, err.code, err.message, { kind: err.kind })
        : rpcErr(null, JSONRPC_ERR.INTERNAL_ERROR, "Internal server error");
    }
  }

  const api = {
    serverInfo, caps, registerTool, submitHumanApproval, handleRequest, handleRawJson,
    getState: () => ({ spentCents, budgetCapCents, remainingBudgetCents: budgetCapCents - spentCents, stepsTaken, maxSteps, policyRevision, pendingCount: pendingApprovals.size, maxPendingApprovals }),
  };
  if (Array.isArray(options.tools)) for (const t of options.tools) registerTool(t);
  return api;
}

// ---------------------------------------------------------------------------
// 6. Fetch-Standard HTTP JSON-RPC 2.0 Server & Client + Stdio Test Harness
// ---------------------------------------------------------------------------

function normalizeOriginHeader(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") return null;
  try { const o = new URL(trimmed).origin; return o === "null" ? null : o; } catch { return null; }
}

function isOriginAllowed(request, opts) {
  const rawOrigin = request.headers.get("origin");
  if (rawOrigin === null) return opts.requireOrigin !== true;
  const normalized = normalizeOriginHeader(rawOrigin);
  if (!normalized) return false;
  if (typeof opts.allowedOrigins === "function") return opts.allowedOrigins(normalized, request) === true;
  if (opts.allowedOrigins !== undefined) {
    const list = opts.allowedOrigins instanceof Set ? opts.allowedOrigins : new Set(Array.isArray(opts.allowedOrigins) ? opts.allowedOrigins.map(normalizeOriginHeader).filter(Boolean) : []);
    return list.has(normalized);
  }
  const reqOrigin = normalizeOriginHeader(request.url);
  return reqOrigin !== null && normalized === reqOrigin;
}

async function readStreamedBodyWithCap(request, maxBytes) {
  if (!request.body) return { ok: true, bytes: new Uint8Array(0) };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += chunk.byteLength;
      if (total > maxBytes) { try { await reader.cancel("PayloadTooLarge"); } catch {} return { ok: false, byteLength: total }; }
      chunks.push(chunk);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  if (chunks.length <= 1) return { ok: true, bytes: chunks[0] ?? new Uint8Array(0) };
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return { ok: true, bytes: out };
}

export function createMcpHttpHandler(server, opts = {}) {
  const caps = { ...server.caps, ...(opts.caps || {}) };
  const maxBodyBytes = opts.maxBodyBytes !== undefined ? parseSafeIntMin(opts.maxBodyBytes, caps.maxMessageBytes, 0) : caps.maxMessageBytes;
  const jsonResp = (body, status, extra = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...extra } });
  const make413 = (n) => jsonResp({ jsonrpc: "2.0", id: null, error: { code: JSONRPC_ERR.PAYLOAD_TOO_LARGE, message: `HTTP MCP body ${n} exceeds cap ${maxBodyBytes}` } }, 413);
  const cancelBody = async (req, reason) => { try { await req.body?.cancel?.(reason); } catch {} };

  return async function handleHttpRequest(request) {
    if (request.method !== "POST") return jsonResp({ error: "Method Not Allowed" }, 405, { allow: "POST" });
    if (!isOriginAllowed(request, opts)) { await cancelBody(request, "ForbiddenOrigin"); return jsonResp({ error: "Forbidden Origin" }, 403); }
    const mediaType = String(request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (mediaType !== "application/json") { await cancelBody(request, "UnsupportedMediaType"); return jsonResp({ error: "Unsupported Media Type" }, 415); }
    const cl = request.headers.get("content-length");
    if (cl !== null) {
      const clTrim = cl.trim();
      if (!/^\d+$/.test(clTrim)) return jsonResp({ error: "Invalid Content-Length" }, 400);
      const declaredLen = Number(clTrim);
      if (!Number.isSafeInteger(declaredLen) || declaredLen > maxBodyBytes) { await cancelBody(request, "PayloadTooLarge"); return make413(declaredLen); }
    }
    const bodyRes = await readStreamedBodyWithCap(request, maxBodyBytes);
    if (!bodyRes.ok) return make413(bodyRes.byteLength);
    const rpcResp = await server.handleRawJson(bodyRes.bytes);
    if (rpcResp === null) return new Response(null, { status: 204 });
    return jsonResp(rpcResp, rpcResp?.error?.code === JSONRPC_ERR.TOO_MANY_PENDING_APPROVALS ? 429 : 200);
  };
}

export function createMcpHttpClient(options = {}) {
  const url = String(options.url || "http://127.0.0.1:8787/mcp");
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const baseHeaders = options.headers || {};
  const caps = { ...DEFAULT_INGRESS_CAPS, ...(options.caps || {}) };
  let nextId = 1;

  async function rpc(method, params) {
    const resp = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...baseHeaders },
      body: JSON.stringify({ jsonrpc: "2.0", id: `mcp-http-${nextId++}`, method, ...(params !== undefined ? { params } : {}) }),
    });
    const rawBytes = new Uint8Array(await resp.arrayBuffer());
    if (resp.status === 413) return { ok: false, error: { code: JSONRPC_ERR.PAYLOAD_TOO_LARGE, message: "HTTP 413 Payload Too Large" } };
    const parsed = parseBoundedMcpJson(rawBytes, caps);
    return parsed.error ? { ok: false, error: parsed.error } : { ok: true, value: parsed.result };
  }

  return {
    initialize: (clientInfo = { name: "taut-mcp-client", version: "0.1.0" }) => rpc("initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo }),
    ping: () => rpc("ping"),
    listTools: () => rpc("tools/list"),
    async callTool(name, args = {}, opts = {}) {
      const res = await rpc("tools/call", { name, arguments: args, ...(opts.proposalId ? { _meta: { proposal_id: opts.proposalId } } : {}) });
      if (!res.ok || !opts.outputTautSchema || !res.value || res.value.isError) return res;
      const val = validateWithTautSchema(opts.outputTautSchema, res.value.structuredContent, caps);
      return val.ok ? { ok: true, value: { ...res.value, decoded: val.value } } : { ok: false, error: { code: JSONRPC_ERR.INVALID_PARAMS, message: "Output schema mismatch", data: val.errors } };
    },
  };
}

export function createFramedStdioClient(server, opts = {}) {
  const framing = opts.framing === "jsonl" ? "jsonl" : "content-length";
  const caps = { ...server.caps, ...(opts.caps || {}) };
  const encode = (obj, mode = framing) => (mode === "jsonl" ? encodeJsonlFrame(obj) : encodeContentLengthFrame(obj));
  let nextId = 1;
  const pending = new Map();

  const clientParser = createStdioFrameParser({
    caps,
    onMessage(msg) { const key = String(msg?.id ?? ""); const r = pending.get(key); if (r) { pending.delete(key); r(msg); } },
    onError(err) {
      for (const [k, r] of pending.entries()) { pending.delete(k); r({ jsonrpc: "2.0", id: k, error: { code: err.code ?? JSONRPC_ERR.PARSE_ERROR, message: err.message } }); }
    },
  });

  const serverParser = createStdioFrameParser({
    caps,
    async onMessage(msg, detected) {
      const resp = await server.handleRequest(msg);
      if (!resp) return;
      const outBytes = encode(resp, detected);
      const mid = Math.max(1, Math.floor(outBytes.byteLength / 2));
      clientParser.push(outBytes.slice(0, mid));
      clientParser.push(outBytes.slice(mid));
    },
    onError(err) {
      clientParser.push(encode({ jsonrpc: "2.0", id: null, error: { code: err.code ?? JSONRPC_ERR.PARSE_ERROR, message: err.message, data: { kind: err.kind } } }));
    },
  });

  function sendRpc(method, params) {
    const id = `mcp-stdio-${nextId++}`;
    const wireBytes = encode({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) });
    return new Promise((resolvePromise) => {
      pending.set(id, (resp) => resolvePromise(resp.error ? { ok: false, error: resp.error } : { ok: true, value: resp.result }));
      const split = Math.min(wireBytes.byteLength, 17);
      serverParser.push(wireBytes.slice(0, split));
      serverParser.push(wireBytes.slice(split));
    });
  }

  return {
    framing,
    initialize: (clientInfo = { name: "taut-mcp-stdio-client", version: "0.1.0" }) => sendRpc("initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo }),
    listTools: () => sendRpc("tools/list"),
    callTool: (name, args = {}, callOpts = {}) => sendRpc("tools/call", { name, arguments: args, ...(callOpts.proposalId ? { _meta: { proposal_id: callOpts.proposalId } } : {}) }),
    sendRawBytes: (bytes) => new Promise((resolvePromise) => {
      let settled = false;
      const done = (v) => { if (!settled) { settled = true; resolvePromise(v); } };
      const localClient = createStdioFrameParser({ caps, onMessage: done, onError: (err) => done({ jsonrpc: "2.0", id: null, error: { code: err.code, message: err.message } }) });
      createStdioFrameParser({
        caps,
        async onMessage(msg, detected) { const resp = await server.handleRequest(msg); if (resp) localClient.push(encode(resp, detected)); },
        onError(err) { localClient.push(encode({ jsonrpc: "2.0", id: null, error: { code: err.code ?? JSONRPC_ERR.PARSE_ERROR, message: err.message, data: { kind: err.kind } } })); },
      }).push(bytes);
    }),
  };
}
