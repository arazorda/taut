/**
 * Taut Gate 5 Track 3 — DevTools Trace Inspector (0 B React), MCP JSON-RPC 2.0 Server
 * & OpenAPI 3.1 / GraphQL Client Codegen End-to-End Suite (`diff_gate5_devtools_codegen.ts`)
 *
 * Runs identically on BOTH Bun (1.4.5) and Node (v26.15.1) + real Headless Chromium CDP:
 *   bun run compiler/tests/diff_gate5_devtools_codegen.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate5_devtools_codegen.ts [--bin <path-to-tautc>]
 */

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CdpBrowser, startTestServer } from "./helpers/browser_cdp.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const CHECKOUT_DIR = resolve(REPO_ROOT, "examples/checkout");
const MCP_SERVER_PATH = resolve(REPO_ROOT, "packages/taut-devtools/mcp_server.mjs");
const TRACE_INSPECTOR_PATH = resolve(REPO_ROOT, "packages/taut-devtools/trace_inspector.mjs");
const IMPORT_OPENAPI_PATH = resolve(REPO_ROOT, "packages/taut-import-openapi/import_openapi.mjs");
const IMPORT_GRAPHQL_PATH = resolve(REPO_ROOT, "packages/taut-import-openapi/import_graphql.mjs");

let passed = 0;
let failed = 0;
const temps: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

function resolveBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !bin) {
      bin = resolve(args[i]);
    }
  }
  if (bin && existsSync(bin)) return bin;
  for (const candidate of [
    resolve(COMPILER_DIR, ".blood/bin/tautc"),
    resolve(COMPILER_DIR, "tautc"),
    resolve(COMPILER_DIR, "taut_driver"),
    "/tmp/tautc-g5",
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  const out = join(mkTmp("tautc_g5_dt_bin_"), "tautc");
  const br = spawnSync(
    "blood",
    ["build", "--release", "--opt", "3", "--lto", "thin", "-o", out, "taut_driver.main"],
    { cwd: COMPILER_DIR, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (br.status !== 0) {
    throw new Error(`blood build failed: ${br.stdout}\n${br.stderr}`);
  }
  return out;
}

function runBin(
  bin: string,
  args: string[],
  opts: { cwd?: string; input?: string } = {},
): { status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string } {
  const r = spawnSync(bin, args, {
    cwd: opts.cwd ?? REPO_ROOT,
    input: opts.input,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 90_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function countZombieZ3(): number {
  const r = spawnSync("ps", ["-eo", "pid,ppid,comm"], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  let count = 0;
  for (const line of (r.stdout ?? "").split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    const comm = m[3].trim();
    const ppid = Number(m[2]);
    if ((comm === "z3" || comm.endsWith("/z3")) && (ppid === process.pid || ppid === 1)) count++;
  }
  return count;
}

function isPidAlive(pid: number): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// =============================================================================
// Stdio JSON-RPC 2.0 MCP Client Harness (supports Content-Length & JSONL modes)
// =============================================================================

class McpStdioClient {
  private proc: ChildProcessWithoutNullStreams;
  private mode: "framed" | "jsonl";
  private buf: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private rawResponses: any[] = [];
  public stderr = "";

  constructor(proc: ChildProcessWithoutNullStreams, mode: "framed" | "jsonl") {
    this.proc = proc;
    this.mode = mode;

    proc.stderr.on("data", (chunk: Buffer) => {
      this.stderr += chunk.toString("utf8");
    });

    proc.stdout.on("data", (chunk: Buffer) => {
      this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
      this.drain();
    });

    proc.once("exit", (code, sig) => {
      for (const [, p] of this.pending) {
        p.reject(new Error(`MCP server exited prematurely (code=${code}, sig=${sig}). stderr=${this.stderr}`));
      }
      this.pending.clear();
    });
  }

  private drain(): void {
    while (this.buf.length > 0) {
      if (this.mode === "framed") {
        const sepIdx = this.buf.indexOf("\r\n\r\n");
        if (sepIdx === -1) return;
        const header = this.buf.subarray(0, sepIdx).toString("ascii");
        const m = header.match(/content-length\s*:\s*(\d+)/i);
        if (!m) throw new Error(`Invalid framed MCP header: ${header}`);
        const len = Number.parseInt(m[1], 10);
        const end = sepIdx + 4 + len;
        if (this.buf.length < end) return;
        const body = this.buf.subarray(sepIdx + 4, end).toString("utf8");
        this.buf = this.buf.subarray(end);
        this.dispatchIncoming(JSON.parse(body));
      } else {
        const nl = this.buf.indexOf(0x0a);
        if (nl === -1) return;
        const line = this.buf.subarray(0, nl).toString("utf8").trim();
        this.buf = this.buf.subarray(nl + 1);
        if (!line) continue;
        this.dispatchIncoming(JSON.parse(line));
      }
    }
  }

  private dispatchIncoming(msg: any): void {
    this.rawResponses.push(msg);
    if (typeof msg?.id === "number") {
      const p = this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        p.resolve(msg);
      }
    }
  }

  private writePayload(text: string): void {
    if (this.mode === "framed") {
      const len = Buffer.byteLength(text, "utf8");
      this.proc.stdin.write(`Content-Length: ${len}\r\n\r\n${text}`);
    } else {
      this.proc.stdin.write(`${text}\n`);
    }
  }

  request(method: string, params?: Record<string, unknown>, timeoutMs = 90_000): Promise<any> {
    const id = this.nextId++;
    const payload = JSON.stringify(
      params === undefined
        ? { jsonrpc: "2.0", id, method }
        : { jsonrpc: "2.0", id, method, params },
    );
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error(`MCP request '${method}' (id=${id}) timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolvePromise(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          rejectPromise(e);
        },
      });
      this.writePayload(payload);
    });
  }

  notify(method: string, params?: Record<string, unknown>): void {
    const payload = JSON.stringify(
      params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params },
    );
    this.writePayload(payload);
  }

  sendRaw(raw: string): void {
    this.writePayload(raw);
  }

  async waitForResponseCount(minCount: number, timeoutMs = 5000): Promise<any[]> {
    const deadline = Date.now() + timeoutMs;
    while (this.rawResponses.length < minCount && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    return this.rawResponses.slice();
  }

  async close(): Promise<number | null> {
    const exitPromise = new Promise<number | null>((resolveExit) => {
      if (this.proc.exitCode !== null) return resolveExit(this.proc.exitCode);
      this.proc.once("exit", (code) => resolveExit(code));
      setTimeout(() => {
        if (this.proc.exitCode === null) {
          try {
            this.proc.kill("SIGKILL");
          } catch {}
          resolveExit(-1);
        }
      }, 5000);
    });
    this.proc.stdin.end();
    return exitPromise;
  }
}

function spawnMcpServer(bin: string, mode: "framed" | "jsonl"): McpStdioClient {
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const runtimeCmd = isBun ? process.execPath : process.execPath;
  const proc = spawn(runtimeCmd, [MCP_SERVER_PATH, "--bin", bin, "--cwd", REPO_ROOT], {
    cwd: REPO_ROOT,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, TAUTC_BIN: bin },
  });
  return new McpStdioClient(proc, mode);
}

// =============================================================================
// Main Verification Suite
// =============================================================================

async function main(): Promise<void> {
  const bin = resolveBin();
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const runtimeTag = isBun
    ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
    : `Node ${process.version}`;
  const z3Before = countZombieZ3();
  let chromiumPid = 0;

  console.log(`[diff_gate5_devtools_codegen] running on ${runtimeTag} with ${bin}`);

  let liveInteractions: any = null;
  let liveFilmstrip: any = null;
  let liveCost: any = null;

  try {
    // =========================================================================
    // §1. MCP JSON-RPC 2.0 Server over real stdio pipes
    //     1a. Content-Length framed mode: initialize -> tools/list -> all 5 tools -> errors -> shutdown
    //     1b. Newline-delimited JSON-RPC mode: initialize -> tools/call -> parse error -> shutdown
    // =========================================================================
    {
      const tmp = mkTmp("taut_g5_mcp_diff_");
      const baseDir = join(tmp, "checkout_base");
      const headDir = join(tmp, "checkout_head");
      cpSync(CHECKOUT_DIR, baseDir, { recursive: true });
      cpSync(CHECKOUT_DIR, headDir, { recursive: true });
      // Visual-only label tweak in head's View.tt so `taut_audit_diff` surfaces Changed + Established Unchanged + Still Requires Review!
      const viewPath = join(headDir, "src/Checkout/View.tt");
      const origView = readFileSync(viewPath, "utf8");
      const editedView = origView.replace('"Pay $"', '"Place Order $"');
      check(editedView !== origView, "§1 prepared visual label diff in head checkout View.tt");
      writeFileSync(viewPath, editedView, "utf8");

      // --- 1a. Content-Length framed stdio session ---
      const clientFramed = spawnMcpServer(bin, "framed");
      const initRes = await clientFramed.request("initialize", {
        protocolVersion: "2024-11-05",
        clientInfo: { name: "gate5-test", version: "1.0.0" },
        capabilities: {},
      });
      check(
        initRes.jsonrpc === "2.0" &&
          initRes.result?.protocolVersion === "2024-11-05" &&
          initRes.result?.serverInfo?.name === "taut-devtools-mcp" &&
          initRes.result?.capabilities?.tools !== undefined,
        `§1a initialize response valid: ${JSON.stringify(initRes)}`,
      );

      // Notification produces NO response
      clientFramed.notify("notifications/initialized", {});
      const pingRes = await clientFramed.request("ping");
      check(pingRes.jsonrpc === "2.0" && pingRes.result && Object.keys(pingRes.result).length === 0, "§1a ping ok");

      // tools/list returns all 5 required MCP tools
      const listRes = await clientFramed.request("tools/list");
      const toolNames: string[] = (listRes.result?.tools ?? []).map((t: any) => t.name);
      for (const reqTool of [
        "taut_audit_interactions",
        "taut_audit_filmstrip",
        "taut_query_cost",
        "taut_verify_summary",
        "taut_audit_diff",
      ]) {
        check(toolNames.includes(reqTool), `§1a tools/list includes '${reqTool}'`);
      }

      // Error handling: -32601 Method not found & -32602 Invalid params
      const unknownMethodRes = await clientFramed.request("resources/nonexistent");
      check(unknownMethodRes.error?.code === -32601, `§1a unknown method returns -32601: ${JSON.stringify(unknownMethodRes)}`);

      const unknownToolRes = await clientFramed.request("tools/call", {
        name: "taut_nonexistent_tool",
        arguments: {},
      });
      check(unknownToolRes.error?.code === -32601, `§1a unknown tool returns -32601: ${JSON.stringify(unknownToolRes)}`);

      const badParamsRes = await clientFramed.request("tools/call", {
        name: "taut_query_cost",
        arguments: { project: CHECKOUT_DIR }, // missing required `target`
      });
      check(badParamsRes.error?.code === -32602, `§1a missing required tool arg returns -32602: ${JSON.stringify(badParamsRes)}`);

      const badCallParamsRes = await clientFramed.request("tools/call", { name: "" });
      check(badCallParamsRes.error?.code === -32602, `§1a empty tool name returns -32602: ${JSON.stringify(badCallParamsRes)}`);

      // Tool 1: taut_audit_interactions against real examples/checkout
      const interRpc = await clientFramed.request("tools/call", {
        name: "taut_audit_interactions",
        arguments: { project: CHECKOUT_DIR },
      });
      check(interRpc.result?.isError === false, `§1a taut_audit_interactions isError=false`);
      liveInteractions = JSON.parse(interRpc.result.content[0].text);
      check(
        liveInteractions.ok === true &&
          Array.isArray(liveInteractions.interactions) &&
          liveInteractions.interactions.some((x: any) => x.ui_msg === "PayPressed") &&
          liveInteractions.interactions.some((x: any) => x.ui_msg === "CheckStatus"),
        `§1a taut_audit_interactions returns checkout PayPressed & CheckStatus decision table`,
      );

      // Tool 2: taut_audit_filmstrip against real examples/checkout
      const filmRpc = await clientFramed.request("tools/call", {
        name: "taut_audit_filmstrip",
        arguments: { project: CHECKOUT_DIR },
      });
      check(filmRpc.result?.isError === false, `§1a taut_audit_filmstrip isError=false`);
      liveFilmstrip = JSON.parse(filmRpc.result.content[0].text);
      const filmVariants: string[] = (liveFilmstrip.machines?.[0]?.states ?? []).map((s: any) => s.variant);
      check(
        liveFilmstrip.ok === true &&
          ["Ready", "Sending", "Uncertain", "Paid", "Declined"].every((v) => filmVariants.includes(v)),
        `§1a taut_audit_filmstrip returns all 5 checkout state variants: ${JSON.stringify(filmVariants)}`,
      );

      // Tool 3: taut_query_cost against real examples/checkout (`CheckoutApp`)
      const costRpc = await clientFramed.request("tools/call", {
        name: "taut_query_cost",
        arguments: { target: "CheckoutApp", project: CHECKOUT_DIR },
      });
      check(costRpc.result?.isError === false, `§1a taut_query_cost isError=false`);
      liveCost = JSON.parse(costRpc.result.content[0].text);
      check(
        liveCost.ok === true &&
          liveCost.resolved_target === "Checkout.App.CheckoutApp" &&
          liveCost.summary?.react_bytes === 0 &&
          liveCost.summary?.total_gzip_bytes > 0 &&
          Array.isArray(liveCost.modules) &&
          liveCost.modules.some((m: any) => m.module === "Checkout.Payment" && m.gzip_bytes > 0) &&
          Array.isArray(liveCost.regions),
        `§1a taut_query_cost returns module/runtime gzipped bytes & 0 B React`,
      );

      // Tool 4: taut_verify_summary against real examples/checkout
      const verifyRpc = await clientFramed.request("tools/call", {
        name: "taut_verify_summary",
        arguments: { project: CHECKOUT_DIR },
      });
      check(verifyRpc.result?.isError === false, `§1a taut_verify_summary isError=false`);
      const verifyData = JSON.parse(verifyRpc.result.content[0].text);
      const l3Mods = (verifyData.modules ?? []).filter((m: any) => m.level === "L3");
      check(
        verifyData.ok === true &&
          verifyData.summary?.totalVcs > 100 &&
          verifyData.summary?.provedFunctions >= 20 &&
          l3Mods.length >= 3 &&
          l3Mods.every((m: any) => m.allProved === true),
        `§1a taut_verify_summary returns L3 proof verdicts & VC counts: ${JSON.stringify(verifyData.summary)}`,
      );

      // Tool 5: taut_audit_diff against real checkout base/head diff pair
      const diffRpc = await clientFramed.request("tools/call", {
        name: "taut_audit_diff",
        arguments: { base: baseDir, head: headDir },
      });
      check(diffRpc.result?.isError === false, `§1a taut_audit_diff isError=false`);
      const diffData = JSON.parse(diffRpc.result.content[0].text);
      check(
        diffData.verdict === "BLOCKED" &&
          Array.isArray(diffData.changed) &&
          diffData.changed.length > 0 &&
          Array.isArray(diffData.established_unchanged) &&
          diffData.established_unchanged.length > 0 &&
          Array.isArray(diffData.still_requires_review) &&
          diffData.still_requires_review.length > 0 &&
          Array.isArray(diffData.filmstrip?.states),
        `§1a taut_audit_diff returns Changed / Established Unchanged / Still Requires Review + filmstrip`,
      );

      const framedExit = await clientFramed.close();
      check(framedExit === 0, `§1a framed MCP server shut down cleanly (exit=${framedExit})`);

      // --- 1b. Newline-delimited JSON-RPC stdio session ---
      const clientJsonl = spawnMcpServer(bin, "jsonl");
      const initJsonl = await clientJsonl.request("initialize", { protocolVersion: "2024-11-05" });
      check(initJsonl.result?.serverInfo?.name === "taut-devtools-mcp", "§1b jsonl initialize ok");

      const costJsonl = await clientJsonl.request("tools/call", {
        name: "taut_query_cost",
        arguments: { target: "CheckoutApp", project: CHECKOUT_DIR },
      });
      const costJsonlData = JSON.parse(costJsonl.result.content[0].text);
      check(costJsonlData.ok === true && costJsonlData.summary?.react_bytes === 0, "§1b jsonl taut_query_cost ok");

      // Send malformed JSON line and assert -32700 parse error
      const beforeCount = (await clientJsonl.waitForResponseCount(0)).length;
      clientJsonl.sendRaw("{not valid json");
      const allJsonlResps = await clientJsonl.waitForResponseCount(beforeCount + 1, 3000);
      const parseErrResp = allJsonlResps[allJsonlResps.length - 1];
      check(parseErrResp?.error?.code === -32700, `§1b malformed JSON returns -32700: ${JSON.stringify(parseErrResp)}`);

      const jsonlExit = await clientJsonl.close();
      check(jsonlExit === 0, `§1b jsonl MCP server shut down cleanly (exit=${jsonlExit})`);
    }

    // =========================================================================
    // §2. OpenAPI 3.1 Codegen (`packages/taut-import-openapi/import_openapi.mjs`)
    //     2a. External OpenAPI 3.1 spec -> fmt --check -> check -> build & run on SimHttp
    //     2b. Round-trip OpenAPI 3.1 spec emitted directly by `tautc __openapi`!
    // =========================================================================
    {
      const { generateOpenApiClient } = await import(pathToFileURL(IMPORT_OPENAPI_PATH).href);

      // --- 2a. External OpenAPI 3.1 spec ---
      const externalSpec = {
        openapi: "3.1.0",
        info: { title: "TasksService", version: "1.0.0" },
        paths: {
          "/v1/tasks/{taskId}": {
            get: {
              operationId: "getTask",
              parameters: [
                {
                  name: "taskId",
                  in: "path",
                  required: true,
                  schema: { $ref: "#/components/schemas/TaskId" },
                },
              ],
              responses: {
                "200": {
                  description: "ok",
                  content: {
                    "application/json": {
                      schema: { $ref: "#/components/schemas/Task" },
                    },
                  },
                },
                "404": { description: "NotFound" },
              },
            },
            patch: {
              operationId: "updateTask",
              parameters: [
                {
                  name: "taskId",
                  in: "path",
                  required: true,
                  schema: { $ref: "#/components/schemas/TaskId" },
                },
              ],
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/UpdateTaskReq" },
                  },
                },
              },
              responses: {
                "200": {
                  description: "ok",
                  content: {
                    "application/json": {
                      schema: { $ref: "#/components/schemas/Task" },
                    },
                  },
                },
                "404": { description: "NotFound" },
                "409": { description: "Conflict" },
              },
            },
          },
          "/v1/tasks": {
            post: {
              operationId: "createTask",
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/CreateTaskReq" },
                  },
                },
              },
              responses: {
                "201": {
                  description: "created",
                  content: {
                    "application/json": {
                      schema: { $ref: "#/components/schemas/Task" },
                    },
                  },
                },
                "400": { description: "BadRequest" },
              },
            },
          },
        },
        components: {
          schemas: {
            TaskId: { type: "integer", minimum: 1, maximum: 1000000 },
            Priority: { type: "integer", minimum: 1, maximum: 5 },
            TaskTitle: { type: "string", minLength: 1, maxLength: 120 },
            TaskStatus: { type: "string", enum: ["Open", "Done", "Archived"] },
            Task: {
              type: "object",
              properties: {
                id: { $ref: "#/components/schemas/TaskId" },
                title: { $ref: "#/components/schemas/TaskTitle" },
                priority: { $ref: "#/components/schemas/Priority" },
                status: { $ref: "#/components/schemas/TaskStatus" },
                note: { type: ["string", "null"] },
              },
              required: ["id", "title", "priority", "status", "note"],
              additionalProperties: false,
            },
            CreateTaskReq: {
              type: "object",
              properties: {
                title: { $ref: "#/components/schemas/TaskTitle" },
                priority: { $ref: "#/components/schemas/Priority" },
              },
              required: ["title", "priority"],
              additionalProperties: false,
            },
            UpdateTaskReq: {
              type: "object",
              properties: {
                title: { $ref: "#/components/schemas/TaskTitle" },
                status: { $ref: "#/components/schemas/TaskStatus" },
              },
              required: ["title", "status"],
              additionalProperties: false,
            },
          },
        },
      };

      const genExt = generateOpenApiClient(externalSpec, { moduleName: "Tasks.Client", realm: "shared" });
      check(!genExt.code.includes("foreign remote fn"), "§2a generated OpenAPI client has ZERO `foreign remote fn` syntax");
      check(genExt.code.includes("pub domain TaskId = Int in 1..=1000000"), "§2a emits bounded integer domain TaskId");
      check(genExt.code.includes("@derive(Schema)\npub opaque type TaskTitle = Text"), "§2a emits @derive(Schema) bounded string opaque TaskTitle");
      check(genExt.code.includes("pub struct TaskDto {"), "§2a safely avoids colliding with Taut builtin `Task(a)` type (renaming to TaskDto)");
      check(genExt.code.includes("idempotency_key: Core.Option.Option(Std.Ui.OpKey.OpKey)"), "§2a emits Option(OpKey) idempotency_key on non-idempotent POST");
      check(genExt.code.includes("Std.Http.HttpError(ApiError)"), "§2a emits exhaustive Std.Http.HttpError(ApiError)");

      const oaProj = mkTmp("taut_g5_openapi_ext_");
      writeFiles(oaProj, {
        "taut.toml": `[package]\nname = "openapi_ext"\nversion = "0.1.0"\n`,
        "src/Tasks/Client.tt": genExt.code,
        "src/Tasks/Driver.tt": `module Tasks.Driver
level L1
realm shared

import Core.Option
import Core.Outcome
import Std.Http
import Std.Ui.OpKey
import Tasks.Client

pub export fn run_get(
  task_id: Tasks.Client.TaskId,
) -> Outcome(Tasks.Client.TaskDto, Std.Http.HttpError(Tasks.Client.ApiError))
  uses { Async }
= with_layer(
  Std.Http.SimHttp,
  fn() => Tasks.Client.get_task(base_url: "https://api.example.test", task_id: task_id, headers: [], timeout_ms: 3000).await,
)

pub export fn run_create(
  req: Tasks.Client.CreateTaskReq,
  key: Std.Ui.OpKey.OpKey,
) -> Outcome(Tasks.Client.TaskDto, Std.Http.HttpError(Tasks.Client.ApiError))
  uses { Async }
= with_layer(
  Std.Http.SimHttp,
  fn() => Tasks.Client.create_task(base_url: "https://api.example.test", body: req, idempotency_key: Core.Option.Option.Some(key), headers: [("x-client", "taut-g5")], timeout_ms: 3000).await,
)
`,
      });

      const fmtExt = runBin(bin, ["fmt", "--check", join(oaProj, "src/Tasks/Client.tt")]);
      check(fmtExt.status === 0, `§2a generated OpenAPI .tt passes tautc fmt --check: ${fmtExt.stdout}\n${fmtExt.stderr}`);

      const chkExt = runBin(bin, ["check", oaProj]);
      check(chkExt.status === 0, `§2a generated OpenAPI .tt passes tautc check: ${chkExt.stdout}\n${chkExt.stderr}`);

      const distExt = join(oaProj, "dist");
      const bldExt = runBin(bin, ["build", "--js", "--no-verified", oaProj, "--out", distExt]);
      check(bldExt.status === 0, `§2a OpenAPI client compiles with tautc build --js: ${bldExt.stdout}\n${bldExt.stderr}`);

      if (bldExt.status === 0) {
        const httpRt = await import(pathToFileURL(join(distExt, "_taut_http.mjs")).href);
        const driverMod = await import(pathToFileURL(join(distExt, "Tasks.Driver.mjs")).href);

        const seenReqs: any[] = [];
        httpRt.setSimHttpHandler(async (req: any) => {
          seenReqs.push(req);
          if (req.method === "GET" && req.url === "https://api.example.test/v1/tasks/42") {
            return {
              ok: true,
              status: 200,
              headers: { "content-type": "application/json" },
              bodyText: JSON.stringify({ id: 42, title: "Ship Gate 5", priority: 5, status: "Open", note: null }),
            };
          }
          if (req.method === "GET" && req.url === "https://api.example.test/v1/tasks/99") {
            return { ok: true, status: 404, headers: {}, bodyText: "{}" };
          }
          if (req.method === "GET" && req.url === "https://api.example.test/v1/tasks/77") {
            // Out-of-range priority (99 > 5) must trigger SchemaMismatch!
            return {
              ok: true,
              status: 200,
              headers: {},
              bodyText: JSON.stringify({ id: 77, title: "Bad", priority: 99, status: "Open", note: null }),
            };
          }
          if (req.method === "POST" && req.url === "https://api.example.test/v1/tasks") {
            const parsedBody = JSON.parse(req.body);
            return {
              ok: true,
              status: 201,
              headers: { "content-type": "application/json" },
              bodyText: JSON.stringify({
                id: 101,
                title: parsedBody.title,
                priority: parsedBody.priority,
                status: "Open",
                note: "created",
              }),
            };
          }
          return { ok: true, status: 500, headers: {}, bodyText: "{}" };
        });

        try {
          const getOk = await driverMod.run_get(42);
          check(
            getOk?.ok === true &&
              getOk.value?.ok === true &&
              getOk.value.value?.id === 42 &&
              getOk.value.value?.title === "Ship Gate 5" &&
              getOk.value.value?.priority === 5,
            `§2a SimHttp GET /v1/tasks/42 decoded typed Task: ${JSON.stringify(getOk)}`,
          );

          const get404 = await driverMod.run_get(99);
          check(
            get404?.ok === true &&
              get404.value?.ok === false &&
              get404.value.error?._tag === 2 &&
              get404.value.error?.code === 404,
            `§2a SimHttp 404 mapped to HttpError.Status { code: 404 }: ${JSON.stringify(get404)}`,
          );

          const getBadRange = await driverMod.run_get(77);
          check(
            getBadRange?.ok === true &&
              getBadRange.value?.ok === false &&
              getBadRange.value.error?._tag === 5,
            `§2a SimHttp out-of-range priority rejected as HttpError.SchemaMismatch: ${JSON.stringify(getBadRange)}`,
          );

          const postOk = await driverMod.run_create(
            { title: "Verify MCP", priority: 4 },
            { install_id: "tab-a", seq: 7 },
          );
          const postReq = seenReqs.find((r) => r.method === "POST");
          check(
            postOk?.ok === true &&
              postOk.value?.ok === true &&
              postOk.value.value?.id === 101 &&
              postOk.value.value?.title === "Verify MCP" &&
              postReq?.headers?.["Idempotency-Key"] === "tab-a:7",
            `§2a SimHttp POST sent Idempotency-Key='tab-a:7' and decoded created Task: ${JSON.stringify({ postOk, idemp: postReq?.headers?.["Idempotency-Key"] })}`,
          );
        } finally {
          httpRt.resetSimHttp();
        }
      }

      // --- 2b. Round-trip an OpenAPI 3.1 spec emitted directly by `tautc __openapi`! ---
      const sourceServerTt = `module Billing.Api
level L1
realm server

pub domain InvoiceId = Int in 1..=999999
pub domain AmountUsd = Decimal53(2) in 0.00d..=50000.00d

pub error BillingErr =
  | NotFound
  | Declined

pub struct Invoice {
  id: InvoiceId,
  amount: AmountUsd,
  paid: Bool,
}

pub export fn fetch_invoice(
  id: InvoiceId,
) -> Invoice
= Invoice { id: id, amount: 19.99d, paid: true }
`;
      const oaEmit = runBin(bin, ["__openapi", "--stdin"], { input: sourceServerTt });
      check(oaEmit.status === 0, `§2b tautc __openapi emitted OpenAPI 3.1 JSON (status=${oaEmit.status})`);
      const emittedSpec = JSON.parse(oaEmit.stdout.trim());
      check(
        emittedSpec.openapi === "3.1.0" &&
          Boolean(emittedSpec.components?.schemas?.["Billing.Api.Invoice"]) &&
          Boolean(emittedSpec.paths?.["/Billing.Api/fetch_invoice"]),
        `§2b tautc __openapi contains Billing.Api.Invoice schema & /Billing.Api/fetch_invoice path`,
      );

      const rtProj = mkTmp("taut_g5_openapi_rt_");
      const specFile = join(rtProj, "emitted_openapi.json");
      const clientFile = join(rtProj, "src/Billing/Client.tt");
      writeFileSync(specFile, JSON.stringify(emittedSpec, null, 2), "utf8");
      // Also exercise CLI entrypoint of import_openapi.mjs!
      const cliGen = runBin(process.execPath, [
        IMPORT_OPENAPI_PATH,
        specFile,
        "--module",
        "Billing.Client",
        "--realm",
        "shared",
        "--out",
        clientFile,
      ]);
      check(cliGen.status === 0 && existsSync(clientFile), `§2b import_openapi.mjs CLI succeeded: ${cliGen.stderr}`);
      const rtCode = readFileSync(clientFile, "utf8");
      check(rtCode.includes("pub domain InvoiceId = Int in 1..=999999"), "§2b round-trip preserved InvoiceId domain");
      check(rtCode.includes("pub domain AmountUsd = Decimal53(2) in 0.00d..=50000.00d"), "§2b round-trip preserved AmountUsd Decimal53(2) domain");
      check(rtCode.includes("pub error BillingErr ="), "§2b round-trip preserved BillingErr ADT");

      writeFiles(rtProj, {
        "taut.toml": `[package]\nname = "openapi_rt"\nversion = "0.1.0"\n`,
        "src/Billing/Driver.tt": `module Billing.Driver
level L1
realm shared

import Core.Option
import Core.Outcome
import Std.Http
import Billing.Client

pub export fn call_fetch(
  id: Billing.Client.InvoiceId,
) -> Outcome(Billing.Client.Invoice, Std.Http.HttpError(Billing.Client.ApiError))
  uses { Async }
= with_layer(
  Std.Http.SimHttp,
  fn() => Billing.Client.fetch_invoice(base_url: "https://billing.test", body: Billing.Client.FetchInvoiceBody { id: id }, idempotency_key: Core.Option.Option.None, headers: [], timeout_ms: 2000).await,
)
`,
      });

      const fmtRt = runBin(bin, ["fmt", "--check", clientFile]);
      check(fmtRt.status === 0, `§2b round-tripped OpenAPI .tt passes tautc fmt --check: ${fmtRt.stdout}\n${fmtRt.stderr}`);

      const chkRt = runBin(bin, ["check", rtProj]);
      check(chkRt.status === 0, `§2b round-tripped OpenAPI .tt passes tautc check: ${chkRt.stdout}\n${chkRt.stderr}`);

      const distRt = join(rtProj, "dist");
      const bldRt = runBin(bin, ["build", "--js", "--no-verified", rtProj, "--out", distRt]);
      check(bldRt.status === 0, `§2b round-tripped OpenAPI client compiles with tautc build --js: ${bldRt.stderr}`);

      if (bldRt.status === 0) {
        const httpRt = await import(pathToFileURL(join(distRt, "_taut_http.mjs")).href);
        const drvMod = await import(pathToFileURL(join(distRt, "Billing.Driver.mjs")).href);
        httpRt.setSimHttpHandler(async (req: any) => {
          const body = JSON.parse(req.body);
          return {
            ok: true,
            status: 200,
            headers: { "content-type": "application/json" },
            bodyText: JSON.stringify({ id: body.id, amount: "19.99", paid: true }),
          };
        });
        try {
          const invRes = await drvMod.call_fetch(555);
          check(
            invRes?.ok === true &&
              invRes.value?.ok === true &&
              invRes.value.value?.id === 555 &&
              invRes.value.value?.paid === true,
            `§2b round-tripped Billing.Client executes cleanly on SimHttp: ${JSON.stringify(invRes)}`,
          );
        } finally {
          httpRt.resetSimHttp();
        }
      }
    }

    // =========================================================================
    // §3. GraphQL SDL + Query/Mutation Codegen (`packages/taut-import-openapi/import_graphql.mjs`)
    //     Preserves partial `data + errors` cleanly via `GqlResponse(a)` over `Std.Http.post`
    // =========================================================================
    {
      const sdl = `
        scalar DateTime

        enum Role {
          Admin
          Member
        }

        input RenameUserInput {
          id: ID!
          name: String!
        }

        type Post {
          id: ID!
          title: String!
        }

        type User {
          id: ID!
          name: String!
          email: String
          role: Role!
          createdAt: DateTime!
          posts: [Post!]!
        }

        type Query {
          user(id: ID!): User
        }

        type Mutation {
          renameUser(input: RenameUserInput!): User!
        }
      `;

      const ops = `
        query GetUserProfile($id: ID!) {
          user(id: $id) {
            id
            name
            email
            role
            posts {
              id
              title
            }
          }
        }

        mutation RenameUser($input: RenameUserInput!) {
          renameUser(input: $input) {
            id
            name
          }
        }
      `;

      const gqlProj = mkTmp("taut_g5_graphql_");
      const schemaFile = join(gqlProj, "schema.graphql");
      const queryFile = join(gqlProj, "ops.graphql");
      const gqlOutFile = join(gqlProj, "src/Users/Graphql.tt");
      writeFileSync(schemaFile, sdl, "utf8");
      writeFileSync(queryFile, ops, "utf8");

      // Exercise CLI entrypoint of import_graphql.mjs
      const gqlCli = runBin(process.execPath, [
        IMPORT_GRAPHQL_PATH,
        "--schema",
        schemaFile,
        "--query",
        queryFile,
        "--module",
        "Users.Graphql",
        "--realm",
        "shared",
        "--out",
        gqlOutFile,
      ]);
      check(gqlCli.status === 0 && existsSync(gqlOutFile), `§3 import_graphql.mjs CLI succeeded: ${gqlCli.stderr}`);
      const gqlCode = readFileSync(gqlOutFile, "utf8");
      check(!gqlCode.includes("foreign remote fn"), "§3 GraphQL generated .tt has ZERO `foreign remote fn` syntax");
      check(
        gqlCode.includes("pub struct GqlResponse(a) {\n  data: Option(a),\n  errors: Array(GqlFieldError),\n}"),
        "§3 GraphQL generated .tt defines exact GqlResponse(a) { data: Option(a), errors: Array(GqlFieldError) }",
      );
      check(gqlCode.includes("Std.Http.post("), "§3 GraphQL client runs over Std.Http.post");

      writeFiles(gqlProj, {
        "taut.toml": `[package]\nname = "gql_client"\nversion = "0.1.0"\n`,
        "src/Users/Driver.tt": `module Users.Driver
level L1
realm shared

import Core.Option
import Core.Outcome
import Std.Http
import Std.Ui.OpKey
import Users.Graphql

pub export fn fetch_profile(
  user_id: Text,
) -> Outcome(Users.Graphql.GqlResponse(Users.Graphql.GetUserProfileData), Std.Http.HttpError(Users.Graphql.GqlHttpError))
  uses { Async }
= with_layer(
  Std.Http.SimHttp,
  fn() => Users.Graphql.get_user_profile(endpoint: "https://gql.example.test/graphql", variables: Users.Graphql.GetUserProfileVariables { id: user_id }, headers: [], timeout_ms: 3000).await,
)

pub export fn run_rename(
  user_id: Text,
  new_name: Text,
  key: Std.Ui.OpKey.OpKey,
) -> Outcome(Users.Graphql.GqlResponse(Users.Graphql.RenameUserData), Std.Http.HttpError(Users.Graphql.GqlHttpError))
  uses { Async }
= with_layer(
  Std.Http.SimHttp,
  fn() => Users.Graphql.rename_user(endpoint: "https://gql.example.test/graphql", variables: Users.Graphql.RenameUserVariables { input: Users.Graphql.RenameUserInput { id: user_id, name: new_name } }, idempotency_key: Core.Option.Option.Some(key), headers: [], timeout_ms: 3000).await,
)

pub export fn decode_raw_profile(
  raw: Text,
) -> Outcome(Users.Graphql.GqlResponse(Users.Graphql.GetUserProfileData), Std.Http.HttpError(Never))
= Users.Graphql.decode_get_user_profile_response(raw: raw)
`,
      });

      const fmtGql = runBin(bin, ["fmt", "--check", gqlOutFile]);
      check(fmtGql.status === 0, `§3 generated GraphQL .tt passes tautc fmt --check: ${fmtGql.stdout}\n${fmtGql.stderr}`);

      const chkGql = runBin(bin, ["check", gqlProj]);
      check(chkGql.status === 0, `§3 generated GraphQL .tt passes tautc check: ${chkGql.stdout}\n${chkGql.stderr}`);

      const distGql = join(gqlProj, "dist");
      const bldGql = runBin(bin, ["build", "--js", "--no-verified", gqlProj, "--out", distGql]);
      check(bldGql.status === 0, `§3 GraphQL client compiles with tautc build --js: ${bldGql.stdout}\n${bldGql.stderr}`);

      if (bldGql.status === 0) {
        const httpRt = await import(pathToFileURL(join(distGql, "_taut_http.mjs")).href);
        const drv = await import(pathToFileURL(join(distGql, "Users.Driver.mjs")).href);

        // 3a. Direct partial `data + errors` decoding!
        const partialJson = JSON.stringify({
          data: {
            user: {
              id: "u-42",
              name: "Ada Lovelace",
              email: null,
              role: "Admin",
              posts: [{ id: "p-1", title: "Analytical Engine" }],
            },
          },
          errors: [
            {
              message: "Field 'email' requires scope users:email",
              path: ["user", "email"],
              locations: [{ line: 4, column: 13 }],
            },
          ],
        });
        const decodedPartial = drv.decode_raw_profile(partialJson);
        check(
          decodedPartial?.ok === true &&
            decodedPartial.value?.ok === true &&
            decodedPartial.value.value?.data?._tag === 1 &&
            decodedPartial.value.value.data._0?.user?._tag === 1 &&
            decodedPartial.value.value.data._0.user._0?.name === "Ada Lovelace" &&
            decodedPartial.value.value.data._0.user._0?.email?._tag === 0 &&
            decodedPartial.value.value.data._0.user._0?.posts?.length === 1 &&
            decodedPartial.value.value?.errors?.length === 1 &&
            decodedPartial.value.value.errors[0].message === "Field 'email' requires scope users:email" &&
            decodedPartial.value.value.errors[0].locations[0].line === 4,
          `§3a GraphQL partial data + field errors decoded cleanly: ${JSON.stringify(decodedPartial)}`,
        );

        // 3b. Full error (`data: null`, `errors: [...]`)
        const nullDataJson = JSON.stringify({
          data: null,
          errors: [{ message: "Unauthenticated", path: [], locations: [] }],
        });
        const decodedNull = drv.decode_raw_profile(nullDataJson);
        check(
          decodedNull?.ok === true &&
            decodedNull.value?.ok === true &&
            decodedNull.value.value?.data?._tag === 0 &&
            decodedNull.value.value?.errors?.length === 1,
          `§3b GraphQL data:null + errors decoded cleanly: ${JSON.stringify(decodedNull)}`,
        );

        // 3c. Over Std.Http.SimHttp (query partial response + mutation with OpKey)
        let lastMutHeaders: Record<string, string> = {};
        httpRt.setSimHttpHandler(async (req: any) => {
          const parsed = JSON.parse(req.body);
          if (parsed.operationName === "GetUserProfile") {
            return {
              ok: true,
              status: 200,
              headers: { "content-type": "application/json" },
              bodyText: partialJson,
            };
          }
          if (parsed.operationName === "RenameUser") {
            lastMutHeaders = req.headers || {};
            return {
              ok: true,
              status: 200,
              headers: { "content-type": "application/json" },
              bodyText: JSON.stringify({
                data: { renameUser: { id: parsed.variables.input.id, name: parsed.variables.input.name } },
                errors: [],
              }),
            };
          }
          return { ok: true, status: 400, headers: {}, bodyText: "{}" };
        });

        try {
          const qRes = await drv.fetch_profile("u-42");
          check(
            qRes?.ok === true &&
              qRes.value?.ok === true &&
              qRes.value.value?.data?._tag === 1 &&
              qRes.value.value?.errors?.length === 1,
            `§3c GraphQL query over Std.Http.SimHttp preserves partial data + errors`,
          );

          const mRes = await drv.run_rename("u-42", "Ada Byron", { install_id: "gql-tab", seq: 3 });
          check(
            mRes?.ok === true &&
              mRes.value?.ok === true &&
              mRes.value.value?.data?._tag === 1 &&
              mRes.value.value.data._0?.renameUser?.name === "Ada Byron" &&
              mRes.value.value?.errors?.length === 0 &&
              lastMutHeaders["Idempotency-Key"] === "gql-tab:3",
            `§3c GraphQL mutation over Std.Http.post sent Idempotency-Key='gql-tab:3'`,
          );
        } finally {
          httpRt.resetSimHttp();
        }
      }
    }

    // =========================================================================
    // §4. Self-Contained Zero-React DevTools Trace Inspector in Real Headless Chromium CDP
    // =========================================================================
    {
      const { renderInspectorHtml, escapeScriptJson } = await import(pathToFileURL(TRACE_INSPECTOR_PATH).href);

      // Verify XSS safety of escapeScriptJson + renderInspectorHtml
      const xssPayload = '</script><img src=x onerror="window.__xss=1"><!--<script>';
      const escJson = escapeScriptJson({ evil: xssPayload });
      check(
        !escJson.includes("</script>") && !escJson.includes("<img") && escJson.includes("\\u003c/script\\u003e"),
        `§4a escapeScriptJson neutralizes </script> and HTML tags`,
      );

      const snapshots = [
        {
          rev: 0,
          msg: "<init>",
          dirtyMask: 0,
          state: { tag: "Ready", orderId: 42, amount: "19.99", note: xssPayload },
          cmds: [],
        },
        {
          rev: 1,
          msg: "PayPressed",
          dirtyMask: 1,
          state: { tag: "Sending", orderId: 42, attempt: "inst-1:1", amount: "19.99" },
          cmds: ["Submit(order=42, attempt=inst-1:1)"],
        },
        {
          rev: 2,
          msg: "ServerMsg(StillUnknown)",
          dirtyMask: 1,
          state: { tag: "Uncertain", orderId: 42, attempt: "inst-1:1", amount: "19.99" },
          cmds: [],
        },
        {
          rev: 3,
          msg: "CheckStatus -> Accepted(RCPT-9001)",
          dirtyMask: 3,
          state: { tag: "Paid", orderId: 42, receipt: "RCPT-9001" },
          cmds: ["LookUp(order=42, attempt=inst-1:1)"],
        },
      ];

      const htmlDoc = renderInspectorHtml({
        title: "Checkout DevTools Trace Inspector",
        interactions: liveInteractions,
        filmstrip: liveFilmstrip,
        cost: liveCost,
        snapshots,
        scriptUrl: "/devtools/trace_inspector.mjs",
      });
      check(!htmlDoc.includes('onerror="window.__xss=1"'), "§4a renderInspectorHtml escapes raw XSS payload in static HTML");
      check(!htmlDoc.toLowerCase().includes("react-dom"), "§4a renderInspectorHtml contains 0 React DOM imports");

      const server = await startTestServer(
        { "/devtools/": dirname(TRACE_INSPECTOR_PATH) },
        (req, res) => {
          const url = new URL(req.url || "/", "http://127.0.0.1");
          if (url.pathname === "/inspector") {
            res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
            res.end(htmlDoc);
            return true;
          }
          return false;
        },
      );

      const browser = await CdpBrowser.launch();
      chromiumPid = browser.pid;
      try {
        await browser.navigate(`${server.url}/inspector`);

        // Wait for module hydration to attach `window.__tautInspector`
        const mounted = await browser.evaluate<boolean>(`
          new Promise((res) => {
            const start = Date.now();
            const tick = () => {
              if (window.__tautInspector) return res(true);
              if (Date.now() - start > 5000) return res(false);
              setTimeout(tick, 20);
            };
            tick();
          })
        `);
        check(mounted === true, "§4b trace_inspector.mjs mounted cleanly in real Chromium CDP");

        // Verify 0 B React, 0 XSS, live interactions/filmstrip/cost panels rendered
        const initialCheck = await browser.evaluate<any>(`(() => {
          const root = document.querySelector('[data-taut-inspector="true"]');
          const pos = document.querySelector('[data-taut-slot="snap-pos"]')?.textContent;
          const rev = document.querySelector('[data-taut-slot="snap-rev"]')?.textContent;
          const msg = document.querySelector('[data-taut-slot="snap-msg"]')?.textContent;
          const interRows = document.querySelectorAll('[data-taut-panel="interactions"] tbody tr').length;
          const interText = document.querySelector('[data-taut-panel="interactions"]')?.textContent || "";
          const filmVariants = Array.from(document.querySelectorAll('[data-taut-filmstrip-variant]')).map(e => e.getAttribute('data-taut-filmstrip-variant'));
          const costMods = Array.from(document.querySelectorAll('[data-taut-cost-module]')).map(e => e.getAttribute('data-taut-cost-module'));
          const reactBadge = document.querySelector('[data-taut-slot="badge-react"]')?.textContent;
          return {
            hasRoot: Boolean(root),
            reactBytesAttr: root?.getAttribute('data-react-bytes'),
            hasWindowReact: typeof window.React !== 'undefined',
            hasXss: Boolean(window.__xss),
            reactBadge,
            pos,
            rev,
            msg,
            interRows,
            hasPayPressed: interText.includes('PayPressed'),
            hasCheckStatus: interText.includes('CheckStatus'),
            filmVariants,
            costMods,
          };
        })()`);

        check(initialCheck.hasRoot && initialCheck.reactBytesAttr === "0" && !initialCheck.hasWindowReact, `§4b 0 B React in Chromium: ${JSON.stringify(initialCheck)}`);
        check(!initialCheck.hasXss, "§4b XSS payload did NOT execute in Chromium");
        check(initialCheck.pos === "Step 4 / 4" && initialCheck.rev === "3", `§4b starts at latest snapshot Step 4/4 (rev=3): ${JSON.stringify(initialCheck)}`);
        check(initialCheck.interRows >= 2 && initialCheck.hasPayPressed && initialCheck.hasCheckStatus, "§4b renders live examples/checkout interactions");
        check(
          ["Ready", "Sending", "Uncertain", "Paid", "Declined"].every((v) => initialCheck.filmVariants.includes(v)),
          `§4b renders all 5 checkout filmstrip variants: ${JSON.stringify(initialCheck.filmVariants)}`,
        );
        check(
          initialCheck.costMods.includes("Checkout.App") && initialCheck.costMods.includes("Checkout.Payment"),
          `§4b renders live examples/checkout per-module gzipped byte breakdown: ${JSON.stringify(initialCheck.costMods)}`,
        );

        // Step Back twice, jump to First (verify XSS text stays escaped in textContent), Step Forward
        const stepCheck = await browser.evaluate<any>(`(() => {
          const click = (sel) => document.querySelector(sel).click();
          const read = () => ({
            pos: document.querySelector('[data-taut-slot="snap-pos"]').textContent,
            rev: document.querySelector('[data-taut-slot="snap-rev"]').textContent,
            msg: document.querySelector('[data-taut-slot="snap-msg"]').textContent,
            mask: document.querySelector('[data-taut-slot="snap-dirty-mask"]').textContent,
            state: document.querySelector('[data-taut-slot="snap-state"]').textContent,
            cmds: document.querySelector('[data-taut-slot="snap-cmds"]').textContent,
          });
          click('[data-taut-action="step-back"]');
          const s2 = read();
          click('[data-taut-action="step-back"]');
          const s1 = read();
          click('[data-taut-action="step-first"]');
          const s0 = read();
          click('[data-taut-action="step-forward"]');
          const s1Again = read();
          click('[data-taut-timeline-index="3"]');
          const s3 = read();
          return { s2, s1, s0, s1Again, s3, hasXssAfterStep: Boolean(window.__xss) };
        })()`);

        check(stepCheck.s2.pos === "Step 3 / 4" && stepCheck.s2.rev === "2" && stepCheck.s2.state.includes('"Uncertain"'), `§4c Step Back -> rev 2 Uncertain`);
        check(stepCheck.s1.pos === "Step 2 / 4" && stepCheck.s1.rev === "1" && stepCheck.s1.msg === "PayPressed" && stepCheck.s1.cmds.includes("Submit"), `§4c Step Back -> rev 1 PayPressed`);
        check(stepCheck.s0.pos === "Step 1 / 4" && stepCheck.s0.rev === "0" && stepCheck.s0.state.includes("</script>") && !stepCheck.hasXssAfterStep, `§4c Step First -> rev 0 Ready (escaped textContent, zero XSS)`);
        check(stepCheck.s1Again.pos === "Step 2 / 4" && stepCheck.s1Again.rev === "1", `§4c Step Forward -> rev 1`);
        check(stepCheck.s3.pos === "Step 4 / 4" && stepCheck.s3.rev === "3" && stepCheck.s3.state.includes("RCPT-9001"), `§4c Jump to index 3 -> rev 3 Paid`);

        const errs = browser.getErrors();
        check(errs.length === 0, `§4d 0 console/page errors in Chromium (got ${JSON.stringify(errs)})`);
      } finally {
        await browser.close();
        await server.close();
      }

      check(!isPidAlive(chromiumPid), `§4e Chromium process (pid=${chromiumPid}) terminated cleanly (orphanChromium=0)`);
    }

    // =========================================================================
    // §5. Final Process Hygiene (zombieZ3=0, orphanChromium=0)
    // =========================================================================
    const z3After = countZombieZ3();
    const zombieZ3 = Math.max(0, z3After - z3Before);
    check(zombieZ3 === 0, `§5 zombieZ3=0 (before=${z3Before}, after=${z3After})`);
  } finally {
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
  }

  const orphanChromium = chromiumPid && isPidAlive(chromiumPid) ? 1 : 0;
  const summary = {
    suite: "diff_gate5_devtools_codegen",
    runtime: runtimeTag,
    status: failed === 0 ? "PASS" : "FAIL",
    passed,
    failed,
    zombieZ3: Math.max(0, countZombieZ3() - z3Before),
    orphanChromium,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
