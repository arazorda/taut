/**
 * Taut Phase 1 — Hostile-JS Dual-Entry Facade, Strict `.d.ts`, & VLQ v3 Sourcemap Suite
 * (`diff_js_boundary.ts`)
 *
 * Cross-runtime safe on BOTH Bun 1.4.5 (JSC) and Node v26.15.1 (V8).
 *
 * Compiles Taut programs via native Blood `tautc build --js --out <dir>`, dynamically
 * imports the emitted `<Mod>.mjs` public facades, and verifies:
 *   1. Structural invariants: zero `Object.create(null)`, zero `new Array(`,
 *      zero `any` and zero `$raw` in `.d.ts`, `//# sourceMappingURL`, byte-identical
 *      determinism across repeated builds (`.mjs`, `.d.ts`, `.mjs.map`).
 *   2. Strict TypeScript `.d.ts` verification via `tsc --noEmit --strict` including
 *      nominal brand separation (`Usd` not assignable to `TaxRate`).
 *   3. Real VLQ v3 sourcemap validation (version 3, fields, Base64-VLQ decoding,
 *      in-bounds source/line/col/name references).
 *   4. Differential facade equivalence vs frozen Phase 0A Reference Interpreter
 *      across all 3 flagship cores (`Billing.Ledger`, `Inventory.Reserve`,
 *      `Billing.Invoice` incl. HalfEven ties & 500-item `> 2^53-1`).
 *   5. All hostile JS boundary attacks:
 *      - Mutating Proxy getters / single-read TOCTOU / revoked Proxy / throwing Proxy
 *      - `__proto__` pollution & inherited `Object.prototype` fields
 *      - Sparse arrays (`new Array(1)`, holey literals)
 *      - Lone UTF-16 surrogates, boxed `new String`, Proxy `.isWellFormed` trap
 *      - `JSON.parse("9007199254740991.4")`, non-canonical decimals, 1M-char DoS
 *      - 30-level binary DAG (`250_000` node cap) & 35-level depth cap
 *      - Copy-on-egress & deep-frozen snapshot immutability + frozen proto (`constructor: undefined`)
 *      - Unconditional `then` mangling & `Object.prototype.then` hijack defense
 *      - `Secret(a)` redaction in `DecodeError` & egress
 *      - `-0` canonicalization, `NaN`/`Infinity`, `2^24` string cap, `32 MiB` byte cap
 *   6. Astra Phase 0D hoisted `Array.len(items) <= 500` pre-traversal guard:
 *      501-element array with throwing getter at `[0]` fails with
 *      `PreconditionViolation` and **`getterCalls === 0`**.
 *   7. Freeze regressions: 100k linked list iterative egress, injective `tyKey` (B1),
 *      R1 whole-`self` invariant, R2 whole-param `requires`, N3 exact `BigInt` contracts,
 *      M6 ADT `tag` field, M7 reserved `delete` export, N5 `constructor` fields.
 *
 * Usage:
 *   bun run compiler/tests/diff_js_boundary.ts <path-to-tautc> [--filter <substr>]
 *   node compiler/tests/diff_js_boundary.ts <path-to-tautc> [--filter <substr>]
 */

import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  type OutcomeValue,
  type TautValue,
  runModuleFn,
  vArray,
  vBool,
  vDomain,
  vInt,
  vOpaque,
  vStruct,
  vText,
} from "../../phase0/0a-kernel/src/interpreter.ts";
import { formatDecimal53 } from "../../phase0/0a-kernel/src/numerics.ts";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { typecheckModule } from "../../phase0/0a-kernel/src/typecheck.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "phase0/0b-verify/cores");

// =============================================================================
// Minimal Assertion Helper (cross-runtime Bun + Node v26)
// =============================================================================

function fail(msg: string): never {
  throw new Error(msg);
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) fail(msg);
}

function assertEq<T>(actual: T, expected: T, label: string): void {
  if (!Object.is(actual, expected)) {
    fail(`${label}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

function assertDeepEq(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) {
    fail(`${label}:\n  expected: ${b}\n  actual  : ${a}`);
  }
}

// =============================================================================
// Subprocess & Build Helpers
// =============================================================================

interface CompiledMod {
  modName: string;
  outDir: string;
  jsPath: string;
  dtsPath: string;
  mapPath: string;
  js: string;
  dts: string;
  mapRaw: string;
  allFiles: Map<string, string>;
  mod: Record<string, unknown>;
}

function runTautc(
  binPath: string,
  args: string[],
  stdin?: string,
): { status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string } {
  for (let attempt = 0; attempt < 2; attempt++) {
    const proc = spawnSync(binPath, args, {
      input: stdin,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 30_000,
    });
    if (proc.error && (proc.error as NodeJS.ErrnoException).code === "ETIMEDOUT" && attempt === 0) {
      continue;
    }
    if (proc.error) throw proc.error;
    return {
      status: proc.status,
      signal: proc.signal,
      stdout: proc.stdout ?? "",
      stderr: proc.stderr ?? "",
    };
  }
  throw new Error("unreachable retry exhaustion");
}

function loadCoreSource(name: "ledger" | "inventory" | "invoice"): string {
  return readFileSync(resolve(CORES_DIR, `${name}.tt`), "utf8");
}

const tempDirs: string[] = [];
let importSeq = 0;

async function buildAndLoad(
  binPath: string,
  src: string,
  opts: { checkDeterminism?: boolean; runtimeCheckSpecs?: boolean } = {},
): Promise<CompiledMod> {
  const workDir = mkdtempSync(join(tmpdir(), "taut-bnd-"));
  tempDirs.push(workDir);
  const outDir = join(workDir, "out");
  mkdirSync(outDir, { recursive: true });

  const flags = ["build", "--js", "--json", "--out", outDir, "--stdin"];
  if (opts.runtimeCheckSpecs) flags.splice(2, 0, "--runtime-check-specs");

  const proc = runTautc(binPath, flags, src);
  assert(
    proc.signal === null && proc.status === 0,
    `tautc build --js failed (status=${proc.status} sig=${proc.signal}): ${(proc.stderr || proc.stdout).slice(0, 400)}`,
  );
  const meta = JSON.parse(proc.stdout.trim()) as {
    ok: boolean;
    modules?: Array<{ name: string; file: string }>;
    diagnostics?: unknown[];
  };
  assert(meta.ok, `tautc build --js ok=false: ${JSON.stringify(meta.diagnostics)}`);

  const allFiles = new Map<string, string>();
  for (const name of readdirSync(outDir).sort()) {
    const abs = join(outDir, name);
    if (name === "_internal") {
      for (const inner of readdirSync(abs).sort()) {
        allFiles.set(`_internal/${inner}`, readFileSync(join(abs, inner), "utf8"));
      }
      continue;
    }
    allFiles.set(name, readFileSync(abs, "utf8"));
  }

  const modEntry = meta.modules?.[0];
  assert(modEntry !== undefined, "no module reported in --json output");
  const modName = modEntry.name;
  const jsFile = `${modName}.mjs`;
  const dtsFile = `${modName}.d.ts`;
  const mapFile = `${modName}.mjs.map`;
  const jsPath = join(outDir, jsFile);
  const dtsPath = join(outDir, dtsFile);
  const mapPath = join(outDir, mapFile);
  assert(existsSync(jsPath), `missing emitted ${jsFile}`);

  if (opts.checkDeterminism) {
    const outDir2 = join(workDir, "out2");
    mkdirSync(outDir2, { recursive: true });
    const proc2 = runTautc(binPath, ["build", "--js", "--json", "--out", outDir2, "--stdin"], src);
    assert(proc2.signal === null && proc2.status === 0, "determinism rebuild failed");
    const files2Map = new Map<string, string>();
    for (const name of readdirSync(outDir2).sort()) {
      const abs = join(outDir2, name);
      if (name === "_internal") {
        for (const inner of readdirSync(abs).sort()) {
          files2Map.set(`_internal/${inner}`, readFileSync(join(abs, inner), "utf8"));
        }
        continue;
      }
      files2Map.set(name, readFileSync(abs, "utf8"));
    }
    const keys2 = [...files2Map.keys()].sort();
    assertDeepEq(keys2, [...allFiles.keys()].sort(), "determinism file list");
    for (const f of keys2) {
      assertEq(files2Map.get(f)!, allFiles.get(f)!, `determinism byte equality for ${f}`);
    }
  }

  const modUrl = `${pathToFileURL(jsPath).href}?v=${Date.now()}-${importSeq++}`;
  const mod = (await import(modUrl)) as Record<string, unknown>;

  return {
    modName,
    outDir,
    jsPath,
    dtsPath,
    mapPath,
    js: allFiles.get(jsFile) ?? "",
    dts: allFiles.get(dtsFile) ?? "",
    mapRaw: allFiles.get(mapFile) ?? "",
    allFiles,
    mod,
  };
}

// =============================================================================
// Base64-VLQ v3 Sourcemap Validator
// =============================================================================

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_MAP = new Map<string, number>();
for (let i = 0; i < B64_CHARS.length; i++) B64_MAP.set(B64_CHARS[i]!, i);

function decodeVlqSegment(seg: string): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < seg.length) {
    let result = 0;
    let shift = 0;
    let cont = true;
    while (cont) {
      assert(i < seg.length, `truncated VLQ segment: ${seg}`);
      const ch = seg[i++]!;
      const digit = B64_MAP.get(ch);
      assert(digit !== undefined, `invalid base64 VLQ char '${ch}' in segment '${seg}'`);
      cont = (digit & 32) !== 0;
      result += (digit & 31) << shift;
      shift += 5;
      assert(shift <= 35, `VLQ overflow in segment '${seg}'`);
    }
    const neg = (result & 1) === 1;
    const val = result >> 1;
    out.push(neg ? -val : val);
  }
  return out;
}

function validateSourceMapV3(mapRaw: string, expectedFile: string, label: string): void {
  assert(mapRaw.length > 0, `${label}: empty .mjs.map`);
  const map = JSON.parse(mapRaw) as {
    version?: number;
    file?: string;
    sources?: string[];
    sourcesContent?: string[];
    names?: string[];
    mappings?: string;
  };
  assertEq(map.version, 3, `${label}: sourcemap version`);
  assert(typeof map.file === "string" && map.file.includes(expectedFile), `${label}: sourcemap file '${map.file}'`);
  assert(Array.isArray(map.sources) && map.sources.length >= 1, `${label}: sourcemap sources non-empty`);
  assert(Array.isArray(map.sourcesContent) && map.sourcesContent.length === map.sources.length, `${label}: sourcesContent length`);
  assert(Array.isArray(map.names), `${label}: names must be array`);
  assert(typeof map.mappings === "string" && map.mappings.length > 0, `${label}: mappings must be non-empty`);

  let genCol = 0;
  let srcIdx = 0;
  let srcLine = 0;
  let srcCol = 0;
  let nameIdx = 0;
  let segCount = 0;

  for (const line of map.mappings.split(";")) {
    genCol = 0;
    if (line.length === 0) continue;
    for (const seg of line.split(",")) {
      if (seg.length === 0) continue;
      const fields = decodeVlqSegment(seg);
      assert(
        fields.length === 1 || fields.length === 4 || fields.length === 5,
        `${label}: invalid VLQ field count ${fields.length} in '${seg}'`,
      );
      genCol += fields[0]!;
      assert(genCol >= 0, `${label}: negative generated column ${genCol}`);
      if (fields.length >= 4) {
        srcIdx += fields[1]!;
        srcLine += fields[2]!;
        srcCol += fields[3]!;
        assert(srcIdx >= 0 && srcIdx < map.sources.length, `${label}: source index OOB ${srcIdx}`);
        assert(srcLine >= 0, `${label}: negative source line ${srcLine}`);
        assert(srcCol >= 0, `${label}: negative source col ${srcCol}`);
      }
      if (fields.length === 5) {
        nameIdx += fields[4]!;
        assert(nameIdx >= 0 && nameIdx < map.names.length, `${label}: name index OOB ${nameIdx}`);
      }
      segCount++;
    }
  }
  assert(segCount > 0, `${label}: sourcemap decoded 0 segments`);
}

// =============================================================================
// Interpreter Value -> Plain JS Boundary Value (for differential checks)
// =============================================================================

function interpValToJs(v: TautValue): unknown {
  switch (v.kind) {
    case "Int":
    case "Int32":
    case "WrapInt32":
    case "Float64":
    case "FiniteFloat":
      return v.value;
    case "BigInt":
      return v.value;
    case "Bool":
    case "Text":
      return v.value;
    case "Unit":
      return undefined;
    case "Decimal53":
      return formatDecimal53(v.coeff, v.scale);
    case "Domain":
      if (v.inner.kind === "Decimal53") return formatDecimal53(v.inner.coeff, v.inner.scale);
      if (v.inner.kind === "DecimalBig") return v.inner.coeff.toString();
      return v.inner.value;
    case "Opaque":
      return interpValToJs(v.inner);
    case "Struct": {
      const obj: Record<string, unknown> = {};
      for (const [k, fv] of v.fields) obj[k] = interpValToJs(fv);
      return obj;
    }
    case "Tuple":
    case "Array":
      return v.elements.map(interpValToJs);
    case "Variant": {
      const kind = `${v.ownerModule}.${v.ownerName}.${v.variant}`;
      if (v.payload.kind === "Nullary") return { kind, details: {} };
      if (v.payload.kind === "Tuple") return { kind, details: v.payload.args.map(interpValToJs) };
      const det: Record<string, unknown> = {};
      for (const [k, fv] of v.payload.fields) det[k] = interpValToJs(fv);
      return { kind, details: det };
    }
    default:
      throw new Error(`Unsupported interpreter value kind: ${v.kind}`);
  }
}

function assertDiffOutcome(
  jsOut: { ok: boolean; value?: unknown; error?: { kind: string; details?: unknown } },
  interpOut: OutcomeValue,
  label: string,
): void {
  assertEq(jsOut.ok, interpOut.ok, `${label} ok`);
  if (interpOut.ok) {
    assertDeepEq(JSON.parse(JSON.stringify(jsOut.value)), interpValToJs(interpOut.value), `${label} value`);
  } else {
    const expErr = interpValToJs(interpOut.error) as { kind: string; details: unknown };
    assertEq(jsOut.error?.kind, expErr.kind, `${label} error.kind`);
    if (expErr.details !== undefined) {
      assertDeepEq(JSON.parse(JSON.stringify(jsOut.error?.details ?? {})), expErr.details, `${label} error.details`);
    }
  }
}

function findTscCommand(): string[] {
  const localTsc = resolve(REPO_ROOT, "node_modules/.bin/tsc");
  if (existsSync(localTsc)) return [localTsc];
  return ["bunx", "tsc"];
}

// =============================================================================
// Test Cases
// =============================================================================

interface TestCase {
  id: string;
  run: (binPath: string) => Promise<void>;
}

function buildTests(): TestCase[] {
  const ledgerSrc = loadCoreSource("ledger");
  const invSrc = loadCoreSource("inventory");
  const invoiceSrc = loadCoreSource("invoice");

  return [
    {
      id: "invariants/cores-hygiene-dts-sourcemap-determinism",
      run: async (bin) => {
        const cores: Array<["ledger" | "inventory" | "invoice", string, string]> = [
          ["ledger", "Billing.Ledger", ledgerSrc],
          ["inventory", "Inventory.Reserve", invSrc],
          ["invoice", "Billing.Invoice", invoiceSrc],
        ];
        const dtsDir = mkdtempSync(join(tmpdir(), "taut-dts-bnd-"));
        tempDirs.push(dtsDir);

        for (const [short, modName, src] of cores) {
          const built = await buildAndLoad(bin, src, { checkDeterminism: true });
          for (const [fname, content] of built.allFiles) {
            if (!fname.endsWith(".mjs")) continue;
            assert(!content.includes("Object.create(null)"), `${modName}/${fname} contains Object.create(null)`);
            assert(!content.includes("new Array("), `${modName}/${fname} contains new Array(`);
          }
          assert(
            built.js.includes(`//# sourceMappingURL=${modName}.mjs.map`),
            `${modName}.mjs missing sourceMappingURL comment`,
          );
          assert(built.dts.length > 0, `${modName}.d.ts missing or empty`);
          assert(!built.dts.includes("$raw"), `${modName}.d.ts leaks $raw`);
          assert(!/\bany\b/.test(built.dts), `${modName}.d.ts contains 'any'`);
          // Public map must be valid v3 JSON; real AST-span VLQ mappings live on `_internal/<Mod>.mjs.map`
          const pubMap = JSON.parse(built.mapRaw) as { version?: number; file?: string; mappings?: string };
          assertEq(pubMap.version, 3, `${modName}: public sourcemap version`);
          assert(typeof pubMap.mappings === "string", `${modName}: public sourcemap mappings string`);
          const intMapRaw = built.allFiles.get(`_internal/${modName}.mjs.map`);
          if (intMapRaw !== undefined) {
            validateSourceMapV3(intMapRaw, `${modName}.mjs`, `_internal/${modName}`);
          } else {
            validateSourceMapV3(built.mapRaw, `${modName}.mjs`, modName);
          }
          writeFileSync(join(dtsDir, `${short}.d.ts`), built.dts, "utf8");
        }

        const consumerTs = `
import { transfer, type Usd, type Account, type TransferError, type BoundaryError } from "./ledger.ts";
import { reserve, type StockRow, type Units } from "./inventory.ts";
import { compute_totals, type InvoiceTotals, type TaxRate } from "./invoice.ts";

const r1 = transfer(
  { id: "acct-a", balance: "100.00", frozen: false },
  { id: "acct-b", balance: "25.00", frozen: false },
  "10.00",
);
if (r1.ok) {
  const [nextFrom, nextTo]: readonly [Account, Account] = r1.value;
  const bal: Usd = nextFrom.balance;
  const r2 = transfer(nextFrom, nextTo, bal);
  void r2;
  // @ts-expect-error Nominal brand separation: Usd is NOT assignable to TaxRate!
  const badTax: TaxRate = bal;
  void badTax;
} else {
  const _e: TransferError | BoundaryError = r1.error;
  void _e;
}

const rInv = reserve({ available: 10, reserved: 2, version: 0 }, 0, 3);
if (rInv.ok) {
  const nextRow: StockRow = rInv.value;
  const avail: Units = nextRow.available;
  void avail;
}

const rTot = compute_totals([{ sku: "SKU-1", unit_price: "19.99", qty: 2 }], "0.0825");
if (rTot.ok) {
  const totals: InvoiceTotals = rTot.value;
  const grand: string = totals.grand_total;
  void grand;
}
`;
        writeFileSync(join(dtsDir, "consumer.ts"), consumerTs, "utf8");
        const cmd = findTscCommand();
        execFileSync(
          cmd[0]!,
          [
            ...cmd.slice(1),
            "--noEmit",
            "--strict",
            "--noUncheckedIndexedAccess",
            "--exactOptionalPropertyTypes",
            "--target",
            "ES2024",
            "--module",
            "ESNext",
            "--moduleResolution",
            "Bundler",
            "--allowImportingTsExtensions",
            join(dtsDir, "consumer.ts"),
          ],
          { stdio: "pipe" },
        );
      },
    },

    {
      id: "diff/cores-facade-vs-interpreter",
      run: async (bin) => {
        // Ledger
        const led = await buildAndLoad(bin, ledgerSrc);
        const ledChecked = typecheckModule(parseModule(ledgerSrc));
        const transfer = led.mod.transfer as (f: unknown, t: unknown, a: unknown) => {
          ok: boolean;
          value?: unknown;
          error?: { kind: string; details?: unknown };
        };
        const mkAcc = (id: string, cents: number, frozen: boolean) =>
          vStruct("Billing.Ledger", "Account", {
            id: vOpaque("Billing.Ledger", "AccountId", vText(id)),
            balance: vDomain("Billing.Ledger", "Usd", { kind: "Decimal53", coeff: cents, scale: 2 }),
            frozen: vBool(frozen),
          });
        const ledCases = [
          { f: ["a", 10000, false], t: ["b", 2550, false], a: 1025 },
          { f: ["a", 5000, false], t: ["b", 0, false], a: 5000 },
          { f: ["same", 10000, false], t: ["same", 10000, false], a: 100 },
          { f: ["a", 10000, true], t: ["b", 1000, false], a: 100 },
          { f: ["a", 10000, false], t: ["b", 1000, true], a: 100 },
          { f: ["a", 999, false], t: ["b", 1000, false], a: 1000 },
          { f: ["a", 10000, false], t: ["b", 10_000_000_000_000, false], a: 1 },
          { f: ["a", 10000, false], t: ["b", 9_999_999_999_999, false], a: 1 },
        ] as const;
        for (const c of ledCases) {
          const jsRes = transfer(
            { id: c.f[0], balance: formatDecimal53(c.f[1], 2), frozen: c.f[2] },
            { id: c.t[0], balance: formatDecimal53(c.t[1], 2), frozen: c.t[2] },
            formatDecimal53(c.a, 2),
          );
          const interpRes = runModuleFn(ledChecked, "transfer", [
            mkAcc(c.f[0], c.f[1], c.f[2]),
            mkAcc(c.t[0], c.t[1], c.t[2]),
            vDomain("Billing.Ledger", "Usd", { kind: "Decimal53", coeff: c.a, scale: 2 }),
          ]);
          assertDiffOutcome(jsRes, interpRes, "ledger");
        }
        const badReq = transfer(
          { id: "a", balance: "10.00", frozen: false },
          { id: "b", balance: "10.00", frozen: false },
          "0.00",
        );
        assertEq(badReq.ok, false, "ledger req=0 ok");
        assertEq(badReq.error?.kind, "Taut.Boundary.PreconditionViolation", "ledger req=0 kind");

        // Inventory
        const inv = await buildAndLoad(bin, invSrc);
        const invChecked = typecheckModule(parseModule(invSrc));
        const reserve = inv.mod.reserve as (r: unknown, v: unknown, q: unknown) => {
          ok: boolean;
          value?: unknown;
          error?: { kind: string; details?: unknown };
        };
        const mkRow = (av: number, rs: number, vr: number) =>
          vStruct("Inventory.Reserve", "StockRow", {
            available: vDomain("Inventory.Reserve", "Units", { kind: "Int", value: av }),
            reserved: vDomain("Inventory.Reserve", "Units", { kind: "Int", value: rs }),
            version: vDomain("Inventory.Reserve", "Version", { kind: "Int", value: vr }),
          });
        for (const c of [
          { r: [100, 20, 5], e: 5, q: 25 },
          { r: [500_000_000, 500_000_000, 0], e: 0, q: 500_000_000 },
          { r: [100, 20, 5], e: 4, q: 10 },
          { r: [10, 20, 5], e: 5, q: 11 },
          { r: [10, 0, 1_000_000_000_000], e: 1_000_000_000_000, q: 1 },
        ] as const) {
          const jsRes = reserve({ available: c.r[0], reserved: c.r[1], version: c.r[2] }, c.e, c.q);
          const interpRes = runModuleFn(invChecked, "reserve", [
            mkRow(c.r[0], c.r[1], c.r[2]),
            vDomain("Inventory.Reserve", "Version", { kind: "Int", value: c.e }),
            vDomain("Inventory.Reserve", "Units", { kind: "Int", value: c.q }),
          ]);
          assertDiffOutcome(jsRes, interpRes, "inventory");
        }
        assertEq(
          reserve({ available: 600_000_000, reserved: 400_000_001, version: 1 }, 1, 1).error?.kind,
          "Taut.Boundary.InvariantViolation",
          "inventory invariant",
        );
        assertEq(
          reserve({ available: 10, reserved: 0, version: 1 }, 1, 0).error?.kind,
          "Taut.Boundary.PreconditionViolation",
          "inventory req=0",
        );

        // Invoice + HalfEven ties + 500-item BigInt fallback
        const invoice = await buildAndLoad(bin, invoiceSrc);
        const inv2Checked = typecheckModule(parseModule(invoiceSrc));
        const computeTotals = invoice.mod.compute_totals as (it: unknown, tr: unknown) => {
          ok: boolean;
          value?: unknown;
          error?: { kind: string; details?: unknown };
        };
        const mkLine = (sku: string, cents: number, qty: number) =>
          vStruct("Billing.Invoice", "LineItem", {
            sku: vText(sku),
            unit_price: vDomain("Billing.Invoice", "UnitPrice", { kind: "Decimal53", coeff: cents, scale: 2 }),
            qty: vDomain("Billing.Invoice", "Qty", { kind: "Int", value: qty }),
          });
        for (const sc of [
          { items: [], tax: 825 },
          { items: [["A", 1999, 3], ["B", 500, 2]] as const, tax: 825 },
          { items: [["T0", 5, 1]] as const, tax: 1000 },
          { items: [["T1", 15, 1]] as const, tax: 1000 },
          { items: [["T2", 25, 1]] as const, tax: 1000 },
          { items: [["T3", 35, 1]] as const, tax: 1000 },
        ]) {
          const jsRes = computeTotals(
            sc.items.map(([sku, c, q]) => ({ sku, unit_price: formatDecimal53(c, 2), qty: q })),
            formatDecimal53(sc.tax, 4),
          );
          const interpRes = runModuleFn(inv2Checked, "compute_totals", [
            vArray(sc.items.map(([sku, c, q]) => mkLine(sku, c, q))),
            vDomain("Billing.Invoice", "TaxRate", { kind: "Decimal53", coeff: sc.tax, scale: 4 }),
          ]);
          assertDiffOutcome(jsRes, interpRes, "invoice");
        }
        const max500Js = Array.from({ length: 500 }, (_, i) => ({
          sku: `SKU-${i}`,
          unit_price: "1000000.00",
          qty: 10_000,
        }));
        const max500Interp = Array.from({ length: 500 }, (_, i) => mkLine(`SKU-${i}`, 100_000_000, 10_000));
        const bigJs = computeTotals(max500Js, "0.3000");
        const bigInterp = runModuleFn(
          inv2Checked,
          "compute_totals",
          [vArray(max500Interp), vDomain("Billing.Invoice", "TaxRate", { kind: "Decimal53", coeff: 3000, scale: 4 })],
          { checkContracts: false },
        );
        assertDiffOutcome(bigJs, bigInterp, "invoice-500");
      },
    },

    {
      id: "attack/1-mutating-revoked-throwing-proxy",
      run: async (bin) => {
        const inv = await buildAndLoad(bin, invSrc);
        const reserve = inv.mod.reserve as (r: unknown, v: unknown, q: unknown) => {
          ok: boolean;
          value?: unknown;
          error?: { kind: string };
        };
        let availReads = 0;
        let resReads = 0;
        let verReads = 0;
        const hostileRow = new Proxy(
          { available: 600_000_000, reserved: 500_000_000, version: 1 },
          {
            get(target, prop, receiver) {
              if (prop === "available") {
                availReads++;
                return availReads === 1 ? 600_000_000 : 100;
              }
              if (prop === "reserved") {
                resReads++;
                return 500_000_000;
              }
              if (prop === "version") {
                verReads++;
                return 1;
              }
              return Reflect.get(target, prop, receiver);
            },
          },
        );
        const r1 = reserve(hostileRow, 1, 10);
        assertEq(r1.ok, false, "hostileRow ok");
        assertEq(r1.error?.kind, "Taut.Boundary.InvariantViolation", "hostileRow kind");
        assertEq(availReads, 1, "availReads single-read");
        assertEq(resReads, 1, "resReads single-read");
        assertEq(verReads, 1, "verReads single-read");

        const led = await buildAndLoad(bin, ledgerSrc);
        const transfer = led.mod.transfer as (f: unknown, t: unknown, a: unknown) => {
          ok: boolean;
          value?: [{ balance: string }, { balance: string }];
        };
        let ledgerReads = 0;
        const flippingFrom = new Proxy(
          { id: "acct-1", balance: "100.00", frozen: false },
          {
            get(target, prop, receiver) {
              if (prop === "balance") {
                ledgerReads++;
                return ledgerReads === 1 ? "100.00" : "999999.00";
              }
              return Reflect.get(target, prop, receiver);
            },
          },
        );
        const r2 = transfer(flippingFrom, { id: "acct-2", balance: "0.00", frozen: false }, "25.00");
        assertEq(r2.ok, true, "flippingFrom ok");
        assertEq(ledgerReads, 1, "ledgerReads single-read");
        assertEq(r2.value?.[0].balance, "75.00", "from balance");
        assertEq(r2.value?.[1].balance, "25.00", "to balance");

        // Revoked Proxy & throwing getter (must NEVER inspect thrown error)
        const { proxy, revoke } = Proxy.revocable({ available: 10, reserved: 0, version: 1 }, {});
        revoke();
        const rRev = reserve(proxy, 1, 1);
        assertEq(rRev.ok, false, "revoked proxy ok");
        assertEq(rRev.error?.kind, "Taut.Boundary.TypeMismatch", "revoked proxy kind");

        let errInspected = false;
        const hostileErr = new Proxy(
          {},
          {
            get() {
              errInspected = true;
              return "boom";
            },
          },
        );
        const throwingRow = new Proxy(
          { available: 10, reserved: 0, version: 0 },
          {
            get() {
              throw hostileErr;
            },
          },
        );
        const rThrow = reserve(throwingRow, 1, 1);
        assertEq(rThrow.ok, false, "throwing proxy ok");
        assertEq(rThrow.error?.kind, "Taut.Boundary.TypeMismatch", "throwing proxy kind");
        assertEq(errInspected, false, "attacker-thrown error MUST NOT be inspected");
      },
    },

    {
      id: "attack/2-proto-pollution-and-inherited-fields",
      run: async (bin) => {
        const inv = await buildAndLoad(bin, invSrc);
        const reserve = inv.mod.reserve as (r: unknown, v: unknown, q: unknown) => {
          ok: boolean;
          error?: { kind: string; details?: { path?: string } };
        };
        const polluted = JSON.parse('{"__proto__":{"isAdmin":true},"available":10,"reserved":0,"version":1}');
        const rProto = reserve(polluted, 1, 1);
        assertEq(rProto.ok, false, "polluted ok");
        assertEq(rProto.error?.kind, "Taut.Boundary.PrototypePollution", "polluted kind");

        const proto = Object.prototype as Record<string, unknown>;
        proto.version = 1;
        try {
          const rInh = reserve({ available: 10, reserved: 0 }, 1, 1);
          assertEq(rInh.ok, false, "inherited ok");
          assertEq(rInh.error?.kind, "Taut.Boundary.MissingField", "inherited kind");
        } finally {
          delete proto.version;
        }
      },
    },

    {
      id: "attack/3-sparse-arrays",
      run: async (bin) => {
        const invoice = await buildAndLoad(bin, invoiceSrc);
        const computeTotals = invoice.mod.compute_totals as (it: unknown, tr: unknown) => {
          ok: boolean;
          error?: { kind: string };
        };
        // eslint-disable-next-line no-array-constructor
        const r1 = computeTotals(new Array(1), "0.0500");
        assertEq(r1.ok, false, "sparse new Array(1) ok");
        assertEq(r1.error?.kind, "Taut.Boundary.SparseArray", "sparse new Array(1) kind");

        const item = { sku: "OK", unit_price: "1.00", qty: 1 };
        // eslint-disable-next-line no-sparse-arrays
        const r2 = computeTotals([item, , item], "0.0500");
        assertEq(r2.ok, false, "sparse literal ok");
        assertEq(r2.error?.kind, "Taut.Boundary.SparseArray", "sparse literal kind");
      },
    },

    {
      id: "attack/4-surrogates-boxed-string-fake-iswellformed",
      run: async (bin) => {
        const led = await buildAndLoad(bin, ledgerSrc);
        const transfer = led.mod.transfer as (f: unknown, t: unknown, a: unknown) => {
          ok: boolean;
          error?: { kind: string };
        };
        const goodTo = { id: "b", balance: "10.00", frozen: false };
        assertEq(
          transfer({ id: "bad\uD800id", balance: "10.00", frozen: false }, goodTo, "1.00").error?.kind,
          "Taut.Boundary.InvalidUtf16",
          "lone high surrogate",
        );
        assertEq(
          transfer({ id: "bad\uDFFFid", balance: "10.00", frozen: false }, goodTo, "1.00").error?.kind,
          "Taut.Boundary.InvalidUtf16",
          "lone low surrogate",
        );
        // eslint-disable-next-line no-new-wrappers
        assertEq(
          transfer({ id: new String("valid"), balance: "10.00", frozen: false }, goodTo, "1.00").error?.kind,
          "Taut.Boundary.TypeMismatch",
          "boxed String",
        );
        const traps: string[] = [];
        const fakeStr = new Proxy(
          {},
          {
            get(_t, prop) {
              traps.push(String(prop));
              if (prop === "isWellFormed") return () => true;
              if (prop === "length") return 5;
              return undefined;
            },
          },
        );
        assertEq(
          transfer({ id: fakeStr, balance: "10.00", frozen: false }, goodTo, "1.00").error?.kind,
          "Taut.Boundary.TypeMismatch",
          "fake isWellFormed proxy",
        );
        assertEq(traps.length, 0, "fake isWellFormed proxy zero traps triggered");
      },
    },

    {
      id: "attack/5-decimal-precision-and-dos",
      run: async (bin) => {
        const led = await buildAndLoad(bin, ledgerSrc);
        const transfer = led.mod.transfer as (f: unknown, t: unknown, a: unknown) => {
          ok: boolean;
          error?: { kind: string };
        };
        const goodTo = { id: "b", balance: "0.00", frozen: false };
        const parsedNum = JSON.parse("9007199254740991.4");
        assertEq(
          transfer({ id: "a", balance: parsedNum, frozen: false }, goodTo, "1.00").error?.kind,
          "Taut.Boundary.TypeMismatch",
          "JSON number decimal rejected",
        );
        assertEq(
          transfer({ id: "a", balance: "9007199254740991.40", frozen: false }, goodTo, "1.00").error?.kind,
          "Taut.Boundary.RangeError",
          "over-53-bit decimal",
        );
        assertEq(
          transfer({ id: "a", balance: "90071992547409.92", frozen: false }, goodTo, "1.00").error?.kind,
          "Taut.Boundary.RangeError",
          "just-over-53-bit decimal",
        );
        for (const bad of ["00.50", "01.00", "10.0", "10.000", "10.00d", "1_000.00", "1e2", " 1.00", "+1.00", ""]) {
          assertEq(
            transfer({ id: "a", balance: bad, frozen: false }, goodTo, "1.00").error?.kind,
            "Taut.Boundary.InvalidDecimal",
            `non-canonical decimal ${JSON.stringify(bad)}`,
          );
        }
        const hugeDec = `1${"0".repeat(1_000_000)}.00`;
        const t0 = performance.now();
        const rHuge = transfer({ id: "a", balance: hugeDec, frozen: false }, goodTo, "1.00");
        const elapsed = performance.now() - t0;
        assertEq(rHuge.ok, false, "huge decimal DoS ok");
        assertEq(rHuge.error?.kind, "Taut.Boundary.InvalidDecimal", "huge decimal DoS kind");
        assert(elapsed < 50, `huge decimal DoS took ${elapsed.toFixed(1)} ms`);
      },
    },

    {
      id: "attack/6-dag-node-and-depth-caps",
      run: async (bin) => {
        const src = `module Security.Dag
level L0
realm shared

pub type Tree =
  | Leaf
  | Node { left: Tree, right: Tree }

pub export fn count_root(t: Tree) -> Int uses {} = {
  match t {
    Leaf => 0,
    Node { .. } => 1,
  }
}
`;
        const built = await buildAndLoad(bin, src);
        const countRoot = built.mod.count_root as (t: unknown) => {
          ok: boolean;
          value?: number;
          error?: { kind: string };
        };
        assertEq(countRoot({ tag: "Node", left: { tag: "Leaf" }, right: { tag: "Leaf" } }).value, 1, "small tree");

        let dag: Record<string, unknown> = { tag: "Leaf" };
        for (let i = 0; i < 30; i++) dag = { tag: "Node", left: dag, right: dag };
        const t0 = performance.now();
        const rDag = countRoot(dag);
        assert(performance.now() - t0 < 500, "DAG cap too slow");
        assertEq(rDag.error?.kind, "Taut.Boundary.NodeLimitExceeded", "DAG node cap");

        let deep: Record<string, unknown> = { tag: "Leaf" };
        for (let i = 0; i < 35; i++) deep = { tag: "Node", left: deep, right: { tag: "Leaf" } };
        assertEq(countRoot(deep).error?.kind, "Taut.Boundary.DepthLimitExceeded", "depth cap");
      },
    },

    {
      id: "attack/7-copy-on-egress-and-deep-freeze",
      run: async (bin) => {
        const src = `module Security.Snapshot
level L0
realm shared

pub struct Snapshot {
  items: Array(Int),
  label: Text,
}

pub export fn make_snapshot(xs: Array(Int), label: Text) -> Snapshot uses {} = {
  Snapshot { items: xs, label: label }
}
`;
        const built = await buildAndLoad(bin, src);
        const makeSnapshot = built.mod.make_snapshot as (xs: number[], label: string) => {
          ok: boolean;
          value: { items: number[]; label: string };
        };
        const callerArr = [3, 1, 2];
        const res = makeSnapshot(callerArr, "snap-1");
        assertEq(res.ok, true, "snapshot ok");
        assert(Object.isFrozen(res), "result frozen");
        assert(Object.isFrozen(res.value), "value frozen");
        assert(Object.isFrozen(res.value.items), "items frozen");
        const proto = Object.getPrototypeOf(res.value) as Record<string, unknown>;
        assert(Object.isFrozen(proto), "value proto frozen");
        assertEq(proto.constructor, undefined, "value proto constructor undefined");
        callerArr.push(999);
        assertDeepEq(res.value.items, [3, 1, 2], "caller mutation isolated");
        let threwSort = false;
        try {
          res.value.items.sort();
        } catch (e) {
          threwSort = e instanceof TypeError;
        }
        assert(threwSort, "mutating frozen items throws TypeError");
      },
    },

    {
      id: "attack/8-thenable-mangling-and-proto-then",
      run: async (bin) => {
        const src = `module Security.Thenable
level L0
realm shared

pub struct Step {
  then: Text,
  count: Int,
}

pub export fn advance(s: Step) -> Step uses {} = {
  Step { then: s.then, count: s.count + 1 }
}
`;
        const built = await buildAndLoad(bin, src);
        assert(built.js.includes("$then"), "internal $then mangling present");
        const advance = built.mod.advance as (s: unknown) => {
          ok: boolean;
          value: { then: string; count: number };
        };
        const led = await buildAndLoad(bin, ledgerSrc);
        const transfer = led.mod.transfer as (f: unknown, t: unknown, a: unknown) => {
          ok: boolean;
          value: [{ balance: string }, unknown];
        };

        const proto = Object.prototype as Record<string, unknown>;
        let hijacked = false;
        proto.then = () => {
          hijacked = true;
          throw new Error("Object.prototype.then HIJACKED!");
        };
        try {
          const rStep = await Promise.resolve(advance({ then: "next-step", count: 1 }));
          const vStep = await Promise.resolve(rStep.value);
          assertEq(rStep.ok, true, "advance ok");
          assertEq(vStep.then, "next-step", "advance then field");
          assertEq(vStep.count, 2, "advance count");

          const rLed = await Promise.resolve(
            transfer(
              { id: "a", balance: "50.00", frozen: false },
              { id: "b", balance: "10.00", frozen: false },
              "5.00",
            ),
          );
          const vAcc = await Promise.resolve(rLed.value[0]);
          assertEq(rLed.ok, true, "ledger ok");
          assertEq(vAcc.balance, "45.00", "ledger balance");
          assertEq(hijacked, false, "Object.prototype.then NOT hijacked");
        } finally {
          delete proto.then;
        }
      },
    },

    {
      id: "attack/9-secret-redaction",
      run: async (bin) => {
        const src = `module Security.Secrets
level L0
realm shared

pub struct AuthReq {
  user: Text,
  token: Secret(Text),
}

pub export fn echo_secret(req: AuthReq) -> Secret(Text) uses {} = {
  req.token
}
`;
        const built = await buildAndLoad(bin, src);
        const echoSecret = built.mod.echo_secret as (r: unknown) => {
          ok: boolean;
          value?: unknown;
          error?: { kind: string; details?: { redacted?: boolean; expected?: string }; suggestions?: unknown };
        };
        const secret = "SUPER_SECRET_TOKEN_98765";
        const rBad = echoSecret({ user: "alice", token: `\uD800${secret}` });
        assertEq(rBad.ok, false, "secret bad utf16 ok");
        assertEq(rBad.error?.kind, "Taut.Boundary.InvalidUtf16", "secret bad utf16 kind");
        assertEq(rBad.error?.details?.redacted, true, "secret redacted");
        assert(!JSON.stringify(rBad).includes(secret), "secret value leaked in error");

        const rWrong = echoSecret({ user: "alice", token: 999991234 });
        assertEq(rWrong.error?.details?.redacted, true, "wrong type secret redacted");
        assert(!JSON.stringify(rWrong).includes("999991234"), "wrong type secret leaked");

        const rOk = echoSecret({ user: "alice", token: secret });
        assertEq(rOk.ok, true, "secret ok");
        assertEq(rOk.value, "[REDACTED]", "secret egress redacted");
        assert(!JSON.stringify(rOk).includes(secret), "secret leaked in egress");
      },
    },

    {
      id: "attack/10-neg-zero-nan-inf-string-byte-caps",
      run: async (bin) => {
        const src = `module Security.EdgeNums
level L0
realm shared

pub export fn id_int(x: Int) -> Int uses {} = { x }
pub export fn two_texts(a: Text, b: Text) -> Int uses {} = { 1 }
`;
        const built = await buildAndLoad(bin, src);
        const idInt = built.mod.id_int as (x: unknown) => { ok: boolean; value?: number; error?: { kind: string } };
        const twoTexts = built.mod.two_texts as (a: unknown, b: unknown) => { ok: boolean; error?: { kind: string } };

        const rZero = idInt(-0);
        assertEq(rZero.ok, true, "-0 ok");
        assert(Object.is(rZero.value, 0), "-0 canonicalized to +0");

        for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1.5, 9007199254740992]) {
          assertEq(idInt(bad).error?.kind, "Taut.Boundary.InvalidNumber", `bad number ${bad}`);
        }

        const overStr = "a".repeat(16_777_217);
        const t0 = performance.now();
        const rStr = twoTexts(overStr, "ok");
        assert(performance.now() - t0 < 50, "2^24 string cap slow");
        assertEq(rStr.error?.kind, "Taut.Boundary.StringLimitExceeded", "string limit");

        const halfBig = "b".repeat(9_000_000);
        assertEq(twoTexts(halfBig, halfBig).error?.kind, "Taut.Boundary.ByteLimitExceeded", "32 MiB byte cap");
      },
    },

    {
      id: "astra/pre-traversal-hoisted-len-501-zero-getter-reads",
      run: async (bin) => {
        const invoice = await buildAndLoad(bin, invoiceSrc);
        const computeTotals = invoice.mod.compute_totals as (it: unknown, tr: unknown) => {
          ok: boolean;
          error?: { kind: string };
        };
        const items501: unknown[] = [];
        for (let i = 0; i < 501; i++) {
          items501.push({ sku: `S-${i}`, unit_price: "1.00", qty: 1 });
        }
        let getterCalls = 0;
        Object.defineProperty(items501, 0, {
          enumerable: true,
          configurable: true,
          get() {
            getterCalls++;
            throw new Error("items[0] getter must NEVER run on a 501-element array!");
          },
        });
        const res = computeTotals(items501, "0.0500");
        assertEq(res.ok, false, "501 items ok");
        assertEq(res.error?.kind, "Taut.Boundary.PreconditionViolation", "501 items kind");
        assertEq(getterCalls, 0, "hoisted Array.len(items) <= 500 MUST fire before traversing items[0]");
      },
    },

    {
      id: "regression/100k-list-iterative-egress",
      run: async (bin) => {
        const src = `module Hardening.List
level L0
realm shared

pub type List =
  | Nil
  | Cons(Int, List)

fn build_list(n: Int, acc: List) -> List uses {} = {
  if n == 0 {
    acc
  } else {
    build_list(n: n - 1, acc: Cons(n, acc))
  }
}

pub export fn make_list(n: Int) -> List uses {} = {
  build_list(n: n, acc: Nil)
}
`;
        const built = await buildAndLoad(bin, src);
        const makeList = built.mod.make_list as (n: number) => {
          ok: boolean;
          value: { tag: string; values?: [number, unknown]; _0?: number; _1?: unknown };
        };
        const res = makeList(100_000);
        assertEq(res.ok, true, "100k list ok");
        let cur = res.value;
        let count = 0;
        while (cur.tag === "Cons") {
          count++;
          const next = Array.isArray(cur.values) ? cur.values[1] : cur._1;
          cur = next as { tag: string; values?: [number, unknown]; _0?: number; _1?: unknown };
        }
        assertEq(count, 100_000, "100k list length");
      },
    },

    {
      id: "regression/b1-injective-tykey-r1-r2-n3-m6-m7-n5",
      run: async (bin) => {
        // B1 injective tyKey
        const b1 = await buildAndLoad(
          bin,
          `module Hardening.B1
level L0
realm shared

pub export fn pair_a(x: ((Int, Int, Int), Int)) -> Int uses {} = { x.0.0 + x.0.1 + x.0.2 + x.1 }
pub export fn pair_b(x: ((Int, Int), Int, Int)) -> Int uses {} = { x.0.0 + x.0.1 + x.1 + x.2 }
pub export fn rec_a(x: { a: { b: Int }, c: Int }) -> Int uses {} = { x.a.b + x.c }
pub export fn rec_b(x: { a_b: Int, c: Int }) -> Int uses {} = { x.a_b + x.c }
`,
        );
        assertEq((b1.mod.pair_a as (x: unknown) => { ok: boolean; value: number })([[1, 2, 3], 4]).value, 10, "B1 pair_a");
        assertEq((b1.mod.pair_b as (x: unknown) => { ok: boolean; value: number })([[1, 2], 3, 4]).value, 10, "B1 pair_b");
        assertEq((b1.mod.pair_a as (x: unknown) => { ok: boolean })([[1, 2], 3, 4]).ok, false, "B1 pair_a rejects pair_b");
        assertEq((b1.mod.pair_b as (x: unknown) => { ok: boolean })([[1, 2, 3], 4]).ok, false, "B1 pair_b rejects pair_a");
        assertEq((b1.mod.rec_a as (x: unknown) => { value: number })({ a: { b: 5 }, c: 6 }).value, 11, "B1 rec_a");
        assertEq((b1.mod.rec_b as (x: unknown) => { value: number })({ a_b: 5, c: 6 }).value, 11, "B1 rec_b");

        // R1 whole-self invariant
        const r1 = await buildAndLoad(
          bin,
          `module Freeze190.R1
level L0
realm shared

pub struct Q { a: Int, b: Int } invariant self != Q { a: 0, b: 0 }
pub export fn f(q: Q) -> Int uses {} = { q.a + q.b }
`,
        );
        const r1f = r1.mod.f as (q: unknown) => { ok: boolean; value?: number; error?: { kind: string } };
        assertEq(r1f({ a: 1, b: 2 }).value, 3, "R1 valid");
        assertEq(r1f({ a: 0, b: 0 }).error?.kind, "Taut.Boundary.InvariantViolation", "R1 invalid");

        // R2 whole flat struct param in requires
        const r2 = await buildAndLoad(
          bin,
          `module Freeze190.R2
level L0
realm shared

pub struct Row { a: Int, b: Int }
fn chk(r: Row) -> Bool uses {} = { r.a > 0 }
pub export fn f1(row: Row) -> Row uses {} requires chk(r: row) = { Row { a: row.a, b: row.b } }
pub export fn f2(row: Row) -> Row uses {} requires row != Row { a: 0, b: 0 } = { Row { a: row.a, b: row.b } }
`,
        );
        for (const fnName of ["f1", "f2"]) {
          const fn = r2.mod[fnName] as (r: unknown) => { ok: boolean; error?: { kind: string } };
          assertEq(fn({ a: 5, b: 6 }).ok, true, `R2 ${fnName} valid`);
          assertEq(fn({ a: 0, b: 0 }).error?.kind, "Taut.Boundary.PreconditionViolation", `R2 ${fnName} invalid`);
        }

        // N3 BigInt exact requires
        const n3 = await buildAndLoad(
          bin,
          `module Hardening.N3
level L0
realm shared

pub export fn guarded_add(a: Int, b: Int) -> Int
  uses {}
  requires a + b <= 9007199254740991
= {
  a + b
}
`,
        );
        const gAdd = n3.mod.guarded_add as (a: number, b: number) => { ok: boolean; error?: { kind: string } };
        assertEq(gAdd(9007199254740990, 1).ok, true, "N3 max safe");
        assertEq(gAdd(9007199254740991, 1).error?.kind, "Taut.Boundary.PreconditionViolation", "N3 overflow caught");

        // M6 ADT variant field named `tag`
        const m6 = await buildAndLoad(
          bin,
          `module Hardening.M6
level L0
realm shared

pub type Info =
  | Ci { tag: Text, count: Int }

pub export fn echo(i: Info) -> Info uses {} = { i }
`,
        );
        const m6Res = (m6.mod.echo as (i: unknown) => { ok: true; value: { tag: string; $tag: string; count: number } })({
          tag: "Ci",
          $tag: "evil",
          count: 3,
        });
        assertEq(m6Res.value.tag, "Ci", "M6 discriminant");
        assertEq(m6Res.value.$tag, "evil", "M6 $tag field");
        assertEq(m6Res.value.count, 3, "M6 count");

        // M7 reserved export `delete`
        const m7 = await buildAndLoad(
          bin,
          `module Hardening.M7Del
level L0
realm shared

pub export fn delete(x: Int) -> Int uses {} = { x - 1 }
`,
        );
        assertEq((m7.mod["delete"] as (x: number) => { value: number })(5).value, 4, "M7 delete");

        // N5 recursive `constructor` fields
        const n5 = await buildAndLoad(
          bin,
          `module Freeze190.N5
level L0
realm shared
import Core.Array

pub struct S { constructor: Int, ks: Array(S) }
pub export fn mk_s(x: Int) -> S uses {} = { S { constructor: x, ks: [S { constructor: x + 1, ks: [] }] } }
`,
        );
        const n5Res = (n5.mod.mk_s as (x: number) => { ok: boolean; value: { constructor: number; ks: Array<{ constructor: number }> } })(7);
        assertEq(n5Res.ok, true, "N5 ok");
        assertEq(n5Res.value.constructor, 7, "N5 root constructor");
        assertEq(n5Res.value.ks[0]!.constructor, 8, "N5 child constructor");
        assert(Object.isFrozen(n5Res.value), "N5 frozen");
      },
    },

    {
      id: "regression/big-domain-max-struct-inv-exact",
      run: async (bin) => {
        const okSrc = `module BigInv.Ok
level L0
realm shared

pub domain B = Int in 0..=9_007_199_254_740_991
pub struct P { a: Int32, }
  invariant ((B.max + 1) + 1) - B.max == 2
pub export fn mk(a: Int32) -> P = { P { a: a } }
`;
        const okBuilt = await buildAndLoad(bin, okSrc);
        const okMk = okBuilt.mod.mk as (a: number) => { ok: boolean; value?: { a: number }; error?: { kind: string } };
        const rOk = okMk(7);
        assertEq(rOk.ok, true, "BigInv true invariant must accept");
        assertEq(rOk.value?.a, 7, "BigInv ok value");

        const badSrc = `module BigInv.Bad
level L0
realm shared

pub domain B = Int in 0..=9_007_199_254_740_991
pub struct P { a: Int32, }
  invariant ((B.max + 1) + 1) - B.max == 1
pub export fn mk(a: Int32) -> P = { P { a: a } }
pub export fn check(p: P) -> Int32 = { p.a }
`;
        const badBuilt = await buildAndLoad(bin, badSrc);
        const badMk = badBuilt.mod.mk as (a: number) => unknown;
        let trappedKind = "";
        try {
          badMk(7);
        } catch (err) {
          trappedKind = (err as { kind?: string }).kind ?? "";
        }
        assertEq(trappedKind, "InvariantViolation", "BigInv false invariant body trap kind");

        const badCheck = badBuilt.mod.check as (p: unknown) => { ok: boolean; error?: { kind: string } };
        const rBad = badCheck({ a: 7 });
        assertEq(rBad.ok, false, "BigInv false invariant inbound must reject");
        assertEq(rBad.error?.kind, "Taut.Boundary.InvariantViolation", "BigInv false invariant inbound kind");
      },
    },
    {
      id: "nonreg-nestbox-roundtrip",
      run: async (bin) => {
        const src = `module Boundary.NestBox\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=100\npub struct Box(a) { v: a }\npub type NestBox(a) = | NB | NC(Box(a), NestBox((a, a)))\npub export fn id(x: NestBox(Qty)) -> NestBox(Qty) = { x }\n`;
        const built = await buildAndLoad(bin, src, { checkDeterminism: true });
        const fn = built.mod.id as (x: unknown) => { ok: boolean; value?: unknown; error?: { kind: string } };
        const okRes = fn({ tag: "NC", values: [{ v: 5 }, { tag: "NC", values: [{ v: [1, 2] }, { tag: "NB" }] }] });
        assertEq(okRes.ok, true, "NestBox ok round-trip must succeed");
        const badRes = fn({ tag: "NC", values: [{ v: 5 }, { tag: "NC", values: [{ v: [1, 300] }, { tag: "NB" }] }] });
        assertEq(badRes.ok, false, "NestBox bad deep must fail boundary validation");
      },
    },
    {
      id: "nonreg-nestph-roundtrip",
      run: async (bin) => {
        const src = `module Boundary.NestPh\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=100\npub type Phantom(a) = | P1 | P2\npub type NestPh(a) = | Done(Phantom(a)) | More(NestPh((a, a)))\npub export fn id(x: NestPh(Qty)) -> NestPh(Qty) = { x }\n`;
        const built = await buildAndLoad(bin, src, { checkDeterminism: true });
        const fn = built.mod.id as (x: unknown) => { ok: boolean; value?: unknown; error?: { kind: string } };
        const okRes = fn({ tag: "More", value: { tag: "Done", value: "P2" } });
        assertEq(okRes.ok, true, "NestPh ok round-trip must succeed");
        assertEq(JSON.stringify(okRes.value), JSON.stringify({ tag: "More", value: { tag: "Done", value: "P2" } }), "NestPh wire roundtrip must preserve P2 string");
        const badRes = fn({ tag: "More", value: { tag: "Done", value: "P99" } });
        assertEq(badRes.ok, false, "NestPh invalid Phantom variant must fail boundary validation");
      },
    },
    {
      id: "c63-1-if-match-inv-facade",
      run: async (bin) => {
        const src = `module Boundary.C631\nlevel L1\nrealm shared\nimport Core.Text\npub domain Even = Int in 0..=100\n  invariant if (self % 2) == 0 { true } else { false }\npub opaque type Tok = Text\n  invariant match Text.is_empty(self) { true => false, false => true, }\npub struct Pos { x: Int }\n  invariant if self.x > 0 { true } else { false }\npub export fn takeEven(e: Even) -> Even = { e }\npub export fn takeTok(t: Tok) -> Tok = { t }\npub export fn takePos(p: Pos) -> Pos = { p }\n`;
        const built = await buildAndLoad(bin, src, { checkDeterminism: true });
        const takeEven = built.mod.takeEven as (x: number) => { ok: boolean };
        const takeTok = built.mod.takeTok as (x: string) => { ok: boolean };
        const takePos = built.mod.takePos as (x: { x: number }) => { ok: boolean };
        assertEq(takeEven(4).ok, true, "Even(4) must pass");
        assertEq(takeEven(3).ok, false, "Even(3) must fail if-invariant on facade");
        assertEq(takeTok("abc").ok, true, "Tok('abc') must pass");
        assertEq(takeTok("").ok, false, "Tok('') must fail match-invariant on facade");
        assertEq(takePos({ x: 5 }).ok, true, "Pos(5) must pass");
        assertEq(takePos({ x: 0 }).ok, false, "Pos(0) must fail if-invariant on facade");
      },
    },
    {
      id: "c64-3-transitive-3mod-facade",
      run: async (bin) => {
        const proj = mkdtempSync(join(tmpdir(), "c64-3-3mod-"));
        tempDirs.push(proj);
        mkdirSync(join(proj, "src"), { recursive: true });
        writeFileSync(join(proj, "taut.toml"), `[package]\nname = "c643"\nversion = "0.1.0"\n`);
        writeFileSync(join(proj, "src/ModA.tt"), `module ModA\nlevel L1\nrealm shared\npub domain Even = Int in 0..=100\n  invariant if (self % 2) == 0 { true } else { false }\npub struct Pos { x: Int }\n  invariant if self.x > 0 { true } else { false }\npub struct PlainSt { v: Int }\n`);
        writeFileSync(join(proj, "src/ModB.tt"), `module ModB\nlevel L1\nrealm shared\nimport ModA\npub struct WrapDom { e: ModA.Even }\npub struct WrapSt { p: ModA.Pos, pl: ModA.PlainSt }\n`);
        writeFileSync(join(proj, "src/ModC.tt"), `module ModC\nlevel L1\nrealm shared\nimport ModB\npub export fn takeDom(w: ModB.WrapDom) -> ModB.WrapDom = { w }\npub export fn takeSt(w: ModB.WrapSt) -> ModB.WrapSt = { w }\npub export fn bump(w: ModB.WrapSt) -> Int = { w.p.x + w.pl.v }\n`);
        const outDir = join(proj, "out");
        const br = spawnSync(bin, ["build", "--js", "--out", outDir, proj], { encoding: "utf8" });
        assert(br.signal === null && br.status === 0, `c64-3 build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
        const mod = (await import(`${pathToFileURL(join(outDir, "ModC.mjs")).href}?v=${Date.now()}-${Math.random()}`)) as {
          takeDom: (w: { e: number }) => { ok: boolean; value?: { e: number }; error?: { kind: string } };
          takeSt: (w: { p: { x: number }; pl: { v: number } }) => { ok: boolean; value?: unknown; error?: { kind: string } };
          bump: (w: { p: { x: number }; pl: { v: number } }) => { ok: boolean; value?: number; error?: { kind: string } };
        };
        assertEq(mod.takeDom({ e: 4 }).ok, true, "takeDom(4) must pass");
        assertEq(mod.takeDom({ e: 3 }).ok, false, "takeDom(3) must fail ModA.Even invariant");
        assertEq(mod.takeSt({ p: { x: 2 }, pl: { v: 7 } }).ok, true, "takeSt ok must pass");
        assertEq(mod.takeSt({ p: { x: 0 }, pl: { v: 7 } }).ok, false, "takeSt(0) must fail ModA.Pos invariant");
        const br2 = mod.bump({ p: { x: 2 }, pl: { v: 7 } });
        assertEq(br2.ok, true, "bump ok");
        assertEq(br2.value, 9, "bump value == 9");
      },
    },
  ];
}

// =============================================================================
// Main
// =============================================================================

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let binPath: string | null = null;
  let filter: string | null = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--filter" && i + 1 < args.length) filter = args[++i]!;
    else if (!binPath) binPath = a;
    else throw new Error(`Unexpected arg: ${a}`);
  }
  if (!binPath) {
    console.error("Usage: bun run compiler/tests/diff_js_boundary.ts <path-to-tautc> [--filter <substr>]");
    console.error("       node compiler/tests/diff_js_boundary.ts <path-to-tautc> [--filter <substr>]");
    process.exit(2);
  }

  const tests = buildTests().filter((t) => !filter || t.id.includes(filter));
  const started = performance.now();
  let failures = 0;
  try {
    for (const tc of tests) {
      try {
        await tc.run(binPath);
      } catch (err) {
        failures++;
        console.error(`FAIL [${tc.id}]: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
  }

  const elapsedMs = performance.now() - started;
  if (failures > 0) {
    console.error(`FAIL: ${failures}/${tests.length} boundary tests failed (${elapsedMs.toFixed(1)} ms)`);
    process.exit(1);
  }
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        runtime: typeof Bun !== "undefined" ? `bun-${Bun.version}` : `node-${process.version}`,
        totalTests: tests.length,
        elapsedMs: Number(elapsedMs.toFixed(1)),
      },
      null,
      2,
    ),
  );
}

void main();
