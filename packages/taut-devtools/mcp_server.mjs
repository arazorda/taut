#!/usr/bin/env node
// Taut DevTools MCP JSON-RPC 2.0 Trace & Audit Server (`packages/taut-devtools/mcp_server.mjs`).
// Supports Content-Length framed and newline-delimited JSON-RPC over stdio with zero npm deps.

import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(__filename), "../..");

export const PROTOCOL_VERSION = "2024-11-05";
export const SERVER_INFO = Object.freeze({ name: "taut-devtools-mcp", version: "0.1.0" });
export const SERVER_INSTRUCTIONS =
  "Before writing custom helpers, adding npm dependencies, or assuming a Taut capability is missing, call `taut_discover` (runs `tautc docs`) or `taut_docs` (runs `tautc docs <id>`) to search Taut's offline stdlib, official packages, runtime units, and recipes — both work with no project directory. Use `taut_query` (with `emitted: true` to inspect `<view>Ssr`, `<view>Block`, `__tautSsrMeta`, `__tautHttpRoutes`) to inspect project declarations, and use `taut_audit_*`, `taut_verify_summary`, and `taut_query_cost` for formal verification and cost audits.";

export const JSONRPC_ERR = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
});

const objSchema = (properties, required) => ({
  type: "object",
  properties,
  ...(required ? { required } : {}),
  additionalProperties: false,
});

const projectProp = { project: { type: "string", description: "Path to the Taut project directory (or .tt file)." } };

export const TOOLS = Object.freeze([
  {
    name: "taut_audit_interactions",
    description: "Run `tautc audit --interactions --json <project>` and return the structured Action-to-Outcome decision table (control -> UiMsg -> Machine -> Cmd -> HTTP Route -> [Unchecked]/[Assumed] + updated screen regions).",
    inputSchema: objSchema(projectProp, ["project"]),
  },
  {
    name: "taut_audit_filmstrip",
    description: "Run `tautc audit --filmstrip --json <project>` and return every reachable machine state variant with SPEC §4.2 witnesses, permitted controls/UiMsgs, emitted commands, disabled controls, and hidden controls.",
    inputSchema: objSchema(projectProp, ["project"]),
  },
  {
    name: "taut_query_cost",
    description: "Run `tautc query <target> --cost --json <project>` and return exact per-module/runtime raw & gzipped byte breakdown, reachability provenance, react_bytes (0 B React), and SSR/DOM region classifications.",
    inputSchema: objSchema({
      target: { type: "string", description: "Target symbol, app, machine, view, function, or module name (e.g. 'CheckoutApp')." },
      project: { type: "string", description: "Path to the Taut project directory." },
    }, ["target", "project"]),
  },
  {
    name: "taut_verify_summary",
    description: "Run `tautc verify --ci --json <project>` and return structured proof verdicts, per-module/function proof counts, and total Z3 verification condition (VC) counts.",
    inputSchema: objSchema(projectProp, ["project"]),
  },
  {
    name: "taut_audit_diff",
    description: "Compare protected rules and wire compatibility against a base source tree.",
    inputSchema: objSchema({
      base: { type: "string", description: "Path to the base (before) Taut project directory or .tt file." },
      head: { type: "string", description: "Path to the head (after) Taut project directory or .tt file." },
    }, ["base", "head"]),
  },
  {
    name: "taut_discover",
    description: "Read-only capability discovery backed by `tautc docs --json` (works with NO project directory). Omit `query` to get the compact capability map, or pass `query` and optional filters (`kind`, `realm`, `target`, `limit`) to search stdlib, official packages, runtime units, CLI commands, and recipes.",
    inputSchema: objSchema({
      query: { type: "string", description: "Optional task-intent or keyword search query (omit for capability map)." },
      kind: { type: "string", description: "Optional kind filter (e.g. 'fn', 'module', 'intrinsic', 'package', 'runtime', 'topic', 'recipe')." },
      realm: { type: "string", description: "Optional realm filter ('shared', 'server', 'client')." },
      target: { type: "string", description: "Optional target filter ('js', 'c', 'wasm')." },
      limit: { type: "integer", minimum: 1, maximum: 50, description: "Optional maximum number of matches to return." },
    }),
  },
  {
    name: "taut_docs",
    description: "Read-only exact documentation lookup backed by `tautc docs <id> [--example] --json` (works with NO project directory). Returns typed signatures, topic guides, runtime exports, or NOT SHIPPED guidance.",
    inputSchema: objSchema({
      id: { type: "string", description: "Exact topic, symbol, module, package, or runtime unit ID (e.g. 'ssr', 'Core.Array.find_index', 'router', 'taut-local')." },
      example: { type: "boolean", description: "Optional: pass `--example` to include runnable usage example." },
    }, ["id"]),
  },
  {
    name: "taut_query",
    description: "Read-only project declaration and emitted JS host-symbol search backed by `tautc query [--emitted] <pattern> --json <project>`.",
    inputSchema: objSchema({
      pattern: { type: "string", description: "Case-insensitive substring pattern to match against project declarations or emitted JS symbols." },
      project: { type: "string", description: "Optional path to the Taut project directory (defaults to server working directory)." },
      emitted: { type: "boolean", description: "Optional: pass `--emitted` to inspect emitted JS host symbols (`<view>Ssr`, `<view>Block`, `__tautSsrMeta`, `__tautHttpRoutes`)." },
    }, ["pattern"]),
  },
]);

export function resolveTautcBin(explicitBin) {
  const candidates = [
    explicitBin,
    process.env.TAUTC_BIN,
    resolve(REPO_ROOT, "compiler/.blood/bin/tautc"),
    resolve(REPO_ROOT, "compiler/tautc"),
    resolve(REPO_ROOT, "compiler/taut_driver"),
  ].filter(Boolean);
  return candidates.find((c) => existsSync(c)) || explicitBin || process.env.TAUTC_BIN || "tautc";
}

export function runTautc(bin, args, opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : 120_000;
  const activeChildren = opts.activeChildren || null;

  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const proc = spawn(bin, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: process.env });
    activeChildren?.add(proc);

    const outChunks = [];
    const errChunks = [];
    let totalBytes = 0;

    const finish = (cb) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeChildren?.delete(proc);
      cb();
    };

    const timer = setTimeout(() => {
      finish(() => {
        try { proc.kill("SIGTERM"); } catch {}
        setTimeout(() => { try { if (proc.exitCode === null) proc.kill("SIGKILL"); } catch {} }, 1000);
        rejectPromise(new Error(`tautc timed out after ${timeoutMs}ms: ${bin} ${args.join(" ")}`));
      });
    }, timeoutMs);

    proc.stdout.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes <= 32 * 1024 * 1024) outChunks.push(chunk);
    });
    proc.stderr.on("data", (chunk) => { if (errChunks.length < 256) errChunks.push(chunk); });
    proc.once("error", (err) => finish(() => rejectPromise(err)));
    proc.once("close", (code, signal) => finish(() => resolvePromise({
      exitCode: code,
      signal,
      stdout: Buffer.concat(outChunks).toString("utf8"),
      stderr: Buffer.concat(errChunks).toString("utf8"),
    })));
  });
}

function parseTautcJson(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return { ok: false, error: "Empty stdout from tautc" };
  try { return { ok: true, value: JSON.parse(trimmed) }; }
  catch (err) {
    const idx = trimmed.indexOf("{");
    if (idx > 0) {
      try { return { ok: true, value: JSON.parse(trimmed.slice(idx)) }; } catch {}
    }
    return { ok: false, error: `Invalid JSON from tautc: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function summarizeVerifyReport(result, exitCode) {
  const report = result.report;
  if (!report) return { ok: false, exitCode, error: result.error };
  const modules = Array.isArray(report.modules) ? report.modules : [];
  let totalFunctions = 0;
  let provedFunctions = 0;
  let totalVcs = 0;
  const statusCounts = {};
  const moduleSummaries = modules.map((m) => {
    const fns = Array.isArray(m?.functions) ? m.functions : [];
    let modVcs = 0;
    let modProved = 0;
    const modStatuses = {};
    for (const fn of fns) {
      totalFunctions++;
      const st = typeof fn?.status === "string" ? fn.status : "Unknown";
      statusCounts[st] = (statusCounts[st] || 0) + 1;
      modStatuses[st] = (modStatuses[st] || 0) + 1;
      if (st === "Proved") { provedFunctions++; modProved++; }
      const vcLen = Array.isArray(fn?.vcs) ? fn.vcs.length : 0;
      modVcs += vcLen;
      totalVcs += vcLen;
    }
    return {
      module: String(m?.module ?? ""),
      allProved: Boolean(m?.allProved),
      functionCount: fns.length,
      provedFunctions: modProved,
      vcCount: modVcs,
      statusCounts: modStatuses,
    };
  });

  return {
    ok: result.ok,
    exitCode,
    rules: result.rules,
    safety: result.safety,
    allProved: report.allProved,
    z3Version: typeof report.z3Version === "string" ? report.z3Version : "",
    totalDurationMs: typeof report.totalDurationMs === "number" ? report.totalDurationMs : 0,
    summary: {
      totalModules: moduleSummaries.length,
      provedModules: moduleSummaries.filter((m) => m.allProved).length,
      totalFunctions,
      provedFunctions,
      totalVcs,
      statusCounts,
    },
    modules: moduleSummaries,
  };
}

const makeToolResult = (payload, isError = false) => ({
  content: [{ type: "text", text: JSON.stringify(payload) }],
  structuredContent: payload,
  isError,
});

function paramErr(msg, code = JSONRPC_ERR.INVALID_PARAMS) {
  const err = new Error(msg);
  err.code = code;
  throw err;
}

const isPlainObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const reqStr = (v, name) => (typeof v === "string" && v.trim() ? v.trim() : paramErr(`Invalid params: '${name}' must be a non-empty string`));
const optStr = (v, name) => (v === undefined ? undefined : typeof v === "string" ? (v.trim() || undefined) : paramErr(`Invalid params: '${name}' must be a string`));
const optBool = (v, name) => (v === undefined ? false : typeof v === "boolean" ? v : paramErr(`Invalid params: '${name}' must be a boolean`));
const optPosInt = (v, name) => (v === undefined ? undefined : typeof v === "number" && Number.isInteger(v) && v >= 1 ? v : paramErr(`Invalid params: '${name}' must be a positive integer`));

export function createMcpServer(options = {}) {
  const bin = resolveTautcBin(options.bin);
  const cwd = options.cwd || process.cwd();
  const timeoutMs = options.timeoutMs || 120_000;
  const activeChildren = new Set();

  async function runJsonTool(cliArgs, { allowPlainOk = false, errIf = (r) => r.exitCode === 2, map } = {}) {
    const res = await runTautc(bin, cliArgs, { cwd, timeoutMs, activeChildren });
    const parsed = parseTautcJson(res.stdout);
    if (!parsed.ok) {
      if (allowPlainOk) {
        return makeToolResult({
          ok: res.exitCode === 0,
          exitCode: res.exitCode,
          output: res.stdout.trim(),
          error: res.exitCode === 0 ? undefined : parsed.error,
          stderr: res.stderr.trim(),
        }, res.exitCode !== 0);
      }
      return makeToolResult({ ok: false, exitCode: res.exitCode, error: parsed.error, stderr: res.stderr.trim() }, true);
    }
    const payload = map ? map(parsed.value, res.exitCode) : { ...parsed.value, exitCode: res.exitCode };
    return makeToolResult(payload, errIf(res, parsed.value));
  }

  const nonZeroNotOk = (r, v) => r.exitCode !== 0 && v?.ok !== true;

  async function executeTool(name, args) {
    if (!isPlainObj(args)) paramErr("Invalid params: tool arguments must be an object");
    switch (name) {
      case "taut_audit_interactions":
        return runJsonTool(["audit", "--interactions", "--json", resolve(cwd, reqStr(args.project, "project"))]);
      case "taut_audit_filmstrip":
        return runJsonTool(["audit", "--filmstrip", "--json", resolve(cwd, reqStr(args.project, "project"))]);
      case "taut_query_cost":
        return runJsonTool(["query", reqStr(args.target, "target"), "--cost", "--json", resolve(cwd, reqStr(args.project, "project"))], { errIf: nonZeroNotOk });
      case "taut_verify_summary":
        return runJsonTool(["verify", "--ci", "--json", resolve(cwd, reqStr(args.project, "project"))], { map: summarizeVerifyReport });
      case "taut_audit_diff":
        return runJsonTool(["audit", "--ci", "--diff", resolve(cwd, reqStr(args.base, "base")), "--json", resolve(cwd, reqStr(args.head, "head"))]);
      case "taut_discover": {
        const cliArgs = ["docs"];
        const flags = [
          ["-s", optStr(args.query, "query")],
          ["--kind", optStr(args.kind, "kind")],
          ["--realm", optStr(args.realm, "realm")],
          ["--target", optStr(args.target, "target")],
          ["--limit", optPosInt(args.limit, "limit")],
        ];
        for (const [flag, val] of flags) if (val !== undefined) cliArgs.push(flag, String(val));
        cliArgs.push("--json");
        return runJsonTool(cliArgs, { allowPlainOk: true, errIf: nonZeroNotOk });
      }
      case "taut_docs": {
        const cliArgs = ["docs", reqStr(args.id, "id")];
        if (optBool(args.example, "example")) cliArgs.push("--example");
        cliArgs.push("--json");
        return runJsonTool(cliArgs, { allowPlainOk: true, errIf: nonZeroNotOk });
      }
      case "taut_query": {
        const pattern = reqStr(args.pattern, "pattern");
        const projectOpt = optStr(args.project, "project");
        const cliArgs = ["query"];
        if (optBool(args.emitted, "emitted")) cliArgs.push("--emitted");
        cliArgs.push(pattern, "--json", projectOpt ? resolve(cwd, projectOpt) : cwd);
        return runJsonTool(cliArgs, { errIf: nonZeroNotOk });
      }
      default:
        paramErr(`Unknown tool: '${name}'`, JSONRPC_ERR.METHOD_NOT_FOUND);
    }
  }

  const rpcErr = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

  async function handleMessage(msg) {
    if (!isPlainObj(msg)) return rpcErr(null, JSONRPC_ERR.INVALID_REQUEST, "Invalid JSON-RPC Request object");
    const hasId = Object.hasOwn(msg, "id");
    const id = hasId ? msg.id : undefined;
    if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return hasId ? rpcErr(id ?? null, JSONRPC_ERR.INVALID_REQUEST, "Expected jsonrpc '2.0' and string method") : null;
    }
    if (!hasId) return null;

    const { method, params } = msg;
    try {
      if (method === "initialize") {
        if (params !== undefined && !isPlainObj(params)) return rpcErr(id, JSONRPC_ERR.INVALID_PARAMS, "initialize params must be an object");
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: (typeof params?.protocolVersion === "string" && params.protocolVersion) || PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions: SERVER_INSTRUCTIONS,
          },
        };
      }
      if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
      if (method === "tools/list") {
        if (params !== undefined && !isPlainObj(params)) return rpcErr(id, JSONRPC_ERR.INVALID_PARAMS, "tools/list params must be an object");
        return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
      }
      if (method === "tools/call") {
        if (!isPlainObj(params)) return rpcErr(id, JSONRPC_ERR.INVALID_PARAMS, "tools/call requires params object");
        if (typeof params.name !== "string" || !params.name.trim()) return rpcErr(id, JSONRPC_ERR.INVALID_PARAMS, "tools/call requires non-empty string 'name'");
        return { jsonrpc: "2.0", id, result: await executeTool(params.name, params.arguments ?? {}) };
      }
      return rpcErr(id, JSONRPC_ERR.METHOD_NOT_FOUND, `Method not found: ${method}`);
    } catch (err) {
      return rpcErr(id, typeof err?.code === "number" ? err.code : JSONRPC_ERR.INTERNAL_ERROR, err instanceof Error ? err.message : String(err));
    }
  }

  function shutdown() {
    for (const proc of activeChildren) { try { proc.kill("SIGTERM"); } catch {} }
    activeChildren.clear();
  }

  return { bin, cwd, handleMessage, executeTool, shutdown };
}

export function encodeRpcMessage(obj, mode = "jsonl") {
  const json = JSON.stringify(obj);
  return mode === "framed" ? `Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}` : `${json}\n`;
}

export function createRpcFramingParser(onMessage) {
  let buf = Buffer.alloc(0);

  const emitJson = (text, mode) => {
    try { onMessage({ message: JSON.parse(text), mode }); }
    catch (err) { onMessage({ parseError: err instanceof Error ? err.message : String(err), mode }); }
  };

  function drain() {
    while (buf.length > 0) {
      let skip = 0;
      while (skip < buf.length && (buf[skip] === 0x20 || buf[skip] === 0x09 || buf[skip] === 0x0d || buf[skip] === 0x0a)) skip++;
      if (skip > 0) buf = buf.subarray(skip);
      if (buf.length === 0) break;

      const head = buf.subarray(0, Math.min(buf.length, 32)).toString("ascii").toLowerCase();
      if (head.startsWith("content-length:") || head.startsWith("content-type:")) {
        let sepIdx = buf.indexOf("\r\n\r\n");
        let sepLen = 4;
        const lfIdx = buf.indexOf("\n\n");
        if (lfIdx !== -1 && (sepIdx === -1 || lfIdx < sepIdx)) { sepIdx = lfIdx; sepLen = 2; }
        if (sepIdx === -1) break;
        const match = buf.subarray(0, sepIdx).toString("ascii").match(/content-length\s*:\s*(\d+)/i);
        if (!match) {
          buf = buf.subarray(sepIdx + sepLen);
          onMessage({ parseError: "Missing Content-Length header", mode: "framed" });
          continue;
        }
        const frameEnd = sepIdx + sepLen + Number.parseInt(match[1], 10);
        if (buf.length < frameEnd) break;
        const body = buf.subarray(sepIdx + sepLen, frameEnd).toString("utf8");
        buf = buf.subarray(frameEnd);
        emitJson(body, "framed");
        continue;
      }

      const nlIdx = buf.indexOf(0x0a);
      if (nlIdx === -1) break;
      const line = buf.subarray(0, nlIdx).toString("utf8").trim();
      buf = buf.subarray(nlIdx + 1);
      if (line) emitJson(line, "jsonl");
    }
  }

  return {
    push(chunk) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
      buf = buf.length === 0 ? b : Buffer.concat([buf, b]);
      drain();
    },
    flushEof() {
      const rem = buf.toString("utf8").trim();
      buf = Buffer.alloc(0);
      if (rem) emitJson(rem, "jsonl");
    },
  };
}

export function attachStdioServer(server, stdin = process.stdin, stdout = process.stdout) {
  let pending = 0;
  let stdinEnded = false;
  let closed = false;

  const maybeFinish = () => {
    if (stdinEnded && pending === 0 && !closed) { closed = true; server.shutdown(); }
  };
  const write = (resp, mode) => { if (resp && !closed) stdout.write(encodeRpcMessage(resp, mode)); };

  const parser = createRpcFramingParser((ev) => {
    if (ev.parseError) {
      write({ jsonrpc: "2.0", id: null, error: { code: JSONRPC_ERR.PARSE_ERROR, message: `Parse error: ${ev.parseError}` } }, ev.mode);
      return;
    }
    pending++;
    Promise.resolve(server.handleMessage(ev.message))
      .then((resp) => write(resp, ev.mode))
      .catch((err) => {
        const id = ev.message && Object.hasOwn(ev.message, "id") ? ev.message.id : null;
        write({ jsonrpc: "2.0", id, error: { code: JSONRPC_ERR.INTERNAL_ERROR, message: err instanceof Error ? err.message : String(err) } }, ev.mode);
      })
      .finally(() => { pending--; maybeFinish(); });
  });

  stdin.on("data", (chunk) => parser.push(chunk));
  stdin.on("end", () => { parser.flushEof(); stdinEnded = true; maybeFinish(); });
  stdin.on("close", () => { stdinEnded = true; maybeFinish(); });

  return { close() { closed = true; server.shutdown(); } };
}

const safeRealpath = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
if (typeof process !== "undefined" && process.argv[1] && safeRealpath(process.argv[1]) === safeRealpath(__filename)) {
  const argv = process.argv.slice(2);
  let bin = "";
  let cwd = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--bin" && i + 1 < argv.length) bin = resolve(argv[++i]);
    else if (argv[i] === "--cwd" && i + 1 < argv.length) cwd = resolve(argv[++i]);
    else if (argv[i] === "--help" || argv[i] === "-h") {
      process.stderr.write("Usage: node packages/taut-devtools/mcp_server.mjs [--bin <path-to-tautc>] [--cwd <dir>]\n");
      process.exit(0);
    }
  }
  const attached = attachStdioServer(createMcpServer({ bin, cwd }), process.stdin, process.stdout);
  const onSignal = () => { attached.close(); process.exit(0); };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
}
