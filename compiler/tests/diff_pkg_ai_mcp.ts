/** `taut-ai` and `taut-mcp`: secrets and approvals cannot be forged, and the MCP server treats every message as hostile. */
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { buildAnthropicRequest, buildGoogleRequest, buildOpenAiRequest, canonicalJson, computeArgHash, computeArgHashSync,
  computeTokenCostCents, createHttpLanguageModel, createSimLanguageModel, type ProviderRequestConfig,
  SecretInPromptError } from "../../packages/taut-ai/runtime/taut_ai.mjs";
import { createFramedStdioClient, createMcpHttpClient, createMcpHttpHandler, createMcpToolkitServer, createStdioFrameParser,
  encodeContentLengthFrame, encodeJsonlFrame, type HumanApprovalInput, McpIngressError, type McpRpcOutcome,
  type TautSchemaDescriptor } from "../../packages/taut-mcp/runtime/taut_mcp.mjs";
import { assert, check, mkTmp, parseBin, REPO_ROOT, run, writeFiles } from "./helpers/harness.ts";

const same = (name: string, got: unknown, want: unknown): void =>
  check(isDeepStrictEqual(got, want), `${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
const REDACTED = "Secret(<redacted>)";

const bin = parseBin();
function project(source: string): string {
  const dir = mkTmp();
  writeFiles(dir, {
    "taut.toml": `[package]
name = "agent"
version = "0.1.0"

[dependencies]
taut-ai = { path = "${REPO_ROOT}/packages/taut-ai", version = "0.1.0" }
taut-mcp = { path = "${REPO_ROOT}/packages/taut-mcp", version = "0.1.0" }
`,
    "src/Agent.tt": `module Agent
realm server

import Std.Http
import TautAi.Guard
import TautAi.Model
import TautAi.Permit
import TautMcp.Protocol
import TautMcp.Schema

${source}`,
  });
  return dir;
}

const forgeries = [
  ["secret in a message", "TypeMismatch", "fn a(s: Secret(Text)) -> TautAi.Model.Message = TautAi.Model.user_message(text: s)"],
  ["secret in a prompt part", "TypeMismatch",
    "fn b(s: Secret(Text)) -> TautAi.Model.PromptPart = TautAi.Model.PromptPart.PlainText(s)"],
  ["forged seal", "TypeMismatch",
    'fn c() -> TautAi.Permit.PermitSeal = TautAi.Permit.PermitMeta { principal_id: "x", tenant_id: "t", arg_hash: "h" }'],
  ["swapped Authorized value", "UnknownConstructor",
    'fn d(ok: TautAi.Permit.Authorized) -> TautAi.Permit.Authorized = TautAi.Permit.Authorized { value: "rm", seal: ok.seal }'],
  ["swapped Proposed value", "UnknownConstructor",
    'fn e(ok: TautAi.Permit.Proposed) -> TautAi.Permit.Proposed = TautAi.Permit.Proposed { value: "rm", seal: ok.seal }'],
  ["reading a seal", "UnknownField", "fn f(ok: TautAi.Permit.Authorized) -> TautAi.Permit.PermitSeal = ok.seal"],
  ["Proposed from the wire", "SchemaForbiddenType", "fn g() -> Schema(TautAi.Permit.Proposed) = TautAi.Permit.Proposed.schema"],
  ["Authorized from the wire", "SchemaForbiddenType",
    "fn h() -> Schema(TautAi.Permit.Authorized) = TautAi.Permit.Authorized.schema"],
  ["AuthorizedAction from the wire", "SchemaForbiddenType",
    "fn i() -> Schema(TautAi.Permit.AuthorizedAction) = TautAi.Permit.AuthorizedAction.schema"],
] as const;
const FIRST_LINE = 11;
const forged = JSON.parse(run(bin, ["check", "--json", project(forgeries.map(([, , source]) => source).join("\n"))]).stdout) as {
  diagnostics: Array<{ code: string; line: number }>;
};
forgeries.forEach(([name, code], i) =>
  same(name, forged.diagnostics.filter((d) => d.line === FIRST_LINE + i).map((d) => d.code), [code]));

const app = project(String.raw`pub struct Transfer {
  account_id: Text,
  amount_cents: Int,
}
  invariant self.amount_cents >= 1 && self.amount_cents <= 100_000

pub export fn transfer_schema() -> Schema(Transfer) = Transfer.schema

pub export fn requests() -> Array(Text)
= {
  let prompt = TautAi.Model.make_prompt(
    system: "Be \"brief\"",
    messages: [TautAi.Model.user_message(text: "Hi")],
    tools: [],
    max_tokens: 256,
  )
  [
    TautAi.Model.build_openai_request_json(model: "m", prompt: prompt),
    TautAi.Model.build_anthropic_request_json(model: "m", prompt: prompt),
    TautAi.Model.build_google_request_json(prompt: prompt),
  ]
}

pub export fn schema_json() -> Text
= TautMcp.Schema.render_json_schema(doc: TautMcp.Schema.JsonSchemaDoc {
  title: "T",
  description: "a \"b\"",
  properties: [
    TautMcp.Schema.JsonSchemaProp { name: "id", kind: TautMcp.Schema.JsonSchemaKind.IntegerKind, description: "", required: true },
    TautMcp.Schema.JsonSchemaProp {
      name: "tags", kind: TautMcp.Schema.JsonSchemaKind.ArrayKind("string"), description: "", required: false,
    },
  ],
  additional_properties: false,
})

pub export fn dispatch(tool: Text, args_json: Text) -> Text
= {
  let tools = [
    TautMcp.Protocol.McpToolDef {
      name: "read", description: "", tool_kind: TautAi.Guard.ToolKind.ReadOnly, estimated_cost_cents: 2, input_schema_json: "{}",
    },
    TautMcp.Protocol.McpToolDef {
      name: "pay", description: "", tool_kind: TautAi.Guard.ToolKind.Mutating, estimated_cost_cents: 2, input_schema_json: "{}",
    },
    TautMcp.Protocol.McpToolDef {
      name: "dear", description: "", tool_kind: TautAi.Guard.ToolKind.ReadOnly, estimated_cost_cents: 11, input_schema_json: "{}",
    },
  ]
  if tool == "" {
    "unused"
  } else {
    match TautMcp.Protocol.dispatch_guarded_tool_call(
      state: TautAi.Guard.init(install_id: "i", budget_cap_cents: 10, max_steps: 5, policy_revision: 1),
      tools: tools,
      req: TautMcp.Protocol.McpToolCallRequest {
        request_id: "r", proposal_id: "p", tool_name: tool, args_json: args_json, arg_hash: "h", policy_revision: 1,
      },
      caps: TautMcp.Schema.IngressCaps { max_message_bytes: 64, max_depth: 1, max_nodes: 1, max_string_bytes: 16 },
    ) {
      TautMcp.Protocol.GuardedDispatchOutcome.ExecuteReadOnlyNow { tool_name, .. } => "run " ++ tool_name,
      TautMcp.Protocol.GuardedDispatchOutcome.AwaitingHumanApproval { pending, .. } => "ask " ++ pending.tool_name,
      TautMcp.Protocol.GuardedDispatchOutcome.Rejected { code, .. } => Debug.show(TautMcp.Protocol.error_code_int(code: code)),
    }
  }
}
`);
const built = run(bin, ["build", "--js", app, "--out", join(app, "out")]);
assert(built.status === 0, `agent project builds:\n${built.stdout}${built.stderr}`);
type Facade<T> = { ok: true; value: T };
const agent = await import(pathToFileURL(join(app, "out", "Agent.mjs")).href) as {
  transfer_schema(): Facade<TautSchemaDescriptor>;
  requests(): Facade<string[]>;
  schema_json(): Facade<string>;
  dispatch(tool: string, args: string): Facade<string>;
};

same("Taut request JSON", agent.requests().value.map((text) => JSON.parse(text)), [
  { model: "m", max_tokens: 256, messages: [{ role: "system", content: 'Be "brief"' }, { role: "user", content: "Hi" }] },
  { model: "m", max_tokens: 256, system: 'Be "brief"', messages: [{ role: "user", content: "Hi" }] },
  { contents: [{ role: "user", parts: [{ text: "Hi" }] }] },
]);
same("Taut JSON Schema", JSON.parse(agent.schema_json().value), {
  type: "object", title: "T", description: 'a "b"', required: ["id"], additionalProperties: false,
  properties: { id: { type: "integer", description: "" }, tags: { type: "array", items: { type: "string" }, description: "" } },
});
for (const [tool, args, want] of [
  ["read", "{}", "run read"],
  ["pay", "{}", "ask pay"],
  ["dear", "{}", "-32003"],
  ["none", "{}", "-32601"],
  ["read", "x".repeat(65), "-32001"],
]) same(`Taut dispatch ${tool} ${args.length}`, agent.dispatch(tool, args).value, want);

same("canonical JSON sorts keys", canonicalJson({ z: 1, a: [true, "hi"] }), '{"a":[true,"hi"],"z":1}');
const PAY_HASH = "sha256:986baca23bb57203e5f619f6d04d3950435a6785215bb3be58a7052d8598a8d0";
same("argument hash", [computeArgHashSync("pay", { b: 2, a: 1 }), await computeArgHash("pay", { a: 1, b: 2 })], [PAY_HASH, PAY_HASH]);

const ran: unknown[] = [];
const server = createMcpToolkitServer({
  budgetCapCents: 100, policyRevision: 7, maxPendingApprovals: 2, installId: "inst",
  caps: { maxMessageBytes: 2048, maxDepth: 8 },
  tools: [{
    name: "read",
    policy: "ReadOnly",
    estimatedCostCents: 5,
    schemaSpec: { fields: [{ name: "id", type: "int", minimum: 1 }] },
    handler: () => ({ id: 1, api_key: "CANARY", nested: [{ _tautSecret: true, _value: "CANARY" }] }),
  }, {
    name: "pay",
    policy: "HighRisk",
    estimatedCostCents: 30,
    tautSchema: agent.transfer_schema().value,
    handler: (args, { opKey }) => ran.push([{ ...args }, opKey]),
  }, {
    name: "crash",
    policy: "ReadOnly",
    handler: () => {
      throw new Error("password=hunter2");
    },
  }, { name: "no policy", handler: () => ran.push("no policy") }],
});
const framed = createFramedStdioClient(server);
const jsonl = createFramedStdioClient(server, { framing: "jsonl" });
const handle = createMcpHttpHandler(server);
const http = createMcpHttpClient({ url: "http://mcp.local/rpc", fetchImpl: async (url, init) => handle(new Request(String(url), init)) });

for (const [transport, client] of Object.entries({ framed, jsonl, http })) {
  same(`${transport} initialize`, (await client.initialize()).value?.protocolVersion, "2024-11-05");
  same(`${transport} read redacts secrets`, (await client.callTool("read", { id: 1 })).value?.structuredContent,
    { id: 1, api_key: REDACTED, nested: [REDACTED] });
}
const listed = await framed.listTools();
same("listed policies", listed.value?.tools.map((tool: { annotations: { tautPolicy: string; destructiveHint: boolean } }) =>
  [tool.annotations.tautPolicy, tool.annotations.destructiveHint]),
[["ReadOnly", false], ["HighRisk", true], ["ReadOnly", false], ["Mutating", true]]);
same("listed input schema", listed.value?.tools[0].inputSchema,
  { type: "object", properties: { id: { type: "integer", minimum: 1 } }, required: ["id"], additionalProperties: false });
same("a crash hides its message", (await framed.callTool("crash")).value,
  { content: [{ type: "text", text: '{"error":"Internal tool execution error"}' }],
    structuredContent: { error: "Internal tool execution error" }, isError: true });

const transfer = { account_id: "a", amount_cents: 1500 };
const code = (outcome: McpRpcOutcome): number | undefined => outcome.error?.code;
const asked = await framed.callTool("pay", transfer, { proposalId: "p1" });
same("a risky call asks first", [code(asked), asked.error?.data.op_key], [-32002, { install_id: "inst", seq: 0 }]);
const approval: HumanApprovalInput = {
  proposal_id: "p1", arg_hash: asked.error?.data.arg_hash, max_cost_cents: 30, policy_revision: 7, approver_id: "alice", decision: "Approved",
};
const costs: unknown[] = [undefined, null, NaN, Infinity, -1, 29, 30.5, "30"];
for (const [name, change] of [
  ...costs.map((cost) => [`cost ${String(cost)} ${typeof cost}`, { max_cost_cents: cost }]),
  ["another hash", { arg_hash: `sha256:${"0".repeat(64)}` }],
  ["an old policy", { policy_revision: 6 }],
  ["no approver", { approver_id: " " }],
] as Array<[string, Partial<HumanApprovalInput>]>) {
  same(`approval with ${name}`, server.submitHumanApproval({ ...approval, ...change }), { ok: false, reason: "ApprovalMismatch" });
}
same("approval of nothing", server.submitHumanApproval({ ...approval, proposal_id: "p9" }), { ok: false, reason: "NoPendingProposal" });
same("still not run", [code(await framed.callTool("pay", transfer, { proposalId: "p1" })), ran], [-32002, []]);
check(server.submitHumanApproval(approval).ok, "the exact approval is accepted");
same("approved call with other arguments", code(await jsonl.callTool("pay", { ...transfer, amount_cents: 1 }, { proposalId: "p1" })), -32002);
check((await jsonl.callTool("pay", transfer, { proposalId: "p1" })).ok, "the approved call runs");
same("an approval works once", code(await jsonl.callTool("pay", transfer, { proposalId: "p1" })), -32002);
same("no policy means approval", code(await framed.callTool("no policy", {}, { proposalId: "p2" })), -32002);
same("runs", ran, [[transfer, { install_id: "inst", seq: 0 }]]);

const post = (body: BodyInit, headers: Record<string, string> = {}, init: { duplex?: "half" } = {}): Request =>
  new Request("http://mcp.local/rpc", { method: "POST", body, headers: { "content-type": "application/json", ...headers }, ...init });
const call = (method: string, params: object = {}): string => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
const flood = await handle(post(call("tools/call", { name: "no policy", _meta: { proposal_id: "p3" } })));
same("pending approvals are bounded", [flood.status, (await flood.json()).error.data],
  [429, { kind: "TooManyPendingApprovals", pendingCount: 2, maxPendingApprovals: 2 }]);
const limited = createFramedStdioClient(createMcpToolkitServer({
  budgetCapCents: 4,
  maxSteps: 1,
  tools: [
    { name: "dear", policy: "ReadOnly", estimatedCostCents: 5, handler: () => "ran" },
    { name: "free", policy: "ReadOnly", handler: () => "ran" },
  ],
}));
const refusals: Array<string | undefined> = [];
for (const tool of ["dear", "free", "free"]) refusals.push((await limited.callTool(tool)).error?.message);
same("budget and step caps", refusals, ["BudgetExceeded", undefined, "StepCapExceeded"]);

for (const [name, raw, want] of [
  ["schema violation", call("tools/call", { name: "pay", arguments: { account_id: "a", amount_cents: 999_999 } }), -32602],
  ["unknown tool", call("tools/call", { name: "nope" }), -32601],
  ["unknown method", call("nope"), -32601],
  ["bad envelope", '{"id":1,"method":"ping"}', -32600],
  ["malformed", "{", -32700],
  ["prototype key", '{"__proto__":{"x":1}}', -32602],
  ["too deep", `${"[".repeat(12)}0${"]".repeat(12)}`, -32602],
  ["too large", call("ping", { pad: "x".repeat(2048) }), -32001],
] as const) {
  const reply = JSON.parse(JSON.stringify(await server.handleRawJson(raw))) as McpRpcOutcome;
  same(name, code(reply), want);
}

for (const [name, headers, options, want] of [
  ["no origin", {}, {}, 200],
  ["same origin", { origin: "http://mcp.local" }, {}, 200],
  ["foreign origin", { origin: "http://evil.example" }, {}, 403],
  ["opaque origin", { origin: "null" }, {}, 403],
  ["listed origin", { origin: "https://app.example" }, { allowedOrigins: ["https://app.example"] }, 200],
  ["unlisted origin", { origin: "http://mcp.local" }, { allowedOrigins: ["https://app.example"] }, 403],
  ["required origin", {}, { requireOrigin: true }, 403],
  ["JSON with charset", { "content-type": "application/json; charset=utf-8" }, {}, 200],
  ["JSON as a parameter", { "content-type": "text/plain; x=application/json" }, {}, 415],
] as Array<[string, Record<string, string>, Parameters<typeof createMcpHttpHandler>[1], number]>) {
  same(name, (await createMcpHttpHandler(server, options)(post(call("ping"), headers))).status, want);
}
let sent = 0;
let cancelled = false;
const endless = new ReadableStream<Uint8Array>({
  pull(controller) {
    controller.enqueue(new Uint8Array(1024).fill(32));
    sent++;
  },
  cancel() {
    cancelled = true;
  },
});
const tooLong = await handle(post(endless, {}, { duplex: "half" }));
check(tooLong.status === 413 && cancelled && sent < 8, `an endless body stops at the cap: ${tooLong.status} after ${sent} KiB`);

const before = ran.length;
for (const [method, params] of [["ping", {}], ["unknown", {}], ["tools/call", { name: "read", arguments: {} }]] as const) {
  const notice = { jsonrpc: "2.0", method, params };
  const reply = await handle(post(JSON.stringify(notice)));
  same(`${method} notification`, [await server.handleRequest(notice), reply.status, await reply.text()], [null, 204, ""]);
}
same("notifications run nothing", [ran.length, server.getState().stepsTaken], [before, 5]);

const frames: unknown[] = [];
const parser = createStdioFrameParser({
  onMessage: (message, framing) => frames.push([framing, message]),
  onError: (error) => frames.push(error instanceof McpIngressError ? error.kind : error),
});
const ping = { jsonrpc: "2.0", id: "é", method: "ping" };
parser.push(new Uint8Array([0xff, 0xfe, 13, 10, 13, 10]));
for (const byte of encodeContentLengthFrame(ping)) parser.push(new Uint8Array([byte]));
parser.push(encodeJsonlFrame(ping));
parser.push("Content-Length: 99999999\r\n\r\n");
same("stdio frames recover from garbage", frames, ["InvalidUtf8Header", ["content-length", ping], ["jsonl", ping], "PayloadTooLarge"]);

const prompt = { system: "Be brief", messages: [{ role: "assistant" as const, content: "Hi" }], tools: [{ name: "t" }] };
const noArgs = { type: "object", properties: {} };
for (const [name, request, url, key, body] of [
  ["OpenAI", buildOpenAiRequest({ model: "m" }, prompt, "key"), "https://api.openai.com/v1/chat/completions", { authorization: "Bearer key" }, {
    model: "m", max_tokens: 512, messages: [{ role: "system", content: "Be brief" }, { role: "assistant", content: "Hi" }],
    tools: [{ type: "function", function: { name: "t", description: "", parameters: noArgs } }],
  }],
  ["Anthropic", buildAnthropicRequest({ model: "m" }, prompt, "key"), "https://api.anthropic.com/v1/messages",
    { "anthropic-version": "2023-06-01", "x-api-key": "key" }, {
      model: "m", max_tokens: 512, system: "Be brief", messages: [{ role: "assistant", content: "Hi" }],
      tools: [{ name: "t", description: "", input_schema: noArgs }],
    }],
  ["Google", buildGoogleRequest({ model: "m/x" }, prompt, "key"),
    "https://generativelanguage.googleapis.com/v1beta/models/m%2Fx:generateContent", { "x-goog-api-key": "key" }, {
      contents: [{ role: "model", parts: [{ text: "Hi" }] }], systemInstruction: { parts: [{ text: "Be brief" }] },
      tools: [{ functionDeclarations: [{ name: "t", description: "", parameters: noArgs }] }],
    }],
] as const) {
  same(`${name} request`, { ...request, body: JSON.parse(request.body) },
    { url, method: "POST", headers: { "content-type": "application/json", ...key }, body });
}

let fetched = 0;
const model = (config: ProviderRequestConfig, status: number, body: string): ReturnType<typeof createHttpLanguageModel> =>
  createHttpLanguageModel({ ...config, fetchImpl: async () => {
    fetched++;
    return new Response(body, { status });
  } });
const proposal = (id: string, cost: number): object => ({
  proposal_id: id, tool_name: "pay", args: { a: 1, b: 2 }, args_json: '{"a":1,"b":2}', arg_hash: PAY_HASH,
  estimated_cost_cents: cost, policy_revision: 1,
});
const args = { b: 2, a: 1 };
for (const [provider, name, body, id, cost] of [
  ["openai", "gpt-4o-mini", { choices: [{ message: { tool_calls: [{ id: "c", function: { name: "pay", arguments: JSON.stringify(args) } }] } }],
    usage: { prompt_tokens: 1, completion_tokens: 0 } }, "c", 1],
  ["anthropic", "claude-sonnet-4", { content: [{ type: "text", text: "ok" }, { type: "tool_use", id: "t", name: "pay", input: args }],
    usage: { input_tokens: 1_000_000, output_tokens: 500_000 } }, "t", 1050],
  ["google", "gemini-2.5-pro", { candidates: [{ content: { parts: [{ functionCall: { name: "pay", args } }] } }],
    usageMetadata: { promptTokenCount: 1_000_000, candidatesTokenCount: 200_000 } }, "google-fc-0", 325],
] as const) {
  const reply = await model({ provider, model: name }, 200, JSON.stringify(body)).toolCall(prompt);
  same(`${provider} tool call`, reply.ok && reply.value.value, proposal(id, cost));
}
const text = JSON.stringify({ choices: [{ message: { content: "hi" } }], usage: { prompt_tokens: 500_000, completion_tokens: 100_000 } });
const custom = { model: "own", pricing: { own: { inputCentsPerMillion: 200, outputCentsPerMillion: 500 } } };
same("custom price", await model(custom, 200, text).complete(prompt),
  { ok: true, value: { model_id: "own", text: "hi", input_tokens: 500_000, output_tokens: 100_000, cost_cents: 150 } });
for (const [name, config, status, body, tag] of [
  ["rate limit", custom, 429, "", "RateLimited"],
  ["provider error", custom, 500, "no", "ProviderStatus"],
  ["broken reply", custom, 200, "{", "MalformedJson"],
  ["call over budget", { ...custom, budgetCapCents: 149 }, 200, text, "BudgetExceeded"],
] as const) {
  const reply = await model(config, status, body).complete(prompt);
  same(name, !reply.ok && reply.error.tag, tag);
}
fetched = 0;
for (const [name, config, tag] of [
  ["unknown price", { model: "own" }, "UnknownModelPricing"],
  ["spent budget", { ...custom, budgetCapCents: 0 }, "BudgetExceeded"],
] as const) {
  const reply = await model(config, 200, text).complete(prompt);
  same(`${name} never reaches the provider`, [!reply.ok && reply.error.tag, fetched], [tag, 0]);
}
const secret = { _tautSecret: true, text: "CANARY" };
const leak = await createSimLanguageModel([{ kind: "text", text: "" }]).complete({ messages: [{ role: "user", parts: [secret] }] })
  .catch((error: unknown) => error);
check(leak instanceof SecretInPromptError && !leak.message.includes("CANARY"), "a secret in a prompt throws without showing it");
