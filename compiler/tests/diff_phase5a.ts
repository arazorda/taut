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

import { countTestZ3 } from "./helpers/process_leaks.ts";
import { scenarioReport } from "./rulesV1.ts";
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

  constructor(bin: string, extraArgs: string[] = []) {
    this.proc = spawn(bin, ["lsp", ...extraArgs], { stdio: ["pipe", "pipe", "pipe"] });
    this.proc.stdout!.on("data", (chunk: Buffer) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this.drain();
    });
  }

  writeBytes(raw: Buffer): void {
    this.proc.stdin!.write(raw);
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

  /** The background proof of the current buffers has been published. */
  async proofDone(): Promise<any> {
    while (true) {
      const msg = await this.waitForNotification("taut/verification");
      if (msg.params.phase === "verify") return msg;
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
      const pubMap = JSON.parse(readFileSync(pubMapPath, "utf8")) as { sources: string[] };
      check(pubMap.sources.length >= 1 && pubMap.sources[0]!.includes("SmDemo.tt"), `§1 public map sources missing SmDemo.tt: ${JSON.stringify(pubMap.sources)}`);
      check(intMap.version === 3, `§1 sourcemap version must be 3`);
      check(intMap.file === "SmDemo.mjs", `§1 internal map file expected 'SmDemo.mjs', got '${intMap.file}'`);
      check(intMap.sourceRoot === "", `§1 sourcemap sourceRoot must be ''`);
      check(intMap.sources.length >= 1 && intMap.sources[0]!.includes("SmDemo.tt"), `§1 internal map sources missing SmDemo.tt: ${JSON.stringify(intMap.sources)}`);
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

      // Sibling `proj/dist` layout: verify `sources` resolve to real `proj/src/SmDemo.tt`!
      const projDist = join(proj, "dist");
      const bsib = runBin(bin, ["build", "--js", "--sourcemap", "--cache-dir", cache, proj, "--out", projDist]);
      check(bsib.status === 0, `§1 sibling dist build failed: ${bsib.stderr}`);
      const sibPub = JSON.parse(readFileSync(join(projDist, "SmDemo.mjs.map"), "utf8")) as { sources: string[] };
      const sibInt = JSON.parse(readFileSync(join(projDist, "_internal/SmDemo.mjs.map"), "utf8")) as { sources: string[] };
      check(sibPub.sources[0] === "../src/SmDemo.tt", `§1 sibling dist public map expected '../src/SmDemo.tt', got '${sibPub.sources[0]}'`);
      check(sibInt.sources[0] === "../../src/SmDemo.tt", `§1 sibling dist internal map expected '../../src/SmDemo.tt', got '${sibInt.sources[0]}'`);
      check(existsSync(join(projDist, sibPub.sources[0]!)), `§1 public map source '${sibPub.sources[0]}' must resolve to existing file from dist/`);
      check(existsSync(join(projDist, "_internal", sibInt.sources[0]!)), `§1 internal map source '${sibInt.sources[0]}' must resolve to existing file from dist/_internal/`);

      // `--stdin --no-sourcemap` prunes stale compiler maps & `--stdin --emit-pkg-json` emits package.json
      const bs1 = runBin(bin, ["build", "--js", "--stdin", "--sourcemap", "--out", projDist], { input: ttSrc });
      check(bs1.status === 0 && existsSync(join(projDist, "SmDemo.mjs.map")), `§1 --stdin --sourcemap failed`);
      const bs2 = runBin(bin, ["build", "--js", "--stdin", "--no-sourcemap", "--emit-pkg-json", "--out", projDist], { input: ttSrc });
      check(bs2.status === 0, `§1 --stdin --no-sourcemap --emit-pkg-json failed: ${bs2.stderr}`);
      check(!existsSync(join(projDist, "SmDemo.mjs.map")), `§1 --stdin --no-sourcemap must prune stale SmDemo.mjs.map`);
      check(existsSync(join(projDist, "package.json")), `§1 --stdin --emit-pkg-json must emit package.json`);

      // Sibling `--out dist2` and absolute `--out "$PWD/absolute"` + moving `src -> lib` invalidation
      const sibProj = join(tmp, "sib_proj");
      const sibOut = join(tmp, "dist2");
      const sibCache = join(tmp, "sib_cache");
      writeProjFile(sibProj, "src/SmDemo.tt", ttSrc);
      const bsib2 = runBin(bin, ["build", "--js", "--sourcemap", "--cache-dir", sibCache, "sib_proj", "--out", "dist2"], { cwd: tmp });
      check(bsib2.status === 0, `§1 sibling dist2 build failed: ${bsib2.stderr}`);
      const s2Pub = JSON.parse(readFileSync(join(sibOut, "SmDemo.mjs.map"), "utf8")) as { sources: string[] };
      const s2Int = JSON.parse(readFileSync(join(sibOut, "_internal/SmDemo.mjs.map"), "utf8")) as { sources: string[] };
      check(existsSync(join(sibOut, s2Pub.sources[0]!)), `§1 sibling dist2 public map '${s2Pub.sources[0]}' must resolve`);
      check(existsSync(join(sibOut, "_internal", s2Int.sources[0]!)), `§1 sibling dist2 internal map '${s2Int.sources[0]}' must resolve`);
      // Move `src -> lib` with same cache dir: sourcemaps MUST update to `lib/SmDemo.tt`!
      const absOut = join(sibProj, "absolute");
      writeProjFile(sibProj, "taut.toml", `[package]\nname = "sib"\n[build]\nsrc_dir = "lib/"\n`);
      writeProjFile(sibProj, "lib/SmDemo.tt", ttSrc);
      rmSync(join(sibProj, "src"), { recursive: true, force: true });
      const bAbs = runBin(bin, ["build", "--js", "--sourcemap", "--cache-dir", sibCache, ".", "--out", absOut], { cwd: sibProj });
      check(bAbs.status === 0, `§1 src_dir='lib/' + absolute --out failed: ${bAbs.stderr}`);
      const absPub = JSON.parse(readFileSync(join(absOut, "SmDemo.mjs.map"), "utf8")) as { sources: string[] };
      const absInt = JSON.parse(readFileSync(join(absOut, "_internal/SmDemo.mjs.map"), "utf8")) as { sources: string[] };
      check(absPub.sources[0] === "../lib/SmDemo.tt" && existsSync(join(absOut, absPub.sources[0]!)), `§1 abs public map expected '../lib/SmDemo.tt', got '${absPub.sources[0]}'`);
      check(absInt.sources[0] === "../../lib/SmDemo.tt" && existsSync(join(absOut, "_internal", absInt.sources[0]!)), `§1 abs internal map expected '../../lib/SmDemo.tt', got '${absInt.sources[0]}'`);

      // Commit 149: Quoted dir `'a"b'` emits valid JSON `.mjs.map`, and `cd proj && --out ../sib .` resolves cleanly!
      const qSmDir = join(tmp, 'a"b');
      check(runBin(bin, ["init", qSmDir, "--name", "quoted-sm", "--template", "core"]).status === 0, `§1 init quoted-sm failed`);
      check(runBin(bin, ["build", "--js", "--sourcemap", qSmDir, "--out", join(tmp, "q_out")]).status === 0, `§1 build quoted-sm failed`);
      const qMap = JSON.parse(readFileSync(join(tmp, "q_out/App.Ledger.mjs.map"), "utf8")) as { sources: string[] };
      check(qMap.sources.length >= 1 && qMap.sources[0]!.includes("Ledger.tt"), `§1 quoted-sm map sources invalid: ${JSON.stringify(qMap)}`);
      const parProj = join(tmp, "par_proj");
      const parSib = join(tmp, "par_sib");
      writeProjFile(parProj, "src/SmDemo.tt", ttSrc);
      const bPar = runBin(bin, ["build", "--js", "--sourcemap", "--out", "../par_sib", "."], { cwd: parProj });
      check(bPar.status === 0, `§1 cd proj && --out ../par_sib . failed: ${bPar.stderr}\n${bPar.stdout}`);
      const parPub = JSON.parse(readFileSync(join(parSib, "SmDemo.mjs.map"), "utf8")) as { sources: string[] };
      const parInt = JSON.parse(readFileSync(join(parSib, "_internal/SmDemo.mjs.map"), "utf8")) as { sources: string[] };
      check(parPub.sources[0] === "../par_proj/src/SmDemo.tt" && existsSync(join(parSib, parPub.sources[0]!)), `§1 parent-rel public map expected '../par_proj/src/SmDemo.tt', got '${parPub.sources[0]}'`);
      check(parInt.sources[0] === "../../par_proj/src/SmDemo.tt" && existsSync(join(parSib, "_internal", parInt.sources[0]!)), `§1 parent-rel internal map expected '../../par_proj/src/SmDemo.tt', got '${parInt.sources[0]}'`);

      // Commit 151: POSIX `a\b` sourcemap URL-encodes `\` as `%5C` so `node --enable-source-maps` resolves real `a\b/src/SmDemo.tt`!
      const bsSmDir = join(tmp, "a\\b");
      const bsSmOut = join(tmp, "bs_sm_out");
      writeProjFile(bsSmDir, "src/SmDemo.tt", ttSrc);
      check(runBin(bin, ["build", "--js", "--sourcemap", bsSmDir, "--out", bsSmOut]).status === 0, `§1 a\\b build failed`);
      const bsPub = JSON.parse(readFileSync(join(bsSmOut, "SmDemo.mjs.map"), "utf8")) as { sources: string[] };
      const bsInt = JSON.parse(readFileSync(join(bsSmOut, "_internal/SmDemo.mjs.map"), "utf8")) as { sources: string[] };
      check(bsPub.sources[0]!.includes("a%5Cb"), `§1 a\\b public map must URL-encode '\\' as %5C: ${bsPub.sources[0]}`);
      check(bsInt.sources[0]!.includes("a%5Cb"), `§1 a\\b internal map must URL-encode '\\' as %5C: ${bsInt.sources[0]}`);
      if (runtimeFlag === "node") {
        const bsDrv = join(tmp, "bs_sm_run.mjs");
        writeFileSync(bsDrv, `import { pathToFileURL } from "node:url";\nconst m = await import(pathToFileURL(${JSON.stringify(join(bsSmOut, "_internal/SmDemo.mjs"))}).href);\ntry { m._fn$SmDemo$boom$raw(10, 0); } catch (e) { console.log(e.stack || String(e)); }\n`, "utf8");
        const bsRun = spawnSync(process.execPath, ["--enable-source-maps", bsDrv], { encoding: "utf8" });
        check(bsRun.status === 0 && (bsRun.stdout.includes("a\\b/src/SmDemo.tt") || bsRun.stdout.includes("a%5Cb/src/SmDemo.tt")), `§1 node --enable-source-maps a\\b trace mismatch:\n${bsRun.stdout}`);
      }
      // Commit 152: full URL percent-encoding for `%`, space, `#` (`p%5Cq`, `sp ace#x`)
      for (const [dName, expectEnc] of [["p%5Cq", "p%255Cq"], ["sp ace#x", "sp%20ace%23x"]] as const) {
        const uDir = join(tmp, dName);
        const uOut = join(tmp, `u_out_${expectEnc.replace(/%/g, "_")}`);
        writeProjFile(uDir, "src/SmDemo.tt", ttSrc);
        check(runBin(bin, ["build", "--js", "--sourcemap", uDir, "--out", uOut]).status === 0, `§1 url-enc build failed for '${dName}'`);
        const uMap = JSON.parse(readFileSync(join(uOut, "_internal/SmDemo.mjs.map"), "utf8")) as { sources: string[] };
        check(uMap.sources[0]!.includes(expectEnc), `§1 '${dName}' map expected '${expectEnc}', got '${uMap.sources[0]}'`);
      }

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
        `module Billing.Math\nrealm shared\npub export fn add(a: Int, b: Int) -> Int = a + b\n`,
      );
      writeProjFile(
        proj,
        "src/Billing/Helper.tt",
        `module Billing.Helper\nrealm shared\npub fn twice(x: Int) -> Int = x + x\n`,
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

      // Partial incremental rebuild MUST preserve ALL modules & custom pkg name in package.json!
      writeProjFile(
        proj,
        "src/Billing/Math.tt",
        `module Billing.Math\nrealm shared\npub export fn add(a: Int, b: Int) -> Int = a + b + 0\n`,
      );
      const rInc = runBin(bin, ["build", "--js", proj, "--out", out]);
      check(rInc.status === 0, `§2 incremental rebuild failed: ${rInc.stderr}`);
      const pjInc = JSON.parse(readFileSync(pjPath, "utf8")) as { name: string; exports: Record<string, unknown> };
      check(pjInc.name === "acme-billing", `§2 incremental package.json lost custom name: ${pjInc.name}`);
      check("./Billing.Math" in pjInc.exports && "./Billing.Helper" in pjInc.exports, `§2 incremental package.json dropped unchanged module: ${JSON.stringify(Object.keys(pjInc.exports))}`);

      console.log(`  [§2] Realm-partitioned package.json exports (public OK, _internal blocked): OK`);
    }

    // =========================================================================
    // §3 Live `tautc lsp` JSON-RPC 2.0 Integration Suite
    // =========================================================================
    {
      const tmp = mkTmp("taut_p5a_s3_");
      const proj = join(tmp, "lsp_proj");
      const utilSrc = `module LspUtil\nrealm shared\npub export fn inc(x: Int) -> Int\n  requires x >= 0 && x <= 100\n= x + 1\n`;
      const mainBad = `module LspMain\nrealm shared\nimport LspUtil\npub export fn run(a: Int) -> Int = "bad"\n`;
      const mainGood = `module LspMain\nrealm shared\nimport LspUtil\n\npub export fn run(a: Int) -> Int\n  requires a >= 0 && a <= 50\n= LspUtil.inc(x: a)\n`;
      writeProjFile(proj, "taut.toml", `[package]\nname = "lsp"\n`);
      writeProjFile(proj, "src/LspUtil.tt", utilSrc);
      writeProjFile(proj, "src/LspMain.tt", mainGood);

      const rootUri = pathToFileURL(proj).href;
      const mainUri = pathToFileURL(join(proj, "src/LspMain.tt")).href;
      const utilUri = pathToFileURL(join(proj, "src/LspUtil.tt")).href;
      // `tautc lsp` accepts `--stdio` and rejects unknown flags with exit 2
      check(runBin(bin, ["lsp", "--bogus"]).status === 2, `§3 lsp --bogus must exit 2`);
      const lsp = new LspClient(bin, ["--stdio"]);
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

        // hover on `LspUtil.inc` -> signature, unchecked until the live proof lands, then its verdict
        const early = await lsp.request("textDocument/hover", { textDocument: { uri: mainUri }, position: { line: 6, character: 10 } });
        check(!String(early.result?.contents?.value ?? "").includes("Proved"), `§3 hover claims a proof before it ran: ${JSON.stringify(early)}`);
        await lsp.proofDone();
        const hov = await lsp.request("textDocument/hover", {
          textDocument: { uri: mainUri },
          position: { line: 6, character: 10 },
        });
        const hovText = String(hov.result?.contents?.value ?? "");
        check(hovText.includes("inc") && hovText.includes("Proved"), `§3 hover missing signature/Proved badge: ${JSON.stringify(hov)}`);

        // definition on `LspUtil.inc` -> jumps to LspUtil.tt!
        const def = await lsp.request("textDocument/definition", {
          textDocument: { uri: mainUri },
          position: { line: 6, character: 10 },
        });
        check(def.result?.uri === utilUri || (Array.isArray(def.result) && def.result[0]?.uri === utilUri), `§3 definition did not jump to LspUtil.tt: ${JSON.stringify(def)}`);

        // documentSymbol
        const syms = await lsp.request("textDocument/documentSymbol", { textDocument: { uri: mainUri } });
        check(Array.isArray(syms.result) && syms.result.some((s: any) => s.name === "run"), `§3 documentSymbol missing 'run': ${JSON.stringify(syms)}`);

        // completion (dot-trigger on `Array.` and user `LspUtil.` and bare)
        const unfmt = `module LspMain\nrealm shared\nimport LspUtil\npub export fn run(a: Int) -> Int\n  requires a >= 0 && a <= 50\n=   LspUtil.inc(x:   a)\n`;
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
        check(Array.isArray(cl.result) && cl.result.length >= 1 && JSON.stringify(cl.result).includes("Stale"), `§3 codeLens on an edited buffer must be stale: ${JSON.stringify(cl)}`);

        // Dot completion on `LspUtil.`
        const dotSrc = `module LspMain\nrealm shared\nimport LspUtil\npub export fn run(a: Int) -> Int = LspUtil.\n`;
        lsp.notify("textDocument/didChange", {
          textDocument: { uri: mainUri, version: 4 },
          contentChanges: [{ text: dotSrc }],
        });
        await lsp.waitForNotification("textDocument/publishDiagnostics");
        const compMod = await lsp.request("textDocument/completion", {
          textDocument: { uri: mainUri },
          position: { line: 3, character: 44 },
        });
        const modLabels = (compMod.result?.items ?? compMod.result ?? []).map((x: any) => x.label);
        check(modLabels.includes("inc"), `§3 dot completion on LspUtil. missing 'inc': ${JSON.stringify(modLabels)}`);

        // Dot completion on `Array.`
        const arrSrc = `module LspMain\nrealm shared\nimport Core.Array\npub export fn run(xs: Array(Int)) -> Int = Array.\n`;
        lsp.notify("textDocument/didChange", {
          textDocument: { uri: mainUri, version: 5 },
          contentChanges: [{ text: arrSrc }],
        });
        await lsp.waitForNotification("textDocument/publishDiagnostics");
        const compArr = await lsp.request("textDocument/completion", {
          textDocument: { uri: mainUri },
          position: { line: 3, character: 49 },
        });
        const arrLabels = (compArr.result?.items ?? compArr.result ?? []).map((x: any) => x.label);
        check(arrLabels.includes("map") && arrLabels.includes("fold"), `§3 dot completion on Array. missing map/fold: ${JSON.stringify(arrLabels)}`);

        // comment-preserving LSP formatting
        const commentUnfmt = `-- Preserve this note\nmodule LspMain\nrealm shared\nimport LspUtil\npub export fn run(a: Int) -> Int\n  requires a >= 0 && a <= 50\n=   LspUtil.inc(x:   a)\n`;
        lsp.notify("textDocument/didChange", {
          textDocument: { uri: mainUri, version: 6 },
          contentChanges: [{ text: commentUnfmt }],
        });
        await lsp.waitForNotification("textDocument/publishDiagnostics");
        const fmtC = await lsp.request("textDocument/formatting", {
          textDocument: { uri: mainUri },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(fmtC.result) && String(fmtC.result[0]?.newText ?? "").includes("-- Preserve this note"), `§3 LSP formatting must preserve '--' comments: ${JSON.stringify(fmtC)}`);

        // An unsaved edit invalidates the previous evidence at once
        const staleSrc = `module LspUtil\nrealm shared\npub export fn inc(x: Int) -> Int\n  requires x >= 0 && x <= 100\n= x + 2\n`;
        lsp.notify("textDocument/didOpen", {
          textDocument: { uri: utilUri, languageId: "taut", version: 1, text: staleSrc },
        });
        await lsp.waitForNotification("textDocument/publishDiagnostics");
        const staleHov = await lsp.request("textDocument/hover", {
          textDocument: { uri: utilUri },
          position: { line: 2, character: 15 },
        });
        check(String(staleHov.result?.contents?.value ?? "").includes("Stale"), `§3 modified buffer hover must report Stale, got: ${JSON.stringify(staleHov)}`);

        // UTF-16 `position.character` indexing (`"🚀é"` before `LspUtil.inc`)
        const u16Src = `module LspMain\nrealm shared\nimport LspUtil\npub export fn run(a: Int) -> Int\n  requires a >= 0 && a <= 50\n= if "🚀é" == "" { 0 } else { LspUtil.inc(x: a) }\n`;
        lsp.notify("textDocument/didChange", {
          textDocument: { uri: mainUri, version: 7 },
          contentChanges: [{ text: u16Src }],
        });
        await lsp.waitForNotification("textDocument/publishDiagnostics");
        const u16Prefix = `= if "🚀é" == "" { 0 } else { LspUtil.`;
        const u16Hov = await lsp.request("textDocument/hover", {
          textDocument: { uri: mainUri },
          position: { line: 5, character: u16Prefix.length + 1 },
        });
        check(String(u16Hov.result?.contents?.value ?? "").includes("inc"), `§3 UTF-16 hover on LspUtil.inc failed: ${JSON.stringify(u16Hov)}`);

        // Shipped Phase 6B `Array` builtins appear in completions; nonexistent `is_empty` must not leak
        check(arrLabels.includes("filter") && arrLabels.includes("any") && !arrLabels.includes("is_empty"), `§3 Array completion mismatch (expected filter/any, no is_empty): ${JSON.stringify(arrLabels)}`);

        // Recovery past invalid `Content-Length: abc` frame
        lsp.writeBytes(Buffer.from(`Content-Length: abc\r\n\r\n{"junk":1}`, "utf8"));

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
      console.log(`  [§3] Live tautc lsp JSON-RPC 2.0 (9/9 capabilities + live evidence + -32601 + exit 0): OK`);

      // Commit 148: Transitive staleness (A -> B), `src_dir = "lib"`, and inline `#` comment in `cache_dir`
      const tProj = join(tmp, "lsp_trans_proj");
      writeProjFile(tProj, "taut.toml", `[package]\nname = "lsp-trans"\n[build]\nsrc_dir = "lib"\ncache_dir = "evidence" # inline comment\n`);
      const aV1 = `module A\nrealm shared\npub fn one() -> Int\n= 1\n\nsummary rule "one" for one {\n  result == 1\n}\n`;
      const aV2 = `module A\nrealm shared\npub fn one() -> Int\n= 2\n\nsummary rule "one" for one {\n  result == 2\n}\n`;
      const bSrc = `module B\nrealm shared\nimport A\npub fn also_one() -> Int\n= A.one()\n\nsummary rule "also one" for also_one {\n  result == 1\n}\n`;
      writeProjFile(tProj, "lib/A.tt", aV1);
      writeProjFile(tProj, "lib/B.tt", bSrc);
      const tvr = runBin(bin, ["verify", tProj]);
      check(tvr.status === 0 && existsSync(join(tProj, "evidence")), `§3 transitive verify w/ custom evidence cache failed: ${tvr.stderr}\n${tvr.stdout}`);
      const tLsp = new LspClient(bin, ["--stdio"]);
      try {
        await tLsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(tProj).href, capabilities: {} });
        tLsp.notify("initialized", {});
        const aUri = pathToFileURL(join(tProj, "lib/A.tt")).href;
        const bUri = pathToFileURL(join(tProj, "lib/B.tt")).href;
        tLsp.notify("textDocument/didOpen", { textDocument: { uri: bUri, languageId: "taut", version: 1, text: bSrc } });
        const bDiag = await tLsp.waitForNotification("textDocument/publishDiagnostics");
        check(bDiag.params?.diagnostics?.length === 0, `§3 lib/B.tt expected 0 diagnostics w/ src_dir='lib': ${JSON.stringify(bDiag)}`);
        await tLsp.proofDone();
        const bHov1 = await tLsp.request("textDocument/hover", { textDocument: { uri: bUri }, position: { line: 3, character: 9 } });
        check(String(bHov1.result?.contents?.value ?? "").includes("Proved"), `§3 lib/B.tt hover must report the live proof: ${JSON.stringify(bHov1)}`);
        // Unsaved didChange on A.tt MUST make B.also_one stale immediately
        tLsp.notify("textDocument/didOpen", { textDocument: { uri: aUri, languageId: "taut", version: 1, text: aV2 } });
        await tLsp.waitForNotification("textDocument/publishDiagnostics");
        const bHov2 = await tLsp.request("textDocument/hover", { textDocument: { uri: bUri }, position: { line: 3, character: 9 } });
        check(String(bHov2.result?.contents?.value ?? "").includes("Stale"), `§3 editing dependency A via didChange MUST mark B.also_one Stale, got: ${JSON.stringify(bHov2)}`);
        // The new A breaks B's own rule: the lens must show the refutation, not the earlier proof.
        await tLsp.proofDone();
        const bLens = await tLsp.request("textDocument/codeLens", { textDocument: { uri: bUri } });
        check(bLens.result.some((l: any) => l.command.title === "Refuted"), `§3 B's rule must be Refuted by the edited A: ${JSON.stringify(bLens)}`);
        await tLsp.request("shutdown", null);
        tLsp.notify("exit", null);
        await tLsp.waitForExit();
      } finally {
        tLsp.kill();
      }
      console.log(`  [§3b] LSP transitive staleness + src_dir='lib' + inline '#' cache_dir comment: OK`);

      // Commit 149: a build is not evidence. Before the live proof the badge is `"Unchecked"` (not `"Stale"`)
      const uProj = join(tmp, "lsp_uncheck");
      const uSrc = `module U\nrealm shared\npub fn f(x: Int) -> Int\n  requires x >= 0\n= x + 1\n`;
      writeProjFile(uProj, "src/U.tt", uSrc);
      check(runBin(bin, ["build", "--js", "--no-verified", uProj, "--out", join(uProj, "dist")]).status === 0, `§3c build --no-verified failed`);
      const uLsp = new LspClient(bin, ["--stdio"]);
      try {
        await uLsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(uProj).href, capabilities: {} });
        uLsp.notify("initialized", {});
        const uUri = pathToFileURL(join(uProj, "src/U.tt")).href;
        uLsp.notify("textDocument/didOpen", { textDocument: { uri: uUri, languageId: "taut", version: 1, text: uSrc } });
        await uLsp.waitForNotification("textDocument/publishDiagnostics");
        const uHov = await uLsp.request("textDocument/hover", { textDocument: { uri: uUri }, position: { line: 2, character: 8 } });
        const uTxt = String(uHov.result?.contents?.value ?? "");
        check(uTxt.includes("Unchecked") && !uTxt.includes("Stale"), `§3c a plain build must show Unchecked (not Stale), got: ${JSON.stringify(uHov)}`);
        await uLsp.request("shutdown", null);
        uLsp.notify("exit", null);
        await uLsp.waitForExit();
      } finally {
        uLsp.kill();
      }
      console.log(`  [§3c] LSP build without proof -> Unchecked: OK`);

      // Commit 150: LSP `src_dir = "."` root-level `Demo.tt` importing `Dep.tt` + quoted `cache_dir = "proof "` preserved!
      const dotLspDir = join(tmp, "lsp_dot_src");
      writeProjFile(dotLspDir, "taut.toml", `[package]\nname = "lsp-dot"\n[build]\nsrc_dir = "."\ncache_dir = "proof "\n`);
      const depSrc = `module Dep\nrealm shared\npub fn helper() -> Int\n= 7\n\nsummary rule "helper" for helper {\n  result == 7\n}\n`;
      const demoSrc = `module Demo\nrealm shared\nimport Dep\npub fn run() -> Int\n= Dep.helper()\n\nsummary rule "run" for run {\n  result == 7\n}\n`;
      writeProjFile(dotLspDir, "Dep.tt", depSrc);
      writeProjFile(dotLspDir, "Demo.tt", demoSrc);
      check(runBin(bin, ["verify", dotLspDir]).status === 0 && existsSync(join(dotLspDir, "proof ")), `§3d verify w/ src_dir='.' & cache_dir='proof ' failed`);
      const dLsp = new LspClient(bin, ["--stdio"]);
      try {
        await dLsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(dotLspDir).href, capabilities: {} });
        dLsp.notify("initialized", {});
        const demoUri = pathToFileURL(join(dotLspDir, "Demo.tt")).href;
        dLsp.notify("textDocument/didOpen", { textDocument: { uri: demoUri, languageId: "taut", version: 1, text: demoSrc } });
        const dDiag = await dLsp.waitForNotification("textDocument/publishDiagnostics");
        check(dDiag.params?.diagnostics?.length === 0, `§3d src_dir='.' Demo.tt expected 0 diagnostics: ${JSON.stringify(dDiag)}`);
        await dLsp.proofDone();
        const dHov = await dLsp.request("textDocument/hover", { textDocument: { uri: demoUri }, position: { line: 3, character: 9 } });
        check(String(dHov.result?.contents?.value ?? "").includes("Proved"), `§3d src_dir='.' + cache_dir='proof ' hover must report Proved: ${JSON.stringify(dHov)}`);
        await dLsp.request("shutdown", null);
        dLsp.notify("exit", null);
        await dLsp.waitForExit();
      } finally {
        dLsp.kill();
      }
      console.log(`  [§3d] LSP src_dir='.' + cache_dir='proof ': OK`);

      // Commit 151: LSP escaped TOML `cache_dir = "c\\d"` reports `Proved safe`
      const escLspDir = join(tmp, "lsp_esc_cache");
      writeProjFile(escLspDir, "taut.toml", `[package]\nname = "lsp-esc"\n[build]\ncache_dir = "c\\\\d"\n`);
      const escSrc = `module Esc\nrealm shared\npub fn one() -> Int\n= 1\n\nsummary rule "one" for one {\n  result == 1\n}\n`;
      writeProjFile(escLspDir, "src/Esc.tt", escSrc);
      check(runBin(bin, ["verify", escLspDir]).status === 0 && existsSync(join(escLspDir, "c\\d")), `§3e verify w/ cache_dir='c\\\\d' failed`);
      const eLsp = new LspClient(bin, ["--stdio"]);
      try {
        await eLsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(escLspDir).href, capabilities: {} });
        eLsp.notify("initialized", {});
        const eUri = pathToFileURL(join(escLspDir, "src/Esc.tt")).href;
        eLsp.notify("textDocument/didOpen", { textDocument: { uri: eUri, languageId: "taut", version: 1, text: escSrc } });
        await eLsp.waitForNotification("textDocument/publishDiagnostics");
        await eLsp.proofDone();
        const eHov = await eLsp.request("textDocument/hover", { textDocument: { uri: eUri }, position: { line: 2, character: 8 } });
        check(String(eHov.result?.contents?.value ?? "").includes("Proved safe"), `§3e escaped cache_dir='c\\\\d' hover must report Proved safe: ${JSON.stringify(eHov)}`);
        await eLsp.request("shutdown", null);
        eLsp.notify("exit", null);
        await eLsp.waitForExit();
      } finally {
        eLsp.kill();
      }
      console.log(`  [§3e] LSP escaped TOML cache_dir='c\\\\d': OK`);
    }

    // =========================================================================
    // §4 `tautc init` (3 templates), `taut.toml`, File-Mode `fmt`, `--version`
    // =========================================================================
    {
      const tmp = mkTmp("taut_p5a_s4_");
      const ver = runBin(bin, ["--version"]);
      check(ver.status === 0 && ver.stdout.trim() === "tautc 1.0.0", `§4 --version expected 'tautc 1.0.0', got '${ver.stdout.trim()}'`);
      const hlp = runBin(bin, ["--help", "--all"]);
      const bHlp = runBin(bin, ["build", "--help"]);
      check(hlp.status === 0 && hlp.stdout.includes("init") && hlp.stdout.includes("lsp") && bHlp.status === 0 && bHlp.stdout.includes("--sourcemap") && bHlp.stdout.includes("--emit-pkg-json"), `§4 --help missing v1.0 commands`);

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

      check(readFileSync(join(qDir, "taut.toml"), "utf8").includes('edition = "2026"') && readFileSync(join(qDir, "src/App/Search.tt"), "utf8").includes("rule \""), "§4 default must use rules");
      for (const args of [["fmt", "--check", "."], ["check"], ["test"], ["lock"], ["verify", "--ci"], ["build", "--js", "--verified"]]) {
        const r = runBin(bin, args, { cwd: qDir });
        check(r.status === 0, `§4 default ${args.join(" ")} failed: ${r.stdout} ${r.stderr}`);
      }
      check(existsSync(join(qDir, "dist/App.Search.mjs")), "§4 default build must emit the midpoint example");

      // Template: core
      const coreDir = join(tmp, "core-app");
      check(runBin(bin, ["init", coreDir, "--template", "core"]).status === 0, `§4 init core failed`);
      // Non-clobber without --force (including when only .gitignore or .tt exists!)
      check(runBin(bin, ["init", coreDir, "--template", "core"]).status === 1, `§4 init core must refuse to clobber without --force`);
      const preflightDir = join(tmp, "preflight-app");
      writeProjFile(preflightDir, ".gitignore", "# keep\n");
      check(runBin(bin, ["init", preflightDir, "--template", "core"]).status === 1, `§4 init must refuse to clobber existing .gitignore`);
      check(!existsSync(join(preflightDir, "taut.toml")), `§4 init preflight failure must not create taut.toml`);
      check(runBin(bin, ["init", coreDir, "--template", "core", "--force"]).status === 0, `§4 init core --force failed`);
      // Implicit `.` project root via taut.toml
      check(runBin(bin, ["fmt", "--check", "src"], { cwd: coreDir }).status === 0, `§4 core template must be fmt --check clean`);
      check(runBin(bin, ["check"], { cwd: coreDir }).status === 0, `§4 core tautc check (implicit taut.toml) failed`);
      check(runBin(bin, ["verify"], { cwd: coreDir }).status === 0, `§4 core tautc verify (implicit taut.toml) failed`);
      check(runBin(bin, ["test"], { cwd: coreDir }).status === 0, `§4 core tautc test (implicit taut.toml) failed`);
      check(runBin(bin, ["build", "--js"], { cwd: coreDir }).status === 0, `§4 core tautc build --js (implicit taut.toml) failed`);
      check(existsSync(join(coreDir, "dist/package.json")), `§4 core dist/package.json missing`);
      check(existsSync(join(coreDir, "dist/App.Ledger.mjs.map")), `§4 core dist/App.Ledger.mjs.map missing`);
      // CLI flag `--no-sourcemap` overrides taut.toml `sourcemap = true`
      check(runBin(bin, ["build", "--js", "--no-sourcemap"], { cwd: coreDir }).status === 0, `§4 CLI --no-sourcemap override failed`);
      check(!existsSync(join(coreDir, "dist/App.Ledger.mjs.map")), `§4 CLI --no-sourcemap must override taut.toml sourcemap=true`);
      // Proof verdicts never remove guards, so the old erasure flag is gone. `--no-*` flags override taut.toml
      check(runBin(bin, ["build", "--js", "--erase-proved-checks"], { cwd: coreDir }).status === 2, `§4 --erase-proved-checks must be rejected`);
      check(runBin(bin, ["lock"], { cwd: coreDir }).status === 0, `§4 core tautc lock failed`);
      check(runBin(bin, ["build", "--js", "--verified"], { cwd: coreDir }).status === 0, `§4 core tautc build --verified failed`);
      check(runBin(bin, ["build", "--js", "--no-opt", "--no-verified", "--no-emit-pkg-json"], { cwd: coreDir }).status === 0, `§4 --no-* manifest override flags failed`);
      // `tautc cache clean` uses `[build].cache_dir`
      check(existsSync(join(coreDir, ".taut-cache")), `§4 expected core .taut-cache before clean`);
      check(runBin(bin, ["cache", "clean"], { cwd: coreDir }).status === 0 && !existsSync(join(coreDir, ".taut-cache")), `§4 tautc cache clean must honor taut.toml cache_dir`);
      // Breaking the claim in the `core` quickstart MUST fail ordinary `tautc test`!
      const brokenCoreDir = join(tmp, "core-broken");
      check(runBin(bin, ["init", brokenCoreDir, "--template", "core"]).status === 0, `§4 init broken core failed`);
      const ledgerPath = join(brokenCoreDir, "src/App/Ledger.tt");
      writeFileSync(ledgerPath, readFileSync(ledgerPath, "utf8").replace("== from + to,", "== from + to + 1,"), "utf8");
      const brokenTest = runBin(bin, ["test", "--json"], { cwd: brokenCoreDir });
      check(brokenTest.status === 1, `§4 broken core tautc test must exit 1, got ${brokenTest.status}: ${brokenTest.stdout}`);
      const brokenRules = JSON.parse(brokenTest.stdout).rules as Array<{ status: string }>;
      check(brokenRules.length === 1 && brokenRules[0]!.status === "Refuted", `§4 broken core rule must be Refuted, got ${brokenTest.stdout}`);

      // Template: async
      const asyncDir = join(tmp, "async-app");
      check(runBin(bin, ["init", asyncDir, "--template", "async"]).status === 0, `§4 init async failed`);
      check(runBin(bin, ["fmt", "--check", join(asyncDir, "src")]).status === 0, `§4 async template must be fmt --check clean`);
      const ac = runBin(bin, ["check", asyncDir]);
      check(ac.status === 0, `§4 async check failed: ${ac.stderr}\n${ac.stdout}`);
      const at = runBin(bin, ["test", "--sim", asyncDir]);
      check(at.status === 0, `§4 async test --sim failed: ${at.stderr}\n${at.stdout}`);
      check(runBin(bin, ["build", "--js", asyncDir, "--out", join(asyncDir, "dist")]).status === 0, `§4 async build failed`);

      // Template: ui (+ fmt --write on multiline tuple still passes tautc check & exports ./_taut_ui!)
      const uiDir = join(tmp, "ui-app");
      check(runBin(bin, ["init", uiDir, "--template", "ui"]).status === 0, `§4 init ui failed`);
      check(runBin(bin, ["fmt", "--check", join(uiDir, "src")]).status === 0, `§4 ui template must be fmt --check clean`);
      const uc = runBin(bin, ["check", uiDir]);
      check(uc.status === 0, `§4 ui check failed: ${uc.stderr}\n${uc.stdout}`);
      const uv = runBin(bin, ["verify", uiDir]);
      check(uv.status === 0, `§4 ui verify failed: ${uv.stderr}\n${uv.stdout}`);
      check(runBin(bin, ["audit", "--witnesses", uiDir]).status === 0, `§4 ui audit --witnesses failed`);
      check(runBin(bin, ["build", "--js", uiDir, "--out", join(uiDir, "dist")]).status === 0, `§4 ui build failed`);
      const uiPj = JSON.parse(readFileSync(join(uiDir, "dist/package.json"), "utf8")) as { exports: Record<string, unknown> };
      check("./_taut_ui" in uiPj.exports, `§4 ui dist/package.json must export ./_taut_ui: ${JSON.stringify(Object.keys(uiPj.exports))}`);
      check(runBin(bin, ["fmt", "--write", join(uiDir, "src")]).status === 0, `§4 fmt --write on ui src failed`);
      check(runBin(bin, ["check", uiDir]).status === 0, `§4 ui check must pass after fmt --write`);
      // Commit 148: `tautc test` on UI template with pure `test` block MUST emit `_taut_ui.mjs` and pass on Bun & Node!
      const uiCounterPath = join(uiDir, "src/App/Counter.tt");
      writeFileSync(uiCounterPath, readFileSync(uiCounterPath, "utf8") + `\ntest "smoke" = { true }\n`, "utf8");
      const uiTest = runBin(bin, ["test", "--runtime", runtimeFlag, "--no-cache", "--json", uiDir]);
      check(uiTest.status === 0, `§4 ui tautc test (${runtimeFlag}) failed: ${uiTest.stderr}\n${uiTest.stdout}`);
      const uiTestJson = scenarioReport(uiTest.stdout);
      check(uiTestJson.total === 1 && uiTestJson.passed === 1 && uiTestJson.failed === 0, `§4 ui tautc test unexpected JSON: ${uiTest.stdout}`);

      // Custom `src_dir = "lib"` end-to-end across check/verify/test/build/lock/run/query/mutate-spec/audit --diff
      const libDir = join(tmp, "custom-src");
      writeProjFile(libDir, "taut.toml", `[package]\nname = "lib-app"\n[build]\nsrc_dir = "lib"\ncache_dir = ".custom-cache"\n[verification]\nrlimit = 1000000\n`);
      writeProjFile(libDir, "lib/Demo.tt", `module Demo\nrealm shared\npub export fn inc(x: Int) -> Int\n  requires x >= 0 && x <= 10\n= x + 1\ntest "inc ok" = inc(x: 1) == 2\n\nsummary rule "inc" for inc {\n  result == x + 1\n}\n`);
      check(runBin(bin, ["check", libDir]).status === 0, `§4 src_dir=lib check failed`);
      check(runBin(bin, ["verify", libDir]).status === 0, `§4 src_dir=lib verify failed`);
      check(runBin(bin, ["test", libDir]).status === 0, `§4 src_dir=lib test failed`);
      check(runBin(bin, ["build", "--js", libDir, "--out", join(libDir, "out")]).status === 0, `§4 src_dir=lib build failed`);
      check(existsSync(join(libDir, "out/Demo.mjs.map")), `§4 minimal taut.toml must keep sourcemaps ON by default`);
      const runLib = runBin(bin, ["run", libDir, "--fn", "Demo.inc", "--args", '[{"k":"Int","v":"3"}]']);
      check(runLib.status === 0 && runLib.stdout.includes('"v":"4"'), `§4 src_dir=lib run expected v=4: ${runLib.stdout}\n${runLib.stderr}`);
      const qLib = runBin(bin, ["query", "inc", "--json", libDir]);
      check(qLib.status === 0 && qLib.stdout.includes("Demo.inc"), `§4 src_dir=lib query failed: ${qLib.stdout}\n${qLib.stderr}`);
      const audPlain = runBin(bin, ["audit", "--diff", libDir, "--json", libDir]);
      check(audPlain.status === 0 && !audPlain.stdout.includes("added"), `§4 src_dir=lib audit --diff failed: ${audPlain.stdout}\n${audPlain.stderr}`);
      const audZ3 = runBin(bin, ["audit", "--diff", libDir, libDir]);
      check(audZ3.status === 0 && audZ3.stdout.includes("PolicyUnchanged"), `§4 src_dir=lib audit --diff failed: ${audZ3.stdout}\n${audZ3.stderr}`);
      check(runBin(bin, ["mutate-spec", "--max-mutants", "2", libDir]).status === 0, `§4 src_dir=lib mutate-spec failed`);
      // `tautc cache clean` safety guard: MUST refuse `cache_dir = "src"` and `.` without deleting user source!
      const unsafeDir = join(tmp, "unsafe-clean");
      writeProjFile(unsafeDir, "taut.toml", `[package]\nname = "unsafe"\n[build]\ncache_dir = "src"\n`);
      writeProjFile(unsafeDir, "src/Keep.tt", `module Keep\nrealm shared\npub fn k() -> Int = 1\n`);
      check(runBin(bin, ["cache", "clean"], { cwd: unsafeDir }).status === 1 && existsSync(join(unsafeDir, "src/Keep.tt")), `§4 cache clean must refuse cache_dir='src' and preserve src/Keep.tt`);
      check(runBin(bin, ["cache", "clean", "."], { cwd: unsafeDir }).status === 1 && existsSync(join(unsafeDir, "src/Keep.tt")), `§4 cache clean '.' must exit 1 and preserve files`);
      check(runBin(bin, ["cache", "clean", "src"], { cwd: unsafeDir }).status === 1 && existsSync(join(unsafeDir, "src/Keep.tt")), `§4 cache clean 'src' must exit 1 and preserve files`);
      check(runBin(bin, ["cache", "clean", unsafeDir], { cwd: tmp }).status === 1 && existsSync(join(unsafeDir, "src/Keep.tt")), `§4 cache clean <proj-root> must exit 1 and preserve project`);
      // Commit 149: exact path identity (`'assets '` never trimmed to `'assets'`), `.//tmp/...` & `.git` refused, `src_dir = "."` works!
      const spaceBase = join(tmp, "space-clean");
      writeProjFile(spaceBase, "assets/keep.txt", "safe");
      mkdirSync(join(spaceBase, "assets "), { recursive: true });
      check(runBin(bin, ["cache", "clean", "assets "], { cwd: spaceBase }).status === 0, `§4 cache clean 'assets ' failed`);
      check(existsSync(join(spaceBase, "assets/keep.txt")), `§4 cache clean 'assets ' MUST preserve 'assets/keep.txt'!`);
      check(!existsSync(join(spaceBase, "assets ")), `§4 cache clean 'assets ' should remove 'assets '`);
      mkdirSync(join(spaceBase, ".git"), { recursive: true });
      check(runBin(bin, ["cache", "clean", ".git"], { cwd: spaceBase }).status === 1 && existsSync(join(spaceBase, ".git")), `§4 cache clean .git must exit 1`);
      check(runBin(bin, ["cache", "clean", ".GIT"], { cwd: spaceBase }).status === 1, `§4 cache clean .GIT must exit 1`);
      check(runBin(bin, ["cache", "clean", ".git/objects"], { cwd: spaceBase }).status === 1, `§4 cache clean .git/objects must exit 1`);
      check(runBin(bin, ["cache", "clean", ".git/refs/heads"], { cwd: spaceBase }).status === 1, `§4 cache clean .git/refs/heads must exit 1`);
      check(runBin(bin, ["cache", "clean", "/."], { cwd: spaceBase }).status === 1, `§4 cache clean /. must exit 1`);
      check(runBin(bin, ["cache", "clean", "/tmp/."], { cwd: spaceBase }).status === 1, `§4 cache clean /tmp/. must exit 1`);
      check(runBin(bin, ["cache", "clean", "//tmp"], { cwd: spaceBase }).status === 1, `§4 cache clean //tmp must exit 1`);
      check(runBin(bin, ["cache", "clean", "/private/tmp"], { cwd: spaceBase }).status === 1, `§4 cache clean /private/tmp must exit 1`);
      check(runBin(bin, ["cache", "clean", "/private/etc"], { cwd: spaceBase }).status === 1, `§4 cache clean /private/etc must exit 1`);
      check(runBin(bin, ["cache", "clean", "/TMP"], { cwd: spaceBase }).status === 1, `§4 cache clean /TMP must exit 1`);
      check(runBin(bin, ["cache", "clean", "/ETC"], { cwd: spaceBase }).status === 1, `§4 cache clean /ETC must exit 1`);
      check(runBin(bin, ["cache", "clean", "/users"], { cwd: spaceBase }).status === 1, `§4 cache clean /users must exit 1`);
      check(runBin(bin, ["cache", "clean", "/PRIVATE/TMP"], { cwd: spaceBase }).status === 1, `§4 cache clean /PRIVATE/TMP must exit 1`);
      check(runBin(bin, ["cache", "clean", ".//tmp/nonexistent-victim"], { cwd: spaceBase }).status === 1, `§4 cache clean .//tmp/... must exit 1`);
      // Commit 150: POSIX backslash path identity (`cache_dir = "assets\\"` removes ONLY `assets\`, preserves `assets/keep.txt`!)
      const bsProj = join(tmp, "bs-clean");
      writeProjFile(bsProj, "taut.toml", `[package]\nname = "bs-clean"\n[build]\ncache_dir = "assets\\\\"\n`);
      writeProjFile(bsProj, "assets/keep.txt", "safe");
      mkdirSync(join(bsProj, "assets\\"), { recursive: true });
      check(runBin(bin, ["cache", "clean"], { cwd: bsProj }).status === 0, `§4 cache clean 'assets\\\\' failed`);
      check(existsSync(join(bsProj, "assets/keep.txt")), `§4 cache clean 'assets\\\\' MUST preserve 'assets/keep.txt'!`);
      check(!existsSync(join(bsProj, "assets\\")), `§4 cache clean 'assets\\\\' should remove 'assets\\'`);
      // Manifest rejecting `.git/objects`
      const gitManDir = join(tmp, "git-man");
      writeProjFile(gitManDir, "taut.toml", `[package]\nname = "gm"\n[build]\ncache_dir = ".git/objects"\n`);
      check(runBin(bin, ["check", gitManDir]).status === 1, `§4 manifest cache_dir='.git/objects' must exit 1`);
      const dotSrcDir = join(tmp, "dot-src");
      writeProjFile(dotSrcDir, "taut.toml", `[package]\nname = "dot-src"\n[build]\nsrc_dir = "."\n`);
      writeProjFile(dotSrcDir, "A.tt", `module A\nrealm shared\npub export fn one() -> Int = 1\n`);
      check(runBin(bin, ["check", dotSrcDir]).status === 0, `§4 src_dir='.' check failed`);
      check(runBin(bin, ["build", "--js", dotSrcDir, "--out", join(dotSrcDir, "dist")]).status === 0, `§4 src_dir='.' build failed`);
      check(runBin(bin, ["cache", "clean"], { cwd: dotSrcDir }).status === 0, `§4 src_dir='.' cache clean .taut-cache failed`);
      check(runBin(bin, ["cache", "clean", "."], { cwd: dotSrcDir }).status === 1 && existsSync(join(dotSrcDir, "A.tt")), `§4 src_dir='.' cache clean '.' must exit 1`);
      // P147-D: running from `.` with `src_dir = "lib"` and nested `out_dir = "out/dist"` resolves sourcemaps to real `lib/Demo.tt`!
      const libNestDir = join(tmp, "custom-src-nested");
      writeProjFile(libNestDir, "taut.toml", `[package]\nname = "lib-nest"\n[build]\nsrc_dir = "lib"\nout_dir = "out/dist"\ncache_dir = ".custom-cache"\n`);
      writeProjFile(libNestDir, "lib/Demo.tt", `module Demo\nrealm shared\npub export fn inc(x: Int) -> Int\n  requires x >= 0 && x <= 10\n= x + 1\n`);
      check(runBin(bin, ["build", "--js"], { cwd: libNestDir }).status === 0, `§4 P147-D nested out_dir build from '.' failed`);
      const libNestOut = join(libNestDir, "out/dist");
      const lnPub = JSON.parse(readFileSync(join(libNestOut, "Demo.mjs.map"), "utf8")) as { sources: string[] };
      const lnInt = JSON.parse(readFileSync(join(libNestOut, "_internal/Demo.mjs.map"), "utf8")) as { sources: string[] };
      check(lnPub.sources[0] === "../../lib/Demo.tt", `§4 P147-D public map expected '../../lib/Demo.tt', got '${lnPub.sources[0]}'`);
      check(lnInt.sources[0] === "../../../lib/Demo.tt", `§4 P147-D internal map expected '../../../lib/Demo.tt', got '${lnInt.sources[0]}'`);
      check(existsSync(join(libNestOut, lnPub.sources[0]!)), `§4 P147-D public map source must resolve to real lib/Demo.tt`);
      check(existsSync(join(libNestOut, "_internal", lnInt.sources[0]!)), `§4 P147-D internal map source must resolve to real lib/Demo.tt`);
      check(runBin(bin, ["lock", libDir]).status === 0, `§4 src_dir=lib lock failed`);

      // Malformed taut.toml rejected cleanly with exit 1 (unknown section, duplicate key, leading zero)
      const badTomlDir = join(tmp, "bad_toml");
      writeProjFile(badTomlDir, "taut.toml", "[unknown_sec]\nfoo = 1\n");
      const bt = runBin(bin, ["check", badTomlDir]);
      check(bt.status === 1 && bt.stderr.includes("taut.toml"), `§4 malformed taut.toml must exit 1 with error: ${JSON.stringify(bt)}`);
      writeProjFile(badTomlDir, "taut.toml", "[build]\nverified = true\nverified = false\n");
      check(runBin(bin, ["check", badTomlDir]).status === 1, `§4 duplicate key in taut.toml must exit 1`);
      writeProjFile(badTomlDir, "taut.toml", "[verification]\nrlimit = 01\n");
      check(runBin(bin, ["check", badTomlDir]).status === 1, `§4 leading zero in taut.toml must exit 1`);

      // File/directory mode `tautc fmt` + stdin mode + unknown flag + missing dir + comment preservation
      const fmtDir = join(tmp, "fmt_dir");
      const ugly = `-- Preserve this note\nmodule FmtDemo\nrealm shared\npub fn add(a: Int, b: Int) -> Int =   a   +   b\n`;
      const fmtFile = join(fmtDir, "src/FmtDemo.tt");
      writeProjFile(fmtDir, "src/FmtDemo.tt", ugly);
      check(runBin(bin, ["fmt", "--chekc", fmtFile]).status === 2, `§4 fmt unknown flag --chekc must exit 2`);
      check(runBin(bin, ["fmt", "--check", join(tmp, "does_not_exist_dir")]).status === 1, `§4 fmt missing dir must exit 1`);
      const stdinFmt = runBin(bin, ["fmt"], { input: ugly });
      check(stdinFmt.status === 0 && stdinFmt.stdout.includes("a + b") && stdinFmt.stdout.includes("-- Preserve this note"), `§4 fmt stdin mode failed or dropped comment: ${stdinFmt.stdout}\n${stdinFmt.stderr}`);
      const chkBad = runBin(bin, ["fmt", "--check", join(fmtDir, "src")]);
      check(chkBad.status === 1 && chkBad.stdout.includes("FmtDemo.tt"), `§4 fmt --check src expected exit 1 on unformatted dir: ${JSON.stringify(chkBad)}`);
      const wr = runBin(bin, ["fmt", "--write", join(fmtDir, "src")]);
      check(wr.status === 0, `§4 fmt --write src failed: ${wr.stderr}`);
      check(readFileSync(fmtFile, "utf8").includes("-- Preserve this note"), `§4 fmt --write must preserve '--' comment`);
      const chkGood = runBin(bin, ["fmt", "--check", fmtFile]);
      check(chkGood.status === 0, `§4 fmt --check expected exit 0 after --write: ${JSON.stringify(chkGood)}`);
      // Commit 148: token-stream aligned comment positions (inline, prefix, duplicate-line) + idempotency
      const cmtCase = [
        `module CmtPos`,
        `realm shared`,
        `pub fn alpha_two() -> Int = 2`,
        `-- doc for alpha`,
        `pub fn alpha(x: Int) -> Int = {`,
        `  let r = x + 1`,
        `  r`,
        `}`,
        `pub fn beta(x: Int) -> Int = {`,
        `  -- doc for beta r`,
        `  let r = x + 1`,
        `  r`,
        `}`,
        `pub fn add(a: Int, b: Int) -> Int = a+b -- SAFETY: keep me`,
        `test "smoke" = { true } -- keep me`,
        ``,
      ].join("\n");
      const cf1 = runBin(bin, ["fmt"], { input: cmtCase });
      check(cf1.status === 0, `§4 fmt comment position case failed: ${cf1.stderr}`);
      const outC = cf1.stdout;
      check(outC.indexOf("-- doc for alpha") > outC.indexOf("alpha_two") && outC.indexOf("-- doc for alpha") < outC.indexOf("pub fn alpha("), `§4 '-- doc for alpha' drifted:\n${outC}`);
      check(outC.indexOf("-- doc for beta r") > outC.indexOf("pub fn beta("), `§4 '-- doc for beta r' jumped to alpha:\n${outC}`);
      check(outC.includes("-- SAFETY: keep me") && outC.includes("-- keep me"), `§4 inline comments dropped:\n${outC}`);
      const cf2 = runBin(bin, ["fmt"], { input: outC });
      check(cf2.status === 0 && cf2.stdout === outC, `§4 fmt with comments must be strictly idempotent`);
      // Commit 149: `\\` SQL strings with `--` preserved verbatim + `pub type Color` + reordered `machine` fields
      const sqlSrc = `module SqlFmt\nrealm shared\npub fn q() -> Text =\n  \\\\SELECT id -- primary key\n  \\\\FROM gift_cards\n`;
      const sf1 = runBin(bin, ["fmt"], { input: sqlSrc });
      const sf2 = runBin(bin, ["fmt"], { input: sf1.stdout });
      check(sf1.status === 0 && sf2.status === 0 && sf1.stdout === sf2.stdout && sf1.stdout.includes("SELECT id -- primary key"), `§4 fmt corrupted '\\\\' SQL string:\n${sf1.stdout}`);
      const c149Adv = `module AdvFmt\nrealm shared\n-- doc for Color\npub type Color = Red | Green | Blue\n-- doc for f\npub fn f(x: Int) -> Int = {\n  -- body comment\n  let y = x + 1 -- inline y\n  y\n}\n`;
      const af1 = runBin(bin, ["fmt"], { input: c149Adv });
      check(af1.status === 0 && af1.stdout.indexOf("-- doc for Color") < af1.stdout.indexOf("pub type Color") && af1.stdout.indexOf("-- doc for f") < af1.stdout.indexOf("pub fn f(") && af1.stdout.indexOf("-- body comment") > af1.stdout.indexOf("pub fn f(") && af1.stdout.includes("-- inline y"), `§4 fmt pipe-inserted type dropped/misplaced comments:\n${af1.stdout}`);
      // Commit 150: `\\` comma-comment safety, clause-bucketed `ensures`/`requires`, `uses {}` callback comment, 640-stmt perf
      const recSql = `module RecSql\nrealm shared\npub struct Q { sql: Text, n: Int }\npub fn mk() -> Q = Q {\n  sql: \\\\SELECT id\n  \\\\FROM gift_cards\n  , -- note\n  n: 1,\n}\n`;
      const rs1 = runBin(bin, ["fmt"], { input: recSql });
      check(rs1.status === 0 && !rs1.stdout.includes("FROM gift_cards  -- note") && !rs1.stdout.includes("FROM gift_cards -- note") && rs1.stdout.includes("-- note"), `§4 fmt appended comment onto '\\\\' line:\n${rs1.stdout}`);
      const clSrc = `module ClFmt\nrealm shared\npub fn g(b: Int) -> Int\n  -- MEASURE\n  decreases b\n  -- PRE\n  requires b >= 0\n= if b == 0 { 0 } else { g(b: b - 1) }\npub fn h(f: fn(Int) -> Int uses {}) -> Int = f(1) -- callback\n\nsummary rule "g" for g {\n  -- POST\n  result == 0\n}\n`;
      const cl1 = runBin(bin, ["fmt"], { input: clSrc });
      const clauseOrder = ["-- PRE", "requires b >= 0", "-- MEASURE", "decreases b", "-- callback", "-- POST", "result == 0"].map((part) => cl1.stdout.indexOf(part));
      check(cl1.status === 0 && clauseOrder.every((at, i) => at >= 0 && (i === 0 || at > clauseOrder[i - 1]!)), `§4 fmt swapped/merged clause comments:\n${cl1.stdout}`);
      const bigBody = Array.from({ length: 640 }, (_, i) => `  let v${i} = ${i}`).join("\n");
      const bigSrc = `module BigFmt\nrealm shared\npub fn big() -> Int = {\n${bigBody}\n  0\n}\n`;
      const t0 = performance.now();
      const bf = runBin(bin, ["fmt"], { input: bigSrc });
      const fmtMs = performance.now() - t0;
      check(bf.status === 0 && fmtMs < 1000, `§4 fmt 640-stmt took ${fmtMs.toFixed(1)} ms (status=${bf.status})`);
      // Commit 151: `uses {}` next to `uses { Db }`, `\\` ++ concat runtime check, `[\\A ++ "x", "y"]`, parameterized reordered machine
      const cbPair = `module CbPair\nrealm shared\npub fn run(\n  a: fn(Int) -> Int uses {}, -- callback must be pure\n  b: fn(Int) -> Int uses { Db }, -- hits db\n) -> Int = a(1)\n`;
      const cbp = runBin(bin, ["fmt"], { input: cbPair });
      check(cbp.status === 0 && cbp.stdout.indexOf("-- callback must be pure") < cbp.stdout.indexOf("b: fn(") && cbp.stdout.includes("-- hits db"), `§4 fmt dropped-uses sibling drifted:\n${cbp.stdout}`);
      const mlConcat = `module MlConcat\nrealm shared\npub export fn q() -> Text =\n  \\\\SELECT id FROM gift_cards\n  ++ " WHERE active"\npub fn arr() -> Array(Text) = [\n  \\\\A\n  ++ "x",\n  "y",\n]\n`;
      const mlc = runBin(bin, ["fmt"], { input: mlConcat });
      check(mlc.status === 0, `§4 fmt ml concat failed: ${mlc.stderr}`);
      const mlcDir = join(tmp, "mlc_proj");
      writeProjFile(mlcDir, "src/MlConcat.tt", mlc.stdout);
      const mlcRun = runBin(bin, ["run", mlcDir, "--fn", "MlConcat.q"]);
      check(mlcRun.status === 0 && mlcRun.stdout.includes("SELECT id FROM gift_cards WHERE active"), `§4 ml concat runtime value corrupted:\n${mlc.stdout}\n${mlcRun.stdout}`);
      const pmSrc = `module PmMach\nrealm shared\nimport Core.Array\npub fn init() -> (Array(Int), Array(Array(Int))) = ([], [])\npub fn update(s: Array(Int), m: Array(Int)) -> (Array(Int), Array(Array(Int))) = (s, [])\npub export machine M {\n  cmd: Array(Int), -- cmd field\n  msg: Array(Int), -- msg field\n  state: Array(Int), -- state field\n  init: init,\n  update: update,\n}\n`;
      const pmf = runBin(bin, ["fmt"], { input: pmSrc });
      const pmLines = pmf.stdout.split("\n");
      check(pmf.status === 0 && pmLines.some((l) => l.includes("cmd:") && l.includes("-- cmd field")) && pmLines.some((l) => l.includes("msg:") && l.includes("-- msg field")) && pmLines.some((l) => l.includes("state:") && l.includes("-- state field")), `§4 fmt parameterized machine fields drifted:\n${pmf.stdout}`);
      // Commit 152: universal FmtBuf `ends_with_ml_str`, exact two-pointer comment preservation, `src_dir = "assets\\"`, O(N) 16,384-string perf
      const mlAll = `module MlAll\nrealm shared\nimport Core.Array\npub export fn m() -> Int = match \\\\A\n{\n  "A" => 1,\n  _ => 2,\n}\npub export fn cond(s: Text) -> Int = if s == \\\\ready\n{ 1 } else { 0 }\npub export fn mp(xs: Array(Int)) -> Array(Text) = Array.map(xs, fn(x) => \\\\hello\n,)\n`;
      const mlDir = join(tmp, "ml_all_proj");
      writeProjFile(mlDir, "src/MlAll.tt", mlAll);
      check(runBin(bin, ["check", mlDir]).status === 0, `§4 ml_all pre-fmt check failed`);
      check(runBin(bin, ["fmt", "--write", join(mlDir, "src")]).status === 0, `§4 ml_all fmt --write failed`);
      check(runBin(bin, ["check", mlDir]).status === 0, `§4 ml_all post-fmt check failed`);
      const mRun = runBin(bin, ["run", mlDir, "--fn", "MlAll.m"]);
      check(mRun.status === 0 && mRun.stdout.includes('"v":"1"'), `§4 ml_all MlAll.m expected 1: ${mRun.stdout}`);
      const c152Cmt = [
        `module C152Cmt`,
        `realm shared`,
        `pub struct Holder {`,
        `  -- inside closing`,
        `  x: Int,`,
        `  -- tail before close`,
        `}`,
        `pub fn mp(`,
        `  a: Array(Int),`,
        `  b: Array(Int), -- second`,
        `) -> Int = 0`,
        ``,
      ].join("\n");
      const c152f = runBin(bin, ["fmt"], { input: c152Cmt });
      check(c152f.status === 0 && c152f.stdout.indexOf("-- tail before close") < c152f.stdout.indexOf("}") && c152f.stdout.indexOf("-- second") > c152f.stdout.indexOf("b: Array(Int)"), `§4 c152 comment alignment drifted:\n${c152f.stdout}`);
      const altStrs = Array.from({ length: 1024 }, (_, i) => `  let s${i} = "${i % 2 === 0 ? "a" : "b"}"`).join("\n");
      const altSrc = `module AltStr\nrealm shared\npub fn f() -> Int = {\n${altStrs}\n  0\n}\n`;
      const ta0 = performance.now();
      const af = runBin(bin, ["fmt"], { input: altSrc });
      check(af.status === 0 && performance.now() - ta0 < 500, `§4 fmt 1024 alternating strings took ${(performance.now() - ta0).toFixed(1)} ms`);
      const bsSrcProj = join(tmp, "bs-src-proj");
      writeProjFile(bsSrcProj, "taut.toml", `[package]\nname = "bs-src"\n[build]\nsrc_dir = "assets\\\\"\n`);
      writeProjFile(bsSrcProj, "assets\\/Demo.tt", `module Demo\nrealm shared\npub export fn inc(x: Int) -> Int\n  requires x >= 0 && x <= 10\n= x + 1\ntest "ok" = inc(x: 1) == 2\n\nsummary rule "inc" for inc {\n  result == x + 1\n}\n`);
      check(runBin(bin, ["check", bsSrcProj]).status === 0, `§4 src_dir='assets\\\\' check failed`);
      check(runBin(bin, ["verify", bsSrcProj]).status === 0, `§4 src_dir='assets\\\\' verify failed`);
      check(runBin(bin, ["test", bsSrcProj]).status === 0, `§4 src_dir='assets\\\\' test failed`);
      check(runBin(bin, ["build", "--js", bsSrcProj, "--out", join(bsSrcProj, "dist")]).status === 0, `§4 src_dir='assets\\\\' build failed`);
      const bsRunDemo = runBin(bin, ["run", bsSrcProj, "--fn", "Demo.inc", "--args", '[{"k":"Int","v":"3"}]']);
      check(bsRunDemo.status === 0 && bsRunDemo.stdout.includes('"v":"4"'), `§4 src_dir='assets\\\\' run failed: ${bsRunDemo.stdout}`);

      // Commit 153: single-pass `item_strs` (24-deep nested calls < 200 ms), `Box`/`{}`/`@doc` ml_str, `-> fn uses {}`, `@attr machine`, Opus R1-R3
      const c153Ml = `module C153Ml\nrealm shared\npub struct Box {\n  cb: fn(Int) -> Text,\n}\npub fn mk() -> Box = Box {\n  cb: fn(x) => \\\\hello\n  , -- handler\n}\n`;
      const c153MlDir = join(tmp, "c153_ml");
      writeProjFile(c153MlDir, "src/C153Ml.tt", c153Ml);
      check(runBin(bin, ["check", c153MlDir]).status === 0, `§4 c153 ml pre-check failed`);
      const c153MlFmt = runBin(bin, ["fmt", "--write", join(c153MlDir, "src")]);
      check(c153MlFmt.status === 0, `§4 c153 ml fmt --write failed: ${c153MlFmt.stderr}`);
      check(runBin(bin, ["check", c153MlDir]).status === 0, `§4 c153 ml post-fmt check failed`);
      const c153MlSrc2 = readFileSync(join(c153MlDir, "src/C153Ml.tt"), "utf8");
      check(c153MlSrc2.includes("-- handler"), `§4 c153 ml dropped -- handler comment:\n${c153MlSrc2}`);
      check(runBin(bin, ["fmt", "--check", join(c153MlDir, "src")]).status === 0, `§4 c153 ml fmt must be idempotent`);

      const c153RetUses = `module C153Ret\nrealm shared\npub fn f() -> fn(Int) -> Int uses {} = fn(x) => x\npub let g: fn(Int) -> Int uses {} = {\n  -- inside\n  fn(x) => x\n}\n`;
      const c153Rf1 = runBin(bin, ["fmt"], { input: c153RetUses });
      const c153Rf2 = runBin(bin, ["fmt"], { input: c153Rf1.stdout });
      check(c153Rf1.status === 0 && c153Rf2.stdout === c153Rf1.stdout && c153Rf1.stdout.indexOf("-- inside") > c153Rf1.stdout.indexOf("pub let g") && c153Rf1.stdout.indexOf("-- inside") < c153Rf1.stdout.indexOf("fn(x) => x", c153Rf1.stdout.indexOf("pub let g")), `§4 c153 ret uses {} drifted:\n${c153Rf1.stdout}`);

      const c153Mach = `module C153Mach\nrealm shared\nimport Core.Array\npub fn init() -> (Array(Int), Array(Array(Int))) = ([], [])\npub fn update(s: Array(Int), m: Array(Int)) -> (Array(Int), Array(Array(Int))) = (s, [])\n@doc("counter")\npub export machine Meter {\n  cmd: Array(Int), -- cmd f\n  msg: Array(Int), -- msg f\n  state: Array(Int), -- state f\n  init: init, -- init f\n  update: update, -- update f\n}\n`;
      const c153Mf = runBin(bin, ["fmt"], { input: c153Mach });
      const c153Mlns = c153Mf.stdout.split("\n");
      check(
        c153Mf.status === 0 &&
          c153Mlns.some((l) => l.includes("cmd:") && l.includes("-- cmd f")) &&
          c153Mlns.some((l) => l.includes("msg:") && l.includes("-- msg f")) &&
          c153Mlns.some((l) => l.includes("state:") && l.includes("-- state f")) &&
          c153Mlns.some((l) => l.includes("init:") && l.includes("-- init f")) &&
          c153Mlns.some((l) => l.includes("update:") && l.includes("-- update f")),
        `§4 c153 @doc machine fields drifted:\n${c153Mf.stdout}`,
      );

      let nestedExpr = `Array.map(xs, fn(x) => \\\\hello\n,)`;
      for (let k = 0; k < 24; k++) nestedExpr = `keep(${nestedExpr})`;
      const nestedSrc = `module Nest24\nrealm shared\nimport Core.Array\nfn keep(v: Array(Text)) -> Array(Text) = v\npub fn run(xs: Array(Int)) -> Array(Text) = ${nestedExpr}\n`;
      const tn0 = performance.now();
      const nRes = runBin(bin, ["fmt"], { input: nestedSrc });
      const nestMs = performance.now() - tn0;
      check(nRes.status === 0 && nestMs < 500, `§4 c153 24-nested fmt took ${nestMs.toFixed(1)} ms (status=${nRes.status})`);

      const c153R3 = `module C153R3\nrealm shared\npub error E = | Bad\npub struct S {\n  a: fn(Int) -> Int fails {}, -- a\n  -- lead b\n  b: fn(Int) -> Int fails { E },\n}\n`;
      const r3f = runBin(bin, ["fmt"], { input: c153R3 });
      check(r3f.status === 0 && r3f.stdout.indexOf("-- a") < r3f.stdout.indexOf("-- lead b") && r3f.stdout.indexOf("-- lead b") < r3f.stdout.indexOf("b: fn("), `§4 c153 R3 drifted:\n${r3f.stdout}`);

      // Commit 154: decl-level empty uses/fails, foreign fn named timeout, @doc({ label }) machine, FnTy empty uses, >80-char single-line width (CLI + LSP)
      const c154Src = [
        `module C154Fmt`,
        `realm server`,
        `import Core.Array`,
        `pub export fn price(n: Int) -> Int uses {} fails {} = {`,
        `  -- compute base`,
        `  let base = n * 2 -- double`,
        `  -- return final`,
        `  base + 1`,
        `}`,
        `test "empty eff" fails {} uses {} = {`,
        `  -- body ok`,
        `  price(n: 3) == 7 -- equals 7`,
        `}`,
        `pub foreign fn Ext.timeout(`,
        `  url: Text, -- target url`,
        `) -> Int`,
        `  timeout 5_s -- max wait`,
        `pub fn init() -> (Array(Int), Array(Array(Int))) = ([], [])`,
        `pub fn update(s: Array(Int), m: Array(Int)) -> (Array(Int), Array(Array(Int))) = (s, [])`,
        `@doc({ label: "counter" })`,
        `pub export machine Meter {`,
        `  cmd: Array(Int), -- mcmd`,
        `  msg: Array(Int), -- mmsg`,
        `  state: Array(Int), -- mstate`,
        `  init: init, -- minit`,
        `  update: update, -- mupdate`,
        `}`,
        `pub fn ret_empty() -> fn(Int) -> Int uses {} = fn(x) => x`,
        `pub fn wide_arr() -> Array(Int) = [100000, 200000, 300000, 400000, 500000, 600000, 700000, 800000, 900000, 1000000]`,
        ``,
      ].join("\n");
      const c154f1 = runBin(bin, ["fmt"], { input: c154Src });
      const c154f2 = runBin(bin, ["fmt"], { input: c154f1.stdout });
      check(c154f1.status === 0 && c154f2.status === 0 && c154f1.stdout === c154f2.stdout, `§4 c154 fmt failed or not idempotent:\n${c154f1.stderr}\n${c154f1.stdout}`);
      const c154Out = c154f1.stdout;
      const c154Lines = c154Out.split("\n");
      check(c154Out.indexOf("-- compute base") < c154Out.indexOf("let base = n * 2") && c154Lines.some((l) => l.includes("let base = n * 2") && l.includes("-- double")), `§4 c154 price() body comments drifted:\n${c154Out}`);
      check(c154Out.indexOf("-- return final") > c154Out.indexOf("let base = n * 2") && c154Out.indexOf("-- return final") < c154Out.indexOf("base + 1"), `§4 c154 price() return comment drifted:\n${c154Out}`);
      check(c154Out.indexOf("-- body ok") > c154Out.indexOf('test "empty eff"') && c154Lines.some((l) => l.includes("price(n: 3) == 7") && l.includes("-- equals 7")), `§4 c154 test empty eff comments drifted:\n${c154Out}`);
      check(c154Lines.some((l) => l.includes("url: Text") && l.includes("-- target url")) && c154Lines.some((l) => l.includes("timeout 5_s") && l.includes("-- max wait")), `§4 c154 foreign fn Ext.timeout comments drifted:\n${c154Out}`);
      check(
        c154Lines.some((l) => l.includes("cmd:") && l.includes("-- mcmd")) &&
          c154Lines.some((l) => l.includes("msg:") && l.includes("-- mmsg")) &&
          c154Lines.some((l) => l.includes("state:") && l.includes("-- mstate")) &&
          c154Lines.some((l) => l.includes("init:") && l.includes("-- minit")) &&
          c154Lines.some((l) => l.includes("update:") && l.includes("-- mupdate")),
        `§4 c154 @doc({ label }) machine fields drifted:\n${c154Out}`,
      );
      check(c154Lines.some((l) => l.includes("= [100000,") && l.includes("1000000]")), `§4 c154 >80-char array must remain single-line:\n${c154Out}`);
      // Verify LSP formatting produces identical output on C154Fmt!
      const c154Dir = join(tmp, "c154_lsp");
      writeProjFile(c154Dir, "src/C154Fmt.tt", c154Src);
      const c154Lsp = new LspClient(bin, ["--stdio"]);
      try {
        await c154Lsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(c154Dir).href, capabilities: {} });
        c154Lsp.notify("initialized", {});
        const c154Uri = pathToFileURL(join(c154Dir, "src/C154Fmt.tt")).href;
        c154Lsp.notify("textDocument/didOpen", { textDocument: { uri: c154Uri, languageId: "taut", version: 1, text: c154Src } });
        await c154Lsp.waitForNotification("textDocument/publishDiagnostics");
        const c154FmtResp = await c154Lsp.request("textDocument/formatting", {
          textDocument: { uri: c154Uri },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(c154FmtResp.result) && c154FmtResp.result[0]?.newText === c154Out, `§4 c154 LSP formatting diverged from CLI fmt`);
        await c154Lsp.request("shutdown", null);
        c154Lsp.notify("exit", null);
        await c154Lsp.waitForExit();
      } finally {
        c154Lsp.kill();
      }

      // Commit 155: `where` resets `in_fn_ty`, return `FnTy` parens with decl clauses, defensive unmatched-block fallback, `foreign fn` `cancel timeout` (CLI + LSP + `tautc check`)
      const c155CheckSrc = [
        `module C155Fmt`,
        `realm server`,
        `pub error E = | Bad`,
        `pub cap Db in realm server`,
        `pub fn f(k: fn(a) -> a) -> (fn(a) -> a)`,
        `  where a: Eq`,
        `  uses {} -- no effects`,
        `  requires true`,
        `= k`,
        `pub fn f2(k: fn(a) -> a) -> (fn(a) -> a)`,
        `  where a: Eq`,
        `  fails {} -- pure`,
        `  requires true`,
        `= k`,
        `pub fn guard(x: a, n: Int) -> (fn(Int) -> Int)`,
        `  where a: Eq`,
        `  fails E -- guard fail`,
        `  uses {} -- audited`,
        `= fn(y) => y`,
        `pub fn after() -> Int = 1`,
        `pub export fn q(n: Int) -> fn(Int) -> Int`,
        `  requires n > 0`,
        `  fails E`,
        `= fn(y) => y`,
        `pub fn make(x: a, k: fn(Int) -> Int uses { Db } fails {}) -> (fn(Int) -> Int uses { Db } fails {}) -- ret eff`,
        `  where a: Eq`,
        `  uses {} -- decl pure`,
        `= k`,
        ``,
      ].join("\n");
      const c155ForeignSrc = [
        `module C155Foreign`,
        `realm server`,
        `pub foreign fn Ext.fetch(url: Text) -> Int`,
        `  -- cancel mode`,
        `  cancel timeout`,
        `  -- deadline`,
        `  timeout 5_s`,
        `  -- retention`,
        `  retains fn(x) => x`,
        ``,
      ].join("\n");
      const c155f1 = runBin(bin, ["fmt"], { input: c155CheckSrc });
      const c155f2 = runBin(bin, ["fmt"], { input: c155f1.stdout });
      check(c155f1.status === 0 && c155f2.status === 0 && c155f1.stdout === c155f2.stdout, `§4 c155 fmt failed or not idempotent:\n${c155f1.stderr}\n${c155f1.stdout}`);
      const c155Out = c155f1.stdout;
      const c155Lines = c155Out.split("\n");
      check(c155Lines.some((l) => l.includes("uses {}") && l.includes("-- no effects")), `§4 c155 astra uses {} comment drifted:\n${c155Out}`);
      check(c155Lines.some((l) => l.includes("fails {}") && l.includes("-- pure")), `§4 c155 astra fails {} comment drifted:\n${c155Out}`);
      check(c155Lines.some((l) => l.includes("fails E") && l.includes("-- guard fail")) && c155Lines.some((l) => l.includes("uses {}") && l.includes("-- audited")) && c155Out.indexOf("-- audited") < c155Out.indexOf("pub fn after()"), `§4 c155 opus guard comments drifted:\n${c155Out}`);
      check(c155Out.includes("pub export fn q(") && c155Out.includes("-> (fn(Int) -> Int)\n  fails E"), `§4 c155 q() must parenthesize return FnTy:\n${c155Out}`);
      check(c155Out.includes("-- ret eff") && c155Lines.some((l) => l.includes("uses {}") && l.includes("-- decl pure")), `§4 c155 combo FnTy + where + decl uses {} drifted:\n${c155Out}`);
      check(!c154Out.includes("pub fn ret_empty() -> (fn(Int) -> Int)"), `§4 c155 ret_empty() must NOT be unnecessarily parenthesized`);

      const c155Dir = join(tmp, "c155_proj");
      writeProjFile(c155Dir, "src/C155Fmt.tt", c155CheckSrc);
      const c155Pre = runBin(bin, ["check", c155Dir]);
      check(c155Pre.status === 0, `§4 c155 pre-fmt tautc check failed:\n${c155Pre.stderr}\n${c155Pre.stdout}`);
      const c155W = runBin(bin, ["fmt", "--write", join(c155Dir, "src/C155Fmt.tt")]);
      check(c155W.status === 0, `§4 c155 fmt --write failed:\n${c155W.stderr}`);
      const c155Post = runBin(bin, ["check", c155Dir]);
      check(c155Post.status === 0, `§4 c155 post-fmt tautc check failed:\n${c155Post.stderr}\n${c155Post.stdout}`);
      check(runBin(bin, ["fmt", "--check", join(c155Dir, "src/C155Fmt.tt")]).status === 0, `§4 c155 fmt --check after write must pass`);

      const c155For1 = runBin(bin, ["fmt"], { input: c155ForeignSrc });
      const c155For2 = runBin(bin, ["fmt"], { input: c155For1.stdout });
      check(c155For1.status === 0 && c155For2.status === 0 && c155For1.stdout === c155For2.stdout, `§4 c155 foreign cancel fmt failed or not idempotent:\n${c155For1.stderr}\n${c155For1.stdout}`);
      check(
        c155For1.stdout.includes("-- cancel mode\n  cancel timeout") &&
          c155For1.stdout.includes("-- deadline\n  timeout 5_s") &&
          c155For1.stdout.includes("-- retention\n  retains fn(x) => x"),
        `§4 c155 foreign cancel timeout comments drifted:\n${c155For1.stdout}`,
      );

      // Verify LSP formatting matches CLI fmt byte-for-byte on Commit 155 fixtures
      const c155LspDir = join(tmp, "c155_lsp");
      writeProjFile(c155LspDir, "src/C155Fmt.tt", c155CheckSrc);
      writeProjFile(c155LspDir, "src/C155Foreign.tt", c155ForeignSrc);
      const c155Lsp = new LspClient(bin, ["--stdio"]);
      try {
        await c155Lsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(c155LspDir).href, capabilities: {} });
        c155Lsp.notify("initialized", {});
        const c155Uri = pathToFileURL(join(c155LspDir, "src/C155Fmt.tt")).href;
        c155Lsp.notify("textDocument/didOpen", { textDocument: { uri: c155Uri, languageId: "taut", version: 1, text: c155CheckSrc } });
        await c155Lsp.waitForNotification("textDocument/publishDiagnostics");
        const c155FmtResp = await c155Lsp.request("textDocument/formatting", {
          textDocument: { uri: c155Uri },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(c155FmtResp.result) && c155FmtResp.result[0]?.newText === c155Out, `§4 c155 LSP formatting diverged from CLI fmt on C155Fmt`);
        const c155ForUri = pathToFileURL(join(c155LspDir, "src/C155Foreign.tt")).href;
        c155Lsp.notify("textDocument/didOpen", { textDocument: { uri: c155ForUri, languageId: "taut", version: 1, text: c155ForeignSrc } });
        await c155Lsp.waitForNotification("textDocument/publishDiagnostics");
        const c155ForResp = await c155Lsp.request("textDocument/formatting", {
          textDocument: { uri: c155ForUri },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(c155ForResp.result) && c155ForResp.result[0]?.newText === c155For1.stdout, `§4 c155 LSP formatting diverged from CLI fmt on C155Foreign`);
        await c155Lsp.request("shutdown", null);
        c155Lsp.notify("exit", null);
        await c155Lsp.waitForExit();
      } finally {
        c155Lsp.kill();
      }

      // Commit 156: nested `FnTy` parens, foreign-clause `in_fn_ty` reset, stateful `skip_foreign_arg`, return-type inline comments (CLI + LSP + `tautc check`)
      const c156Src = [
        `module C156Fmt`,
        `realm server`,
        `pub cap Async in realm server`,
        `pub cap Db in realm server`,
        `pub error E = | Bad`,
        `pub fn nf() -> (fn(Int) -> (fn(Int) -> Int uses { Async }) fails E) uses {} = fn(x) => fn(y) => y`,
        `pub fn mk(k: fn(Int) -> (fn(Int) -> Int) uses { Db }) -> (fn(Int) -> Int) uses { Db } = k(1)`,
        `pub fn rfw(k: fn(a) -> a) -> fn(a) -> a -- identity_w`,
        `  where a: Eq`,
        `  uses {}`,
        `= k`,
        `pub fn rfp(k: fn(a) -> a) -> fn(a) -> a -- identity_p`,
        `  requires true`,
        `  fails E`,
        `= k`,
        ``,
      ].join("\n");
      const c156EdgeSrc = [
        `module C156Edge`,
        `realm server`,
        `pub cap Db in realm server`,
        `pub error E = | Bad`,
        `pub foreign fn Ext.mk(n: Int) -> fn(Int) -> Int`,
        `  via "mk" -- via cmt`,
        `  fails E -- fail cmt`,
        `  uses { Db } -- uses cmt`,
        `pub foreign fn Ext.f() -> fn(Int) -> Int`,
        `  timeout 5_s -- timeout`,
        `  fails E -- failure`,
        `pub foreign fn Ext.fetch(url: Text) -> Int`,
        `  -- cancel mode`,
        `  cancel timeout`,
        `  -- fail mode`,
        `  fails E`,
        `  -- deadline`,
        `  timeout 5_s`,
        `  -- via mode`,
        `  via "fetch"`,
        `  -- trust mode`,
        `  trusted true`,
        `pub fn eff(x: a, n: Int) -> fn(Int) -> Int uses { Db }`,
        `  requires n >= 0 -- sep_c`,
        `  uses {} -- decl_u`,
        `= fn(y) => y`,
        ``,
      ].join("\n");
      const c156f1 = runBin(bin, ["fmt"], { input: c156Src });
      const c156f2 = runBin(bin, ["fmt"], { input: c156f1.stdout });
      check(c156f1.status === 0 && c156f2.status === 0 && c156f1.stdout === c156f2.stdout, `§4 c156 fmt failed or not idempotent:\n${c156f1.stderr}\n${c156f1.stdout}`);
      const c156Out = c156f1.stdout;
      check(c156Out.includes("-> (fn(Int) -> (fn(Int) -> Int uses { Async }) fails E)"), `§4 c156 nested FnTy parens dropped:\n${c156Out}`);
      check(c156Out.includes("k: fn(Int) -> (fn(Int) -> Int) uses { Db }"), `§4 c156 param nested FnTy parens dropped:\n${c156Out}`);
      check(c156Out.includes("-> fn(a) -> a  -- identity_w"), `§4 c156 return-type comment w/ where drifted:\n${c156Out}`);
      check(c156Out.includes("-> (fn(a) -> a)  -- identity_p"), `§4 c156 return-type comment w/o where drifted:\n${c156Out}`);

      const c156Dir = join(tmp, "c156_proj");
      writeProjFile(c156Dir, "src/C156Fmt.tt", c156Src);
      const c156Pre = runBin(bin, ["check", c156Dir]);
      check(c156Pre.status === 0, `§4 c156 pre-fmt tautc check failed:\n${c156Pre.stderr}\n${c156Pre.stdout}`);
      const c156W = runBin(bin, ["fmt", "--write", join(c156Dir, "src/C156Fmt.tt")]);
      check(c156W.status === 0, `§4 c156 fmt --write failed:\n${c156W.stderr}`);
      const c156Post = runBin(bin, ["check", c156Dir]);
      check(c156Post.status === 0, `§4 c156 post-fmt tautc check failed:\n${c156Post.stderr}\n${c156Post.stdout}`);
      check(runBin(bin, ["fmt", "--check", join(c156Dir, "src/C156Fmt.tt")]).status === 0, `§4 c156 fmt --check after write must pass`);

      const c156e1 = runBin(bin, ["fmt"], { input: c156EdgeSrc });
      const c156e2 = runBin(bin, ["fmt"], { input: c156e1.stdout });
      check(c156e1.status === 0 && c156e2.status === 0 && c156e1.stdout === c156e2.stdout, `§4 c156 edge fmt failed or not idempotent:\n${c156e1.stderr}\n${c156e1.stdout}`);
      const c156EOut = c156e1.stdout;
      check(c156EOut.includes('via "mk"  -- via cmt') && c156EOut.includes("fails E  -- fail cmt") && c156EOut.includes("uses { Db }  -- uses cmt"), `§4 c156 Ext.mk comments drifted:\n${c156EOut}`);
      check(c156EOut.includes("timeout 5_s  -- timeout") && c156EOut.includes("fails E  -- failure"), `§4 c156 Ext.f comments drifted:\n${c156EOut}`);
      check(
        c156EOut.includes("-- cancel mode\n  cancel timeout") &&
          c156EOut.includes("-- fail mode\n  fails E") &&
          c156EOut.includes("-- deadline\n  timeout 5_s") &&
          c156EOut.includes('-- via mode\n  via "fetch"') &&
          c156EOut.includes("-- trust mode\n  trusted true"),
        `§4 c156 cancel timeout stateful skip comments drifted:\n${c156EOut}`,
      );
      check(c156EOut.includes("requires n >= 0  -- sep_c") && c156EOut.includes("uses {}  -- decl_u"), `§4 c156 clause comments after an effectful FnTy drifted:\n${c156EOut}`);

      // Verify LSP formatting matches CLI fmt byte-for-byte on both Commit 156 fixtures
      const c156LspDir = join(tmp, "c156_lsp");
      writeProjFile(c156LspDir, "src/C156Fmt.tt", c156Src);
      writeProjFile(c156LspDir, "src/C156Edge.tt", c156EdgeSrc);
      const c156Lsp = new LspClient(bin, ["--stdio"]);
      try {
        await c156Lsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(c156LspDir).href, capabilities: {} });
        c156Lsp.notify("initialized", {});
        const c156Uri = pathToFileURL(join(c156LspDir, "src/C156Fmt.tt")).href;
        c156Lsp.notify("textDocument/didOpen", { textDocument: { uri: c156Uri, languageId: "taut", version: 1, text: c156Src } });
        await c156Lsp.waitForNotification("textDocument/publishDiagnostics");
        const c156FmtResp = await c156Lsp.request("textDocument/formatting", {
          textDocument: { uri: c156Uri },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(c156FmtResp.result) && c156FmtResp.result[0]?.newText === c156Out, `§4 c156 LSP formatting diverged from CLI fmt on C156Fmt`);
        const c156EUi = pathToFileURL(join(c156LspDir, "src/C156Edge.tt")).href;
        c156Lsp.notify("textDocument/didOpen", { textDocument: { uri: c156EUi, languageId: "taut", version: 1, text: c156EdgeSrc } });
        await c156Lsp.waitForNotification("textDocument/publishDiagnostics");
        const c156EResp = await c156Lsp.request("textDocument/formatting", {
          textDocument: { uri: c156EUi },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(c156EResp.result) && c156EResp.result[0]?.newText === c156EOut, `§4 c156 LSP formatting diverged from CLI fmt on C156Edge`);
        await c156Lsp.request("shutdown", null);
        c156Lsp.notify("exit", null);
        await c156Lsp.waitForExit();
      } finally {
        c156Lsp.kill();
      }

      // Commit 157: `unspecified` as an ordinary name, scoped `only_added_rparen`, `) ->` guard for last-param own-line/inline comments, `idx: 182` (CLI + LSP + `tautc check`)
      const c157Src = [
        `module C157Fmt`,
        `realm server`,
        `pub error E = | Bad`,
        `pub struct R { unspecified: Bool }`,
        `pub fn u1(unspecified: Bool) -> Bool`,
        `  requires unspecified -- pre`,
        `= unspecified`,
        `summary rule "u1" for u1 {`,
        `  unspecified -- post`,
        `}`,
        `pub fn u2(r: R) -> Bool`,
        `  requires r.unspecified -- field pre`,
        `= r.unspecified`,
        `pub fn id(x: Int) -> Int = x`,
        `pub fn run(x: Int) -> Int = id(`,
        `  x: x, -- argument`,
        `) -- entire call`,
        `pub fn lp(`,
        `  a: Int,`,
        `  -- b: Int, (disabled)`,
        `  -- c: Int, (disabled)`,
        `) -> Int = a`,
        `pub fn cb(`,
        `  a: Int,`,
        `  k: (fn(Int) -> Int), -- callback`,
        `) -> Int = k(a)`,
        `pub fn r182(x: Int, n: Int) -> fn(Int) -> Int -- retid`,
        `  -- lc`,
        `  fails E -- ic`,
        `  uses {}`,
        `= {`,
        `  fn(y) => y`,
        `}`,
        ``,
      ].join("\n");
      const c157f1 = runBin(bin, ["fmt"], { input: c157Src });
      const c157f2 = runBin(bin, ["fmt"], { input: c157f1.stdout });
      check(c157f1.status === 0 && c157f2.status === 0 && c157f1.stdout === c157f2.stdout, `§4 c157 fmt failed or not idempotent:\n${c157f1.stderr}\n${c157f1.stdout}`);
      const c157Out = c157f1.stdout;
      check(
        c157Out.includes("requires unspecified  -- pre") &&
          c157Out.includes("  unspecified -- post") &&
          c157Out.includes("requires r.unspecified  -- field pre"),
        `§4 c157 unspecified param/field comments drifted:\n${c157Out}`,
      );
      check(!c157Out.includes("-- argument  -- entire call") && c157Out.includes("-- argument") && c157Out.includes("-- entire call"), `§4 c157 ordinary call arg/call comments merged:\n${c157Out}`);
      const c157LpPos = c157Out.indexOf("pub fn lp(");
      const c157LpClose = c157Out.indexOf(") -> Int", c157LpPos);
      check(
        c157Out.indexOf("-- b: Int, (disabled)") > c157LpPos &&
          c157Out.indexOf("-- b: Int, (disabled)") < c157LpClose &&
          c157Out.indexOf("-- c: Int, (disabled)") < c157LpClose,
        `§4 c157 last-param own-line comments escaped past ') ->':\n${c157Out}`,
      );
      check(c157Out.includes("k: fn(Int) -> Int,  -- callback"), `§4 c157 callback inline comment drifted:\n${c157Out}`);
      check(
        c157Out.includes("-- retid\n-- lc\n) -> fn(Int) -> Int fails E  -- ic\n"),
        `§4 c157 idx:182 expected non-merged monotonic order:\n${c157Out}`,
      );

      const c157Dir = join(tmp, "c157_proj");
      writeProjFile(c157Dir, "src/C157Fmt.tt", c157Src);
      const c157Pre = runBin(bin, ["check", c157Dir]);
      check(c157Pre.status === 0, `§4 c157 pre-fmt tautc check failed:\n${c157Pre.stderr}\n${c157Pre.stdout}`);
      check(runBin(bin, ["fmt", "--write", join(c157Dir, "src/C157Fmt.tt")]).status === 0, `§4 c157 fmt --write failed`);
      const c157Post = runBin(bin, ["check", c157Dir]);
      check(c157Post.status === 0, `§4 c157 post-fmt tautc check failed:\n${c157Post.stderr}\n${c157Post.stdout}`);
      check(runBin(bin, ["fmt", "--check", join(c157Dir, "src/C157Fmt.tt")]).status === 0, `§4 c157 fmt --check after write must pass`);

      const c157LspDir = join(tmp, "c157_lsp");
      writeProjFile(c157LspDir, "src/C157Fmt.tt", c157Src);
      const c157Lsp = new LspClient(bin, ["--stdio"]);
      try {
        await c157Lsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(c157LspDir).href, capabilities: {} });
        c157Lsp.notify("initialized", {});
        const c157Uri = pathToFileURL(join(c157LspDir, "src/C157Fmt.tt")).href;
        c157Lsp.notify("textDocument/didOpen", { textDocument: { uri: c157Uri, languageId: "taut", version: 1, text: c157Src } });
        await c157Lsp.waitForNotification("textDocument/publishDiagnostics");
        const c157FmtResp = await c157Lsp.request("textDocument/formatting", {
          textDocument: { uri: c157Uri },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(c157FmtResp.result) && c157FmtResp.result[0]?.newText === c157Out, `§4 c157 LSP formatting diverged from CLI fmt`);
        await c157Lsp.request("shutdown", null);
        c157Lsp.notify("exit", null);
        await c157Lsp.waitForExit();
      } finally {
        c157Lsp.kill();
      }

      // Commit 158: `unspecified` operands between clauses, `rparen_run_before_comma`, `"-> "`-scoped `only_added_rparen`, arrow-adjacent `) ->` guard (CLI + LSP + `tautc check`)
      const c158Src = [
        `module C158Fmt`,
        `realm server`,
        `pub struct Out { ok: Bool, extra: Int }`,
        `pub fn u1(unspecified: Bool) -> Out`,
        `  requires true -- pre1`,
        `= Out { ok: unspecified, extra: 1 }`,
        `summary rule "u1" for u1 {`,
        `  result.ok == unspecified -- post1`,
        `}`,
        `pub fn u2(n: Int, unspecified: Bool) -> Out`,
        `  requires n > 0 || unspecified`,
        `  uses {}`,
        `= Out { ok: unspecified, extra: 2 }`,
        `pub fn u3(unspecified: Bool) -> Out`,
        `  requires unspecified -- pre3`,
        `  uses {} -- pure3`,
        `= Out { ok: unspecified, extra: 3 }`,
        `pub struct B { a: Int, b: Int }`,
        `pub fn arr(x: Int) -> Array(Array(Int)) = [`,
        `  [{`,
        `    x`,
        `  },], -- first`,
        `  [{`,
        `    x`,
        `  },], -- second`,
        `]`,
        `pub fn pair(r: B, t: (Int, Int)) -> Int = 0`,
        `pub fn call_it(x: Int) -> Int = pair(`,
        `  r: B { a: {`,
        `    x`,
        `  }, b: x, }, -- first struct`,
        `  t: ({`,
        `    x`,
        `  }, x,), -- first tuple`,
        `)`,
        `pub fn mt(x: Int) -> (Int, Int) = match x {`,
        `  0 => ({`,
        `    x`,
        `  }, x,), -- zero arm`,
        `  _ => (x, x),`,
        `}`,
        `pub fn dp(`,
        `  a: Int,`,
        `  b: (fn(Int) -> (fn(Int) -> Int)), -- about b`,
        `) -> Int = a`,
        `pub fn ra() -> Array(`,
        `  Int, -- elements`,
        `) = []`,
        `pub fn aa(x: Int, y: Int) -> -- identity`,
        `  Int`,
        `= x`,
        ``,
      ].join("\n");
      const c158f1 = runBin(bin, ["fmt"], { input: c158Src });
      const c158f2 = runBin(bin, ["fmt"], { input: c158f1.stdout });
      check(c158f1.status === 0 && c158f2.status === 0 && c158f1.stdout === c158f2.stdout, `§4 c158 fmt failed or not idempotent:\n${c158f1.stderr}\n${c158f1.stdout}`);
      const c158Out = c158f1.stdout;
      check(
        c158Out.includes("requires true  -- pre1") &&
          c158Out.includes("result.ok == unspecified -- post1") &&
          c158Out.includes("requires n > 0 || unspecified") &&
          c158Out.includes("requires unspecified  -- pre3") &&
          c158Out.includes("uses {}  -- pure3"),
        `§4 c158 unspecified operand comments drifted:\n${c158Out}`,
      );
      check(
        c158Out.includes("],  -- first\n") &&
          c158Out.includes("],  -- second\n") &&
          c158Out.includes("},  -- first struct\n") &&
          c158Out.includes("),  -- first tuple\n") &&
          c158Out.includes("),  -- zero arm\n") &&
          c158Out.includes("b: fn(Int) -> fn(Int) -> Int,  -- about b"),
        `§4 c158 nested comma / double-paren comments drifted:\n${c158Out}`,
      );
      check(c158Out.includes("-> Array(Int)  -- elements"), `§4 c158 return-type Array elements comment drifted:\n${c158Out}`);
      const c158AaPos = c158Out.indexOf("pub fn aa(");
      check(c158Out.indexOf("-- identity") > c158Out.indexOf(") ->", c158AaPos), `§4 c158 arrow-adjacent comment lifted into params:\n${c158Out}`);

      // Verify `tautc check` passes before and after fmt on the entire C158Fmt module
      const c158Dir = join(tmp, "c158_proj");
      writeProjFile(c158Dir, "src/C158Fmt.tt", c158Src);
      const c158Pre = runBin(bin, ["check", c158Dir]);
      check(c158Pre.status === 0, `§4 c158 pre-fmt tautc check failed:\n${c158Pre.stderr}\n${c158Pre.stdout}`);
      check(runBin(bin, ["fmt", "--write", join(c158Dir, "src/C158Fmt.tt")]).status === 0, `§4 c158 fmt --write failed`);
      const c158Post = runBin(bin, ["check", c158Dir]);
      check(c158Post.status === 0, `§4 c158 post-fmt tautc check failed:\n${c158Post.stderr}\n${c158Post.stdout}`);
      check(runBin(bin, ["fmt", "--check", join(c158Dir, "src/C158Fmt.tt")]).status === 0, `§4 c158 fmt --check after write must pass`);

      const c158LspDir = join(tmp, "c158_lsp");
      writeProjFile(c158LspDir, "src/C158Fmt.tt", c158Src);
      const c158Lsp = new LspClient(bin, ["--stdio"]);
      try {
        await c158Lsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(c158LspDir).href, capabilities: {} });
        c158Lsp.notify("initialized", {});
        const c158Uri = pathToFileURL(join(c158LspDir, "src/C158Fmt.tt")).href;
        c158Lsp.notify("textDocument/didOpen", { textDocument: { uri: c158Uri, languageId: "taut", version: 1, text: c158Src } });
        await c158Lsp.waitForNotification("textDocument/publishDiagnostics");
        const c158FmtResp = await c158Lsp.request("textDocument/formatting", {
          textDocument: { uri: c158Uri },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(c158FmtResp.result) && c158FmtResp.result[0]?.newText === c158Out, `§4 c158 LSP formatting diverged from CLI fmt`);
        await c158Lsp.request("shutdown", null);
        c158Lsp.notify("exit", null);
        await c158Lsp.waitForExit();
      } finally {
        c158Lsp.kill();
      }

      // Commit 159: exact `paren_stripped` stack, token-stream `is_tok_in_sig_ret_type`, `KwUnreachable`/`Question` (CLI + LSP + `tautc check`)
      const c159Src = [
        `module C159Fmt`,
        `realm server`,
        `pub struct UOut { unspecified: Bool, extra: Int }`,
        `pub fn u1(x: Bool) -> UOut`,
        `  requires x || unreachable -- pre`,
        `  uses {} -- free`,
        `= UOut { unspecified: x, extra: 1 }`,
        `pub fn u2(x: Bool) -> UOut`,
        `  requires unreachable -- unreach`,
        `  requires true -- req2`,
        `= UOut { unspecified: x, extra: 2 }`,
        `pub fn u3(x: Bool) -> UOut`,
        `  requires x -- u1`,
        `  requires true`,
        `  uses {} -- u2`,
        `= UOut { unspecified: x, extra: 3 }`,
        `pub fn id(x: Int) -> Int = x`,
        `pub fn inner(a: Int, b: Int) -> Int = a + b`,
        `pub fn outer(v: Int) -> Int = v`,
        `pub fn pair(p: Int, q: Int) -> Int = p + q`,
        `pub fn pair_t(p: (Int, (Int, Int)), q: Int) -> Int = q`,
        `pub fn arr(x: Int) -> Array(Int) = [`,
        `  id(x: id(x: id(x: {`,
        `    x`,
        `  },),),),`,
        `  x, -- second`,
        `]`,
        `pub fn call_o(x: Int) -> Int = pair(`,
        `  p: outer(v: inner(a: if x > 0 { 1 } else { 0 }, b: x)), -- about outer`,
        `  q: x, -- about q`,
        `)`,
        `pub fn call_t(x: Int) -> Int = pair_t(`,
        `  p: (x, ({`,
        `    x`,
        `  }, x,),), -- about outer tuple`,
        `  q: x, -- about qt`,
        `)`,
        `pub fn mt_t(x: Int) -> (Int, (Int, Int)) = match x {`,
        `  0 => (x, ({`,
        `    x`,
        `  }, x,),), -- zero arm`,
        `  _ => (x, (x, x)),`,
        `}`,
        `pub fn inc(x: Int) -> Int = x + 1`,
        `pub fn pick(f: fn(Int) -> Int) -> fn(Int) -> Int = f`,
        `pub fn select(a: Text, b: Int) -> Int = b`,
        `pub fn run(x: Int) -> Int = {`,
        `  let g: fn(Int) -> Int = pick(`,
        `    f: inc, -- argA`,
        `  ) -- wholeA`,
        `  let h = fn(z: Int) -> Int => id(`,
        `    x: z, -- argument`,
        `  ) -- entire call`,
        `  let s = select(`,
        `    a: "go -> next",`,
        `    b: x, -- argS`,
        `  ) -- wholeS`,
        `  g(h(s))`,
        `}`,
        ``,
      ].join("\n");
      const c159f1 = runBin(bin, ["fmt"], { input: c159Src });
      const c159f2 = runBin(bin, ["fmt"], { input: c159f1.stdout });
      check(c159f1.status === 0 && c159f2.status === 0 && c159f1.stdout === c159f2.stdout, `§4 c159 fmt failed or not idempotent:\n${c159f1.stderr}\n${c159f1.stdout}`);
      const c159Out = c159f1.stdout;
      check(
        c159Out.includes("requires x || unreachable  -- pre") &&
          c159Out.includes("uses {}  -- free") &&
          c159Out.includes("requires unreachable  -- unreach") &&
          c159Out.includes("requires true  -- req2") &&
          c159Out.includes("requires x  -- u1") &&
          c159Out.includes("uses {}  -- u2"),
        `§4 c159 unreachable operand comments drifted:\n${c159Out}`,
      );
      check(
        c159Out.includes("x,  -- second\n") &&
          c159Out.includes("),  -- about outer\n") &&
          c159Out.includes("q: x,  -- about q\n") &&
          c159Out.includes("),  -- about outer tuple\n") &&
          c159Out.includes("q: x,  -- about qt\n") &&
          c159Out.includes("),  -- zero arm\n"),
        `§4 c159 deep paren_stripped comments drifted:\n${c159Out}`,
      );
      check(
        !c159Out.includes("-- argA  -- wholeA") &&
          !c159Out.includes("-- argument  -- entire call") &&
          !c159Out.includes("-- argS  -- wholeS") &&
          c159Out.includes("-- argA") &&
          c159Out.includes("-- wholeA") &&
          c159Out.includes("-- argument") &&
          c159Out.includes("-- entire call") &&
          c159Out.includes("-- argS") &&
          c159Out.includes("-- wholeS"),
        `§4 c159 sig_ret_type token-stream guard merged call comments:\n${c159Out}`,
      );

      const c159Dir = join(tmp, "c159_proj");
      writeProjFile(c159Dir, "src/C159Fmt.tt", c159Src);
      const c159Pre = runBin(bin, ["check", c159Dir]);
      check(c159Pre.status === 0, `§4 c159 pre-fmt tautc check failed:\n${c159Pre.stderr}\n${c159Pre.stdout}`);
      check(runBin(bin, ["fmt", "--write", join(c159Dir, "src/C159Fmt.tt")]).status === 0, `§4 c159 fmt --write failed`);
      const c159Post = runBin(bin, ["check", c159Dir]);
      check(c159Post.status === 0, `§4 c159 post-fmt tautc check failed:\n${c159Post.stderr}\n${c159Post.stdout}`);
      check(runBin(bin, ["fmt", "--check", join(c159Dir, "src/C159Fmt.tt")]).status === 0, `§4 c159 fmt --check after write must pass`);

      const c159LspDir = join(tmp, "c159_lsp");
      writeProjFile(c159LspDir, "src/C159Fmt.tt", c159Src);
      const c159Lsp = new LspClient(bin, ["--stdio"]);
      try {
        await c159Lsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(c159LspDir).href, capabilities: {} });
        c159Lsp.notify("initialized", {});
        const c159Uri = pathToFileURL(join(c159LspDir, "src/C159Fmt.tt")).href;
        c159Lsp.notify("textDocument/didOpen", { textDocument: { uri: c159Uri, languageId: "taut", version: 1, text: c159Src } });
        await c159Lsp.waitForNotification("textDocument/publishDiagnostics");
        const c159FmtResp = await c159Lsp.request("textDocument/formatting", {
          textDocument: { uri: c159Uri },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(c159FmtResp.result) && c159FmtResp.result[0]?.newText === c159Out, `§4 c159 LSP formatting diverged from CLI fmt`);
        await c159Lsp.request("shutdown", null);
        c159Lsp.notify("exit", null);
        await c159Lsp.waitForExit();
      } finally {
        c159Lsp.kill();
      }

      // Commit 160: `is_lparen_delim_head` guard in `is_redundant_outer_lparen`, `saw_arrow = false` on `Eq`/`FatArrow` for `opaque type Mapper` (CLI + LSP + `tautc check`)
      const c160Src = [
        `module C160Fmt`,
        `realm shared`,
        `pub opaque type Mapper = fn(Int) -> Array(`,
        `  Int, -- elements`,
        `)`,
        `pub fn a_fn(`,
        `  a: (Array(((Int), ())), Int),`,
        `  b: Int, -- count`,
        `) -> Int = b`,
        `pub fn o_d(`,
        `  handlers: Array(((fn(Int) -> Int), Text, Int)), -- dispatch table`,
        `  q: Int, -- tail`,
        `) -> Int = q`,
        `pub fn o_g(`,
        `  k: fn((((Int), (Int)), (Int, Int))) -> Int, -- about k`,
        `  q: Int, -- about q`,
        `) -> Int = {`,
        `  -- body note`,
        `  q`,
        `}`,
        `pub fn o_h(`,
        `  k: (Array(((Int), Int, Int)), fn() -> Int, Int), -- about hk`,
        `) -> Int = {`,
        `  -- body h`,
        `  0`,
        `}`,
        `pub struct Box(t) { v: t }`,
        `pub struct S {`,
        `  items: Array(((Int), (Int, Int))), -- field_items`,
        `  boxed: Box(((Bool), (Int, Int))), -- field_boxed`,
        `}`,
        `pub fn n_p(`,
        `  a: Array(((Int), (Int, Int))), -- param_a`,
        `  b: Box(((Int), Array(Int))), -- param_b`,
        `) -> Int = 0`,
        ``,
      ].join("\n");
      const c160f1 = runBin(bin, ["fmt"], { input: c160Src });
      const c160f2 = runBin(bin, ["fmt"], { input: c160f1.stdout });
      check(c160f1.status === 0 && c160f2.status === 0 && c160f1.stdout === c160f2.stdout, `§4 c160 fmt failed or not idempotent:\n${c160f1.stderr}\n${c160f1.stdout}`);
      const c160Out = c160f1.stdout;
      check(c160Out.includes("-> Array(Int)  -- elements"), `§4 c160 opaque type Mapper return-type comment drifted:\n${c160Out}`);
      check(c160Out.includes("b: Int,  -- count\n"), `§4 c160 a_fn count comment drifted:\n${c160Out}`);
      check(
        c160Out.includes("-- dispatch table\n") &&
          c160Out.includes("q: Int,  -- tail\n") &&
          c160Out.includes("-- about k\n") &&
          c160Out.includes("q: Int,  -- about q\n") &&
          c160Out.includes("-- body note\n  q") &&
          c160Out.includes("-- about hk\n") &&
          c160Out.includes("-- body h\n  0"),
        `§4 c160 opus delim-head comments drifted:\n${c160Out}`,
      );
      check(
        c160Out.includes("-- field_items\n") &&
          c160Out.includes("-- field_boxed\n") &&
          c160Out.includes("-- param_a\n") &&
          c160Out.includes("-- param_b\n"),
        `§4 c160 neon delim-head comments drifted:\n${c160Out}`,
      );

      const c160Dir = join(tmp, "c160_proj");
      writeProjFile(c160Dir, "src/C160Fmt.tt", c160Src);
      const c160Pre = runBin(bin, ["check", c160Dir]);
      check(c160Pre.status === 0, `§4 c160 pre-fmt tautc check failed:\n${c160Pre.stderr}\n${c160Pre.stdout}`);
      check(runBin(bin, ["fmt", "--write", join(c160Dir, "src/C160Fmt.tt")]).status === 0, `§4 c160 fmt --write failed`);
      const c160Post = runBin(bin, ["check", c160Dir]);
      check(c160Post.status === 0, `§4 c160 post-fmt tautc check failed:\n${c160Post.stderr}\n${c160Post.stdout}`);
      check(runBin(bin, ["fmt", "--check", join(c160Dir, "src/C160Fmt.tt")]).status === 0, `§4 c160 fmt --check after write must pass`);

      const c160LspDir = join(tmp, "c160_lsp");
      writeProjFile(c160LspDir, "src/C160Fmt.tt", c160Src);
      const c160Lsp = new LspClient(bin, ["--stdio"]);
      try {
        await c160Lsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(c160LspDir).href, capabilities: {} });
        c160Lsp.notify("initialized", {});
        const c160Uri = pathToFileURL(join(c160LspDir, "src/C160Fmt.tt")).href;
        c160Lsp.notify("textDocument/didOpen", { textDocument: { uri: c160Uri, languageId: "taut", version: 1, text: c160Src } });
        await c160Lsp.waitForNotification("textDocument/publishDiagnostics");
        const c160FmtResp = await c160Lsp.request("textDocument/formatting", {
          textDocument: { uri: c160Uri },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(c160FmtResp.result) && c160FmtResp.result[0]?.newText === c160Out, `§4 c160 LSP formatting diverged from CLI fmt`);
        await c160Lsp.request("shutdown", null);
        c160Lsp.notify("exit", null);
        await c160Lsp.waitForExit();
      } finally {
        c160Lsp.kill();
      }

      // Commit 161: `has_cmt_on_fmt_tok[fi + 1]` guard in `only_added_rparen` preserving comment order & preventing merge (CLI + LSP + `tautc check`)
      const c161Src = [
        `module C161Fmt`,
        `realm server`,
        `pub error E = | Bad`,
        `pub opaque type MCtrl = fn(Int) -> Array(`,
        `  Int, -- el_ctrl`,
        `)`,
        `pub opaque type MOrd = fn(Int) -> Array(`,
        `  Int, -- el_ord`,
        `  -- note_ord`,
        `)`,
        `pub opaque type MMrg = fn(Int) -> Array(`,
        `  Int, -- el_mrg`,
        `) -- mapper`,
        `pub fn f_ord() -> Array(`,
        `  Int, -- f_el_ord`,
        `  -- f_note_ord`,
        `) = []`,
        `pub fn f_mrg() -> Array(`,
        `  Int, -- f_el_mrg`,
        `) -- f_mapper`,
        `= []`,
        `pub fn g(k: fn(a) -> a) -> fn(a) -> a -- identity`,
        `  requires true`,
        `  fails E`,
        `= k`,
        `pub fn f_tri(`,
        `  x: Int,`,
        `) -> Array(`,
        `  Int, -- el`,
        `  -- note`,
        `) -- whole`,
        `= []`,
        `pub fn f_no_note(`,
        `  x: Int,`,
        `) -> Array(`,
        `  Int, -- el2`,
        `) -- whole2`,
        `= []`,
        `pub fn f_no_whole(`,
        `  x: Int,`,
        `) -> Array(`,
        `  Int, -- el3`,
        `  -- note3`,
        `) = []`,
        `pub fn f_nest(`,
        `  x: Int,`,
        `) -> Array(Array(`,
        `  Int, -- el4`,
        `)) -- whole4`,
        `= []`,
        `pub fn f_id(`,
        `  x: Int,`,
        `) -> -- f_identity`,
        `  Int`,
        `= x`,
        ``,
      ].join("\n");
      const c161f1 = runBin(bin, ["fmt"], { input: c161Src });
      const c161f2 = runBin(bin, ["fmt"], { input: c161f1.stdout });
      check(c161f1.status === 0 && c161f2.status === 0 && c161f1.stdout === c161f2.stdout, `§4 c161 fmt failed or not idempotent:\n${c161f1.stderr}\n${c161f1.stdout}`);
      const c161Out = c161f1.stdout;
      check(c161Out.includes("pub opaque type MCtrl = fn(Int) -> Array(Int)  -- el_ctrl\n"), `§4 c161 single-comment control drifted:\n${c161Out}`);
      check(c161Out.includes("-- el_ord\n-- note_ord\npub opaque type MOrd = fn(Int) -> Array(Int)\n"), `§4 c161 opaque type comment order reversed:\n${c161Out}`);
      check(c161Out.includes("-- el_mrg\npub opaque type MMrg = fn(Int) -> Array(Int)  -- mapper\n") && !c161Out.includes("-- el_mrg  -- mapper"), `§4 c161 opaque type closing comment merged:\n${c161Out}`);
      check(c161Out.includes("-- f_el_ord\n-- f_note_ord\npub fn f_ord() -> Array(Int)\n= []\n"), `§4 c161 fn comment order reversed:\n${c161Out}`);
      check(c161Out.includes("-- f_el_mrg\npub fn f_mrg() -> Array(Int)  -- f_mapper\n= []\n") && !c161Out.includes("-- f_el_mrg  -- f_mapper"), `§4 c161 fn closing comment merged:\n${c161Out}`);
      check(c161Out.includes("-> (fn(a) -> a)  -- identity\n"), `§4 c161 FnTy return-type identity comment drifted:\n${c161Out}`);
      check(
        c161Out.includes("  x: Int,\n-- el\n-- note\n) -> Array(Int)  -- whole\n") &&
          !c161Out.includes("-- el  -- note") &&
          !c161Out.includes("-- note  -- whole") &&
          c161Out.includes("  x: Int,\n-- el2\n) -> Array(Int)  -- whole2\n") &&
          !c161Out.includes("-- el2  -- whole2") &&
          c161Out.includes("  x: Int,\n-- el3\n-- note3\n) -> Array(Int)\n") &&
          !c161Out.includes("-- el3  -- note3") &&
          c161Out.includes("  x: Int,\n-- el4\n) -> Array(Array(Int))  -- whole4\n") &&
          !c161Out.includes("-- el4  -- whole4") &&
          c161Out.includes(") -> Int  -- f_identity\n"),
        `§4 c161 multi-param ') -> Array(...)' comments merged or reversed:\n${c161Out}`,
      );

      const c161Dir = join(tmp, "c161_proj");
      writeProjFile(c161Dir, "src/C161Fmt.tt", c161Src);
      const c161Pre = runBin(bin, ["check", c161Dir]);
      check(c161Pre.status === 0, `§4 c161 pre-fmt tautc check failed:\n${c161Pre.stderr}\n${c161Pre.stdout}`);
      check(runBin(bin, ["fmt", "--write", join(c161Dir, "src/C161Fmt.tt")]).status === 0, `§4 c161 fmt --write failed`);
      const c161Post = runBin(bin, ["check", c161Dir]);
      check(c161Post.status === 0, `§4 c161 post-fmt tautc check failed:\n${c161Post.stderr}\n${c161Post.stdout}`);
      check(runBin(bin, ["fmt", "--check", join(c161Dir, "src/C161Fmt.tt")]).status === 0, `§4 c161 fmt --check after write must pass`);

      const c161LspDir = join(tmp, "c161_lsp");
      writeProjFile(c161LspDir, "src/C161Fmt.tt", c161Src);
      const c161Lsp = new LspClient(bin, ["--stdio"]);
      try {
        await c161Lsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(c161LspDir).href, capabilities: {} });
        c161Lsp.notify("initialized", {});
        const c161Uri = pathToFileURL(join(c161LspDir, "src/C161Fmt.tt")).href;
        c161Lsp.notify("textDocument/didOpen", { textDocument: { uri: c161Uri, languageId: "taut", version: 1, text: c161Src } });
        await c161Lsp.waitForNotification("textDocument/publishDiagnostics");
        const c161FmtResp = await c161Lsp.request("textDocument/formatting", {
          textDocument: { uri: c161Uri },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(c161FmtResp.result) && c161FmtResp.result[0]?.newText === c161Out, `§4 c161 LSP formatting diverged from CLI fmt`);
        await c161Lsp.request("shutdown", null);
        c161Lsp.notify("exit", null);
        await c161Lsp.waitForExit();
      } finally {
        c161Lsp.kill();
      }

      // Commit 162: strict O(N) `ret_cmt_count` (no merge, no reversal, lone own-line `-- elements` inline, 16,384-element tuple < 30 ms)
      const c162Src = [
        `module C162Fmt`,
        `realm server`,
        `pub error E = | Bad`,
        `pub fn f_ord(`,
        `  x: Int,`,
        `) -> Array(`,
        `  -- first`,
        `  Int,`,
        `  -- second`,
        `) = []`,
        `pub fn f_lone(`,
        `  x: Int,`,
        `) -> Array(`,
        `  Int,`,
        `  -- elements`,
        `) = []`,
        `pub fn f_lw(`,
        `  x: Int,`,
        `) -> Array(`,
        `  -- el`,
        `  Int,`,
        `) -- whole`,
        `= []`,
        `pub fn f_tup(`,
        `  x: Int,`,
        `) -> (`,
        `  Int, -- first_t`,
        `  Int, -- second_t`,
        `) = (x, x)`,
        `pub fn f_dbl(`,
        `  x: Int,`,
        `) -> Array(`,
        `  -- a`,
        `  -- b`,
        `  Int,`,
        `) = []`,
        `pub fn f_rd(`,
        `  x: Int,`,
        `) ->`,
        `  -- ret_doc`,
        `  Array(`,
        `    Int, -- el_rd`,
        `    -- note_rd`,
        `  ) -- whole_rd`,
        `= []`,
        `pub fn f_nn(`,
        `  x: Int,`,
        `) -> Array(Array(`,
        `  -- before_nn`,
        `  Int,`,
        `  -- note_nn`,
        `)) -- whole_nn`,
        `= []`,
        `pub fn f_fn(`,
        `  x: Int,`,
        `) -> fn(`,
        `  -- arg_doc`,
        `  Int,`,
        `  -- arg_end`,
        `) -> Int = fn(y) => y`,
        `pub fn f_ar(`,
        `  x: Int,`,
        `)`,
        `  -- arrow_doc`,
        `  -> Array(`,
        `    Int, -- el_ar`,
        `    -- end_doc`,
        `  ) -- whole_ar`,
        `= []`,
        `pub opaque type MSingle = fn(Int) -> Array(`,
        `  Int, -- elements_m`,
        `)`,
        `pub opaque type MOrd = fn(Int) -> Array(`,
        `  Int, -- el_o`,
        `  -- second note`,
        `)`,
        `pub opaque type MMrg = fn(Int) -> Array(`,
        `  Int, -- el_m`,
        `) -- mapper`,
        `pub fn g(k: fn(a) -> a) -> fn(a) -> a -- identity`,
        `  requires true`,
        `  fails E`,
        `= k`,
        ``,
      ].join("\n");
      const c162f1 = runBin(bin, ["fmt"], { input: c162Src });
      const c162f2 = runBin(bin, ["fmt"], { input: c162f1.stdout });
      check(c162f1.status === 0 && c162f2.status === 0 && c162f1.stdout === c162f2.stdout, `§4 c162 fmt failed or not idempotent:\n${c162f1.stderr}\n${c162f1.stdout}`);
      const c162Out = c162f1.stdout;
      check(
        c162Out.includes("  x: Int,\n-- first\n-- second\n) -> Array(Int)\n") &&
          c162Out.includes("  x: Int,\n) -> Array(Int)  -- elements\n") &&
          c162Out.includes("  x: Int,\n-- el\n) -> Array(Int)  -- whole\n") &&
          c162Out.includes("  x: Int,\n-- first_t\n-- second_t\n) -> (Int, Int)\n") &&
          c162Out.includes("  x: Int,\n-- a\n-- b\n) -> Array(Int)\n") &&
          c162Out.includes("  x: Int,\n-- ret_doc\n-- el_rd\n-- note_rd\n) -> Array(Int)  -- whole_rd\n") &&
          c162Out.includes("  x: Int,\n-- before_nn\n-- note_nn\n) -> Array(Array(Int))  -- whole_nn\n") &&
          c162Out.includes("  x: Int,\n-- arg_doc\n-- arg_end\n) -> fn(Int) -> Int\n") &&
          c162Out.includes("  x: Int,\n-- arrow_doc\n-- el_ar\n-- end_doc\n) -> Array(Int)  -- whole_ar\n") &&
          c162Out.includes("pub opaque type MSingle = fn(Int) -> Array(Int)  -- elements_m\n") &&
          c162Out.includes("-- el_o\n-- second note\npub opaque type MOrd = fn(Int) -> Array(Int)\n") &&
          c162Out.includes("-- el_m\npub opaque type MMrg = fn(Int) -> Array(Int)  -- mapper\n") &&
          c162Out.includes("-> (fn(a) -> a)  -- identity\n"),
        `§4 c162 ret_cmt_count formatting drifted:\n${c162Out}`,
      );

      const c162Dir = join(tmp, "c162_proj");
      writeProjFile(c162Dir, "src/C162Fmt.tt", c162Src);
      const c162Pre = runBin(bin, ["check", c162Dir]);
      check(c162Pre.status === 0, `§4 c162 pre-fmt tautc check failed:\n${c162Pre.stderr}\n${c162Pre.stdout}`);
      check(runBin(bin, ["fmt", "--write", join(c162Dir, "src/C162Fmt.tt")]).status === 0, `§4 c162 fmt --write failed`);
      const c162Post = runBin(bin, ["check", c162Dir]);
      check(c162Post.status === 0, `§4 c162 post-fmt tautc check failed:\n${c162Post.stderr}\n${c162Post.stdout}`);
      check(runBin(bin, ["fmt", "--check", join(c162Dir, "src/C162Fmt.tt")]).status === 0, `§4 c162 fmt --check after write must pass`);

      const c162LspDir = join(tmp, "c162_lsp");
      writeProjFile(c162LspDir, "src/C162Fmt.tt", c162Src);
      const c162Lsp = new LspClient(bin, ["--stdio"]);
      try {
        await c162Lsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(c162LspDir).href, capabilities: {} });
        c162Lsp.notify("initialized", {});
        const c162Uri = pathToFileURL(join(c162LspDir, "src/C162Fmt.tt")).href;
        c162Lsp.notify("textDocument/didOpen", { textDocument: { uri: c162Uri, languageId: "taut", version: 1, text: c162Src } });
        await c162Lsp.waitForNotification("textDocument/publishDiagnostics");
        const c162FmtResp = await c162Lsp.request("textDocument/formatting", {
          textDocument: { uri: c162Uri },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(c162FmtResp.result) && c162FmtResp.result[0]?.newText === c162Out, `§4 c162 LSP formatting diverged from CLI fmt`);
        await c162Lsp.request("shutdown", null);
        c162Lsp.notify("exit", null);
        await c162Lsp.waitForExit();
      } finally {
        c162Lsp.kill();
      }

      // O(N) perf check: 16,384-element commented tuple must format in < 30 ms! (use single-line? multiline 16384 items)
      const tupItems = Array.from({ length: 16384 }, (_, i) => `  ${i}, -- c${i}`).join("\n");
      const bigTupSrc = `module BigTup\nrealm shared\npub fn t() -> Int = {\n  let x = (\n${tupItems}\n  )\n  0\n}\n`;
      const tb0 = performance.now();
      const bigTupRes = runBin(bin, ["fmt"], { input: bigTupSrc });
      const bigTupMs = performance.now() - tb0;
      check(bigTupRes.status === 0 && bigTupMs < 30, `§4 c162 16,384-elem commented tuple took ${bigTupMs.toFixed(1)} ms (status=${bigTupRes.status})`);

      // Commit 163: universal O(N) `last_cmt_on_line` monotonicity & no-merge guard (Astra stripped-paren + Opus folded `uses {}` on multi-param/0-param `fn` & `opaque type`)
      const c163Src = [
        `module C163Fmt`,
        `realm server`,
        `pub error E = | Bad`,
        `pub fn af(x: Int) -> (Int -- first`,
        `  -- second`,
        `) = x`,
        `pub opaque type O = fn(Int) -> (Int -- ofirst`,
        `  -- osecond`,
        `)`,
        `pub opaque type O2 = fn(Int) -> (Int -- o2first`,
        `) -- o2second`,
        `pub fn f(`,
        `  x: Int,`,
        `) -> fn(Int) -> Int`,
        `  fails E -- may fail`,
        `  -- pure otherwise`,
        `  uses {}`,
        `= fn(y) => y`,
        `pub fn g_fold(`,
        `  x: Int,`,
        `) -> fn(Int) -> Int`,
        `  fails E -- c0`,
        `  uses {} -- c1`,
        `= fn(y) => y`,
        `pub fn g0() -> fn(Int) -> Int`,
        `  fails E -- z0`,
        `  -- z1`,
        `  uses {}`,
        `= fn(y) => y`,
        `pub fn g0e() -> fn(Int) -> Int`,
        `  fails E -- ze0`,
        `  uses {} -- ze1`,
        `= fn(y) => y`,
        `pub opaque type OFn = fn(Int) -> Int`,
        `  fails E -- op0`,
        `  -- op1`,
        `  uses {}`,
        `pub opaque type OFnE = fn(Int) -> Int`,
        `  fails E -- ope0`,
        `  uses {} -- ope1`,
        ``,
      ].join("\n");
      const c163f1 = runBin(bin, ["fmt"], { input: c163Src });
      const c163f2 = runBin(bin, ["fmt"], { input: c163f1.stdout });
      check(c163f1.status === 0 && c163f2.status === 0 && c163f1.stdout === c163f2.stdout, `§4 c163 fmt failed or not idempotent:\n${c163f1.stderr}\n${c163f1.stdout}`);
      const c163Out = c163f1.stdout;
      check(
        c163Out.includes("  x: Int,\n-- first\n-- second\n) -> Int\n") &&
          !c163Out.includes("-- first  -- second") &&
          c163Out.includes("-- ofirst\n-- osecond\npub opaque type O = fn(Int) -> Int\n") &&
          !c163Out.includes("-- ofirst  -- osecond") &&
          c163Out.includes("-- o2first\npub opaque type O2 = fn(Int) -> Int  -- o2second\n") &&
          !c163Out.includes("-- o2first  -- o2second") &&
          c163Out.includes("-- may fail\n-- pure otherwise\n) -> fn(Int) -> Int fails E\n") &&
          !c163Out.includes("-- may fail  -- pure otherwise") &&
          c163Out.includes("-- c0\n) -> fn(Int) -> Int fails E  -- c1\n") &&
          !c163Out.includes("-- c0  -- c1") &&
          c163Out.includes("-- z0\n-- z1\npub fn g0() -> fn(Int) -> Int fails E\n") &&
          !c163Out.includes("-- z0  -- z1") &&
          c163Out.includes("-- ze0\npub fn g0e() -> fn(Int) -> Int fails E  -- ze1\n") &&
          !c163Out.includes("-- ze0  -- ze1") &&
          c163Out.includes("-- op0\n-- op1\npub opaque type OFn = fn(Int) -> Int fails E\n") &&
          !c163Out.includes("-- op0  -- op1") &&
          c163Out.includes("-- ope0\npub opaque type OFnE = fn(Int) -> Int fails E  -- ope1\n") &&
          !c163Out.includes("-- ope0  -- ope1"),
        `§4 c163 last_cmt_on_line ordering/no-merge drifted:\n${c163Out}`,
      );

      const c163Dir = join(tmp, "c163_proj");
      writeProjFile(c163Dir, "src/C163Fmt.tt", c163Src);
      const c163Pre = runBin(bin, ["check", c163Dir]);
      check(c163Pre.status === 0, `§4 c163 pre-fmt tautc check failed:\n${c163Pre.stderr}\n${c163Pre.stdout}`);
      check(runBin(bin, ["fmt", "--write", join(c163Dir, "src/C163Fmt.tt")]).status === 0, `§4 c163 fmt --write failed`);
      const c163Post = runBin(bin, ["check", c163Dir]);
      check(c163Post.status === 0, `§4 c163 post-fmt tautc check failed:\n${c163Post.stderr}\n${c163Post.stdout}`);
      check(runBin(bin, ["fmt", "--check", join(c163Dir, "src/C163Fmt.tt")]).status === 0, `§4 c163 fmt --check after write must pass`);

      const c163LspDir = join(tmp, "c163_lsp");
      writeProjFile(c163LspDir, "src/C163Fmt.tt", c163Src);
      const c163Lsp = new LspClient(bin, ["--stdio"]);
      try {
        await c163Lsp.request("initialize", { processId: process.pid, rootUri: pathToFileURL(c163LspDir).href, capabilities: {} });
        c163Lsp.notify("initialized", {});
        const c163Uri = pathToFileURL(join(c163LspDir, "src/C163Fmt.tt")).href;
        c163Lsp.notify("textDocument/didOpen", { textDocument: { uri: c163Uri, languageId: "taut", version: 1, text: c163Src } });
        await c163Lsp.waitForNotification("textDocument/publishDiagnostics");
        const c163FmtResp = await c163Lsp.request("textDocument/formatting", {
          textDocument: { uri: c163Uri },
          options: { tabSize: 2, insertSpaces: true },
        });
        check(Array.isArray(c163FmtResp.result) && c163FmtResp.result[0]?.newText === c163Out, `§4 c163 LSP formatting diverged from CLI fmt`);
        await c163Lsp.request("shutdown", null);
        c163Lsp.notify("exit", null);
        await c163Lsp.waitForExit();
      } finally {
        c163Lsp.kill();
      }

      console.log(`  [§4] tautc init (default, core, async and ui), taut.toml defaults/overrides, fmt & --version: OK`);
    }

    const z3Left = countTestZ3();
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
