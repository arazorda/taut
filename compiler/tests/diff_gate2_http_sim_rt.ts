import type { SseEmitter } from "../../std/runtime/_taut_http_server.mjs";
/**
 * Taut Gate 2 Track 1 — Fetch HTTP/SSE Server, SSE Client & Interrupted-Execution /
 * Deploy-Skew Simulation Harness Suite (`diff_gate2_http_sim_rt.ts`).
 *
 * Covers:
 *   - §1 Strict TypeScript `.d.ts` checks (`tsc --noEmit --strict`), `tautc fmt --check`,
 *        `tautc check`, and `tautc verify --ci` (`zombieZ3=0`) for `Std.HttpServer` (L1 server)
 *        and `Std.Ui.Sim` (L3 shared).
 *   - §2 Fetch-Standard Direct Invocation (Cloudflare Workers / Durable Objects) &
 *        Real Localhost HTTP Server (`serveHttp` on BOTH Bun `Bun.serve` & Node `node:http`):
 *        200, 201, 204, HEAD, OPTIONS, 401, 404, 405+Allow, 413 (streaming chunk cap),
 *        415, 422 (structured Schema.DecodeError, lexeme-preserving `9007199254740991.4` Int
 *        rejection, `__proto__` rejection, depth > 32 rejection), opaque 500 with traceId.
 *   - §3 Strict Fail-Closed CSRF (`SPEC_V3_4_DRAFT.md` §C.4):
 *        Origin mismatch, Origin: null, missing Origin without Sec-Fetch-Site: same-origin -> 403;
 *        valid Origin or Sec-Fetch-Site: same-origin -> 200.
 *   - §4 Streaming Multipart Upload (`parseMultipartStream`):
 *        real localhost multipart upload, 3-byte chunk boundary stress, `maxFileBytes` & `maxFiles`.
 *   - §5 Real Localhost SSE Server + `_taut_sse_client.mjs`:
 *        pre-header 401/404/422 (terminal, 0 retries), `Authorization` header, `taut_meta` +
 *        `X-Taut-Stream-Instance`, `: keep-alive`, `Last-Event-ID` reconnect after drop & 503,
 *        `instanceId` change resetting `lastRevision`, mid-stream `taut_error` & `taut_defect`
 *        (terminal), schema decode error (terminal), epoch retirement STRICTLY BEFORE abort
 *        (0 post-abort callbacks), and server `Scope` abort LIFO cleanup.
 *   - §6 Interrupted-Execution & Deploy-Skew Simulation (`_taut_sim_e2e.mjs`):
 *        `shrinkTrace` delta-debugging, catching deliberately broken double-charge / account-leak /
 *        IME-clobber models with shrunk counterexamples, AND passing `0` double charges on a
 *        protected `reserve_or_resume` model across all 5 checkpoints × 7 scenarios (50 traces).
 *
 * Runs cleanly under BOTH Bun (`1.4.5`) and Node (`v26.15.1`):
 *   bun run compiler/tests/diff_gate2_http_sim_rt.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate2_http_sim_rt.ts [--bin <path-to-tautc>]
 */

import { lockContracts } from "./rulesV1.ts";
import { countTestZ3 as countZombieZ3 } from "./helpers/process_leaks.ts";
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
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  TautFail,
  parseWireInt,
} from "../../std/runtime/_taut_rpc.mjs";
import {
  checkCsrf,
  createHttpHandler,
  parseMultipartStream,
  serveHttp,
} from "../../std/runtime/_taut_http_server.mjs";
import {
  subscribeSse,
} from "../../std/runtime/_taut_sse_client.mjs";
import {
  BROWSER_BOUNDARY_EVENTS,
  DEFAULT_CHECKPOINTS,
  DEFAULT_SCENARIOS,
  runInterruptedSim,
  shrinkTrace,
} from "../../std/runtime/_taut_sim_e2e.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const STD_RT_DIR = resolve(STD_DIR, "runtime");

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
  if (!cond) {
    failed++;
    throw new Error(`ASSERT FAIL: ${msg}`);
  }
  passed++;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(
  pred: () => boolean,
  timeoutMs = 5000,
  stepMs = 15,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await sleep(stepMs);
  }
  return pred();
}

function findTsc(): string | null {
  const candidates = [
    "/Users/givigelashvili/Library/pnpm/tsc",
    resolve(REPO_ROOT, "node_modules/.bin/tsc"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  const w = spawnSync("which", ["tsc"], { encoding: "utf8" });
  return w.status === 0 && w.stdout.trim() ? w.stdout.trim() : null;
}

function findTautcBin(): string | null {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      const p = resolve(args[++i]);
      if (existsSync(p)) return p;
    }
  }
  if (process.env.TAUTC_BIN && existsSync(process.env.TAUTC_BIN)) {
    return resolve(process.env.TAUTC_BIN);
  }
  const candidates = [
    "/tmp/tautc_g2_apps",
    "/tmp/tautc-g2-http-rt",
    "/tmp/tautc-g1-cli-opt3",
    "/tmp/tautc-g1-std",
    resolve(__dirname, "../tautc"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) walkFiles(abs, out);
    else if (st.isFile()) out.push(abs);
  }
  return out;
}

function createPinnedCiStd(baseTmp: string): string {
  const pinStd = join(baseTmp, "pin_ci_std");
  mkdirSync(pinStd, { recursive: true });
  const manifestPath = join(STD_DIR, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    files: Array<{ path: string; sha256: string }>;
  };
  cpSync(manifestPath, join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const src = join(STD_DIR, entry.path);
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst);
  }
  return pinStd;
}

function createStagedStd(baseTmp: string): string {
  const staged = join(baseTmp, "staged_std");
  cpSync(STD_DIR, staged, { recursive: true });
  const files: Array<{ path: string; sha256: string; bytes: number }> = [];
  for (const abs of walkFiles(staged)) {
    const rel = relative(staged, abs).replaceAll("\\", "/");
    if (
      rel === "manifest.json" ||
      rel === "build_manifest.ts" ||
      rel.endsWith("/.keep") ||
      rel === ".keep"
    ) {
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
  const manifest = JSON.parse(
    readFileSync(join(staged, "manifest.json"), "utf8"),
  ) as Record<string, unknown>;
  manifest.files = files;
  writeFileSync(
    join(staged, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8",
  );
  return staged;
}

async function runSuite(): Promise<void> {
  const engine =
    typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`\n=== Gate 2 Track 1 HTTP/SSE + Sim Runtime Suite (${engine}) ===`);

  const tempDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(d);
    return d;
  };

  let unhandledRejections = 0;
  const onUnhandled = (reason: unknown) => {
    unhandledRejections++;
    console.error("UNHANDLED REJECTION:", reason);
  };
  process.on("unhandledRejection", onUnhandled);

  const openServers: Array<{ close(): Promise<void> }> = [];
  const openSubs: Array<{ unsubscribe(): void }> = [];

  try {
    // =========================================================================
    // §1 Strict TypeScript Declarations & Taut Stdlib Verification
    // =========================================================================
    {
      const tsc = findTsc();
      assert(tsc !== null, "tsc executable must be available");
      const dtsFiles = [
        join(STD_RT_DIR, "_taut_http_server.d.ts"),
        join(STD_RT_DIR, "_taut_sse_client.d.ts"),
        join(STD_RT_DIR, "_taut_sim_e2e.d.ts"),
      ];
      for (const f of dtsFiles) {
        check(existsSync(f), `Exists: ${f}`);
      }
      const tscRes = spawnSync(
        tsc,
        [
          "--noEmit",
          "--strict",
          "--target",
          "ES2022",
          "--module",
          "ESNext",
          "--moduleResolution",
          "bundler",
          ...dtsFiles,
        ],
        { encoding: "utf8" },
      );
      check(
        tscRes.status === 0,
        `tsc --noEmit --strict passed on all 3 .d.ts files (stderr=${tscRes.stderr} stdout=${tscRes.stdout})`,
      );

      // Verify zero top-level node: imports in Fetch-portable runtimes (Cloudflare Workers compatible)
      for (const rtFile of [
        "_taut_http_server.mjs",
        "_taut_sse_client.mjs",
        "_taut_sim_e2e.mjs",
      ]) {
        const src = readFileSync(join(STD_RT_DIR, rtFile), "utf8");
        check(
          !/^\s*import\s+.*["']node:/m.test(src),
          `${rtFile} must have zero top-level node:* imports for Cloudflare Workers portability`,
        );
        check(
          !/\breact\b/i.test(src),
          `${rtFile} must contain 0 B React references`,
        );
      }

      // Verify `tautc fmt --check`, `tautc check`, and `tautc verify --ci` on HttpServer.tt & Sim.tt
      const tautc = findTautcBin();
      assert(tautc !== null, "tautc binary must be available for fmt/verify checks");

      const httpTt = join(STD_DIR, "Std", "HttpServer.tt");
      const simTt = join(STD_DIR, "Std", "Ui", "Sim.tt");
      const fmtHttp = spawnSync(tautc, ["fmt", "--check", httpTt], { encoding: "utf8" });
      check(fmtHttp.status === 0, `tautc fmt --check Std/HttpServer.tt: ${fmtHttp.stderr}`);
      const fmtSim = spawnSync(tautc, ["fmt", "--check", simTt], { encoding: "utf8" });
      check(fmtSim.status === 0, `tautc fmt --check Std/Ui/Sim.tt: ${fmtSim.stderr}`);

      const work = mkTmp("taut-g2-rt-std-");
      const stagedStd = createStagedStd(work);
      const proj = join(work, "proj");
      mkdirSync(join(proj, "src"), { recursive: true });
      writeFileSync(
        join(proj, "taut.toml"),
        `[package]\nname = "g2_rt_std_check"\nversion = "0.1.0"\n`,
        "utf8",
      );
      writeFileSync(
        join(proj, "src", "SimUse.tt"),
        `module SimUse
realm shared

import Core.Option
import Std.Ui.Sim

pub fn two_tab_safe() -> Std.Ui.Sim.ChargeCounters
= {
  let c0 = Std.Ui.Sim.initial_counters()
  let c1 = Std.Ui.Sim.reserve_or_resume_charge(c0)
  let c2 = Std.Ui.Sim.reserve_or_resume_charge(c1)
  Std.Ui.Sim.record_receipt(c2)
}

pub fn ime_refresh_safe(
  draft: Text,
  remote: Text,
) -> Bool
= {
  let g0 = Std.Ui.Sim.BrowserDraftGuard { composing: false, local_draft: "", remote_pending: false }
  let g1 = Std.Ui.Sim.apply_boundary_event(g0, Std.Ui.Sim.BrowserBoundaryEvent.CompositionStarted, incoming_text: "")
  let g2 = Std.Ui.Sim.apply_boundary_event(g1, Std.Ui.Sim.BrowserBoundaryEvent.DraftChanged, incoming_text: draft)
  let g3 = Std.Ui.Sim.apply_boundary_event(g2, Std.Ui.Sim.BrowserBoundaryEvent.RemoteRefreshCompleted, incoming_text: remote)
  g3.local_draft == draft && g3.composing && g3.remote_pending
}

summary rule "two tab safe" for two_tab_safe {
  Std.Ui.Sim.no_double_charge(result) && result.attempts_reserved == 1 && result.provider_charges == 1 && result.receipts_issued == 1
}

summary rule "ime refresh safe" for ime_refresh_safe {
  result
}
`,
        "utf8",
      );
      writeFileSync(
        join(proj, "src", "SrvUse.tt"),
        `module SrvUse
realm server

import Core.Option
import Std.HttpServer

pub fn sample_csrf_ok() -> Bool
= match Std.HttpServer.check_csrf(
  method: "POST",
  has_cookie: true,
  origin: Core.Option.Option.Some("https://app.taut.dev"),
  sec_fetch_site: Core.Option.Option.None,
  allowed_origin: "https://app.taut.dev",
) {
  Std.HttpServer.CsrfVerdict.Allowed => true,
  Std.HttpServer.CsrfVerdict.RejectedOriginMismatch | Std.HttpServer.CsrfVerdict.RejectedOriginNull | Std.HttpServer.CsrfVerdict.RejectedMissingOrigin | Std.HttpServer.CsrfVerdict.RejectedNoAllowedOrigin => false,
}

pub fn sample_csrf_null_blocked() -> Int
= match Std.HttpServer.check_csrf(
  method: "POST",
  has_cookie: true,
  origin: Core.Option.Option.Some("null"),
  sec_fetch_site: Core.Option.Option.None,
  allowed_origin: "https://app.taut.dev",
) {
  Std.HttpServer.CsrfVerdict.Allowed => 200,
  Std.HttpServer.CsrfVerdict.RejectedOriginMismatch => Std.HttpServer.status_code_of(Std.HttpServer.ServerError.ForbiddenCsrf(Std.HttpServer.CsrfVerdict.RejectedOriginMismatch)),
  Std.HttpServer.CsrfVerdict.RejectedOriginNull => Std.HttpServer.status_code_of(Std.HttpServer.ServerError.ForbiddenCsrf(Std.HttpServer.CsrfVerdict.RejectedOriginNull)),
  Std.HttpServer.CsrfVerdict.RejectedMissingOrigin => Std.HttpServer.status_code_of(Std.HttpServer.ServerError.ForbiddenCsrf(Std.HttpServer.CsrfVerdict.RejectedMissingOrigin)),
  Std.HttpServer.CsrfVerdict.RejectedNoAllowedOrigin => Std.HttpServer.status_code_of(Std.HttpServer.ServerError.ForbiddenCsrf(Std.HttpServer.CsrfVerdict.RejectedNoAllowedOrigin)),
}
`,
        "utf8",
      );

      const chkRes = spawnSync(
        tautc,
        ["--allow-unpinned-std", "--std-dir", stagedStd, "check", proj],
        { encoding: "utf8" },
      );
      check(
        chkRes.status === 0,
        `tautc check passes for Std.HttpServer + Std.Ui.Sim (stdout=${chkRes.stdout} stderr=${chkRes.stderr})`,
      );

      // Verify caller module importing `Std.Ui.Sim` via staged stdlib
      const verCaller = spawnSync(
        tautc,
        ["--allow-unpinned-std", "--std-dir", stagedStd, "verify", "--json", proj],
        { encoding: "utf8" },
      );
      check(
        verCaller.status === 0,
        `tautc verify passes on SimUse importing Std.Ui.Sim (stdout=${verCaller.stdout} stderr=${verCaller.stderr})`,
      );

      // Direct `tautc verify --ci --json` against pinned stdlib verifying EVERY function of `Std.Ui.Sim`!
      const pinCiStd = createPinnedCiStd(work);
      const ciProj = join(work, "ci_sim_proj");
      mkdirSync(join(ciProj, "src", "VerifyUi"), { recursive: true });
      writeFileSync(
        join(ciProj, "taut.toml"),
        `[package]\nname = "verify_std_ui_sim_ci"\nversion = "0.1.0"\n`,
        "utf8",
      );
      const simSrc = readFileSync(simTt, "utf8").replace("module Std.Ui.Sim", "module VerifyUi.Sim");
      writeFileSync(join(ciProj, "src", "VerifyUi", "Sim.tt"), simSrc, "utf8");

      lockContracts(tautc, ciProj, ["--std-dir", pinCiStd]);
      const verCi = spawnSync(
        tautc,
        ["--std-dir", pinCiStd, "verify", "--ci", "--json", ciProj],
        { encoding: "utf8" },
      );
      check(
        verCi.status === 0,
        `tautc verify --ci passes on Std.Ui.Sim (stdout=${verCi.stdout} stderr=${verCi.stderr})`,
      );
      if (verCi.status === 0 && verCi.stdout.trim().startsWith("{")) {
        const vj = JSON.parse(verCi.stdout.trim()).report as {
          allProved: boolean;
          z3Version?: string;
          zombieZ3?: number;
          modules?: Array<{ functions: Array<{ status: string; vcs: Array<{ passed: boolean }> }> }>;
        };
        check(vj.allProved === true, `verify --ci allProved=true on Std.Ui.Sim`);
        check((vj.zombieZ3 ?? 0) === 0, `verify --ci report zombieZ3=0`);
        const totalFns = (vj.modules ?? []).reduce((a, m) => a + m.functions.length, 0);
        const totalVcs = (vj.modules ?? []).reduce(
          (a, m) => a + m.functions.reduce((b, f) => b + f.vcs.length, 0),
          0,
        );
        check(totalFns >= 8 && totalVcs >= 8, `Std.Ui.Sim proved ${totalFns} fns / ${totalVcs} VCs`);
      }
      const z3After = countZombieZ3();
      check(z3After === 0, `zombieZ3 must be 0 after verify --ci, got ${z3After}`);

      console.log(`  [§1] tsc --strict, fmt --check, check & verify --ci PASS (zombieZ3=${z3After})`);
    }

    // =========================================================================
    // §2 Fetch-Standard Direct Handler + Real Localhost HTTP Server Hygiene
    // =========================================================================
    {
      // Fail-closed MissingAuthVerifier check
      let missingVerifierThrew = false;
      try {
        createHttpHandler({
          routes: [
            {
              method: "GET",
              path: "/secret",
              auth: "Admin",
              handler: () => ({ ok: true }),
            },
          ],
          authVerifiers: {},
        });
      } catch (err: unknown) {
        missingVerifierThrew = String((err as Error)?.message).includes("MissingAuthVerifier");
      }
      check(missingVerifierThrew, "createHttpHandler throws MissingAuthVerifier for unbound non-public auth policy");

      const defectLog: Array<{ traceId: string; error: unknown }> = [];
      const ALLOWED_ORIGIN = "https://app.taut.dev";

      const orderSchema: import("../../std/runtime/_taut_http_server.mjs").WireSchemaLike<{ sku: string; qty: bigint }> = {
        _decode(raw: unknown) {
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
            return { ok: false, errors: [{ path: [], kind: "TypeMismatch", message: "Expected object" }] };
          }
          const rec = raw as Record<string, unknown>;
          const errors: Array<{ path: string[]; kind: string; message: string }> = [];
          let qty: bigint = 0n;
          try {
            qty = parseWireInt(rec.qty);
          } catch (e: unknown) {
            errors.push({
              path: ["qty"],
              kind: "InvalidInt",
              message: String((e as Error)?.message || "Expected exact Int"),
            });
          }
          if (typeof rec.sku !== "string" || rec.sku.length === 0) {
            errors.push({ path: ["sku"], kind: "InvalidText", message: "Expected non-empty sku" });
          }
          if (errors.length > 0) return { ok: false, errors };
          return { ok: true, value: { sku: rec.sku as string, qty } };
        },
        _encode(v: { sku: string; qty: bigint }) {
          return { sku: v.sku, qty: v.qty };
        },
      };

      const handler = createHttpHandler({
        allowedOrigin: ALLOWED_ORIGIN,
        maxBodyBytes: 256,
        onDefect: (ev) => {
          defectLog.push({ traceId: ev.traceId, error: ev.error });
        },
        authVerifiers: {
          Customer: (req) => {
            const auth = req.headers.get("authorization");
            if (auth === "Bearer valid-token") {
              return { id: "cust-42", role: "customer" };
            }
            const cookie = req.headers.get("cookie") || "";
            if (cookie.includes("session=valid-cookie")) {
              return { id: "cust-cookie", role: "customer" };
            }
            return { ok: false, error: "Unauthorized" };
          },
        },
        routes: [
          {
            method: "GET",
            path: "/api/items/{id}",
            auth: "public",
            handler: ({ params, query }) => ({
              id: params.id,
              filter: query.filter ?? null,
            }),
          },
          {
            method: "POST",
            path: "/api/orders",
            auth: "Customer",
            status: { ok: 201, Unauthorized: 401, OutOfStock: 409 },
            bodySchema: orderSchema,
            handler: ({ body, principal }) => {
              const b = body as { sku: string; qty: bigint };
              if (b.sku === "OOS") {
                throw new TautFail({ tag: "OutOfStock", sku: b.sku });
              }
              return {
                created: true,
                customer: (principal as { id: string }).id,
                sku: b.sku,
                qty: b.qty,
              };
            },
          },
          {
            method: "DELETE",
            path: "/api/orders/{id}",
            auth: "Customer",
            cookieAuth: true,
            status: { ok: 204, Unauthorized: 401 },
            handler: () => null,
          },
          {
            method: "POST",
            path: "/api/csrf-action",
            auth: "Customer",
            cookieAuth: true,
            status: { ok: 200, Unauthorized: 401 },
            handler: ({ principal }) => ({
              ok: true,
              who: (principal as { id: string }).id,
            }),
          },
          {
            method: "PUT",
            path: "/api/csrf-action",
            auth: "Customer",
            cookieAuth: true,
            status: { ok: 200, Unauthorized: 401 },
            handler: () => ({ ok: true, method: "PUT" }),
          },
          {
            method: "PATCH",
            path: "/api/csrf-action",
            auth: "Customer",
            cookieAuth: true,
            status: { ok: 200, Unauthorized: 401 },
            handler: () => ({ ok: true, method: "PATCH" }),
          },
          {
            method: "GET",
            path: "/api/boom",
            auth: "public",
            handler: () => {
              throw new Error("TOP_SECRET_DB_PASSWORD_LEAK_TEST");
            },
          },
          {
            method: "POST",
            path: "/api/upload",
            auth: "public",
            allowMultipart: true,
            handler: async ({ req }) => {
              const parts: Array<{
                name: string;
                filename: string | null;
                isFile: boolean;
                contentType: string;
                size: number;
                preview: string;
              }> = [];
              for await (const part of parseMultipartStream(req, {
                maxFileBytes: 1024,
                maxFiles: 2,
              })) {
                // Stream chunks manually to verify ReadableStream works without buffering
                const reader = part.stream.getReader();
                const chunks: Uint8Array[] = [];
                let total = 0;
                while (true) {
                  const { value, done } = await reader.read();
                  if (done) break;
                  if (value) {
                    chunks.push(value);
                    total += value.byteLength;
                  }
                }
                const merged = new Uint8Array(total);
                let off = 0;
                for (const c of chunks) {
                  merged.set(c, off);
                  off += c.byteLength;
                }
                parts.push({
                  name: part.name,
                  filename: part.filename,
                  isFile: part.isFile,
                  contentType: part.contentType,
                  size: total,
                  preview: new TextDecoder().decode(merged).slice(0, 64),
                });
              }
              return { count: parts.length, parts };
            },
          },
        ],
      });

      // 2a. Direct Cloudflare Workers / Durable Objects invocation (no TCP server!)
      const cfRes = await handler(new Request("https://worker.taut.dev/api/items/hello%20world?filter=active"));
      check(cfRes.status === 200, `Direct Fetch handler status 200, got ${cfRes.status}`);
      const cfJson = (await cfRes.json()) as { id: string; filter: string };
      check(
        cfJson.id === "hello world" && cfJson.filter === "active",
        `Direct Fetch handler decoded param + query: ${JSON.stringify(cfJson)}`,
      );

      // 2b. Real localhost server via serveHttp (Bun.serve on Bun, node:http on Node)
      const srv = await serveHttp(handler, { port: 0, hostname: "127.0.0.1" });
      openServers.push(srv);
      check(srv.port > 0, `serveHttp bound ephemeral port ${srv.port}`);

      // 200 GET
      const r200 = await fetch(`${srv.url}/api/items/item-99?filter=new`);
      check(r200.status === 200, `GET 200 got ${r200.status}`);
      const j200 = (await r200.json()) as { id: string; filter: string };
      check(j200.id === "item-99" && j200.filter === "new", "GET 200 payload exact");

      // HEAD on GET route
      const rHead = await fetch(`${srv.url}/api/items/item-99`, { method: "HEAD" });
      check(rHead.status === 200, `HEAD 200 got ${rHead.status}`);
      check((await rHead.text()) === "", "HEAD response body is empty");

      // OPTIONS with Allow header
      const rOpt = await fetch(`${srv.url}/api/items/item-99`, { method: "OPTIONS" });
      check(rOpt.status === 204, `OPTIONS 204 got ${rOpt.status}`);
      const optAllow = rOpt.headers.get("allow") || "";
      check(
        optAllow.includes("GET") && optAllow.includes("HEAD") && optAllow.includes("OPTIONS"),
        `OPTIONS Allow header includes GET, HEAD, OPTIONS: '${optAllow}'`,
      );

      // 201 Created with Bearer auth
      const r201 = await fetch(`${srv.url}/api/orders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer valid-token",
        },
        body: JSON.stringify({ sku: "WIDGET-1", qty: 5 }),
      });
      check(r201.status === 201, `POST 201 got ${r201.status}`);
      const j201 = (await r201.json()) as { created: boolean; customer: string; sku: string; qty: number };
      check(
        j201.created === true && j201.customer === "cust-42" && j201.qty === 5,
        `POST 201 payload exact: ${JSON.stringify(j201)}`,
      );

      // Mapped domain error 409
      const r409 = await fetch(`${srv.url}/api/orders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer valid-token",
        },
        body: JSON.stringify({ sku: "OOS", qty: 1 }),
      });
      check(r409.status === 409, `POST mapped TautFail 409 got ${r409.status}`);

      // 401 Unauthorized
      const r401 = await fetch(`${srv.url}/api/orders`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sku: "WIDGET-1", qty: 1 }),
      });
      check(r401.status === 401, `POST unauthenticated 401 got ${r401.status}`);

      // 404 Not Found
      const r404 = await fetch(`${srv.url}/api/does-not-exist`);
      check(r404.status === 404, `GET unknown path 404 got ${r404.status}`);

      // 405 Method Not Allowed + Allow header
      const r405 = await fetch(`${srv.url}/api/items/item-99`, { method: "DELETE" });
      check(r405.status === 405, `DELETE on GET-only route 405 got ${r405.status}`);
      const allow405 = r405.headers.get("allow") || "";
      check(
        allow405.includes("GET") && allow405.includes("HEAD") && allow405.includes("OPTIONS"),
        `405 Allow header set properly: '${allow405}'`,
      );

      // 413 Payload Too Large (with Content-Length)
      const bigBody = JSON.stringify({ sku: "A".repeat(400), qty: 1 });
      const r413 = await fetch(`${srv.url}/api/orders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer valid-token",
        },
        body: bigBody,
      });
      check(r413.status === 413, `POST > maxBodyBytes returns 413, got ${r413.status}`);

      // 413 Payload Too Large via streaming ReadableStream WITHOUT Content-Length (verifies chunk cap!)
      let chunksPulled = 0;
      const streamingOversizedReq = new Request("https://worker.taut.dev/api/orders", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer valid-token",
        },
        body: new ReadableStream({
          pull(controller) {
            chunksPulled += 1;
            if (chunksPulled > 20) {
              controller.close();
              return;
            }
            controller.enqueue(new TextEncoder().encode("x".repeat(100)));
          },
        }),
        // @ts-expect-error Node/Bun fetch duplex option for streaming request bodies
        duplex: "half",
      });
      const r413Stream = await handler(streamingOversizedReq);
      check(r413Stream.status === 413, `Streaming body > maxBodyBytes returns 413, got ${r413Stream.status}`);
      check(
        chunksPulled < 10,
        `Streaming 413 cancelled reader early before buffering whole stream (chunksPulled=${chunksPulled})`,
      );

      // 415 Unsupported Media Type
      const r415 = await fetch(`${srv.url}/api/orders`, {
        method: "POST",
        headers: {
          "content-type": "text/plain",
          authorization: "Bearer valid-token",
        },
        body: "hello",
      });
      check(r415.status === 415, `POST text/plain returns 415, got ${r415.status}`);

      // 422 Unprocessable Entity — lexeme-preserving rejection of `"9007199254740991.4"` as Int!
      const r422Float = await fetch(`${srv.url}/api/orders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer valid-token",
        },
        body: `{"sku":"WIDGET-1","qty":9007199254740991.4}`,
      });
      check(r422Float.status === 422, `POST 9007199254740991.4 as Int returns 422, got ${r422Float.status}`);
      const j422Float = (await r422Float.json()) as { error: string; issues: Array<{ path: string[]; kind: string }> };
      check(
        j422Float.error === "DecodeError" &&
          Array.isArray(j422Float.issues) &&
          j422Float.issues.some((i) => i.path.join(".") === "qty" && i.kind === "InvalidInt"),
        `422 structured DecodeError on 9007199254740991.4: ${JSON.stringify(j422Float)}`,
      );

      // 422 Prototype Pollution (`__proto__`)
      const r422Proto = await fetch(`${srv.url}/api/orders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer valid-token",
        },
        body: `{"__proto__":{"isAdmin":true},"sku":"X","qty":1}`,
      });
      check(r422Proto.status === 422, `POST __proto__ returns 422, got ${r422Proto.status}`);
      const j422Proto = (await r422Proto.json()) as { issues: Array<{ kind: string }> };
      check(
        j422Proto.issues?.some((i) => i.kind === "PrototypePollution"),
        `422 reports PrototypePollution: ${JSON.stringify(j422Proto)}`,
      );

      // 422 Depth limit (> 32)
      const deepJson = "[".repeat(36) + "1" + "]".repeat(36);
      const r422Depth = await fetch(`${srv.url}/api/orders`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer valid-token",
        },
        body: deepJson,
      });
      check(r422Depth.status === 422, `POST depth > 32 returns 422, got ${r422Depth.status}`);
      const j422Depth = (await r422Depth.json()) as { issues: Array<{ kind: string }> };
      check(
        j422Depth.issues?.some((i) => i.kind === "DepthLimitExceeded"),
        `422 reports DepthLimitExceeded: ${JSON.stringify(j422Depth)}`,
      );

      // 500 Opaque Internal Server Error with traceId — NEVER leaks stack or secret message
      const r500 = await fetch(`${srv.url}/api/boom`);
      check(r500.status === 500, `Unexpected throw returns 500, got ${r500.status}`);
      const raw500 = await r500.text();
      const j500 = JSON.parse(raw500) as { error: string; traceId: string };
      check(
        j500.error === "InternalError" &&
          typeof j500.traceId === "string" &&
          j500.traceId.length >= 16 &&
          r500.headers.get("x-taut-trace-id") === j500.traceId,
        `500 contains opaque traceId in body & header: ${raw500}`,
      );
      check(
        !raw500.includes("TOP_SECRET_DB_PASSWORD_LEAK_TEST") && !raw500.includes("at "),
        `500 NEVER leaks error message or stack trace: ${raw500}`,
      );
      check(
        defectLog.some((d) => d.traceId === j500.traceId),
        "onDefect hook received matching traceId",
      );

      // =======================================================================
      // §3 Strict Fail-Closed CSRF (`SPEC_V3_4_DRAFT.md` §C.4)
      // =======================================================================
      // (a) Origin mismatch -> 403
      const csrfMismatch = await fetch(`${srv.url}/api/csrf-action`, {
        method: "POST",
        headers: {
          cookie: "session=valid-cookie",
          origin: "https://evil.attacker.test",
        },
      });
      check(csrfMismatch.status === 403, `CSRF Origin mismatch -> 403, got ${csrfMismatch.status}`);

      // (b) Origin: "null" (sandboxed iframe / data: redirect) -> 403
      const csrfNull = await fetch(`${srv.url}/api/csrf-action`, {
        method: "POST",
        headers: {
          cookie: "session=valid-cookie",
          origin: "null",
        },
      });
      check(csrfNull.status === 403, `CSRF Origin: null -> 403, got ${csrfNull.status}`);

      // (c1) Missing Origin & missing Sec-Fetch-Site -> 403
      const csrfMissing = await fetch(`${srv.url}/api/csrf-action`, {
        method: "POST",
        headers: {
          cookie: "session=valid-cookie",
        },
      });
      check(csrfMissing.status === 403, `CSRF missing Origin & Sec-Fetch-Site -> 403, got ${csrfMissing.status}`);

      // (c2) Missing Origin & Sec-Fetch-Site: cross-site -> 403
      const csrfCross = await fetch(`${srv.url}/api/csrf-action`, {
        method: "POST",
        headers: {
          cookie: "session=valid-cookie",
          "sec-fetch-site": "cross-site",
        },
      });
      check(csrfCross.status === 403, `CSRF missing Origin + cross-site -> 403, got ${csrfCross.status}`);

      // PUT / PATCH / DELETE also enforce fail-closed CSRF!
      for (const m of ["PUT", "PATCH"]) {
        const rm = await fetch(`${srv.url}/api/csrf-action`, {
          method: m,
          headers: { cookie: "session=valid-cookie", origin: "https://evil.test" },
        });
        check(rm.status === 403, `CSRF ${m} Origin mismatch -> 403, got ${rm.status}`);
      }
      const rDelBad = await fetch(`${srv.url}/api/orders/ord-1`, {
        method: "DELETE",
        headers: { cookie: "session=valid-cookie", origin: "null" },
      });
      check(rDelBad.status === 403, `CSRF DELETE Origin: null -> 403, got ${rDelBad.status}`);

      // Valid matching Origin -> 200 (and 204 for DELETE)
      const csrfValidOrigin = await fetch(`${srv.url}/api/csrf-action`, {
        method: "POST",
        headers: {
          cookie: "session=valid-cookie",
          origin: ALLOWED_ORIGIN,
        },
      });
      check(csrfValidOrigin.status === 200, `CSRF valid matching Origin -> 200, got ${csrfValidOrigin.status}`);

      // Absent Origin + Sec-Fetch-Site: same-origin -> 200
      const csrfSameOriginSecFetch = await fetch(`${srv.url}/api/csrf-action`, {
        method: "POST",
        headers: {
          cookie: "session=valid-cookie",
          "sec-fetch-site": "same-origin",
        },
      });
      check(
        csrfSameOriginSecFetch.status === 200,
        `CSRF absent Origin + Sec-Fetch-Site: same-origin -> 200, got ${csrfSameOriginSecFetch.status}`,
      );

      const rDelGood = await fetch(`${srv.url}/api/orders/ord-1`, {
        method: "DELETE",
        headers: { cookie: "session=valid-cookie", origin: ALLOWED_ORIGIN },
      });
      check(rDelGood.status === 204, `CSRF DELETE valid Origin -> 204, got ${rDelGood.status}`);

      // Direct unit check on checkCsrf with no allowedOrigin configured -> fail closed!
      const noOriginCfg = checkCsrf(
        new Request("https://app.taut.dev/x", {
          method: "POST",
          headers: { cookie: "s=1", origin: "https://app.taut.dev" },
        }),
        { allowedOrigin: null, cookieAuth: true },
      );
      check(!noOriginCfg.ok, "checkCsrf fails closed when allowedOrigin is missing");

      // =======================================================================
      // §4 Streaming Multipart Upload (`parseMultipartStream`)
      // =======================================================================
      const boundary = "----TautBoundary987654";
      const mpBody =
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="title"\r\n\r\n` +
        `Quarter 4 Report\r\n` +
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="attachment"; filename="report.csv"\r\n` +
        `Content-Type: text/csv\r\n\r\n` +
        `id,amount\n1,19.99\n2,42.50\r\n` +
        `--${boundary}--\r\n`;

      const mpRes = await fetch(`${srv.url}/api/upload`, {
        method: "POST",
        headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
        body: mpBody,
      });
      check(mpRes.status === 200, `Multipart upload over localhost HTTP -> 200, got ${mpRes.status}`);
      const mpJson = (await mpRes.json()) as {
        count: number;
        parts: Array<{ name: string; filename: string | null; isFile: boolean; preview: string; contentType: string }>;
      };
      check(
        mpJson.count === 2 &&
          mpJson.parts[0].name === "title" &&
          mpJson.parts[0].isFile === false &&
          mpJson.parts[0].preview === "Quarter 4 Report" &&
          mpJson.parts[1].name === "attachment" &&
          mpJson.parts[1].filename === "report.csv" &&
          mpJson.parts[1].isFile === true &&
          mpJson.parts[1].contentType === "text/csv" &&
          mpJson.parts[1].preview === "id,amount\n1,19.99\n2,42.50",
        `Multipart streamed parts exact: ${JSON.stringify(mpJson)}`,
      );

      // 3-byte chunk split stress test (boundaries split across tiny chunks!)
      const mpBytes = new TextEncoder().encode(mpBody);
      const tinyChunkReq = new Request("https://worker.taut.dev/api/upload", {
        method: "POST",
        headers: { "content-type": `multipart/form-data; boundary="${boundary}"` },
        body: new ReadableStream({
          start(controller) {
            for (let i = 0; i < mpBytes.length; i += 3) {
              controller.enqueue(mpBytes.subarray(i, Math.min(mpBytes.length, i + 3)));
            }
            controller.close();
          },
        }),
        // @ts-expect-error duplex for streaming request body
        duplex: "half",
      });
      const tinyParts: Array<{ name: string; text: string }> = [];
      for await (const p of parseMultipartStream(tinyChunkReq, { maxFileBytes: 1024, maxFiles: 2 })) {
        tinyParts.push({ name: p.name, text: await p.text() });
      }
      check(
        tinyParts.length === 2 &&
          tinyParts[0].text === "Quarter 4 Report" &&
          tinyParts[1].text === "id,amount\n1,19.99\n2,42.50",
        `Multipart 3-byte chunk split parsed identically: ${JSON.stringify(tinyParts)}`,
      );

      // Multipart `maxFileBytes` enforcement mid-stream
      let maxFileHit = false;
      const bigFileMp =
        `--${boundary}\r\n` +
        `Content-Disposition: form-data; name="f"; filename="big.bin"\r\n` +
        `Content-Type: application/octet-stream\r\n\r\n` +
        `${"Z".repeat(500)}\r\n` +
        `--${boundary}--\r\n`;
      try {
        const reqBig = new Request("https://worker.taut.dev/u", {
          method: "POST",
          headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
          body: bigFileMp,
        });
        for await (const p of parseMultipartStream(reqBig, { maxFileBytes: 64, maxFiles: 2 })) {
          await p.bytes();
        }
      } catch (err: unknown) {
        maxFileHit = (err as { tag?: string })?.tag === "PayloadTooLarge";
      }
      check(maxFileHit, "parseMultipartStream rejects file exceeding maxFileBytes with PayloadTooLarge");

      // Multipart `maxFiles` enforcement
      let maxFilesHit = false;
      const twoFilesMp =
        `--${boundary}\r\nContent-Disposition: form-data; name="a"; filename="a.txt"\r\n\r\nhi\r\n` +
        `--${boundary}\r\nContent-Disposition: form-data; name="b"; filename="b.txt"\r\n\r\nbye\r\n` +
        `--${boundary}--\r\n`;
      try {
        const reqTwo = new Request("https://worker.taut.dev/u", {
          method: "POST",
          headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
          body: twoFilesMp,
        });
        for await (const p of parseMultipartStream(reqTwo, { maxFileBytes: 1024, maxFiles: 1 })) {
          await p.bytes();
        }
      } catch (err: unknown) {
        maxFilesHit = (err as { tag?: string })?.tag === "TooManyFiles";
      }
      check(maxFilesHit, "parseMultipartStream rejects file count exceeding maxFiles with TooManyFiles");

      await srv.close();
      console.log(`  [§2-§4] HTTP hygiene, CSRF, & streaming multipart PASS (${engine})`);
    }

    // =========================================================================
    // §5 Real Localhost SSE Server + `_taut_sse_client.mjs` End-to-End
    // =========================================================================
    {
      let connectAttempt = 0;
      const receivedLastEventIds: Array<string | null> = [];
      const receivedAuthHeaders: Array<string | null> = [];
      let serverCleanupLog: string[] = [];
      let abortStreamCleanupDone = false;

      const sseHandler = createHttpHandler({
        keepAliveMs: 40,
        authVerifiers: {
          RoomUser: (req) => {
            const auth = req.headers.get("authorization");
            if (auth === "Bearer sse-secret") return { userId: "u-1" };
            return { ok: false, error: "Unauthorized" };
          },
        },
        routes: [
          {
            method: "GET",
            path: "/sse/rooms/{code}",
            auth: "RoomUser",
            sse: true,
            status: { RoomNotFound: 404, Unauthorized: 401 },
            decodeQuery: (q) => {
              if (q && typeof q === "object" && "mode" in q && q.mode === "bad") {
                return { ok: false, errors: [{ path: ["mode"], kind: "InvalidMode", message: "bad mode" }] };
              }
              return { ok: true, value: q };
            },
            handler: ({ params, req, scope }) => {
              // Pre-header lookup: 404 BEFORE 200 text/event-stream!
              if (params.code === "MISSING") {
                throw new TautFail({ tag: "RoomNotFound", code: params.code });
              }

              receivedAuthHeaders.push(req.headers.get("authorization"));
              receivedLastEventIds.push(req.headers.get("last-event-id"));

              if (params.code === "RECONNECT") {
                connectAttempt += 1;
                if (connectAttempt === 1) {
                  // Instance A: sends rev 10 (id=1), duplicate rev 10 (id=2 -> dropped), rev 20 (id=3), then drops connection!
                  return {
                    instanceId: "inst-A",
                    start(emit: SseEmitter) {
                      emit.send({ rev: 10, msg: "first" }, "1");
                      emit.send({ rev: 10, msg: "dup-should-drop" }, "2");
                      emit.send({ rev: 20, msg: "second" }, "3");
                      setTimeout(() => emit.close(), 30);
                    },
                  };
                }
                if (connectAttempt === 2) {
                  // Transient 503 -> client must backoff & retry with Last-Event-ID!
                  return new Response(JSON.stringify({ error: "ServiceUnavailable" }), {
                    status: 503,
                    headers: { "content-type": "application/json" },
                  });
                }
                // Instance B (server restart!): lower revisions 5 and 6 MUST be delivered because instanceId changed!
                return {
                  instanceId: "inst-B",
                  start(emit: SseEmitter) {
                    emit.send({ rev: 5, msg: "after-restart-1" }, "4");
                    emit.send({ rev: 6, msg: "after-restart-2" }, "5");
                    // Stay open for keep-alive verification until client unsubscribes
                  },
                };
              }

              if (params.code === "MID_ERROR") {
                return {
                  instanceId: "inst-err",
                  start(emit: SseEmitter) {
                    emit.send({ rev: 1, msg: "before-err" }, "1");
                    setTimeout(() => {
                      emit.error({ tag: "RoomClosed", reason: "host_ended" });
                    }, 20);
                  },
                };
              }

              if (params.code === "MID_DEFECT") {
                return {
                  instanceId: "inst-def",
                  async *[Symbol.asyncIterator]() {
                    yield { id: "1", data: { rev: 1, msg: "before-defect" } };
                    await sleep(20);
                    throw new Error("INTERNAL_SSE_CRASH_SECRET");
                  },
                };
              }

              if (params.code === "ABORT_TEST") {
                scope.onExit(() => {
                  serverCleanupLog.push("onExit-1");
                });
                scope.onAbort(() => {
                  serverCleanupLog.push("onAbort-2");
                });
                scope.onExit(() => {
                  serverCleanupLog.push("onExit-3");
                  abortStreamCleanupDone = true;
                });
                return {
                  instanceId: "inst-abort",
                  start(emit: SseEmitter) {
                    emit.send({ rev: 1, msg: "alive" }, "1");
                    // Keep open until client aborts
                  },
                };
              }

              return {
                instanceId: "inst-default",
                start(emit: SseEmitter) {
                  emit.send({ rev: 1, msg: "ok" }, "1");
                },
              };
            },
          },
        ],
      });

      const sseSrv = await serveHttp(sseHandler, { port: 0, hostname: "127.0.0.1" });
      openServers.push(sseSrv);

      // 5a. Pre-header 401 -> terminal, 0 retries
      {
        const errs: Array<{ kind: string; status?: number; terminal: boolean }> = [];
        let reconnects = 0;
        const sub = subscribeSse({
          url: `${sseSrv.url}/sse/rooms/RECONNECT`,
          headers: { Authorization: "Bearer wrong" },
          key: "auth-401",
          backoffMs: 10,
          onError: (e) => errs.push(e),
          onReconnect: () => {
            reconnects++;
          },
        });
        openSubs.push(sub);
        await waitFor(() => errs.length > 0, 2000);
        await sleep(60);
        check(
          errs.length === 1 && errs[0].kind === "HttpError" && errs[0].status === 401 && errs[0].terminal === true,
          `SSE 401 is terminal HttpError: ${JSON.stringify(errs)}`,
        );
        check(reconnects === 0, `SSE 401 must NOT retry (reconnects=${reconnects})`);
        sub.unsubscribe();
      }

      // 5b. Pre-header 404 (RoomNotFound before 200 headers!) -> terminal, 0 retries
      {
        const errs: Array<{ kind: string; status?: number; terminal: boolean }> = [];
        let reconnects = 0;
        const sub = subscribeSse({
          url: `${sseSrv.url}/sse/rooms/MISSING`,
          headers: { Authorization: "Bearer sse-secret" },
          key: "room-404",
          backoffMs: 10,
          onError: (e) => errs.push(e),
          onReconnect: () => {
            reconnects++;
          },
        });
        openSubs.push(sub);
        await waitFor(() => errs.length > 0, 2000);
        await sleep(60);
        check(
          errs.length === 1 && errs[0].kind === "HttpError" && errs[0].status === 404 && errs[0].terminal === true,
          `SSE pre-header 404 is terminal: ${JSON.stringify(errs)}`,
        );
        check(reconnects === 0, `SSE 404 must NOT retry (reconnects=${reconnects})`);
        sub.unsubscribe();
      }

      // 5c. Pre-header 422 validation error before 200 headers
      {
        const r422 = await fetch(`${sseSrv.url}/sse/rooms/ANY?mode=bad`, {
          headers: { Authorization: "Bearer sse-secret" },
        });
        check(r422.status === 422, `SSE pre-header invalid query returns 422, got ${r422.status}`);
      }

      // 5d. Reconnect + 503 backoff + Last-Event-ID + taut_meta instanceId reset of lastRevision!
      {
        const events: Array<{ rev: number; msg: string }> = [];
        const opens: Array<{ instanceId: string; instanceChanged: boolean; reconnected: boolean }> = [];
        const reconnectLog: Array<{ attempt: number; lastEventId: string | null }> = [];
        const errs: unknown[] = [];

        const sub = subscribeSse<{ rev: number; msg: string }>({
          url: `${sseSrv.url}/sse/rooms/RECONNECT`,
          headers: { Authorization: "Bearer sse-secret" },
          key: "room",
          sourceId: "room:RECONNECT",
          backoffMs: 15,
          maxBackoffMs: 60,
          jitter: () => 0.5,
          revision: (ev) => ev.rev,
          onOpen: (info) => opens.push(info),
          onEvent: (ev) => events.push(ev),
          onReconnect: (r) => reconnectLog.push(r),
          onError: (e) => errs.push(e),
        });
        openSubs.push(sub);

        const gotAll = await waitFor(() => events.length >= 4, 4000);
        check(gotAll, `SSE received all 4 deduplicated+post-restart events (got ${events.length})`);
        check(errs.length === 0, `No terminal errors during transient drop+503 reconnect: ${JSON.stringify(errs)}`);
        check(
          events.map((e) => e.msg).join(",") === "first,second,after-restart-1,after-restart-2",
          `SSE deduped rev=10 AND reset lastRevision on instanceId inst-A->inst-B: ${JSON.stringify(events)}`,
        );
        check(
          opens.length >= 2 &&
            opens[0].instanceId === "inst-A" &&
            opens[0].instanceChanged === false &&
            opens[1].instanceId === "inst-B" &&
            opens[1].instanceChanged === true &&
            opens[1].reconnected === true,
          `SSE onOpen reported inst-A then instanceChanged=true inst-B: ${JSON.stringify(opens)}`,
        );
        check(
          receivedLastEventIds[0] === null &&
            receivedLastEventIds[1] === "3" &&
            receivedLastEventIds[2] === "3",
          `SSE sent Last-Event-ID: 3 on reconnect attempts: ${JSON.stringify(receivedLastEventIds)}`,
        );
        check(
          receivedAuthHeaders.every((h) => h === "Bearer sse-secret"),
          "SSE streaming fetch preserved Authorization header across reconnects",
        );
        check(reconnectLog.length >= 2, `Observed drop + 503 reconnects (${reconnectLog.length})`);
        const st = sub.getState();
        check(
          st.instanceId === "inst-B" && st.lastRevision === 6 && st.lastEventId === "5",
          `SSE client state tracks (instanceId, lastRevision, lastEventId): ${JSON.stringify(st)}`,
        );
        sub.unsubscribe();
      }

      // 5e. Mid-stream `taut_error` -> terminal (NO retry!)
      {
        const events: unknown[] = [];
        const errs: Array<{ kind: string; error?: unknown; terminal: boolean }> = [];
        let reconnects = 0;
        const sub = subscribeSse({
          url: `${sseSrv.url}/sse/rooms/MID_ERROR`,
          headers: { Authorization: "Bearer sse-secret" },
          key: "mid-err",
          backoffMs: 10,
          onEvent: (e) => events.push(e),
          onError: (e) => errs.push(e),
          onReconnect: () => {
            reconnects++;
          },
        });
        openSubs.push(sub);
        await waitFor(() => errs.length > 0, 2000);
        await sleep(60);
        check(events.length === 1, `Received 1 event before taut_error, got ${events.length}`);
        check(
          errs.length === 1 &&
            errs[0].kind === "StreamError" &&
            errs[0].terminal === true &&
            (errs[0].error as { tag?: string })?.tag === "RoomClosed",
          `taut_error is terminal StreamError: ${JSON.stringify(errs)}`,
        );
        check(reconnects === 0, `taut_error must NOT reconnect (reconnects=${reconnects})`);
        sub.unsubscribe();
      }

      // 5f. Mid-stream `taut_defect` -> terminal opaque traceId (NO retry, NO secret leak!)
      {
        const errs: Array<{ kind: string; traceId?: string | null; terminal: boolean }> = [];
        let reconnects = 0;
        const sub = subscribeSse({
          url: `${sseSrv.url}/sse/rooms/MID_DEFECT`,
          headers: { Authorization: "Bearer sse-secret" },
          key: "mid-def",
          backoffMs: 10,
          onError: (e) => errs.push(e),
          onReconnect: () => {
            reconnects++;
          },
        });
        openSubs.push(sub);
        await waitFor(() => errs.length > 0, 2000);
        await sleep(60);
        check(
          errs.length === 1 &&
            errs[0].kind === "StreamDefect" &&
            errs[0].terminal === true &&
            typeof errs[0].traceId === "string" &&
            errs[0].traceId.length >= 16 &&
            !JSON.stringify(errs).includes("INTERNAL_SSE_CRASH_SECRET"),
          `taut_defect is terminal with opaque traceId: ${JSON.stringify(errs)}`,
        );
        check(reconnects === 0, `taut_defect must NOT reconnect (reconnects=${reconnects})`);
        sub.unsubscribe();
      }

      // 5g. Schema decode failure -> terminal (NO retry!)
      {
        const errs: Array<{ kind: string; terminal: boolean }> = [];
        let reconnects = 0;
        const sub = subscribeSse({
          url: `${sseSrv.url}/sse/rooms/ABORT_TEST`,
          headers: { Authorization: "Bearer sse-secret" },
          key: "bad-decode",
          backoffMs: 10,
          decode: () => ({ ok: false, message: "schema mismatch test" }),
          onError: (e) => errs.push(e),
          onReconnect: () => {
            reconnects++;
          },
        });
        openSubs.push(sub);
        await waitFor(() => errs.length > 0, 2000);
        await sleep(50);
        check(
          errs.length === 1 && errs[0].kind === "DecodeError" && errs[0].terminal === true,
          `Schema decode error is terminal DecodeError: ${JSON.stringify(errs)}`,
        );
        check(reconnects === 0, `Decode error must NOT reconnect (reconnects=${reconnects})`);
        sub.unsubscribe();
      }

      // 5h. Epoch retirement STRICTLY BEFORE AbortController.abort() + real server Scope abort cleanup!
      {
        // Part 1: Hostile fetchImpl synchronously pushing SSE data inside signal 'abort' listener
        let postAbortEvents = 0;
        let postAbortErrors = 0;
        let sawAbortSignal = false;
        let activeAtAbortTime: boolean | null = null;

        let subRef: ReturnType<typeof subscribeSse> | null = null;
        const hostileFetch = Object.assign(async (_u: RequestInfo | URL, init?: RequestInit) => {
          const sig = init?.signal;
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              const enc = new TextEncoder();
              controller.enqueue(enc.encode(`event: taut_meta\ndata: {"instanceId":"sync-abort-inst"}\n\n`));
              sig?.addEventListener("abort", () => {
                sawAbortSignal = true;
                activeAtAbortTime = subRef ? subRef.active : null;
                try {
                  controller.enqueue(enc.encode(`id: 99\ndata: {"rev":99,"msg":"MUST_NOT_LEAK"}\n\n`));
                  controller.close();
                } catch {}
              });
            },
          });
          return new Response(body, {
            status: 200,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
          });
        }, { preconnect: () => { throw new Error("Unexpected preconnect"); } });

        let opened = false;
        subRef = subscribeSse({
          url: "https://mock.local/sse",
          key: "epoch-race",
          fetchImpl: hostileFetch,
          onOpen: () => {
            opened = true;
          },
          onEvent: () => {
            postAbortEvents++;
          },
          onError: () => {
            postAbortErrors++;
          },
        });
        await waitFor(() => opened, 1000);
        subRef.unsubscribe();
        await sleep(30);
        check(sawAbortSignal, "unsubscribe triggered AbortController.abort()");
        check(
          activeAtAbortTime === false,
          `Epoch retired STRICTLY BEFORE abort() fired (activeAtAbortTime=${activeAtAbortTime})`,
        );
        check(
          postAbortEvents === 0 && postAbortErrors === 0,
          `Zero post-abort callbacks leaked (events=${postAbortEvents}, errors=${postAbortErrors})`,
        );

        // Part 2: Real localhost server Scope LIFO cleanup when client aborts SSE!
        serverCleanupLog = [];
        abortStreamCleanupDone = false;
        let gotAlive = false;
        const realSub = subscribeSse<{ rev: number; msg: string }>({
          url: `${sseSrv.url}/sse/rooms/ABORT_TEST`,
          headers: { Authorization: "Bearer sse-secret" },
          key: "real-abort",
          onEvent: (ev) => {
            if (ev.msg === "alive") gotAlive = true;
          },
        });
        openSubs.push(realSub);
        await waitFor(() => gotAlive, 2000);
        realSub.unsubscribe();
        const cleaned = await waitFor(() => abortStreamCleanupDone, 3000);
        check(cleaned, "Real localhost SSE server ran Scope cleanup immediately on client abort");
        check(
          serverCleanupLog.join(",") === "onExit-3,onAbort-2,onExit-1",
          `Server SSE Scope ran onExit/onAbort in strict LIFO order: ${serverCleanupLog.join(",")}`,
        );
      }

      // 5i. Verify `: keep-alive` comment frame emitted over real HTTP
      {
        const ac = new AbortController();
        const r = await fetch(`${sseSrv.url}/sse/rooms/KEEPALIVE`, {
          headers: { Authorization: "Bearer sse-secret" },
          signal: ac.signal,
        });
        check(r.status === 200, "SSE keep-alive route returned 200");
        check(
          (r.headers.get("x-taut-stream-instance") || "").length > 0,
          "SSE response includes X-Taut-Stream-Instance header",
        );
        const reader = r.body!.getReader();
        const td = new TextDecoder();
        let text = "";
        const deadline = Date.now() + 1000;
        while (Date.now() < deadline && !text.includes(": keep-alive")) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) text += td.decode(value, { stream: true });
        }
        ac.abort();
        try {
          await reader.cancel();
        } catch {}
        check(text.includes("event: taut_meta"), "SSE raw stream begins with event: taut_meta");
        check(text.includes(": keep-alive\n\n"), "SSE raw stream emits periodic : keep-alive comment");
      }

      await sseSrv.close();
      console.log(`  [§5] Real localhost SSE server + client E2E PASS (${engine})`);
    }

    // =========================================================================
    // §6 Interrupted-Execution & Deploy-Skew Simulation (`_taut_sim_e2e.mjs`)
    // =========================================================================
    {
      // 6a. Standalone deterministic delta-debugger `shrinkTrace` verification
      const noisyTrace = [
        "n0", "n1", "trigger_A", "n2", "n3", "n4", "n5", "trigger_B", "n6", "n7", "n8", "n9",
      ];
      const shrunk = await shrinkTrace(
        noisyTrace,
        (cand) => cand.includes("trigger_A") && cand.includes("trigger_B"),
      );
      check(
        shrunk.length === 2 && shrunk[0] === "trigger_A" && shrunk[1] === "trigger_B",
        `shrinkTrace minimized 12-step trace to exact 2-step counterexample: ${JSON.stringify(shrunk)}`,
      );

      // Shared Checkout World Factory configurable with bug switches:
      //   - `useReserveOrResume`: false => deliberately broken double-charge server!
      //   - `flushOnAccountSwitch`: false => deliberately broken user-data leak!
      //   - `guardImeComposition`: false => deliberately broken IME overwrite!
      interface CheckoutWorld {
        principal: string;
        displayedPrincipalData: string | null;
        orderId: string;
        orderVersion: number;
        clientState: "Ready" | "Sending" | "Uncertain" | "Paid" | "Declined";
        clientOpKey: string;
        clientReceipt: string | null;
        storageDurability: "BestEffort" | "Evicted";
        localOutbox: Array<{ opKey: string; orderId: string; orderVersion: number }>;
        serverAttemptsByOrder: Map<string, { opKey: string; status: "reserved" | "paid"; receipt: string | null }>;
        serverAttemptsByOpKey: Map<string, { orderId: string; receipt: string | null }>;
        providerChargeCount: number;
        providerLastReceipt: string | null;
        delayedReply: { opKey: string; receipt: string | null } | null;
        composing: boolean;
        localDraft: string;
        remotePending: boolean;
        clobberedDuringComposition: boolean;
        deploySkewHandled: boolean;
        submit(opKey: string, schemaVersion?: number): { receipt: string };
        lookup(opKey: string | null): { status: "paid" | "none"; receipt: string | null };
      }

      function makeCheckoutWorld(opts: {
        useReserveOrResume: boolean;
        flushOnAccountSwitch: boolean;
        guardImeComposition: boolean;
      }): CheckoutWorld {
        const w: CheckoutWorld = {
          principal: "user-alice",
          displayedPrincipalData: "user-alice",
          orderId: "ord-42",
          orderVersion: 7,
          clientState: "Ready",
          clientOpKey: "tab1:0",
          clientReceipt: null,
          storageDurability: "BestEffort",
          localOutbox: [],
          serverAttemptsByOrder: new Map(),
          serverAttemptsByOpKey: new Map(),
          providerChargeCount: 0,
          providerLastReceipt: null,
          delayedReply: null,
          composing: false,
          localDraft: "",
          remotePending: false,
          clobberedDuringComposition: false,
          deploySkewHandled: true,
          submit(opKey: string, schemaVersion = 2) {
            // Deploy skew: v1 client omits optional `clientMeta` field; v2 server accepts both v1 & v2 cleanly
            if (schemaVersion !== 1 && schemaVersion !== 2) {
              w.deploySkewHandled = false;
              throw new Error("UnsupportedSchemaVersion");
            }
            const orderKey = `${w.orderId}@v${w.orderVersion}`;
            if (opts.useReserveOrResume) {
              // Atomic reserve_or_resume keyed on (order_id, order_version) — immune to distinct OpKey from 2nd tab!
              const existing = w.serverAttemptsByOrder.get(orderKey);
              if (existing) {
                if (!existing.receipt) {
                  existing.receipt = w.providerLastReceipt || `RCPT-${w.providerChargeCount}`;
                  existing.status = "paid";
                }
                return { receipt: existing.receipt };
              }
              w.providerChargeCount += 1;
              const receipt = `RCPT-${w.providerChargeCount}`;
              w.providerLastReceipt = receipt;
              w.serverAttemptsByOrder.set(orderKey, { opKey, status: "paid", receipt });
              w.serverAttemptsByOpKey.set(opKey, { orderId: w.orderId, receipt });
              return { receipt };
            } else {
              // BROKEN: deduplicates only by client OpKey (fails on concurrent tab with distinct OpKey OR cleared storage!)
              const existing = w.serverAttemptsByOpKey.get(opKey);
              if (existing?.receipt) return { receipt: existing.receipt };
              w.providerChargeCount += 1;
              const receipt = `RCPT-${w.providerChargeCount}`;
              w.providerLastReceipt = receipt;
              w.serverAttemptsByOpKey.set(opKey, { orderId: w.orderId, receipt });
              return { receipt };
            }
          },
          lookup(opKey: string | null) {
            const orderKey = `${w.orderId}@v${w.orderVersion}`;
            const byOrder = w.serverAttemptsByOrder.get(orderKey);
            if (byOrder?.receipt) return { status: "paid", receipt: byOrder.receipt };
            if (opKey) {
              const byKey = w.serverAttemptsByOpKey.get(opKey);
              if (byKey?.receipt) return { status: "paid", receipt: byKey.receipt };
            }
            return { status: "none", receipt: null };
          },
        };
        return w;
      }

      function createCheckoutSimHandlers(opts: {
        useReserveOrResume: boolean;
        flushOnAccountSwitch: boolean;
        guardImeComposition: boolean;
      }) {
        return {
          checkpoints: DEFAULT_CHECKPOINTS,
          scenarios: DEFAULT_SCENARIOS,
          createWorld: () => makeCheckoutWorld(opts),
          runCheckpoint(w: CheckoutWorld, cp: string) {
            const orderKey = `${w.orderId}@v${w.orderVersion}`;
            if (cp === "intent_persisted") {
              w.localOutbox.push({
                opKey: w.clientOpKey,
                orderId: w.orderId,
                orderVersion: w.orderVersion,
              });
              w.clientState = "Sending";
            } else if (cp === "request_submitted") {
              w.clientState = "Sending";
              if (opts.useReserveOrResume && !w.serverAttemptsByOrder.has(orderKey)) {
                w.serverAttemptsByOrder.set(orderKey, {
                  opKey: w.clientOpKey,
                  status: "reserved",
                  receipt: null,
                });
              }
            } else if (cp === "provider_accepted") {
              if (!w.providerLastReceipt) {
                w.providerChargeCount += 1;
                w.providerLastReceipt = `RCPT-${w.providerChargeCount}`;
              }
              w.delayedReply = { opKey: w.clientOpKey, receipt: w.providerLastReceipt };
            } else if (cp === "server_committed") {
              const rcpt = w.providerLastReceipt || `RCPT-${w.providerChargeCount || 1}`;
              w.serverAttemptsByOrder.set(orderKey, {
                opKey: w.clientOpKey,
                status: "paid",
                receipt: rcpt,
              });
              w.serverAttemptsByOpKey.set(w.clientOpKey, { orderId: w.orderId, receipt: rcpt });
            } else if (cp === "response_received") {
              const rcpt = w.providerLastReceipt;
              if (rcpt && (w.clientState === "Sending" || w.clientState === "Uncertain")) {
                w.clientState = "Paid";
                w.clientReceipt = rcpt;
                w.localOutbox = [];
              }
            }
          },
          runScenario(w: CheckoutWorld, sc: string) {
            if (sc === "fresh_reload") {
              // Tab killed & reloaded from durable local outbox
              const saved = w.localOutbox[0];
              if (saved) {
                w.clientOpKey = saved.opKey;
                w.clientState = "Uncertain";
                const res = w.lookup(saved.opKey);
                if (res.status === "paid") {
                  w.clientState = "Paid";
                  w.clientReceipt = res.receipt;
                  w.localOutbox = [];
                } else {
                  const s = w.submit(saved.opKey);
                  w.clientState = "Paid";
                  w.clientReceipt = s.receipt;
                  w.localOutbox = [];
                }
              }
            } else if (sc === "concurrent_tab_distinct_opkey") {
              // Second tab opens with independent OpKey on same (order_id, order_version)!
              const tab2OpKey = "tab2:0";
              w.submit(tab2OpKey);
            } else if (sc === "delayed_earlier_reply") {
              // First reconcile / retry, then stale earlier reply arrives out of order
              if (w.clientState === "Sending" || w.clientState === "Uncertain") {
                const s = w.submit(w.clientOpKey);
                w.clientState = "Paid";
                w.clientReceipt = s.receipt;
              }
              if (w.delayedReply && w.clientState === "Paid") {
                // Stale reply ignored once Paid (idempotent)
                w.delayedReply = null;
              }
            } else if (sc === "deploy_skew_prev_client_new_server") {
              // Previous client (v1 schema payload) talks to upgraded v2 server
              const s = w.submit("prev-client-v1:0", 1);
              w.clientState = "Paid";
              w.clientReceipt = s.receipt;
            } else if (sc === "account_switch") {
              // Principal changes mid-flight!
              w.principal = "user-bob";
              if (opts.flushOnAccountSwitch) {
                w.displayedPrincipalData = null;
                w.clientState = "Ready";
                w.clientReceipt = null;
                w.localOutbox = [];
              }
              // (If flushOnAccountSwitch is false, displayedPrincipalData still holds "user-alice"!)
            } else if (sc === "cleared_browser_storage") {
              // Browser storage evicted mid-flight -> outbox gone, must recover honestly via server lookup!
              w.storageDurability = "Evicted";
              w.localOutbox = [];
              const found = w.lookup(null);
              if (found.status === "paid") {
                w.clientState = "Paid";
                w.clientReceipt = found.receipt;
              } else {
                // Honest recovery via new submit (safe under reserve_or_resume!)
                const s = w.submit("recovered-fresh-install:0");
                w.clientState = "Paid";
                w.clientReceipt = s.receipt;
              }
            }
          },
          runBrowserBoundaryEvent(w: CheckoutWorld, ev: string) {
            if (ev === "CompositionStarted") {
              w.composing = true;
            } else if (ev === "DraftChanged") {
              w.localDraft = "にほんご-draft";
            } else if (ev === "RemoteRefreshCompleted") {
              if (w.composing) {
                if (opts.guardImeComposition) {
                  w.remotePending = true;
                } else {
                  // BROKEN: clobbers user's active IME composition!
                  w.localDraft = "stale-server-text";
                  w.clobberedDuringComposition = true;
                }
              } else {
                w.localDraft = "server-refreshed-text";
                w.remotePending = false;
              }
            } else if (ev === "CompositionCommitted") {
              w.composing = false;
            }
          },
          invariant(w: CheckoutWorld) {
            if (w.providerChargeCount > 1) {
              return {
                ok: false,
                reason: `DOUBLE CHARGE DETECTED: providerChargeCount=${w.providerChargeCount}`,
              };
            }
            if (w.displayedPrincipalData !== null && w.displayedPrincipalData !== w.principal) {
              return {
                ok: false,
                reason: `CROSS-ACCOUNT DATA LEAK: principal=${w.principal} still sees ${w.displayedPrincipalData}`,
              };
            }
            if (w.clobberedDuringComposition) {
              return {
                ok: false,
                reason: "IME COMPOSITION CLOBBERED by RemoteRefreshCompleted",
              };
            }
            if (!w.deploySkewHandled) {
              return { ok: false, reason: "DEPLOY SKEW FAILURE" };
            }
            return { ok: true };
          },
        };
      }

      // 6b. Deliberately BROKEN double-charge machine MUST fail AND produce a shrunk counterexample!
      const brokenDoubleCharge = await runInterruptedSim({
        ...createCheckoutSimHandlers({
          useReserveOrResume: false,
          flushOnAccountSwitch: true,
          guardImeComposition: true,
        }),
        shrink: true,
      });
      check(!brokenDoubleCharge.ok, "runInterruptedSim catches deliberately broken double-charge machine");
      assert(brokenDoubleCharge.failure !== null, "broken double-charge produced failure record");
      check(
        brokenDoubleCharge.failure.reason.includes("DOUBLE CHARGE"),
        `Broken failure reason mentions DOUBLE CHARGE: ${brokenDoubleCharge.failure.reason}`,
      );
      check(
        brokenDoubleCharge.failure.shrunkLength >= 1 &&
          brokenDoubleCharge.failure.shrunkLength <= brokenDoubleCharge.failure.originalLength,
        `Shrunk counterexample is minimal (${brokenDoubleCharge.failure.originalLength} -> ${brokenDoubleCharge.failure.shrunkLength} steps)`,
      );

      // 6c. Deliberately BROKEN account-switch model MUST be caught!
      const brokenAccount = await runInterruptedSim({
        ...createCheckoutSimHandlers({
          useReserveOrResume: true,
          flushOnAccountSwitch: false,
          guardImeComposition: true,
        }),
        shrink: true,
      });
      check(
        !brokenAccount.ok && brokenAccount.failure?.reason.includes("CROSS-ACCOUNT DATA LEAK"),
        `runInterruptedSim catches account_switch cross-user leak: ${brokenAccount.failure?.reason}`,
      );
      check(
        brokenAccount.failure!.shrunkLength === 1 &&
          brokenAccount.failure!.shrunkTrace[0].name === "account_switch",
        `account_switch leak shrunk to exact 1-step counterexample: ${JSON.stringify(brokenAccount.failure?.shrunkTrace)}`,
      );

      // 6d. Deliberately BROKEN IME composition handler MUST be caught on browser_boundary_events!
      const brokenIme = await runInterruptedSim({
        ...createCheckoutSimHandlers({
          useReserveOrResume: true,
          flushOnAccountSwitch: true,
          guardImeComposition: false,
        }),
        shrink: true,
      });
      check(
        !brokenIme.ok && brokenIme.failure?.reason.includes("IME COMPOSITION CLOBBERED"),
        `runInterruptedSim catches browser_boundary_events IME clobber: ${brokenIme.failure?.reason}`,
      );
      check(
        brokenIme.failure!.shrunkLength <= 2,
        `IME clobber shrunk to minimal <=2 steps (got ${brokenIme.failure!.shrunkLength}): ${JSON.stringify(brokenIme.failure?.shrunkTrace)}`,
      );

      // 6e. Properly protected `reserve_or_resume` model MUST PASS 0 double charges across ALL 5 checkpoints × 7 scenarios!
      const protectedRes = await runInterruptedSim({
        ...createCheckoutSimHandlers({
          useReserveOrResume: true,
          flushOnAccountSwitch: true,
          guardImeComposition: true,
        }),
        shrink: true,
      });
      check(
        protectedRes.ok === true && protectedRes.violations.length === 0,
        `Protected reserve_or_resume model passed ALL 5 checkpoints × 7 scenarios with 0 double charges (failure=${JSON.stringify(protectedRes.failure)})`,
      );
      check(
        protectedRes.checkpointsTested.length === DEFAULT_CHECKPOINTS.length,
        `All ${DEFAULT_CHECKPOINTS.length} checkpoints explored: ${protectedRes.checkpointsTested.join(",")}`,
      );
      check(
        protectedRes.scenariosTested.length === DEFAULT_SCENARIOS.length,
        `All ${DEFAULT_SCENARIOS.length} scenarios explored: ${protectedRes.scenariosTested.join(",")}`,
      );
      // 5 checkpoints × (6 single-variant scenarios + 4 browser_boundary interleavings) = 50 traces!
      check(
        protectedRes.explored === 50,
        `Explored exact 50 interrupted traces (5 checkpoints × (6 + 4 IME interleavings)), got ${protectedRes.explored}`,
      );
      check(
        BROWSER_BOUNDARY_EVENTS.length === 4,
        "BROWSER_BOUNDARY_EVENTS exports all 4 events",
      );

      console.log(
        `  [§6] Interrupted-Execution & Deploy-Skew Sim PASS (${protectedRes.explored} traces, 0 double charges, 3 broken models caught & shrunk)`,
      );
    }

    check(unhandledRejections === 0, `Zero unhandled promise rejections (got ${unhandledRejections})`);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    for (const sub of openSubs) {
      try {
        sub.unsubscribe();
      } catch {}
    }
    for (const s of openServers) {
      try {
        await s.close();
      } catch {}
    }
    for (const d of tempDirs) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {}
    }
  }

  console.log(`\nSummary (${engine}): ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
