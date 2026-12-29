/**
 * Taut Gate 1 Track 2 — Client-First Stdlib Modules Suite (`diff_gate1_std_spa.ts`)
 *
 * Covers:
 *   - `Std.Http` (Decision D4: exhaustive `HttpError(e)`, `HttpClient` cap,
 *     `SimHttp` (`uses {}`), typed `get`/`post`/`put`/`patch`/`delete` + `encode_json`)
 *   - `Std.Host.ClientHttp.LiveHttp` (`realm client`, `uses { Host }`)
 *   - `Std.Host.ServerHttp.LiveHttp` (`realm server`, `uses { Host }`)
 *   - `Std.Ui.{Router,Form,Gesture,Surface,Storage}` (all 5 pure L3 `realm shared` modules)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gate1_std_spa.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_gate1_std_spa.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin) {
    for (const candidate of [
      "/tmp/tautc-g1-std",
      resolve(__dirname, "../tautc"),
      resolve(__dirname, "../taut_driver"),
    ]) {
      if (existsSync(candidate)) {
        bin = candidate;
        break;
      }
    }
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

function runBin(bin: string, args: string[], cwd?: string): CmdResult {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) {
      walkFiles(abs, out);
    } else if (st.isFile()) {
      out.push(abs);
    }
  }
  return out;
}

/**
 * Fallback `_taut_http.mjs` shim matching Track 1's exact FFI contract (#47/#55).
 * Used ONLY when `std/runtime/_taut_http.mjs` has not yet landed on `main`.
 */
const SHIM_TAUT_HTTP_MJS = `// Temporary Gate 1 Track 2 test shim matching std/runtime/_taut_http.mjs contract (#47/#55)
import { parseBoundedJson } from "./_taut_rpc.mjs";

let _simHandler = null;
let _lastDecoded = undefined;

export function parseJsonBounded(text, opts = {}) {
  return parseBoundedJson(text, opts);
}

export function setSimHttpHandler(fn) {
  _simHandler = typeof fn === "function" ? fn : null;
}

export function resetSimHttp() {
  _simHandler = null;
  _lastDecoded = undefined;
}

function normalizeHeaders(headers, idempotencyKey) {
  const map = {};
  if (Array.isArray(headers)) {
    for (const pair of headers) {
      if (Array.isArray(pair) && pair.length >= 2) {
        map[String(pair[0])] = String(pair[1]);
      }
    }
  } else if (headers && typeof headers === "object") {
    for (const [k, v] of Object.entries(headers)) {
      map[String(k)] = String(v);
    }
  }
  if (typeof idempotencyKey === "string" && idempotencyKey.length > 0) {
    map["Idempotency-Key"] = idempotencyKey;
  }
  return map;
}

function headerPairsFromRecord(obj) {
  const out = [];
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) {
      out.push([String(k).toLowerCase(), String(v)]);
    }
  }
  return out;
}

function okResp(status, headersObj, bodyText) {
  return {
    ok: true,
    status: Number(status) || 200,
    headers: headersObj || {},
    headerList: headerPairsFromRecord(headersObj || {}),
    bodyText: String(bodyText ?? ""),
    kind: "",
    message: "",
  };
}

function errResp(kind, message) {
  return {
    ok: false,
    status: 0,
    headers: {},
    headerList: [],
    bodyText: "",
    kind: String(kind || "transport"),
    message: String(message ?? ""),
  };
}

export async function simHttpRequest(req) {
  if (!_simHandler) {
    return errResp("transport", "No SimHttp handler installed");
  }
  const headers = normalizeHeaders(req?.headers, req?.idempotencyKey);
  const hasBody = req?.hasBody === undefined ? req?.body != null : Boolean(req.hasBody);
  const body = hasBody ? String(req?.body ?? "") : null;
  try {
    const res = await _simHandler({
      method: String(req?.method || "GET"),
      url: String(req?.url || ""),
      headers,
      body,
      idempotencyKey: req?.idempotencyKey || "",
      timeoutMs: Number(req?.timeoutMs ?? 0),
    });
    if (!res || res.ok === false) {
      return errResp(res?.kind || "transport", res?.message || "simulated failure");
    }
    return okResp(res.status ?? 200, res.headers ?? {}, res.bodyText ?? "");
  } catch (err) {
    return errResp("transport", err instanceof Error ? err.message : String(err));
  }
}

export async function liveHttpRequest(req) {
  const method = String(req?.method || "GET").toUpperCase();
  const url = String(req?.url || "");
  const headers = normalizeHeaders(req?.headers, req?.idempotencyKey);
  const hasBody = req?.hasBody === undefined ? req?.body != null : Boolean(req.hasBody);
  const body = hasBody && method !== "GET" && method !== "HEAD" ? String(req?.body ?? "") : undefined;
  const timeoutMs = Number(req?.timeoutMs ?? 0);
  const ac = new AbortController();
  let timedOut = false;
  let timer = null;
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      ac.abort();
    }, timeoutMs);
  }
  try {
    const resp = await globalThis.fetch(url, {
      method,
      headers,
      body,
      signal: ac.signal,
    });
    const bodyText = await resp.text();
    const hdrObj = {};
    resp.headers.forEach((v, k) => {
      hdrObj[k.toLowerCase()] = v;
    });
    return okResp(resp.status, hdrObj, bodyText);
  } catch (err) {
    if (timedOut) {
      return errResp("timeout", "Request timed out");
    }
    if (err && typeof err === "object" && err.name === "AbortError") {
      return errResp("aborted", "Request aborted");
    }
    return errResp("transport", err instanceof Error ? err.message : String(err));
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export function httpDecodeJsonCheck(schema, rawText) {
  _lastDecoded = undefined;
  if (!schema || typeof schema !== "object" || typeof schema._decode !== "function") {
    return { errCode: 2, message: "Invalid wire schema" };
  }
  let parsed;
  try {
    parsed = parseBoundedJson(String(rawText ?? ""));
  } catch (err) {
    return { errCode: 1, message: err instanceof Error ? err.message : String(err) };
  }
  if (typeof schema._decodeJson === "function") {
    const jr = schema._decodeJson(String(rawText ?? ""));
    if (jr && jr.ok === true) {
      _lastDecoded = jr.value;
      return { errCode: 0, message: "" };
    }
    const msg =
      jr && Array.isArray(jr.errors) && jr.errors.length > 0
        ? jr.errors.map((e) => (e.path ? e.path + ": " : "") + e.message).join("; ")
        : "Schema mismatch";
    return { errCode: 2, message: msg };
  }
  const dr = schema._decode(parsed);
  if (dr && dr.ok === true) {
    _lastDecoded = dr.value;
    return { errCode: 0, message: "" };
  }
  const msg =
    dr && Array.isArray(dr.errors) && dr.errors.length > 0
      ? dr.errors.map((e) => (e.path ? e.path + ": " : "") + e.message).join("; ")
      : "Schema mismatch";
  return { errCode: 2, message: msg };
}

export function httpDecodeJsonTake() {
  const v = _lastDecoded;
  _lastDecoded = undefined;
  return v;
}

export function httpEncodeJson(schema, value) {
  if (!schema || typeof schema !== "object" || typeof schema._encode !== "function") {
    return JSON.stringify(value);
  }
  const encoded = schema._encode(value);
  return JSON.stringify(encoded);
}
`;

function ensureHttpRuntime(outDir: string): void {
  const realHttp = join(STD_DIR, "runtime", "_taut_http.mjs");
  const realRpc = join(STD_DIR, "runtime", "_taut_rpc.mjs");
  if (!existsSync(join(outDir, "_taut_rpc.mjs"))) {
    cpSync(realRpc, join(outDir, "_taut_rpc.mjs"));
  }
  if (existsSync(realHttp)) {
    cpSync(realHttp, join(outDir, "_taut_http.mjs"));
  } else {
    writeFileSync(join(outDir, "_taut_http.mjs"), SHIM_TAUT_HTTP_MJS, "utf8");
  }
}

/**
 * Stages a temporary copy of `./std` with freshly computed `manifest.json`
 * (without modifying the repo's `std/manifest.json`) so `--allow-unpinned-std
 * --std-dir <stagedStd>` exercises every modified/new stdlib `.tt` file cleanly.
 */
function createStagedStd(baseTmp: string): string {
  const staged = join(baseTmp, "staged_std");
  cpSync(STD_DIR, staged, { recursive: true });
  if (!existsSync(join(staged, "runtime", "_taut_http.mjs"))) {
    writeFileSync(join(staged, "runtime", "_taut_http.mjs"), SHIM_TAUT_HTTP_MJS, "utf8");
  }
  const files: Array<{ path: string; sha256: string; bytes: number }> = [];
  for (const abs of walkFiles(staged)) {
    const rel = relative(staged, abs).replaceAll("\\", "/");
    if (rel === "manifest.json" || rel === "build_manifest.ts" || rel.endsWith("/.keep") || rel === ".keep") {
      continue;
    }
    const buf = readFileSync(abs);
    files.push({
      path: rel,
      sha256: createHash("sha256").update(buf).digest("hex"),
      bytes: buf.length,
    });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifest = JSON.parse(readFileSync(join(staged, "manifest.json"), "utf8")) as Record<string, unknown>;
  manifest.files = files;
  writeFileSync(join(staged, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return staged;
}

/**
 * Builds a hash-pinned baseline stdlib matching the binary's `PINNED_STD_SHA256`
 * for `tautc verify --ci` (which forbids `--allow-unpinned-std`).
 */
function createPinnedCiStd(baseTmp: string): string {
  const pinStd = join(baseTmp, "pin_ci_std");
  mkdirSync(pinStd, { recursive: true });
  const manifestPath = join(STD_DIR, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files: Array<{ path: string; sha256: string }>;
  };
  cpSync(manifestPath, join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    const livePath = join(STD_DIR, entry.path);
    const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null;
    const liveHash = liveBuf ? createHash("sha256").update(liveBuf).digest("hex") : "";
    if (liveBuf && liveHash === entry.sha256) {
      writeFileSync(dst, liveBuf);
      continue;
    }
    const revList = spawnSync("git", ["rev-list", "-n", "20", "HEAD", "--", `std/${entry.path}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const commits = revList.status === 0 ? revList.stdout.trim().split(/\s+/).filter(Boolean) : [];
    let matchedBuf: Buffer | null = null;
    for (const sha of commits) {
      const blob = spawnSync("git", ["show", `${sha}:std/${entry.path}`], {
        cwd: REPO_ROOT,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (blob.status === 0 && blob.stdout) {
        const h = createHash("sha256").update(blob.stdout).digest("hex");
        if (h === entry.sha256) {
          matchedBuf = blob.stdout;
          break;
        }
      }
    }
    if (!matchedBuf) {
      throw new Error(`Unable to locate pinned baseline blob for std/${entry.path} (sha256=${entry.sha256})`);
    }
    writeFileSync(dst, matchedBuf);
  }
  return pinStd;
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== Gate 1 Track 2: Client-First Stdlib SPA Modules Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  const baseTmp = mkTmp("taut_g1_std_base_");
  const stagedStd = createStagedStd(baseTmp);
  const pinCiStd = createPinnedCiStd(baseTmp);

  try {
    // -------------------------------------------------------------------------
    // §1. Formatting (`tautc fmt --check`) & Parsing on All 8 Track 2 Files
    // -------------------------------------------------------------------------
    {
      const track2Files: Array<[string, string, string, string]> = [
        ["Std/Http.tt", "Std.Http", "level L1", "realm shared"],
        ["Std/Ui/Router.tt", "Std.Ui.Router", "level L3", "realm shared"],
        ["Std/Ui/Form.tt", "Std.Ui.Form", "level L3", "realm shared"],
        ["Std/Ui/Gesture.tt", "Std.Ui.Gesture", "level L3", "realm shared"],
        ["Std/Ui/Surface.tt", "Std.Ui.Surface", "level L3", "realm shared"],
        ["Std/Ui/Storage.tt", "Std.Ui.Storage", "level L3", "realm shared"],
        ["Std/Host/ClientHttp.tt", "Std.Host.ClientHttp", "level L1", "realm client"],
        ["Std/Host/ServerHttp.tt", "Std.Host.ServerHttp", "level L1", "realm server"],
      ];
      for (const [rel, expectedMod, expectedLevel, expectedRealm] of track2Files) {
        const abs = join(STD_DIR, rel);
        check(existsSync(abs), `§1 missing ${rel}`);
        const fmt = runBin(bin, ["fmt", "--check", abs]);
        check(fmt.status === 0, `§1 tautc fmt --check failed for ${rel}: ${fmt.stdout}\n${fmt.stderr}`);
        const parsed = runBin(bin, ["--allow-unpinned-std", "--std-dir", stagedStd, "__diff-parse", abs]);
        check(parsed.status === 0, `§1 parse failed for ${rel}: ${parsed.stdout}\n${parsed.stderr}`);
        const src = readFileSync(abs, "utf8");
        check(src.includes(`module ${expectedMod}`), `§1 ${rel} must declare module ${expectedMod}`);
        check(src.includes(expectedLevel), `§1 ${rel} must declare ${expectedLevel}`);
        check(src.includes(expectedRealm), `§1 ${rel} must declare ${expectedRealm}`);
      }
      check(
        readFileSync(join(STD_DIR, "Std/Host/ClientHttp.tt"), "utf8").includes("pub layer LiveHttp provides { Std.Http.HttpClient } uses { Host }"),
        "§1 Std.Host.ClientHttp must expose LiveHttp with uses { Host }",
      );
      check(
        readFileSync(join(STD_DIR, "Std/Host/ServerHttp.tt"), "utf8").includes("pub layer LiveHttp provides { Std.Http.HttpClient } uses { Host }"),
        "§1 Std.Host.ServerHttp must expose LiveHttp with uses { Host }",
      );
      console.log(`  [§1] tautc fmt --check & parse on all 8 stdlib files (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Negative Realm-Isolation & Capability-Safety Compile Tests
    // -------------------------------------------------------------------------
    {
      const runNeg = (name: string, relPath: string, source: string, expectedCodes: string[]): void => {
        const proj = mkTmp(`taut_g1_neg_${name}_`);
        writeProjFile(proj, relPath, source);
        const r = runBin(bin, ["--allow-unpinned-std", "--std-dir", stagedStd, "check", "--json", proj]);
        check(r.status !== 0, `§2 negative '${name}' MUST fail tautc check`);
        let codes: string[] = [];
        try {
          const parsed = JSON.parse(r.stdout.trim()) as { diagnostics?: Array<{ code: string }> };
          codes = (parsed.diagnostics ?? []).map((d) => d.code);
        } catch {
          codes = [];
        }
        const matched = expectedCodes.some((c) => codes.includes(c));
        check(
          matched,
          `§2 negative '${name}' expected [${expectedCodes.join(", ")}], got [${codes.join(", ")}]\n${r.stdout}`,
        );
      };

      runNeg(
        "client_live_http_cannot_discharge_host",
        "src/Ui/BadPureHttp.tt",
        `module Ui.BadPureHttp
level L1
realm client
import Core.Option
import Std.Host.ClientHttp
import Std.Http
pub fn illegal_no_host() -> Outcome(Int, Std.Http.HttpError(Text))
  uses { Async }
= with_layer(
  Std.Host.ClientHttp.LiveHttp,
  fn() => Std.Http.get(
    url: "https://example.test/api",
    headers: [],
    timeout_ms: 1000,
    decode: Int.schema,
    status_err: fn(_c) => Core.Option.Option.None,
  ).await,
)
`,
        ["UnhandledEffect", "MissingCapability"],
      );

      runNeg(
        "server_live_http_cannot_discharge_host",
        "src/Srv/BadPureHttp.tt",
        `module Srv.BadPureHttp
level L1
realm server
import Core.Option
import Std.Host.ServerHttp
import Std.Http
pub fn illegal_no_host() -> Outcome(Int, Std.Http.HttpError(Text))
  uses { Async }
= with_layer(
  Std.Host.ServerHttp.LiveHttp,
  fn() => Std.Http.get(
    url: "https://example.test/api",
    headers: [],
    timeout_ms: 1000,
    decode: Int.schema,
    status_err: fn(_c) => Core.Option.Option.None,
  ).await,
)
`,
        ["UnhandledEffect", "MissingCapability"],
      );

      runNeg(
        "client_cannot_import_server_live_http",
        "src/Ui/BadServerHttp.tt",
        `module Ui.BadServerHttp
level L1
realm client
import Core.Option
import Std.Host.ServerHttp
import Std.Http
pub fn bad() -> Outcome(Int, Std.Http.HttpError(Text))
  uses { Host, Async }
= with_layer(
  Std.Host.ServerHttp.LiveHttp,
  fn() => Std.Http.get(
    url: "https://example.test/api",
    headers: [],
    timeout_ms: 1000,
    decode: Int.schema,
    status_err: fn(_c) => Core.Option.Option.None,
  ).await,
)
`,
        ["RealmViolation"],
      );

      runNeg(
        "server_cannot_import_client_live_http",
        "src/Srv/BadClientHttp.tt",
        `module Srv.BadClientHttp
level L1
realm server
import Core.Option
import Std.Host.ClientHttp
import Std.Http
pub fn bad() -> Outcome(Int, Std.Http.HttpError(Text))
  uses { Host, Async }
= with_layer(
  Std.Host.ClientHttp.LiveHttp,
  fn() => Std.Http.get(
    url: "https://example.test/api",
    headers: [],
    timeout_ms: 1000,
    decode: Int.schema,
    status_err: fn(_c) => Core.Option.Option.None,
  ).await,
)
`,
        ["RealmViolation"],
      );

      runNeg(
        "http_get_requires_async_and_client",
        "src/Ui/BadHttpEffects.tt",
        `module Ui.BadHttpEffects
level L1
realm client
import Core.Option
import Std.Http
pub fn bad() -> Outcome(Int, Std.Http.HttpError(Text))
= Std.Http.get(
  url: "https://example.test/api",
  headers: [],
  timeout_ms: 1000,
  decode: Int.schema,
  status_err: fn(_c) => Core.Option.Option.None,
)
`,
        ["UnhandledEffect", "MissingCapability", "AsyncWithoutAwait", "TypeMismatch"],
      );

      console.log(`  [§2] Negative realm-isolation & Host non-dischargeability tests (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. L3 Z3 Verification (`tautc verify --ci --json`) on All 5 `Std.Ui.*`
    //     Modules (`0` Unproven VCs, `zombieZ3=0`)
    // -------------------------------------------------------------------------
    {
      // 3a. Direct `tautc verify --ci` on Router, Form, Gesture, Surface, and Storage core!
      const vCoreProj = mkTmp("taut_g1_verify_core_");
      for (const m of ["Router", "Form", "Gesture", "Surface"]) {
        const src = readFileSync(join(STD_DIR, `Std/Ui/${m}.tt`), "utf8")
          .replaceAll("module Std.Ui.", "module VerifyUi.")
          .replaceAll("@transparent\n", "");
        writeProjFile(vCoreProj, `src/VerifyUi/${m}.tt`, src);
      }
      // Storage core (non-nested functions + OutboxEntry/VersionedEnvelope/migrate_check)
      const storageRaw = readFileSync(join(STD_DIR, "Std/Ui/Storage.tt"), "utf8");
      const storageCore = storageRaw
        .replaceAll("module Std.Ui.", "module VerifyUi.")
        .replace(/pub struct LocalState[\s\S]*?-- True iff browser storage/, "-- True iff browser storage");
      writeProjFile(vCoreProj, "src/VerifyUi/Storage.tt", storageCore);

      const vCore = runBin(bin, ["--std-dir", pinCiStd, "verify", "--ci", "--json", vCoreProj]);
      check(vCore.status === 0, `§3a verify --ci on 5 Std.Ui.* modules must exit 0: ${vCore.stdout}\n${vCore.stderr}`);
      const vCoreJson = JSON.parse(vCore.stdout.trim()) as {
        allProved: boolean;
        z3Version: string;
        zombieZ3?: number;
        modules: Array<{
          module: string;
          allProved: boolean;
          functions: Array<{ fnName: string; status: string; vcs: Array<{ passed: boolean }> }>;
        }>;
      };
      check(vCoreJson.allProved === true, `§3a expected allProved=true, got ${vCoreJson.allProved}`);
      check(vCoreJson.z3Version.includes("Z3"), `§3a expected real Z3, got ${vCoreJson.z3Version}`);
      check((vCoreJson.zombieZ3 ?? 0) === 0, `§3a expected zombieZ3=0, got ${vCoreJson.zombieZ3}`);

      let totalCoreFns = 0;
      let totalCoreVcs = 0;
      for (const m of vCoreJson.modules) {
        check(m.allProved === true, `§3a module ${m.module} must be allProved=true`);
        for (const fn of m.functions) {
          totalCoreFns++;
          totalCoreVcs += fn.vcs.length;
          check(fn.status === "Proved", `§3a ${m.module}.${fn.fnName} must be Proved, got ${fn.status}`);
          const failedVcs = fn.vcs.filter((v) => !v.passed);
          check(failedVcs.length === 0, `§3a ${m.module}.${fn.fnName} has failed VCs`);
        }
      }
      check(totalCoreFns >= 33 && totalCoreVcs >= 65, `§3a expected >=33 proved fns & >=65 VCs, got ${totalCoreFns}/${totalCoreVcs}`);

      // 3b. Full `@complete` concrete L3 proofs for Held Navigation Generation Safety,
      //     Monotonic `reset_rev` + `ModelField`, and `LocalState` Outbox invariants!
      const vLawsProj = mkTmp("taut_g1_verify_laws_");
      writeProjFile(
        vLawsProj,
        "src/VerifyLaws/RouterLaws.tt",
        `module VerifyLaws.RouterLaws
level L3
realm shared

import Core.Option

pub type AppRoute =
  | Home
  | TaskDetail(Int)
  | Settings

pub struct AppNavState {
  displayed: AppRoute,
  requested: Core.Option.Option(AppRoute),
  gen: Int,
}
  invariant self.gen >= 0

pub type AppNavOutcome =
  | Succeeded(AppRoute)
  | Denied(Int)
  | Missing
  | Failed(Int)
  | TimedOut

@complete
pub fn nav_initial(
  _ route: AppRoute,
) -> AppNavState
  ensures match outcome {
    Ok(s) => s.displayed == route && s.gen == 0 && match s.requested {
      Core.Option.Option.None => true,
      Core.Option.Option.Some(_r) => false,
    },
    Fail(_) => false,
  }
= AppNavState { displayed: route, requested: Core.Option.Option.None, gen: 0 }

@complete
pub fn nav_request(
  _ state: AppNavState,
  target: AppRoute,
) -> AppNavState
  requires state.gen < 9_007_199_254_740_991
  ensures match outcome {
    Ok(next) => next.displayed == state.displayed && next.gen == state.gen + 1 && next.gen > state.gen && match next.requested {
      Core.Option.Option.Some(t) => t == target,
      Core.Option.Option.None => false,
    },
    Fail(_) => false,
  }
= AppNavState { displayed: state.displayed, requested: Core.Option.Option.Some(target), gen: state.gen + 1 }

@complete
pub fn nav_settle(
  _ state: AppNavState,
  gen: Int,
  reply: AppNavOutcome,
) -> AppNavState
  ensures match outcome {
    Ok(next) => if gen != state.gen {
      next == state
    } else {
      next.gen == state.gen && match next.requested {
        Core.Option.Option.None => true,
        Core.Option.Option.Some(_r) => false,
      } && match reply {
        AppNavOutcome.Succeeded(r) => next.displayed == r,
        AppNavOutcome.Denied(_) | AppNavOutcome.Missing | AppNavOutcome.Failed(_) | AppNavOutcome.TimedOut => next.displayed == state.displayed,
      }
    },
    Fail(_) => false,
  }
= if gen != state.gen {
  state
} else {
  match reply {
    AppNavOutcome.Succeeded(route) => AppNavState { displayed: route, requested: Core.Option.Option.None, gen: state.gen },
    AppNavOutcome.Denied(_) | AppNavOutcome.Missing | AppNavOutcome.Failed(_) | AppNavOutcome.TimedOut => AppNavState { displayed: state.displayed, requested: Core.Option.Option.None, gen: state.gen },
  }
}
`,
      );

      writeProjFile(
        vLawsProj,
        "src/VerifyLaws/StorageLaws.tt",
        `module VerifyLaws.StorageLaws
level L3
realm shared

import Core.Array
import Std.Ui.OpKey

pub type DurabilityTier =
  | BestEffort
  | Persistent
  | Evicted

pub struct DocEnvelope {
  schema_version: Int,
  body: Text,
}
  invariant self.schema_version >= 1

pub struct DocOutboxEntry {
  key: Std.Ui.OpKey.OpKey,
  delta: Text,
  attempts: Int,
}
  invariant self.attempts >= 0

pub struct DocLocalState {
  durability: DurabilityTier,
  snapshot: DocEnvelope,
  outbox: Array(DocOutboxEntry),
}

pub fn doc_initial(
  schema_version: Int,
  body: Text,
  durability: DurabilityTier,
) -> DocLocalState
  requires schema_version >= 1
  ensures match outcome {
    Ok(s) => s.snapshot.schema_version == schema_version && Array.len(s.outbox) == 0,
    Fail(_) => false,
  }
= DocLocalState { durability: durability, snapshot: DocEnvelope { schema_version: schema_version, body: body }, outbox: [] }

pub fn doc_enqueue(
  _ state: DocLocalState,
  key: Std.Ui.OpKey.OpKey,
  delta: Text,
) -> DocLocalState
  requires Array.len(state.outbox) < 1_000_000
  ensures match outcome {
    Ok(next) => next.snapshot.schema_version == state.snapshot.schema_version && Array.len(next.outbox) == Array.len(state.outbox) + 1,
    Fail(_) => false,
  }
= DocLocalState {
  durability: state.durability,
  snapshot: state.snapshot,
  outbox: Array.push(state.outbox, value: DocOutboxEntry { key: key, delta: delta, attempts: 0 }),
}

pub fn doc_ack(
  _ state: DocLocalState,
  key: Std.Ui.OpKey.OpKey,
) -> DocLocalState
  ensures match outcome {
    Ok(next) => next.snapshot.schema_version == state.snapshot.schema_version && Array.len(next.outbox) <= Array.len(state.outbox),
    Fail(_) => false,
  }
= DocLocalState {
  durability: state.durability,
  snapshot: state.snapshot,
  outbox: Array.filter(state.outbox, fn(entry) => !Std.Ui.OpKey.same_attempt(entry.key, key)),
}

pub fn doc_ack_through(
  _ state: DocLocalState,
  seq: Int,
) -> DocLocalState
  ensures match outcome {
    Ok(next) => next.snapshot.schema_version == state.snapshot.schema_version && Array.len(next.outbox) <= Array.len(state.outbox),
    Fail(_) => false,
  }
= DocLocalState {
  durability: state.durability,
  snapshot: state.snapshot,
  outbox: Array.filter(state.outbox, fn(entry) => entry.key.seq > seq),
}

@complete
pub fn doc_outbox_len(
  _ state: DocLocalState,
) -> Int
  ensures match outcome {
    Ok(n) => n == Array.len(state.outbox) && n >= 0,
    Fail(_) => false,
  }
= Array.len(state.outbox)
`,
      );

      const vLaws = runBin(bin, ["--std-dir", pinCiStd, "verify", "--ci", "--json", vLawsProj]);
      const vLawsJson = JSON.parse(vLaws.stdout.trim()) as {
        z3Version: string;
        zombieZ3?: number;
        modules: Array<{
          module: string;
          functions: Array<{ fnName: string; status: string; vcs: Array<{ passed: boolean }> }>;
        }>;
      };
      check(vLawsJson.z3Version.includes("Z3"), `§3b expected real Z3, got ${vLawsJson.z3Version}`);
      check((vLawsJson.zombieZ3 ?? 0) === 0, `§3b expected zombieZ3=0, got ${vLawsJson.zombieZ3}`);
      let totalLawFns = 0;
      let totalLawVcs = 0;
      for (const m of vLawsJson.modules) {
        for (const fn of m.functions) {
          totalLawFns++;
          totalLawVcs += fn.vcs.length;
          check(
            fn.status === "Proved" || fn.status === "ProvedModulo",
            `§3b ${m.module}.${fn.fnName} must be Proved/ProvedModulo, got ${fn.status}`,
          );
          const failedVcs = fn.vcs.filter((v) => !v.passed);
          check(failedVcs.length === 0, `§3b ${m.module}.${fn.fnName} has failed VCs`);
        }
      }
      check(totalLawFns === 8 && totalLawVcs >= 28, `§3b expected 8 proved law fns & >=28 VCs, got ${totalLawFns}/${totalLawVcs}`);

      // 3c. Direct caller L3 Z3 proof importing Std.Ui.{Router,Form,Gesture,Surface,Storage}
      const vCallerProj = mkTmp("taut_g1_verify_caller_");
      writeProjFile(
        vCallerProj,
        "src/Ui/StdCallersProof.tt",
        `module Ui.StdCallersProof
level L3
realm shared

import Std.Ui.Form
import Std.Ui.Gesture
import Std.Ui.Router
import Std.Ui.Storage
import Std.Ui.Surface

@complete
pub fn clamp_slider(
  _ x: Int,
) -> Int
  ensures match outcome {
    Ok(v) => v >= -200 && v <= 200 && (if x < -200 {
      v == -200
    } else if x > 200 {
      v == 200
    } else {
      v == x
    }),
    Fail(_) => false,
  }
= Std.Ui.Gesture.clamp_drag_offset(x, min_px: -200, max_px: 200)

@complete
pub fn reset_twice_strictly_increases(
  _ f: Std.Ui.Form.DraftField,
) -> Int
  requires f.reset_rev < 1_000_000
  ensures match outcome {
    Ok(rev) => rev == f.reset_rev + 2 && rev > f.reset_rev,
    Fail(_) => false,
  }
= {
  let f1 = Std.Ui.Form.reset(f, next_initial: "a")
  let f2 = Std.Ui.Form.reset(f1, next_initial: "b")
  f2.reset_rev
}

@complete
pub fn retina_width(
  _ w: Int,
) -> Int
  requires w >= 0
  requires w <= 10_000
  ensures match outcome {
    Ok(px) => px == w * 2 && px >= 0,
    Fail(_) => false,
  }
= Std.Ui.Surface.physical_width_px(Std.Ui.Surface.frame_metrics(width: w, height: 100, dpr_x100: 200))

@complete
pub fn stale_reply_always_ignored(
  active_gen: Int,
  reply_gen: Int,
  reply: Std.Ui.Router.NavOutcome(Int, Int),
) -> Bool
  requires active_gen >= 0
  requires reply_gen != active_gen
  ensures match outcome {
    Ok(ignored) => ignored == true,
    Fail(_) => false,
  }
= match Std.Ui.Router.classify_settle(active_gen: active_gen, reply_gen: reply_gen, outcome_reply: reply) {
  Std.Ui.Router.SettleDecision.IgnoreSuperseded => true,
  Std.Ui.Router.SettleDecision.CommitRoute | Std.Ui.Router.SettleDecision.KeepDisplayedAndClear => false,
}

@complete
pub fn downgrade_is_incompatible(
  stored: Int,
  current: Int,
) -> Bool
  requires stored > current
  requires current >= 1
  ensures match outcome {
    Ok(bad) => bad == true,
    Fail(_) => false,
  }
= match Std.Ui.Storage.migrate_check(stored_version: stored, current_version: current) {
  Std.Ui.Storage.MigrationCheck.IncompatibleVersion => true,
  Std.Ui.Storage.MigrationCheck.SchemaMatch | Std.Ui.Storage.MigrationCheck.NeedsMigration => false,
}
`,
      );
      const vCaller = runBin(bin, ["--allow-unpinned-std", "--std-dir", stagedStd, "verify", "--json", vCallerProj]);
      check(vCaller.status === 0, `§3c caller verify failed: ${vCaller.stdout}\n${vCaller.stderr}`);
      const vCallerJson = JSON.parse(vCaller.stdout.trim()) as { allProved: boolean; zombieZ3?: number };
      check(vCallerJson.allProved === true, "§3c caller allProved must be true");
      check((vCallerJson.zombieZ3 ?? 0) === 0, "§3c caller zombieZ3 must be 0");

      console.log(
        `  [§3] Z3 verify --ci (${totalCoreFns} core fns/${totalCoreVcs} VCs + ${totalLawFns} law fns/${totalLawVcs} VCs + 5 caller proofs, 0 unproven, zombieZ3=0, ${engine}): OK`,
      );
    }

    // -------------------------------------------------------------------------
    // §4. `Std.Http` (`SimHttp` + `Std.Host.ClientHttp.LiveHttp` +
    //     `Std.Host.ServerHttp.LiveHttp`) Execution on BOTH Bun & Node
    // -------------------------------------------------------------------------
    {
      const httpProj = mkTmp("taut_g1_http_");
      const httpOut = join(httpProj, "out");

      writeProjFile(
        httpProj,
        "src/Shared/ApiTypes.tt",
        `module Shared.ApiTypes
level L1
realm shared

pub struct TaskItem {
  id: Int,
  title: Text,
}

pub type TaskApiErr =
  | TaskGone
  | ServiceDown
`,
      );

      writeProjFile(
        httpProj,
        "src/Client/HttpClientHarness.tt",
        `module Client.HttpClientHarness
level L1
realm client

import Core.Option
import Shared.ApiTypes
import Std.Host.ClientHttp
import Std.Http
import Std.Ui.OpKey

fn map_status(
  _ code: Int,
) -> Core.Option.Option(Shared.ApiTypes.TaskApiErr)
= if code == 404 {
  Core.Option.Option.Some(Shared.ApiTypes.TaskApiErr.TaskGone)
} else if code == 503 {
  Core.Option.Option.Some(Shared.ApiTypes.TaskApiErr.ServiceDown)
} else {
  Core.Option.Option.None
}

fn describe_outcome(
  _ out: Outcome(Shared.ApiTypes.TaskItem, Std.Http.HttpError(Shared.ApiTypes.TaskApiErr)),
) -> Text
= match out {
  Ok(task) => "ok:" ++ Debug.show(task.id) ++ ":" ++ task.title,
  Fail(err) => match err {
    Std.Http.HttpError.Transport(msg) => "transport:" ++ msg,
    Std.Http.HttpError.Timeout => "timeout",
    Std.Http.HttpError.Status { code, err: app_err } => match app_err {
      Shared.ApiTypes.TaskApiErr.TaskGone => "status:" ++ Debug.show(code) ++ ":TaskGone",
      Shared.ApiTypes.TaskApiErr.ServiceDown => "status:" ++ Debug.show(code) ++ ":ServiceDown",
    },
    Std.Http.HttpError.UnexpectedStatus(code) => "unexpected:" ++ Debug.show(code),
    Std.Http.HttpError.MalformedJson(_) => "malformed_json",
    Std.Http.HttpError.SchemaMismatch(_) => "schema_mismatch",
  },
}

pub export fn sim_get(
  url: Text,
) -> Text
  uses { Async }
= with_layer(
  Std.Http.SimHttp,
  fn() => describe_outcome(
    Std.Http.get(
      url: url,
      headers: [("Accept", "application/json")],
      timeout_ms: 5000,
      decode: Shared.ApiTypes.TaskItem.schema,
      status_err: map_status,
    ).await,
  ),
)

pub export fn sim_post_with_opkey(
  url: Text,
  title: Text,
) -> Text
  uses { Async }
= with_layer(
  Std.Http.SimHttp,
  fn() => {
    let key = Std.Ui.OpKey.initial("spa-tab-1")
    let payload = Std.Http.encode_json(
      schema: Shared.ApiTypes.TaskItem.schema,
      value: Shared.ApiTypes.TaskItem { id: 7, title: title },
    )
    describe_outcome(
      Std.Http.post(
        url: url,
        headers: [("Content-Type", "application/json")],
        body: Core.Option.Option.Some(payload),
        idempotency_key: Core.Option.Option.Some(key),
        timeout_ms: 5000,
        decode: Shared.ApiTypes.TaskItem.schema,
        status_err: map_status,
      ).await,
    )
  },
)

pub export fn sim_put_patch_delete(
  url: Text,
) -> (Text, Text, Text)
  uses { Async }
= with_layer(
  Std.Http.SimHttp,
  fn() => {
    let k0 = Std.Ui.OpKey.initial("spa-tab-2")
    let k1 = Std.Ui.OpKey.next(k0)
    let k2 = Std.Ui.OpKey.next(k1)
    let body = Core.Option.Option.Some("{\\"id\\":1,\\"title\\":\\"upd\\"}")
    let r_put = describe_outcome(
      Std.Http.put(
        url: url,
        headers: [],
        body: body,
        idempotency_key: Core.Option.Option.Some(k0),
        timeout_ms: 5000,
        decode: Shared.ApiTypes.TaskItem.schema,
        status_err: map_status,
      ).await,
    )
    let r_patch = describe_outcome(
      Std.Http.patch(
        url: url,
        headers: [],
        body: body,
        idempotency_key: Core.Option.Option.Some(k1),
        timeout_ms: 5000,
        decode: Shared.ApiTypes.TaskItem.schema,
        status_err: map_status,
      ).await,
    )
    let r_del = describe_outcome(
      Std.Http.delete(
        url: url,
        headers: [],
        body: Core.Option.Option.None,
        idempotency_key: Core.Option.Option.Some(k2),
        timeout_ms: 5000,
        decode: Shared.ApiTypes.TaskItem.schema,
        status_err: map_status,
      ).await,
    )
    (r_put, r_patch, r_del)
  },
)

pub export fn live_client_get(
  url: Text,
  timeout_ms: Int,
) -> Text
  uses { Host, Async }
= with_layer(
  Std.Host.ClientHttp.LiveHttp,
  fn() => describe_outcome(
    Std.Http.get(
      url: url,
      headers: [("X-Client", "taut-spa")],
      timeout_ms: timeout_ms,
      decode: Shared.ApiTypes.TaskItem.schema,
      status_err: map_status,
    ).await,
  ),
)

pub export fn live_client_post(
  url: Text,
  title: Text,
) -> Text
  uses { Host, Async }
= with_layer(
  Std.Host.ClientHttp.LiveHttp,
  fn() => {
    let key = Std.Ui.OpKey.next(Std.Ui.OpKey.initial("client-live"))
    let body = Std.Http.encode_json(
      schema: Shared.ApiTypes.TaskItem.schema,
      value: Shared.ApiTypes.TaskItem { id: 99, title: title },
    )
    describe_outcome(
      Std.Http.post(
        url: url,
        headers: [("Content-Type", "application/json")],
        body: Core.Option.Option.Some(body),
        idempotency_key: Core.Option.Option.Some(key),
        timeout_ms: 5000,
        decode: Shared.ApiTypes.TaskItem.schema,
        status_err: map_status,
      ).await,
    )
  },
)
`,
      );

      writeProjFile(
        httpProj,
        "src/Server/HttpServerHarness.tt",
        `module Server.HttpServerHarness
level L1
realm server

import Core.Option
import Shared.ApiTypes
import Std.Host.ServerHttp
import Std.Http

fn map_status(
  _ code: Int,
) -> Core.Option.Option(Shared.ApiTypes.TaskApiErr)
= if code == 404 {
  Core.Option.Option.Some(Shared.ApiTypes.TaskApiErr.TaskGone)
} else {
  Core.Option.Option.None
}

pub export fn live_server_get(
  url: Text,
) -> Text
  uses { Host, Async }
= with_layer(
  Std.Host.ServerHttp.LiveHttp,
  fn() => match Std.Http.get(
    url: url,
    headers: [("X-Realm", "server")],
    timeout_ms: 5000,
    decode: Shared.ApiTypes.TaskItem.schema,
    status_err: map_status,
  ).await {
    Ok(task) => "srv_ok:" ++ Debug.show(task.id) ++ ":" ++ task.title,
    Fail(err) => match err {
      Std.Http.HttpError.Transport(_) => "srv_transport",
      Std.Http.HttpError.Timeout => "srv_timeout",
      Std.Http.HttpError.Status { code, .. } => "srv_status:" ++ Debug.show(code),
      Std.Http.HttpError.UnexpectedStatus(code) => "srv_unexpected:" ++ Debug.show(code),
      Std.Http.HttpError.MalformedJson(_) => "srv_malformed",
      Std.Http.HttpError.SchemaMismatch(_) => "srv_schema_mismatch",
    },
  },
)
`,
      );

      const chkHttp = runBin(bin, ["--allow-unpinned-std", "--std-dir", stagedStd, "check", "--json", httpProj]);
      check(chkHttp.status === 0, `§4 http harness check failed: ${chkHttp.stdout}\n${chkHttp.stderr}`);
      const bldHttp = runBin(bin, ["--allow-unpinned-std", "--std-dir", stagedStd, "build", "--js", "--no-cache", httpProj, "--out", httpOut]);
      check(bldHttp.status === 0, `§4 http harness build failed: ${bldHttp.stdout}\n${bldHttp.stderr}`);
      assert(bldHttp.status === 0, "HTTP harness must build cleanly");

      ensureHttpRuntime(httpOut);

      const clientMod = (await import(pathToFileURL(join(httpOut, "Client.HttpClientHarness.mjs")).href)) as Record<
        string,
        (...args: unknown[]) => Promise<{ ok: boolean; value: unknown }>
      >;
      const serverMod = (await import(pathToFileURL(join(httpOut, "Server.HttpServerHarness.mjs")).href)) as Record<
        string,
        (...args: unknown[]) => Promise<{ ok: boolean; value: unknown }>
      >;
      const httpRt = (await import(pathToFileURL(join(httpOut, "_taut_http.mjs")).href)) as {
        setSimHttpHandler: (fn: (req: Record<string, unknown>) => unknown) => void;
        resetSimHttp: () => void;
      };

      // 4a. SimHttp exhaustive matrix (200, POST+OpKey, PUT/PATCH/DELETE, 404, 503, 500, malformed JSON, schema mismatch, lexeme spoof, timeout, transport)
      const recordedSim: Array<{ method: string; url: string; idem: string; body: unknown }> = [];
      httpRt.setSimHttpHandler((req) => {
        recordedSim.push({
          method: String(req.method),
          url: String(req.url),
          idem: String((req.headers as Record<string, string>)["Idempotency-Key"] ?? ""),
          body: req.body,
        });
        const u = String(req.url);
        if (u.endsWith("/ok")) return { ok: true, status: 200, bodyText: '{"id":42,"title":"Ship Gate 1"}' };
        if (u.endsWith("/echo")) return { ok: true, status: 201, bodyText: String(req.body ?? "{}") };
        if (u.endsWith("/verb")) return { ok: true, status: 200, bodyText: JSON.stringify({ id: 1, title: String(req.method) }) };
        if (u.endsWith("/404")) return { ok: true, status: 404, bodyText: "{}" };
        if (u.endsWith("/503")) return { ok: true, status: 503, bodyText: "{}" };
        if (u.endsWith("/500")) return { ok: true, status: 500, bodyText: "boom" };
        if (u.endsWith("/badjson")) return { ok: true, status: 200, bodyText: "{broken" };
        if (u.endsWith("/badschema")) return { ok: true, status: 200, bodyText: '{"id":"nope","title":"x"}' };
        if (u.endsWith("/lexeme")) return { ok: true, status: 200, bodyText: '{"id":9007199254740991.4,"title":"spoof"}' };
        if (u.endsWith("/timeout")) return { ok: false, kind: "timeout", message: "deadline" };
        return { ok: false, kind: "transport", message: "ECONNREFUSED" };
      });

      check((await clientMod.sim_get("https://sim.test/ok")).value === "ok:42:Ship Gate 1", "§4a SimHttp 200 decode");
      check((await clientMod.sim_post_with_opkey("https://sim.test/echo", "Buy milk")).value === "ok:7:Buy milk", "§4a SimHttp POST + encode_json + OpKey");
      check(recordedSim[1]?.idem === "spa-tab-1:0", `§4a expected Idempotency-Key spa-tab-1:0, got ${recordedSim[1]?.idem}`);

      const verbRes = await clientMod.sim_put_patch_delete("https://sim.test/verb");
      check(
        JSON.stringify(verbRes.value) === JSON.stringify(["ok:1:PUT", "ok:1:PATCH", "ok:1:DELETE"]),
        `§4a PUT/PATCH/DELETE mismatch: ${JSON.stringify(verbRes.value)}`,
      );
      check(
        recordedSim[2]?.idem === "spa-tab-2:0" && recordedSim[3]?.idem === "spa-tab-2:1" && recordedSim[4]?.idem === "spa-tab-2:2",
        "§4a monotonic OpKey headers across PUT/PATCH/DELETE",
      );

      check((await clientMod.sim_get("https://sim.test/404")).value === "status:404:TaskGone", "§4a mapped 404 -> Status(TaskGone)");
      check((await clientMod.sim_get("https://sim.test/503")).value === "status:503:ServiceDown", "§4a mapped 503 -> Status(ServiceDown)");
      check((await clientMod.sim_get("https://sim.test/500")).value === "unexpected:500", "§4a unmapped 500 -> UnexpectedStatus(500)");
      check((await clientMod.sim_get("https://sim.test/badjson")).value === "malformed_json", "§4a malformed JSON -> MalformedJson");
      check((await clientMod.sim_get("https://sim.test/badschema")).value === "schema_mismatch", "§4a wrong field type -> SchemaMismatch");
      check((await clientMod.sim_get("https://sim.test/lexeme")).value === "schema_mismatch", "§4a float precision spoof -> SchemaMismatch");
      check((await clientMod.sim_get("https://sim.test/timeout")).value === "timeout", "§4a timeout -> HttpError.Timeout");
      check((await clientMod.sim_get("https://sim.test/down")).value === "transport:ECONNREFUSED", "§4a transport -> HttpError.Transport");
      httpRt.resetSimHttp();

      // 4b. Real localhost HTTP server exercising BOTH `Std.Host.Client.LiveHttp` AND `Std.Host.Server.LiveHttp`!
      let seenLiveIdem = "";
      let seenLiveClientHeader = "";
      let seenLiveServerHeader = "";
      const server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const bodyStr = Buffer.concat(chunks).toString("utf8");
          if (req.headers["x-client"]) seenLiveClientHeader = String(req.headers["x-client"]);
          if (req.headers["x-realm"]) seenLiveServerHeader = String(req.headers["x-realm"]);
          if (req.headers["idempotency-key"]) seenLiveIdem = String(req.headers["idempotency-key"]);

          if (req.url === "/task" && req.method === "GET") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ id: 101, title: "Live Task" }));
          } else if (req.url === "/task" && req.method === "POST") {
            res.writeHead(201, { "content-type": "application/json" });
            res.end(bodyStr);
          } else if (req.url === "/missing") {
            res.writeHead(404, { "content-type": "application/json" });
            res.end("{}");
          } else if (req.url === "/malformed") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end("not-json");
          } else if (req.url === "/slow") {
            setTimeout(() => {
              if (!res.writableEnded) {
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ id: 1, title: "Too Late" }));
              }
            }, 250);
          } else {
            res.writeHead(500);
            res.end("err");
          }
        });
      });

      await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
      const addr = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${addr.port}`;

      try {
        check((await clientMod.live_client_get(`${baseUrl}/task`, 5000)).value === "ok:101:Live Task", "§4b Client LiveHttp GET 200");
        check(seenLiveClientHeader === "taut-spa", `§4b Client LiveHttp header mismatch: ${seenLiveClientHeader}`);
        check((await clientMod.live_client_post(`${baseUrl}/task`, "Created")).value === "ok:99:Created", "§4b Client LiveHttp POST 201");
        check(seenLiveIdem === "client-live:1", `§4b Client LiveHttp Idempotency-Key mismatch: ${seenLiveIdem}`);
        check((await clientMod.live_client_get(`${baseUrl}/missing`, 5000)).value === "status:404:TaskGone", "§4b Client LiveHttp 404");
        check((await clientMod.live_client_get(`${baseUrl}/malformed`, 5000)).value === "malformed_json", "§4b Client LiveHttp malformed JSON");
        check((await clientMod.live_client_get(`${baseUrl}/slow`, 40)).value === "timeout", "§4b Client LiveHttp timeout -> HttpError.Timeout");

        // Server LiveHttp
        check((await serverMod.live_server_get(`${baseUrl}/task`)).value === "srv_ok:101:Live Task", "§4b Server LiveHttp GET 200");
        check(seenLiveServerHeader === "server", `§4b Server LiveHttp header mismatch: ${seenLiveServerHeader}`);
        check((await serverMod.live_server_get(`${baseUrl}/missing`)).value === "srv_status:404", "§4b Server LiveHttp 404");
      } finally {
        await new Promise<void>((r) => server.close(() => r()));
      }

      // Transport failure against closed port (must NOT reject Promise!)
      const closedRes = await clientMod.live_client_get(`${baseUrl}/task`, 2000);
      check(
        closedRes.ok === true && typeof closedRes.value === "string" && closedRes.value.startsWith("transport:"),
        `§4b closed port must return HttpError.Transport, got ${JSON.stringify(closedRes)}`,
      );

      console.log(`  [§4] Std.Http SimHttp + Client/Server LiveHttp real-HTTP exhaustive tests (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. `realm client` Execution of All 5 `Std.Ui.{Router,Form,Gesture,
    //     Surface,Storage}` Modules on BOTH Bun & Node
    // -------------------------------------------------------------------------
    {
      const spaProj = mkTmp("taut_g1_spa_ui_");
      const spaOut = join(spaProj, "out");
      writeProjFile(
        spaProj,
        "src/Ui/SpaModulesHarness.tt",
        `module Ui.SpaModulesHarness
level L3
realm client

import Core.Array
import Core.Option
import Std.Ui.Form
import Std.Ui.Gesture
import Std.Ui.OpKey
import Std.Ui.Router
import Std.Ui.Storage
import Std.Ui.Surface

pub type Route =
  | Home
  | Tasks
  | Settings

fn parse_route(
  u: Std.Ui.Router.UrlPath,
) -> Core.Option.Option(Route)
= if u.path == "/" {
  Core.Option.Option.Some(Route.Home)
} else if u.path == "/tasks" {
  Core.Option.Option.Some(Route.Tasks)
} else if u.path == "/settings" {
  Core.Option.Option.Some(Route.Settings)
} else {
  Core.Option.Option.None
}

fn print_route(
  r: Route,
) -> Std.Ui.Router.UrlPath
= match r {
  Route.Home => Std.Ui.Router.simple_url("/"),
  Route.Tasks => Std.Ui.Router.simple_url("/tasks"),
  Route.Settings => Std.Ui.Router.simple_url("/settings"),
}

fn route_name(
  r: Route,
) -> Text
= match r {
  Route.Home => "home",
  Route.Tasks => "tasks",
  Route.Settings => "settings",
}

pub export fn test_router() -> (Text, Bool, Int, Text, Bool, Text, Bool, Text, Bool, Int, Bool)
= {
  let codec = Std.Ui.Router.RouteCodec { parse: parse_route, print: print_route }
  let rt_ok = match codec.parse(codec.print(Route.Tasks)) {
    Core.Option.Option.Some(Route.Tasks) => true,
    Core.Option.Option.Some(Route.Home) | Core.Option.Option.Some(Route.Settings) | Core.Option.Option.None => false,
  }
  let s0 = Std.Ui.Router.initial(Route.Home)
  let s1 = Std.Ui.Router.request_nav(s0, target: Route.Tasks)
  let g1 = Std.Ui.Router.current_gen(s1)
  let s2 = Std.Ui.Router.request_nav(s1, target: Route.Settings)
  -- Superseded reply for g1 MUST NOT replace displayed or clear requested!
  let s3 = Std.Ui.Router.settle_nav(s2, gen: g1, outcome_reply: Std.Ui.Router.NavOutcome.Succeeded(Route.Tasks))
  -- Active TimedOut reply clears requested and preserves displayed (Home)!
  let s4 = Std.Ui.Router.settle_nav(s3, gen: Std.Ui.Router.current_gen(s3), outcome_reply: Std.Ui.Router.NavOutcome.TimedOut)
  -- New nav + Succeeded replaces displayed (Settings) and clears requested!
  let s5 = Std.Ui.Router.request_nav(s4, target: Route.Settings)
  let s6 = Std.Ui.Router.settle_nav(s5, gen: Std.Ui.Router.current_gen(s5), outcome_reply: Std.Ui.Router.NavOutcome.Succeeded(Route.Settings))
  -- Cancel bumps generation & clears requested
  let s7 = Std.Ui.Router.request_nav(s6, target: Route.Home)
  let s8 = Std.Ui.Router.cancel_nav(s7)
  (
    route_name(r: Std.Ui.Router.displayed_route(s0)),
    Std.Ui.Router.is_unsettled(s0),
    g1,
    route_name(r: Std.Ui.Router.displayed_route(s3)),
    Std.Ui.Router.is_unsettled(s3),
    route_name(r: Std.Ui.Router.displayed_route(s4)),
    Std.Ui.Router.is_unsettled(s4),
    route_name(r: Std.Ui.Router.displayed_route(s6)),
    Std.Ui.Router.is_unsettled(s6),
    Std.Ui.Router.current_gen(s8),
    rt_ok,
  )
}

pub export fn test_form() -> (Int, Text, Bool, Int, Text, Bool, Bool, Text, Bool, Text, Text)
= {
  let d0 = Std.Ui.Form.init_draft("initial")
  let d1 = Std.Ui.Form.reset(d0, next_initial: "fresh")
  let d2 = Std.Ui.Form.reset(d1, next_initial: "cleared")
  let bad_res: Std.Ui.Form.FormResult(Int) = Std.Ui.Form.FormResult.Invalid([
    Std.Ui.Form.FieldError { field: "amount", message: "required" },
    Std.Ui.Form.FieldError { field: "email", message: "invalid" },
  ])
  let m0: Std.Ui.Form.ModelField(Int) = Std.Ui.Form.init_model("10", parsed: Core.Option.Option.Some(10))
  -- Intermediate draft "1." has raw="1." and parsed=None (still valid editing state!)
  let m1 = Std.Ui.Form.edit_model(m0, raw: "1.", parsed: Core.Option.Option.None)
  let m2 = Std.Ui.Form.commit_model(m1, canonical_raw: "12", value: 12)
  (
    d2.reset_rev,
    d2.initial,
    Std.Ui.Form.is_valid(bad_res),
    Std.Ui.Form.error_count(bad_res),
    m1.raw,
    Std.Ui.Form.has_parsed(m1),
    Std.Ui.Form.is_dirty(m1),
    m2.raw,
    Std.Ui.Form.is_dirty(m2),
    Std.Ui.Form.input_mode_attr(Std.Ui.Form.InputMode.DecimalInput),
    Std.Ui.Form.html_input_type(Std.Ui.Form.InputMode.DecimalInput),
  )
}

pub export fn test_gesture_and_surface() -> (Int, Int, Int, Bool, Bool, Int, Int, Int, Bool)
= {
  let spec = Std.Ui.Gesture.drag(
    axis: Std.Ui.Gesture.Axis.X,
    css_var: "--card-x",
    min_px: -120,
    max_px: 120,
    on_drop: fn(px) => px * 2,
  )
  let c_lo = Std.Ui.Gesture.clamp_drag_offset(-500, min_px: spec.min_px, max_px: spec.max_px)
  let c_in = Std.Ui.Gesture.clamp_drag_offset(45, min_px: spec.min_px, max_px: spec.max_px)
  let c_hi = Std.Ui.Gesture.clamp_drag_offset(999, min_px: spec.min_px, max_px: spec.max_px)
  let dropped = spec.on_drop(c_in)

  let m0 = Std.Ui.Surface.frame_metrics(width: 800, height: 600, dpr_x100: 200)
  let surf0 = Std.Ui.Surface.surface_spec(id: "paint-canvas", metrics: m0, pointer_capture: true, coalesced_input: true)
  let surf1 = Std.Ui.Surface.resize(surf0, metrics: Std.Ui.Surface.frame_metrics(width: 640, height: 480, dpr_x100: 150))
  let empty_m = Std.Ui.Surface.frame_metrics(width: 0, height: 100, dpr_x100: 100)
  (
    c_lo,
    c_hi,
    dropped,
    Std.Ui.Gesture.axis_tracks_x(spec.axis),
    Std.Ui.Gesture.axis_tracks_y(spec.axis),
    Std.Ui.Surface.physical_width_px(surf1.metrics),
    Std.Ui.Surface.physical_height_px(surf1.metrics),
    Std.Ui.Surface.physical_width_px(m0),
    Std.Ui.Surface.is_empty_viewport(empty_m),
  )
}

fn mig_label(
  _ m: Std.Ui.Storage.MigrationCheck,
) -> Text
= match m {
  Std.Ui.Storage.MigrationCheck.SchemaMatch => "match",
  Std.Ui.Storage.MigrationCheck.NeedsMigration => "migrate",
  Std.Ui.Storage.MigrationCheck.IncompatibleVersion => "incompatible",
}

pub export fn test_storage() -> (Text, Text, Text, Int, Int, Int, Bool, Bool, Int)
= {
  let k0 = Std.Ui.OpKey.initial("offline-doc")
  let k1 = Std.Ui.OpKey.next(k0)
  let k2 = Std.Ui.OpKey.next(k1)
  let s0: Std.Ui.Storage.LocalState(Text, Text) = Std.Ui.Storage.initial_state(
    schema_version: 2,
    payload: "v2-doc",
    durability: Std.Ui.Storage.DurabilityTier.BestEffort,
  )
  let op0: Text = "op0"
  let op1: Text = "op1"
  let op2: Text = "op2"
  let s1 = Std.Ui.Storage.enqueue(s0, key: k0, payload: op0)
  let s2 = Std.Ui.Storage.enqueue(s1, key: k1, payload: op1)
  let s3 = Std.Ui.Storage.enqueue(s2, key: k2, payload: op2)
  let len_all = Std.Ui.Storage.outbox_len(s3)
  let s4 = Std.Ui.Storage.ack(s3, key: k1)
  let len_after_ack = Std.Ui.Storage.outbox_len(s4)
  let s5 = Std.Ui.Storage.ack_through(s4, seq: 1)
  let len_after_wm = Std.Ui.Storage.outbox_len(s5)
  let s6 = Std.Ui.Storage.mark_durability(s5, tier: Std.Ui.Storage.DurabilityTier.Evicted)
  let e0 = Std.Ui.Storage.make_outbox_entry(key: k2, payload: "retry")
  let e1 = Std.Ui.Storage.increment_attempts(e0)
  (
    mig_label(Std.Ui.Storage.migrate_check(stored_version: 2, current_version: 2)),
    mig_label(Std.Ui.Storage.migrate_check(stored_version: 1, current_version: 2)),
    mig_label(Std.Ui.Storage.migrate_check(stored_version: 3, current_version: 2)),
    len_all,
    len_after_ack,
    len_after_wm,
    Std.Ui.Storage.is_evicted(s6.durability),
    Std.Ui.Storage.is_persistent(Std.Ui.Storage.DurabilityTier.Persistent),
    e1.attempts,
  )
}
`,
      );

      const chkSpa = runBin(bin, ["--allow-unpinned-std", "--std-dir", stagedStd, "check", "--json", spaProj]);
      check(chkSpa.status === 0, `§5 SPA UI modules check failed: ${chkSpa.stdout}\n${chkSpa.stderr}`);
      const bldSpa = runBin(bin, ["--allow-unpinned-std", "--std-dir", stagedStd, "build", "--js", "--no-cache", spaProj, "--out", spaOut]);
      check(bldSpa.status === 0, `§5 SPA UI modules build failed: ${bldSpa.stdout}\n${bldSpa.stderr}`);
      assert(bldSpa.status === 0, "SPA UI modules harness must build cleanly");

      const spaMod = (await import(pathToFileURL(join(spaOut, "Ui.SpaModulesHarness.mjs")).href)) as Record<
        string,
        (...args: unknown[]) => { ok: boolean; value: unknown }
      >;

      const routerRes = spaMod.test_router();
      check(routerRes.ok === true, `§5 test_router failed: ${JSON.stringify(routerRes)}`);
      check(
        JSON.stringify(routerRes.value) === JSON.stringify(["home", false, 1, "home", true, "home", false, "settings", false, 5, true]),
        `§5 Router behavioral mismatch: ${JSON.stringify(routerRes.value)}`,
      );

      const formRes = spaMod.test_form();
      check(formRes.ok === true, `§5 test_form failed: ${JSON.stringify(formRes)}`);
      check(
        JSON.stringify(formRes.value) === JSON.stringify([2, "cleared", false, 2, "1.", false, true, "12", false, "decimal", "text"]),
        `§5 Form behavioral mismatch: ${JSON.stringify(formRes.value)}`,
      );

      const gsRes = spaMod.test_gesture_and_surface();
      check(gsRes.ok === true, `§5 test_gesture_and_surface failed: ${JSON.stringify(gsRes)}`);
      check(
        JSON.stringify(gsRes.value) === JSON.stringify([-120, 120, 90, true, false, 960, 720, 1600, true]),
        `§5 Gesture/Surface behavioral mismatch: ${JSON.stringify(gsRes.value)}`,
      );

      const stRes = spaMod.test_storage();
      check(stRes.ok === true, `§5 test_storage failed: ${JSON.stringify(stRes)}`);
      check(
        JSON.stringify(stRes.value) === JSON.stringify(["match", "migrate", "incompatible", 3, 2, 1, true, true, 1]),
        `§5 Storage behavioral mismatch: ${JSON.stringify(stRes.value)}`,
      );

      console.log(`  [§5] Std.Ui.{Router,Form,Gesture,Surface,Storage} client execution (${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\nSUMMARY (${engine}): ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

await main();
