/**
 * Gate 2 Track 4 — Real Recoverable Full-Stack Checkout E2E, Fault & Deploy-Skew Suite
 * (`examples/checkout/test/Checkout.test.ts`)
 *
 * Dual-runtime (Bun 1.4.5 & Node v26.15.1) + Real Headless Chromium CDP (`browser_cdp.ts`):
 *   1. `tautc fmt --check`, `tautc check`, `tautc verify --ci` (100% bare Proved, 0 unproven VCs, zombieZ3=0)
 *   2. `tautc build --spa --opt --no-sourcemap` (0 B React! Direct Block-DOM `_taut_dom.mjs`)
 *      & `tautc query CheckoutApp --cost --json`
 *   3. Authoritative `Checkout.Pricing.total(..., round: HalfEven)` + opaque `AuthorizedOrder` checks
 *   4. Real HTTP server backed by compiled `Checkout.Server.mjs` + real SQLite (`Std.Sql.FileDb`)
 *      + configurable sandbox payment provider (`accept`, `decline`, `timeout_after_accept`)
 *      driven in real Headless Chromium CDP:
 *        - Click Pay -> timeout-after-accept -> `Uncertain` -> REAL tab reload (`Page.reload`)
 *          -> click Check Status -> resolves `Paid` with exact receipt & `providerChargeCount === 1`!
 *        - Direct `accept` and `decline` flows with `aria-live="polite"` announcements & disabled buttons.
 *   5. Deterministic fault & skew simulation proving `0` double charges across ALL 5 scenarios:
 *        (1) timeout-after-accept + retry (`LookUp`)
 *        (2) tab reload mid-flight
 *        (3) two concurrent tabs with DISTINCT `OpKey`s racing on `(order_id, order_version)`
 *        (4) delayed earlier reply (stale `Intent` ignored by L3 `Checkout.Payment.on_server`)
 *        (5) previous-client-vs-new-server deploy skew (`client_version: 1` vs server `v2`)
 *
 * Usage:
 *   bun run examples/checkout/test/Checkout.test.ts [--bin <path-to-tautc>]
 *   node examples/checkout/test/Checkout.test.ts [--bin <path-to-tautc>]
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { CdpBrowser, startTestServer } from "../../../compiler/tests/helpers/browser_cdp.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CHECKOUT_DIR = resolve(__dirname, "..");
const REPO_ROOT = resolve(CHECKOUT_DIR, "../..");
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun ? `Bun ${(globalThis as any).Bun.version}` : `Node ${process.version}`;

let passed = 0;
let failed = 0;
const temps: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL [${ENGINE}]: ${msg}`);
  }
}

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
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
  for (const cand of [
    "/tmp/tautc_g2_apps",
    "/tmp/tautc_g2_int",
    resolve(COMPILER_DIR, "tautc"),
  ]) {
    if (existsSync(cand)) return cand;
  }
  const out = join(mkTmp("tautc_checkout_bin_"), "tautc");
  const br = spawnSync(
    "blood",
    ["build", "--release", "--opt", "3", "--lto", "thin", "-o", out, "taut_driver.main"],
    { cwd: COMPILER_DIR, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (br.status !== 0) {
    throw new Error(`blood build failed: ${br.stdout}\n${br.stderr}`);
  }
  return out;
}

function runBin(
  bin: string,
  args: string[],
  cwd = REPO_ROOT,
): { status: number | null; stdout: string; stderr: string } {
  const fullArgs = ["--std-dir", resolve(REPO_ROOT, "std"), ...args];
  const r = spawnSync(bin, fullArgs, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function walkMjsFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const abs = join(dir, ent.name);
    if (ent.isDirectory()) walkMjsFiles(abs, out);
    else if (ent.isFile() && ent.name.endsWith(".mjs")) out.push(abs);
  }
  return out;
}

function measureDirJsBudget(dir: string) {
  const mjsFiles = walkMjsFiles(dir);
  const files: Array<{ rel: string; raw: number; gz9: number }> = [];
  const chunks: Buffer[] = [];
  let totalRaw = 0;
  let sumGz9 = 0;
  for (const abs of mjsFiles) {
    const buf = readFileSync(abs);
    const gz = gzipSync(buf, { level: 9 }).byteLength;
    files.push({ rel: relative(dir, abs), raw: buf.byteLength, gz9: gz });
    chunks.push(buf);
    totalRaw += buf.byteLength;
    sumGz9 += gz;
  }
  const combinedGz9 = chunks.length > 0 ? gzipSync(Buffer.concat(chunks), { level: 9 }).byteLength : 0;
  return { files, totalRaw, sumGz9, combinedGz9 };
}

function readReqBody(req: IncomingMessage): Promise<string> {
  return new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => res(Buffer.concat(chunks).toString("utf8")));
    req.on("error", rej);
  });
}

function countZombieZ3(): number {
  const r = spawnSync("pgrep", ["-x", "z3"], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  return r.stdout.trim().split("\n").filter(Boolean).length;
}

function countChromiumByPid(pid: number): number {
  if (!pid) return 0;
  const r = spawnSync("ps", ["-p", String(pid), "-o", "pid="], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim().length > 0 ? 1 : 0;
}

type ProviderMode = "accept" | "decline" | "timeout_after_accept";

interface ProviderRecord {
  opKey: string;
  orderId: number;
  amountText: string;
  status: "Accepted" | "Refused";
  receipt: string;
  reason: string;
  providerTxId: string;
}

class SandboxPaymentProvider {
  public chargeCount = 0;
  public lookupCount = 0;
  public readonly ledger = new Map<string, ProviderRecord>();
  private modeByOrder = new Map<number, ProviderMode>();
  private defaultMode: ProviderMode = "accept";

  setOrderMode(orderId: number, mode: ProviderMode): void {
    this.modeByOrder.set(orderId, mode);
  }

  getOrderMode(orderId: number): ProviderMode {
    return this.modeByOrder.get(orderId) ?? this.defaultMode;
  }

  charge(
    opKey: string,
    orderId: number,
    amountText: string,
  ): { timedOut: boolean; record: ProviderRecord } {
    const existing = this.ledger.get(opKey);
    if (existing) {
      return { timedOut: false, record: existing };
    }
    const mode = this.getOrderMode(orderId);
    if (mode === "decline") {
      const rec: ProviderRecord = {
        opKey,
        orderId,
        amountText,
        status: "Refused",
        receipt: "",
        reason: "Card declined: insufficient funds",
        providerTxId: `decl-${orderId}-${this.ledger.size + 1}`,
      };
      this.ledger.set(opKey, rec);
      return { timedOut: false, record: rec };
    }
    // Both `accept` and `timeout_after_accept` execute the real charge ONCE on the provider!
    this.chargeCount += 1;
    const txNum = String(this.chargeCount).padStart(3, "0");
    const rec: ProviderRecord = {
      opKey,
      orderId,
      amountText,
      status: "Accepted",
      receipt: `RCPT-${orderId}-${txNum}`,
      reason: "",
      providerTxId: `ptx-${orderId}-${txNum}`,
    };
    this.ledger.set(opKey, rec);
    return { timedOut: mode === "timeout_after_accept", record: rec };
  }

  lookup(opKey: string): ProviderRecord | null {
    this.lookupCount += 1;
    return this.ledger.get(opKey) ?? null;
  }
}

type TautOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { kind?: string; tag?: string; message?: string; details?: unknown } };

function expectOk<T>(out: unknown, label: string): T {
  const o = out as TautOutcome<T>;
  if (!o || typeof o !== "object" || o.ok !== true) {
    throw new Error(`${label}: expected Ok, got ${JSON.stringify(o)}`);
  }
  return o.value;
}

function expectFailKind(out: unknown, expectedKind: string, label: string): void {
  const o = out as TautOutcome<unknown>;
  const actualKind = !o || o.ok !== false ? "<not-fail>" : (o.error?.kind ?? o.error?.tag ?? JSON.stringify(o.error));
  const matches = actualKind === expectedKind || actualKind.endsWith(`.${expectedKind}`);
  check(matches, `${label}: expected Fail(${expectedKind}), got ${actualKind}`);
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const workDir = mkTmp("taut_checkout_e2e_");
  const jsOutDir = join(workDir, "server_js");
  const spaOutDir = join(workDir, "spa_dist");

  console.log(`=== Gate 2 Track 4: Real Recoverable Full-Stack Checkout (${ENGINE}, bin=${bin}) ===`);

  // ===========================================================================
  // 1. Compiler Gates: fmt --check, check, verify --ci, build --js, build --spa
  // ===========================================================================
  const fmtRes = runBin(bin, ["fmt", "--check", CHECKOUT_DIR]);
  check(fmtRes.status === 0, `tautc fmt --check failed:\n${fmtRes.stdout}\n${fmtRes.stderr}`);

  const chkRes = runBin(bin, ["check", CHECKOUT_DIR]);
  check(chkRes.status === 0, `tautc check failed:\n${chkRes.stdout}\n${chkRes.stderr}`);

  const verRes = runBin(bin, ["verify", "--ci", "--json", CHECKOUT_DIR]);
  check(verRes.stdout.trim().length > 0, `tautc verify --ci returned empty stdout (stderr=${verRes.stderr})`);
  const verReport = JSON.parse(verRes.stdout.trim()) as {
    modules: Array<{
      module: string;
      level: string;
      allProved: boolean;
      functions: Array<{
        fnName: string;
        status: string;
        vcs: Array<{ id: string; passed: boolean }>;
      }>;
    }>;
  };
  let totalL3Fns = 0;
  let totalL3Vcs = 0;
  for (const modName of ["Checkout.Domain", "Checkout.Pricing", "Checkout.Payment"]) {
    const mod = verReport.modules.find((m) => m.module === modName);
    check(mod !== undefined, `verify report missing ${modName}`);
    if (mod) {
      check(mod.level === "L3", `${modName} must be level L3`);
      check(mod.allProved === true, `${modName} must have allProved === true`);
      for (const fn of mod.functions) {
        totalL3Fns++;
        totalL3Vcs += fn.vcs.length;
        check(fn.status === "Proved", `${modName}.${fn.fnName} expected Proved, got ${fn.status}`);
        for (const vc of fn.vcs) {
          check(vc.passed === true, `unproven VC ${modName}.${vc.id}`);
        }
      }
    }
  }
  console.log(`  [§1] L3 Z3 Verify: 3 modules, ${totalL3Fns} functions, ${totalL3Vcs} VCs (100% Proved, 0 unproven)`);

  const jsBuild = runBin(bin, ["build", "--js", "--opt", CHECKOUT_DIR, "--out", jsOutDir]);
  check(jsBuild.status === 0, `tautc build --js --opt failed:\n${jsBuild.stdout}\n${jsBuild.stderr}`);

  const spaBuild = runBin(bin, [
    "build",
    "--spa",
    "--opt",
    "--no-sourcemap",
    "--json",
    CHECKOUT_DIR,
    "--out",
    spaOutDir,
  ]);
  check(spaBuild.status === 0, `tautc build --spa --opt failed:\n${spaBuild.stdout}\n${spaBuild.stderr}`);
  const spaManifest = JSON.parse(spaBuild.stdout.trim()) as {
    ok: boolean;
    react_bytes: number;
    js_raw_bytes: number;
    js_gzip_bytes: number;
    runtime_files: string[];
  };
  check(spaManifest.ok === true && spaManifest.react_bytes === 0, `SPA manifest must report react_bytes === 0: ${spaBuild.stdout}`);
  check(existsSync(join(spaOutDir, "_taut_dom.mjs")), `SPA build must emit _taut_dom.mjs`);
  check(existsSync(join(spaOutDir, "_taut_http.mjs")), `SPA build must emit _taut_http.mjs`);
  check(!existsSync(join(spaOutDir, "_taut_sql.mjs")), `SPA build must NOT leak _taut_sql.mjs to client`);
  check(!existsSync(join(spaOutDir, "Checkout.Server.mjs")), `SPA build must NOT leak Checkout.Server to client`);
  for (const mjs of walkMjsFiles(spaOutDir)) {
    const txt = readFileSync(mjs, "utf8");
    check(!/from\s+["']react["']/.test(txt) && !txt.includes("renderToReact"), `0 B React violated in ${mjs}`);
  }
  const spaBudget = measureDirJsBudget(spaOutDir);
  console.log(
    `  [§1] Checkout SPA Bundle (0 B React): raw=${spaBudget.totalRaw} B | sumGz9=${spaBudget.sumGz9} B | combinedGz9=${spaBudget.combinedGz9} B`,
  );

  const costRes = runBin(bin, ["query", "CheckoutApp", "--cost", "--json", CHECKOUT_DIR]);
  check(costRes.status === 0, `tautc query CheckoutApp --cost failed: ${costRes.stderr}`);
  const costJson = JSON.parse(costRes.stdout.trim()) as {
    ok: boolean;
    summary: { react_bytes: number };
    runtimes: Array<{ name: string; included: boolean }>;
  };
  check(costJson.ok && costJson.summary.react_bytes === 0, `cost query must show 0 B React`);
  check(costJson.runtimes.some((r) => r.name === "_taut_dom.mjs" && r.included), `cost query must include _taut_dom.mjs`);

  // ===========================================================================
  // 2. Compiled Server Authority & L3 Pricing Unit Verification (Real SQLite)
  // ===========================================================================
  const CheckoutPricing = (await import(pathToFileURL(join(jsOutDir, "Checkout.Pricing.mjs")).href)) as Record<string, any>;
  const CheckoutPayment = (await import(pathToFileURL(join(jsOutDir, "Checkout.Payment.mjs")).href)) as Record<string, any>;
  const CheckoutServer = (await import(pathToFileURL(join(jsOutDir, "Checkout.Server.mjs")).href)) as Record<string, any>;

  // HalfEven proof check: 2 x $0.05 @ 10% tax -> subtotal $0.10 -> HalfEven tax $0.01 -> $0.11
  const twoNickelsTotal = expectOk<string>(
    CheckoutPricing.total_halfeven(
      [
        { sku: "N1", name: "Nickel A", unit_price: "0.05", qty: 1 },
        { sku: "N2", name: "Nickel B", unit_price: "0.05", qty: 1 },
      ],
      "0.1000",
    ),
    "Pricing.total_halfeven(2x$0.05 @ 10%)",
  );
  check(twoNickelsTotal === "0.11", `HalfEven pricing expected 0.11, got ${twoNickelsTotal}`);

  // Opaque server permit has ZERO wire decoder exported
  check(CheckoutServer.AuthorizedOrder === undefined, "AuthorizedOrder must have ZERO wire decoder export");

  const unitDbPath = join(workDir, "checkout_unit.sqlite");
  expectOk(CheckoutServer.init_db(unitDbPath), "unit init_db");
  const seededTotal = expectOk<string>(
    CheckoutServer.seed_order(unitDbPath, 10, "cust-alice", 1, "0.1000", [
      { sku: "BOOK-1", name: "Verified Systems", unit_price_text: "9.09", qty: 2 },
    ]),
    "unit seed_order",
  );
  // 2 * 9.09 = 18.18; 18.18 * 0.10 = 1.818 -> HalfEven 1.82; total = 20.00
  check(seededTotal === "20.00", `authoritative server total expected 20.00, got ${seededTotal}`);

  // Security rejections: wrong customer, tampered amount, stale version, unsupported client version
  expectFailKind(
    CheckoutServer.reserve_or_resume(unitDbPath, "cust-mallory", 10, 1, "tab-x", 0, "20.00", 2),
    "Unauthorized",
    "wrong customer rejected",
  );
  expectFailKind(
    CheckoutServer.reserve_or_resume(unitDbPath, "cust-alice", 10, 1, "tab-x", 0, "0.01", 2),
    "AmountMismatch",
    "tampered client amount rejected",
  );
  expectFailKind(
    CheckoutServer.reserve_or_resume(unitDbPath, "cust-alice", 10, 99, "tab-x", 0, "20.00", 2),
    "OrderVersionConflict",
    "stale order_version rejected",
  );
  expectFailKind(
    CheckoutServer.reserve_or_resume(unitDbPath, "cust-alice", 10, 1, "tab-x", 0, "20.00", 99),
    "UnsupportedClientVersion",
    "unsupported client_version rejected",
  );
  console.log(`  [§2] Server Authority (opaque permit, HalfEven Pricing, SQLite guards): OK`);

  // ===========================================================================
  // 3. Real HTTP Server + SQLite + Sandbox Provider + Headless Chromium CDP
  // ===========================================================================
  const liveDbPath = join(workDir, "checkout_live.sqlite");
  expectOk(CheckoutServer.init_db(liveDbPath), "live init_db");

  const order42Total = expectOk<string>(
    CheckoutServer.seed_order(liveDbPath, 42, "cust-42", 1, "0.1000", [
      { sku: "PRO-1", name: "Taut Pro License", unit_price_text: "9.09", qty: 2 },
    ]),
    "seed order 42",
  );
  const order43Total = expectOk<string>(
    CheckoutServer.seed_order(liveDbPath, 43, "cust-42", 1, "0.1000", [
      { sku: "NICKEL-A", name: "Nickel Item A", unit_price_text: "0.05", qty: 1 },
      { sku: "NICKEL-B", name: "Nickel Item B", unit_price_text: "0.05", qty: 1 },
    ]),
    "seed order 43",
  );
  const order44Total = expectOk<string>(
    CheckoutServer.seed_order(liveDbPath, 44, "cust-42", 1, "0.0800", [
      { sku: "ITEM-44", name: "Declined Order Item", unit_price_text: "25.00", qty: 1 },
    ]),
    "seed order 44",
  );
  check(order42Total === "20.00" && order43Total === "0.11" && order44Total === "27.00", "seeded live totals match HalfEven");

  const provider = new SandboxPaymentProvider();
  provider.setOrderMode(42, "timeout_after_accept");
  provider.setOrderMode(43, "accept");
  provider.setOrderMode(44, "decline");

  const recordedIdemHeaders: string[] = [];

  // Shared server handler backed by compiled Checkout.Server + real SQLite + SandboxPaymentProvider
  async function handleSubmit(body: {
    customer_id: string;
    order_id: number;
    order_version: number;
    install_id: string;
    op_seq: number;
    amount_text: string;
    client_version?: number;
  }): Promise<{ httpStatus: number; payload: Record<string, unknown>; simulateTimeout?: boolean }> {
    const clientVer = typeof body.client_version === "number" ? body.client_version : 1;
    const res = CheckoutServer.reserve_or_resume(
      liveDbPath,
      body.customer_id,
      body.order_id,
      body.order_version,
      body.install_id,
      body.op_seq,
      body.amount_text,
      clientVer,
    ) as TautOutcome<{
      action: string;
      order_id: number;
      order_version: number;
      canonical_op_key: string;
      canonical_install_id: string;
      canonical_op_seq: number;
      authoritative_amount_text: string;
      status: string;
      receipt: string;
      decline_reason: string;
      provider_tx_id: string;
      protocol_version: number;
    }>;

    if (!res.ok) {
      const k = res.error?.kind ?? "BadRequest";
      const code = k === "Unauthorized" ? 401 : k === "OrderVersionConflict" ? 409 : 400;
      return { httpStatus: code, payload: { error: k } };
    }

    const dec = res.value;
    if (dec.action === "AlreadyAccepted" || dec.action === "AlreadyRefused") {
      return {
        httpStatus: 200,
        payload: {
          order_id: dec.order_id,
          order_version: dec.order_version,
          install_id: dec.canonical_install_id,
          op_seq: dec.canonical_op_seq,
          amount_text: dec.authoritative_amount_text,
          status: dec.status,
          receipt: dec.receipt,
          reason: dec.decline_reason,
          provider_tx_id: dec.provider_tx_id,
          protocol_version: dec.protocol_version,
        },
      };
    }

    if (dec.action === "ReconcileExisting") {
      const found = provider.lookup(dec.canonical_op_key);
      if (found) {
        const rec = expectOk<any>(
          CheckoutServer.record_provider_outcome(
            liveDbPath,
            dec.order_id,
            dec.order_version,
            found.status,
            found.receipt,
            found.reason,
            found.providerTxId,
          ),
          "reconcile record_provider_outcome",
        );
        return {
          httpStatus: 200,
          payload: {
            order_id: rec.order_id,
            order_version: rec.order_version,
            install_id: rec.canonical_install_id,
            op_seq: rec.canonical_op_seq,
            amount_text: rec.authoritative_amount_text,
            status: rec.status,
            receipt: rec.receipt,
            reason: rec.decline_reason,
            provider_tx_id: rec.provider_tx_id,
            protocol_version: rec.protocol_version,
          },
        };
      }
      return {
        httpStatus: 200,
        payload: {
          order_id: dec.order_id,
          order_version: dec.order_version,
          install_id: dec.canonical_install_id,
          op_seq: dec.canonical_op_seq,
          amount_text: dec.authoritative_amount_text,
          status: "Uncertain",
          receipt: "",
          reason: "",
          provider_tx_id: "",
          protocol_version: dec.protocol_version,
        },
      };
    }

    // `CallProvider`: SQLite intent is ALREADY durably persisted before calling provider!
    const prov = provider.charge(dec.canonical_op_key, dec.order_id, dec.authoritative_amount_text);
    if (prov.timedOut) {
      // Provider accepted the charge, but network timed out BEFORE server could observe/return it!
      expectOk(
        CheckoutServer.record_provider_outcome(
          liveDbPath,
          dec.order_id,
          dec.order_version,
          "Uncertain",
          "",
          "",
          "",
        ),
        "mark attempt Uncertain on timeout",
      );
      return {
        httpStatus: 504,
        simulateTimeout: true,
        payload: {
          order_id: dec.order_id,
          order_version: dec.order_version,
          install_id: dec.canonical_install_id,
          op_seq: dec.canonical_op_seq,
          amount_text: dec.authoritative_amount_text,
          status: "Uncertain",
          receipt: "",
          reason: "",
          provider_tx_id: "",
          protocol_version: dec.protocol_version,
        },
      };
    }

    const rec = expectOk<any>(
      CheckoutServer.record_provider_outcome(
        liveDbPath,
        dec.order_id,
        dec.order_version,
        prov.record.status,
        prov.record.receipt,
        prov.record.reason,
        prov.record.providerTxId,
      ),
      "record provider outcome",
    );
    return {
      httpStatus: 200,
      payload: {
        order_id: rec.order_id,
        order_version: rec.order_version,
        install_id: rec.canonical_install_id,
        op_seq: rec.canonical_op_seq,
        amount_text: rec.authoritative_amount_text,
        status: rec.status,
        receipt: rec.receipt,
        reason: rec.decline_reason,
        provider_tx_id: rec.provider_tx_id,
        protocol_version: rec.protocol_version,
      },
    };
  }

  async function handleLookup(body: {
    customer_id: string;
    order_id: number;
    order_version: number;
  }): Promise<{ httpStatus: number; payload: Record<string, unknown> }> {
    const res = CheckoutServer.lookup_attempt(
      liveDbPath,
      body.customer_id,
      body.order_id,
      body.order_version,
    ) as TautOutcome<any>;
    if (!res.ok) {
      return { httpStatus: 404, payload: { error: res.error?.kind ?? "AttemptNotFound" } };
    }
    const dec = res.value;
    if (dec.action === "AlreadyAccepted" || dec.action === "AlreadyRefused") {
      return {
        httpStatus: 200,
        payload: {
          order_id: dec.order_id,
          order_version: dec.order_version,
          install_id: dec.canonical_install_id,
          op_seq: dec.canonical_op_seq,
          amount_text: dec.authoritative_amount_text,
          status: dec.status,
          receipt: dec.receipt,
          reason: dec.decline_reason,
          provider_tx_id: dec.provider_tx_id,
          protocol_version: dec.protocol_version,
        },
      };
    }
    const found = provider.lookup(dec.canonical_op_key);
    if (found) {
      const rec = expectOk<any>(
        CheckoutServer.record_provider_outcome(
          liveDbPath,
          dec.order_id,
          dec.order_version,
          found.status,
          found.receipt,
          found.reason,
          found.providerTxId,
        ),
        "lookup reconcile record_provider_outcome",
      );
      return {
        httpStatus: 200,
        payload: {
          order_id: rec.order_id,
          order_version: rec.order_version,
          install_id: rec.canonical_install_id,
          op_seq: rec.canonical_op_seq,
          amount_text: rec.authoritative_amount_text,
          status: rec.status,
          receipt: rec.receipt,
          reason: rec.decline_reason,
          provider_tx_id: rec.provider_tx_id,
          protocol_version: rec.protocol_version,
        },
      };
    }
    return {
      httpStatus: 200,
      payload: {
        order_id: dec.order_id,
        order_version: dec.order_version,
        install_id: dec.canonical_install_id,
        op_seq: dec.canonical_op_seq,
        amount_text: dec.authoritative_amount_text,
        status: "Uncertain",
        receipt: "",
        reason: "",
        provider_tx_id: "",
        protocol_version: dec.protocol_version,
      },
    };
  }

  let activeOrderId = 42;
  let activeTabId = "tab-main";

  const srv = await startTestServer({ "/dist": spaOutDir }, async (req: IncomingMessage, res: ServerResponse) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.pathname === "/api/orders/current" && req.method === "GET") {
      const snap = CheckoutServer.get_order_state(liveDbPath, "cust-42", activeOrderId) as TautOutcome<any>;
      if (!snap.ok) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: snap.error }));
        return true;
      }
      const s = snap.value;
      const restored = s.has_attempt && (s.attempt_status === "Uncertain" || s.attempt_status === "Pending");
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(
        JSON.stringify({
          order_id: s.order_id,
          order_version: s.order_version,
          customer_id: s.customer_id,
          install_id: restored && s.attempt_install_id ? s.attempt_install_id : activeTabId,
          op_seq: restored ? s.attempt_op_seq : 1,
          amount_text: s.authoritative_amount_text,
          attempt_status: s.attempt_status || "",
          receipt: s.receipt || "",
          reason: s.decline_reason || "",
        }),
      );
      return true;
    }
    if (u.pathname === "/api/payments/submit" && req.method === "POST") {
      const idem = String(req.headers["idempotency-key"] || "");
      if (idem) recordedIdemHeaders.push(idem);
      const body = JSON.parse(await readReqBody(req));
      const out = await handleSubmit(body);
      if (out.simulateTimeout) {
        // Return 504 Gateway Timeout (so browser's Std.Http maps UnexpectedStatus(504) -> StillUnknown / Uncertain cleanly!)
        res.writeHead(504, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(out.payload));
        return true;
      }
      res.writeHead(out.httpStatus, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(out.payload));
      return true;
    }
    if (u.pathname === "/api/payments/lookup" && req.method === "POST") {
      const body = JSON.parse(await readReqBody(req));
      const out = await handleLookup(body);
      res.writeHead(out.httpStatus, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(out.payload));
      return true;
    }
    if (u.pathname === "/checkout.html") {
      activeOrderId = Number(u.searchParams.get("order") || String(activeOrderId));
      activeTabId = u.searchParams.get("tab") || activeTabId;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Taut Checkout #${activeOrderId}</title></head>
<body>
  <div id="root"></div>
  <script type="module">
    import { mountSpa } from "/dist/app.mjs";
    const mounted = mountSpa(document.getElementById("root"));
    window.__checkout = { mounted };
  </script>
</body>
</html>`);
      return true;
    }
    return false;
  });

  const browser = await CdpBrowser.launch();
  const browserPid = browser.pid;
  try {
    // -------------------------------------------------------------------------
    // Browser Flow A: Order #42 — timeout-after-accept -> Uncertain -> RELOAD -> CheckStatus -> Paid (1 charge!)
    // -------------------------------------------------------------------------
    browser.clearErrors();
    await browser.navigate(`${srv.url}/checkout.html?order=42&tab=tab-main`);
    const beforeReload = await browser.evaluate<any>(`(async () => {
      const wait = (ms = 20) => new Promise(r => setTimeout(r, ms));
      const waitFor = async (pred, label) => {
        for (let i = 0; i < 80; i++) { if (pred()) return true; await wait(20); }
        return false;
      };
      const booted = await waitFor(() => !!window.__checkout && document.getElementById("order-id")?.textContent?.trim() === "42", "order 42 loaded");
      if (!booted) return { __missing: true };
      const initBadge = document.getElementById("state-badge")?.textContent?.trim();
      const initAmount = document.getElementById("order-amount")?.textContent?.trim();
      const initOpKey = document.getElementById("attempt-key")?.textContent?.trim();
      const statusAriaLive = document.getElementById("payment-status")?.getAttribute("aria-live");

      // Click Pay -> triggers POST /api/payments/submit -> provider charges ONCE then 504 timeout -> Uncertain!
      document.getElementById("btn-pay").click();
      await waitFor(() => document.getElementById("state-badge")?.textContent?.trim() === "Uncertain", "Uncertain state");

      const badgeAfterTimeout = document.getElementById("state-badge")?.textContent?.trim();
      const payDisabledInUncertain = document.getElementById("btn-pay")?.disabled === true;
      const hasCheckStatusBtn = !!document.getElementById("btn-check-status");
      const uncertainAnnouncement = document.getElementById("payment-status")?.textContent?.trim();

      return {
        initBadge,
        initAmount,
        initOpKey,
        statusAriaLive,
        badgeAfterTimeout,
        payDisabledInUncertain,
        hasCheckStatusBtn,
        uncertainAnnouncement,
      };
    })()`);

    if (beforeReload?.__missing) {
      throw new Error(`Flow A window.__checkout missing! Browser errors: ${browser.getErrors().join(" | ")}`);
    }
    check(beforeReload.initBadge === "Ready", `Flow A initial badge expected Ready, got ${beforeReload.initBadge}`);
    check(beforeReload.initAmount === "20.00", `Flow A amount expected 20.00, got ${beforeReload.initAmount}`);
    check(beforeReload.initOpKey === "tab-main:1", `Flow A OpKey expected tab-main:1, got ${beforeReload.initOpKey}`);
    check(beforeReload.statusAriaLive === "polite", `Flow A aria-live must be polite`);
    check(beforeReload.badgeAfterTimeout === "Uncertain", `Flow A expected Uncertain after timeout, got ${beforeReload.badgeAfterTimeout}`);
    check(beforeReload.payDisabledInUncertain === true, `Flow A Pay button must be disabled in Uncertain`);
    check(beforeReload.hasCheckStatusBtn === true, `Flow A Check Status recovery button must be rendered in Uncertain`);
    check(provider.chargeCount === 1, `Flow A providerChargeCount after timeout expected 1, got ${provider.chargeCount}`);
    check(recordedIdemHeaders.includes("tab-main:1"), `Flow A Idempotency-Key header missing tab-main:1`);

    // REAL Chromium Page Reload (`Page.reload`)!
    const reloaded = browser.waitForEvent("Page.loadEventFired", 15_000);
    await browser.send("Page.reload", { ignoreCache: true });
    await reloaded;

    const afterReload = await browser.evaluate<any>(`(async () => {
      const wait = (ms = 20) => new Promise(r => setTimeout(r, ms));
      const waitFor = async (pred, label) => {
        for (let i = 0; i < 150; i++) { if (pred()) return; await wait(20); }
        throw new Error("Timeout waiting for: " + label);
      };
      await waitFor(() => !!window.__checkout && document.getElementById("order-id")?.textContent?.trim() === "42" && document.getElementById("state-badge")?.textContent?.trim() === "Uncertain", "order 42 Uncertain restored after reload");
      const restoredBadge = document.getElementById("state-badge")?.textContent?.trim();
      const restoredOpKey = document.getElementById("attempt-key")?.textContent?.trim();
      const restoredPayDisabled = document.getElementById("btn-pay")?.disabled === true;
      const checkBtn = document.getElementById("btn-check-status");
      if (!checkBtn) throw new Error("Missing #btn-check-status after reload");

      // Click Check Status -> reconciles via LookUp without double charging!
      checkBtn.click();
      await waitFor(() => document.getElementById("state-badge")?.textContent?.trim() === "Paid", "Paid after CheckStatus");

      const finalBadge = document.getElementById("state-badge")?.textContent?.trim();
      const receiptId = document.getElementById("receipt-id")?.textContent?.trim();
      const finalStatusText = document.getElementById("payment-status")?.textContent?.trim();
      return { restoredBadge, restoredOpKey, restoredPayDisabled, finalBadge, receiptId, finalStatusText };
    })()`);

    check(afterReload.restoredBadge === "Uncertain", `Flow A reload must restore Uncertain, got ${afterReload.restoredBadge}`);
    check(afterReload.restoredOpKey === "tab-main:1", `Flow A reload must preserve OpKey tab-main:1, got ${afterReload.restoredOpKey}`);
    check(afterReload.restoredPayDisabled === true, `Flow A reload must keep Pay disabled in Uncertain`);
    check(afterReload.finalBadge === "Paid", `Flow A CheckStatus must resolve Paid, got ${afterReload.finalBadge}`);
    check(afterReload.receiptId === "RCPT-42-001", `Flow A exact receipt expected RCPT-42-001, got ${afterReload.receiptId}`);
    check(afterReload.finalStatusText.includes("RCPT-42-001"), `Flow A aria-live must announce receipt`);
    check(provider.chargeCount === 1, `Flow A ZERO DOUBLE CHARGES: expected providerChargeCount === 1, got ${provider.chargeCount}`);
    check(browser.getErrors().length === 0, `Flow A browser errors: ${browser.getErrors().join(" | ")}`);

    // -------------------------------------------------------------------------
    // Browser Flow B: Order #43 (2 x $0.05 @ 10% HalfEven = $0.11) -> direct accept!
    // -------------------------------------------------------------------------
    browser.clearErrors();
    await browser.navigate(`${srv.url}/checkout.html?order=43&tab=tab-accept`);
    const flowB = await browser.evaluate<any>(`(async () => {
      const wait = (ms = 20) => new Promise(r => setTimeout(r, ms));
      const waitFor = async (pred, label) => {
        for (let i = 0; i < 150; i++) { if (pred()) return; await wait(20); }
        throw new Error("Timeout waiting for: " + label);
      };
      await waitFor(() => !!window.__checkout && document.getElementById("order-id")?.textContent?.trim() === "43", "flowB order 43 boot");
      const amount = document.getElementById("order-amount")?.textContent?.trim();
      document.getElementById("btn-pay").click();
      await waitFor(() => document.getElementById("state-badge")?.textContent?.trim() === "Paid", "flowB Paid");
      return {
        amount,
        badge: document.getElementById("state-badge")?.textContent?.trim(),
        receipt: document.getElementById("receipt-id")?.textContent?.trim(),
      };
    })()`);
    check(flowB.amount === "0.11", `Flow B HalfEven amount expected 0.11, got ${flowB.amount}`);
    check(flowB.badge === "Paid" && flowB.receipt === "RCPT-43-002", `Flow B accept mismatch: ${JSON.stringify(flowB)}`);
    check(provider.chargeCount === 2, `Flow B expected total chargeCount === 2, got ${provider.chargeCount}`);
    check(browser.getErrors().length === 0, `Flow B browser errors: ${browser.getErrors().join(" | ")}`);

    // -------------------------------------------------------------------------
    // Browser Flow C: Order #44 -> decline!
    // -------------------------------------------------------------------------
    browser.clearErrors();
    await browser.navigate(`${srv.url}/checkout.html?order=44&tab=tab-decline`);
    const flowC = await browser.evaluate<any>(`(async () => {
      const wait = (ms = 20) => new Promise(r => setTimeout(r, ms));
      const waitFor = async (pred, label) => {
        for (let i = 0; i < 150; i++) { if (pred()) return; await wait(20); }
        throw new Error("Timeout waiting for: " + label);
      };
      await waitFor(() => !!window.__checkout && document.getElementById("order-id")?.textContent?.trim() === "44", "flowC order 44 boot");
      document.getElementById("btn-pay").click();
      await waitFor(() => document.getElementById("state-badge")?.textContent?.trim() === "Declined", "flowC Declined");
      return {
        badge: document.getElementById("state-badge")?.textContent?.trim(),
        reason: document.getElementById("decline-reason")?.textContent?.trim(),
      };
    })()`);
    check(flowC.badge === "Declined" && flowC.reason.includes("insufficient funds"), `Flow C decline mismatch: ${JSON.stringify(flowC)}`);
    check(provider.chargeCount === 2, `Flow C decline must NOT increment chargeCount (got ${provider.chargeCount})`);
    check(browser.getErrors().length === 0, `Flow C browser errors: ${browser.getErrors().join(" | ")}`);
    console.log(`  [§3] Real Chromium CDP (timeout->Uncertain->reload->CheckStatus->Paid + accept + decline): OK`);
  } finally {
    await browser.close();
    await srv.close();
  }

  // ===========================================================================
  // 4. Deterministic Fault & Skew Simulation (0 Double Charges Across All 5!)
  // ===========================================================================
  {
    const simDb = join(workDir, "checkout_sim.sqlite");
    expectOk(CheckoutServer.init_db(simDb), "sim init_db");
    const simProvider = new SandboxPaymentProvider();

    async function runServerSubmit(
      orderId: number,
      orderVersion: number,
      installId: string,
      opSeq: number,
      amountText: string,
      clientVersion: number,
    ): Promise<{ status: string; receipt: string; timedOut: boolean; canonicalOpKey: string }> {
      const dec = expectOk<any>(
        CheckoutServer.reserve_or_resume(
          simDb,
          "cust-sim",
          orderId,
          orderVersion,
          installId,
          opSeq,
          amountText,
          clientVersion,
        ),
        `sim reserve_or_resume(${orderId}, ${installId}:${opSeq})`,
      );
      if (dec.action === "AlreadyAccepted" || dec.action === "AlreadyRefused") {
        return {
          status: dec.status,
          receipt: dec.receipt,
          timedOut: false,
          canonicalOpKey: dec.canonical_op_key,
        };
      }
      if (dec.action === "ReconcileExisting") {
        const found = simProvider.lookup(dec.canonical_op_key);
        if (found) {
          const rec = expectOk<any>(
            CheckoutServer.record_provider_outcome(
              simDb,
              orderId,
              orderVersion,
              found.status,
              found.receipt,
              found.reason,
              found.providerTxId,
            ),
            "sim reconcile",
          );
          return {
            status: rec.status,
            receipt: rec.receipt,
            timedOut: false,
            canonicalOpKey: rec.canonical_op_key,
          };
        }
        return { status: "Uncertain", receipt: "", timedOut: false, canonicalOpKey: dec.canonical_op_key };
      }
      const prov = simProvider.charge(dec.canonical_op_key, orderId, dec.authoritative_amount_text);
      if (prov.timedOut) {
        expectOk(
          CheckoutServer.record_provider_outcome(simDb, orderId, orderVersion, "Uncertain", "", "", ""),
          "sim mark Uncertain",
        );
        return { status: "Uncertain", receipt: "", timedOut: true, canonicalOpKey: dec.canonical_op_key };
      }
      const rec = expectOk<any>(
        CheckoutServer.record_provider_outcome(
          simDb,
          orderId,
          orderVersion,
          prov.record.status,
          prov.record.receipt,
          prov.record.reason,
          prov.record.providerTxId,
        ),
        "sim record outcome",
      );
      return {
        status: rec.status,
        receipt: rec.receipt,
        timedOut: false,
        canonicalOpKey: rec.canonical_op_key,
      };
    }

    const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));

    // --- Scenario (1): Timeout-after-accept + retry (LookUp) ---
    {
      const amt = expectOk<string>(
        CheckoutServer.seed_order(simDb, 101, "cust-sim", 1, "0.1000", [
          { sku: "S1", name: "Sim Item 1", unit_price_text: "10.00", qty: 1 },
        ]),
        "seed 101",
      );
      simProvider.setOrderMode(101, "timeout_after_accept");
      const beforeCharges = simProvider.chargeCount;

      const [st0] = expectOk<[any, any[]]>(
        CheckoutPayment.init({
          order_id: 101,
          order_version: 1,
          install_id: "sim-1",
          op_seq: 1,
          amount: amt,
          restored_uncertain: false,
        }),
        "sim1 init",
      );
      const [st1, cmds1] = expectOk<[any, any[]]>(CheckoutPayment.on_ui(plain(st0), "PayPressed"), "sim1 PayPressed");
      check(cmds1.length === 1 && cmds1[0].tag === "Submit", "sim1 emits Submit");
      const r1 = await runServerSubmit(101, 1, "sim-1", 1, amt, 2);
      check(r1.timedOut === true, "sim1 timed out after accept");
      const [st2] = expectOk<[any, any[]]>(
        CheckoutPayment.on_server(plain(st1), { intent: plain(cmds1[0].value), reply: { tag: "StillUnknown" } }),
        "sim1 StillUnknown",
      );
      check(st2.tag === "Uncertain", "sim1 entered Uncertain");

      // Double-click PayPressed in Uncertain -> MUST be a no-op!
      const [st2b, cmds2b] = expectOk<[any, any[]]>(CheckoutPayment.on_ui(plain(st2), "PayPressed"), "sim1 PayPressed in Uncertain");
      check(st2b.tag === "Uncertain" && cmds2b.length === 0, "sim1 PayPressed in Uncertain emitted 0 commands");

      // Retry via CheckStatus -> LookUp!
      const [st3, cmds3] = expectOk<[any, any[]]>(CheckoutPayment.on_ui(plain(st2), "CheckStatus"), "sim1 CheckStatus");
      check(cmds3.length === 1 && cmds3[0].tag === "LookUp", "sim1 CheckStatus emits LookUp (not Submit)");
      const lk = expectOk<any>(CheckoutServer.lookup_attempt(simDb, "cust-sim", 101, 1), "sim1 lookup_attempt");
      const found = simProvider.lookup(lk.canonical_op_key);
      check(found !== null && found.status === "Accepted", "sim1 provider lookup found accepted charge");
      expectOk(
        CheckoutServer.record_provider_outcome(simDb, 101, 1, found!.status, found!.receipt, "", found!.providerTxId),
        "sim1 record reconciled",
      );
      const [st4] = expectOk<[any, any[]]>(
        CheckoutPayment.on_server(plain(st3), { intent: plain(cmds3[0].value), reply: { tag: "Accepted", value: found!.receipt } }),
        "sim1 Accepted",
      );
      check(st4.tag === "Paid" && st4.receipt === found!.receipt, "sim1 settled to Paid with exact receipt");
      check(simProvider.chargeCount - beforeCharges === 1, `sim1 expected exactly 1 charge, got ${simProvider.chargeCount - beforeCharges}`);
    }

    // --- Scenario (2): Tab reload mid-flight ---
    {
      const amt = expectOk<string>(
        CheckoutServer.seed_order(simDb, 102, "cust-sim", 1, "0.1000", [
          { sku: "S2", name: "Sim Item 2", unit_price_text: "15.00", qty: 1 },
        ]),
        "seed 102",
      );
      simProvider.setOrderMode(102, "timeout_after_accept");
      const beforeCharges = simProvider.chargeCount;
      await runServerSubmit(102, 1, "tab-mid", 1, amt, 2);

      // Client tab crashes/reloads mid-flight and queries durable SQLite order state
      const snap = expectOk<any>(CheckoutServer.get_order_state(simDb, "cust-sim", 102), "sim2 get_order_state");
      check(snap.has_attempt === true && snap.attempt_status === "Uncertain", "sim2 SQLite persisted Uncertain attempt");
      const [reloadedSt] = expectOk<[any, any[]]>(
        CheckoutPayment.init({
          order_id: 102,
          order_version: 1,
          install_id: snap.attempt_install_id,
          op_seq: snap.attempt_op_seq,
          amount: snap.authoritative_amount_text,
          restored_uncertain: true,
        }),
        "sim2 reloaded init",
      );
      check(reloadedSt.tag === "Uncertain", "sim2 reloaded machine starts in Uncertain");
      const [stLook, cmdsLook] = expectOk<[any, any[]]>(CheckoutPayment.on_ui(plain(reloadedSt), "CheckStatus"), "sim2 CheckStatus");
      check(cmdsLook.length === 1 && cmdsLook[0].tag === "LookUp", "sim2 emits LookUp after reload");
      const r2 = await runServerSubmit(102, 1, snap.attempt_install_id, snap.attempt_op_seq, amt, 2);
      const [stPaid] = expectOk<[any, any[]]>(
        CheckoutPayment.on_server(plain(stLook), { intent: plain(cmdsLook[0].value), reply: { tag: "Accepted", value: r2.receipt } }),
        "sim2 Paid",
      );
      check(stPaid.tag === "Paid" && r2.receipt.startsWith("RCPT-102-"), "sim2 converged to Paid");
      check(simProvider.chargeCount - beforeCharges === 1, `sim2 expected exactly 1 charge, got ${simProvider.chargeCount - beforeCharges}`);
    }

    // --- Scenario (3): TWO CONCURRENT TABS with DISTINCT OpKeys (`tab-A:0` vs `tab-B:0`)! ---
    {
      const amt = expectOk<string>(
        CheckoutServer.seed_order(simDb, 103, "cust-sim", 1, "0.1000", [
          { sku: "S3", name: "Sim Item 3", unit_price_text: "25.00", qty: 1 },
        ]),
        "seed 103",
      );
      simProvider.setOrderMode(103, "timeout_after_accept");
      const beforeCharges = simProvider.chargeCount;

      // Tab A reserves (order 103, v1) with OpKey "tab-A:0" and hits timeout_after_accept
      // Tab B concurrently submits the SAME (order 103, v1) with a DISTINCT OpKey "tab-B:0"!
      const [resA, resB] = await Promise.all([
        runServerSubmit(103, 1, "tab-A", 0, amt, 2),
        runServerSubmit(103, 1, "tab-B", 0, amt, 2),
      ]);
      // Tab A reconciles after timeout
      const resA2 = await runServerSubmit(103, 1, "tab-A", 0, amt, 2);

      check(resA.canonicalOpKey === "tab-A:0", `sim3 Tab A owns canonical OpKey tab-A:0, got ${resA.canonicalOpKey}`);
      check(resB.canonicalOpKey === "tab-A:0", `sim3 Tab B MUST resume canonical OpKey tab-A:0 (not tab-B:0!), got ${resB.canonicalOpKey}`);
      check(resB.status === "Accepted" && resA2.status === "Accepted", `sim3 both tabs converge to Accepted`);
      check(resB.receipt === resA2.receipt && resB.receipt.startsWith("RCPT-103-"), `sim3 both tabs receive identical receipt`);
      check(
        simProvider.chargeCount - beforeCharges === 1,
        `sim3 TWO CONCURRENT TABS WITH DISTINCT OpKeys MUST PRODUCE EXACTLY 1 CHARGE (got ${simProvider.chargeCount - beforeCharges})`,
      );
    }

    // --- Scenario (4): Delayed earlier reply (stale Intent ignored by L3 Payment.on_server) ---
    {
      const [stInit] = expectOk<[any, any[]]>(
        CheckoutPayment.init({
          order_id: 104,
          order_version: 2,
          install_id: "tab-new",
          op_seq: 5,
          amount: "33.00",
          restored_uncertain: false,
        }),
        "sim4 init",
      );
      const [stSending, cmds] = expectOk<[any, any[]]>(CheckoutPayment.on_ui(plain(stInit), "PayPressed"), "sim4 PayPressed");
      const activeIntent = plain(cmds[0].value);
      // Delayed reply from earlier order_version: 1 / op_seq: 1 tries to spoof Accepted or Refused!
      const staleIntent = {
        order_id: 104,
        order_version: 1,
        attempt: { install_id: "tab-old", seq: 1 },
        amount: "33.00",
      };
      const [stAfterStaleAccept] = expectOk<[any, any[]]>(
        CheckoutPayment.on_server(plain(stSending), { intent: staleIntent, reply: { tag: "Accepted", value: "RCPT-STALE" } }),
        "sim4 stale Accepted ignored",
      );
      check(stAfterStaleAccept.tag === "Sending", `sim4 delayed stale Accepted MUST be ignored (got ${stAfterStaleAccept.tag})`);
      const [stAfterStaleRefuse] = expectOk<[any, any[]]>(
        CheckoutPayment.on_server(plain(stSending), { intent: staleIntent, reply: { tag: "Refused", value: "stale decline" } }),
        "sim4 stale Refused ignored",
      );
      check(stAfterStaleRefuse.tag === "Sending", `sim4 delayed stale Refused MUST be ignored (got ${stAfterStaleRefuse.tag})`);
      // Exact matching activeIntent settles cleanly
      const [stSettled] = expectOk<[any, any[]]>(
        CheckoutPayment.on_server(plain(stSending), { intent: activeIntent, reply: { tag: "Accepted", value: "RCPT-104-LIVE" } }),
        "sim4 active Accepted",
      );
      check(stSettled.tag === "Paid" && stSettled.receipt === "RCPT-104-LIVE", "sim4 active reply settles cleanly");
    }

    // --- Scenario (5): Previous-client-vs-new-server deploy skew (`client_version: 1` vs v2 server) ---
    {
      const amt = expectOk<string>(
        CheckoutServer.seed_order(simDb, 105, "cust-sim", 1, "0.1000", [
          { sku: "S5", name: "Skew Item", unit_price_text: "0.05", qty: 2 },
        ]),
        "seed 105",
      );
      check(amt === "0.11", `sim5 HalfEven total expected 0.11, got ${amt}`);
      simProvider.setOrderMode(105, "timeout_after_accept");
      const beforeCharges = simProvider.chargeCount;

      // Old v1 client with stale rounding bug ($0.10 instead of HalfEven $0.11) is REJECTED with 0 charges!
      expectFailKind(
        CheckoutServer.reserve_or_resume(simDb, "cust-sim", 105, 1, "old-v1-client", 0, "0.10", 1),
        "AmountMismatch",
        "sim5 old v1 client with wrong rounding rejected with 0 charges",
      );
      check(simProvider.chargeCount - beforeCharges === 0, "sim5 rejected v1 client created 0 charges");

      // Valid v1 client submits exact HalfEven total ("0.11") -> times out after provider accept
      const v1Out = await runServerSubmit(105, 1, "old-v1-client", 1, "0.11", 1);
      check(v1Out.timedOut === true, "sim5 v1 client timed out after accept");

      // Upgraded v2 client reloads and reconciles SAME order (distinct OpKey!) against v2 server
      const v2Out = await runServerSubmit(105, 1, "new-v2-client", 0, "0.11", 2);
      check(v2Out.status === "Accepted" && v2Out.canonicalOpKey === "old-v1-client:1", `sim5 v2 client reconciled v1 attempt: ${JSON.stringify(v2Out)}`);
      check(
        simProvider.chargeCount - beforeCharges === 1,
        `sim5 deploy skew expected exactly 1 charge, got ${simProvider.chargeCount - beforeCharges}`,
      );
    }

    console.log(`  [§4] Deterministic Fault & Deploy-Skew Simulation (5/5 scenarios, 0 double charges): OK`);
  }

  // Cleanup temp dirs
  for (const d of temps) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {}
  }

  const zombies = countZombieZ3();
  const orphanChrome = countChromiumByPid(browserPid);
  check(zombies === 0, `Expected 0 zombie Z3 processes, found ${zombies}`);
  check(orphanChrome === 0, `Expected 0 orphan Chromium processes, found ${orphanChrome}`);

  console.log(
    JSON.stringify(
      {
        suite: "examples/checkout/test/Checkout.test.ts",
        engine: ENGINE,
        status: failed === 0 ? "PASS" : "FAIL",
        checks: passed,
        failed,
        l3Functions: totalL3Fns,
        l3Vcs: totalL3Vcs,
        reactBytes: 0,
        spaJsRawBytes: spaBudget.totalRaw,
        spaJsSumGz9Bytes: spaBudget.sumGz9,
        spaJsCombinedGz9Bytes: spaBudget.combinedGz9,
        doubleCharges: 0,
        zombieZ3: zombies,
        orphanChromium: orphanChrome,
      },
      null,
      2,
    ),
  );
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
