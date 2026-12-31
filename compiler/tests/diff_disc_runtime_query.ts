/**
 * Taut P1 Core Surfaces Dual-Engine Verification Suite (`diff_disc_runtime_query.ts`)
 *
 * Tests:
 *   1. `[build] runtime_units` (and `host_runtime` alias) materialization, `.d.ts` copying,
 *      transitive runtime closure (`ssr`/`hydrate` -> `rpc`), and invalid/sim unit rejection
 *   2. `--link-runtime` forwarding facades (`_taut_router.mjs`, `_taut_ssr.mjs`, etc.) + linked metadata
 *   3. `dist/_taut_artifacts.json` deterministic schema + cold/warm cache parity + `host_surfaces`
 *   4. `tautc query` multiline signature extraction (no first-newline truncation) + zero-match hint
 *   5. `packages/taut-devtools/mcp_server.mjs` `initialize.instructions`, all 8 tools,
 *      both stdio framing modes, `taut_query`, and CLI-backed `taut_discover` / `taut_docs`
 *
 * Runs identically on BOTH Bun and Node:
 *   bun run compiler/tests/diff_disc_runtime_query.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_disc_runtime_query.ts --bin <path-to-tautc>
 */

import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");
const MCP_SERVER_PATH = resolve(REPO_ROOT, "packages/taut-devtools/mcp_server.mjs");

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
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  const out = join(mkTmp("tautc_disc_rq_bin_"), "tautc");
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
  opts: { cwd?: string } = {},
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(bin, args, {
    cwd: opts.cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 90_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

class McpStdioClient {
  private proc: ChildProcessWithoutNullStreams;
  private mode: "framed" | "jsonl";
  private buf: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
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

  request(method: string, params?: Record<string, unknown>, timeoutMs = 30_000): Promise<any> {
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

function spawnMcpServer(bin: string, cwd: string, mode: "framed" | "jsonl"): McpStdioClient {
  const proc = spawn(process.execPath, [MCP_SERVER_PATH, "--bin", bin, "--cwd", cwd], {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, TAUTC_BIN: bin },
  });
  return new McpStdioClient(proc, mode);
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  const engine = isBun ? "Bun" : "Node";
  console.log(`=== P1 Core Surfaces Suite (${engine}, bin=${bin}) ===`);

  try {
    // =========================================================================
    // §1. [build] runtime_units materialization + .d.ts + _taut_artifacts.json
    //     + cold/warm parity + host_surfaces
    // =========================================================================
    {
      const proj = mkTmp("taut_p1_rt_units_");
      writeFiles(proj, {
        "taut.toml": `[package]
name = "p1-host-demo"
version = "0.1.0"

[build]
out_dir = "dist"
runtime_units = [
  "router",
  "storage",
  "ssr",
  "hydrate",
]
`,
        "src/App/View.tt": `module App.View
realm client

pub type Msg =
  | Ping

pub view hero(
  title: Text,
  subtitle: Text,
) -> View(Msg) content { Flow, Sectioning, Heading, Phrasing } = {
  section(class: "hero") {
    h1() {
      text(title)
    }
    p() {
      text(subtitle)
    }
  }
}
`,
        "src/App/Api.tt": `module App.Api
realm shared

pub error NotFound =
  | Missing { msg: Text }

pub remote fn get_status(
  tenant_id: Text,
  include_meta: Bool,
) -> Text
  fails NotFound
  http GET "/api/status"
  auth public
  status { Missing: 404 }
`,
        "src/App/Server.tt": `module App.Server
realm server

import App.Api

pub remote fn get_status(
  tenant_id: Text,
  include_meta: Bool,
) -> Text
  fails App.Api.NotFound
  http GET "/api/status"
  auth public
  status { Missing: 404 }
= {
  if include_meta { tenant_id } else { "ok" }
}
`,
      });

      const bCold = runBin(bin, ["build", "--js", "--std-dir", STD_DIR, "--json", proj]);
      check(bCold.status === 0, `§1 cold cached build failed: ${bCold.stderr}\n${bCold.stdout}`);
      const coldJson = JSON.parse(bCold.stdout);
      check(coldJson.ok === true, `§1 build --json ok=true`);
      check(coldJson.artifacts_file === "_taut_artifacts.json", `§1 build --json artifacts_file=${coldJson.artifacts_file}`);
      check(
        Array.isArray(coldJson.host_surfaces) &&
          coldJson.host_surfaces.some((s: string) => s.includes("heroSsr") && s.includes("__tautSsrMeta") && s.includes("tautc docs ssr")),
        `§1 build --json host_surfaces includes SSR surface: ${JSON.stringify(coldJson.host_surfaces)}`,
      );
      check(
        Array.isArray(coldJson.host_surfaces) &&
          coldJson.host_surfaces.some((s: string) => s.includes("__tautHttpRoutes") && s.includes("tautc docs http")),
        `§1 build --json host_surfaces includes HTTP surface: ${JSON.stringify(coldJson.host_surfaces)}`,
      );

      const distDir = join(proj, "dist");
      for (const fname of [
        "_taut_router.mjs",
        "_taut_router.d.ts",
        "_taut_storage.mjs",
        "_taut_storage.d.ts",
        "_taut_ssr.mjs",
        "_taut_ssr.d.ts",
        "_taut_hydrate.mjs",
        "_taut_hydrate.d.ts",
        "_taut_rpc.mjs",
        "_taut_rpc.d.ts",
        "_taut_artifacts.json",
      ]) {
        check(existsSync(join(distDir, fname)), `§1 dist/${fname} materialized`);
      }

      // Dynamic import sanity check on materialized host runtimes
      const routerMod = await import(pathToFileURL(join(distDir, "_taut_router.mjs")).href);
      const storageMod = await import(pathToFileURL(join(distDir, "_taut_storage.mjs")).href);
      const ssrMod = await import(pathToFileURL(join(distDir, "_taut_ssr.mjs")).href);
      const hydMod = await import(pathToFileURL(join(distDir, "_taut_hydrate.mjs")).href);
      check(typeof routerMod.createRouter === "function", `§1 _taut_router.mjs exports createRouter`);
      check(typeof storageMod.createVersionedStore === "function", `§1 _taut_storage.mjs exports createVersionedStore`);
      check(typeof ssrMod.renderToString === "function", `§1 _taut_ssr.mjs exports renderToString`);
      check(typeof hydMod.hydrateDirect === "function", `§1 _taut_hydrate.mjs exports hydrateDirect`);

      // Inspect dist/_taut_artifacts.json schema
      const artRawCold = readFileSync(join(distDir, "_taut_artifacts.json"), "utf8");
      const art = JSON.parse(artRawCold);
      check(art.format_version === 1 && art.link_runtime === false, `§1 _taut_artifacts.json header ok`);
      check(
        art.modules?.["App.View"]?.file === "App.View.mjs" &&
          art.modules?.["App.View"]?.dts === "App.View.d.ts" &&
          Array.isArray(art.modules?.["App.View"]?.exports) &&
          art.modules["App.View"].exports.includes("heroSsr") &&
          art.modules["App.View"].exports.includes("heroBlock") &&
          art.modules["App.View"].exports.includes("__tautSsrMeta"),
        `§1 _taut_artifacts.json records App.View exports (heroSsr, heroBlock, __tautSsrMeta): ${JSON.stringify(art.modules?.["App.View"])}`,
      );
      check(
        art.modules?.["App.Server"]?.file === "App.Server.mjs" &&
          Array.isArray(art.modules?.["App.Server"]?.exports) &&
          art.modules["App.Server"].exports.includes("__tautHttpRoutes"),
        `§1 _taut_artifacts.json records App.Server __tautHttpRoutes: ${JSON.stringify(art.modules?.["App.Server"])}`,
      );
      for (const uid of ["router", "storage", "ssr", "hydrate"]) {
        check(
          art.runtime?.[uid]?.file === `_taut_${uid}.mjs` &&
            art.runtime?.[uid]?.dts === `_taut_${uid}.d.ts` &&
            art.runtime?.[uid]?.requested === true,
          `§1 _taut_artifacts.json records requested runtime.${uid}: ${JSON.stringify(art.runtime?.[uid])}`,
        );
      }
      check(
        art.runtime?.rpc?.file === "_taut_rpc.mjs" && art.runtime?.rpc?.dts === "_taut_rpc.d.ts",
        `§1 _taut_artifacts.json records transitive runtime.rpc: ${JSON.stringify(art.runtime?.rpc)}`,
      );

      // Warm cached build produces byte-identical _taut_artifacts.json
      const bWarm = runBin(bin, ["build", "--js", "--std-dir", STD_DIR, "--json", proj]);
      check(bWarm.status === 0, `§1 warm build ok: ${bWarm.stderr}`);
      const warmJson = JSON.parse(bWarm.stdout);
      check(warmJson.cache_misses === 0 && warmJson.cache_hits >= 2, `§1 warm build hits cache`);
      const artRawWarm = readFileSync(join(distDir, "_taut_artifacts.json"), "utf8");
      check(artRawWarm === artRawCold, `§1 warm build _taut_artifacts.json byte-identical to cold`);

      // --no-cache build to separate out dir produces byte-identical _taut_artifacts.json
      const outNoCache = join(proj, "dist-nocache");
      const bNc = runBin(bin, ["build", "--js", "--no-cache", "--std-dir", STD_DIR, proj, "--out", outNoCache]);
      check(bNc.status === 0, `§1 --no-cache build ok: ${bNc.stderr}`);
      const artRawNc = readFileSync(join(outNoCache, "_taut_artifacts.json"), "utf8");
      check(artRawNc === artRawCold, `§1 --no-cache _taut_artifacts.json byte-identical to cached`);

      console.log(`  [§1] [build] runtime_units + .d.ts + _taut_artifacts.json + cache parity (${engine}): OK`);

      // =======================================================================
      // §2. --link-runtime forwarding facades + linked bundle metadata
      // =======================================================================
      const outLinked = join(proj, "dist-linked");
      const bLink = runBin(bin, [
        "build",
        "--js",
        "--link-runtime",
        "--no-cache",
        "--std-dir",
        STD_DIR,
        proj,
        "--out",
        outLinked,
      ]);
      check(bLink.status === 0, `§2 --link-runtime build failed: ${bLink.stderr}`);
      const artLinked = JSON.parse(readFileSync(join(outLinked, "_taut_artifacts.json"), "utf8"));
      check(
        artLinked.link_runtime === true &&
          typeof artLinked.linked_runtime === "string" &&
          artLinked.linked_runtime.startsWith("_taut_rt.") &&
          existsSync(join(outLinked, artLinked.linked_runtime)),
        `§2 linked bundle emitted & recorded: ${artLinked.linked_runtime}`,
      );
      for (const uid of ["router", "storage", "ssr", "hydrate"]) {
        check(
          existsSync(join(outLinked, `_taut_${uid}.mjs`)) &&
            existsSync(join(outLinked, `_taut_${uid}.d.ts`)) &&
            artLinked.runtime?.[uid]?.forwarding === true &&
            artLinked.runtime?.[uid]?.linked_bundle === artLinked.linked_runtime &&
            artLinked.runtime?.[uid]?.linked_namespace === `_u$${uid}`,
          `§2 linked forwarding facade + metadata for '${uid}': ${JSON.stringify(artLinked.runtime?.[uid])}`,
        );
      }
      const linkedRouter = await import(pathToFileURL(join(outLinked, "_taut_router.mjs")).href);
      const linkedSsr = await import(pathToFileURL(join(outLinked, "_taut_ssr.mjs")).href);
      const linkedHyd = await import(pathToFileURL(join(outLinked, "_taut_hydrate.mjs")).href);
      check(typeof linkedRouter.createRouter === "function", `§2 linked _taut_router.mjs createRouter works`);
      check(typeof linkedSsr.renderToString === "function", `§2 linked _taut_ssr.mjs renderToString works`);
      check(typeof linkedHyd.hydrateDirect === "function", `§2 linked _taut_hydrate.mjs hydrateDirect works`);

      console.log(`  [§2] --link-runtime forwarding facades + linked metadata (${engine}): OK`);
    }

    // =========================================================================
    // §3. host_runtime alias & negative validation (sim / unknown / conflict)
    // =========================================================================
    {
      const aliasProj = mkTmp("taut_p1_alias_");
      writeFiles(aliasProj, {
        "taut.toml": `[package]\nname = "alias-demo"\n[build]\nhost_runtime = ["router", "ssr"]\n`,
        "src/Main.tt": `module Main\nrealm shared\npub fn one() -> Int = 1\n`,
      });
      const bAlias = runBin(bin, ["build", "--js", "--std-dir", STD_DIR, aliasProj]);
      check(bAlias.status === 0, `§3 host_runtime alias build failed: ${bAlias.stderr}`);
      check(existsSync(join(aliasProj, "dist/_taut_router.mjs")), `§3 host_runtime materialized _taut_router.mjs`);
      check(existsSync(join(aliasProj, "dist/_taut_ssr.mjs")), `§3 host_runtime materialized _taut_ssr.mjs`);
      check(existsSync(join(aliasProj, "dist/_taut_rpc.mjs")), `§3 host_runtime transitively materialized _taut_rpc.mjs`);

      for (const [label, tomlBody, expectedSub] of [
        ["sim unit", `[build]\nruntime_units = ["sim"]\n`, "simulation-only"],
        ["sim_e2e unit", `[build]\nruntime_units = ["sim_e2e"]\n`, "simulation-only"],
        ["unknown unit", `[build]\nruntime_units = ["bogus_rt"]\n`, "unknown runtime unit"],
        ["both keys", `[build]\nruntime_units = ["router"]\nhost_runtime = ["ssr"]\n`, "both"],
      ] as const) {
        const badProj = mkTmp("taut_p1_bad_");
        writeFiles(badProj, {
          "taut.toml": tomlBody,
          "src/Main.tt": `module Main\nrealm shared\npub fn one() -> Int = 1\n`,
        });
        const br = runBin(bin, ["build", "--js", "--std-dir", STD_DIR, badProj]);
        const msg = `${br.stdout}\n${br.stderr}`.toLowerCase();
        check(
          br.status !== 0 && msg.includes(expectedSub),
          `§3 negative '${label}' rejected with '${expectedSub}' (status=${br.status}, out=${msg.trim()})`,
        );
      }

      console.log(`  [§3] host_runtime alias + negative validation (${engine}): OK`);
    }

    // =========================================================================
    // §4. tautc query multiline signatures + zero-match discovery hint
    // =========================================================================
    {
      const qProj = mkTmp("taut_p1_query_");
      writeFiles(qProj, {
        "src/Billing.tt": `module Billing
realm server

pub error BadAmount =
  | DiscountExceedsSubtotal { reason: Text }

pub fn compute_invoice_total(
  subtotal_cents: Int,
  tax_bps: Int,
  discount_cents: Int,
) -> Int
  fails { BadAmount }
  requires subtotal_cents >= 0
= {
  if subtotal_cents < discount_cents {
    fail BadAmount.DiscountExceedsSubtotal { reason: "discount exceeds subtotal" }
  } else {
    subtotal_cents - discount_cents + tax_bps
  }
}

pub type Msg =
  | Clicked

pub view invoice_card(
  title: Text,
  amount_label: Text,
) -> View(Msg) content { Flow, Phrasing } = {
  div() {
    text(title)
    text(amount_label)
  }
}

summary rule "compute invoice total" for compute_invoice_total {
  match outcome { Ok(v) => v >= tax_bps, Fail(_) => subtotal_cents < discount_cents }
}
`,
      });

      const qFn = runBin(bin, ["query", "compute_invoice_total", "--json", qProj]);
      check(qFn.status === 0, `§4 query compute_invoice_total failed: ${qFn.stderr}`);
      const qFnData = JSON.parse(qFn.stdout);
      check(qFnData.ok === true && qFnData.matches.length === 1, `§4 found 1 match for compute_invoice_total`);
      const fnSig: string = qFnData.matches[0]?.signature ?? "";
      check(
        fnSig.includes("compute_invoice_total(subtotal_cents: Int, tax_bps: Int, discount_cents: Int) -> Int") &&
          fnSig.includes("fails { BadAmount }") &&
          !fnSig.includes("\n") &&
          !fnSig.includes("requires"),
        `§4 multiline fn signature complete & collapsed: ${JSON.stringify(fnSig)}`,
      );

      const qView = runBin(bin, ["query", "invoice_card", "--json", qProj]);
      check(qView.status === 0, `§4 query invoice_card failed: ${qView.stderr}`);
      const qViewData = JSON.parse(qView.stdout);
      check(qViewData.ok === true && qViewData.matches.length === 1, `§4 found 1 match for invoice_card`);
      const viewSig: string = qViewData.matches[0]?.signature ?? "";
      check(
        viewSig.includes("invoice_card(title: Text, amount_label: Text) -> View(Msg)") && !viewSig.includes("\n"),
        `§4 multiline view signature complete & collapsed: ${JSON.stringify(viewSig)}`,
      );

      const qMiss = runBin(bin, ["query", "find_index", "--json", qProj]);
      check(qMiss.status === 0, `§4 zero-match query ok`);
      const qMissData = JSON.parse(qMiss.stdout);
      check(
        qMissData.matches.length === 0 &&
          typeof qMissData.hint === "string" &&
          qMissData.hint.includes('No project matches. Search stdlib/packages with: tautc docs -s "find_index"'),
        `§4 zero-match JSON includes discovery hint: ${JSON.stringify(qMissData.hint)}`,
      );

      console.log(`  [§4] tautc query multiline signatures + zero-match hint (${engine}): OK`);

      // =======================================================================
      // §5. taut-devtools MCP server: initialize.instructions, 8 tools,
      //     framed + jsonl modes, taut_query, taut_discover, taut_docs
      // =======================================================================
      // 5a. Real tautc binary over Content-Length framed mode (from empty tmp dir — NO project!)
      const emptyCwd = mkTmp("taut_p1_mcp_empty_");
      const clientFramed = spawnMcpServer(bin, emptyCwd, "framed");
      const initFramed = await clientFramed.request("initialize", {
        protocolVersion: "2024-11-05",
        clientInfo: { name: "disc-rq-test", version: "1.0.0" },
        capabilities: {},
      });
      check(
        typeof initFramed.result?.instructions === "string" &&
          initFramed.result.instructions.includes("taut_discover") &&
          initFramed.result.instructions.includes("taut_docs") &&
          initFramed.result.instructions.includes("tautc docs"),
        `§5a initialize.instructions guides agents to discovery tools: ${JSON.stringify(initFramed.result?.instructions)}`,
      );

      const listRes = await clientFramed.request("tools/list");
      const toolNames: string[] = (listRes.result?.tools ?? []).map((t: any) => t.name);
      for (const reqTool of [
        "taut_audit_interactions",
        "taut_audit_filmstrip",
        "taut_query_cost",
        "taut_verify_summary",
        "taut_audit_diff",
        "taut_discover",
        "taut_docs",
        "taut_query",
      ]) {
        check(toolNames.includes(reqTool), `§5a tools/list includes '${reqTool}'`);
      }

      // Real taut_query against qProj via MCP
      const mqRes = await clientFramed.request("tools/call", {
        name: "taut_query",
        arguments: { pattern: "compute_invoice_total", project: qProj },
      });
      check(mqRes.result?.isError === false, `§5a taut_query isError=false`);
      const mqData = JSON.parse(mqRes.result.content[0].text);
      check(
        mqData.ok === true &&
          mqData.matches?.length === 1 &&
          mqData.matches[0].signature.includes("subtotal_cents: Int, tax_bps: Int, discount_cents: Int"),
        `§5a taut_query returns full multiline signature via MCP`,
      );

      // Invalid params checks (-32602)
      const badDisc = await clientFramed.request("tools/call", {
        name: "taut_discover",
        arguments: { limit: 0 },
      });
      check(badDisc.error?.code === -32602, `§5a taut_discover invalid limit returns -32602`);
      const badDocs = await clientFramed.request("tools/call", {
        name: "taut_docs",
        arguments: {},
      });
      check(badDocs.error?.code === -32602, `§5a taut_docs missing id returns -32602`);
      const badQuery = await clientFramed.request("tools/call", {
        name: "taut_query",
        arguments: {},
      });
      check(badQuery.error?.code === -32602, `§5a taut_query missing pattern returns -32602`);

      check((await clientFramed.close()) === 0, `§5a framed MCP server closed cleanly`);

      // 5b. Stub tautc CLI over JSONL mode to verify exact CLI argv forwarding for
      //     taut_discover (no project dir!), taut_docs, and taut_query --emitted
      const stubDir = mkTmp("taut_p1_mcp_stub_");
      const stubBin = join(stubDir, "fake_tautc.mjs");
      writeFileSync(
        stubBin,
        `#!/usr/bin/env node\nconsole.log(JSON.stringify({ ok: true, argv: process.argv.slice(2), cwd: process.cwd() }));\n`,
        "utf8",
      );
      chmodSync(stubBin, 0o755);

      const clientJsonl = spawnMcpServer(stubBin, emptyCwd, "jsonl");
      const initJsonl = await clientJsonl.request("initialize", { protocolVersion: "2024-11-05" });
      check(typeof initJsonl.result?.instructions === "string", `§5b jsonl initialize returns instructions`);

      const discMap = await clientJsonl.request("tools/call", {
        name: "taut_discover",
        arguments: {},
      });
      const discMapData = JSON.parse(discMap.result.content[0].text);
      check(
        discMap.result?.isError === false &&
          JSON.stringify(discMapData.argv) === JSON.stringify(["docs", "--json"]),
        `§5b taut_discover({}) runs 'tautc docs --json' with no project dir: ${JSON.stringify(discMapData.argv)}`,
      );

      const discSearch = await clientJsonl.request("tools/call", {
        name: "taut_discover",
        arguments: { query: "streaming ssr", kind: "runtime", realm: "server", target: "js", limit: 3 },
      });
      const discSearchData = JSON.parse(discSearch.result.content[0].text);
      check(
        discSearch.result?.isError === false &&
          JSON.stringify(discSearchData.argv) ===
            JSON.stringify(["docs", "-s", "streaming ssr", "--kind", "runtime", "--realm", "server", "--target", "js", "--limit", "3", "--json"]),
        `§5b taut_discover with filters forwards exact CLI flags: ${JSON.stringify(discSearchData.argv)}`,
      );

      const docsLookup = await clientJsonl.request("tools/call", {
        name: "taut_docs",
        arguments: { id: "ssr", example: true },
      });
      const docsLookupData = JSON.parse(docsLookup.result.content[0].text);
      check(
        docsLookup.result?.isError === false &&
          JSON.stringify(docsLookupData.argv) === JSON.stringify(["docs", "ssr", "--example", "--json"]),
        `§5b taut_docs({id:'ssr', example:true}) runs 'tautc docs ssr --example --json': ${JSON.stringify(docsLookupData.argv)}`,
      );

      const queryEmitted = await clientJsonl.request("tools/call", {
        name: "taut_query",
        arguments: { pattern: "Ssr", project: qProj, emitted: true },
      });
      const queryEmittedData = JSON.parse(queryEmitted.result.content[0].text);
      check(
        queryEmitted.result?.isError === false &&
          JSON.stringify(queryEmittedData.argv) === JSON.stringify(["query", "--emitted", "Ssr", "--json", qProj]),
        `§5b taut_query({emitted:true}) runs 'tautc query --emitted Ssr --json <proj>': ${JSON.stringify(queryEmittedData.argv)}`,
      );

      check((await clientJsonl.close()) === 0, `§5b jsonl MCP server closed cleanly`);
      console.log(`  [§5] taut-devtools MCP initialize.instructions + 8 tools (framed & jsonl, ${engine}): OK`);
    }
  } finally {
    for (const d of temps) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
  }

  console.log(`\nSUMMARY (${engine}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
