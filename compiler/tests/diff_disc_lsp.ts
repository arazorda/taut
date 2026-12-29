/**
 * Taut Wave 2 — LSP Stdlib, Intrinsics, Vendored Packages, `workspace/symbol`,
 * & Custom `taut/docs` Catalog Integration Test (`diff_disc_lsp.ts`)
 *
 * Cross-runtime safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_disc_lsp.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_disc_lsp.ts --bin <path-to-tautc>
 */

import { spawn, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

function parseCli(): { bin: string; runtimeFlag: "bun" | "node" } {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  let runtimeOverride: "bun" | "node" | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]!);
    } else if (a === "--runtime" && i + 1 < args.length) {
      const r = args[++i]!;
      if (r !== "bun" && r !== "node") throw new Error(`Invalid --runtime '${r}'`);
      runtimeOverride = r;
    } else if (!a.startsWith("-") && !bin) {
      bin = resolve(a);
    } else {
      throw new Error(`Unexpected arg: ${a}`);
    }
  }
  if (!bin) {
    const cand = resolve(THIS_DIR, "../tautc");
    if (existsSync(cand)) bin = cand;
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (or positional path / TAUTC_BIN)");
  }
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  return { bin, runtimeFlag: runtimeOverride ?? (isBun ? "bun" : "node") };
}

function runBin(
  bin: string,
  args: string[],
  opts?: { cwd?: string; env?: NodeJS.ProcessEnv },
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    cwd: opts?.cwd,
    env: opts?.env ?? process.env,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60_000,
  });
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

class LspClient {
  private proc: ReturnType<typeof spawn>;
  private buf = Buffer.alloc(0);
  private waiters: Array<(msg: any) => void> = [];
  private inbox: any[] = [];
  private nextId = 1;

  constructor(bin: string, extraArgs: string[] = [], opts?: { cwd?: string; env?: NodeJS.ProcessEnv }) {
    this.proc = spawn(bin, ["lsp", ...extraArgs], {
      stdio: ["pipe", "pipe", "pipe"],
      cwd: opts?.cwd,
      env: opts?.env ?? process.env,
    });
    this.proc.stdout!.on("data", (chunk: Buffer) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this.drain();
    });
  }

  private drain(): void {
    while (true) {
      const hdrEnd = this.buf.indexOf("\r\n\r\n");
      if (hdrEnd < 0) return;
      const hdr = this.buf.slice(0, hdrEnd).toString("utf8");
      const m = hdr.match(/Content-Length:\s*(\d+)/i);
      if (!m) throw new Error(`LSP missing Content-Length in header: ${hdr}`);
      const len = Number(m[1]);
      const bodyStart = hdrEnd + 4;
      if (this.buf.length < bodyStart + len) return;
      const body = this.buf.slice(bodyStart, bodyStart + len).toString("utf8");
      this.buf = this.buf.slice(bodyStart + len);
      const msg = JSON.parse(body);
      if (this.waiters.length > 0) {
        const w = this.waiters.shift()!;
        w(msg);
      } else {
        this.inbox.push(msg);
      }
    }
  }

  private nextMsg(timeoutMs = 15_000): Promise<any> {
    if (this.inbox.length > 0) return Promise.resolve(this.inbox.shift()!);
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error("LSP response timeout")), timeoutMs);
      this.waiters.push((msg) => {
        clearTimeout(timer);
        resolvePromise(msg);
      });
    });
  }

  sendRaw(obj: unknown): void {
    const body = Buffer.from(JSON.stringify(obj), "utf8");
    const hdr = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "utf8");
    this.proc.stdin!.write(Buffer.concat([hdr, body]));
  }

  notify(method: string, params: unknown): void {
    this.sendRaw({ jsonrpc: "2.0", method, params });
  }

  async request(method: string, params: unknown): Promise<any> {
    const id = this.nextId++;
    this.sendRaw({ jsonrpc: "2.0", id, method, params });
    while (true) {
      const msg = await this.nextMsg();
      if (msg.id === id) return msg;
    }
  }

  async waitForExit(): Promise<number | null> {
    if (this.proc.exitCode !== null) return this.proc.exitCode;
    return new Promise((resolvePromise) => this.proc.once("close", (code) => resolvePromise(code)));
  }

  kill(): void {
    try {
      this.proc.kill();
    } catch {
      /* ignore */
    }
  }
}

async function runSuite(): Promise<void> {
  const { bin, runtimeFlag } = parseCli();
  const tempDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(d);
    return d;
  };
  let checks = 0;
  const check = (cond: unknown, msg: string): void => {
    assert(cond, msg);
    checks++;
  };

  const sdkEnv: NodeJS.ProcessEnv = {
    ...process.env,
    TAUT_HOME: REPO_ROOT,
    TAUT_STD_DIR: join(REPO_ROOT, "std"),
    TAUT_CATALOG_DIR: join(REPO_ROOT, "share/taut/catalog"),
  };

  try {
    const tmp = mkTmp("taut_disc_lsp_");
    const proj = join(tmp, "demo_proj");
    writeProjFile(
      proj,
      "taut.toml",
      `[package]\nname = "disc-lsp-demo"\nversion = "0.1.0"\nedition = "2026"\n`,
    );

    // Vendor `taut-local` into `.taut/vendor/taut-local` (via `tautc add` if wired, else direct copy from packages/taut-local)
    const addRes = runBin(bin, ["add", "taut-local", "--project", proj], { env: sdkEnv });
    if (addRes.status !== 0) {
      const pkgSrc = join(REPO_ROOT, "packages/taut-local");
      const vendorDest = join(proj, ".taut/vendor/taut-local");
      mkdirSync(dirname(vendorDest), { recursive: true });
      cpSync(pkgSrc, vendorDest, { recursive: true });
    }
    check(
      existsSync(join(proj, ".taut/vendor/taut-local/src/Local/Outbox.tt")),
      `missing vendored .taut/vendor/taut-local/src/Local/Outbox.tt`,
    );

    const appSrc = [
      "module App",
      "level L3",
      "realm shared",
      "import Core.Array",
      "import Std.Ui.Storage",
      "import Local.Outbox",
      "pub fn demo_calc(xs: Array(Int)) -> Int = {",
      "  let _ = Array.map(xs, fn(x) => x + 1)",
      "  let _ = Storage.migrate_check(stored_version: 1, current_version: 2)",
      "  let _ = Outbox.enqueue",
      "  0",
      "}",
      "",
    ].join("\n");
    writeProjFile(proj, "src/App.tt", appSrc);

    const cmpSrc = [
      "module Cmp",
      "level L3",
      "realm shared",
      "import Core.Array",
      "import Std.Ui.Storage",
      "pub fn f() -> Int = {",
      "  let _ = Array.",
      "  let _ = Core.Array.",
      "  let _ = Std.Ui.",
      "  let _ = Std.Ui.Storage.",
      "  let _ = Storage.",
      "  0",
      "}",
      "",
    ].join("\n");
    writeProjFile(proj, "src/Cmp.tt", cmpSrc);

    const rootUri = pathToFileURL(proj).href;
    const appUri = pathToFileURL(join(proj, "src/App.tt")).href;
    const cmpUri = pathToFileURL(join(proj, "src/Cmp.tt")).href;

    const lsp = new LspClient(bin, ["--stdio"], { cwd: proj, env: sdkEnv });
    try {
      // =======================================================================
      // §1 Initialize capabilities (including workspaceSymbolProvider)
      // =======================================================================
      const initResp = await lsp.request("initialize", {
        processId: process.pid,
        rootUri,
        capabilities: {},
      });
      check(initResp.result?.serverInfo?.name === "tautc-lsp", `§1 serverInfo mismatch: ${JSON.stringify(initResp)}`);
      check(initResp.result?.capabilities?.workspaceSymbolProvider === true, `§1 missing workspaceSymbolProvider`);
      check(initResp.result?.capabilities?.hoverProvider === true, `§1 missing hoverProvider`);
      check(initResp.result?.capabilities?.definitionProvider === true, `§1 missing definitionProvider`);
      lsp.notify("initialized", {});

      lsp.notify("textDocument/didOpen", {
        textDocument: { uri: appUri, languageId: "taut", version: 1, text: appSrc },
      });
      lsp.notify("textDocument/didOpen", {
        textDocument: { uri: cmpUri, languageId: "taut", version: 1, text: cmpSrc },
      });

      // =======================================================================
      // §2 Enriched Qualified Completions (`Array.`, `Core.Array.`, `Std.Ui.`, `Std.Ui.Storage.`, `Storage.`)
      // =======================================================================
      const cArr = await lsp.request("textDocument/completion", {
        textDocument: { uri: cmpUri },
        position: { line: 6, character: 16 },
      });
      const arrItems: any[] = cArr.result?.items ?? [];
      const arrMap = arrItems.find((x) => x.label === "map");
      const arrFilter = arrItems.find((x) => x.label === "filter");
      const arrMaxLen = arrItems.find((x) => x.label === "MAX_LEN");
      check(arrMap != null, `§2 Array. missing 'map'`);
      check(arrFilter != null, `§2 Array. missing 'filter'`);
      check(
        typeof arrMap.detail === "string" && arrMap.detail.includes("fn(Array(a), fn(a) -> b) -> Array(b)"),
        `§2 Array.map detail missing typed signature: ${JSON.stringify(arrMap)}`,
      );
      check(
        arrMap.documentation?.kind === "markdown" &&
          String(arrMap.documentation?.value ?? "").includes("Applies a synchronous function") &&
          String(arrMap.documentation?.value ?? "").includes("Example:") &&
          String(arrMap.documentation?.value ?? "").includes("Array.map([1, 2]"),
        `§2 Array.map documentation missing description + example: ${JSON.stringify(arrMap)}`,
      );
      check(
        arrMaxLen != null && arrMaxLen.kind === 21 && String(arrMaxLen.detail ?? "").includes("const Int"),
        `§2 Array.MAX_LEN expected Constant kind=21 + const detail: ${JSON.stringify(arrMaxLen)}`,
      );

      const cCoreArr = await lsp.request("textDocument/completion", {
        textDocument: { uri: cmpUri },
        position: { line: 7, character: 21 },
      });
      const coreArrFindIdx = (cCoreArr.result?.items ?? []).find((x: any) => x.label === "find_index");
      check(
        coreArrFindIdx != null &&
          String(coreArrFindIdx.detail ?? "").includes("Option(Int)") &&
          String(coreArrFindIdx.documentation?.value ?? "").includes("Example:"),
        `§2 Core.Array.find_index missing rich detail/doc: ${JSON.stringify(coreArrFindIdx)}`,
      );

      const cStdUi = await lsp.request("textDocument/completion", {
        textDocument: { uri: cmpUri },
        position: { line: 8, character: 17 },
      });
      const uiItems: any[] = cStdUi.result?.items ?? [];
      const uiStorage = uiItems.find((x) => x.label === "Storage");
      const uiForm = uiItems.find((x) => x.label === "Form");
      check(
        uiStorage != null &&
          uiStorage.kind === 9 &&
          String(uiStorage.detail ?? "").includes("module Std.Ui.Storage") &&
          String(uiStorage.documentation?.value ?? "").includes("import Std.Ui.Storage"),
        `§2 Std.Ui. missing rich Storage module item: ${JSON.stringify(uiStorage)}`,
      );
      check(uiForm != null && uiForm.kind === 9, `§2 Std.Ui. missing Form module item`);

      const cStdStorage = await lsp.request("textDocument/completion", {
        textDocument: { uri: cmpUri },
        position: { line: 9, character: 25 },
      });
      const stMig = (cStdStorage.result?.items ?? []).find((x: any) => x.label === "migrate_check");
      check(
        stMig != null &&
          String(stMig.detail ?? "").includes("MigrationCheck") &&
          String(stMig.documentation?.value ?? "").includes("Example:"),
        `§2 Std.Ui.Storage.migrate_check missing detail/doc: ${JSON.stringify(stMig)}`,
      );

      const cShortStorage = await lsp.request("textDocument/completion", {
        textDocument: { uri: cmpUri },
        position: { line: 10, character: 18 },
      });
      const shortMig = (cShortStorage.result?.items ?? []).find((x: any) => x.label === "migrate_check");
      check(
        shortMig != null && String(shortMig.detail ?? "").includes("MigrationCheck"),
        `§2 imported short Storage. missing migrate_check: ${JSON.stringify(shortMig)}`,
      );
      console.log(`  [§2] Enriched qualified completion (Core.Array., Array., Std.Ui., Std.Ui.Storage., Storage.): OK`);

      // =======================================================================
      // §3 Rich Catalog Hover (intrinsic, stdlib symbol, stdlib module, installed pkg; zero Z3)
      // =======================================================================
      const hovArr = await lsp.request("textDocument/hover", {
        textDocument: { uri: appUri },
        position: { line: 7, character: 17 },
      });
      const hovArrVal = String(hovArr.result?.contents?.value ?? "");
      check(
        hovArrVal.includes("Core.Array.map") &&
          hovArrVal.includes("fn(Array(a), fn(a) -> b) -> Array(b)") &&
          hovArrVal.includes("Realm: `shared`") &&
          hovArrVal.includes("Constraints:") &&
          hovArrVal.includes("Example:") &&
          hovArrVal.includes("Array.map([1, 2]"),
        `§3 intrinsic hover incomplete:\n${hovArrVal}`,
      );

      const hovStd = await lsp.request("textDocument/hover", {
        textDocument: { uri: appUri },
        position: { line: 8, character: 20 },
      });
      const hovStdVal = String(hovStd.result?.contents?.value ?? "");
      check(
        hovStdVal.includes("Std.Ui.Storage.migrate_check") &&
          hovStdVal.includes("MigrationCheck") &&
          hovStdVal.includes("Realm: `shared`") &&
          hovStdVal.includes("requires:") &&
          hovStdVal.includes("ensures:") &&
          hovStdVal.includes("Example:"),
        `§3 stdlib symbol hover incomplete:\n${hovStdVal}`,
      );

      const hovMod = await lsp.request("textDocument/hover", {
        textDocument: { uri: appUri },
        position: { line: 4, character: 16 },
      });
      const hovModVal = String(hovMod.result?.contents?.value ?? "");
      check(
        hovModVal.includes("module Std.Ui.Storage") &&
          hovModVal.includes("Realm: `shared`") &&
          hovModVal.includes("L3"),
        `§3 stdlib module hover incomplete:\n${hovModVal}`,
      );

      const hovPkg = await lsp.request("textDocument/hover", {
        textDocument: { uri: appUri },
        position: { line: 9, character: 18 },
      });
      const hovPkgVal = String(hovPkg.result?.contents?.value ?? "");
      check(
        hovPkgVal.includes("Local.Outbox.enqueue") &&
          hovPkgVal.includes("Realm: `shared`") &&
          hovPkgVal.includes("Example:") &&
          !hovPkgVal.includes("[uninstalled package:"),
        `§3 installed pkg hover incomplete:\n${hovPkgVal}`,
      );
      console.log(`  [§3] Catalog hover (intrinsic, stdlib symbol/module, installed pkg): OK`);

      // =======================================================================
      // §4 Go-to-Definition to actual installed `.tt` files under `std/` & `.taut/vendor/`
      // =======================================================================
      const defImp = await lsp.request("textDocument/definition", {
        textDocument: { uri: appUri },
        position: { line: 4, character: 16 },
      });
      check(
        typeof defImp.result?.uri === "string" &&
          defImp.result.uri.endsWith("/std/Std/Ui/Storage.tt") &&
          existsSync(fileURLToPath(defImp.result.uri)),
        `§4 import Std.Ui.Storage definition mismatch: ${JSON.stringify(defImp)}`,
      );

      const defStdSym = await lsp.request("textDocument/definition", {
        textDocument: { uri: appUri },
        position: { line: 8, character: 20 },
      });
      check(
        typeof defStdSym.result?.uri === "string" &&
          defStdSym.result.uri.endsWith("/std/Std/Ui/Storage.tt") &&
          existsSync(fileURLToPath(defStdSym.result.uri)) &&
          (defStdSym.result.range?.start?.line ?? 0) > 10,
        `§4 Storage.migrate_check definition expected exact line in std/Std/Ui/Storage.tt: ${JSON.stringify(defStdSym)}`,
      );

      const defArr = await lsp.request("textDocument/definition", {
        textDocument: { uri: appUri },
        position: { line: 7, character: 17 },
      });
      check(
        typeof defArr.result?.uri === "string" &&
          defArr.result.uri.endsWith("/std/Core/Array.tt") &&
          existsSync(fileURLToPath(defArr.result.uri)) &&
          (defArr.result.range?.start?.line ?? 0) > 10,
        `§4 Array.map definition expected exact line in std/Core/Array.tt: ${JSON.stringify(defArr)}`,
      );

      const defPkg = await lsp.request("textDocument/definition", {
        textDocument: { uri: appUri },
        position: { line: 9, character: 18 },
      });
      check(
        typeof defPkg.result?.uri === "string" &&
          defPkg.result.uri.includes(".taut/vendor/taut-local/src/Local/Outbox.tt") &&
          existsSync(fileURLToPath(defPkg.result.uri)),
        `§4 vendored Outbox.enqueue definition mismatch: ${JSON.stringify(defPkg)}`,
      );
      console.log(`  [§4] Go-to-definition (std/Core/*.tt, std/Std/Ui/*.tt, .taut/vendor/*.tt): OK`);

      // =======================================================================
      // §5 `workspace/symbol` (project + SDK stdlib/intrinsic + uninstalled pkg tags)
      // =======================================================================
      const wsProj = await lsp.request("workspace/symbol", { query: "demo_calc" });
      const wsProjArr: any[] = wsProj.result ?? [];
      check(
        wsProjArr.some((s) => s.name === "demo_calc" && s.location?.uri === appUri),
        `§5 workspace/symbol missing project symbol 'demo_calc': ${JSON.stringify(wsProjArr.slice(0, 5))}`,
      );

      const wsStd = await lsp.request("workspace/symbol", { query: "migrate_check" });
      const wsStdArr: any[] = wsStd.result ?? [];
      check(
        wsStdArr.some(
          (s) =>
            s.name === "Std.Ui.Storage.migrate_check" &&
            String(s.location?.uri ?? "").endsWith("/std/Std/Ui/Storage.tt"),
        ),
        `§5 workspace/symbol missing Std.Ui.Storage.migrate_check: ${JSON.stringify(wsStdArr.slice(0, 5))}`,
      );

      const wsUninst = await lsp.request("workspace/symbol", { query: "Money.Allocate" });
      const wsUninstArr: any[] = wsUninst.result ?? [];
      const moneySym = wsUninstArr.find((s) => String(s.name ?? "").includes("Money.Allocate"));
      check(
        moneySym != null &&
          String(moneySym.name).includes("[uninstalled package: tautc add taut-money]") &&
          String(moneySym.containerName).includes("[uninstalled package: tautc add taut-money]"),
        `§5 uninstalled package symbol must be clearly marked: ${JSON.stringify(moneySym)}`,
      );

      const wsInst = await lsp.request("workspace/symbol", { query: "Local.Outbox.enqueue" });
      const wsInstArr: any[] = wsInst.result ?? [];
      const localSym = wsInstArr.find((s) => s.name === "Local.Outbox.enqueue");
      check(
        localSym != null &&
          !String(localSym.name).includes("[uninstalled package:") &&
          !String(localSym.containerName ?? "").includes("[uninstalled package:") &&
          String(localSym.location?.uri ?? "").includes(".taut/vendor/taut-local/src/Local/Outbox.tt"),
        `§5 installed vendored package symbol mismatch: ${JSON.stringify(localSym)}`,
      );
      console.log(`  [§5] workspace/symbol (project + stdlib + installed vs [uninstalled package]): OK`);

      // =======================================================================
      // §6 Custom `taut/docs` LSP Request — Structured Catalog JSON (& CLI Parity)
      // =======================================================================
      const cliDocsProbe = runBin(bin, ["docs", "--json"], { cwd: proj, env: sdkEnv });
      const cliDocsWired = cliDocsProbe.status === 0;

      const parityCases: Array<{
        label: string;
        cliArgs: string[];
        lspParams: Record<string, unknown>;
        verify: (res: any) => void;
      }> = [
        {
          label: "root map",
          cliArgs: ["docs", "--json"],
          lspParams: {},
          verify: (res) => {
            check(
              res?.ok === true &&
                res?.mode === "root" &&
                typeof res?.compiler_version === "string" &&
                typeof res?.catalog_sha256 === "string" &&
                res.catalog_sha256.length === 64 &&
                typeof res?.entry_count === "number" &&
                res.entry_count > 100 &&
                Array.isArray(res?.topics) &&
                res.topics.length >= 5 &&
                typeof res?.overview === "string" &&
                res.overview.length <= 2000,
              `§6 root map schema mismatch: ${JSON.stringify(res)}`,
            );
          },
        },
        {
          label: "exact entry id",
          cliArgs: ["docs", "Core.Array.find_index", "--json"],
          lspParams: { id: "Core.Array.find_index" },
          verify: (res) => {
            check(
              res?.ok === true &&
                res?.mode === "lookup" &&
                res?.entry?.id === "Core.Array.find_index" &&
                res?.entry?.kind === "intrinsic" &&
                res?.entry?.realm === "shared" &&
                typeof res?.entry?.signature === "string" &&
                res.entry.signature.includes("Option(Int)"),
              `§6 exact entry id mismatch: ${JSON.stringify(res)}`,
            );
          },
        },
        {
          label: "entry with recipe example",
          cliArgs: ["docs", "host.clipboard", "--example", "--json"],
          lspParams: { id: "host.clipboard", example: true },
          verify: (res) => {
            check(
              res?.ok === true &&
                res?.mode === "lookup" &&
                res?.entry?.id === "host.clipboard" &&
                res?.entry?.status === "not-shipped" &&
                typeof res?.example_content === "string" &&
                res.example_content.length > 50,
              `§6 entry with example mismatch: ${JSON.stringify(res)}`,
            );
          },
        },
        {
          label: "topic id",
          cliArgs: ["docs", "browser", "--json"],
          lspParams: { id: "browser" },
          verify: (res) => {
            check(
              res?.ok === true &&
                res?.mode === "topic" &&
                res?.id === "browser" &&
                typeof res?.title === "string" &&
                typeof res?.summary === "string" &&
                typeof res?.max_bytes === "number" &&
                typeof res?.content === "string" &&
                res.content.length > 50,
              `§6 topic lookup mismatch: ${JSON.stringify(res)}`,
            );
          },
        },
        {
          label: "recipe id",
          cliArgs: ["docs", "recipes/offline.md", "--json"],
          lspParams: { id: "recipes/offline.md" },
          verify: (res) => {
            check(
              res?.ok === true &&
                res?.mode === "recipe" &&
                res?.id === "offline" &&
                res?.path === "recipes/offline.md" &&
                typeof res?.content === "string" &&
                res.content.length > 50,
              `§6 recipe lookup mismatch: ${JSON.stringify(res)}`,
            );
          },
        },
        {
          label: "filtered search",
          cliArgs: ["docs", "-s", "array", "--kind", "intrinsic", "--realm", "shared", "--limit", "3", "--json"],
          lspParams: { query: "array", kind: "intrinsic", realm: "shared", limit: 3 },
          verify: (res) => {
            check(
              res?.ok === true &&
                res?.mode === "search" &&
                res?.query === "array" &&
                res?.limit === 3 &&
                res?.offset === 0 &&
                typeof res?.total_matches === "number" &&
                res.total_matches >= 3 &&
                Array.isArray(res?.hits) &&
                res.hits.length === 3 &&
                res.hits.every(
                  (h: any) => h.kind === "intrinsic" && h.realm === "shared" && typeof h.score === "number",
                ),
              `§6 filtered search mismatch: ${JSON.stringify(res)}`,
            );
          },
        },
      ];

      for (const tc of parityCases) {
        const lspResp = await lsp.request("taut/docs", tc.lspParams);
        tc.verify(lspResp.result);
        if (cliDocsWired) {
          const cli = runBin(bin, tc.cliArgs, { cwd: proj, env: sdkEnv });
          check(cli.status === 0, `§6 CLI '${tc.label}' failed: ${cli.stderr}`);
          const cliJson = JSON.parse(cli.stdout);
          check(
            JSON.stringify(lspResp.result) === JSON.stringify(cliJson),
            `§6 taut/docs parity mismatch for '${tc.label}':\nLSP: ${JSON.stringify(lspResp.result)}\nCLI: ${JSON.stringify(cliJson)}`,
          );
        }
      }
      console.log(
        `  [§6] Custom taut/docs LSP request (6/6 schema checks${cliDocsWired ? " + exact CLI JSON parity" : ""}): OK`,
      );

      const shut = await lsp.request("shutdown", null);
      check(shut.result === null, `shutdown expected null`);
      lsp.notify("exit", null);
      const code = await lsp.waitForExit();
      check(code === 0, `LSP exit expected 0, got ${code}`);
    } finally {
      lsp.kill();
    }

    // =========================================================================
    // §7 `TAUT_CATALOG_DIR` fail-closed error handling when pointed at missing dir
    // =========================================================================
    const badEnv: NodeJS.ProcessEnv = {
      ...process.env,
      TAUT_CATALOG_DIR: join(tmp, "does_not_exist_catalog"),
    };
    const badLsp = new LspClient(bin, ["--stdio"], { cwd: tmp, env: badEnv });
    try {
      await badLsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(tmp).href, capabilities: {} });
      badLsp.notify("initialized", {});
      const badDocs = await badLsp.request("taut/docs", { query: "array" });
      check(
        badDocs.result?.ok === false && badDocs.result?.error === "CatalogUnavailable",
        `§7 missing TAUT_CATALOG_DIR must report CatalogUnavailable: ${JSON.stringify(badDocs)}`,
      );
      await badLsp.request("shutdown", null);
      badLsp.notify("exit", null);
      await badLsp.waitForExit();
    } finally {
      badLsp.kill();
    }
    console.log(`  [§7] TAUT_CATALOG_DIR fail-closed CatalogUnavailable reporting: OK`);

    console.log(`\nPASS [diff_disc_lsp] (${runtimeFlag}): ${checks} assertions passed.`);
  } finally {
    for (const d of tempDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }
}

runSuite().catch((err) => {
  console.error(err);
  process.exit(1);
});
