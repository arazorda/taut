/**
 * Taut Phase 5A — v1.0 DX, VLQ v3 Sourcemaps, Realm-Partitioned `package.json` Exports,
 * Live `tautc lsp` JSON-RPC 2.0 Integration, `tautc init`, `taut.toml`, & File-Mode `tautc fmt`
 * (`diff_phase5a.ts`)
 *
 * Cross-runtime safe on BOTH Bun 1.4.5 (JSC) and Node v26.15.1 (V8):
 *   bun run compiler/tests/diff_phase5a.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase5a.ts --bin <path-to-tautc>
 *   TAUTC_BIN=<path> bun run compiler/tests/diff_phase5a.ts [--runtime bun|node]
 */

import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));

interface CmdResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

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

function runBin(bin: string, args: string[], opts?: { input?: string; cwd?: string }): CmdResult {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    input: opts?.input,
    cwd: opts?.cwd,
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60_000,
  });
  return {
    status: r.status,
    signal: r.signal,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
  };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function countZombieZ3(): number {
  const r = spawnSync("ps", ["-eo", "pid,ppid,comm"], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  let count = 0;
  for (const line of (r.stdout ?? "").split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
    if (!m) continue;
    if (m[3]!.trim() === "z3" && Number(m[2]) === process.pid) count++;
  }
  return count;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeVlqMappings(mappings: string): Array<{ genLine: number; genCol: number; srcIdx: number; srcLine: number; srcCol: number }> {
  const out: Array<{ genLine: number; genCol: number; srcIdx: number; srcLine: number; srcCol: number }> = [];
  let srcIdx = 0;
  let srcLine = 0;
  let srcCol = 0;
  const lines = mappings.split(";");
  for (let genLine = 0; genLine < lines.length; genLine++) {
    let genCol = 0;
    const line = lines[genLine]!;
    if (!line) continue;
    for (const seg of line.split(",")) {
      if (!seg) continue;
      const fields: number[] = [];
      let i = 0;
      while (i < seg.length) {
        let result = 0;
        let shift = 0;
        let cont = true;
        while (cont) {
          assert(i < seg.length, `truncated VLQ segment '${seg}'`);
          const digit = B64.indexOf(seg[i++]!);
          assert(digit >= 0, `invalid base64 VLQ char in '${seg}'`);
          cont = (digit & 32) !== 0;
          result += (digit & 31) << shift;
          shift += 5;
        }
        const neg = (result & 1) === 1;
        const mag = result >> 1;
        fields.push(neg ? -mag : mag);
      }
      if (fields.length >= 4) {
        genCol += fields[0]!;
        srcIdx += fields[1]!;
        srcLine += fields[2]!;
        srcCol += fields[3]!;
        out.push({ genLine, genCol, srcIdx, srcLine, srcCol });
      }
    }
  }
  return out;
}

class LspClient {
  private proc: ReturnType<typeof spawn>;
  private buf = Buffer.alloc(0);
  private waiters: Array<(msg: any) => void> = [];
  private inbox: any[] = [];
  private nextId = 1;

  constructor(bin: string) {
    this.proc = spawn(bin, ["lsp"], { stdio: ["pipe", "pipe", "pipe"] });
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

  private nextMsg(timeoutMs = 10_000): Promise<any> {
    if (this.inbox.length > 0) return Promise.resolve(this.inbox.shift()!);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("LSP response timeout")), timeoutMs);
      this.waiters.push((msg) => {
        clearTimeout(timer);
        resolve(msg);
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

  async waitForNotification(method: string): Promise<any> {
    for (let i = 0; i < this.inbox.length; i++) {
      if (this.inbox[i]?.method === method) {
        return this.inbox.splice(i, 1)[0];
      }
    }
    while (true) {
      const msg = await this.nextMsg();
      if (msg.method === method) return msg;
    }
  }

  async waitForExit(): Promise<number | null> {
    if (this.proc.exitCode !== null) return this.proc.exitCode;
    return new Promise((resolve) => this.proc.once("close", (code) => resolve(code)));
  }

  kill(): void {
    try { this.proc.kill(); } catch { /* ignore */ }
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

  try {
    // =========================================================================
    // §1 VLQ v3 Sourcemaps, `--no-sourcemap` Pruning, Cache Isolation & Stack Traces
    // =========================================================================
    {
      const tmp = mkTmp("taut_p5a_s1_");
      const proj = join(tmp, "sm_proj");
      const cache = join(tmp, "sm_cache");
      const out = join(tmp, "sm_out");
      const ttSrc = `module SmDemo
level L1
realm shared

pub domain Pos = Int in 1..=100

pub export fn boom(a: Int, b: Int) -> Int = {
  let q = a / b
  q + 1
}
`;
      writeProjFile(proj, "src/SmDemo.tt", ttSrc);

      const b1 = runBin(bin, ["build", "--js", "--sourcemap", "--cache-dir", cache, proj, "--out", out]);
      check(b1.status === 0, `§1 --sourcemap build failed: ${b1.stderr}\n${b1.stdout}`);
      const pubMapPath = join(out, "SmDemo.mjs.map");
      const intMapPath = join(out, "_internal/SmDemo.mjs.map");
      check(existsSync(pubMapPath), `§1 missing public SmDemo.mjs.map`);
      check(existsSync(intMapPath), `§1 missing internal _internal/SmDemo.mjs.map`);

      const pubJs = readFileSync(join(out, "SmDemo.mjs"), "utf8");
      const intJs = readFileSync(join(out, "_internal/SmDemo.mjs"), "utf8");
      check(pubJs.includes("//# sourceMappingURL=SmDemo.mjs.map"), `§1 public JS missing sourceMappingURL`);
      check(intJs.includes("//# sourceMappingURL=SmDemo.mjs.map"), `§1 internal JS missing sourceMappingURL`);

      const intMap = JSON.parse(readFileSync(intMapPath, "utf8")) as {
        version: number;
        file: string;
        sourceRoot: string;
        sources: string[];
        sourcesContent: string[];
        mappings: string;
      };
      check(intMap.version === 3, `§1 sourcemap version must be 3`);
      check(intMap.file === "SmDemo.mjs", `§1 internal map file expected 'SmDemo.mjs', got '${intMap.file}'`);
      check(intMap.sourceRoot === "", `§1 sourcemap sourceRoot must be ''`);
      check(intMap.sources.length >= 1 && intMap.sources[0]!.includes("SmDemo.tt"), `§1 sourcemap sources missing SmDemo.tt`);
      check(intMap.sourcesContent.length >= 1 && intMap.sourcesContent[0]!.includes("pub export fn boom"), `§1 sourcesContent missing source`);
      const decoded = decodeVlqMappings(intMap.mappings);
      check(decoded.length > 0, `§1 decoded VLQ mappings must be non-empty`);
      // Line 7 (0-indexed 6) is `pub export fn boom`, line 8 (0-indexed 7) is `let q = a / b`
      check(
        decoded.some((m) => m.srcLine === 6 || m.srcLine === 7),
        `§1 expected mapping to boom/div line (0-indexed 6 or 7), got ${JSON.stringify(decoded.slice(0, 10))}`,
      );

      // Verify runtime trap under Node `--enable-source-maps` maps back to `SmDemo.tt`!
      const driver = join(tmp, "sm_run.mjs");
      writeFileSync(
        driver,
        `import { pathToFileURL } from "node:url";
const m = await import(pathToFileURL(${JSON.stringify(join(out, "_internal/SmDemo.mjs"))}).href);
try { m._fn$SmDemo$boom$raw(10, 0); } catch (e) { console.log(e.stack || String(e)); }
`,
        "utf8",
      );
      if (runtimeFlag === "node") {
        const sr = spawnSync(process.execPath, ["--enable-source-maps", driver], { encoding: "utf8" });
        check(sr.status === 0, `§1 node --enable-source-maps run failed: ${sr.stderr}`);
        check(sr.stdout.includes("SmDemo.tt"), `§1 Node source-mapped stack trace missing SmDemo.tt:\n${sr.stdout}`);
      } else {
        const sr = spawnSync(process.execPath, [driver], { encoding: "utf8" });
        check(sr.status === 0, `§1 bun trap run failed: ${sr.stderr}`);
        check(sr.stdout.includes("SmDemo") || sr.stdout.includes("div"), `§1 Bun trap stack trace missing SmDemo:\n${sr.stdout}`);
      }

      // Handwritten map preserved when `--no-sourcemap` prunes compiler-owned `.mjs.map`
      const handMapPath = join(out, "handwritten.mjs.map");
      writeFileSync(handMapPath, `{"version":3,"sources":["hand.js"],"mappings":""}`, "utf8");
      const b2 = runBin(bin, ["build", "--js", "--no-sourcemap", "--cache-dir", cache, proj, "--out", out]);
      check(b2.status === 0, `§1 --no-sourcemap build failed: ${b2.stderr}\n${b2.stdout}`);
      check(!existsSync(pubMapPath), `§1 --no-sourcemap must prune compiler-owned SmDemo.mjs.map`);
      check(!existsSync(intMapPath), `§1 --no-sourcemap must prune compiler-owned _internal/SmDemo.mjs.map`);
      check(existsSync(handMapPath), `§1 --no-sourcemap must preserve handwritten.mjs.map`);
      check(!readFileSync(join(out, "SmDemo.mjs"), "utf8").includes("sourceMappingURL="), `§1 --no-sourcemap must drop sourceMappingURL`);
      check(!readFileSync(join(out, "_internal/SmDemo.mjs"), "utf8").includes("sourceMappingURL="), `§1 --no-sourcemap internal must drop sourceMappingURL`);

      // Toggle back ON — cache isolation restores `.mjs.map` & `sourceMappingURL`
      const b3 = runBin(bin, ["build", "--js", "--sourcemap", "--cache-dir", cache, proj, "--out", out]);
      check(b3.status === 0, `§1 re-enable --sourcemap failed`);
      check(existsSync(pubMapPath) && existsSync(intMapPath), `§1 re-enable --sourcemap must restore .mjs.map files`);
      check(readFileSync(join(out, "SmDemo.mjs"), "utf8").includes("sourceMappingURL="), `§1 re-enable --sourcemap must restore sourceMappingURL`);

      console.log(`  [§1] VLQ v3 sourcemaps, --no-sourcemap pruning, cache isolation & stack traces: OK`);
    }

    // =========================================================================
    // §2 Realm-Partitioned `package.json` `"exports"` (`--emit-pkg-json`)
    // =========================================================================
    {
      const tmp = mkTmp("taut_p5a_s2_");
      const proj = join(tmp, "pkg_proj");
      const out = join(tmp, "pkg_out");
      writeProjFile(
        proj,
        "taut.toml",
        `[package]\nname = "acme-billing"\nversion = "0.2.0"\nedition = "2026"\n\n[build]\nemit_package_json = true\nsourcemap = true\n`,
      );
      writeProjFile(
        proj,
        "src/Billing/Math.tt",
        `module Billing.Math\nlevel L1\nrealm shared\npub export fn add(a: Int, b: Int) -> Int = a + b\n`,
      );
      writeProjFile(
        proj,
        "src/Billing/Helper.tt",
        `module Billing.Helper\nlevel L1\nrealm shared\npub fn twice(x: Int) -> Int = x + x\n`,
      );
      const r = runBin(bin, ["build", "--js", proj, "--out", out]);
      check(r.status === 0, `§2 --emit-pkg-json build failed: ${r.stderr}\n${r.stdout}`);
      const pjPath = join(out, "package.json");
      check(existsSync(pjPath), `§2 missing out/package.json`);
      const pj = JSON.parse(readFileSync(pjPath, "utf8")) as {
        name: string;
        type: string;
        sideEffects: boolean;
        exports: Record<string, { types: string; import: string }>;
      };
      check(pj.name === "acme-billing", `§2 package.json name expected 'acme-billing', got '${pj.name}'`);
      check(pj.type === "module", `§2 package.json type must be 'module'`);
      check(pj.sideEffects === false, `§2 package.json sideEffects must be false`);
      const expKeys = Object.keys(pj.exports);
      check(expKeys.includes("./Billing.Math"), `§2 exports missing ./Billing.Math: ${JSON.stringify(expKeys)}`);
      check(!expKeys.some((k) => k.includes("_internal") || k.includes("_runtime") || k.includes("_taut_")), `§2 exports leaked internal key: ${JSON.stringify(expKeys)}`);
      check(pj.exports["./Billing.Math"]!.types === "./Billing.Math.d.mts", `§2 wrong types path`);
      check(pj.exports["./Billing.Math"]!.import === "./Billing.Math.mjs", `§2 wrong import path`);

      // Verify runtime enforces package.json exports (public OK, `_internal` blocked!)
      const consumer = join(tmp, "consumer");
      mkdirSync(join(consumer, "node_modules"), { recursive: true });
      const linkRes = spawnSync("ln", ["-s", out, join(consumer, "node_modules/acme-billing")], { encoding: "utf8" });
      check(linkRes.status === 0, `§2 symlink failed`);
      const okImp = spawnSync(
        process.execPath,
        ["-e", `import { add } from "acme-billing/Billing.Math"; const r = add(20, 22); if (!r.ok || r.value !== 42) process.exit(1);`],
        { cwd: consumer, encoding: "utf8" },
      );
      check(okImp.status === 0, `§2 public export import failed: ${okImp.stderr}`);
      const badImp = spawnSync(
        process.execPath,
        ["-e", `await import("acme-billing/_internal/Billing.Math.mjs");`],
        { cwd: consumer, encoding: "utf8" },
      );
      check(badImp.status !== 0, `§2 importing _internal/* via package exports MUST fail!`);
      if (runtimeFlag === "node") {
        check(
          (badImp.stderr + badImp.stdout).includes("ERR_PACKAGE_PATH_NOT_EXPORTED"),
          `§2 Node expected ERR_PACKAGE_PATH_NOT_EXPORTED, got: ${badImp.stderr}`,
        );
      }
      console.log(`  [§2] Realm-partitioned package.json exports (public OK, _internal blocked): OK`);
    }

    // =========================================================================
    // §3 Live `tautc lsp` JSON-RPC 2.0 Integration Suite
    // =========================================================================
    {
      const tmp = mkTmp("taut_p5a_s3_");
      const proj = join(tmp, "lsp_proj");
      const utilSrc = `module LspUtil\nlevel L3\nrealm shared\npub export fn inc(x: Int) -> Int\n  requires x >= 0 && x <= 100\n= x + 1\n`;
      const mainBad = `module LspMain\nlevel L3\nrealm shared\nimport LspUtil\npub export fn run(a: Int) -> Int = "bad"\n`;
      const mainGood = `module LspMain\nlevel L3\nrealm shared\nimport LspUtil\n\npub export fn run(a: Int) -> Int\n  requires a >= 0 && a <= 50\n= LspUtil.inc(x: a)\n`;
      writeProjFile(proj, "src/LspUtil.tt", utilSrc);
      writeProjFile(proj, "src/LspMain.tt", mainGood);

      // Verify first so `.taut-cache` has `.tmi` v3 `Proved` badge!
      const vr = runBin(bin, ["verify", proj]);
      check(vr.status === 0, `§3 pre-verify failed: ${vr.stderr}\n${vr.stdout}`);

      const rootUri = pathToFileURL(proj).href;
      const mainUri = pathToFileURL(join(proj, "src/LspMain.tt")).href;
      const utilUri = pathToFileURL(join(proj, "src/LspUtil.tt")).href;
      const lsp = new LspClient(bin);
      try {
        const initResp = await lsp.request("initialize", { processId: process.pid, rootUri, capabilities: {} });
        check(initResp.result?.serverInfo?.name === "tautc-lsp", `§3 initialize serverInfo mismatch: ${JSON.stringify(initResp)}`);
        check(initResp.result?.capabilities?.hoverProvider === true, `§3 missing hoverProvider`);
        check(initResp.result?.capabilities?.definitionProvider === true, `§3 missing definitionProvider`);
        check(initResp.result?.capabilities?.documentSymbolProvider === true, `§3 missing documentSymbolProvider`);
        check(initResp.result?.capabilities?.completionProvider != null, `§3 missing completionProvider`);
        check(initResp.result?.capabilities?.documentFormattingProvider === true, `§3 missing documentFormattingProvider`);
        check(initResp.result?.capabilities?.codeActionProvider === true, `§3 missing codeActionProvider`);
        check(initResp.result?.capabilities?.codeLensProvider != null, `§3 missing codeLensProvider`);
        lsp.notify("initialized", {});

        // didOpen with type error -> publishDiagnostics non-empty
        lsp.notify("textDocument/didOpen", {
          textDocument: { uri: mainUri, languageId: "taut", version: 1, text: mainBad },
        });
        const diag1 = await lsp.waitForNotification("textDocument/publishDiagnostics");
        check(diag1.params?.uri === mainUri && diag1.params?.diagnostics?.length >= 1, `§3 expected error diagnostic on didOpen: ${JSON.stringify(diag1)}`);

        // didChange fixing error -> empty diagnostics
        lsp.notify("textDocument/didChange", {
          textDocument: { uri: mainUri, version: 2 },
          contentChanges: [{ text: mainGood }],
        });
        const diag2 = await lsp.waitForNotification("textDocument/publishDiagnostics");
        check(diag2.params?.uri === mainUri && diag2.params?.diagnostics?.length === 0, `§3 expected empty diagnostics after fix: ${JSON.stringify(diag2)}`);

        // hover on `LspUtil.inc` (line 7, char 10) -> signature + `.tmi` v3 `Proved` badge!
        const hov = await lsp.request("textDocument/hover", {
          textDocument: { uri: mainUri },
          position: { line: 7, character: 10 },
        });
        const hovText = String(hov.result?.contents?.value ?? "");
        check(hovText.includes("inc") && hovText.includes("Proved"), `§3 hover missing signature/Proved badge: ${JSON.stringify(hov)}`);

        // definition on `LspUtil.inc` -> jumps to LspUtil.tt!
        const def = await lsp.request("textDocument/definition", {
          textDocument: { uri: mainUri },
          position: { line: 7, character: 10 },
        });
        check(def.result?.uri === utilUri || (Array.isArray(def.result) && def.result[0]?.uri === utilUri), `§3 definition did not jump to LspUtil.tt: ${JSON.stringify(def)}`);

        // documentSymbol
        const syms = await lsp.request("textDocument/documentSymbol", { textDocument: { uri: mainUri } });
        check(Array.isArray(syms.result) && syms.result.some((s: any) => s.name === "run"), `§3 documentSymbol missing 'run': ${JSON.stringify(syms)}`);

        // completion (dot-trigger on `Array.` and user `LspUtil.` and bare)
        const unfmt = `module LspMain\nlevel L3\nrealm shared\nimport LspUtil\npub export fn run(a: Int) -> Int\n  requires a >= 0 && a <= 50\n=   LspUtil.inc(x:   a)\n`;
        lsp.notify("textDocument/didChange", {
          textDocument: { uri: mainUri, version: 3 },
          contentChanges: [{ text: unfmt }],
        });
        await lsp.waitForNotification("textDocument/publishDiagnostics");
        const fmt = await lsp.request("textDocument/formatting", {
          textDocument: { uri: mainUri },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(fmt.result) && fmt.result.length >= 1, `§3 formatting expected TextEdit: ${JSON.stringify(fmt)}`);

        const ca = await lsp.request("textDocument/codeAction", {
          textDocument: { uri: mainUri },
          range: { start: { line: 0, character: 0 }, end: { line: 1, character: 0 } },
          context: { diagnostics: [] },
        });
        check(Array.isArray(ca.result) && ca.result.length >= 1, `§3 codeAction expected quick-fix: ${JSON.stringify(ca)}`);

        const cl = await lsp.request("textDocument/codeLens", { textDocument: { uri: mainUri } });
        check(Array.isArray(cl.result) && cl.result.length >= 1 && JSON.stringify(cl.result).includes("L3"), `§3 codeLens missing L3 lens: ${JSON.stringify(cl)}`);

        // Dot completion on `LspUtil.`
        const dotSrc = `module LspMain\nlevel L3\nrealm shared\nimport LspUtil\npub export fn run(a: Int) -> Int = LspUtil.\n`;
        lsp.notify("textDocument/didChange", {
          textDocument: { uri: mainUri, version: 4 },
          contentChanges: [{ text: dotSrc }],
        });
        await lsp.waitForNotification("textDocument/publishDiagnostics");
        const compMod = await lsp.request("textDocument/completion", {
          textDocument: { uri: mainUri },
          position: { line: 4, character: 44 },
        });
        const modLabels = (compMod.result?.items ?? compMod.result ?? []).map((x: any) => x.label);
        check(modLabels.includes("inc"), `§3 dot completion on LspUtil. missing 'inc': ${JSON.stringify(modLabels)}`);

        // Dot completion on `Array.`
        const arrSrc = `module LspMain\nlevel L3\nrealm shared\nimport Core.Array\npub export fn run(xs: Array(Int)) -> Int = Array.\n`;
        lsp.notify("textDocument/didChange", {
          textDocument: { uri: mainUri, version: 5 },
          contentChanges: [{ text: arrSrc }],
        });
        await lsp.waitForNotification("textDocument/publishDiagnostics");
        const compArr = await lsp.request("textDocument/completion", {
          textDocument: { uri: mainUri },
          position: { line: 4, character: 49 },
        });
        const arrLabels = (compArr.result?.items ?? compArr.result ?? []).map((x: any) => x.label);
        check(arrLabels.includes("map") && arrLabels.includes("fold"), `§3 dot completion on Array. missing map/fold: ${JSON.stringify(arrLabels)}`);

        // Unknown request returns JSON-RPC -32601
        const unk = await lsp.request("taut/doesNotExist", {});
        check(unk.error?.code === -32601, `§3 unknown method expected -32601, got ${JSON.stringify(unk)}`);

        // shutdown + exit cleanly with 0
        const shut = await lsp.request("shutdown", null);
        check(shut.result === null, `§3 shutdown must return null result`);
        lsp.notify("exit", null);
        const exitCode = await lsp.waitForExit();
        check(exitCode === 0, `§3 LSP exit expected 0, got ${exitCode}`);
      } finally {
        lsp.kill();
      }
      console.log(`  [§3] Live tautc lsp JSON-RPC 2.0 (9/9 capabilities + .tmi badge + -32601 + exit 0): OK`);
    }

    // =========================================================================
    // §4 `tautc init` (3 templates), `taut.toml`, File-Mode `fmt`, `--version`
    // =========================================================================
    {
      const tmp = mkTmp("taut_p5a_s4_");
      const ver = runBin(bin, ["--version"]);
      check(ver.status === 0 && ver.stdout.trim() === "tautc 1.0.0", `§4 --version expected 'tautc 1.0.0', got '${ver.stdout.trim()}'`);
      const hlp = runBin(bin, ["--help"]);
      check(hlp.status === 0 && hlp.stdout.includes("tautc init") && hlp.stdout.includes("tautc lsp") && hlp.stdout.includes("--sourcemap") && hlp.stdout.includes("--emit-pkg-json"), `§4 --help missing v1.0 commands`);

      // `tautc init` strict CLI arg guards & JSON escaping
      check(runBin(bin, ["init", "--name"], { cwd: tmp }).status === 2, `§4 init --name (missing value) must exit 2`);
      check(!existsSync(join(tmp, "--name")), `§4 init --name must NOT create literal '--name' dir`);
      check(runBin(bin, ["init", "--template"], { cwd: tmp }).status === 2, `§4 init --template (missing value) must exit 2`);
      check(!existsSync(join(tmp, "--template")), `§4 init --template must NOT create literal '--template' dir`);
      check(runBin(bin, ["init", "--bogus-flag"], { cwd: tmp }).status === 2, `§4 init --bogus-flag must exit 2`);
      const qDir = join(tmp, 'q"dir');
      const qInit = runBin(bin, ["init", qDir, "--name", "quoted-app", "--json"]);
      check(qInit.status === 0, `§4 init quoted dir --json failed: ${qInit.stderr}`);
      const qJson = JSON.parse(qInit.stdout.trim()) as { ok: boolean; dir: string; name: string };
      check(qJson.ok && qJson.dir === qDir && qJson.name === "quoted-app", `§4 init quoted dir JSON round-trip mismatch: ${qInit.stdout}`);

      // Template: core
      const coreDir = join(tmp, "core-app");
      check(runBin(bin, ["init", coreDir, "--template", "core"]).status === 0, `§4 init core failed`);
      // Non-clobber without --force
      check(runBin(bin, ["init", coreDir, "--template", "core"]).status === 1, `§4 init core must refuse to clobber without --force`);
      check(runBin(bin, ["init", coreDir, "--template", "core", "--force"]).status === 0, `§4 init core --force failed`);
      // Implicit `.` project root via taut.toml
      check(runBin(bin, ["check"], { cwd: coreDir }).status === 0, `§4 core tautc check (implicit taut.toml) failed`);
      check(runBin(bin, ["verify"], { cwd: coreDir }).status === 0, `§4 core tautc verify (implicit taut.toml) failed`);
      check(runBin(bin, ["test"], { cwd: coreDir }).status === 0, `§4 core tautc test (implicit taut.toml) failed`);
      check(runBin(bin, ["build", "--js"], { cwd: coreDir }).status === 0, `§4 core tautc build --js (implicit taut.toml) failed`);
      check(existsSync(join(coreDir, "dist/package.json")), `§4 core dist/package.json missing`);
      check(existsSync(join(coreDir, "dist/App.Ledger.mjs.map")), `§4 core dist/App.Ledger.mjs.map missing`);
      // CLI flag `--no-sourcemap` overrides taut.toml `sourcemap = true`
      check(runBin(bin, ["build", "--js", "--no-sourcemap"], { cwd: coreDir }).status === 0, `§4 CLI --no-sourcemap override failed`);
      check(!existsSync(join(coreDir, "dist/App.Ledger.mjs.map")), `§4 CLI --no-sourcemap must override taut.toml sourcemap=true`);

      // Template: async
      const asyncDir = join(tmp, "async-app");
      check(runBin(bin, ["init", asyncDir, "--template", "async"]).status === 0, `§4 init async failed`);
      const ac = runBin(bin, ["check", asyncDir]);
      check(ac.status === 0, `§4 async check failed: ${ac.stderr}\n${ac.stdout}`);
      const at = runBin(bin, ["test", "--sim", asyncDir]);
      check(at.status === 0, `§4 async test --sim failed: ${at.stderr}\n${at.stdout}`);
      check(runBin(bin, ["build", "--js", asyncDir, "--out", join(asyncDir, "dist")]).status === 0, `§4 async build failed`);

      // Template: ui
      const uiDir = join(tmp, "ui-app");
      check(runBin(bin, ["init", uiDir, "--template", "ui"]).status === 0, `§4 init ui failed`);
      const uc = runBin(bin, ["check", uiDir]);
      check(uc.status === 0, `§4 ui check failed: ${uc.stderr}\n${uc.stdout}`);
      const uv = runBin(bin, ["verify", uiDir]);
      check(uv.status === 0, `§4 ui verify failed: ${uv.stderr}\n${uv.stdout}`);
      check(runBin(bin, ["audit", "--witnesses", uiDir]).status === 0, `§4 ui audit --witnesses failed`);
      check(runBin(bin, ["build", "--js", uiDir, "--out", join(uiDir, "dist")]).status === 0, `§4 ui build failed`);

      // Malformed taut.toml rejected cleanly with exit 1
      const badTomlDir = join(tmp, "bad_toml");
      writeProjFile(badTomlDir, "taut.toml", "[unknown_sec]\nfoo = 1\n");
      const bt = runBin(bin, ["check", badTomlDir]);
      check(bt.status === 1 && bt.stderr.includes("taut.toml"), `§4 malformed taut.toml must exit 1 with error: ${JSON.stringify(bt)}`);

      // File/directory mode `tautc fmt` + stdin mode preserved
      const fmtDir = join(tmp, "fmt_dir");
      const ugly = `module FmtDemo\nlevel L1\nrealm shared\npub fn add(a: Int, b: Int) -> Int =   a   +   b\n`;
      const fmtFile = join(fmtDir, "src/FmtDemo.tt");
      writeProjFile(fmtDir, "src/FmtDemo.tt", ugly);
      const stdinFmt = runBin(bin, ["fmt"], { input: ugly });
      check(stdinFmt.status === 0 && stdinFmt.stdout.includes("a + b"), `§4 fmt stdin mode failed: ${stdinFmt.stderr}`);
      const chkBad = runBin(bin, ["fmt", "--check", fmtDir]);
      check(chkBad.status === 1 && chkBad.stdout.includes("FmtDemo.tt"), `§4 fmt --check expected exit 1 on unformatted dir: ${JSON.stringify(chkBad)}`);
      const wr = runBin(bin, ["fmt", "--write", fmtDir]);
      check(wr.status === 0, `§4 fmt --write failed: ${wr.stderr}`);
      const chkGood = runBin(bin, ["fmt", "--check", fmtFile]);
      check(chkGood.status === 0, `§4 fmt --check expected exit 0 after --write: ${JSON.stringify(chkGood)}`);

      console.log(`  [§4] tautc init (3 templates), taut.toml defaults/overrides, fmt & --version: OK`);
    }

    const z3Left = countZombieZ3();
    check(z3Left === 0, `lingering zombie z3 processes: ${z3Left}`);
    console.log(`PASS diff_phase5a (${runtimeFlag}): ${checks}/${checks} checks, zombieZ3=${z3Left}`);
  } finally {
    for (const d of tempDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }
}

runSuite().catch((e) => {
  console.error(String(e));
  process.exit(1);
});
