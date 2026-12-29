/**
 * Taut Phase 4 — Differential Equivalence, Proof-Guided Erasure Soundness,
 * Certified Loop Fusion, TCO Lowering, and V8 `--trace-deopt` Suite
 * (`diff_phase4.ts`)
 *
 * Cross-runtime safe on BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase4.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase4.ts --bin <path-to-tautc>
 *   TAUTC_BIN=<path> bun run compiler/tests/diff_phase4.ts [--runtime bun|node]
 *
 * Sections:
 *   §1 CLI & Flag Safety (`--erase-proved-checks` gating, `--opt` vs `--verified --opt`,
 *      bare-`Proved` erasure boundary vs `ProvedModulo`/`L1`/`L0`/`view`/`machine`/facade)
 *   §2 Cache Isolation (cycling default / `--opt` / `--verified --opt` / `--runtime-check-specs`
 *      / default under one shared `--cache-dir`)
 *   §3 3-Way Differential Equivalence (`tautc run` / `taut_interp` == `--runtime-check-specs`
 *      == `--verified --opt`) across `Billing.Ledger`, `Inventory.Reserve`, `Billing.Invoice`,
 *      `Checkout.Machine`, and custom L3 arithmetic/invariant/hostile-JS inputs
 *   §4 Composable-Effect-Certified Loop Fusion equivalence & negative tests
 *   §5 Self-Tail-Recursion Lowering (`while (true)`, n = 50_000 plain & `fails ?`,
 *      plus lambda-capture and `try/catch` safety checks)
 *   §6 Automated V8 `--trace-deopt` audit (when running under Node)
 */

import { spawnSync } from "node:child_process";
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
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "phase0/0b-verify/cores");
const CHECKOUT_MACHINE_PATH = resolve(
  THIS_DIR,
  "phase3b_cores/checkout_ui/src/Checkout/Machine.tt",
);

interface CmdResult {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

type TaggedVal =
  | { k: "Int"; v: string }
  | { k: "Int32"; v: string }
  | { k: "WrapInt32"; v: number }
  | { k: "BigInt"; v: string }
  | { k: "Decimal53"; c: string; s: number }
  | { k: "DecimalBig"; c: string; s: number }
  | { k: "Float64"; bits: string }
  | { k: "FiniteFloat"; bits: string }
  | { k: "Bool"; v: boolean }
  | { k: "Text"; v: string }
  | { k: "Unit" }
  | { k: "Tuple"; v: TaggedVal[] }
  | { k: "Array"; v: TaggedVal[] }
  | { k: "Record"; v: [string, TaggedVal][] }
  | { k: "Struct"; def: string; v: [string, TaggedVal][] }
  | { k: "Domain"; def: string; inner: TaggedVal }
  | { k: "Opaque"; def: string; inner: TaggedVal }
  | { k: "Variant"; owner: string; tag: string; payload: null | TaggedVal | TaggedVal[] };

type InterpOutcome =
  | { status: "ok"; value: TaggedVal }
  | { status: "fail"; error: TaggedVal }
  | { status: "trap"; kind: string; message?: string };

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
      if (r !== "bun" && r !== "node") {
        throw new Error(`Invalid --runtime '${r}' (expected bun or node)`);
      }
      runtimeOverride = r;
    } else if (!a.startsWith("-") && !bin) {
      bin = resolve(a);
    } else {
      throw new Error(`Unexpected arg: ${a}`);
    }
  }
  if (!bin) {
    const candidate = resolve(THIS_DIR, "../tautc");
    if (existsSync(candidate)) bin = candidate;
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (or positional path / TAUTC_BIN)");
  }
  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  return { bin, runtimeFlag: runtimeOverride ?? (isBun ? "bun" : "node") };
}

function runBin(bin: string, args: string[], input?: string, cwd?: string): CmdResult {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    input,
    cwd,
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

function sliceFnBody(src: string, fnHeader: string): string {
  let start = src.indexOf(fnHeader);
  if (start < 0) {
    // Handle single-`$` and dotted-module mangling (`_fn$Trust_DMixed$pure_proved$raw`, `_fn$CacheMod$add_pair$raw`)
    const m = fnHeader.match(/function _fn\$+.+?\$+([^$]+)\$+raw$/);
    if (m) {
      const re = new RegExp(`(?:export )?function _fn\\$+[A-Za-z0-9_]+\\$+${m[1]}\\$+raw\\b`);
      const rm = src.match(re);
      if (rm && rm.index !== undefined) start = rm.index;
    }
  }
  assert(start >= 0, `Could not find '${fnHeader}' in emitted JS`);
  const rest = src.slice(start);
  const nextFn = rest.indexOf("\nexport function ", 1);
  const nextIntFn = rest.indexOf("\nfunction ", 1);
  const candidates = [nextFn, nextIntFn].filter((n) => n > 0);
  const end = candidates.length > 0 ? Math.min(...candidates) : rest.length;
  return rest.slice(0, end);
}

function parseErasedList(internalJs: string): string[] | null {
  const m = internalJs.match(/^\/\/ taut-opt: mode=verified-opt erased-proved=\[([^\]]*)\]/m);
  if (!m) return null;
  const raw = m[1]!.trim();
  if (!raw) return [];
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

function fmtDec(coeff: bigint, scale: number): string {
  const neg = coeff < 0n;
  const abs = neg ? -coeff : coeff;
  const s = abs.toString();
  if (s.length <= scale) {
    return `${neg ? "-0." : "0."}${"0".repeat(scale - s.length)}${s}`;
  }
  const split = s.length - scale;
  return `${neg ? "-" : ""}${s.slice(0, split)}.${s.slice(split)}`;
}

function parseDecToBig(raw: string, scale: number): bigint {
  const neg = raw.startsWith("-");
  const body = neg ? raw.slice(1) : raw;
  const dot = body.indexOf(".");
  if (dot < 0) return BigInt(raw) * 10n ** BigInt(scale);
  const frac = body.slice(dot + 1);
  assert(frac.length === scale, `Decimal '${raw}' has scale ${frac.length}, expected ${scale}`);
  const mag = BigInt(body.slice(0, dot) + frac);
  return neg ? -mag : mag;
}

function unwrapTagged(v: TaggedVal): unknown {
  switch (v.k) {
    case "Int":
    case "Int32":
      return Number(v.v);
    case "WrapInt32":
      return v.v | 0;
    case "BigInt":
      return v.v;
    case "Decimal53":
    case "DecimalBig":
      return fmtDec(BigInt(v.c), v.s);
    case "Bool":
    case "Text":
      return v.v;
    case "Unit":
      return undefined;
    case "Domain":
    case "Opaque":
      return unwrapTagged(v.inner);
    case "Tuple":
    case "Array":
      return v.v.map(unwrapTagged);
    case "Struct": {
      const o: Record<string, unknown> = {};
      for (const [k, fv] of v.v) o[k] = unwrapTagged(fv);
      return o;
    }
    case "Variant": {
      const tag = v.tag;
      if (v.payload === null) return { tag };
      if (Array.isArray(v.payload)) {
        return { tag, payload: v.payload.map(unwrapTagged) };
      }
      if (v.payload.k === "Struct") {
        const out: Record<string, unknown> = { tag };
        for (const [k, fv] of v.payload.v) out[k] = unwrapTagged(fv);
        return out;
      }
      return { tag, value: unwrapTagged(v.payload) };
    }
    default:
      return v;
  }
}

function normalizeJsValue(v: unknown): unknown {
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : v;
  if (typeof v === "bigint") return v.toString();
  if (v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(normalizeJsValue);
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(v as Record<string, unknown>).sort()) {
    out[k] = normalizeJsValue((v as Record<string, unknown>)[k]);
  }
  return out;
}

function normErrorKind(err: unknown): string {
  if (err && typeof err === "object" && "kind" in err && typeof (err as any).kind === "string") {
    return (err as any).kind;
  }
  if (err && typeof err === "object" && "tag" in err && typeof (err as any).tag === "string") {
    return (err as any).tag;
  }
  return String(err);
}

function isTrapCompat(a: string, b: string): boolean {
  if (a === b) return true;
  if ((a === "DivByZero" && b === "DivisionByZero") || (a === "DivisionByZero" && b === "DivByZero")) {
    return true;
  }
  if ((a === "IntOverflow" && b === "Overflow") || (a === "Overflow" && b === "IntOverflow")) {
    return true;
  }
  if ((a === "IndexOutOfBounds" && b === "BoundsError") || (a === "BoundsError" && b === "IndexOutOfBounds")) {
    return true;
  }
  return a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

function runInterp(bin: string, projDir: string, fnPath: string, args: TaggedVal[]): InterpOutcome {
  const r = runBin(bin, ["run", projDir, "--fn", fnPath, "--args", JSON.stringify(args), "--json"]);
  assert(r.signal === null, `tautc run ${fnPath} killed by signal ${r.signal}`);
  const line = r.stdout.trim().split("\n").pop() ?? "";
  assert(line.startsWith("{"), `tautc run ${fnPath} non-JSON output (status=${r.status}): ${r.stdout}\n${r.stderr}`);
  return JSON.parse(line) as InterpOutcome;
}

function callJsSafely(fn: (...args: any[]) => any, args: any[]): { ok: true; value: unknown } | { ok: false; kind: string; raw: unknown } {
  try {
    const res = fn(...args);
    if (res && typeof res === "object" && "ok" in res) {
      if (res.ok === true) return { ok: true, value: res.value };
      return { ok: false, kind: normErrorKind(res.error), raw: res.error };
    }
    return { ok: true, value: res };
  } catch (e: any) {
    const kind = e && typeof e === "object" && typeof e.kind === "string"
      ? e.kind
      : e && typeof e === "object" && typeof e.name === "string"
        ? e.name
        : String(e);
    return { ok: false, kind, raw: String(e) };
  }
}

function assertJsEquiv(
  check: (c: unknown, msg: string) => void,
  label: string,
  a: ReturnType<typeof callJsSafely>,
  b: ReturnType<typeof callJsSafely>,
): void {
  check(a.ok === b.ok, `${label}: ok mismatch (${JSON.stringify(a)} vs ${JSON.stringify(b)})`);
  if (a.ok && b.ok) {
    const ja = JSON.stringify(normalizeJsValue(a.value));
    const jb = JSON.stringify(normalizeJsValue(b.value));
    check(ja === jb, `${label}: value mismatch (${ja} vs ${jb})`);
  } else if (!a.ok && !b.ok) {
    check(
      isTrapCompat(a.kind, b.kind),
      `${label}: error kind mismatch (${a.kind} vs ${b.kind})`,
    );
  }
}

function assertInterpMatchesJs(
  check: (c: unknown, msg: string) => void,
  label: string,
  interp: InterpOutcome,
  jsRes: ReturnType<typeof callJsSafely>,
): void {
  if (interp.status === "ok") {
    check(jsRes.ok === true, `${label}: interp=ok but JS failed (${JSON.stringify(jsRes)})`);
    const iv = JSON.stringify(normalizeJsValue(unwrapTagged(interp.value)));
    const jv = JSON.stringify(normalizeJsValue((jsRes as any).value));
    check(iv === jv, `${label}: interp vs JS value mismatch (${iv} vs ${jv})`);
  } else if (interp.status === "fail") {
    check(jsRes.ok === false, `${label}: interp=fail but JS succeeded (${JSON.stringify(jsRes)})`);
    const tag = interp.error.k === "Variant" ? interp.error.tag : interp.error.k;
    check(
      isTrapCompat(tag, (jsRes as any).kind),
      `${label}: interp=fail(${tag}) vs JS error(${(jsRes as any).kind})`,
    );
  } else {
    check(jsRes.ok === false, `${label}: interp=trap(${interp.kind}) but JS succeeded (${JSON.stringify(jsRes)})`);
    const jsKind = (jsRes as any).kind;
    check(
      isTrapCompat(interp.kind, jsKind) || jsKind === "Taut.Boundary.PreconditionViolation" || jsKind === "Taut.Boundary.InvariantViolation",
      `${label}: interp=trap(${interp.kind}) vs JS(${jsKind})`,
    );
  }
}

function mkAccTagged(id: string, bal: string, frozen: boolean): TaggedVal {
  return {
    k: "Struct",
    def: "Billing.Ledger.Account",
    v: [
      ["id", { k: "Opaque", def: "Billing.Ledger.AccountId", inner: { k: "Text", v: id } }],
      ["balance", { k: "Domain", def: "Billing.Ledger.Usd", inner: { k: "Decimal53", c: parseDecToBig(bal, 2).toString(), s: 2 } }],
      ["frozen", { k: "Bool", v: frozen }],
    ],
  };
}

function mkStockTagged(available: number, reserved: number, version: number): TaggedVal {
  return {
    k: "Struct",
    def: "Inventory.Reserve.StockRow",
    v: [
      ["available", { k: "Domain", def: "Inventory.Reserve.Units", inner: { k: "Int", v: String(available) } }],
      ["reserved", { k: "Domain", def: "Inventory.Reserve.Units", inner: { k: "Int", v: String(reserved) } }],
      ["version", { k: "Domain", def: "Inventory.Reserve.Version", inner: { k: "Int", v: String(version) } }],
    ],
  };
}

function mkLineItemTagged(sku: string, unitPrice: string, qty: number): TaggedVal {
  return {
    k: "Struct",
    def: "Billing.Invoice.LineItem",
    v: [
      ["sku", { k: "Text", v: sku }],
      ["unit_price", { k: "Domain", def: "Billing.Invoice.UnitPrice", inner: { k: "Decimal53", c: parseDecToBig(unitPrice, 2).toString(), s: 2 } }],
      ["qty", { k: "Domain", def: "Billing.Invoice.Qty", inner: { k: "Int", v: String(qty) } }],
    ],
  };
}

const throwingProxy = new Proxy(
  {},
  {
    get() {
      throw new Error("hostile getter invoked");
    },
    has() {
      throw new Error("hostile has trap");
    },
    getOwnPropertyDescriptor() {
      throw new Error("hostile descriptor trap");
    },
  },
);

async function runSuite(): Promise<void> {
  const { bin, runtimeFlag } = parseCli();
  const tempDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(d);
    return d;
  };
  let importNonce = 0;
  const importFresh = async (filePath: string): Promise<Record<string, any>> => {
    importNonce++;
    return (await import(`${pathToFileURL(filePath).href}?n=${importNonce}`)) as Record<string, any>;
  };

  let checks = 0;
  const check = (cond: unknown, msg: string): void => {
    assert(cond, msg);
    checks++;
  };

  const ledgerSrc = readFileSync(join(CORES_DIR, "ledger.tt"), "utf8");
  const inventorySrc = readFileSync(join(CORES_DIR, "inventory.tt"), "utf8");
  const invoiceSrc = readFileSync(join(CORES_DIR, "invoice.tt"), "utf8");
  const checkoutMachineSrc = readFileSync(CHECKOUT_MACHINE_PATH, "utf8");

  try {
    // =========================================================================
    // §1 CLI & Flag Safety
    // =========================================================================
    {
      const tmp = mkTmp("taut_p4_s1_");
      const simpleSrc = `module FlagSafety
level L3
realm shared

import Core.Array

pub domain SmallInt = Int in 0..=1000

pub export fn proved_add(a: Int, b: Int) -> Int
  requires a >= 0 && a <= 1000 && b >= 0 && b <= 1000
= a + b
`;
      // 1a. --erase-proved-checks without --verified MUST exit 2
      const badStdin = runBin(bin, ["build", "--js", "--erase-proved-checks", "--stdin", "--out", join(tmp, "bad1")], simpleSrc);
      check(badStdin.status === 2, `--erase-proved-checks --stdin without --verified expected exit 2, got ${badStdin.status}`);
      check(
        (badStdin.stderr + badStdin.stdout).includes("--erase-proved-checks requires --verified"),
        `missing diagnostic for --erase-proved-checks without --verified: ${badStdin.stderr}`,
      );

      const badProj = join(tmp, "badproj");
      writeProjFile(badProj, "src/FlagSafety.tt", simpleSrc);
      const badProjRes = runBin(bin, ["build", "--js", "--erase-proved-checks", badProj, "--out", join(tmp, "bad2")]);
      check(badProjRes.status === 2, `--erase-proved-checks <proj> without --verified expected exit 2, got ${badProjRes.status}`);
      check(
        (badProjRes.stderr + badProjRes.stdout).includes("--erase-proved-checks requires --verified"),
        `missing proj diagnostic for --erase-proved-checks without --verified: ${badProjRes.stderr}`,
      );

      // 1b. --opt (without --verified) MUST NOT emit erased-proved / mode=verified-opt
      const optSrc = `module OptOnlySafe
level L3
realm shared

import Core.Array

pub domain SmallInt = Int in 0..=1000

pub struct ItemBox {
  v: SmallInt,
}

pub export fn add_bounded(a: Int, b: Int) -> Int
  requires a >= 0 && a <= 1000 && b >= 0 && b <= 1000
= a + b

pub export fn fused_count(xs: Array(ItemBox)) -> Int =
  xs |> Array.map(fn(b) => b.v) |> Array.count_by(fn(y) => y > 100)

pub export fn tail_sum(n: Int, acc: Int) -> Int
  decreases n
= if n <= 0 { acc } else { tail_sum(n: n - 1, acc: acc + n) }
`;
      const optOut = join(tmp, "opt_only");
      const optRes = runBin(bin, ["build", "--js", "--opt", "--stdin", "--out", optOut], optSrc);
      check(optRes.status === 0, `build --js --opt failed: ${optRes.stderr}\n${optRes.stdout}`);
      const optInt = readFileSync(join(optOut, "_internal/OptOnlySafe.mjs"), "utf8");
      check(!optInt.includes("mode=verified-opt"), `--opt without --verified must NOT emit mode=verified-opt`);
      check(!optInt.includes("erased-proved=["), `--opt without --verified must NOT emit erased-proved header`);
      check(optInt.includes("_i53Add("), `--opt without --verified must keep checked _i53Add(`);
      check(optInt.includes("while (true)"), `--opt should still enable TCO while (true)`);
      check(optInt.includes("/* taut-fused */"), `--opt should still enable certified loop fusion`);

      // 1c. Mixed-trust project: bare-Proved L3 erased; ProvedModulo (assume / L1 callee),
      //     L1, L0, view, machine, and public facade boundaries NEVER erased!
      const mixProj = join(tmp, "mixproj");
      writeProjFile(
        mixProj,
        "src/Trust/L0Util.tt",
        `module Trust.L0Util
level L0
realm shared

pub fn l0_bump(x: Int) -> Int
  requires x >= 0 && x <= 1000
= x + 1
`,
      );
      writeProjFile(
        mixProj,
        "src/Trust/L1Util.tt",
        `module Trust.L1Util
level L1
realm shared

pub fn l1_bump(x: Int) -> Int
  requires x >= 0 && x <= 1000
= x + 2
`,
      );
      writeProjFile(
        mixProj,
        "src/Trust/Mixed.tt",
        `module Trust.Mixed
level L3
realm shared

import Trust.L1Util

pub domain SmallInt = Int in 0..=1000
pub type Msg = | Ping

pub export fn pure_proved(a: Int, b: Int) -> Int
  requires a >= 0 && a <= 1000 && b >= 0 && b <= 1000
= a + b

pub export fn mod_calls_l1(a: Int) -> Int
  requires a >= 0 && a <= 1000
= Trust.L1Util.l1_bump(x: a)

pub export fn mod_calls_calls_l1(a: Int) -> Int
  requires a >= 0 && a <= 1000
= mod_calls_l1(a: a)

pub view sample_view(a: SmallInt) -> View(Msg) content { Flow } = {
  div() { "ok" }
}
`,
      );
      writeProjFile(
        mixProj,
        "src/Trust/Mach.tt",
        `module Trust.Mach
level L3
realm shared

pub type St = | Idle | Done
pub type M = | Go
pub type C = | NoCmd

pub fn init() -> (St, Array(C)) = (St.Idle, [])
pub fn update(s: St, m: M) -> (St, Array(C)) = (St.Done, [])

pub export machine Flow {
  state: St,
  msg: M,
  cmd: C,
  init: init,
  update: update,
}
`,
      );
      const mixOut = join(tmp, "mix_out");
      const mixRes = runBin(bin, ["build", "--js", "--verified", "--opt", mixProj, "--out", mixOut]);
      check(mixRes.status === 0, `mixed --verified --opt failed: ${mixRes.stderr}\n${mixRes.stdout}`);
      const mixInt = readFileSync(join(mixOut, "_internal/Trust.Mixed.mjs"), "utf8");
      const mixPub = readFileSync(join(mixOut, "Trust.Mixed.mjs"), "utf8");
      const erasedMix = parseErasedList(mixInt);
      check(erasedMix !== null, `Trust.Mixed internal JS missing erased-proved header`);
      check(erasedMix!.includes("Trust.Mixed.pure_proved"), `pure_proved should be erased, got ${JSON.stringify(erasedMix)}`);
      check(!erasedMix!.includes("Trust.Mixed.sample_view"), `sample_view MUST NOT be erased: ${JSON.stringify(erasedMix)}`);

      const pureBody = sliceFnBody(mixInt, "function _fn$$Trust$Mixed$$pure_proved$$raw");
      check(!pureBody.includes("_i53Add("), `pure_proved body should erase _i53Add(`);

      // L0 / L1 modules and any direct or transitive L2/L3 caller of L0/L1 MUST NOT be erased (`#2262`)
      const l0Int = readFileSync(join(mixOut, "_internal/Trust.L0Util.mjs"), "utf8");
      const l1Int = readFileSync(join(mixOut, "_internal/Trust.L1Util.mjs"), "utf8");
      check(!l0Int.includes("mode=verified-opt"), `L0 module must NOT have erased checks: ${l0Int.slice(0, 200)}`);
      check(!l1Int.includes("mode=verified-opt"), `L1 module must NOT have erased checks: ${l1Int.slice(0, 200)}`);
      check(
        !erasedMix!.includes("Trust.Mixed.mod_calls_l1"),
        `mod_calls_l1 (calls L1 callee) MUST NOT be erased: ${JSON.stringify(erasedMix)}`,
      );
      check(
        !erasedMix!.includes("Trust.Mixed.mod_calls_calls_l1"),
        `mod_calls_calls_l1 (transitively calls L1 callee) MUST NOT be erased: ${JSON.stringify(erasedMix)}`,
      );
      const l1CallerBody = sliceFnBody(mixInt, "function _fn$$Trust$Mixed$$mod_calls_l1$$raw");
      check(l1CallerBody.length > 0, `missing mod_calls_l1 body`);

      // Non-JSON `tautc verify` and `tautc build --js --verified` MUST print error to stderr on typecheck failure (`#2262`)
      const badTcProj = join(tmp, "badtcproj");
      writeProjFile(
        badTcProj,
        "src/BadTc.tt",
        `module BadTc
level L3
realm shared

pub export fn broken() -> Int = "not-an-int"
`,
      );
      const badVer = runBin(bin, ["verify", badTcProj]);
      check(badVer.status !== 0, `tautc verify on ill-typed project must exit non-zero`);
      check(
        badVer.stderr.trim().length > 0 && badVer.stderr.includes("typecheck error"),
        `tautc verify (human) must print typecheck error to stderr, got stdout=${JSON.stringify(badVer.stdout)} stderr=${JSON.stringify(badVer.stderr)}`,
      );
      const badBld = runBin(bin, ["build", "--js", "--verified", badTcProj, "--out", join(tmp, "badtc_out")]);
      check(badBld.status !== 0, `tautc build --js --verified on ill-typed project must exit non-zero`);
      check(
        badBld.stderr.trim().length > 0 && badBld.stderr.includes("typecheck error"),
        `tautc build --js --verified (human) must print typecheck error to stderr, got stdout=${JSON.stringify(badBld.stdout)} stderr=${JSON.stringify(badBld.stderr)}`,
      );

      // ProvedModulo via `assume(...)` MUST NOT pass --verified --opt erasure
      const assProj = join(tmp, "assproj");
      writeProjFile(
        assProj,
        "src/Trust/AssMod.tt",
        `module Trust.AssMod
level L3
realm shared

pub export fn mod_assume(a: Int, b: Int) -> Int
  requires a >= 0 && a <= 100 && b >= 0 && b <= 100
= assume("trusted-bound") a + b
`,
      );
      const assRes = runBin(bin, ["build", "--js", "--verified", "--opt", assProj, "--out", join(tmp, "ass_out")]);
      check(assRes.status !== 0, `ProvedModulo (assume) module must NOT pass --verified --opt erasure`);

      // Foreign fn module MUST NOT pass --verified --opt erasure (stays Unknown -> exit 1)
      const fgnProj = join(tmp, "fgnproj");
      writeProjFile(
        fgnProj,
        "src/Trust/Fgn.tt",
        `module Trust.Fgn
level L3
realm shared

pub foreign fn ext_inc(x: Int) -> Int

pub export fn calls_foreign(a: Int) -> Int uses { NonIdempotent } = ext_inc(x: a)
`,
      );
      const fgnRes = runBin(bin, ["build", "--js", "--verified", "--opt", fgnProj, "--out", join(tmp, "fgn_out")]);
      check(fgnRes.status !== 0, `module calling foreign fn must not pass --verified --opt erasure`);

      // Public facade MUST retain hostile-JS ingress checks
      check(mixPub.includes("_inInt") || mixPub.includes("_inDomInt") || mixPub.includes("Taut.Boundary"), `public facade must keep boundary checks`);
      check(mixPub.includes("export function pure_proved"), `public facade missing pure_proved export`);

      // Machine module must NOT erase checks in state machine driver/exports
      const machInt = readFileSync(join(mixOut, "_internal/Trust.Mach.mjs"), "utf8");
      const machErased = parseErasedList(machInt) ?? [];
      check(!machErased.some((fn) => fn.includes("Flow")), `machine 'Flow' must NOT be in erased-proved: ${JSON.stringify(machErased)}`);

      console.log(`  [§1] CLI & flag safety (bare-Proved vs ProvedModulo/L1/L0/view/machine/facade): OK`);
    }

    // =========================================================================
    // §2 Cache Isolation
    // =========================================================================
    {
      const tmp = mkTmp("taut_p4_s2_");
      const cacheDir = join(tmp, "cache");
      const proj = join(tmp, "proj");
      writeProjFile(
        proj,
        "src/CacheMod.tt",
        `module CacheMod
level L3
realm shared

pub export fn add_pair(a: Int, b: Int) -> Int
  requires a >= 0 && a <= 1000 && b >= 0 && b <= 1000
= a + b
`,
      );
      const fuseProj = join(tmp, "fuseproj");
      writeProjFile(
        fuseProj,
        "src/CacheFuse.tt",
        `module CacheFuse
level L1
realm shared

import Core.Array

pub domain SmallInt = Int in 0..=1000

pub struct ItemBox {
  v: SmallInt,
}

pub export fn count_scaled(xs: Array(ItemBox)) -> Int =
  xs |> Array.map(fn(b) => b.v) |> Array.count_by(fn(y) => y > 50)
`,
      );

      const cycle = async (
        step: string,
        extraFlags: string[],
        expectVerifiedOpt: boolean,
        expectFused: boolean,
      ): Promise<void> => {
        const outDir = join(tmp, `out_${step}`);
        const r = runBin(bin, ["build", "--js", "--cache-dir", cacheDir, ...extraFlags, proj, "--out", outDir]);
        check(r.status === 0, `cache cycle ${step} failed: ${r.stderr}\n${r.stdout}`);
        const ijs = readFileSync(join(outDir, "_internal/CacheMod.mjs"), "utf8");
        check(
          ijs.includes("mode=verified-opt") === expectVerifiedOpt,
          `cache cycle ${step}: mode=verified-opt expected=${expectVerifiedOpt}`,
        );
        if (!expectVerifiedOpt) {
          check(ijs.includes("_i53Add("), `cache cycle ${step}: expected checked _i53Add(`);
        } else {
          const body = sliceFnBody(ijs, "function _fn$$CacheMod$$add_pair$$raw");
          check(!body.includes("_i53Add("), `cache cycle ${step}: expected erased add_pair`);
        }
        if (!extraFlags.includes("--verified")) {
          const fOut = join(tmp, `fout_${step}`);
          const fr = runBin(bin, ["build", "--js", "--cache-dir", cacheDir, ...extraFlags, fuseProj, "--out", fOut]);
          check(fr.status === 0, `cache fuse cycle ${step} failed: ${fr.stderr}\n${fr.stdout}`);
          const fijs = readFileSync(join(fOut, "_internal/CacheFuse.mjs"), "utf8");
          check(
            fijs.includes("/* taut-fused */") === expectFused,
            `cache fuse cycle ${step}: /* taut-fused */ expected=${expectFused}`,
          );
        }
      };

      await cycle("1_default", [], false, false);
      await cycle("2_opt", ["--opt"], false, true);
      await cycle("3_vopt", ["--verified", "--opt"], true, true);
      await cycle("4_specs", ["--runtime-check-specs"], false, false);
      await cycle("5_default_again", [], false, false);

      console.log(`  [§2] Cache isolation (default -> opt -> vopt -> specs -> default): OK`);
    }

    // =========================================================================
    // §3 3-Way Differential Equivalence (taut_interp == --runtime-check-specs == --verified --opt)
    // =========================================================================
    {
      const tmp = mkTmp("taut_p4_s3_");

      const compilePair = (name: string, src: string): { proj: string; specsDir: string; voptDir: string } => {
        const proj = join(tmp, `p_${name}`);
        writeProjFile(proj, `src/${name}.tt`, src);
        const specsDir = join(tmp, `specs_${name}`);
        const voptDir = join(tmp, `vopt_${name}`);
        const r1 = runBin(bin, ["build", "--js", "--runtime-check-specs", proj, "--out", specsDir]);
        check(r1.status === 0, `${name} --runtime-check-specs failed: ${r1.stderr}\n${r1.stdout}`);
        const r2 = runBin(bin, ["build", "--js", "--verified", "--opt", proj, "--out", voptDir]);
        check(r2.status === 0, `${name} --verified --opt failed: ${r2.stderr}\n${r2.stdout}`);
        return { proj, specsDir, voptDir };
      };

      // 3a. Billing.Ledger
      const ledger = compilePair("Billing/Ledger", ledgerSrc);
      const ledgerSpecs = await importFresh(join(ledger.specsDir, "Billing.Ledger.mjs"));
      const ledgerVopt = await importFresh(join(ledger.voptDir, "Billing.Ledger.mjs"));
      const ledgerInt = readFileSync(join(ledger.voptDir, "_internal/Billing.Ledger.mjs"), "utf8");
      const ledgerErased = parseErasedList(ledgerInt) ?? [];
      check(ledgerErased.includes("Billing.Ledger.transfer"), `Ledger.transfer should be erased: ${JSON.stringify(ledgerErased)}`);

      const ledgerCases: Array<[string, { id: string; balance: string; frozen: boolean }, { id: string; balance: string; frozen: boolean }, string]> = [
        ["valid_basic", { id: "a", balance: "100.00", frozen: false }, { id: "b", balance: "50.25", frozen: false }, "25.75"],
        ["valid_drain", { id: "a", balance: "10.00", frozen: false }, { id: "b", balance: "0.00", frozen: false }, "10.00"],
        ["valid_max", { id: "a", balance: "100000000000.00", frozen: false }, { id: "b", balance: "0.00", frozen: false }, "100000000000.00"],
        ["fail_same", { id: "a", balance: "10.00", frozen: false }, { id: "a", balance: "10.00", frozen: false }, "1.00"],
        ["fail_from_frozen", { id: "a", balance: "10.00", frozen: true }, { id: "b", balance: "10.00", frozen: false }, "1.00"],
        ["fail_to_frozen", { id: "a", balance: "10.00", frozen: false }, { id: "b", balance: "10.00", frozen: true }, "1.00"],
        ["fail_insufficient", { id: "a", balance: "5.00", frozen: false }, { id: "b", balance: "0.00", frozen: false }, "5.01"],
        ["fail_limit", { id: "a", balance: "1.00", frozen: false }, { id: "b", balance: "100000000000.00", frozen: false }, "0.01"],
        ["trap_zero_amt", { id: "a", balance: "10.00", frozen: false }, { id: "b", balance: "0.00", frozen: false }, "0.00"],
      ];
      for (const [label, f, t, amt] of ledgerCases) {
        const sRes = callJsSafely(ledgerSpecs.transfer, [f, t, amt]);
        const vRes = callJsSafely(ledgerVopt.transfer, [f, t, amt]);
        assertJsEquiv(check, `ledger/${label} specs==vopt`, sRes, vRes);
        const iRes = runInterp(bin, ledger.proj, "Billing.Ledger.transfer", [
          mkAccTagged(f.id, f.balance, f.frozen),
          mkAccTagged(t.id, t.balance, t.frozen),
          { k: "Domain", def: "Billing.Ledger.Usd", inner: { k: "Decimal53", c: parseDecToBig(amt, 2).toString(), s: 2 } },
        ]);
        assertInterpMatchesJs(check, `ledger/${label} interp==vopt`, iRes, vRes);
      }

      const protoAcc = Object.create(null);
      Object.defineProperty(protoAcc, "__proto__", { value: {}, enumerable: true });
      protoAcc.id = "a";
      protoAcc.balance = "10.00";
      protoAcc.frozen = false;
      const hostileLedgerInputs: Array<[string, any[]]> = [
        ["proxy_from", [throwingProxy, { id: "b", balance: "0.00", frozen: false }, "1.00"]],
        ["proto_prop", [protoAcc, { id: "b", balance: "0.00", frozen: false }, "1.00"]],
        ["lone_surrogate_id", [{ id: "\uD800", balance: "10.00", frozen: false }, { id: "b", balance: "0.00", frozen: false }, "1.00"]],
        ["empty_id", [{ id: "", balance: "10.00", frozen: false }, { id: "b", balance: "0.00", frozen: false }, "1.00"]],
        ["neg_dec", [{ id: "a", balance: "10.00", frozen: false }, { id: "b", balance: "0.00", frozen: false }, "-1.00"]],
        ["wrong_scale", [{ id: "a", balance: "10.00", frozen: false }, { id: "b", balance: "0.00", frozen: false }, "1.0"]],
        ["nan_amt", [{ id: "a", balance: "10.00", frozen: false }, { id: "b", balance: "0.00", frozen: false }, Number.NaN]],
        ["neg_zero_amt", [{ id: "a", balance: "10.00", frozen: false }, { id: "b", balance: "0.00", frozen: false }, -0]],
        ["arr_as_struct", [["a", "10.00", false], { id: "b", balance: "0.00", frozen: false }, "1.00"]],
      ];
      for (const [label, args] of hostileLedgerInputs) {
        const sRes = callJsSafely(ledgerSpecs.transfer, args);
        const vRes = callJsSafely(ledgerVopt.transfer, args);
        check(!vRes.ok, `ledger/hostile/${label} must be rejected by --verified --opt`);
        assertJsEquiv(check, `ledger/hostile/${label}`, sRes, vRes);
      }

      // 3b. Inventory.Reserve
      const inv = compilePair("Inventory/Reserve", inventorySrc);
      const invSpecs = await importFresh(join(inv.specsDir, "Inventory.Reserve.mjs"));
      const invVopt = await importFresh(join(inv.voptDir, "Inventory.Reserve.mjs"));
      const invInt = readFileSync(join(inv.voptDir, "_internal/Inventory.Reserve.mjs"), "utf8");
      check((parseErasedList(invInt) ?? []).includes("Inventory.Reserve.reserve"), `Reserve.reserve should be erased`);

      const invCases: Array<[string, { available: number; reserved: number; version: number }, number, number]> = [
        ["valid_basic", { available: 100, reserved: 20, version: 3 }, 3, 15],
        ["valid_exact_drain", { available: 10, reserved: 999999990, version: 0 }, 0, 10],
        ["fail_conflict", { available: 100, reserved: 0, version: 5 }, 4, 1],
        ["fail_insufficient", { available: 4, reserved: 0, version: 1 }, 1, 5],
        ["fail_ver_limit", { available: 10, reserved: 0, version: 1_000_000_000_000 }, 1_000_000_000_000, 1],
        ["trap_qty_zero", { available: 10, reserved: 0, version: 1 }, 1, 0],
      ];
      for (const [label, row, ev, qty] of invCases) {
        const sRes = callJsSafely(invSpecs.reserve, [row, ev, qty]);
        const vRes = callJsSafely(invVopt.reserve, [row, ev, qty]);
        assertJsEquiv(check, `inventory/${label} specs==vopt`, sRes, vRes);
        const iRes = runInterp(bin, inv.proj, "Inventory.Reserve.reserve", [
          mkStockTagged(row.available, row.reserved, row.version),
          { k: "Domain", def: "Inventory.Reserve.Version", inner: { k: "Int", v: String(ev) } },
          { k: "Domain", def: "Inventory.Reserve.Units", inner: { k: "Int", v: String(qty) } },
        ]);
        assertInterpMatchesJs(check, `inventory/${label} interp==vopt`, iRes, vRes);
      }

      const hostileInvInputs: Array<[string, any[]]> = [
        ["proxy", [throwingProxy, 0, 1]],
        ["inv_overflow", [{ available: 1_000_000_000, reserved: 1, version: 0 }, 0, 1]],
        ["float_qty", [{ available: 10, reserved: 0, version: 0 }, 0, 1.5]],
        ["nan_avail", [{ available: Number.NaN, reserved: 0, version: 0 }, 0, 1]],
        ["missing_field", [{ available: 10, reserved: 0 }, 0, 1]],
      ];
      for (const [label, args] of hostileInvInputs) {
        const sRes = callJsSafely(invSpecs.reserve, args);
        const vRes = callJsSafely(invVopt.reserve, args);
        check(!vRes.ok, `inventory/hostile/${label} must be rejected`);
        assertJsEquiv(check, `inventory/hostile/${label}`, sRes, vRes);
      }
      // `-0` canonicalizes cleanly to `+0` on Int ingress (matching specs == vopt)
      const invNzS = callJsSafely(invSpecs.reserve, [{ available: 10, reserved: 0, version: 0 }, -0, 1]);
      const invNzV = callJsSafely(invVopt.reserve, [{ available: 10, reserved: 0, version: 0 }, -0, 1]);
      check(invNzV.ok, `inventory/neg_zero_ev should canonicalize -0 -> 0 and succeed`);
      assertJsEquiv(check, `inventory/neg_zero_ev`, invNzS, invNzV);

      // 3c. Billing.Invoice (including HalfEven ties + `_d53MulHalfEven`!)
      const invoice = compilePair("Billing/Invoice", invoiceSrc);
      const invoiceSpecs = await importFresh(join(invoice.specsDir, "Billing.Invoice.mjs"));
      const invoiceVopt = await importFresh(join(invoice.voptDir, "Billing.Invoice.mjs"));
      const invoiceInt = readFileSync(join(invoice.voptDir, "_internal/Billing.Invoice.mjs"), "utf8");
      check((parseErasedList(invoiceInt) ?? []).includes("Billing.Invoice.compute_totals"), `Invoice.compute_totals should be erased`);

      const invItemsCases: Array<[string, Array<{ sku: string; unit_price: string; qty: number }>, string]> = [
        ["empty", [], "0.0825"],
        ["single_even_tie_down", [{ sku: "A", unit_price: "1.00", qty: 1 }], "0.0250"],
        ["single_even_tie_up", [{ sku: "A", unit_price: "1.00", qty: 1 }], "0.0350"],
        ["multi_mix", [
          { sku: "SKU-1", unit_price: "19.99", qty: 3 },
          { sku: "SKU-2", unit_price: "0.05", qty: 100 },
          { sku: "SKU-3", unit_price: "1234.56", qty: 2 },
        ], "0.0825"],
        ["max_tax", [{ sku: "MAX", unit_price: "1000.00", qty: 10 }], "0.3000"],
        ["large_50", Array.from({ length: 50 }, (_, i) => ({
          sku: `S-${i}`,
          unit_price: `${10 + (i % 40)}.${String((i * 17) % 100).padStart(2, "0")}`,
          qty: (i % 5) + 1,
        })), "0.0825"],
      ];
      for (const [label, items, taxRate] of invItemsCases) {
        const sRes = callJsSafely(invoiceSpecs.compute_totals, [items, taxRate]);
        const vRes = callJsSafely(invoiceVopt.compute_totals, [items, taxRate]);
        assertJsEquiv(check, `invoice/${label} specs==vopt`, sRes, vRes);
        const iRes = runInterp(bin, invoice.proj, "Billing.Invoice.compute_totals", [
          { k: "Array", v: items.map((it) => mkLineItemTagged(it.sku, it.unit_price, it.qty)) },
          { k: "Domain", def: "Billing.Invoice.TaxRate", inner: { k: "Decimal53", c: parseDecToBig(taxRate, 4).toString(), s: 4 } },
        ]);
        assertInterpMatchesJs(check, `invoice/${label} interp==vopt`, iRes, vRes);
      }

      // Hostile invoice inputs (sparse array, 501 items, lone surrogate, invalid qty/tax)
      const sparseItems = new Array(2);
      sparseItems[1] = { sku: "B", unit_price: "1.00", qty: 1 };
      const tooManyItems = Array.from({ length: 501 }, (_, i) => ({ sku: `K${i}`, unit_price: "1.00", qty: 1 }));
      const hostileInvoiceInputs: Array<[string, any[]]> = [
        ["sparse_array", [sparseItems, "0.0825"]],
        ["too_many_501", [tooManyItems, "0.0825"]],
        ["lone_surrogate_sku", [[{ sku: "BAD\uD800", unit_price: "1.00", qty: 1 }], "0.0825"]],
        ["qty_zero", [[{ sku: "A", unit_price: "1.00", qty: 0 }], "0.0825"]],
        ["tax_too_high", [[{ sku: "A", unit_price: "1.00", qty: 1 }], "0.5000"]],
        ["neg_price", [[{ sku: "A", unit_price: "-1.00", qty: 1 }], "0.0825"]],
      ];
      for (const [label, args] of hostileInvoiceInputs) {
        const sRes = callJsSafely(invoiceSpecs.compute_totals, args);
        const vRes = callJsSafely(invoiceVopt.compute_totals, args);
        check(!vRes.ok, `invoice/hostile/${label} must be rejected`);
        assertJsEquiv(check, `invoice/hostile/${label}`, sRes, vRes);
      }

      // 3d. Checkout.Machine (pure helper fns & transition table)
      const mach = compilePair("Checkout/Machine", checkoutMachineSrc);
      const machSpecs = await importFresh(join(mach.specsDir, "_internal/Checkout.Machine.mjs"));
      const machVopt = await importFresh(join(mach.voptDir, "_internal/Checkout.Machine.mjs"));
      const machInt = readFileSync(join(mach.voptDir, "_internal/Checkout.Machine.mjs"), "utf8");
      const machErased = parseErasedList(machInt) ?? [];
      check(!machErased.some((f) => f.includes("CheckoutFlow")), `CheckoutFlow machine must not be erased`);

      const intentVal: TaggedVal = {
        k: "Struct",
        def: "Checkout.Machine.Intent",
        v: [
          ["order_id", { k: "Domain", def: "Checkout.Machine.OrderId", inner: { k: "Int", v: "101" } }],
          [
            "attempt",
            {
              k: "Struct",
              def: "Checkout.Machine.OpKey",
              v: [
                ["install_id", { k: "Text", v: "inst-1" }],
                ["seq", { k: "Domain", def: "Checkout.Machine.OpSeq", inner: { k: "Int", v: "1" } }],
              ],
            },
          ],
          ["total", { k: "Domain", def: "Checkout.Machine.AmountCents", inner: { k: "Int", v: "1999" } }],
        ],
      };
      const testStates: Array<[string, TaggedVal]> = [
        ["Ready", { k: "Variant", owner: "Checkout.Machine.CheckoutState", tag: "Ready", payload: { k: "Tuple", v: [intentVal] } }],
        ["Sending", { k: "Variant", owner: "Checkout.Machine.CheckoutState", tag: "Sending", payload: { k: "Tuple", v: [intentVal] } }],
        ["Uncertain", { k: "Variant", owner: "Checkout.Machine.CheckoutState", tag: "Uncertain", payload: { k: "Record", v: [["intent", intentVal], ["reason", { k: "Text", v: "timeout" }]] } }],
        ["Paid", { k: "Variant", owner: "Checkout.Machine.CheckoutState", tag: "Paid", payload: { k: "Record", v: [["intent", intentVal], ["receipt", { k: "Text", v: "rcpt-1" }]] } }],
        ["Declined", { k: "Variant", owner: "Checkout.Machine.CheckoutState", tag: "Declined", payload: { k: "Record", v: [["intent", intentVal], ["reason", { k: "Text", v: "insufficient funds" }]] } }],
      ];
      for (const [stName, stVal] of testStates) {
        const iRes = runInterp(bin, mach.proj, "Checkout.Machine.can_pay", [stVal]);
        check(iRes.status === "ok" && iRes.value.k === "Bool" && iRes.value.v === (stName === "Ready"), `Checkout.Machine.can_pay(${stName}) interp mismatch`);
      }
      const cfSpecsFn = machSpecs._fn$Checkout_DMachine$clamp_fee$raw ?? machSpecs._fn$$Checkout$Machine$$clamp_fee$$raw;
      const cfVoptFn = machVopt._fn$Checkout_DMachine$clamp_fee$raw ?? machVopt._fn$$Checkout$Machine$$clamp_fee$$raw;
      const cfSpecs = callJsSafely(cfSpecsFn, [1999, 250]);
      const cfVopt = callJsSafely(cfVoptFn, [1999, 250]);
      assertJsEquiv(check, `Checkout.Machine.clamp_fee specs==vopt`, cfSpecs, cfVopt);
      const cfInterp = runInterp(bin, mach.proj, "Checkout.Machine.clamp_fee", [
        { k: "Int", v: "1999" },
        { k: "Int", v: "250" },
      ]);
      assertInterpMatchesJs(check, `Checkout.Machine.clamp_fee interp==vopt`, cfInterp, cfVopt);

      // 3e. Custom L3 Arithmetic, Int32, Decimal53, Array indexing, Struct invariants, -0 canonicalization
      const arithSrc = `module ArithP4
level L3
realm shared

import Core.Array
import Core.Decimal

pub domain Small = Int in -100..=100
pub domain SafeUsd = Decimal53(2) in -10000.00d..=10000.00d

pub struct Pair {
  lo: Small,
  hi: Small,
}
  invariant self.lo <= self.hi

pub export fn i53_ops(a: Int, b: Int) -> Int
  requires a >= -100 && a <= 100 && b >= -100 && b <= 100
= (a + b) * 3 - a

pub export fn i53_div_rem(a: Int, b: Int) -> (Int, Int)
  requires b != 0
= (a / b, a % b)

pub export fn i32_div_rem(a: Int32, b: Int32) -> (Int32, Int32)
  requires b != 0 && !(a == -2147483648 && b == -1)
= (a / b, a % b)

pub export fn i32_neg(a: Int32) -> Int32
  requires a != -2147483648
= -a

pub export fn d53_mul_he(a: SafeUsd, b: Decimal53(4)) -> Decimal53(2)
  requires b >= -1.0000d && b <= 1.0000d
= Decimal.mul(a, b, to: 2, round: HalfEven)

pub export fn d53_neg_zero(a: SafeUsd) -> SafeUsd = a * 0.00d |> Decimal.mul(1.00d, to: 2, round: HalfEven)

pub export fn arr_safe_get(xs: Array(Bool), idx: Int) -> Bool
  requires idx >= 0 && idx < Array.len(xs)
= Array.get(xs, idx)

pub export fn mk_pair(a: Small, b: Small) -> Pair
  requires a <= b
= Pair { lo: a, hi: b }
`;
      // Compile with valid syntax: avoid piping Decimal literal awkwardly by using plain call
      const arithCleanSrc = arithSrc.replace(
        `pub export fn d53_neg_zero(a: SafeUsd) -> SafeUsd = a * 0.00d |> Decimal.mul(1.00d, to: 2, round: HalfEven)`,
        `pub export fn d53_neg_zero(a: SafeUsd) -> SafeUsd = SafeUsd.from_decimal(Decimal.mul(a, 0.00d, to: 2, round: HalfEven))`,
      );
      const arith = compilePair("ArithP4", arithCleanSrc);
      const arithSpecs = await importFresh(join(arith.specsDir, "ArithP4.mjs"));
      const arithVopt = await importFresh(join(arith.voptDir, "ArithP4.mjs"));

      const arithCases: Array<[string, string, any[], TaggedVal[]]> = [
        ["i53_pos", "i53_ops", [12, 7], [{ k: "Int", v: "12" }, { k: "Int", v: "7" }]],
        ["i53_neg", "i53_ops", [-100, 100], [{ k: "Int", v: "-100" }, { k: "Int", v: "100" }]],
        ["i53_div_neg", "i53_div_rem", [-7, 2], [{ k: "Int", v: "-7" }, { k: "Int", v: "2" }]],
        ["i53_div_zero", "i53_div_rem", [7, 0], [{ k: "Int", v: "7" }, { k: "Int", v: "0" }]],
        ["i32_div_norm", "i32_div_rem", [-7, 2], [{ k: "Int32", v: "-7" }, { k: "Int32", v: "2" }]],
        ["i32_div_min_neg1", "i32_div_rem", [-2147483648, -1], [{ k: "Int32", v: "-2147483648" }, { k: "Int32", v: "-1" }]],
        ["i32_neg_min", "i32_neg", [-2147483648], [{ k: "Int32", v: "-2147483648" }]],
        ["i32_neg_ok", "i32_neg", [42], [{ k: "Int32", v: "42" }]],
        ["d53_he_tie_even", "d53_mul_he", ["1.00", "0.0250"], [{ k: "Domain", def: "ArithP4.SafeUsd", inner: { k: "Decimal53", c: "100", s: 2 } }, { k: "Decimal53", c: "250", s: 4 }]],
        ["d53_he_tie_odd", "d53_mul_he", ["1.00", "0.0350"], [{ k: "Domain", def: "ArithP4.SafeUsd", inner: { k: "Decimal53", c: "100", s: 2 } }, { k: "Decimal53", c: "350", s: 4 }]],
        ["d53_he_neg", "d53_mul_he", ["-1.00", "0.0250"], [{ k: "Domain", def: "ArithP4.SafeUsd", inner: { k: "Decimal53", c: "-100", s: 2 } }, { k: "Decimal53", c: "250", s: 4 }]],
        ["d53_neg_zero_canon", "d53_neg_zero", ["-12.34"], [{ k: "Domain", def: "ArithP4.SafeUsd", inner: { k: "Decimal53", c: "-1234", s: 2 } }]],
        ["arr_get_ok", "arr_safe_get", [[false, false, true], 2], [{ k: "Array", v: [{ k: "Bool", v: false }, { k: "Bool", v: false }, { k: "Bool", v: true }] }, { k: "Int", v: "2" }]],
        ["arr_get_oob", "arr_safe_get", [[false, false, true], 3], [{ k: "Array", v: [{ k: "Bool", v: false }, { k: "Bool", v: false }, { k: "Bool", v: true }] }, { k: "Int", v: "3" }]],
        ["pair_ok", "mk_pair", [-5, 10], [{ k: "Domain", def: "ArithP4.Small", inner: { k: "Int", v: "-5" } }, { k: "Domain", def: "ArithP4.Small", inner: { k: "Int", v: "10" } }]],
        ["pair_bad_inv", "mk_pair", [10, -5], [{ k: "Domain", def: "ArithP4.Small", inner: { k: "Int", v: "10" } }, { k: "Domain", def: "ArithP4.Small", inner: { k: "Int", v: "-5" } }]],
      ];
      for (const [label, fnName, jsArgs, tArgs] of arithCases) {
        const sRes = callJsSafely(arithSpecs[fnName]!, jsArgs);
        const vRes = callJsSafely(arithVopt[fnName]!, jsArgs);
        assertJsEquiv(check, `arith/${label} specs==vopt`, sRes, vRes);
        const iRes = runInterp(bin, arith.proj, `ArithP4.${fnName}`, tArgs);
        assertInterpMatchesJs(check, `arith/${label} interp==vopt`, iRes, vRes);
      }

      // Verify hostile -0, NaN, out-of-range domain on ArithP4
      const nzRes = callJsSafely(arithVopt.i53_ops, [-0, 0]);
      check(nzRes.ok && Object.is((nzRes as any).value, 0), `i53_ops(-0, 0) must canonicalize to +0`);
      check(!callJsSafely(arithVopt.i53_ops, [101, 0]).ok, `i53_ops(101, 0) must reject out-of-range domain`);
      check(!callJsSafely(arithVopt.i53_ops, [Number.NaN, 0]).ok, `i53_ops(NaN, 0) must reject NaN`);
      check(!callJsSafely(arithVopt.i53_div_rem, [9007199254740992, 2]).ok, `i53_div_rem unsafe int must be rejected`);

      console.log(`  [§3] 3-way equivalence (Ledger, Reserve, Invoice, Checkout.Machine, ArithP4 + hostile JS): OK`);
    }

    // =========================================================================
    // §4 Composable-Effect-Certified Loop Fusion Equivalence & Negative Tests
    // =========================================================================
    {
      // Note: Array.filter, Array.any, and runtime Array.sum_by are not yet wired in
      // taut_typecheck / taut_interp; test all currently supported fusion pipelines here.
      const tmp = mkTmp("taut_p4_s4_");
      const fuseSrc = `module FusionP4
level L1
realm shared

import Core.Array

pub domain SmallInt = Int in 0..=1000

pub struct ItemBox {
  v: SmallInt,
}

pub export fn pipe_map_map(xs: Array(ItemBox)) -> Array(SmallInt) =
  xs |> Array.map(fn(b) => b.v) |> Array.map(fn(y) => y)

pub export fn pipe_map_count(xs: Array(ItemBox)) -> Int =
  xs |> Array.map(fn(b) => b.v) |> Array.count_by(fn(y) => y > 100)

pub export fn pipe_map_all(xs: Array(ItemBox)) -> Bool =
  xs |> Array.map(fn(b) => b.v) |> Array.all(fn(y) => y >= 1)

pub export fn nested_map_count(xs: Array(ItemBox)) -> Int =
  Array.count_by(Array.map(xs, fn(b) => b.v), fn(y) => y >= 30)

pub export fn nested_map_all(xs: Array(ItemBox)) -> Bool =
  Array.all(Array.map(xs, fn(b) => b.v), fn(y) => y > 0)

pub export fn uncert_div_count(xs: Array(Int)) -> Int =
  xs |> Array.map(fn(x) => 100 / x) |> Array.count_by(fn(y) => y > 10)

pub export fn uncert_arith_fold(xs: Array(Int)) -> Int =
  xs |> Array.map(fn(x) => x * x) |> Array.fold(init: 0, step: fn(acc, y) => acc + y)
`;
      const proj = join(tmp, "proj");
      writeProjFile(proj, "src/FusionP4.tt", fuseSrc);
      const unfusedDir = join(tmp, "unfused");
      const optDir = join(tmp, "opt");
      check(runBin(bin, ["build", "--js", proj, "--out", unfusedDir]).status === 0, `FusionP4 unfused build failed`);
      check(runBin(bin, ["build", "--js", "--opt", proj, "--out", optDir]).status === 0, `FusionP4 --opt build failed`);

      const unfusedInt = readFileSync(join(unfusedDir, "_internal/FusionP4.mjs"), "utf8");
      const optInt = readFileSync(join(optDir, "_internal/FusionP4.mjs"), "utf8");
      check(!unfusedInt.includes("/* taut-fused */"), `default build must NOT emit /* taut-fused */`);

      for (const fnName of ["pipe_map_map", "pipe_map_count", "pipe_map_all", "nested_map_count", "nested_map_all"]) {
        const body = sliceFnBody(optInt, `function _fn$$FusionP4$$${fnName}$$raw`);
        check(body.includes("/* taut-fused */"), `certified '${fnName}' MUST emit /* taut-fused */ under --opt`);
      }
      for (const negFn of ["uncert_div_count", "uncert_arith_fold"]) {
        const body = sliceFnBody(optInt, `function _fn$$FusionP4$$${negFn}$$raw`);
        check(!body.includes("/* taut-fused */"), `uncertified '${negFn}' MUST NOT emit /* taut-fused */ under non-erased --opt`);
      }

      const uMod = await importFresh(join(unfusedDir, "FusionP4.mjs"));
      const oMod = await importFresh(join(optDir, "FusionP4.mjs"));

      const arrays: Array<[string, Array<{ v: number }>]> = [
        ["empty", []],
        ["single_0", [{ v: 0 }]],
        ["small", [0, 5, 10, 50, 100, 999].map((v) => ({ v }))],
        ["len_200", Array.from({ length: 200 }, (_, i) => ({ v: (i * 7) % 1001 }))],
      ];
      for (const fnName of ["pipe_map_map", "pipe_map_count", "pipe_map_all", "nested_map_count", "nested_map_all"]) {
        for (const [arrLabel, arr] of arrays) {
          const uRes = callJsSafely(uMod[fnName]!, [arr]);
          const oRes = callJsSafely(oMod[fnName]!, [arr]);
          assertJsEquiv(check, `fusion/${fnName}/${arrLabel} unfused==opt`, uRes, oRes);
          if (arr.length <= 10) {
            const tArr: TaggedVal = {
              k: "Array",
              v: arr.map((it) => ({
                k: "Struct",
                def: "FusionP4.ItemBox",
                v: [["v", { k: "Domain", def: "FusionP4.SmallInt", inner: { k: "Int", v: String(it.v) } }]],
              })),
            };
            const iRes = runInterp(bin, proj, `FusionP4.${fnName}`, [tArr]);
            assertInterpMatchesJs(check, `fusion/${fnName}/${arrLabel} interp==opt`, iRes, oRes);
          }
        }
      }

      // Negative trap ordering equivalence (`DivisionByZero` & `IntOverflow`)
      const divTrapArr = [5, 0, 2];
      const uDiv = callJsSafely(uMod.uncert_div_count, [divTrapArr]);
      const oDiv = callJsSafely(oMod.uncert_div_count, [divTrapArr]);
      check(!oDiv.ok, `uncert_div_count([5, 0, 2]) must trap`);
      assertJsEquiv(check, `fusion/uncert_div_count trap`, uDiv, oDiv);
      const iDiv = runInterp(bin, proj, "FusionP4.uncert_div_count", [
        { k: "Array", v: divTrapArr.map((n) => ({ k: "Int", v: String(n) })) },
      ]);
      assertInterpMatchesJs(check, `fusion/uncert_div_count interp==opt`, iDiv, oDiv);

      const ovfArr = [100_000_000, 1];
      const uOvf = callJsSafely(uMod.uncert_arith_fold, [ovfArr]);
      const oOvf = callJsSafely(oMod.uncert_arith_fold, [ovfArr]);
      check(!oOvf.ok, `uncert_arith_fold overflow must trap`);
      assertJsEquiv(check, `fusion/uncert_arith_fold trap`, uOvf, oOvf);

      console.log(`  [§4] Certified loop fusion (positive + negative trap ordering): OK`);
    }

    // =========================================================================
    // §5 Self-Tail-Recursion Lowering (`while (true)`)
    // =========================================================================
    {
      const tmp = mkTmp("taut_p4_s5_");
      const tcoSrc = `module TcoP4
level L1
realm shared

pub error NegInput = | Negative

pub export fn sum_tail(n: Int, acc: Int) -> Int =
  if n <= 0 { acc } else { sum_tail(n: n - 1, acc: acc + n) }

pub export fn sum_try_tail(n: Int, acc: Int) -> Int fails NegInput =
  if n < 0 {
    fail NegInput.Negative
  } else if n == 0 {
    acc
  } else {
    sum_try_tail(n: n - 1, acc: acc + n)?
  }

pub export fn lam_rec(n: Int) -> Int = {
  let _f = fn() => n
  if n <= 0 { _f() } else { lam_rec(n: n - 1) }
}

pub fn cap_direct_loop(n: Int, prev: fn(Int) -> Int) -> Int =
  if n <= 0 {
    prev(0)
  } else {
    let f = if n % 10000 == 0 {
      fn(y: Int) => prev(y) + n
    } else {
      prev
    }
    cap_direct_loop(n: n - 1, prev: f)
  }

pub export fn cap_direct(n: Int) -> Int =
  cap_direct_loop(n: n, prev: fn(y: Int) => y)

pub export fn catch_rec(n: Int) -> Int fails NegInput =
  if n <= 0 {
    0
  } else {
    try {
      catch_rec(n: n - 1)?
    } catch {
      Negative => 99,
    }
  }
`;
      const proj = join(tmp, "proj");
      writeProjFile(proj, "src/TcoP4.tt", tcoSrc);
      const optDir = join(tmp, "opt");
      check(runBin(bin, ["build", "--js", "--opt", proj, "--out", optDir]).status === 0, `TcoP4 --opt build failed`);
      const optInt = readFileSync(join(optDir, "_internal/TcoP4.mjs"), "utf8");
      check(sliceFnBody(optInt, "function _fn$$TcoP4$$sum_tail$$raw").includes("while (true)"), `sum_tail must lower to while (true)`);
      check(sliceFnBody(optInt, "function _fn$$TcoP4$$sum_try_tail$$raw").includes("while (true)"), `sum_try_tail must lower to while (true)`);
      const lamRecBody = sliceFnBody(optInt, "function _fn$$TcoP4$$lam_rec$$raw");
      check(lamRecBody.includes("while (true)"), `lam_rec must lower to while (true) with per-iteration const snapshots`);
      check(lamRecBody.includes("const n = _lp0;"), `lam_rec must snapshot param n inside while (true)`);
      const capDirBody = sliceFnBody(optInt, "function _fn$$TcoP4$$cap_direct_loop$$raw");
      check(capDirBody.includes("while (true)"), `cap_direct_loop must lower to while (true)`);
      check(capDirBody.includes("const n = _lp0;"), `cap_direct_loop must snapshot param n inside while (true)`);
      check(!sliceFnBody(optInt, "function _fn$$TcoP4$$catch_rec$$raw").includes("while (true)"), `catch_rec must NOT miscompile to while (true)`);

      const mod = await importFresh(join(optDir, "TcoP4.mjs"));

      // Deep tail recursion (n = 50_000) without stack overflow!
      const deepSum = mod.sum_tail(50_000, 0);
      check(deepSum.ok && deepSum.value === (50_000 * 50_001) / 2, `sum_tail(50_000) mismatch: ${JSON.stringify(deepSum)}`);
      const deepTry = mod.sum_try_tail(50_000, 0);
      check(deepTry.ok && deepTry.value === (50_000 * 50_001) / 2, `sum_try_tail(50_000) mismatch: ${JSON.stringify(deepTry)}`);
      const deepLam = mod.lam_rec(50_000);
      check(deepLam.ok && deepLam.value === 0, `lam_rec(50_000) mismatch: ${JSON.stringify(deepLam)}`);
      const deepCap = mod.cap_direct(50_000);
      check(deepCap.ok && deepCap.value === 150_000, `cap_direct(50_000) mismatch (expected 150000): ${JSON.stringify(deepCap)}`);
      const negTry = mod.sum_try_tail(-1, 0);
      check(!negTry.ok, `sum_try_tail(-1) must fail`);

      // Small-n equivalence with tautc run
      for (const n of [0, 1, 10, 50]) {
        const sJs = callJsSafely(mod.sum_tail, [n, 0]);
        const sI = runInterp(bin, proj, "TcoP4.sum_tail", [{ k: "Int", v: String(n) }, { k: "Int", v: "0" }]);
        assertInterpMatchesJs(check, `tco/sum_tail(${n})`, sI, sJs);

        const stJs = callJsSafely(mod.sum_try_tail, [n, 0]);
        const stI = runInterp(bin, proj, "TcoP4.sum_try_tail", [{ k: "Int", v: String(n) }, { k: "Int", v: "0" }]);
        assertInterpMatchesJs(check, `tco/sum_try_tail(${n})`, stI, stJs);

        const lJs = callJsSafely(mod.lam_rec, [n]);
        const lI = runInterp(bin, proj, "TcoP4.lam_rec", [{ k: "Int", v: String(n) }]);
        assertInterpMatchesJs(check, `tco/lam_rec(${n})`, lI, lJs);

        const cJs = callJsSafely(mod.catch_rec, [n]);
        const cI = runInterp(bin, proj, "TcoP4.catch_rec", [{ k: "Int", v: String(n) }]);
        assertInterpMatchesJs(check, `tco/catch_rec(${n})`, cI, cJs);
      }

      console.log(`  [§5] Self-tail-recursion lowering (n=50_000 + lambda/catch safety): OK`);
    }

    // =========================================================================
    // §6 Automated V8 `--trace-deopt` Audit (Node only)
    // =========================================================================
    if (runtimeFlag === "node") {
      const tmp = mkTmp("taut_p4_s6_");
      for (const [sub, src] of [
        ["ledger", ledgerSrc],
        ["inventory", inventorySrc],
        ["invoice", invoiceSrc],
      ] as const) {
        const outDir = join(tmp, sub);
        const r = runBin(bin, ["build", "--js", "--verified", "--opt", "--stdin", "--out", outDir], src);
        check(r.status === 0, `deopt audit build ${sub} failed: ${r.stderr}\n${r.stdout}`);
      }

      const auditDriver = join(tmp, "deopt_audit.mjs");
      writeFileSync(
        auditDriver,
        `
import { pathToFileURL } from "node:url";
const root = ${JSON.stringify(tmp)};
const ledger = await import(pathToFileURL(root + "/ledger/Billing.Ledger.mjs").href);
const inv = await import(pathToFileURL(root + "/inventory/Inventory.Reserve.mjs").href);
const invoice = await import(pathToFileURL(root + "/invoice/Billing.Invoice.mjs").href);

const POOL = 64;
const fromPool = Array.from({ length: POOL }, (_, i) => ({ id: "f-" + i, balance: (10000 + i * 17) + ".00", frozen: false }));
const toPool = Array.from({ length: POOL }, (_, i) => ({ id: "t-" + i, balance: (500 + i * 11) + ".00", frozen: false }));
const amtPool = Array.from({ length: POOL }, (_, i) => (100 + i) + "." + String((i * 13) % 100).padStart(2, "0"));
const stockPool = Array.from({ length: POOL }, (_, i) => ({ available: 500000 + i * 1000, reserved: 1000 + i * 7, version: 40 + i }));
const qtyPool = Array.from({ length: POOL }, (_, i) => (i % 10) + 1);
const invPool = Array.from({ length: 4 }, (_, p) => Array.from({ length: 50 }, (_, i) => ({
  sku: "SKU-" + p + "-" + i,
  unit_price: (10 + ((i + p * 3) % 40)) + "." + String((i * 17 + p) % 100).padStart(2, "0"),
  qty: ((i + p) % 5) + 1,
})));
const taxPool = ["0.0825", "0.0750", "0.0900", "0.0625"];

function hot(iters) {
  let s = 0;
  for (let i = 0; i < iters; i++) {
    const k = i & 63;
    const r1 = ledger.transfer(fromPool[k], toPool[k], amtPool[k]);
    const r2 = inv.reserve(stockPool[k], stockPool[k].version, qtyPool[k]);
    if ((i & 7) === 0) {
      const r3 = invoice.compute_totals(invPool[i & 3], taxPool[i & 3]);
      if (r3.ok) s ^= 4;
    }
    if (r1.ok) s ^= 1;
    if (r2.ok) s ^= 2;
  }
  return s;
}

const w = hot(100000);
console.log("=== STEADY_STATE_START ===");
const s = hot(100000);
console.log("=== STEADY_STATE_END ===", w ^ s);
`,
        "utf8",
      );

      const dr = spawnSync(process.execPath, ["--trace-deopt", auditDriver], {
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        timeout: 60_000,
      });
      check(dr.status === 0, `node --trace-deopt audit failed: ${dr.stderr}`);
      const combined = `${dr.stdout}\n${dr.stderr}`;
      const markerIdx = combined.indexOf("=== STEADY_STATE_START ===");
      check(markerIdx >= 0, `missing STEADY_STATE_START marker in trace-deopt output`);
      const steadyLog = combined.slice(markerIdx);
      const hotTargetRe = /(_fn\$\$|_in\$|_d53|_fmtDec53|\btransfer\b|\breserve\b|\bcompute_totals\b)/;
      const deoptRe = /\[bailout|\[deoptimizing/i;
      const badLines = steadyLog
        .split("\n")
        .filter((line) => deoptRe.test(line) && hotTargetRe.test(line));
      check(
        badLines.length === 0,
        `V8 steady-state deopts detected in emitted code:\n${badLines.slice(0, 10).join("\n")}`,
      );
      console.log(`  [§6] V8 --trace-deopt steady-state audit (ledger, inventory, invoice): 0 deopts OK`);
    } else {
      console.log(`  [§6] V8 --trace-deopt audit: skipped (running on ${runtimeFlag})`);
    }

    // =========================================================================
    // §7 Commit 144 External-Audit Regressions (All 7 Blockers)
    // =========================================================================
    {
      const tmp = mkTmp("taut_p4_s7_");

      // 7.1 Opus #1: L3 `view` calling L3 `dv` (requires b != 0) & L1 `view` calling L3 `fn`
      //     MUST exclude those callees (and transitive callees) from `erased-proved`!
      const vProj = join(tmp, "v_taint");
      writeProjFile(
        vProj,
        "src/Vt/Tgt.tt",
        `module Vt.Tgt
level L3
realm shared

pub type Msg = | Ping

pub export fn dv(a: Int, b: Int) -> Int
  requires b != 0 && a >= 0 && a <= 100 && b >= -10 && b <= 10
= a / b

pub export fn from_l1_view(a: Int) -> Int
  requires a >= 0 && a <= 100
= a + 1

pub export fn pure_untouched(a: Int) -> Int
  requires a >= 0 && a <= 100
= a + 2

pub view sv(a: Int) -> View(Msg) content { Flow } = {
  div() {
    if dv(a: a, b: 0) > 3 { "bigger" } else { "smaller" }
  }
}
`,
      );
      writeProjFile(
        vProj,
        "src/Vt/LowView.tt",
        `module Vt.LowView
level L1
realm shared

import Vt.Tgt

pub type LMsg = | Go

pub view lv(a: Int) -> View(LMsg) content { Flow } = {
  div() {
    if Vt.Tgt.from_l1_view(a: a) > 5 { "hi" } else { "lo" }
  }
}
`,
      );
      const vOut = join(tmp, "v_taint_out");
      const vDefOut = join(tmp, "v_taint_def");
      const vRes = runBin(bin, ["build", "--js", "--verified", "--opt", vProj, "--out", vOut]);
      check(vRes.status === 0, `§7.1 view-taint --verified --opt failed: ${vRes.stderr}\n${vRes.stdout}`);
      check(runBin(bin, ["build", "--js", vProj, "--out", vDefOut]).status === 0, `§7.1 default build failed`);
      const vtInt = readFileSync(join(vOut, "_internal/Vt.Tgt.mjs"), "utf8");
      const vtErased = parseErasedList(vtInt) ?? [];
      check(vtErased.includes("Vt.Tgt.pure_untouched"), `§7.1 pure_untouched should be erased: ${JSON.stringify(vtErased)}`);
      check(!vtErased.includes("Vt.Tgt.dv"), `§7.1 dv (called from L3 view) MUST NOT be erased: ${JSON.stringify(vtErased)}`);
      check(!vtErased.includes("Vt.Tgt.from_l1_view"), `§7.1 from_l1_view (called from L1 view) MUST NOT be erased: ${JSON.stringify(vtErased)}`);
      const dvBody = sliceFnBody(vtInt, "function _fn$Vt_DTgt$dv$raw");
      check(dvBody.includes("_i53Div("), `§7.1 dv body must keep checked _i53Div(`);
      const vtModDef = await importFresh(join(vDefOut, "Vt.Tgt.mjs"));
      const vtModOpt = await importFresh(join(vOut, "Vt.Tgt.mjs"));
      assertJsEquiv(check, "§7.1 dv(10, 0) def==vopt", callJsSafely(vtModDef.dv, [10, 0]), callJsSafely(vtModOpt.dv, [10, 0]));
      const vtIntMod = await importFresh(join(vOut, "_internal/Vt.Tgt.mjs"));
      const dvRawRes = callJsSafely(vtIntMod._fn$Vt_DTgt$dv$raw, [10, 0]);
      check(!dvRawRes.ok && isTrapCompat(dvRawRes.kind, "DivisionByZero"), `§7.1 raw dv(10, 0) must still trap DivByZero, got ${JSON.stringify(dvRawRes)}`);

      // 7.2 Opus #2: `.await` in `Array.map` source must NOT emit unparseable JS inside non-async IIFE
      const awProj = join(tmp, "aw_src");
      writeProjFile(
        awProj,
        "src/Aw144.tt",
        `module Aw144
level L1
realm shared

import Core.Array

pub fn src(n: Int) -> Array(Int) uses { Async } = [n]

pub export fn run_map(n: Int) -> Array(Int) uses { Async } =
  Array.map(src(n: n).await, fn(x) => x + 1)
`,
      );
      const awDefOut = join(tmp, "aw_def");
      const awOptOut = join(tmp, "aw_opt");
      check(runBin(bin, ["build", "--js", awProj, "--out", awDefOut]).status === 0, `§7.2 aw default build failed`);
      check(runBin(bin, ["build", "--js", "--opt", awProj, "--out", awOptOut]).status === 0, `§7.2 aw --opt build failed`);
      const awDefMod = await importFresh(join(awDefOut, "Aw144.mjs"));
      const awOptMod = await importFresh(join(awOptOut, "Aw144.mjs"));
      const awDefVal = await awDefMod.run_map(1);
      const awOptVal = await awOptMod.run_map(1);
      check(
        awDefVal.ok === true && awOptVal.ok === true && JSON.stringify(awOptVal.value) === JSON.stringify([2]) && JSON.stringify(awDefVal.value) === JSON.stringify(awOptVal.value),
        `§7.2 aw run_map(1) mismatch: def=${JSON.stringify(awDefVal)} opt=${JSON.stringify(awOptVal)}`,
      );

      // 7.3 Opus #3 + Astra #1: shadowed user `My.Array.len` MUST bypass fast `requires` guard
      const shProj = join(tmp, "shadow_arr");
      writeProjFile(
        shProj,
        "src/My/Array.tt",
        `module My.Array
level L1
realm shared

pub fn len(xs: Array(Int)) -> Int = 0
`,
      );
      writeProjFile(
        shProj,
        "src/ShG.tt",
        `module ShG
level L1
realm shared

import My.Array

pub export fn sh(ys: Array(Int)) -> Int
  requires Array.len(xs: ys) > 0
= 1

pub export fn sh0(ys: Array(Int)) -> Int
  requires Array.len(xs: ys) == 0
= 1
`,
      );
      const shDefOut = join(tmp, "sh_def");
      const shOptOut = join(tmp, "sh_opt");
      const shDefRes = runBin(bin, ["build", "--js", shProj, "--out", shDefOut]);
      const shOptRes = runBin(bin, ["build", "--js", "--opt", shProj, "--out", shOptOut]);
      check(shDefRes.status === 0, `§7.3 shadow default failed: ${shDefRes.stderr}\n${shDefRes.stdout}`);
      check(shOptRes.status === 0, `§7.3 shadow --opt failed: ${shOptRes.stderr}\n${shOptRes.stdout}`);
      const shDefMod = await importFresh(join(shDefOut, "ShG.mjs"));
      const shOptMod = await importFresh(join(shOptOut, "ShG.mjs"));
      const sh1D = callJsSafely(shDefMod.sh, [[1]]);
      const sh1O = callJsSafely(shOptMod.sh, [[1]]);
      check(!sh1D.ok && !sh1O.ok, `§7.3 sh([1]) must reject PreconditionViolation via My.Array.len==0`);
      assertJsEquiv(check, "§7.3 sh([1]) def==opt", sh1D, sh1O);
      const sh0D = callJsSafely(shDefMod.sh0, [[1]]);
      const sh0O = callJsSafely(shOptMod.sh0, [[1]]);
      check(sh0D.ok && sh0O.ok && (sh0O as any).value === 1, `§7.3 sh0([1]) must return 1 via My.Array.len==0`);
      assertJsEquiv(check, "§7.3 sh0([1]) def==opt", sh0D, sh0O);

      // 7.4 Opus #4 + Neon #1 + Astra #2: annotated `Array` HOF callbacks keep Domain/Opaque/Struct checks
      const cbProj = join(tmp, "cb_narrow");
      writeProjFile(
        cbProj,
        "src/Cb144.tt",
        `module Cb144
level L1
realm shared

import Core.Array
import Core.Text

pub domain Pos = Int in 1..=100
pub opaque type NonEmpty = Text
  invariant !Text.is_empty(self)

pub export fn single_map_dom(xs: Array(Pos)) -> Array(Pos) =
  Array.map(xs, fn(x: Pos) -> Pos => x - 1)

pub export fn map_tuple_dom(xs: Array(Pos)) -> Array((Pos, Int)) =
  Array.map(xs, fn(x: Pos) -> (Pos, Int) => (x - 1, 0))

pub export fn fused_dom_all(xs: Array(Pos)) -> Bool =
  xs |> Array.map(fn(x) => x - 1) |> Array.all(fn(y: Pos) => false)

pub export fn fused_rec_dom_all(xs: Array(Pos)) -> Bool =
  xs |> Array.map(fn(x) => { v: x - 1 }) |> Array.all(fn(r: { v: Pos }) => false)

pub export fn single_map_opaque(xs: Array(Text)) -> Array(NonEmpty) =
  Array.map(xs, fn(s: Text) -> NonEmpty => s)

pub export fn fused_opaque_all(xs: Array(Text)) -> Bool =
  xs |> Array.map(fn(s) => s) |> Array.all(fn(ne: NonEmpty) => false)

pub export fn fused_fold_mid_trap(xs: Array(Pos)) -> Int =
  xs |> Array.map(fn(x) => x * 2) |> Array.count_by(fn(y: Pos) => y > 3)
`,
      );
      const cbDefOut = join(tmp, "cb_def");
      const cbOptOut = join(tmp, "cb_opt");
      const cbDefRes = runBin(bin, ["build", "--js", cbProj, "--out", cbDefOut]);
      const cbOptRes = runBin(bin, ["build", "--js", "--opt", cbProj, "--out", cbOptOut]);
      check(cbDefRes.status === 0, `§7.4 cb default failed: ${cbDefRes.stderr}\n${cbDefRes.stdout}`);
      check(cbOptRes.status === 0, `§7.4 cb --opt failed: ${cbOptRes.stderr}\n${cbOptRes.stdout}`);
      const cbDef = await importFresh(join(cbDefOut, "Cb144.mjs"));
      const cbOpt = await importFresh(join(cbOptOut, "Cb144.mjs"));
      for (const [fnName, arg] of [
        ["single_map_dom", [1]],
        ["map_tuple_dom", [1]],
        ["fused_dom_all", [1, 10]],
        ["fused_rec_dom_all", [1, 10]],
        ["single_map_opaque", [""]],
        ["fused_opaque_all", ["", "ok"]],
        ["fused_fold_mid_trap", [60]],
      ] as const) {
        const rd = callJsSafely(cbDef[fnName]!, [arg]);
        const ro = callJsSafely(cbOpt[fnName]!, [arg]);
        check(!rd.ok && !ro.ok, `§7.4 ${fnName}(${JSON.stringify(arg)}) must trap on def & opt (got def=${JSON.stringify(rd)} opt=${JSON.stringify(ro)})`);
        assertJsEquiv(check, `§7.4 ${fnName} def==opt`, rd, ro);
      }
      // Short-circuit parity: element 0 valid (`9`), element 1 invalid (`0`) -> def & opt both return false
      assertJsEquiv(check, "§7.4 fused_dom_all([10, 1]) short-circuit parity", callJsSafely(cbDef.fused_dom_all, [[10, 1]]), callJsSafely(cbOpt.fused_dom_all, [[10, 1]]));
      // Confirm none of the narrowing-check callbacks fused under `--opt`
      const cbOptInt = readFileSync(join(cbOptOut, "_internal/Cb144.mjs"), "utf8");
      for (const fnName of ["single_map_dom", "map_tuple_dom", "fused_dom_all", "fused_rec_dom_all", "single_map_opaque", "fused_opaque_all", "fused_fold_mid_trap"]) {
        check(!sliceFnBody(cbOptInt, `function _fn$Cb144$${fnName}$raw`).includes("/* taut-fused */"), `§7.4 ${fnName} must NOT fuse`);
      }

      // 7.5 Opus #5 + Neon #3: `fold` `init` pending `?` MUST NOT run before source `cur` trap
      const foProj = join(tmp, "fold_ord");
      writeProjFile(
        foProj,
        "src/Fo144.tt",
        `module Fo144
level L1
realm shared

import Core.Array

pub error Boom = | Bad
pub domain Small = Int in 0..=100
pub struct Box { v: Small }

pub fn may_fail() -> Int fails Boom = fail Boom.Bad

pub export fn idx_before_init(xss: Array(Array(Box))) -> Int fails Boom =
  xss[99] |> Array.map(fn(b) => b.v) |> Array.fold(init: may_fail()?, step: fn(acc, y) => acc)

pub export fn div_before_init(n: Int) -> Int fails Boom =
  [10 / n] |> Array.fold(init: may_fail()?, step: fn(acc, y) => acc)
`,
      );
      const foDefOut = join(tmp, "fo_def");
      const foOptOut = join(tmp, "fo_opt");
      const foDefRes = runBin(bin, ["build", "--js", foProj, "--out", foDefOut]);
      const foOptRes = runBin(bin, ["build", "--js", "--opt", foProj, "--out", foOptOut]);
      check(foDefRes.status === 0, `§7.5 fo default failed: ${foDefRes.stderr}\n${foDefRes.stdout}`);
      check(foOptRes.status === 0, `§7.5 fo --opt failed: ${foOptRes.stderr}\n${foOptRes.stdout}`);
      const foDef = await importFresh(join(foDefOut, "Fo144.mjs"));
      const foOpt = await importFresh(join(foOptOut, "Fo144.mjs"));
      const f1d = callJsSafely(foDef.idx_before_init, [[]]);
      const f1o = callJsSafely(foOpt.idx_before_init, [[]]);
      check(!f1o.ok && isTrapCompat(f1o.kind, "IndexOutOfBounds"), `§7.5 idx_before_init must trap IndexOutOfBounds before may_fail(), got ${JSON.stringify(f1o)}`);
      assertJsEquiv(check, "§7.5 idx_before_init def==opt", f1d, f1o);
      const f2d = callJsSafely(foDef.div_before_init, [0]);
      const f2o = callJsSafely(foOpt.div_before_init, [0]);
      check(!f2o.ok && isTrapCompat(f2o.kind, "DivisionByZero"), `§7.5 div_before_init must trap DivisionByZero before may_fail(), got ${JSON.stringify(f2o)}`);
      assertJsEquiv(check, "§7.5 div_before_init def==opt", f2d, f2o);

      // 7.6 Neon #2a/#2b: `resolve_callee_qns` same-leaf-segment & unimported top-level collision
      const colProj = join(tmp, "col_qns");
      writeProjFile(
        colProj,
        "src/C/B.tt",
        `module C.B
level L1
realm shared

pub fn l1_add(x: Int) -> Int
  requires x >= 0 && x <= 100
= x + 1
`,
      );
      writeProjFile(
        colProj,
        "src/A/B.tt",
        `module A.B
level L3
realm shared

import C.B

pub export fn call_cb(x: Int) -> Int
  requires x >= 0 && x <= 100
= B.l1_add(x: x) + 1

pub export fn ab_pure(x: Int) -> Int
  requires x >= 0 && x <= 100
= x + 2
`,
      );
      writeProjFile(
        colProj,
        "src/Util.tt",
        `module Util
level L3
realm shared

pub fn bump(x: Int) -> Int
  requires x >= 0 && x <= 100
= x + 10
`,
      );
      writeProjFile(
        colProj,
        "src/Low/Util.tt",
        `module Low.Util
level L1
realm shared

pub fn bump(x: Int) -> Int
  requires x >= 0 && x <= 100
= x + 1
`,
      );
      writeProjFile(
        colProj,
        "src/Caller.tt",
        `module Caller
level L3
realm shared

import Low.Util

pub export fn call_low(x: Int) -> Int
  requires x >= 0 && x <= 100
= Util.bump(x: x) + 1

pub export fn caller_pure(x: Int) -> Int
  requires x >= 0 && x <= 100
= x + 3
`,
      );
      const colOut = join(tmp, "col_out");
      const colRes = runBin(bin, ["build", "--js", "--verified", "--opt", colProj, "--out", colOut]);
      check(colRes.status === 0, `§7.6 col --verified --opt failed: ${colRes.stderr}\n${colRes.stdout}`);
      const abInt = readFileSync(join(colOut, "_internal/A.B.mjs"), "utf8");
      const abErased = parseErasedList(abInt) ?? [];
      check(abErased.includes("A.B.ab_pure"), `§7.6 ab_pure should be erased: ${JSON.stringify(abErased)}`);
      check(!abErased.includes("A.B.call_cb"), `§7.6 A.B.call_cb (same-leaf C.B L1) MUST NOT be erased: ${JSON.stringify(abErased)}`);
      check(sliceFnBody(abInt, "function _fn$A_DB$call_cb$raw").includes("_i53Add("), `§7.6 A.B.call_cb must keep _i53Add(`);

      const clInt = readFileSync(join(colOut, "_internal/Caller.mjs"), "utf8");
      const clErased = parseErasedList(clInt) ?? [];
      check(clErased.includes("Caller.caller_pure"), `§7.6 caller_pure should be erased: ${JSON.stringify(clErased)}`);
      check(!clErased.includes("Caller.call_low"), `§7.6 Caller.call_low (unimported Util collision) MUST NOT be erased: ${JSON.stringify(clErased)}`);
      check(sliceFnBody(clInt, "function _fn$Caller$call_low$raw").includes("_i53Add("), `§7.6 Caller.call_low must keep _i53Add(`);

      // 7.7 Neon #4: warm FP7 cache preserves `erased_proved_fns` & erased JS with cache_hits >= 1
      const wProj = join(tmp, "warm_fp7");
      writeProjFile(
        wProj,
        "src/Warm3.tt",
        `module Warm3
level L3
realm shared

pub export fn add_ok(a: Int, b: Int) -> Int
  requires a >= 0 && a <= 1000 && b >= 0 && b <= 1000
= a + b
`,
      );
      const cA = join(tmp, "cA");
      const oA = join(tmp, "oA");
      for (const runIdx of [1, 2, 3]) {
        const wr = runBin(bin, ["build", "--js", "--verified", "--opt", "--cache-dir", cA, "--json", wProj, "--out", oA]);
        check(wr.status === 0, `§7.7a run ${runIdx} failed: ${wr.stderr}\n${wr.stdout}`);
        const wj = JSON.parse(wr.stdout.trim()) as { erased_proved_fns: string[]; cache_hits: number; recompiled_modules: string[] };
        check(
          wj.erased_proved_fns.includes("Warm3.add_ok"),
          `§7.7a run ${runIdx} dropped erased_proved_fns: ${wr.stdout}`,
        );
        if (runIdx >= 2) {
          check(
            wj.cache_hits >= 1 && wj.recompiled_modules.length === 0,
            `§7.7a run ${runIdx} expected warm cache hit with 0 recompiles, got: ${wr.stdout}`,
          );
        }
        const wijs = readFileSync(join(oA, "_internal/Warm3.mjs"), "utf8");
        check(wijs.includes("mode=verified-opt erased-proved=[Warm3.add_ok]"), `§7.7a run ${runIdx} missing erased header`);
        check(!wijs.includes("_i53Add("), `§7.7a run ${runIdx} unexpectedly reverted to _i53Add(`);
      }

      const cB = join(tmp, "cB");
      const oB = join(tmp, "oB");
      const vrB = runBin(bin, ["verify", "--cache-dir", cB, "--json", wProj]);
      check(vrB.status === 0, `§7.7b verify failed: ${vrB.stderr}\n${vrB.stdout}`);
      const brB = runBin(bin, ["build", "--js", "--verified", "--opt", "--cache-dir", cB, "--json", wProj, "--out", oB]);
      check(brB.status === 0, `§7.7b build after verify failed: ${brB.stderr}\n${brB.stdout}`);
      const bjB = JSON.parse(brB.stdout.trim()) as { erased_proved_fns: string[] };
      check(bjB.erased_proved_fns.includes("Warm3.add_ok"), `§7.7b first build after verify dropped erased_proved_fns: ${brB.stdout}`);
      const bijs = readFileSync(join(oB, "_internal/Warm3.mjs"), "utf8");
      check(bijs.includes("mode=verified-opt erased-proved=[Warm3.add_ok]") && !bijs.includes("_i53Add("), `§7.7b first build after verify must emit erased JS`);

      // 7.8 Astra #1: TopDecl.Let function alias / chained alias / container ref called from `view`
      const alProj = join(tmp, "fn_alias");
      writeProjFile(
        alProj,
        "src/Alias145.tt",
        `module Alias145
level L3
realm shared

pub domain Pos = Int in 1..=100
pub type Msg = | Ping

pub export fn positive(n: Pos) -> Bool = n > 0
pub export fn positive_chain(n: Pos) -> Bool = n > 0
pub export fn positive_arr(n: Pos) -> Bool = n > 0
pub export fn pure_ok(n: Int) -> Int
  requires n >= 0 && n <= 10
= n + 1

let alias = positive
let a1 = positive_chain
let a2 = a1
let fns = [positive_arr]

pub view v() -> View(Msg) content { Flow } = {
  let x: Pos = 1
  let _k = alias(x - 1)
  div() { "ok" }
}

pub view v_chain() -> View(Msg) content { Flow } = {
  let x: Pos = 1
  let _k = a2(x - 1)
  div() { "ok" }
}
`,
      );
      const alDefOut = join(tmp, "al_def");
      const alOptOut = join(tmp, "al_opt");
      const alCache = join(tmp, "al_cache");
      const alDefRes = runBin(bin, ["build", "--js", alProj, "--out", alDefOut]);
      check(alDefRes.status === 0, `§7.8 alias default failed: ${alDefRes.stderr}\n${alDefRes.stdout}`);
      for (const runIdx of [1, 2, 3]) {
        const ar = runBin(bin, ["build", "--js", "--verified", "--opt", "--cache-dir", alCache, "--json", alProj, "--out", alOptOut]);
        check(ar.status === 0, `§7.8 alias run ${runIdx} failed: ${ar.stderr}\n${ar.stdout}`);
        const aj = JSON.parse(ar.stdout.trim()) as { erased_proved_fns: string[] };
        check(aj.erased_proved_fns.includes("Alias145.pure_ok"), `§7.8 run ${runIdx} pure_ok should be erased: ${ar.stdout}`);
        check(!aj.erased_proved_fns.includes("Alias145.positive"), `§7.8 run ${runIdx} positive (aliased into view) MUST NOT be erased: ${ar.stdout}`);
        check(!aj.erased_proved_fns.includes("Alias145.positive_chain"), `§7.8 run ${runIdx} positive_chain (chained alias) MUST NOT be erased: ${ar.stdout}`);
        check(!aj.erased_proved_fns.includes("Alias145.positive_arr"), `§7.8 run ${runIdx} positive_arr (array first-class ref) MUST NOT be erased: ${ar.stdout}`);
      }
      const alDefMod = await importFresh(join(alDefOut, "Alias145.mjs"));
      const alOptMod = await importFresh(join(alOptOut, "Alias145.mjs"));
      const vDef = callJsSafely(alDefMod.v, []);
      const vOpt = callJsSafely(alOptMod.v, []);
      check(!vDef.ok && !vOpt.ok, `§7.8 v() must trap on default & --verified --opt (got def=${JSON.stringify(vDef)} opt=${JSON.stringify(vOpt)})`);
      assertJsEquiv(check, "§7.8 v() def==vopt", vDef, vOpt);
      const vcDef = callJsSafely(alDefMod.v_chain, []);
      const vcOpt = callJsSafely(alOptMod.v_chain, []);
      check(!vcDef.ok && !vcOpt.ok, `§7.8 v_chain() must trap on default & --verified --opt`);
      assertJsEquiv(check, "§7.8 v_chain() def==vopt", vcDef, vcOpt);

      // 7.9 Opus #1 + Astra #2 + Neon #2: piped / nested / `invariant` `Array.fold` `.await`
      const faProj = join(tmp, "fold_await");
      writeProjFile(
        faProj,
        "src/FoldAwait145.tt",
        `module FoldAwait145
level L1
realm shared

import Core.Array

pub fn src(n: Int) -> Array(Int) uses { Async } = [n, n + 1]
pub fn load_init(n: Int) -> Int uses { Async } = n + 10

pub export fn pipe_init_await(n: Int) -> Int uses { Async } =
  [1, 2] |> Array.fold(init: load_init(n: n).await, step: fn(acc, x) => acc + x)

pub export fn pipe_src_await(n: Int) -> Int uses { Async } =
  src(n: n).await |> Array.fold(init: 0, step: fn(acc, x) => acc + x)

pub export fn expr_src_await(n: Int) -> Int uses { Async } =
  1 + Array.fold(src(n: n).await, init: 0, step: fn(acc, x) => acc + x)

pub export fn pipe_map_fold_await(n: Int) -> Int uses { Async } =
  src(n: n).await |> Array.map(fn(x) => x * 2) |> Array.fold(init: load_init(n: n).await, step: fn(acc, x) => acc + x)

pub export fn inv_fold_await(n: Int) -> Int uses { Async } =
  1 + Array.fold([1, 2, 3], init: load_init(n: n).await, invariant (i, a) => i >= 0, step: fn(acc, x) => acc + x)
`,
      );
      const faDefOut = join(tmp, "fa_def");
      const faOptOut = join(tmp, "fa_opt");
      const faSpecOut = join(tmp, "fa_spec");
      check(runBin(bin, ["build", "--js", faProj, "--out", faDefOut]).status === 0, `§7.9 default failed`);
      check(runBin(bin, ["build", "--js", "--opt", faProj, "--out", faOptOut]).status === 0, `§7.9 --opt failed`);
      check(runBin(bin, ["build", "--js", "--runtime-check-specs", faProj, "--out", faSpecOut]).status === 0, `§7.9 --runtime-check-specs failed`);
      const faDef = await importFresh(join(faDefOut, "FoldAwait145.mjs"));
      const faOpt = await importFresh(join(faOptOut, "FoldAwait145.mjs"));
      const faSpec = await importFresh(join(faSpecOut, "FoldAwait145.mjs"));
      for (const [fnName, expected] of [
        ["pipe_init_await", 18],   // (5 + 10) + 1 + 2 = 18
        ["pipe_src_await", 11],    // 5 + 6 = 11
        ["expr_src_await", 12],    // 1 + 5 + 6 = 12
        ["pipe_map_fold_await", 37], // (5 + 10) + 10 + 12 = 37
        ["inv_fold_await", 22],    // 1 + (5 + 10) + 1 + 2 + 3 = 22
      ] as const) {
        const rd = await faDef[fnName]!(5);
        const ro = await faOpt[fnName]!(5);
        const rs = await faSpec[fnName]!(5);
        check(rd.ok && rd.value === expected, `§7.9 ${fnName}(5) default mismatch: ${JSON.stringify(rd)}`);
        check(ro.ok && ro.value === expected, `§7.9 ${fnName}(5) --opt mismatch: ${JSON.stringify(ro)}`);
        check(rs.ok && rs.value === expected, `§7.9 ${fnName}(5) --runtime-check-specs mismatch: ${JSON.stringify(rs)}`);
      }

      // 7.10 Neon #1: unannotated fused `Array.fold` `Domain`/`Opaque`/`Tuple`/`Record` accumulators
      const ffProj = join(tmp, "fold_unann");
      writeProjFile(
        ffProj,
        "src/FoldUnann145.tt",
        `module FoldUnann145
level L1
realm shared

import Core.Array
import Core.Text

pub domain Pos = Int in 1..=100
pub opaque type NonEmpty = Text
  invariant !Text.is_empty(self)
pub struct Box { v: Pos }
pub struct StrBox { s: Text }

pub export fn fused_fold_unann_bad_init(xs: Array(Box), seed: Pos) -> Pos =
  xs |> Array.map(fn(b) => b.v) |> Array.fold(init: seed - 1, step: fn(acc, y) => y)

pub export fn fused_fold_unann_mid_viol(xs: Array(Box), seed: Pos) -> Pos =
  xs |> Array.map(fn(b) => b.v) |> Array.fold(init: seed, step: fn(acc, y) => acc - y)

pub export fn fused_fold_opaque_bad_init(xs: Array(StrBox)) -> NonEmpty =
  xs |> Array.map(fn(b) => b.s) |> Array.fold(init: "", step: fn(acc, y) => y)

pub export fn fused_fold_opaque_mid_viol(xs: Array(StrBox)) -> NonEmpty =
  xs |> Array.map(fn(b) => b.s) |> Array.fold(init: "ok", step: fn(acc, y) => y)

pub export fn fused_fold_tup_bad_init(xs: Array(Box), seed: Pos) -> (Pos, Int) =
  xs |> Array.map(fn(b) => b.v) |> Array.fold(init: (seed - 1, 0), step: fn(acc, y) => (y, 0))

pub export fn fused_fold_rec_bad_init(xs: Array(Box), seed: Pos) -> { v: Pos } =
  xs |> Array.map(fn(b) => b.v) |> Array.fold(init: { v: seed - 1 }, step: fn(acc, y) => { v: y })
`,
      );
      const ffDefOut = join(tmp, "ff_def");
      const ffOptOut = join(tmp, "ff_opt");
      const ffDefRes = runBin(bin, ["build", "--js", ffProj, "--out", ffDefOut]);
      const ffOptRes = runBin(bin, ["build", "--js", "--opt", ffProj, "--out", ffOptOut]);
      check(ffDefRes.status === 0, `§7.10 default failed: ${ffDefRes.stderr}\n${ffDefRes.stdout}`);
      check(ffOptRes.status === 0, `§7.10 --opt failed: ${ffOptRes.stderr}\n${ffOptRes.stdout}`);
      const ffOptInt = readFileSync(join(ffOptOut, "_internal/FoldUnann145.mjs"), "utf8");
      const ffDef = await importFresh(join(ffDefOut, "FoldUnann145.mjs"));
      const ffOpt = await importFresh(join(ffOptOut, "FoldUnann145.mjs"));
      for (const [fnName, args] of [
        ["fused_fold_unann_bad_init", [[{ v: 5 }], 1]],
        ["fused_fold_unann_mid_viol", [[{ v: 5 }], 5]],
        ["fused_fold_opaque_bad_init", [[{ s: "hi" }]]],
        ["fused_fold_opaque_mid_viol", [[{ s: "" }]]],
        ["fused_fold_tup_bad_init", [[{ v: 5 }], 1]],
        ["fused_fold_rec_bad_init", [[{ v: 5 }], 1]],
      ] as const) {
        check(!sliceFnBody(ffOptInt, `function _fn$FoldUnann145$${fnName}$raw`).includes("/* taut-fused */"), `§7.10 ${fnName} must NOT fuse`);
        const rd = callJsSafely(ffDef[fnName]!, [...args]);
        const ro = callJsSafely(ffOpt[fnName]!, [...args]);
        check(!rd.ok && !ro.ok, `§7.10 ${fnName} must trap on def & --opt (got def=${JSON.stringify(rd)} opt=${JSON.stringify(ro)})`);
        assertJsEquiv(check, `§7.10 ${fnName} def==opt`, rd, ro);
      }

      console.log(`  [§7] Commit 144/145 external-audit regressions (10/10 blockers): OK`);
    }

    const z3Left = countZombieZ3();
    check(z3Left === 0, `lingering zombie z3 processes: ${z3Left}`);
    console.log(`PASS diff_phase4 (${runtimeFlag}): ${checks}/${checks} checks, zombieZ3=${z3Left}`);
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
