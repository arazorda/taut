#!/usr/bin/env node
/**
 * Taut DevTools MCP JSON-RPC 2.0 Trace & Audit Server (`packages/taut-devtools/mcp_server.mjs`)
 *
 * Implements standard Model Context Protocol (MCP) JSON-RPC 2.0 over stdio, supporting BOTH:
 *   1. Content-Length framed transport (`Content-Length: N\r\n\r\n<json>`)
 *   2. Newline-delimited JSON-RPC transport (`<json>\n`)
 *
 * Zero external npm dependencies; runs identically on Bun 1.4.5+ and Node v26+.
 *
 * Tools backed by the real `tautc` binary (configured via `--bin <path>` or `TAUTC_BIN`):
 *   - `taut_audit_interactions`: `tautc audit --interactions --json <project>`
 *   - `taut_audit_filmstrip`:    `tautc audit --filmstrip --json <project>`
 *   - `taut_query_cost`:         `tautc query <target> --cost --json <project>`
 *   - `taut_verify_summary`:     `tautc verify --ci --json <project>`
 *   - `taut_audit_diff`:         `tautc audit --diff <base> --separated --filmstrip --json <head>`
 *   - `taut_discover`:           `tautc docs [-s <query>] [--kind ..] [--realm ..] [--target ..] [--limit ..] --json`
 *   - `taut_docs`:               `tautc docs <id> [--example] --json`
 *   - `taut_query`:              `tautc query [--emitted] <pattern> --json <project>`
 */

import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = resolve(__dirname, "../..");

export const PROTOCOL_VERSION = "2024-11-05";
export const SERVER_INFO = Object.freeze({
  name: "taut-devtools-mcp",
  version: "0.1.0",
});

export const SERVER_INSTRUCTIONS =
  "Before writing custom helpers, adding npm dependencies, or assuming a Taut capability is missing, call `taut_discover` (runs `tautc docs`) or `taut_docs` (runs `tautc docs <id>`) to search Taut's offline stdlib, official packages, runtime units, and recipes — both work with no project directory. Use `taut_query` (with `emitted: true` to inspect `<view>Ssr`, `<view>Block`, `__tautSsrMeta`, `__tautHttpRoutes`) to inspect project declarations, and use `taut_audit_*`, `taut_verify_summary`, and `taut_query_cost` for formal verification and cost audits.";

export const JSONRPC_ERR = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
});

export const TOOLS = Object.freeze([
  {
    name: "taut_audit_interactions",
    description:
      "Run `tautc audit --interactions --json <project>` and return the structured Action-to-Outcome decision table (control -> UiMsg -> Machine -> Cmd -> HTTP Route -> [L3 Proved]/[Assumed] + updated screen regions).",
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description: "Path to the Taut project directory (or .tt file).",
        },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "taut_audit_filmstrip",
    description:
      "Run `tautc audit --filmstrip --json <project>` and return every reachable machine state variant with SPEC §4.2 witnesses, permitted controls/UiMsgs, emitted commands, disabled controls, and hidden controls.",
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description: "Path to the Taut project directory (or .tt file).",
        },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "taut_query_cost",
    description:
      "Run `tautc query <target> --cost --json <project>` and return exact per-module/runtime raw & gzipped byte breakdown, reachability provenance, react_bytes (0 B React), and SSR/DOM region classifications.",
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: "Target symbol, app, machine, view, function, or module name (e.g. 'CheckoutApp').",
        },
        project: {
          type: "string",
          description: "Path to the Taut project directory.",
        },
      },
      required: ["target", "project"],
      additionalProperties: false,
    },
  },
  {
    name: "taut_verify_summary",
    description:
      "Run `tautc verify --ci --json <project>` and return structured proof verdicts, per-module/function proof counts, and total Z3 verification condition (VC) counts.",
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description: "Path to the Taut project directory (or .tt file).",
        },
        z3_only: {
          type: "boolean",
          description: "Optional: pass `--z3-only` to `tautc verify`.",
        },
        no_cache: {
          type: "boolean",
          description: "Optional: pass `--no-cache` to `tautc verify`.",
        },
      },
      required: ["project"],
      additionalProperties: false,
    },
  },
  {
    name: "taut_audit_diff",
    description:
      "Run `tautc audit --diff <base> --separated --filmstrip --json <head>` and return conservative verdict alongside separated Changed, Established Unchanged, Still Requires Review sections and before/after Inhabitation Filmstrip diff.",
    inputSchema: {
      type: "object",
      properties: {
        base: {
          type: "string",
          description: "Path to the base (before) Taut project directory or .tt file.",
        },
        head: {
          type: "string",
          description: "Path to the head (after) Taut project directory or .tt file.",
        },
        z3: {
          type: "boolean",
          description: "Optional: enable Z3 semantic equivalence checking (`--z3`).",
        },
      },
      required: ["base", "head"],
      additionalProperties: false,
    },
  },
  {
    name: "taut_discover",
    description:
      "Read-only capability discovery backed by `tautc docs --json` (works with NO project directory). Omit `query` to get the compact capability map, or pass `query` and optional filters (`kind`, `realm`, `target`, `limit`) to search stdlib, official packages, runtime units, CLI commands, and recipes.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Optional task-intent or keyword search query (omit for capability map).",
        },
        kind: {
          type: "string",
          description: "Optional kind filter (e.g. 'fn', 'module', 'intrinsic', 'package', 'runtime', 'topic', 'recipe').",
        },
        realm: {
          type: "string",
          description: "Optional realm filter ('shared', 'server', 'client').",
        },
        target: {
          type: "string",
          description: "Optional target filter ('js', 'c', 'wasm').",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Optional maximum number of matches to return.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "taut_docs",
    description:
      "Read-only exact documentation lookup backed by `tautc docs <id> [--example] --json` (works with NO project directory). Returns typed signatures, topic guides, runtime exports, or NOT SHIPPED guidance.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Exact topic, symbol, module, package, or runtime unit ID (e.g. 'ssr', 'Core.Array.find_index', 'router', 'taut-local').",
        },
        example: {
          type: "boolean",
          description: "Optional: pass `--example` to include runnable usage example.",
        },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "taut_query",
    description:
      "Read-only project declaration and emitted JS host-symbol search backed by `tautc query [--emitted] <pattern> --json <project>`.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: {
          type: "string",
          description: "Case-insensitive substring pattern to match against project declarations or emitted JS symbols.",
        },
        project: {
          type: "string",
          description: "Optional path to the Taut project directory (defaults to server working directory).",
        },
        emitted: {
          type: "boolean",
          description: "Optional: pass `--emitted` to inspect emitted JS host symbols (`<view>Ssr`, `<view>Block`, `__tautSsrMeta`, `__tautHttpRoutes`).",
        },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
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

  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return explicitBin || process.env.TAUTC_BIN || "tautc";
}

function resolveProjectPath(p, cwd) {
  if (typeof p !== "string" || p.trim().length === 0) {
    return null;
  }
  return resolve(cwd || process.cwd(), p);
}

/**
 * Spawns `tautc` cleanly without blocking the event loop, tracks active children
 * so shutdown kills any in-flight subprocesses cleanly, and captures stdout/stderr.
 */
export function runTautc(bin, args, opts = {}) {
  const cwd = opts.cwd || process.cwd();
  const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs > 0 ? opts.timeoutMs : 120_000;
  const activeChildren = opts.activeChildren || null;

  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const proc = spawn(bin, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    if (activeChildren) activeChildren.add(proc);

    const outChunks = [];
    const errChunks = [];
    let totalBytes = 0;
    const maxBytes = 32 * 1024 * 1024;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        proc.kill("SIGTERM");
      } catch {}
      setTimeout(() => {
        try {
          if (proc.exitCode === null) proc.kill("SIGKILL");
        } catch {}
      }, 1000);
      if (activeChildren) activeChildren.delete(proc);
      rejectPromise(new Error(`tautc timed out after ${timeoutMs}ms: ${bin} ${args.join(" ")}`));
    }, timeoutMs);

    proc.stdout.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes <= maxBytes) outChunks.push(chunk);
    });
    proc.stderr.on("data", (chunk) => {
      if (errChunks.length < 256) errChunks.push(chunk);
    });

    proc.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activeChildren) activeChildren.delete(proc);
      rejectPromise(err);
    });

    proc.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (activeChildren) activeChildren.delete(proc);
      resolvePromise({
        exitCode: code,
        signal,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });
  });
}

function parseTautcJson(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return { ok: false, error: "Empty stdout from tautc" };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch (err) {
    // Some commands may print leading status lines before the JSON object.
    const idx = trimmed.indexOf("{");
    if (idx > 0) {
      try {
        return { ok: true, value: JSON.parse(trimmed.slice(idx)) };
      } catch {}
    }
    return { ok: false, error: `Invalid JSON from tautc: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function summarizeVerifyReport(report, exitCode) {
  const modules = Array.isArray(report?.modules) ? report.modules : [];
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
      if (st === "Proved") {
        provedFunctions++;
        modProved++;
      }
      const vcLen = Array.isArray(fn?.vcs) ? fn.vcs.length : 0;
      modVcs += vcLen;
      totalVcs += vcLen;
    }
    return {
      module: String(m?.module ?? ""),
      level: String(m?.level ?? ""),
      allProved: Boolean(m?.allProved),
      functionCount: fns.length,
      provedFunctions: modProved,
      vcCount: modVcs,
      statusCounts: modStatuses,
    };
  });

  const provedModules = moduleSummaries.filter((m) => m.allProved).length;
  return {
    ok: true,
    exitCode,
    allProved: Boolean(report?.allProved),
    z3Version: typeof report?.z3Version === "string" ? report.z3Version : "",
    totalDurationMs: typeof report?.totalDurationMs === "number" ? report.totalDurationMs : 0,
    summary: {
      totalModules: moduleSummaries.length,
      provedModules,
      totalFunctions,
      provedFunctions,
      totalVcs,
      statusCounts,
    },
    modules: moduleSummaries,
  };
}

function makeToolResult(payload, isError = false) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload),
      },
    ],
    structuredContent: payload,
    isError,
  };
}

function assertNonEmptyString(val, name) {
  if (typeof val !== "string" || val.trim().length === 0) {
    const err = new Error(`Invalid params: '${name}' must be a non-empty string`);
    err.code = JSONRPC_ERR.INVALID_PARAMS;
    throw err;
  }
  return val.trim();
}

function assertOptionalString(val, name) {
  if (val === undefined) return undefined;
  if (typeof val !== "string") {
    const err = new Error(`Invalid params: '${name}' must be a string`);
    err.code = JSONRPC_ERR.INVALID_PARAMS;
    throw err;
  }
  const t = val.trim();
  return t.length > 0 ? t : undefined;
}

function assertOptionalPositiveInt(val, name) {
  if (val === undefined) return undefined;
  if (typeof val !== "number" || !Number.isInteger(val) || val < 1) {
    const err = new Error(`Invalid params: '${name}' must be a positive integer`);
    err.code = JSONRPC_ERR.INVALID_PARAMS;
    throw err;
  }
  return val;
}

export function createMcpServer(options = {}) {
  const bin = resolveTautcBin(options.bin);
  const cwd = options.cwd || process.cwd();
  const timeoutMs = options.timeoutMs || 120_000;
  const activeChildren = new Set();

  async function executeTool(name, args) {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      const err = new Error("Invalid params: tool arguments must be an object");
      err.code = JSONRPC_ERR.INVALID_PARAMS;
      throw err;
    }

    switch (name) {
      case "taut_audit_interactions": {
        const project = resolveProjectPath(assertNonEmptyString(args.project, "project"), cwd);
        const res = await runTautc(bin, ["audit", "--interactions", "--json", project], {
          cwd,
          timeoutMs,
          activeChildren,
        });
        const parsed = parseTautcJson(res.stdout);
        if (!parsed.ok) {
          return makeToolResult(
            { ok: false, exitCode: res.exitCode, error: parsed.error, stderr: res.stderr.trim() },
            true,
          );
        }
        return makeToolResult({ ...parsed.value, exitCode: res.exitCode }, res.exitCode === 2);
      }

      case "taut_audit_filmstrip": {
        const project = resolveProjectPath(assertNonEmptyString(args.project, "project"), cwd);
        const res = await runTautc(bin, ["audit", "--filmstrip", "--json", project], {
          cwd,
          timeoutMs,
          activeChildren,
        });
        const parsed = parseTautcJson(res.stdout);
        if (!parsed.ok) {
          return makeToolResult(
            { ok: false, exitCode: res.exitCode, error: parsed.error, stderr: res.stderr.trim() },
            true,
          );
        }
        return makeToolResult({ ...parsed.value, exitCode: res.exitCode }, res.exitCode === 2);
      }

      case "taut_query_cost": {
        const target = assertNonEmptyString(args.target, "target");
        const project = resolveProjectPath(assertNonEmptyString(args.project, "project"), cwd);
        const res = await runTautc(bin, ["query", target, "--cost", "--json", project], {
          cwd,
          timeoutMs,
          activeChildren,
        });
        const parsed = parseTautcJson(res.stdout);
        if (!parsed.ok) {
          return makeToolResult(
            { ok: false, exitCode: res.exitCode, error: parsed.error, stderr: res.stderr.trim() },
            true,
          );
        }
        return makeToolResult(
          { ...parsed.value, exitCode: res.exitCode },
          res.exitCode !== 0 && parsed.value?.ok !== true,
        );
      }

      case "taut_verify_summary": {
        const project = resolveProjectPath(assertNonEmptyString(args.project, "project"), cwd);
        const cliArgs = ["verify", "--ci", "--json"];
        if (args.z3_only === true) cliArgs.push("--z3-only");
        if (args.no_cache === true) cliArgs.push("--no-cache");
        cliArgs.push(project);
        const res = await runTautc(bin, cliArgs, { cwd, timeoutMs, activeChildren });
        const parsed = parseTautcJson(res.stdout);
        if (!parsed.ok) {
          return makeToolResult(
            { ok: false, exitCode: res.exitCode, error: parsed.error, stderr: res.stderr.trim() },
            true,
          );
        }
        const summary = summarizeVerifyReport(parsed.value, res.exitCode);
        return makeToolResult(summary, res.exitCode === 2);
      }

      case "taut_audit_diff": {
        const base = resolveProjectPath(assertNonEmptyString(args.base, "base"), cwd);
        const head = resolveProjectPath(assertNonEmptyString(args.head, "head"), cwd);
        const cliArgs = ["audit", "--diff", base, "--separated", "--filmstrip", "--json"];
        if (args.z3 === true) cliArgs.push("--z3");
        cliArgs.push(head);
        const res = await runTautc(bin, cliArgs, { cwd, timeoutMs, activeChildren });
        const parsed = parseTautcJson(res.stdout);
        if (!parsed.ok) {
          return makeToolResult(
            { ok: false, exitCode: res.exitCode, error: parsed.error, stderr: res.stderr.trim() },
            true,
          );
        }
        const raw = parsed.value;
        const separated = raw?.separated ?? {
          changed: [],
          established_unchanged: [],
          still_requires_review: [],
        };
        return makeToolResult(
          {
            ...raw,
            exitCode: res.exitCode,
            separated,
            changed: separated.changed ?? [],
            established_unchanged: separated.established_unchanged ?? [],
            still_requires_review: separated.still_requires_review ?? [],
          },
          res.exitCode === 2,
        );
      }

      case "taut_discover": {
        const query = assertOptionalString(args.query, "query");
        const kind = assertOptionalString(args.kind, "kind");
        const realm = assertOptionalString(args.realm, "realm");
        const target = assertOptionalString(args.target, "target");
        const limit = assertOptionalPositiveInt(args.limit, "limit");
        const cliArgs = ["docs"];
        if (query !== undefined) cliArgs.push("-s", query);
        if (kind !== undefined) cliArgs.push("--kind", kind);
        if (realm !== undefined) cliArgs.push("--realm", realm);
        if (target !== undefined) cliArgs.push("--target", target);
        if (limit !== undefined) cliArgs.push("--limit", String(limit));
        cliArgs.push("--json");
        const res = await runTautc(bin, cliArgs, { cwd, timeoutMs, activeChildren });
        const parsed = parseTautcJson(res.stdout);
        if (!parsed.ok) {
          return makeToolResult(
            {
              ok: res.exitCode === 0,
              exitCode: res.exitCode,
              output: res.stdout.trim(),
              error: res.exitCode === 0 ? undefined : parsed.error,
              stderr: res.stderr.trim(),
            },
            res.exitCode !== 0,
          );
        }
        return makeToolResult(
          { ...parsed.value, exitCode: res.exitCode },
          res.exitCode !== 0 && parsed.value?.ok !== true,
        );
      }

      case "taut_docs": {
        const id = assertNonEmptyString(args.id, "id");
        if (args.example !== undefined && typeof args.example !== "boolean") {
          const err = new Error("Invalid params: 'example' must be a boolean");
          err.code = JSONRPC_ERR.INVALID_PARAMS;
          throw err;
        }
        const cliArgs = ["docs", id];
        if (args.example === true) cliArgs.push("--example");
        cliArgs.push("--json");
        const res = await runTautc(bin, cliArgs, { cwd, timeoutMs, activeChildren });
        const parsed = parseTautcJson(res.stdout);
        if (!parsed.ok) {
          return makeToolResult(
            {
              ok: res.exitCode === 0,
              exitCode: res.exitCode,
              output: res.stdout.trim(),
              error: res.exitCode === 0 ? undefined : parsed.error,
              stderr: res.stderr.trim(),
            },
            res.exitCode !== 0,
          );
        }
        return makeToolResult(
          { ...parsed.value, exitCode: res.exitCode },
          res.exitCode !== 0 && parsed.value?.ok !== true,
        );
      }

      case "taut_query": {
        const pattern = assertNonEmptyString(args.pattern, "pattern");
        const projectOpt = assertOptionalString(args.project, "project");
        if (args.emitted !== undefined && typeof args.emitted !== "boolean") {
          const err = new Error("Invalid params: 'emitted' must be a boolean");
          err.code = JSONRPC_ERR.INVALID_PARAMS;
          throw err;
        }
        const project = projectOpt !== undefined ? resolveProjectPath(projectOpt, cwd) : cwd;
        const cliArgs = ["query"];
        if (args.emitted === true) cliArgs.push("--emitted");
        cliArgs.push(pattern, "--json", project);
        const res = await runTautc(bin, cliArgs, { cwd, timeoutMs, activeChildren });
        const parsed = parseTautcJson(res.stdout);
        if (!parsed.ok) {
          return makeToolResult(
            { ok: false, exitCode: res.exitCode, error: parsed.error, stderr: res.stderr.trim() },
            true,
          );
        }
        return makeToolResult(
          { ...parsed.value, exitCode: res.exitCode },
          res.exitCode !== 0 && parsed.value?.ok !== true,
        );
      }

      default: {
        const err = new Error(`Unknown tool: '${name}'`);
        err.code = JSONRPC_ERR.METHOD_NOT_FOUND;
        throw err;
      }
    }
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
      return {
        jsonrpc: "2.0",
        id: null,
        error: { code: JSONRPC_ERR.INVALID_REQUEST, message: "Invalid JSON-RPC Request object" },
      };
    }

    const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
    const id = hasId ? msg.id : undefined;

    if (msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      if (!hasId) return null;
      return {
        jsonrpc: "2.0",
        id: id ?? null,
        error: { code: JSONRPC_ERR.INVALID_REQUEST, message: "Expected jsonrpc '2.0' and string method" },
      };
    }

    const method = msg.method;
    const params = msg.params;

    // Notifications (no `id`) must never produce a JSON-RPC response.
    if (!hasId) {
      return null;
    }

    try {
      if (method === "initialize") {
        if (params !== undefined && (typeof params !== "object" || params === null || Array.isArray(params))) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: JSONRPC_ERR.INVALID_PARAMS, message: "initialize params must be an object" },
          };
        }
        const clientProto = typeof params?.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_VERSION;
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: clientProto || PROTOCOL_VERSION,
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: SERVER_INFO,
            instructions: SERVER_INSTRUCTIONS,
          },
        };
      }

      if (method === "ping") {
        return { jsonrpc: "2.0", id, result: {} };
      }

      if (method === "tools/list") {
        if (params !== undefined && (typeof params !== "object" || params === null || Array.isArray(params))) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: JSONRPC_ERR.INVALID_PARAMS, message: "tools/list params must be an object" },
          };
        }
        return {
          jsonrpc: "2.0",
          id,
          result: { tools: TOOLS },
        };
      }

      if (method === "tools/call") {
        if (!params || typeof params !== "object" || Array.isArray(params)) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: JSONRPC_ERR.INVALID_PARAMS, message: "tools/call requires params object" },
          };
        }
        if (typeof params.name !== "string" || params.name.trim().length === 0) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: JSONRPC_ERR.INVALID_PARAMS, message: "tools/call requires non-empty string 'name'" },
          };
        }
        const toolArgs = params.arguments === undefined ? {} : params.arguments;
        const result = await executeTool(params.name, toolArgs);
        return { jsonrpc: "2.0", id, result };
      }

      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: JSONRPC_ERR.METHOD_NOT_FOUND,
          message: `Method not found: ${method}`,
        },
      };
    } catch (err) {
      const code =
        typeof err?.code === "number"
          ? err.code
          : JSONRPC_ERR.INTERNAL_ERROR;
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code,
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  function shutdown() {
    for (const proc of activeChildren) {
      try {
        proc.kill("SIGTERM");
      } catch {}
    }
    activeChildren.clear();
  }

  return {
    bin,
    cwd,
    handleMessage,
    executeTool,
    shutdown,
  };
}

/**
 * Encodes a JSON-RPC message using either Content-Length framing (`mode === "framed"`)
 * or newline-delimited JSON (`mode === "jsonl"`).
 */
export function encodeRpcMessage(obj, mode = "jsonl") {
  const json = JSON.stringify(obj);
  if (mode === "framed") {
    const byteLen = Buffer.byteLength(json, "utf8");
    return `Content-Length: ${byteLen}\r\n\r\n${json}`;
  }
  return `${json}\n`;
}

/**
 * Incremental stdio stream reader supporting BOTH Content-Length framed messages
 * AND newline-delimited JSON-RPC messages seamlessly (auto-detected per message).
 */
export function createRpcFramingParser(onMessage) {
  let buf = Buffer.alloc(0);

  function drain() {
    while (buf.length > 0) {
      // Skip leading CR/LF/whitespace between messages
      let skip = 0;
      while (skip < buf.length && (buf[skip] === 0x20 || buf[skip] === 0x09 || buf[skip] === 0x0d || buf[skip] === 0x0a)) {
        skip++;
      }
      if (skip > 0) {
        buf = buf.subarray(skip);
      }
      if (buf.length === 0) break;

      // Detect Content-Length header framing (case-insensitive "content-length:")
      const headAscii = buf.subarray(0, Math.min(buf.length, 32)).toString("ascii").toLowerCase();
      if (headAscii.startsWith("content-length:") || headAscii.startsWith("content-type:")) {
        let sepIdx = buf.indexOf("\r\n\r\n");
        let sepLen = 4;
        const lfIdx = buf.indexOf("\n\n");
        if (lfIdx !== -1 && (sepIdx === -1 || lfIdx < sepIdx)) {
          sepIdx = lfIdx;
          sepLen = 2;
        }
        if (sepIdx === -1) break; // wait for complete header block

        const headerText = buf.subarray(0, sepIdx).toString("ascii");
        const match = headerText.match(/content-length\s*:\s*(\d+)/i);
        if (!match) {
          buf = buf.subarray(sepIdx + sepLen);
          onMessage({ parseError: "Missing Content-Length header", mode: "framed" });
          continue;
        }
        const contentLen = Number.parseInt(match[1], 10);
        const frameEnd = sepIdx + sepLen + contentLen;
        if (buf.length < frameEnd) break; // wait for complete body

        const bodyText = buf.subarray(sepIdx + sepLen, frameEnd).toString("utf8");
        buf = buf.subarray(frameEnd);
        try {
          const parsed = JSON.parse(bodyText);
          onMessage({ message: parsed, mode: "framed" });
        } catch (err) {
          onMessage({
            parseError: err instanceof Error ? err.message : String(err),
            mode: "framed",
          });
        }
        continue;
      }

      // Otherwise treat as newline-delimited JSON-RPC
      const nlIdx = buf.indexOf(0x0a);
      if (nlIdx === -1) break; // wait for newline
      const line = buf.subarray(0, nlIdx).toString("utf8").trim();
      buf = buf.subarray(nlIdx + 1);
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        onMessage({ message: parsed, mode: "jsonl" });
      } catch (err) {
        onMessage({
          parseError: err instanceof Error ? err.message : String(err),
          mode: "jsonl",
        });
      }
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
      if (!rem) return;
      try {
        const parsed = JSON.parse(rem);
        onMessage({ message: parsed, mode: "jsonl" });
      } catch (err) {
        onMessage({
          parseError: err instanceof Error ? err.message : String(err),
          mode: "jsonl",
        });
      }
    },
  };
}

export function attachStdioServer(server, stdin = process.stdin, stdout = process.stdout) {
  let pending = 0;
  let stdinEnded = false;
  let closed = false;

  const maybeFinish = () => {
    if (stdinEnded && pending === 0 && !closed) {
      closed = true;
      server.shutdown();
    }
  };

  const writeResponse = (resp, mode) => {
    if (!resp || closed) return;
    stdout.write(encodeRpcMessage(resp, mode));
  };

  const parser = createRpcFramingParser((ev) => {
    if (ev.parseError) {
      writeResponse(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: JSONRPC_ERR.PARSE_ERROR, message: `Parse error: ${ev.parseError}` },
        },
        ev.mode,
      );
      return;
    }

    pending++;
    Promise.resolve(server.handleMessage(ev.message))
      .then((resp) => {
        if (resp) writeResponse(resp, ev.mode);
      })
      .catch((err) => {
        const id = ev.message && Object.prototype.hasOwnProperty.call(ev.message, "id") ? ev.message.id : null;
        writeResponse(
          {
            jsonrpc: "2.0",
            id,
            error: {
              code: JSONRPC_ERR.INTERNAL_ERROR,
              message: err instanceof Error ? err.message : String(err),
            },
          },
          ev.mode,
        );
      })
      .finally(() => {
        pending--;
        maybeFinish();
      });
  });

  stdin.on("data", (chunk) => parser.push(chunk));
  stdin.on("end", () => {
    parser.flushEof();
    stdinEnded = true;
    maybeFinish();
  });
  stdin.on("close", () => {
    stdinEnded = true;
    maybeFinish();
  });

  return {
    close() {
      closed = true;
      server.shutdown();
    },
  };
}

function parseCliArgs(argv) {
  let bin = "";
  let cwd = process.cwd();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--bin" && i + 1 < argv.length) {
      bin = resolve(argv[++i]);
    } else if (a === "--cwd" && i + 1 < argv.length) {
      cwd = resolve(argv[++i]);
    } else if (a === "--help" || a === "-h") {
      process.stderr.write(
        "Usage: node packages/taut-devtools/mcp_server.mjs [--bin <path-to-tautc>] [--cwd <dir>]\n",
      );
      process.exit(0);
    }
  }
  return { bin, cwd };
}

function safeRealpath(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

const isMain =
  typeof process !== "undefined" &&
  Boolean(process.argv[1]) &&
  safeRealpath(process.argv[1]) === safeRealpath(__filename);

if (isMain) {
  const { bin, cwd } = parseCliArgs(process.argv.slice(2));
  const server = createMcpServer({ bin, cwd });
  const attached = attachStdioServer(server, process.stdin, process.stdout);

  const onSignal = () => {
    attached.close();
    process.exit(0);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
}
