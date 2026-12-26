/**
 * Taut Phase 1 — Gate #2 Permanent Differential Probe Suite (`diff_gate2_probes.ts`)
 *
 * Cross-runtime safe on BOTH Bun 1.4.5 (JSC) and Node v26.15.1 (V8).
 *
 * Self-contained permanent regression suite ported from External Review Gate #2
 * (Opus 5.6 High `/tmp/gate2-probes/` + Astra 6.3 XHigh `/tmp/taut-gate2-astra-v2/gate/`):
 *   A. Opus Gate #2 behavioral probes (`p1..p4`, 3-way: Phase 0A vs `taut_interp` vs JS)
 *   B. Opus Gate #2 hostile-JS / generic / deep-tykey / `_internal/` isolation probes
 *   C. Astra Gate #2 modules (`Dec`, `Flow`, `Int32Fold`, `Loop`, `Shadow`, `Contracts`,
 *      `Types`, `Big`, `First`, `Domain`, `Extra`, `Pattern`, `multi`, `brand`)
 *   D. TypeScript NodeNext `.d.mts` consumer check (zero TS7016, zero TS2300, strict
 *      nominal brand separation, cross-module imported types)
 *   E. Real AST-span VLQ v3 sourcemap check on `Billing.Invoice.mjs` (body lines MUST
 *      map to actual `invoice.tt` lines, NOT blank EOF line 58!)
 *
 * Usage:
 *   bun run compiler/tests/diff_gate2_probes.ts <path-to-tautc> [--filter <substr>]
 *   node compiler/tests/diff_gate2_probes.ts <path-to-tautc> [--filter <substr>]
 */

import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TautTrap } from "../../phase0/0a-kernel/src/errors.ts";
import {
  type TautValue,
  runModuleFn,
  runProgramFn,
  vArray,
  vBigInt,
  vBool,
  vDecimal53,
  vDomain,
  vFiniteFloat,
  vFloat64,
  vInt,
  vInt32,
  vRoundingMode,
  vText,
  vWrapInt32,
} from "../../phase0/0a-kernel/src/interpreter.ts";
import { formatDecimal53 } from "../../phase0/0a-kernel/src/numerics.ts";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { typecheckModule, typecheckProgram } from "../../phase0/0a-kernel/src/typecheck.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "phase0/0b-verify/cores");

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

// =============================================================================
// Subprocess & Build Helpers
// =============================================================================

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

function findTscCommand(): string[] {
  const localTsc = resolve(REPO_ROOT, "node_modules/.bin/tsc");
  if (existsSync(localTsc)) return [localTsc];
  return ["bunx", "tsc"];
}

function float64BitsHex(n: number): string {
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  dv.setFloat64(0, n, false);
  return dv.getBigUint64(0, false).toString(16).padStart(16, "0");
}

// =============================================================================
// Value Codec (Phase 0A <-> Tagged JSON <-> JS Public Facade & Internal ABI)
// =============================================================================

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
  | { k: "RoundingMode"; v: string }
  | { k: "Tuple"; v: TaggedVal[] }
  | { k: "Array"; v: TaggedVal[] }
  | { k: "Record"; v: [string, TaggedVal][] }
  | { k: "Struct"; def: string; v: [string, TaggedVal][] }
  | { k: "Domain"; def: string; inner: TaggedVal }
  | { k: "Opaque"; def: string; inner: TaggedVal }
  | { k: "Secret"; inner: TaggedVal }
  | { k: "Variant"; owner: string; tag: string; payload: null | TaggedVal | TaggedVal[] };

type EvalOutcome =
  | { status: "ok"; value: TaggedVal }
  | { status: "fail"; error: TaggedVal }
  | { status: "trap"; kind: string; message: string };

function sortedEntries<T>(entries: Iterable<[string, T]>): [string, T][] {
  return [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function oracleToTagged(v: TautValue): TaggedVal {
  switch (v.kind) {
    case "Int":
      return { k: "Int", v: String(v.value) };
    case "Int32":
      return { k: "Int32", v: String(v.value) };
    case "WrapInt32":
      return { k: "WrapInt32", v: v.value | 0 };
    case "BigInt":
      return { k: "BigInt", v: v.value.toString() };
    case "Decimal53":
      return { k: "Decimal53", c: String(v.coeff), s: v.scale };
    case "DecimalBig":
      return { k: "DecimalBig", c: v.coeff.toString(), s: v.scale };
    case "Float64":
      return { k: "Float64", bits: float64BitsHex(v.value) };
    case "FiniteFloat":
      return { k: "Float64", bits: float64BitsHex(v.value) };
    case "Bool":
      return { k: "Bool", v: v.value };
    case "Text":
      return { k: "Text", v: v.value };
    case "Unit":
      return { k: "Unit" };
    case "Secret":
      return { k: "Secret", inner: oracleToTagged(v.inner) };
    case "Tuple":
      return { k: "Tuple", v: v.elements.map(oracleToTagged) };
    case "Array":
      return { k: "Array", v: v.elements.map(oracleToTagged) };
    case "Record":
      return {
        k: "Record",
        v: sortedEntries([...v.fields.entries()].map(([k, fv]) => [k, oracleToTagged(fv)])),
      };
    case "Struct":
      return {
        k: "Struct",
        def: `${v.moduleName}.${v.name}`,
        v: sortedEntries([...v.fields.entries()].map(([k, fv]) => [k, oracleToTagged(fv)])),
      };
    case "Domain": {
      const inner: TautValue =
        v.inner.kind === "Int"
          ? vInt(v.inner.value)
          : v.inner.kind === "Int32"
            ? vInt32(v.inner.value)
            : v.inner.kind === "BigInt"
              ? vBigInt(v.inner.value)
              : v.inner.kind === "Decimal53"
                ? vDecimal53(v.inner.coeff, v.inner.scale)
                : { kind: "DecimalBig", coeff: v.inner.coeff, scale: v.inner.scale };
      return { k: "Domain", def: `${v.moduleName}.${v.name}`, inner: oracleToTagged(inner) };
    }
    case "Opaque":
      return { k: "Opaque", def: `${v.moduleName}.${v.name}`, inner: oracleToTagged(v.inner) };
    case "Variant": {
      if (v.ownerModule === "Core" && v.ownerName === "RoundingMode") {
        return { k: "RoundingMode", v: v.variant };
      }
      let payload: null | TaggedVal | TaggedVal[] = null;
      if (v.payload.kind === "Tuple") {
        payload =
          v.payload.args.length === 1
            ? oracleToTagged(v.payload.args[0]!)
            : v.payload.args.map(oracleToTagged);
      } else if (v.payload.kind === "Record") {
        payload = {
          k: "Record",
          v: sortedEntries(
            [...v.payload.fields.entries()].map(([k, fv]) => [k, oracleToTagged(fv)]),
          ),
        };
      }
      return { k: "Variant", owner: `${v.ownerModule}.${v.ownerName}`, tag: v.variant, payload };
    }
    default:
      throw new Error(`Unsupported TautValue kind: ${(v as any).kind}`);
  }
}

function valToFacadeArg(v: TautValue): unknown {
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
    case "DecimalBig": {
      const neg = v.coeff < 0n;
      const s = (neg ? -v.coeff : v.coeff).toString().padStart(v.scale + 1, "0");
      const split = s.length - v.scale;
      return `${neg ? "-" : ""}${s.slice(0, split)}.${s.slice(split)}`;
    }
    case "Domain":
      if (v.inner.kind === "Decimal53") return formatDecimal53(v.inner.coeff, v.inner.scale);
      if (v.inner.kind === "DecimalBig") {
        const neg = v.inner.coeff < 0n;
        const s = (neg ? -v.inner.coeff : v.inner.coeff).toString().padStart(v.inner.scale + 1, "0");
        const split = s.length - v.inner.scale;
        return `${neg ? "-" : ""}${s.slice(0, split)}.${s.slice(split)}`;
      }
      return v.inner.value;
    case "Opaque":
    case "Secret":
      return valToFacadeArg(v.inner);
    case "Array":
    case "Tuple":
      return v.elements.map(valToFacadeArg);
    case "Struct":
    case "Record": {
      const o: Record<string, unknown> = {};
      for (const [k, fv] of v.fields) o[k] = valToFacadeArg(fv);
      return o;
    }
    case "Variant":
      if (v.ownerModule === "Core" && v.ownerName === "RoundingMode") return v.variant;
      if (v.payload.kind === "Nullary") return v.variant;
      if (v.payload.kind === "Tuple") {
        return v.payload.args.length === 1
          ? { tag: v.variant, value: valToFacadeArg(v.payload.args[0]!) }
          : { tag: v.variant, values: v.payload.args.map(valToFacadeArg) };
      }
      {
        const o: Record<string, unknown> = { tag: v.variant };
        for (const [k, fv] of v.payload.fields) o[k] = valToFacadeArg(fv);
        return o;
      }
  }
}

const RM_SMI: Record<string, number> = { HalfEven: 0, Floor: 1, Ceil: 2, Trunc: 3 };

function valToInternalArg(v: TautValue): unknown {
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
      return v.coeff;
    case "DecimalBig":
      return v.coeff;
    case "Domain":
      if (v.inner.kind === "Decimal53") return v.inner.coeff;
      if (v.inner.kind === "DecimalBig") return v.inner.coeff;
      return v.inner.value;
    case "Opaque":
    case "Secret":
      return valToInternalArg(v.inner);
    case "Array":
    case "Tuple":
      return v.elements.map(valToInternalArg);
    case "Variant":
      if (v.ownerModule === "Core" && v.ownerName === "RoundingMode") return RM_SMI[v.variant] ?? v.variant;
      return valToFacadeArg(v);
    default:
      return valToFacadeArg(v);
  }
}

function compareJsWithTagged(
  actual: unknown,
  expected: TaggedVal,
  mode: "facade" | "internal",
  path: string,
): string | null {
  switch (expected.k) {
    case "Domain":
    case "Opaque":
      return compareJsWithTagged(actual, expected.inner, mode, path);
    case "Secret":
      if (mode === "facade") {
        return actual === "[REDACTED]" ? null : `${path}: Secret egress expected "[REDACTED]", got ${JSON.stringify(actual)}`;
      }
      return compareJsWithTagged(actual, expected.inner, mode, path);
    case "Unit":
      return actual === undefined ? null : `${path}: expected undefined, got ${String(actual)}`;
    case "Bool":
      return actual === expected.v ? null : `${path}: expected ${expected.v}, got ${String(actual)}`;
    case "Text":
      return actual === expected.v ? null : `${path}: expected ${JSON.stringify(expected.v)}, got ${JSON.stringify(actual)}`;
    case "Int":
    case "Int32":
    case "WrapInt32": {
      const n = Number(expected.v);
      if (typeof actual !== "number") return `${path}: expected number ${n}, got ${typeof actual} ${String(actual)}`;
      if (actual !== n) return `${path}: expected ${n}, got ${actual}`;
      if (n === 0 && !Object.is(actual, 0)) return `${path}: expected +0, got -0`;
      return null;
    }
    case "BigInt": {
      const b = BigInt(expected.v);
      if (typeof actual !== "bigint") return `${path}: expected bigint ${b}n, got ${typeof actual} ${String(actual)}`;
      return actual === b ? null : `${path}: expected ${b}n, got ${actual}n`;
    }
    case "Decimal53": {
      if (mode === "facade") {
        const expStr = formatDecimal53(Number(expected.c), expected.s);
        return actual === expStr ? null : `${path}: expected Decimal53 "${expStr}", got ${JSON.stringify(actual)}`;
      }
      const c = Number(expected.c);
      if (typeof actual !== "number" || actual !== c) return `${path}: expected coeff ${c}, got ${String(actual)}`;
      if (c === 0 && !Object.is(actual, 0)) return `${path}: expected +0 Decimal53, got -0`;
      return null;
    }
    case "DecimalBig": {
      if (mode === "facade") {
        const bi = BigInt(expected.c);
        const neg = bi < 0n;
        const s = (neg ? -bi : bi).toString().padStart(expected.s + 1, "0");
        const split = s.length - expected.s;
        const expStr = `${neg ? "-" : ""}${s.slice(0, split)}.${s.slice(split)}`;
        return actual === expStr ? null : `${path}: expected DecimalBig "${expStr}", got ${JSON.stringify(actual)}`;
      }
      const b = BigInt(expected.c);
      return actual === b ? null : `${path}: expected DecimalBig ${b}n, got ${String(actual)}`;
    }
    case "Float64": {
      if (typeof actual !== "number") return `${path}: expected Float64, got ${typeof actual}`;
      const expBits = expected.bits;
      const gotBits = float64BitsHex(actual);
      // Both quiet NaNs are equal under Float64 total parity
      if (expBits === gotBits) return null;
      if (Number.isNaN(actual)) {
        const buf = new ArrayBuffer(8);
        new DataView(buf).setBigUint64(0, BigInt("0x" + expBits), false);
        if (Number.isNaN(new DataView(buf).getFloat64(0, false))) return null;
      }
      return `${path}: Float64 bits expected ${expBits}, got ${gotBits}`;
    }
    case "RoundingMode":
      return actual === RM_SMI[expected.v] || actual === expected.v ? null : `${path}: expected RoundingMode ${expected.v}, got ${String(actual)}`;
    case "Tuple":
    case "Array":
      if (!Array.isArray(actual)) return `${path}: expected array, got ${typeof actual}`;
      if (actual.length !== expected.v.length) return `${path}: len expected ${expected.v.length}, got ${actual.length}`;
      for (let i = 0; i < expected.v.length; i++) {
        const e = compareJsWithTagged(actual[i], expected.v[i]!, mode, `${path}[${i}]`);
        if (e) return e;
      }
      return null;
    case "Record":
    case "Struct": {
      if (typeof actual !== "object" || actual === null) return `${path}: expected object, got ${String(actual)}`;
      const obj = actual as Record<string, unknown>;
      for (const [k, fv] of expected.v) {
        const key = Object.hasOwn(obj, k) ? k : Object.hasOwn(obj, `$${k}`) ? `$${k}` : k;
        if (!Object.hasOwn(obj, key)) return `${path}: missing field ${k}`;
        const e = compareJsWithTagged(obj[key], fv, mode, `${path}.${k}`);
        if (e) return e;
      }
      return null;
    }
    case "Variant": {
      const qual = `${expected.owner}.${expected.tag}`;
      if (expected.payload === null) {
        if (typeof actual === "string") {
          return actual === expected.tag || actual === qual ? null : `${path}: expected ${expected.tag}, got ${actual}`;
        }
        if (typeof actual === "number") return actual >= 0 ? null : `${path}: expected SMI, got ${actual}`;
        if (typeof actual === "object" && actual !== null) {
          const o = actual as Record<string, unknown>;
          const tag = o._kind ?? o.kind ?? o.tag ?? o._tag;
          return tag === expected.tag || tag === qual ? null : `${path}: expected tag ${expected.tag}, got ${String(tag)}`;
        }
        return `${path}: expected variant ${expected.tag}, got ${String(actual)}`;
      }
      if (typeof actual !== "object" || actual === null) return `${path}: expected variant object ${expected.tag}`;
      const o = actual as Record<string, unknown>;
      const tag = o._kind ?? o.kind ?? o.tag ?? o._tag;
      if (tag !== expected.tag && tag !== qual) return `${path}: expected tag ${expected.tag}, got ${String(tag)}`;
      if (!Array.isArray(expected.payload) && expected.payload.k === "Record") {
        const det = typeof o.details === "object" && o.details !== null ? o.details : o;
        return compareJsWithTagged(det, expected.payload, mode, path);
      }
      const args = Array.isArray(expected.payload) ? expected.payload : [expected.payload];
      for (let i = 0; i < args.length; i++) {
        const val = Object.hasOwn(o, `_${i}`)
          ? o[`_${i}`]
          : Array.isArray(o.values)
            ? o.values[i]
            : Array.isArray(o.details)
              ? o.details[i]
              : i === 0 && Object.hasOwn(o, "value")
                ? o.value
                : undefined;
        const e = compareJsWithTagged(val, args[i]!, mode, `${path}[${i}]`);
        if (e) return e;
      }
      return null;
    }
  }
}

function evalOracle(src: string, fnName: string, args: TautValue[], checkContracts = true): EvalOutcome | "REJECT" {
  let checked;
  try {
    checked = typecheckModule(parseModule(src));
  } catch {
    return "REJECT";
  }
  try {
    const out = runModuleFn(checked, fnName, args, { checkContracts });
    if (out.ok) return { status: "ok", value: oracleToTagged(out.value) };
    return { status: "fail", error: oracleToTagged(out.error) };
  } catch (err) {
    if (err instanceof TautTrap) return { status: "trap", kind: err.kind, message: err.message };
    throw err;
  }
}

function isTrapKindCompat(oracleKind: string, jsKind: string): boolean {
  if (oracleKind === jsKind) return true;
  // Boundary-wrapped traps carry `Taut.Boundary.` prefix
  if (jsKind === `Taut.Boundary.${oracleKind}`) return true;
  return false;
}

// =============================================================================
// Base64-VLQ Sourcemap Line Resolver (cross-runtime safe, no Bun quirk)
// =============================================================================

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_IDX = new Map<string, number>();
for (let i = 0; i < B64.length; i++) B64_IDX.set(B64[i]!, i);

function decodeVlq(seg: string): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < seg.length) {
    let res = 0;
    let shift = 0;
    let cont = true;
    while (cont) {
      const d = B64_IDX.get(seg[i++]!);
      if (d === undefined) fail(`invalid VLQ char in ${seg}`);
      cont = (d & 32) !== 0;
      res += (d & 31) << shift;
      shift += 5;
    }
    out.push((res & 1) ? -(res >> 1) : res >> 1);
  }
  return out;
}

function findMappedSrcLine(mapJson: { mappings: string }, genLine0: number): number | null {
  const lines = mapJson.mappings.split(";");
  let srcLine = 0;
  let lastForTarget: number | null = null;
  for (let l = 0; l <= genLine0 && l < lines.length; l++) {
    const line = lines[l]!;
    if (!line) continue;
    for (const seg of line.split(",")) {
      if (!seg) continue;
      const fields = decodeVlq(seg);
      if (fields.length >= 4) {
        srcLine += fields[2]!;
        if (l === genLine0 && lastForTarget === null) lastForTarget = srcLine;
      }
    }
  }
  return lastForTarget;
}

// =============================================================================
// Test Registry
// =============================================================================

interface Gate2Case {
  id: string;
  run: (bin: string) => Promise<void>;
}

const tempDirs: string[] = [];
let seq = 0;

function makeTempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

async function buildStdin(bin: string, src: string, specs = false): Promise<{ outDir: string; modName: string; mod: Record<string, any>; js: string; dts: string; dtsPath: string; mapRaw: string }> {
  const outDir = makeTempDir("taut-g2-");
  const args = ["build", "--js", "--json", "--out", outDir, "--stdin"];
  if (specs) args.splice(2, 0, "--runtime-check-specs");
  const p = runTautc(bin, args, src);
  assert(p.signal === null && p.status === 0, `build --js failed: ${(p.stderr || p.stdout).slice(0, 300)}`);
  const meta = JSON.parse(p.stdout.trim()) as { ok: boolean; modules?: Array<{ name: string }>; diagnostics?: unknown[] };
  assert(meta.ok, `build --js ok=false: ${JSON.stringify(meta.diagnostics)}`);
  const modName = meta.modules![0]!.name;
  const jsPath = join(outDir, `${modName}.mjs`);
  const dtsPath = existsSync(join(outDir, `${modName}.d.mts`))
    ? join(outDir, `${modName}.d.mts`)
    : join(outDir, `${modName}.d.ts`);
  const mapPath = join(outDir, `${modName}.mjs.map`);
  const mod = (await import(`${pathToFileURL(jsPath).href}?v=${Date.now()}-${seq++}`)) as Record<string, any>;
  return {
    outDir,
    modName,
    mod,
    js: readFileSync(jsPath, "utf8"),
    dts: existsSync(dtsPath) ? readFileSync(dtsPath, "utf8") : "",
    dtsPath,
    mapRaw: existsSync(mapPath) ? readFileSync(mapPath, "utf8") : "",
  };
}

async function run3WayCase(
  bin: string,
  id: string,
  src: string,
  fnName: string,
  args: TautValue[],
  opts: { isExport?: boolean; specs?: boolean; skipNativeEval?: boolean } = {},
): Promise<void> {
  const oracle = evalOracle(src, fnName, args, opts.specs ?? true);
  if (oracle === "REJECT") {
    fail(`[${id}] probe rejected by frozen Phase 0A oracle (no silent skips allowed!)`);
  }

  // Native Blood `taut_interp` comparison (3-way: Phase 0A vs taut_interp vs JS)
  const modMatch = src.match(/^\s*module\s+([A-Za-z0-9_.]+)/m);
  const modNameForEval = modMatch?.[1];
  if (modNameForEval && !opts.skipNativeEval) {
    const argsJson = JSON.stringify(args.map(oracleToTagged));
    const evFlags = ["__diff-eval", "--stdin", "--fn", `${modNameForEval}.${fnName}`, "--args", argsJson];
    if (opts.specs === false) evFlags.push("--no-contracts");
    const ev = runTautc(bin, evFlags, src);
    assert(ev.signal === null && ev.status === 0, `[${id}] __diff-eval crashed: ${(ev.stderr || ev.stdout).slice(0, 200)}`);
    const nativeRes = JSON.parse(ev.stdout.trim()) as EvalOutcome;
    if (nativeRes.status !== oracle.status) {
      fail(`[${id}] native interp status mismatch: oracle=${JSON.stringify(oracle)} vs native=${JSON.stringify(nativeRes)}`);
    } else if (oracle.status === "ok" && nativeRes.status === "ok") {
      if (JSON.stringify(oracle.value) !== JSON.stringify(nativeRes.value)) {
        fail(`[${id}] native interp value mismatch: oracle=${JSON.stringify(oracle.value)} vs native=${JSON.stringify(nativeRes.value)}`);
      }
    } else if (oracle.status === "trap" && nativeRes.status === "trap") {
      if (!isTrapKindCompat(oracle.kind, nativeRes.kind)) {
        fail(`[${id}] native interp trap mismatch: oracle=${oracle.kind} vs native=${nativeRes.kind}`);
      }
    }
  }

  let built: Awaited<ReturnType<typeof buildStdin>>;
  try {
    built = await buildStdin(bin, src, opts.specs ?? false);
  } catch (err) {
    const e = err as { kind?: string; name?: string; message?: string };
    const jsKind = e.kind ?? e.name ?? "Unknown";
    if (oracle.status === "trap" && isTrapKindCompat(oracle.kind, jsKind)) return;
    fail(`[${id}] module load threw ${jsKind} (${e.message ?? ""}) vs oracle=${JSON.stringify(oracle)}`);
  }
  const isExport = opts.isExport ?? new RegExp(`pub\\s+export\\s+fn\\s+${fnName}\\b`).test(src);
  let targetMod = built.mod;
  if (!isExport && typeof targetMod[fnName] !== "function") {
    const intPath = join(built.outDir, "_internal", `${built.modName}.mjs`);
    if (existsSync(intPath)) {
      targetMod = (await import(`${pathToFileURL(intPath).href}?v=${Date.now()}-${seq++}`)) as Record<string, any>;
    }
  }
  const fn = targetMod[fnName];
  assert(typeof fn === "function", `[${id}] missing export ${fnName}`);

  const mode = isExport ? "facade" : "internal";
  const jsArgs = args.map((a) => (isExport ? valToFacadeArg(a) : valToInternalArg(a)));

  let got: EvalOutcome;
  try {
    const res = fn(...jsArgs);
    if (isExport && typeof res === "object" && res !== null && "ok" in res) {
      if (res.ok) {
        if (oracle.status !== "ok") fail(`[${id}] oracle=${oracle.status}, JS facade returned ok=${JSON.stringify(res.value)}`);
        const err = compareJsWithTagged(res.value, oracle.value, "facade", "res");
        if (err) fail(`[${id}] JS facade mismatch: ${err}`);
        return;
      }
      const errObj = res.error as { kind?: string; details?: unknown };
      const kind = errObj?.kind ?? "";
      if (oracle.status === "trap") {
        if (isTrapKindCompat(oracle.kind, kind)) return;
        fail(`[${id}] oracle trap=${oracle.kind}, JS facade error=${kind}`);
      }
      if (oracle.status === "fail") {
        const expErr = oracle.error;
        if (expErr.k === "Variant") {
          const qual = `${expErr.owner}.${expErr.tag}`;
          if (kind === qual || kind === expErr.tag) return;
        }
        fail(`[${id}] oracle fail=${JSON.stringify(oracle.error)}, JS facade error=${kind}`);
      }
      fail(`[${id}] oracle ok=${JSON.stringify(oracle.value)}, JS facade error=${kind}`);
    }
    if (typeof res === "object" && res !== null && (res as any)._fail === true) {
      if (oracle.status !== "fail") fail(`[${id}] oracle=${oracle.status}, JS internal returned _Fail`);
      return;
    }
    got = { status: "ok", value: { k: "Unit" } };
    if (oracle.status !== "ok") {
      fail(`[${id}] oracle=${oracle.status} (${oracle.status === "trap" ? oracle.kind : "fail"}), JS returned ok=${String(res)}`);
    }
    const err = compareJsWithTagged(res, oracle.value, mode, "res");
    if (err) fail(`[${id}] JS internal mismatch: ${err}`);
  } catch (err) {
    const e = err as { kind?: string; name?: string; message?: string };
    got = { status: "trap", kind: e.kind ?? e.name ?? "Unknown", message: e.message ?? String(err) };
    if (oracle.status !== "trap") {
      fail(`[${id}] oracle=${oracle.status}, JS trapped ${got.kind}: ${got.message}`);
    }
    if (!isTrapKindCompat(oracle.kind, got.kind)) {
      fail(`[${id}] trap kind mismatch: oracle=${oracle.kind}, JS=${got.kind} (${got.message})`);
    }
  }
  void got;
}

// =============================================================================
// Suite Definitions
// =============================================================================

function buildCases(): Gate2Case[] {
  const cases: Gate2Case[] = [];
  const add = (id: string, run: (bin: string) => Promise<void>) => cases.push({ id, run });

  // ---------------------------------------------------------------------------
  // Section A: Astra Gate #2 Fixtures (3-way parity)
  // ---------------------------------------------------------------------------
  const ASTRA_DEC = `module Arithmetic
level L3
realm shared
import Core.Decimal
import Core.Array

pub domain Price = Decimal53(2) in 0.00d..=20_000_000_000_000.00d
pub fn triple(x: Price) -> Decimal53(2) = { Decimal.mul_int(x + x + x, 3) }
pub fn triple_let(x: Price) -> Decimal53(2) = { let y = x + x + x
  Decimal.mul_int(y, 3) }
pub fn calc() -> Decimal53(2) = { triple(x: Price.max) }
pub fn decfold(xs: Array(Int)) -> Decimal53(2) = { Array.fold(xs, init: 90071992547409.91d, step: fn(a, x) => a + 0.01d) }
pub fn signed(x: Price) -> Decimal53(2) = { Decimal.mul_int(x - x - x, 0) }
pub fn check_scale(x: Decimal53(2), y: Decimal53(2)) -> Bool = { Decimal.div(x, divisor: y, to: 1, round: Floor) == 0.5d }
`;
  add("astra/dec-calc-overflow", (b) => run3WayCase(b, "astra/dec-calc", ASTRA_DEC, "calc", []));
  add("astra/dec-triple-let-overflow", (b) => run3WayCase(b, "astra/dec-triple-let", ASTRA_DEC, "triple_let", [vDomain("Arithmetic", "Price", vDecimal53(2_000_000_000_000_000, 2))]));
  add("astra/dec-fold-overflow", (b) => run3WayCase(b, "astra/dec-fold", ASTRA_DEC, "decfold", [vArray([vInt(1)])]));
  add("astra/dec-signed-neg-zero", (b) => run3WayCase(b, "astra/dec-signed", ASTRA_DEC, "signed", [vDomain("Arithmetic", "Price", vDecimal53(100, 2))]));
  add("astra/dec-check-scale-to-1", (b) => run3WayCase(b, "astra/dec-scale", ASTRA_DEC, "check_scale", [vDecimal53(100, 2), vDecimal53(200, 2)]));

  const ASTRA_FLOW = `module Flow
level L3
realm shared
import Core.Array
pub error E = | Boom
pub fn bad() -> Int fails E = { fail Boom }
pub fn pair(a: Int, b: Int) -> Int = a - b
pub fn cbv() -> Int fails E = pair(a: 1 / 0, b: bad()?)
pub fn bool_bad() -> Bool fails E = { fail Boom }
pub fn short() -> Bool fails E = false && bool_bad()?
pub fn divide(x: Int) -> Array(Int) = [1 / x]
pub fn ordered() -> Int = { Array.fold(divide(x: 0), init: 9007199254740991 + 1, step: fn(a,x) => a + x) }
pub fn positive(x: Int) -> Int requires x > 0 = x
pub fn call() -> Int = positive(x: 0)
pub fn cap(xs: Array(Int), n: Int) -> Int requires 10 / n > 0 && Array.len(xs) <= 1 = n
pub fn wrong(x: Int) -> Int ensures match outcome { Ok(y) => y > x, Fail(_) => false } = x
pub fn call_wrong() -> Int = wrong(x: 2)
pub fn nested(xs: Array(Int)) -> Int = { 10 + Array.fold(xs, init: 0, step: fn(a, x) => a + x) }
`;
  add("astra/flow-cbv", (b) => run3WayCase(b, "astra/flow-cbv", ASTRA_FLOW, "cbv", []));
  add("astra/flow-short-circuit", (b) => run3WayCase(b, "astra/flow-short", ASTRA_FLOW, "short", []));
  add("astra/flow-fold-ordered", (b) => run3WayCase(b, "astra/flow-ordered", ASTRA_FLOW, "ordered", []));
  add("astra/flow-call-pre", (b) => run3WayCase(b, "astra/flow-call", ASTRA_FLOW, "call", [], { specs: true }));
  add("astra/flow-cap-no-hoist-after-div", (b) => run3WayCase(b, "astra/flow-cap", ASTRA_FLOW, "cap", [vArray([vInt(1), vInt(2)]), vInt(0)], { specs: true }));
  add("astra/flow-call-post", (b) => run3WayCase(b, "astra/flow-wrong", ASTRA_FLOW, "call_wrong", [], { specs: true }));
  add("astra/flow-nested-expr-fold", (b) => run3WayCase(b, "astra/flow-nested", ASTRA_FLOW, "nested", [vArray([vInt(2), vInt(3)])]));

  const ASTRA_I32FOLD = `module Int32Fold
level L3
realm shared
import Core.Array
pub fn fold(xs: Array(Int)) -> Int32 = { Array.fold(xs, init: 2147483647, step: fn(a,x) => a + 1) }
`;
  add("astra/int32-fold-overflow", (b) => run3WayCase(b, "astra/i32fold", ASTRA_I32FOLD, "fold", [vArray([vInt(0)])]));

  const ASTRA_SHADOW = `module Shadow
level L3
realm shared
import Core.Array
pub fn shadow(xs: Array(Int)) -> Int = {
  let x = Array.fold(xs, init: 0, step: fn(acc, x) => acc + x)
  x
}
`;
  add("astra/shadow-fold-dest", (b) => run3WayCase(b, "astra/shadow", ASTRA_SHADOW, "shadow", [vArray([vInt(2), vInt(3)])]));

  const ASTRA_LOOP = `module Loop
level L3
realm shared
import Core.Array
pub domain Positive = Int32 in 0..=2147483647
pub fn more(xs: Array(Int)) -> Positive = { Array.fold(xs, init: Positive.max, step: fn(a, x) => a + Positive.max) }
pub domain Amount = Int in 0..=9007199254740991
pub fn underflow(xs: Array(Amount)) -> Amount = { Array.fold(xs, init: Amount.zero, step: fn(a, x) => a + (x - Amount.max)) }
pub fn recurse(n: Int, p: (Int, fn(Int) -> Int)) -> Int = {
  if n == 0 { let (_, f) = p
    f(0) } else { recurse(n: n - 1, p: (0, fn(y: Int) => y + n)) }
}
pub fn test(n: Int) -> Int = recurse(n: n, p: (0, fn(z: Int) => z))
`;
  add("astra/loop-more-overflow", (b) => run3WayCase(b, "astra/loop-more", ASTRA_LOOP, "more", [vArray([vInt(1)])]));
  add("astra/loop-underflow", (b) => run3WayCase(b, "astra/loop-under", ASTRA_LOOP, "underflow", [vArray([vDomain("Loop", "Amount", vInt(0)), vDomain("Loop", "Amount", vInt(0))])]));
  add("astra/loop-closure-in-tuple", (b) => run3WayCase(b, "astra/loop-tuple", ASTRA_LOOP, "test", [vInt(5)]));

  const ASTRA_CONTRACTS = `module Contracts
level L3
realm shared
pub domain Small = Int in 0..=10
pub struct Range { lo: Small, hi: Small }
  invariant self.lo <= self.hi
pub fn inside(x: Small) -> Int requires (Range { lo: x, hi: Small.zero }).lo == x = 0
pub fn narrow(x: Small) -> Small = { let y = x + x
  Small.from_int(y) }
pub fn late(x: Small) -> Int = { let p = Range { lo: Small.zero, hi: x + x }
  1 }
`;
  add("astra/contracts-struct-inv-in-req", (b) => run3WayCase(b, "astra/ctr-inside", ASTRA_CONTRACTS, "inside", [vDomain("Contracts", "Small", vInt(10))], { specs: true }));
  add("astra/contracts-narrow-from-int", (b) => run3WayCase(b, "astra/ctr-narrow", ASTRA_CONTRACTS, "narrow", [vDomain("Contracts", "Small", vInt(10))]));
  add("astra/contracts-field-narrow", (b) => run3WayCase(b, "astra/ctr-late", ASTRA_CONTRACTS, "late", [vDomain("Contracts", "Small", vInt(10))]));

  const ASTRA_FIRST = `module First
level L3
realm shared
import Core.Decimal
import Core.Float64
pub fn cmp(a: Float64, b: Float64) -> Int = { Float64.total_cmp(lhs: a, rhs: b) }
pub fn wrap_lit() -> WrapInt32 = 4294967295
pub fn big_lit() -> BigInt = 9007199254740993
pub fn wrap_req(x: WrapInt32) -> WrapInt32 requires x + 1 > x = x
pub fn scaled() -> Decimal53(2) = { Decimal.mul(1.500d, 2.00d, to: 2, round: HalfEven) }
`;
  const NEG_QNAN = (() => {
    const b = new ArrayBuffer(8);
    const dv = new DataView(b);
    dv.setBigUint64(0, 0xfff8000000000000n, false);
    return dv.getFloat64(0, false);
  })();
  add("astra/first-nan-cmp", (b) => run3WayCase(b, "astra/first-nan", ASTRA_FIRST, "cmp", [vFloat64(NEG_QNAN), vFloat64(Number.NaN)]));
  add("astra/first-wrap-lit", (b) => run3WayCase(b, "astra/first-wlit", ASTRA_FIRST, "wrap_lit", []));
  add("astra/first-big-lit", (b) => run3WayCase(b, "astra/first-blit", ASTRA_FIRST, "big_lit", []));
  add("astra/first-wrap-req", (b) => run3WayCase(b, "astra/first-wreq", ASTRA_FIRST, "wrap_req", [vWrapInt32(2147483647)], { specs: true }));
  add("astra/first-scaled-mul", (b) => run3WayCase(b, "astra/first-scaled", ASTRA_FIRST, "scaled", []));

  const ASTRA_BIG = `module Big
level L3
realm shared
import Core.Decimal
pub fn mul(x: DecimalBig(2), y: DecimalBig(2), m: RoundingMode) -> DecimalBig(2) = Decimal.mul(x, y, to: 2, round: m)
pub fn div(x: DecimalBig(2), y: DecimalBig(2), m: RoundingMode) -> DecimalBig(2) = Decimal.div(x, divisor: y, to: 2, round: m)
pub fn imul(x: DecimalBig(2), n: BigInt) -> DecimalBig(2) = Decimal.mul_int(x, n)
`;
  add("astra/decimal-big-end-to-end", (b) =>
    run3WayCase(b, "astra/big-mul", ASTRA_BIG, "mul", [
      { kind: "DecimalBig", coeff: 12345678901234567890n, scale: 2 },
      { kind: "DecimalBig", coeff: 250n, scale: 2 },
      vRoundingMode("HalfEven"),
    ]),
  );

  const ASTRA_DOMAIN = `module Domain
level L3
realm shared
pub domain Tiny = Int in 0..=10
pub fn bound(x: Tiny) -> Int = { let y: Tiny = x + x
  3 }
`;
  add("astra/domain-let-narrow", (b) => run3WayCase(b, "astra/domain-let", ASTRA_DOMAIN, "bound", [vDomain("Domain", "Tiny", vInt(6))]));

  const ASTRA_EXTRA = `module Extra
level L3
realm shared
pub error Problem = | Nope
pub fn guarded(n: Int) -> Int requires n > 0 = if n == 0 { 1 } else { guarded(n: n - 1) }
pub fn capture(n: Int, prev: fn(Int) -> Int) -> Int = {
  if n == 0 { prev(0) } else { capture(n: n - 1, prev: fn(y: Int) => n + y) }
}
pub fn direct(n: Int) -> Int = capture(n: n, prev: fn(y: Int) => y)
pub fn problem() -> Int fails Problem = { fail Nope }
pub fn recover() -> Int = { try { 1 + problem()? } catch { Nope => 19 } }
`;
  add("astra/extra-tail-guarded", (b) => run3WayCase(b, "astra/extra-guarded", ASTRA_EXTRA, "guarded", [vInt(1)], { specs: true }));
  add("astra/extra-direct-capture", (b) => run3WayCase(b, "astra/extra-capture", ASTRA_EXTRA, "direct", [vInt(5)]));
  add("astra/extra-recover", (b) => run3WayCase(b, "astra/extra-recover", ASTRA_EXTRA, "recover", []));

  const ASTRA_PATTERN = `module Pattern
level L3
realm shared
pub type Token = | Num(BigInt) | Empty
pub fn variant(n: BigInt) -> Int = {
  match Num(n) { Num(9007199254740993) => 1, Num(_) | Empty => 0, }
}
pub fn post(n: Int) -> Int ensures match outcome { Ok(1) => true, Ok(_) | Fail(_) => false } = n
pub type Item = | Point { x: Int, y: Int } | Dot { z: Int } | Other
pub fn named() -> Int = {
  let p = Point { y: 2, x: 1 }
  match p { Point { x: n, .. } | Dot { z: n } => n, Other => 0, }
}
`;
  add("astra/pattern-bigint-variant", (b) => run3WayCase(b, "astra/pat-big", ASTRA_PATTERN, "variant", [vBigInt(9007199254740993n)]));
  add("astra/pattern-post-ok-1", (b) => run3WayCase(b, "astra/pat-post", ASTRA_PATTERN, "post", [vInt(1)], { specs: true }));
  add("astra/pattern-named-field-order", (b) => run3WayCase(b, "astra/pat-named", ASTRA_PATTERN, "named", []));

  // ---------------------------------------------------------------------------
  // Section B: Opus Gate #2 Probes (critical `p1..p4` + security `b/` + `hostile`)
  // ---------------------------------------------------------------------------
  const E = `pub error E =
  | Bad
  | Other(Int)
fn chk(n: Int) -> Int fails E = {
  if n < 0 { fail Bad }
  n
}
`;
  const opusQuick: Array<[string, string, TautValue[], boolean?]> = [
    ["opus/and-try-neg", `${E}pub export fn main(n: Int) -> Int fails E = { if n >= 0 && chk(n: n)? > 10 { 1 } else { 2 } }`, [vInt(-5)]],
    ["opus/or-try-neg", `${E}pub export fn main(n: Int) -> Bool fails E = { n < 0 || chk(n: n)? > 10 }`, [vInt(-5)]],
    ["opus/let-if-fail", `${E}pub export fn main(n: Int) -> Int fails E = { let x = if n < 0 { fail Bad } else { n }
  7 }`, [vInt(-5)]],
    ["opus/let-match-fail", `${E}pub export fn main(n: Int) -> Int fails E = { let x = match n { 0 => fail Bad, k => k, }
  7 }`, [vInt(0)]],
    ["opus/let-block-try", `${E}pub export fn main(n: Int) -> Int fails E = { let x = { let y = chk(n: n)?
  y + 1 }
  7 }`, [vInt(-5)]],
    ["opus/eval-order-try", `${E}pub export fn main(n: Int) -> Int fails E = { (1 / n) + chk(n: 0 - 1)? }`, [vInt(0)]],
    ["opus/fold-w32", `import Core.Array\npub export fn main(n: Int) -> WrapInt32 = { let z: WrapInt32 = 0\n  Array.fold([1, 2, n], init: z, step: fn(a, x) => a + 2000000000) }`, [vInt(3)]],
    ["opus/fold-i32", `import Core.Array\npub export fn main(n: Int) -> Int32 = { Array.fold([1, 2, n], init: 0, step: fn(a, x) => a + 2000000000) }`, [vInt(3)]],
    ["opus/fold-spread", `import Core.Array\npub struct Acc { n: Int, s: Int }\npub export fn main(n: Int) -> Int = { let r = Array.fold([1, 2, n], init: Acc { n: 0, s: 0 }, step: fn(a, x) => Acc { ..a, s: a.s + x })\n  r.s }`, [vInt(3)]],
    ["opus/err-field-order", `pub type S = | R { w: Int, h: Int } | Q\npub export fn main(n: Int) -> Int = { let r = R { h: 1, w: n }\n  match r { R { w, h } => w * 100 + h, Q => 0, } }`, [vInt(5)]],
    ["opus/reserved-field", `pub struct S { class: Int, delete: Int }\npub export fn main(n: Int) -> Int = { let s = S { class: n, delete: 1 }\n  s.class }`, [vInt(5)]],
    ["opus/count-by", `import Core.Array\npub export fn main(n: Int) -> Int = { Array.count_by([1, n], fn(x) => x > 1) }`, [vInt(5)]],
    ["opus/ret-narrow", `pub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Qty = { let a = Qty.from_int(n)\n  a + a }`, [vInt(60)]],
    ["opus/arg-narrow", `pub domain Qty = Int in 0..=100\nfn f(q: Qty) -> Qty = { q }\npub export fn main(n: Int) -> Qty = { let a = Qty.from_int(n)\n  f(q: a + a) }`, [vInt(60)]],
    ["opus/variant-narrow", `pub domain Qty = Int in 0..=100\npub type V = | X(Qty) | Y\npub export fn main(n: Int) -> V = { let a = Qty.from_int(n)\n  X(a + a) }`, [vInt(60)]],
    ["opus/mul-lit-scale", `import Core.Decimal\npub export fn main(n: Int) -> Decimal53(2) = { Decimal.mul(1.50d, 1.5000d, to: 2, round: HalfEven) }`, [vInt(3)]],
    ["opus/div-lit-scale", `import Core.Decimal\npub export fn main(n: Int) -> Decimal53(2) = { Decimal.div(1.50d, divisor: 0.3333d, to: 2, round: HalfEven) }`, [vInt(3)]],
    ["opus/map-float-div", `import Core.Array\npub export fn main(n: Int) -> Float64 = { let ys = Array.map([3.0, 2.5], fn(x) => x / (x + x))\n  Array.get(ys, 0) }`, [vInt(1)]],
    ["opus/text-cmp-payload", `pub type Opt = | Some(Text, Text) | None\npub export fn main(a: Text, b: Text) -> Bool = { let o = Some(a, b)\n  match o { Some(x, y) => x < y, None => false, } }`, [vText("\u{FF5E}"), vText("\u{1F600}")]],
    ["opus/big-cmp-lit", `pub export fn main(n: BigInt) -> Bool = { n == 5 }`, [vBigInt(5n)]],
    ["opus/opt-big-payload", `pub type Opt = | Some(BigInt) | None\npub export fn main(n: BigInt) -> BigInt = { let o = Some(n)\n  match o { Some(x) => x + x, None => n, } }`, [vBigInt(5n)]],
    ["opus/arr-build-push", `import Core.Array\npub export fn main(n: Int) -> Array(Int) = { Array.build(fn(b) => { ArrayBuilder.push(b, n)\n  ArrayBuilder.push(b, ArrayBuilder.len(b)) }) }`, [vInt(1)]],
    ["opus/tail-in-block", `fn f(n: Int) -> Int = { if n <= 0 { 0 } else { let y = { let z = n - 1\n  f(n: if z > 3 { 0 } else { 0 }) }\n  f(n: n - 1 + y) } }\npub export fn main(n: Int) -> Int = { f(n: n) }`, [vInt(5)]],
  ];
  for (const [id, body, args, specs] of opusQuick) {
    const pascal = id
      .split(/[^A-Za-z0-9]+/)
      .filter((s) => s.length > 0)
      .map((s) => s[0]!.toUpperCase() + s.slice(1))
      .join("");
    const modName = `P.${pascal}`;
    const src = `module ${modName}\nlevel L1\nrealm shared\n\n${body}\n`;
    add(id, (b) => run3WayCase(b, id, src, "main", args, { isExport: true, specs: specs ?? true }));
  }

  add("opus/arr-build-try-unhandled-parity", async (b) => {
    const src = `module P.OpusArrBuildTry
level L1
realm shared
import Core.Array
${E}pub export fn main(n: Int) -> Array(Int) fails E = { Array.build(fn(b) => { b.push(chk(n: n)?) }) }
`;
    let oracleCode = "";
    try {
      typecheckModule(parseModule(src));
    } catch (err) {
      oracleCode = (err as { code?: string }).code ?? "";
    }
    assertEq(oracleCode, "UnhandledFailure", "Phase 0A must reject Array.build callback `?` with UnhandledFailure");
    const p = runTautc(b, ["__diff-typecheck", "--stdin"], src);
    assertEq(p.status, 0, `__diff-typecheck crashed: ${p.stderr}`);
    const j = JSON.parse(p.stdout.trim()) as { ok: boolean; diagnostics: Array<{ code: string }> };
    assertEq(j.ok, false, "tautc must reject Array.build callback `?`");
    assert(
      j.diagnostics.some((d) => d.code === "UnhandledFailure"),
      `expected UnhandledFailure diagnostic, got ${JSON.stringify(j.diagnostics)}`,
    );
  });

  // Generic Secret redaction + Alias immutability + 100k RecList + Deep 26-level tyKey + _internal/ isolation
  add("opus/generic-secret-and-alias-freeze", async (b) => {
    const built = await buildStdin(
      b,
      `module Sec.Gen
level L1
realm shared
import Core.Array

pub struct S { t: Secret(Text), n: Int }
pub type O(a) = | Some(a) | None
pub struct Bx(a) { v: a }
let cached: Array(Int) = [1, 2, 3]

pub export fn f(t: Secret(Text)) -> O(Secret(Text)) = { Some(t) }
pub export fn g(t: Secret(Text)) -> Bx(Secret(Text)) = { Bx { v: t } }
pub export fn h(t: S) -> O(S) = { Some(t) }
pub export fn aliased() -> Bx(Array(Int)) = { Bx { v: cached } }
pub export fn sum_cached() -> Int = { Array.len(cached) }
`,
    );
    const rf = built.mod.f("hunter2");
    assert(!JSON.stringify(rf).includes("hunter2"), `Opt(Secret(Text)) leaked secret: ${JSON.stringify(rf)}`);
    const rg = built.mod.g("hunter2");
    assert(!JSON.stringify(rg).includes("hunter2"), `Bx(Secret(Text)) leaked secret: ${JSON.stringify(rg)}`);
    const rh = built.mod.h({ t: "hunter2", n: 1 });
    assert(!JSON.stringify(rh).includes("hunter2"), `Opt(S) leaked secret: ${JSON.stringify(rh)}`);
    assert(Object.isFrozen(rh.value.value), "Opt(S) payload must be frozen");

    const ra = built.mod.aliased();
    assert(Object.isFrozen(ra.value.v), "aliased array must be frozen on egress");
    let threw = false;
    try {
      ra.value.v.length = 0;
    } catch {
      threw = true;
    }
    assert(threw, "truncating aliased array must throw TypeError");
    assertEq(built.mod.sum_cached().value, 3, "internal cached array intact");
  });

  add("opus/deep-26-tykey-no-collapse", async (b) => {
    const nest = (n: number, t: string) => "Array(".repeat(n) + t + ")".repeat(n);
    const nv = (n: number, v: unknown): unknown => {
      for (let i = 0; i < n; i++) v = [v];
      return v;
    };
    const built = await buildStdin(
      b,
      `module Deep.Key
level L1
realm shared
pub export fn main(o: (${nest(26, "Int")}, ${nest(26, "Text")})) -> (${nest(26, "Int")}, ${nest(26, "Text")}) = { o }
`,
    );
    assertEq(built.mod.main([nv(26, 1), nv(26, "a")]).ok, true, "deep26 valid");
    assertEq(built.mod.main([nv(26, 1), nv(26, 2)]).ok, false, "deep26 invalid number for Text must reject");
  });

  add("opus/rec-list-100k-via-record", async (b) => {
    const built = await buildStdin(
      b,
      `module Rec.List100k
level L1
realm shared
pub type L = | Cons { v: Int, rest: { next: L } } | Nil
fn mk(n: Int, acc: L) -> L = { if n == 0 { acc } else { mk(n: n - 1, acc: Cons { v: n, rest: { next: acc } }) } }
pub export fn lst(n: Int) -> L = { mk(n: n, acc: Nil) }
`,
    );
    const r = built.mod.lst(100_000);
    assertEq(r.ok, true, "100k list through record field succeeded without stack overflow");
  });

  add("opus/public-mjs-no-raw-exports", async (b) => {
    const ledSrc = readFileSync(resolve(CORES_DIR, "ledger.tt"), "utf8");
    const built = await buildStdin(b, ledSrc);
    const leaked = Object.keys(built.mod).filter((k) => /\$raw$/.test(k));
    assertEq(leaked.length, 0, `public Billing.Ledger.mjs must NOT export $raw (got ${leaked.join(", ")})`);
  });

  // ---------------------------------------------------------------------------
  // Section C: TypeScript NodeNext `.d.mts` + Nominal Brands + Multi-module Imports
  // ---------------------------------------------------------------------------
  add("ts/nodenext-dmts-brands-and-imports", async (b) => {
    const tsc = findTscCommand();
    const dir = makeTempDir("taut-g2-ts-");

    // 1. Cores NodeNext consumer (`use.mts`)
    const coresProj = join(dir, "cores-proj");
    const coresOut = join(dir, "cores-out");
    mkdirSync(join(coresProj, "src/Billing"), { recursive: true });
    mkdirSync(coresOut, { recursive: true });
    writeFileSync(join(coresProj, "src/Billing/Ledger.tt"), readFileSync(resolve(CORES_DIR, "ledger.tt"), "utf8"));
    writeFileSync(join(coresProj, "src/Billing/Invoice.tt"), readFileSync(resolve(CORES_DIR, "invoice.tt"), "utf8"));
    const cp = runTautc(b, ["build", "--js", "--out", coresOut, coresProj]);
    assertEq(cp.status, 0, `cores build failed: ${cp.stderr}`);
    assert(existsSync(join(coresOut, "Billing.Invoice.d.mts")), "missing Billing.Invoice.d.mts for NodeNext");
    writeFileSync(join(coresOut, "use.mts"), `import { compute_totals } from "./Billing.Invoice.mjs";\nconst x = compute_totals([], "0.2000");\nvoid x;\n`);
    execFileSync(tsc[0]!, [...tsc.slice(1), "--noEmit", "--strict", "--module", "NodeNext", "--moduleResolution", "NodeNext", join(coresOut, "use.mts")], { stdio: "pipe" });

    // 2. Brand separation + duplicate param escape (`Types.tt`)
    const brandOut = join(dir, "brand-out");
    mkdirSync(brandOut, { recursive: true });
    const brandSrc = `module Types
level L3
realm shared
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub domain Eur = Decimal53(2) in 0.00d..=100.00d
pub domain Id = BigInt in 0..=100
pub export fn pay(x: Usd) -> Usd uses {} = x
pub export fn euro(x: Eur) -> Eur uses {} = x
pub export fn identity(x: Id) -> Id uses {} = x
pub export fn sum(get: Int, get_: Int) -> Int uses {} = get + get_
`;
    const bp = runTautc(b, ["build", "--js", "--out", brandOut, "--stdin"], brandSrc);
    assertEq(bp.status, 0, `brand build failed: ${bp.stderr}`);
    const brandExt = existsSync(join(brandOut, "Types.d.mts")) ? "./Types.mjs" : "./Types";
    writeFileSync(
      join(brandOut, "use.mts"),
      `import { pay, euro, identity, sum, type Usd, type Eur } from "${brandExt}";
const eRes = euro("1.00");
if (eRes.ok) {
  const eur: Eur = eRes.value;
  // @ts-expect-error nominal outputs must differ
  const usd: Usd = eur;
  void usd;
  // @ts-expect-error Eur must not be accepted as Usd
  pay(eur);
}
const id = identity("1");
if (id.ok) {
  const big: bigint = id.value;
  void big;
}
void sum(1, 2);
`,
    );
    execFileSync(tsc[0]!, [...tsc.slice(1), "--noEmit", "--strict", "--module", "NodeNext", "--moduleResolution", "NodeNext", join(brandOut, "use.mts")], { stdio: "pipe" });

    // 3. Multi-module imported types (`Models.tt` + `Client.tt`)
    const mmProj = join(dir, "mm-proj");
    const mmOut = join(dir, "mm-out");
    mkdirSync(join(mmProj, "src"), { recursive: true });
    mkdirSync(mmOut, { recursive: true });
    writeFileSync(join(mmProj, "src/Models.tt"), `module Models\nlevel L3\nrealm shared\npub domain Dollars = Decimal53(2) in 0.00d..=100.00d\npub struct Bill { amount: Dollars }\n`);
    writeFileSync(join(mmProj, "src/Client.tt"), `module Client\nlevel L3\nrealm shared\nimport Models\npub export fn total(x: Models.Bill) -> Models.Dollars uses {} = x.amount\n`);
    const mp = runTautc(b, ["build", "--js", "--out", mmOut, mmProj]);
    assertEq(mp.status, 0, `multi build failed: ${mp.stderr}`);
    const clientDts = readFileSync(
      existsSync(join(mmOut, "Client.d.mts")) ? join(mmOut, "Client.d.mts") : join(mmOut, "Client.d.ts"),
      "utf8",
    );
    assert(!clientDts.includes("unknown"), `Client.d.mts leaked 'unknown' for imported type:\n${clientDts}`);
  });

  // ---------------------------------------------------------------------------
  // Section D: Exact VLQ v3 Sourcemap Line Check (default + specs, public + internal!)
  // ---------------------------------------------------------------------------
  add("sourcemap/invoice-real-ast-lines", async (b) => {
    const cores: Array<[string, string, string]> = [
      ["invoice", "Billing.Invoice", "compute_totals"],
      ["ledger", "Billing.Ledger", "transfer"],
      ["inventory", "Inventory.Reserve", "reserve"],
    ];
    for (const specs of [false, true]) {
      const label = specs ? "specs" : "default";
      for (const [sub, modName, fnName] of cores) {
        const src = readFileSync(resolve(CORES_DIR, `${sub}.tt`), "utf8");
        const built = await buildStdin(b, src, specs);
        // 1. Public facade map must target public <Mod>.mjs and map the exact `export function <fn>(` line.
        const pubMap = JSON.parse(built.mapRaw) as { version: number; file?: string; sourcesContent: string[]; mappings: string };
        assertEq(pubMap.version, 3, `${label} ${modName}: public sourcemap v3`);
        assert(
          typeof pubMap.file === "string" && pubMap.file.endsWith(`${modName}.mjs`) && !pubMap.file.includes("_internal"),
          `${label} ${modName}: public sourcemap should target public ${modName}.mjs, got ${pubMap.file}`,
        );
        const pubJsLines = built.js.split("\n");
        const pubExportIdx = pubJsLines.findIndex((l) => l.startsWith(`export function ${fnName}(`));
        assert(pubExportIdx >= 0, `${label} ${modName}: missing export function ${fnName}(`);
        const pubMappedSrc = findMappedSrcLine(pubMap, pubExportIdx);
        assert(
          pubMappedSrc !== null,
          `${label} ${modName}: public export line ${pubExportIdx + 1} is unmapped (mappings landed on helpers instead of export function ${fnName}!)`,
        );

        // 2. Internal Billing.Invoice.mjs must map the fold step arithmetic line to source line 49 (0-based 48).
        if (sub === "invoice") {
          const intMapPath = join(built.outDir, "_internal", "Billing.Invoice.mjs.map");
          const intJsPath = join(built.outDir, "_internal", "Billing.Invoice.mjs");
          const mapRaw = existsSync(intMapPath) ? readFileSync(intMapPath, "utf8") : built.mapRaw;
          const map = JSON.parse(mapRaw) as { version: number; file?: string; sourcesContent: string[]; mappings: string };
          assertEq(map.version, 3, `${label}: internal sourcemap v3`);
          const jsLines = readFileSync(intJsPath, "utf8").split("\n");
          const stepIdx = jsLines.findIndex((l) => /\.unit_price \* .*\.qty/.test(l) && !l.trim().startsWith("//"));
          assert(stepIdx >= 0, `${label}: missing invoice step arithmetic line in _internal/Billing.Invoice.mjs`);
          const stepSrc0 = findMappedSrcLine(map, stepIdx);
          assertEq(
            stepSrc0,
            48,
            `${label}: _internal/Billing.Invoice.mjs line ${stepIdx + 1} (${jsLines[stepIdx]?.trim()}) should map to source line 49 (0-based 48)`,
          );
        }
      }
    }
  });

  // ---------------------------------------------------------------------------
  // Section E: Gate #3 New Regressions (Opus + Astra)
  // ---------------------------------------------------------------------------
  add("gate3/opus-withdraw-return-narrow", (b) =>
    run3WayCase(
      b,
      "gate3/opus-withdraw",
      `module Z.Bank
level L1
realm shared
pub domain Usd = Decimal53(2) in 0.00d..=1000.00d
fn debit(b: Usd, a: Usd) -> Usd = { b - a }
pub export fn withdraw(b: Usd, a: Usd) -> Usd = { debit(b: b, a: a) }
`,
      "withdraw",
      [vDomain("Z.Bank", "Usd", vDecimal53(1000, 2)), vDomain("Z.Bank", "Usd", vDecimal53(2500, 2))],
      { isExport: true },
    ),
  );

  const FOR_SRC = `module P.ForEval
level L1
realm shared
import Core.Array
pub error E =
  | Bad
fn chk(n: Int) -> Int fails E = {
  if n < 0 { fail Bad }
  n
}
pub export fn ma(n: Int) -> Int fails E = {
  for i in [1, n] {
    if i < 0 { fail Bad }
  }
  n
}
pub export fn mb(n: Int) -> Int fails E = {
  for i in [1, n] {
    let k = chk(n: i)?
  }
  n
}
pub export fn mt(n: Int) -> (Int, Int) fails E = { (1 / (n + 1), chk(n: n)?) }
pub export fn mr(n: Int) -> Array(Int) fails E = { [1 / (n + 1), chk(n: n)?] }
fn two(a: Int, b: Int) -> Int = { a + b }
pub export fn mc(n: Int) -> Int fails E = { two(a: 1 / (n + 1), b: chk(n: n)?) }
`;
  add("gate3/opus-for-fail", (b) => run3WayCase(b, "gate3/for-ma", FOR_SRC, "ma", [vInt(-1)], { isExport: true }));
  add("gate3/opus-for-try", (b) => run3WayCase(b, "gate3/for-mb", FOR_SRC, "mb", [vInt(-1)], { isExport: true }));
  add("gate3/opus-tuple-eval-order", (b) => run3WayCase(b, "gate3/for-mt", FOR_SRC, "mt", [vInt(-1)], { isExport: true }));
  add("gate3/opus-array-eval-order", (b) => run3WayCase(b, "gate3/for-mr", FOR_SRC, "mr", [vInt(-1)], { isExport: true }));
  add("gate3/opus-call-eval-order", (b) => run3WayCase(b, "gate3/for-mc", FOR_SRC, "mc", [vInt(-1)], { isExport: true }));

  const C_SRC = `module Z.Contracts
level L1
realm shared
fn dbl(n: Int) -> Int = { n + n }
pub export fn main(n: Int) -> Int requires dbl(n: n + 1) > 0 = { n }
pub export fn d(n: Int) -> Int requires 10 / n > 0 = { n }
`;
  add("gate3/opus-contract-dbl", (b) => run3WayCase(b, "gate3/c-dbl", C_SRC, "main", [vInt(-1)], { isExport: true, specs: true }));
  add("gate3/opus-contract-div0", (b) => run3WayCase(b, "gate3/c-div0", C_SRC, "d", [vInt(0)], { isExport: true, specs: true }));

  add("gate3/opus-public-mjs-hides-pub-fn", async (b) => {
    const built = await buildStdin(
      b,
      `module P.PubOnly
level L1
realm shared
pub error E =
  | Bad
pub domain Usd = Decimal53(2) in 0.00d..=100.00d
pub struct S { u: Usd, t: Secret(Text) }
pub fn g(x: Usd, s: Text) -> Usd fails E = {
  if x == Usd.max { fail Bad }
  x
}
pub fn mk(t: Secret(Text)) -> S = { S { u: Usd.max, t: t } }
`,
    );
    const leaked = Object.keys(built.mod).filter((k) => k === "g" || k === "mk" || /\$raw$/.test(k));
    assertEq(leaked.length, 0, `public P.PubOnly.mjs leaked internal/non-export symbols: ${leaked.join(", ")}`);
  });

  const RANGE_SRC = `module Range
level L3
realm shared
import Core.Decimal
pub domain Price = Decimal53(2) in 0.00d..=20_000_000_000_000.00d
pub fn twice(x: Price) -> Price = x + x
pub fn via_return(x: Price) -> Decimal53(2) = {
  let y = twice(x: x)
  Decimal.mul_int(y, 4)
}
pub fn via_param(x: Price) -> Decimal53(2) = Decimal.mul_int(x, 4)
pub fn call(x: Price) -> Decimal53(2) = via_param(x: x + x)
pub fn ordinary(x: Price) -> Decimal53(2) = {
  let y = x + x
  Decimal.mul_int(y, 4)
}
`;
  const MAX_PRICE = vDomain("Range", "Price", vDecimal53(2_000_000_000_000_000, 2));
  add("gate3/astra-range-via-return", (b) => run3WayCase(b, "gate3/range-ret", RANGE_SRC, "via_return", [MAX_PRICE]));
  add("gate3/astra-range-call", (b) => run3WayCase(b, "gate3/range-call", RANGE_SRC, "call", [MAX_PRICE]));
  add("gate3/astra-range-ordinary", (b) => run3WayCase(b, "gate3/range-ord", RANGE_SRC, "ordinary", [MAX_PRICE]));

  const BIGMORE_SRC = `module BigMore
level L3
realm shared
import Core.Decimal
pub fn little() -> DecimalBig(2) = 1.00d
pub fn plus(n: DecimalBig(2)) -> DecimalBig(2) = n + 1.00d
pub fn times(n: DecimalBig(2)) -> DecimalBig(2) = Decimal.mul_int(n, 2)
`;
  add("gate3/astra-bigmore-plus", (b) => run3WayCase(b, "gate3/bm-plus", BIGMORE_SRC, "plus", [{ kind: "DecimalBig", coeff: 500n, scale: 2 }]));
  add("gate3/astra-bigmore-times", (b) => run3WayCase(b, "gate3/bm-times", BIGMORE_SRC, "times", [{ kind: "DecimalBig", coeff: 500n, scale: 2 }]));

  const FOLDMORE_SRC = `module FoldMore
level L3
realm shared
import Core.Array
pub domain Qty = Int in 0..=10
pub fn bounce(xs: Array(Qty)) -> Qty = Array.fold(xs, init: Qty.zero, step: fn(acc, x) => if acc == Qty.zero { x + x } else { Qty.zero })
pub fn lower(xs: Array(Int), n: Int) -> Int requires Array.len([1 / n]) > 0 && Array.len(xs) <= 1 = n
`;
  add("gate3/astra-foldmore-bounce", (b) => run3WayCase(b, "gate3/fm-bounce", FOLDMORE_SRC, "bounce", [vArray([vDomain("FoldMore", "Qty", vInt(6))])]));
  add("gate3/astra-foldmore-bounce-inv-specs", (b) =>
    run3WayCase(
      b,
      "gate3/fm-bounce-inv",
      `module FoldMoreInv
level L3
realm shared
import Core.Array
pub domain Qty = Int in 0..=10
pub fn bounce(xs: Array(Qty)) -> Qty = Array.fold(xs, init: Qty.zero, invariant (i, acc) => acc >= 0, step: fn(acc, x) => if acc == Qty.zero { x + x } else { Qty.zero })
`,
      "bounce",
      [vArray([vDomain("FoldMoreInv", "Qty", vInt(10)), vDomain("FoldMoreInv", "Qty", vInt(10))])],
      { specs: true },
    ),
  );
  add("gate3/astra-foldmore-no-hoist-impure-len", (b) => run3WayCase(b, "gate3/fm-lower", FOLDMORE_SRC, "lower", [vArray([vInt(1), vInt(2)]), vInt(0)], { specs: true }));

  const MORECHECKS_SRC = `module MoreChecks
level L3
realm shared
pub domain Small = Int in 0..=10
pub struct Bucket { x: Small, y: Small }
  invariant self.x + self.y <= Small.max
pub fn inside(x: Small) -> Int requires (Bucket { x: x, y: Small.zero }).x == x = 0
pub fn wrong(x: Small) -> Int requires (Bucket { x: x, y: Small.max }).x == x = 0
pub fn ret(x: Small) -> Small = x + x
pub fn discard(x: Small) -> Int = { let unused = ret(x: x)
  1 }
pub fn rec(n: Int) -> Int ensures match outcome { Ok(x) => x > 0, Fail(_) => false } = if n == 0 { 0 } else { rec(n: n - 1) }
pub fn invoke(n: Int) -> Int = rec(n: n)
pub fn also(n: Int) -> Int ensures match outcome { Ok(x) => n > 0, Fail(_) => false } = if n == 0 { 0 } else { also(n: n - 1) }
pub fn frames(n: Int) -> Int ensures match outcome { Ok(x) => n != 1, Fail(_) => false } = if n == 0 { 0 } else { frames(n: n - 1) }
`;
  add("gate3/astra-morechecks-inside", (b) => run3WayCase(b, "gate3/mc-inside", MORECHECKS_SRC, "inside", [vDomain("MoreChecks", "Small", vInt(1))], { specs: true }));
  add("gate3/astra-morechecks-wrong", (b) => run3WayCase(b, "gate3/mc-wrong", MORECHECKS_SRC, "wrong", [vDomain("MoreChecks", "Small", vInt(1))], { specs: true }));
  add("gate3/astra-morechecks-discard", (b) => run3WayCase(b, "gate3/mc-discard", MORECHECKS_SRC, "discard", [vDomain("MoreChecks", "Small", vInt(10))]));
  add("gate3/astra-morechecks-invoke", (b) => run3WayCase(b, "gate3/mc-invoke", MORECHECKS_SRC, "invoke", [vInt(2)], { specs: true }));
  add("gate3/astra-morechecks-also", (b) => run3WayCase(b, "gate3/mc-also", MORECHECKS_SRC, "also", [vInt(2)], { specs: true }));
  add("gate3/astra-morechecks-frames", (b) => run3WayCase(b, "gate3/mc-frames", MORECHECKS_SRC, "frames", [vInt(2)], { specs: true }));

  add("gate3/astra-abi-dmts-generic", async (b) => {
    const built = await buildStdin(
      b,
      `module Abi
level L3
realm shared
import Core.Decimal
pub struct Price { amount: Decimal53(2) }
pub fn price() -> Price = Price { amount: 1.25d }
pub fn mode() -> RoundingMode = HalfEven
pub struct Box(a) { item: a }
pub export fn box(x: Int) -> Box(Int) uses {} = Box { item: x }
`,
    );
    assert(
      /export\s+(?:interface|type)\s+Box<[^>]+>/.test(built.dts),
      `Abi.d.mts missing generic type parameter on Box<T>:\n${built.dts}`,
    );
  });

  add("gate3/unqualified-imported-variants", async (b) => {
    const dir = makeTempDir("taut-g3-uiv-");
    const proj = join(dir, "proj");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(
      join(proj, "src/Lib.tt"),
      `module Lib
level L3
realm shared
pub error Err =
  | Gone
  | Low { need: Int }
pub type Color =
  | Red
  | Blue
`,
    );
    writeFileSync(
      join(proj, "src/App.tt"),
      `module App
level L3
realm shared
import Lib
pub fn f(x: Int, c: Lib.Color) -> Int fails Lib.Err = {
  if x == 0 { fail Gone }
  if x < 0 { fail Low { need: x } }
  match c { Red => x, Blue => 0, }
}
`,
    );
    const p = runTautc(b, ["__diff-typecheck", proj]);
    assertEq(p.status, 0, `__diff-typecheck crashed: ${p.stderr}`);
    const j = JSON.parse(p.stdout.trim()) as { ok: boolean; diagnostics?: unknown[] };
    assert(j.ok, `unqualified imported variants rejected: ${JSON.stringify(j.diagnostics)}`);
  });

  // ---------------------------------------------------------------------------
  // Section F: Commit 59 Opus Freeze Probes (`tri.ts`, `tri2.ts`, `tri3.ts`)
  // ---------------------------------------------------------------------------
  const FQ = "pub domain Qty = Int in 0..=100\npub domain Usd = Decimal53(2) in 0.00d..=100.00d\n";
  const FE = "pub error E =\n  | Bad\n  | Over { q: Int }\nfn chk(n: Int) -> Int fails E = {\n  if n < 0 { fail Bad }\n  n\n}\n";
  const FA = "  let a = Qty.from_int(n)\n";
  const opusFreeze: Array<[string, string, TautValue[], boolean?]> = [
    ["freeze/n-tuple", `import Core.Array\n${FQ}pub export fn main(n: Int) -> (Qty, Int) = {\n${FA}  (a + a, 1)\n}`, [vInt(60)]],
    ["freeze/n-arr", `import Core.Array\n${FQ}pub export fn main(n: Int) -> Array(Qty) = {\n${FA}  [a, a + a]\n}`, [vInt(60)]],
    ["freeze/n-rec", `${FQ}pub export fn main(n: Int) -> { q: Qty, z: Int } = {\n${FA}  { q: a + a, z: 1 }\n}`, [vInt(60)]],
    ["freeze/n-arr-arg", `import Core.Array\n${FQ}fn f(qs: Array(Qty)) -> Int = { (if Array.get(qs, 0) > Qty.max { 1 } else { 0 }) }\npub export fn main(n: Int) -> Int = {\n${FA}  f(qs: [a + a])\n}`, [vInt(60)]],
    ["freeze/n-tup-arg", `${FQ}fn f(t: (Qty, Int)) -> Int = { (if t.0 > Qty.max { 1 } else { 0 }) }\npub export fn main(n: Int) -> Int = {\n${FA}  f(t: (a + a, 1))\n}`, [vInt(60)]],
    ["freeze/n-struct-arr", `import Core.Array\n${FQ}pub struct S { qs: Array(Qty) }\npub export fn main(n: Int) -> S = {\n${FA}  S { qs: [a + a] }\n}`, [vInt(60)]],
    ["freeze/n-var-arr", `import Core.Array\n${FQ}pub type V = | X(Array(Qty)) | Y\npub export fn main(n: Int) -> V = {\n${FA}  X([a + a])\n}`, [vInt(60)]],
    ["freeze/n-opt", `${FQ}pub type Opt(a) = | Some(a) | None\npub export fn main(n: Int) -> Opt(Qty) = {\n${FA}  Some(a + a)\n}`, [vInt(60)]],
    ["freeze/n-box", `${FQ}pub struct Box(a) { v: a }\npub export fn main(n: Int) -> Box(Qty) = {\n${FA}  Box { v: a + a }\n}`, [vInt(60)]],
    ["freeze/n-map", `import Core.Array\n${FQ}pub export fn main(n: Int) -> Array(Qty) = {\n${FA}  Array.map([a, a], fn(x) => x + x)\n}`, [vInt(60)]],
    ["freeze/n-usd-arr", `import Core.Decimal\n${FQ}pub export fn main(n: Int) -> Array(Usd) = {\n  let a = Usd.from_decimal(Decimal.mul_int(1.00d, n))\n  [a + a]\n}`, [vInt(60)]],
    ["freeze/let-tup", `${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let t: (Qty, Int) = (a + a, 1)\n  t.1\n}`, [vInt(60)]],
    ["freeze/let-arr", `import Core.Array\n${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let t: Array(Qty) = [a + a]\n  Array.len(t)\n}`, [vInt(60)]],
    ["freeze/lam-param", `${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let f = fn(q: Qty) -> Int => (if q > Qty.max { 1 } else { 0 })\n  f(a + a)\n}`, [vInt(60)]],
    ["freeze/lam-ret", `${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let f = fn(q: Qty) -> Qty => q + q\n  (if f(a) > Qty.max { 1 } else { 0 })\n}`, [vInt(60)]],
    ["freeze/fold-nested-domain", `import Core.Array\n${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let acc: (Qty, Int) = Array.fold([1, 2], init: (a, 0), step: fn(p, x) => (p.0 + p.0, p.1 + x))\n  acc.1\n}`, [vInt(60)]],
    ["freeze/fold-nested-domain-inline", `import Core.Array\n${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  (Array.fold([1, 2], init: (a, 0), step: fn(p, x) => (p.0 + p.0, p.1 + x))).1\n}`, [vInt(60)]],
    ["freeze/o-match", `${FE}pub export fn main(n: Int) -> (Int, Int) fails E = { (1 / (n + 1), match n { 0 => 1, k => chk(n: k)?, }) }`, [vInt(-1)]],
    ["freeze/o-match-arr", `import Core.Array\n${FE}pub export fn main(n: Int) -> Array(Int) fails E = { [1 / (n + 1), match n { 0 => 1, k => chk(n: k)?, }] }`, [vInt(-1)]],
    ["freeze/o-match-add", `${FE}pub export fn main(n: Int) -> Int fails E = { 1 / (n + 1) + (match n { 0 => 1, k => chk(n: k)?, }) }`, [vInt(-1)]],
    ["freeze/o-match-struct", `${FE}pub struct S { a: Int, b: Int }\npub export fn main(n: Int) -> S fails E = { S { a: 1 / (n + 1), b: match n { 0 => 1, k => chk(n: k)?, } } }`, [vInt(-1)]],
    ["freeze/o-if", `${FE}pub export fn main(n: Int) -> (Int, Int) fails E = { (1 / (n + 1), if n < 5 { chk(n: n)? } else { 1 }) }`, [vInt(-1)]],
    ["freeze/o-block", `${FE}pub export fn main(n: Int) -> (Int, Int) fails E = { (1 / (n + 1), { let k = chk(n: n)?\n  k }) }`, [vInt(-1)]],
    ["freeze/p-tup", `${FE}pub export fn main(n: Int) -> (Int, (Int, Int)) fails E = { (1 / (n + 1), (chk(n: n)?, 1)) }`, [vInt(-1)]],
    ["freeze/p-short-match", `${FE}pub export fn main(n: Int) -> Bool fails E = { n > 0 && (match n { 0 => true, k => chk(n: k)? > 0, }) }`, [vInt(-1)]],
    ["freeze/p-short-tup", `${FE}pub export fn main(n: Int) -> Bool fails E = { n > 0 && (chk(n: n)?, 1) == (1, 1) }`, [vInt(-1)]],
    ["freeze/c-slice", `import Core.Array\npub export fn main(x: Int) -> Bool requires Array.len(Array.slice([1, x, 3], start: 0, end: 1)) == 1 = { true }`, [vInt(2)], true],
    ["freeze/c-slice-oob", `import Core.Array\npub export fn main(n: Int) -> Int requires Array.len(Array.slice([1, 2], start: 0, end: n)) > 0 = { n }`, [vInt(7)], true],
    ["freeze/c-get-oob", `import Core.Array\npub export fn main(n: Int) -> Int requires Array.get([1, 2], n) > 0 = { n }`, [vInt(7)], true],
    ["freeze/s-over", `import Core.Array\npub export fn main(n: Int) -> Int = { Array.len(Array.slice([1, 2], start: 0, end: n)) }`, [vInt(7)]],
    ["freeze/s-neg", `import Core.Array\npub export fn main(n: Int) -> Int = { Array.len(Array.slice([1, 2], start: n, end: 2)) }`, [vInt(-1)]],
    // Opus v2 (#566/#567) permanent 3-way regressions: destructuring/wildcard lets, empty-init folds, deep recursive ADT
    ["freeze/let-destr-tup-bad", `${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let (x, y): (Qty, Int) = (a + a, 1)\n  y\n}`, [vInt(60)]],
    ["freeze/let-destr-tup-ok", `${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let (x, y): (Qty, Int) = (a + a, 1)\n  y\n}`, [vInt(10)]],
    ["freeze/let-destr-rec-bad", `${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let { q, z }: { q: Qty, z: Int } = { q: a + a, z: 1 }\n  z\n}`, [vInt(60)]],
    ["freeze/let-destr-rec-ok", `${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let { q, z }: { q: Qty, z: Int } = { q: a + a, z: 1 }\n  z\n}`, [vInt(10)]],
    ["freeze/let-wild-arr-bad", `import Core.Array\n${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let _: Array(Qty) = [a + a]\n  1\n}`, [vInt(60)]],
    ["freeze/let-wild-arr-ok", `import Core.Array\n${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let _: Array(Qty) = [a + a]\n  1\n}`, [vInt(10)]],
    ["freeze/let-wild-tup-bad", `${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let _: (Qty, Int) = (a + a, 1)\n  1\n}`, [vInt(60)]],
    ["freeze/let-wild-tup-ok", `${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let _: (Qty, Int) = (a + a, 1)\n  1\n}`, [vInt(10)]],
    ["freeze/fold-empty-arr-bad", `import Core.Array\n${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let i: Array(Qty) = []\n  let r = Array.fold([1, 2], init: i, step: fn(acc, x) => [a + a])\n  Array.len(r)\n}`, [vInt(60)]],
    ["freeze/fold-empty-arr-ok", `import Core.Array\n${FQ}pub export fn main(n: Int) -> Int = {\n${FA}  let i: Array(Qty) = []\n  let r = Array.fold([1, 2], init: i, step: fn(acc, x) => [a + a])\n  Array.len(r)\n}`, [vInt(10)]],
    ["freeze/fold-none-opt-bad", `import Core.Array\n${FQ}pub type Opt(a) = | Some(a) | None\npub export fn main(n: Int) -> Int = {\n${FA}  let i: Opt(Qty) = None\n  let r = Array.fold([1, 2], init: i, step: fn(acc, x) => Some(a + a))\n  1\n}`, [vInt(60)]],
    ["freeze/fold-none-opt-ok", `import Core.Array\n${FQ}pub type Opt(a) = | Some(a) | None\npub export fn main(n: Int) -> Int = {\n${FA}  let i: Opt(Qty) = None\n  let r = Array.fold([1, 2], init: i, step: fn(acc, x) => Some(a + a))\n  1\n}`, [vInt(10)]],
    ["freeze/rec-ql-20-bad", `${FQ}pub type QL = | Nil | Cons(Qty, QL)\npub export fn main(n: Int) -> Int = {\n${FA}  let l: QL = ${"Cons(a, ".repeat(20)}Cons(a + a, Nil)${")".repeat(20)}\n  match l { Nil => 0, Cons(x, r) => 1, }\n}`, [vInt(60)]],
    ["freeze/rec-ql-20-ok", `${FQ}pub type QL = | Nil | Cons(Qty, QL)\npub export fn main(n: Int) -> Int = {\n${FA}  let l: QL = ${"Cons(a, ".repeat(20)}Cons(a + a, Nil)${")".repeat(20)}\n  match l { Nil => 0, Cons(x, r) => 1, }\n}`, [vInt(10)]],
  ];
  for (const [id, body, args, specs] of opusFreeze) {
    const pascal = id
      .split(/[^A-Za-z0-9]+/)
      .filter((s) => s.length > 0)
      .map((s) => s[0]!.toUpperCase() + s.slice(1))
      .join("");
    const src = `module F.${pascal}\nlevel L1\nrealm shared\n\n${body}\n`;
    add(id, (b) => run3WayCase(b, id, src, "main", args, { isExport: true, specs: specs ?? true }));
  }

  // Recursive 4-branch ADT build-time (< 2000 ms) & output-size (< 32 KB) gate (#566 Blocker 1)
  add("freeze/rec-adt-size-gate", async (b) => {
    const hdr = `module Z.RecSize\nlevel L1\nrealm shared\nimport Core.Array\n\npub domain Qty = Int in 0..=100\npub type X =\n  | V(Qty)\n  | Add(X, X)\n  | Mul(X, X)\n  | Neg(X)\n`;
    const variants: Array<[string, string]> = [
      ["fold", `pub export fn f(q: Qty) -> X = { Array.fold([1, 2], init: V(q), step: fn(acc, x) => Add(acc, V(q))) }\n`],
      ["tupret", `pub export fn f(q: Qty) -> (X, Qty) = { (V(q), q) }\n`],
      ["let", `pub export fn f(q: Qty) -> Int = {\n  let t: X = V(q)\n  1\n}\n`],
    ];
    for (const [name, body] of variants) {
      const outDir = makeTempDir("rec-size-");
      const t0 = performance.now();
      const proc = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], hdr + body);
      const dt = performance.now() - t0;
      assert(proc.signal === null && proc.status === 0, `rec-adt-size/${name}: build failed: ${(proc.stderr || proc.stdout).slice(0, 200)}`);
      assert(dt < 2000, `rec-adt-size/${name}: build too slow (${dt.toFixed(1)} ms >= 2000 ms)`);
      const sz = statSync(join(outDir, "_internal", "Z.RecSize.mjs")).size;
      assert(sz < 32768, `rec-adt-size/${name}: _internal JS too large (${sz} B >= 32768 B)`);
    }
  });

  // Imported-alias annotated `let` 3-way parity (#567 Blocker 3a)
  add("freeze/import-alias-let", async (b) => {
    const libSrc = `module Lib.B\nlevel L1\nrealm shared\n\npub domain Qty = Int in 0..=100\npub struct Bx(a) { v: a }\npub fn mk(n: Int) -> Qty = { Qty.from_int(n) }\n`;
    const cases: Array<[string, string]> = [
      ["qty", `  let t: B.Qty = a + a\n  1`],
      ["array", `  let t: Array(B.Qty) = [a + a]\n  Array.len(t)`],
      ["tuple", `  let t: (B.Qty, Int) = (a + a, 1)\n  t.1`],
      ["struct", `  let t: B.Bx(B.Qty) = B.Bx { v: a + a }\n  1`],
    ];
    for (const [kind, body] of cases) {
      const appSrc = `module App.A\nlevel L1\nrealm shared\nimport Core.Array\nimport Lib.B\n\npub export fn f(n: Int) -> Int = {\n  let a = B.mk(n: n)\n${body}\n}\n`;
      const proj = makeTempDir(`imp-alias-${kind}-`);
      mkdirSync(join(proj, "src/Lib"), { recursive: true });
      mkdirSync(join(proj, "src/App"), { recursive: true });
      writeFileSync(join(proj, "src/Lib/B.tt"), libSrc);
      writeFileSync(join(proj, "src/App/A.tt"), appSrc);
      const outDir = join(proj, "out");
      const br = runTautc(b, ["build", "--js", "--out", outDir, proj]);
      assert(br.signal === null && br.status === 0, `import-alias/${kind}: build failed: ${(br.stderr || br.stdout).slice(0, 200)}`);
      const mod = (await import(`${pathToFileURL(join(outDir, "App.A.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
        f: (n: number) => { ok: boolean; value?: number; error?: { kind?: string } };
      };
      const prog = typecheckProgram([parseModule(libSrc), parseModule(appSrc)]);
      for (const n of [60, 10]) {
        let ora: "ok" | "trap" = "ok";
        try {
          runProgramFn(prog, "App.A", "f", [vInt(n)], { checkContracts: true });
        } catch {
          ora = "trap";
        }
        const ev = runTautc(b, ["__diff-eval", proj, "--fn", "App.A.f", "--args", JSON.stringify([oracleToTagged(vInt(n))])]);
        assert(ev.signal === null && ev.status === 0, `import-alias/${kind}(${n}): __diff-eval failed`);
        const nat = JSON.parse(ev.stdout.trim()) as EvalOutcome;
        assertEq(nat.status, ora, `import-alias/${kind}(${n}): native interp vs 0A mismatch`);
        let js: "ok" | "trap" = "ok";
        try {
          const r = mod.f(n);
          if (!r.ok) js = "trap";
        } catch {
          js = "trap";
        }
        assertEq(js, ora, `import-alias/${kind}(${n}): JS vs 0A mismatch`);
      }
    }
  });

  // ---------------------------------------------------------------------------
  // Section G: Astra v2 (#576/#577) Permanent 3-Way Regressions
  // ---------------------------------------------------------------------------
  const astraNarrowSrc = `module A.Narrow\nlevel L1\nrealm shared\nimport Core.Array\npub domain Qty = Int in 0..=10\npub export fn start(x: Qty) -> Qty uses {} =\n  Array.fold([1], init: x + x, step: fn(a, y) => Qty.zero)\n`;
  add("astra/narrow-fold-init-bad", (b) =>
    run3WayCase(b, "astra/narrow-fold-init-bad", astraNarrowSrc, "start", [vDomain("A.Narrow", "Qty", vInt(6))], { isExport: true, specs: false }),
  );
  add("astra/narrow-fold-init-ok", (b) =>
    run3WayCase(b, "astra/narrow-fold-init-ok", astraNarrowSrc, "start", [vDomain("A.Narrow", "Qty", vInt(5))], { isExport: true, specs: false }),
  );

  const b1OpSrc = `module H59.B1FoldOpaque\nlevel L3\nrealm shared\nimport Core.Array\nimport Core.Text\npub opaque type Id = Text\n  invariant !Text.is_empty(self)\npub fn f() -> Id = { Array.fold([1], init: "", step: fn(acc: Id, _: Int) => acc) }\npub fn ret_bad() -> Id = { let g: fn(Text) -> Id = fn(s: Text) => s\n  g("") }\npub fn abandoned() -> Int = { let g: fn(Text) -> Id = fn(s: Text) => s\n  let _ = g("")\n  1 }\n`;
  for (const fn of ["f", "ret_bad", "abandoned"]) {
    add(`astra/b1-fold-opaque-${fn}`, (b) =>
      run3WayCase(b, `astra/b1-fold-opaque-${fn}`, b1OpSrc, fn, [], { isExport: false, specs: true }),
    );
  }

  const b2ContractSrc = `module H59.B2Contract\nlevel L3\nrealm shared\nimport Core.Text\npub domain D = Int in 0..=10\npub opaque type Id = Text\n  invariant !Text.is_empty(self)\npub struct S { id: Id }\npub fn bad_struct_opaque() -> Int ensures { let _ = S { id: "" }\n  true } = 1\npub fn bad_let_opaque() -> Int ensures { let _: Id = ""\n  true } = 1\n`;
  for (const fn of ["bad_struct_opaque", "bad_let_opaque"]) {
    add(`astra/b2-contract-${fn}`, (b) =>
      run3WayCase(b, `astra/b2-contract-${fn}`, b2ContractSrc, fn, [], { isExport: false, specs: true }),
    );
  }

  const b2InvCalleeSrc = `module H59.B2InvCallee\nlevel L3\nrealm shared\npub fn g(n: Int) -> Bool requires n > 0 = n > 0\npub struct S { n: Int }\n  invariant g(n: self.n)\npub fn mk(n: Int) -> S = S { n: n }\n`;
  add("astra/b2-inv-callee-default", (b) =>
    run3WayCase(b, "astra/b2-inv-callee-default", b2InvCalleeSrc, "mk", [vInt(0)], { isExport: false, specs: false }),
  );

  const b5CbvSrc = `module H59.B5Cbv\nlevel L3\nrealm shared\nimport Core.Text\npub domain D = Int in 0..=10\npub opaque type Id = Text\n  invariant !Text.is_empty(self)\npub error Boom = | Boom\npub fn take_id(id: Id, n: Int) -> Int = n\npub fn take_d(d: D, n: Int) -> Int = n\npub fn bad_fail() -> Int fails Boom = { fail Boom }\npub fn test_opaque_div0() -> Int = take_id(id: "", n: 1 / 0)\npub fn test_opaque_fail() -> Int fails Boom = take_id(id: "", n: bad_fail()?)\npub fn test_domain_div0(x: D) -> Int = take_d(d: x + x, n: 1 / 0)\npub fn test_tuple_div0(x: D) -> (D, Int) = (x + x, 1 / 0)\npub fn test_try_order() -> Int = { try take_id(id: "", n: bad_fail()?) catch { Boom => 99 } }\n`;
  const b5Cases: Array<[string, TautValue[]]> = [
    ["test_opaque_div0", []],
    ["test_opaque_fail", []],
    ["test_domain_div0", [vDomain("H59.B5Cbv", "D", vInt(8))]],
    ["test_tuple_div0", [vDomain("H59.B5Cbv", "D", vInt(8))]],
    ["test_try_order", []],
  ];
  for (const [fn, cargs] of b5Cases) {
    add(`astra/b5-cbv-${fn}`, (b) =>
      run3WayCase(b, `astra/b5-cbv-${fn}`, b5CbvSrc, fn, cargs, { isExport: false, specs: true }),
    );
  }

  // ---------------------------------------------------------------------------
  // Section H: Astra c60 (#593/#594) Permanent 3-Way Regressions
  // ---------------------------------------------------------------------------
  const spillSrc = `module Spill
level L1
realm shared
pub domain D = Int in 0..=10
fn accept(d: D, n: Int) -> Int = n
fn outer(a: Int, b: Int) -> Int = b
pub export fn nested(x: D) -> Int uses {} = outer(a: 1 / 0, b: accept(d: x + x, n: 1))
pub export fn binary(x: D) -> Int uses {} = (1 / 0) + accept(d: x + x, n: 1)
pub export fn branch(x: D) -> Int uses {} = if x == D.zero { accept(d: x + x, n: 1) } else { 2 }
pub export fn shortc(x: D) -> Int uses {} = if x == D.zero && accept(d: x + x, n: 1) == 1 { 0 } else { 2 }
pub export fn ternary(x: D) -> Int uses {} = 1 + (if x == D.zero { accept(d: x + x, n: 1) } else { 2 })
pub export fn annotated(x: D) -> Int uses {}
  ensures {
    let pair: (D, Int) = (x + x, 1)
    pair.1 == 1
  }
= 1
pub export fn guarded(x: D) -> Int uses {}
  requires {
    let pair: (D, Int) = (x, 1)
    pair.1 == 1
  }
= 1
`;
  const spillCases: Array<[string, number, boolean]> = [
    ["nested", 6, false],
    ["binary", 6, false],
    ["branch", 6, false],
    ["branch", 0, false],
    ["shortc", 6, false],
    ["ternary", 6, false],
    ["annotated", 5, true],
    ["annotated", 6, true],
    ["guarded", 5, true],
  ];
  for (const [fn, x, specs] of spillCases) {
    add(`astra-c60/spill-${fn}-${x}`, (b) =>
      run3WayCase(b, `astra-c60/spill-${fn}-${x}`, spillSrc, fn, [vDomain("Spill", "D", vInt(x))], { isExport: true, specs }),
    );
  }

  const seqSrc = `module Sequence
level L1
realm shared
import Core.Array
pub domain D = Int in 0..=10
pub struct Pair { d: D, n: Int }
pub type Choice = | Both(D, Int) | Named { d: D, n: Int }
pub export fn struct_first(x: D) -> Int uses {} = {
  let _ = Pair { d: x + x, n: 1 / 0 }
  1
}
pub export fn variant_first(x: D) -> Int uses {} = {
  let _ = Both(x + x, 1 / 0)
  1
}
pub export fn record_first(x: D) -> Int uses {} = {
  let _ = Named { d: x + x, n: 1 / 0 }
  1
}
pub export fn array_first(x: D) -> Int uses {} = {
  let _: Array(D) = [x + x, D.from_int(1 / 0)]
  1
}
pub export fn anon_first(x: D) -> Int uses {} = {
  let _: { d: D, n: Int } = { d: x + x, n: 1 / 0 }
  1
}
pub export fn closure_first(x: D) -> Int uses {} = {
  let g: fn(D, Int) -> Int = fn(a: D, n: Int) => n
  g(x + x, 1 / 0)
}
pub export fn abandoned_array(x: D) -> Int uses {} = {
  let _ = [x + x]
  1
}
pub error Boom = | Boom
fn bad() -> Int fails Boom = { fail Boom }
pub export fn caught(x: D) -> Int uses {} = {
  try {
    let _ = Pair { d: x + x, n: bad()? }
    1
  } catch { Boom => 99 }
}
`;
  for (const fn of ["struct_first", "variant_first", "record_first", "array_first", "anon_first", "closure_first", "abandoned_array", "caught"]) {
    add(`astra-c60/sequence-${fn}`, (b) =>
      run3WayCase(b, `astra-c60/sequence-${fn}`, seqSrc, fn, [vDomain("Sequence", "D", vInt(6))], { isExport: true, specs: false }),
    );
  }

  const invChainSrc = `module InvChain\nlevel L1\nrealm shared\nfn leaf(n: Int) -> Bool requires n > 0 = true\nfn helper(n: Int) -> Bool = leaf(n: n)\npub struct S { n: Int }\n  invariant helper(n: self.n)\npub export fn wrap(n: Int) -> Int uses {} = {\n  let _ = S { n: n }\n  1\n}\n`;
  add("astra-c60/inv-chain-bad", (b) => run3WayCase(b, "astra-c60/inv-chain-bad", invChainSrc, "wrap", [vInt(0)], { isExport: true, specs: false }));
  add("astra-c60/inv-chain-ok", (b) => run3WayCase(b, "astra-c60/inv-chain-ok", invChainSrc, "wrap", [vInt(1)], { isExport: true, specs: false }));

  const invMathSrc = `module InvMath\nlevel L1\nrealm shared\nfn helper(n: Int) -> Bool = n + n >= n\npub struct S { n: Int }\n  invariant helper(n: self.n)\npub export fn wrap(n: Int) -> Int uses {} = {\n  let _ = S { n: n }\n  1\n}\n`;
  add("astra-c60/inv-math-max", (b) => run3WayCase(b, "astra-c60/inv-math-max", invMathSrc, "wrap", [vInt(9007199254740991)], { isExport: true, specs: false }));

  const invPostSrc = `module InvPost\nlevel L1\nrealm shared\nfn helper(n: Int) -> Bool ensures n > 0 = true\npub struct S { n: Int }\n  invariant helper(n: self.n)\npub export fn wrap(n: Int) -> Int uses {} = {\n  let _ = S { n: n }\n  1\n}\n`;
  add("astra-c60/inv-post-suppress", (b) => run3WayCase(b, "astra-c60/inv-post-suppress", invPostSrc, "wrap", [vInt(0)], { isExport: true, specs: true }));

  add("astra-c60/inv-xmod-chain", async (b) => {
    const libSrc = `module Lib\nlevel L1\nrealm shared\npub fn leaf(n: Int) -> Bool\n  requires n > 0\n= true\npub fn helper(n: Int) -> Bool = leaf(n: n)\npub fn math_ok(n: Int) -> Bool = n + n >= n\n`;
    const appSrc = `module App\nlevel L1\nrealm shared\nimport Lib\npub struct WrapX { n: Int }\n  invariant Lib.helper(n: self.n)\npub struct WrapM { n: Int }\n  invariant Lib.math_ok(n: self.n)\npub export fn call_bad(n: Int) -> Int uses {} = {\n  let _ = WrapX { n: n }\n  1\n}\npub export fn call_math(n: Int) -> Int uses {} = {\n  let _ = WrapM { n: n }\n  1\n}\n`;
    const proj = makeTempDir("inv-xmod-");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(join(proj, "src/Lib.tt"), libSrc);
    writeFileSync(join(proj, "src/App.tt"), appSrc);
    const outDir = join(proj, "out");
    const br = runTautc(b, ["build", "--js", "--out", outDir, proj]);
    assert(br.signal === null && br.status === 0, `inv-xmod build failed: ${(br.stderr || br.stdout).slice(0, 200)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "App.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      call_bad: (n: number) => { ok: boolean; value?: number; error?: { kind?: string } };
      call_math: (n: number) => { ok: boolean; value?: number; error?: { kind?: string } };
    };
    let badKind = "ok";
    try {
      const rBad = mod.call_bad(0);
      badKind = rBad.ok ? "ok" : (rBad.error?.kind ?? "fail");
    } catch (e) {
      badKind = (e as { kind?: string }).kind ?? "throw";
    }
    assertEq(badKind, "PreconditionViolation", "inv-xmod call_bad(0) must trap PreconditionViolation");
    const rOk = mod.call_bad(1);
    assertEq(rOk.ok, true, "inv-xmod call_bad(1) must succeed");
    const rMath = mod.call_math(9007199254740991);
    assertEq(rMath.ok, true, "inv-xmod call_math(MAX_SAFE_INTEGER) must succeed in exact BigInt contract mode");
  });

  // =========================================================================
  // Section I: #607 Final Freeze Sign-Off (Opus N1-N4, Neon P0-A/P0-B, 20k QCons)
  // =========================================================================
  const Q607 = `module Freeze607\nlevel L1\nrealm shared\nimport Core.Array\npub domain Qty = Int in 0..=100\nfn two(q: Qty, k: Int) -> Int = { k }\n`;
  const n1Cases: Array<[string, string, TautValue[]]> = [
    ["n1-and-call", `${Q607}pub export fn main(n: Int) -> Bool = {\n  let a = Qty.from_int(5)\n  n != 60 && two(q: a, k: 10 / (n - 60)) != 0\n}`, [vInt(60)]],
    ["n1-and-call-ok", `${Q607}pub export fn main(n: Int) -> Bool = {\n  let a = Qty.from_int(5)\n  n != 60 && two(q: a, k: 10 / (n - 60)) != 0\n}`, [vInt(10)]],
    ["n1-or-spread", `${Q607}pub struct S { q: Qty, k: Int }\npub export fn main(n: Int) -> Bool = {\n  let s = S { q: Qty.from_int(5), k: 1 }\n  n == 60 || (S { ..s, k: 10 / (n - 60) }).k != 0\n}`, [vInt(60)]],
    ["n1-bin-left-trap", `${Q607}pub export fn main(n: Int) -> Int = {\n  let a = Qty.from_int(n)\n  1 / (n - n) + two(q: a + a, k: 1)\n}`, [vInt(60)]],
    ["n2-map-tuple", `${Q607}pub export fn main(n: Int) -> Int = {\n  let a = Qty.from_int(n)\n  Array.len(Array.map([(a, 1)], fn(x) => x.1))\n}`, [vInt(60)]],
    ["n2-all-tuple", `${Q607}pub export fn main(n: Int) -> Bool = {\n  let a = Qty.from_int(n)\n  Array.all([(a, 1)], fn(x) => x.1 == 1)\n}`, [vInt(60)]],
    ["n4-unann-tuple", `${Q607}pub export fn main(n: Int) -> Int = {\n  let a = Qty.from_int(n)\n  let t = (a + a, 1)\n  t.1\n}`, [vInt(60)]],
    ["n4-unann-fold", `${Q607}pub export fn main(n: Int) -> Int = {\n  let a = Qty.from_int(n)\n  let r = Array.fold([1], init: a + a, step: fn(acc, x) => a)\n  1\n}`, [vInt(60)]],
    ["n4-narrow-ret-trap", `${Q607}fn start(n: Int) -> Qty = { let a = Qty.from_int(n)\n  a + a }\npub export fn main(n: Int) -> Int = {\n  let _ = start(n: n)\n  1\n}`, [vInt(60)]],
    ["p0b-fold-inv-arr-init-pending", `${Q607}pub export fn main(n: Int) -> Int = {\n  let a = Qty.from_int(n)\n  let r = Array.fold([if n > 0 { 1 } else { 2 }, 3], init: if n > 0 { 10 } else { 20 }, invariant (i, acc) => i >= 0, step: fn(acc, x) => acc + x)\n  r\n}`, [vInt(10)]],
    ["n3-nest-bad", `${Q607}pub type Nest(a) = | NN | NC(a, Nest((a, a)))\npub export fn main(n: Int) -> Int = {\n  let a = Qty.from_int(n)\n  let l: Nest(Qty) = NC(a, NC((a, a + a), NN))\n  match l { NN => 0, NC(x, r) => 1, }\n}`, [vInt(60)]],
    ["n3-nest-ok", `${Q607}pub type Nest(a) = | NN | NC(a, Nest((a, a)))\npub export fn main(n: Int) -> Int = {\n  let a = Qty.from_int(n)\n  let l: Nest(Qty) = NC(a, NC((a, a + a), NN))\n  match l { NN => 0, NC(x, r) => 1, }\n}`, [vInt(10)]],
    ["n3-nest-ret-bad", `${Q607}pub type Nest(a) = | NN | NC(a, Nest((a, a)))\npub export fn main(n: Int) -> Nest(Qty) = {\n  let a = Qty.from_int(n)\n  NC(a, NC((a, a + a), NN))\n}`, [vInt(60)]],
    ["n3-nest-ret-ok", `${Q607}pub type Nest(a) = | NN | NC(a, Nest((a, a)))\npub export fn main(n: Int) -> Nest(Qty) = {\n  let a = Qty.from_int(n)\n  NC(a, NC((a, a + a), NN))\n}`, [vInt(10)]],
  ];
  for (const [id, src, cargs] of n1Cases) {
    add(`c607/${id}`, (b) => run3WayCase(b, `c607/${id}`, src, "main", cargs, { isExport: true, specs: id.startsWith("p0b-") }));
  }

  add("c607/n3-deep-qcons-20k", async (b) => {
    const src = `${Q607}pub type QL = | QNil | QCons(Qty, QL)\nfn len(l: QL, n: Int) -> Int = { match l { QNil => n, QCons(q, r) => len(l: r, n: n + 1), } }\nfn go(k: Int, q: Qty, acc: QL) -> QL = { if k == 0 { acc } else { go(k: k - 1, q: q, acc: QCons(q, acc)) } }\npub export fn one(n: Int) -> Int = {\n  let q = Qty.from_int(5)\n  let l: QL = go(k: n, q: q, acc: QNil)\n  len(l: l, n: 0)\n}\npub export fn fold(xs: Array(Int)) -> Int = {\n  let q = Qty.from_int(5)\n  len(l: Array.fold(xs, init: QNil, step: fn(acc, x) => QCons(q, acc)), n: 0)\n}\n`;
    const outDir = makeTempDir("deep-qcons-");
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `deep-qcons build failed: ${(br.stderr || br.stdout).slice(0, 200)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "Freeze607.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      one: (n: number) => { ok: boolean; value?: number };
      fold: (xs: number[]) => { ok: boolean; value?: number };
    };
    const r1 = mod.one(20000);
    assertEq(r1.ok, true, "one(20000) must succeed");
    assertEq(r1.value, 20000, "one(20000) must return 20000");
    const r2 = mod.fold(Array(20000).fill(1));
    assertEq(r2.ok, true, "fold(20000) must succeed");
    assertEq(r2.value, 20000, "fold(20000) must return 20000");
  });

  add("c607/n3-nest-ingress", async (b) => {
    const src = `${Q607}pub type Nest(a) = | NN | NC(a, Nest((a, a)))\npub struct SNest(a) { val: a, next: Array(SNest((a, a))) }\npub export fn takeNest(x: Nest(Qty)) -> Int = { match x { NN => 0, NC(v, r) => 1, } }\npub export fn takeSNest(x: SNest(Qty)) -> SNest(Qty) = { x }\n`;
    const outDir = makeTempDir("nest-in-");
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `nest-ingress build failed (or hung): ${(br.stderr || br.stdout).slice(0, 200)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "Freeze607.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      takeNest: (x: unknown) => { ok: boolean; value?: number; error?: { kind?: string } };
      takeSNest: (x: unknown) => { ok: boolean; value?: unknown; error?: { kind?: string } };
    };
    const rOk = mod.takeNest({ tag: "NC", values: [10, { tag: "NC", values: [[20, 30], { tag: "NN" }] }] });
    assertEq(rOk.ok, true, "takeNest ok deep must succeed");
    assertEq(rOk.value, 1, "takeNest ok deep must return 1");
    const rBadShallow = mod.takeNest({ tag: "NC", values: [101, { tag: "NN" }] });
    assertEq(rBadShallow.ok, false, "takeNest bad shallow must fail boundary validation");
    const rBadDeep = mod.takeNest({ tag: "NC", values: [10, { tag: "NC", values: [[20, 101], { tag: "NN" }] }] });
    assertEq(rBadDeep.ok, false, "takeNest bad deep must fail boundary validation");
    const rSOk = mod.takeSNest({ val: 10, next: [{ val: [20, 30], next: [] }] });
    assertEq(rSOk.ok, true, "takeSNest ok round-trip must succeed");
    const rSBad = mod.takeSNest({ val: 10, next: [{ val: [20, 101], next: [] }] });
    assertEq(rSBad.ok, false, "takeSNest bad deep must fail boundary validation");
  });

  // =========================================================================
  // Section J: #620 Astra c61 (Combo, InvDom, InvExact, InvTail)
  // =========================================================================
  const comboSrc = `module Combo\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct Pair { d: D, n: Int }\npub struct Box(a) { d: a, n: Int }\npub type Pick(a) = | Both(a, Int) | Named { d: a, n: Int }\nfn outer(a: Int, b: Int) -> Int = b\npub export fn spread(x: D) -> Int uses {} = {\n  let s = Pair { d: x, n: 1 }\n  outer(a: 1 / 0, b: (Pair { ..s, d: x + x }).n)\n}\npub export fn tuple(x: D) -> Int uses {} = {\n  let s = Pair { d: x, n: 1 }\n  let t = (1 / 0, Pair { ..s, d: x + x })\n  t.0\n}\npub export fn reorder(x: D) -> Int uses {} = {\n  outer(a: 1 / 0, b: (Pair { n: 2, d: D.from_int(11) }).n)\n}\npub export fn generic(x: D) -> Int uses {} = {\n  let _: Box(D) = Box { d: x + x, n: 1 / 0 }\n  1\n}\npub export fn variant(x: D) -> Int uses {} = {\n  let _: Pick(D) = Both(x + x, 1 / 0)\n  1\n}\npub export fn named(x: D) -> Int uses {} = {\n  let _: Pick(D) = Named { d: x + x, n: 1 / 0 }\n  1\n}\npub error Boom = | Boom\nfn bad() -> Int fails Boom = { fail Boom }\npub export fn caught(x: D) -> Int uses {} = {\n  try {\n    let _: Box(D) = Box { d: x + x, n: bad()? }\n    1\n  } catch { Boom => 99 }\n}\n`;
  for (const fn of ["spread", "tuple", "reorder", "generic", "variant", "named", "caught"]) {
    add(`astra-c61/combo-${fn}`, (b) =>
      run3WayCase(b, `astra-c61/combo-${fn}`, comboSrc, fn, [vDomain("Combo", "D", vInt(6))], { isExport: true, specs: false }),
    );
  }
  const invDomSrc = `module InvDom\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\nfn take(d: D) -> Bool = true\nfn twice(d: D) -> D = d + d\npub struct A { d: D }\n  invariant take(d: self.d + self.d)\npub struct B { d: D }\n  invariant twice(d: self.d) >= self.d\npub export fn arg(x: D) -> Int uses {} = {\n  let _ = A { d: x }\n  1\n}\npub export fn ret(x: D) -> Int uses {} = {\n  let _ = B { d: x }\n  1\n}\n`;
  for (const fn of ["arg", "ret"]) {
    add(`astra-c61/invdom-${fn}`, (b) =>
      run3WayCase(b, `astra-c61/invdom-${fn}`, invDomSrc, fn, [vDomain("InvDom", "D", vInt(6))], { isExport: true, specs: false }),
    );
  }
  const invExactSrc = `module InvExact\nlevel L1\nrealm shared\npub struct Packet { v: Int }\nfn through(n: Int) -> Bool = {\n  let p = Packet { v: n + 2 }\n  p.v > n + 1\n}\npub struct S { n: Int }\n  invariant through(n: self.n)\npub export fn wrap(n: Int) -> Int uses {} = {\n  let _ = S { n: n }\n  1\n}\n`;
  add("astra-c61/invexact-max", (b) =>
    run3WayCase(b, "astra-c61/invexact-max", invExactSrc, "wrap", [vInt(9007199254740991)], { isExport: true, specs: false }),
  );
  const invTailSrc = `module InvTail\nlevel L1\nrealm shared\nfn down(n: Int) -> Bool =\n  if n <= 0 { true } else { down(n: n - 1) }\npub struct S { n: Int }\n  invariant down(n: self.n)\npub export fn wrap(n: Int) -> Int uses {} = {\n  let _ = S { n: n }\n  1\n}\n`;
  add("astra-c61/invtail-50000", async (b) => {
    const outDir = makeTempDir("invtail-");
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], invTailSrc);
    assert(br.signal === null && br.status === 0, `invtail build failed: ${(br.stderr || br.stdout).slice(0, 200)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "InvTail.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      wrap: (n: number) => { ok: boolean; value?: number };
    };
    const r = mod.wrap(50000);
    assertEq(r.ok, true, "InvTail.wrap(50000) must succeed without RangeError");
    assertEq(r.value, 1, "InvTail.wrap(50000) must return 1");
  });

  const invTailRetDomSrc = `module InvTailDom\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\nfn down_d(n: Int, d: D) -> D = if n <= 0 { d + d } else { down_d(n: n - 1, d: d) }\npub struct S { n: Int, d: D }\n  invariant down_d(n: self.n, d: self.d) >= self.d\npub export fn wrap(n: Int, d: D) -> Int uses {} = {\n  let _ = S { n: n, d: d }\n  1\n}\n`;
  add("astra-c61/inv-tail-ret-dom", (b) =>
    run3WayCase(b, "astra-c61/inv-tail-ret-dom", invTailRetDomSrc, "wrap", [vInt(3), vDomain("InvTailDom", "D", vInt(6))], { isExport: true, specs: false }),
  );
  const invExactDomSrc = `module InvExactDom\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct PacketD { d: D, v: Int }\nfn through(d: D, n: Int) -> Bool = {\n  let p = PacketD { d: d, v: n + 2 }\n  p.v > n + 1\n}\npub struct S { d: D, n: Int }\n  invariant through(d: self.d, n: self.n)\npub export fn wrap(d: D, n: Int) -> Int uses {} = {\n  let _ = S { d: d, n: n }\n  1\n}\n`;
  add("astra-c61/inv-exact-with-dom", (b) =>
    run3WayCase(b, "astra-c61/inv-exact-with-dom", invExactDomSrc, "wrap", [vDomain("InvExactDom", "D", vInt(5)), vInt(9007199254740991)], { isExport: true, specs: false }),
  );

  // =========================================================================
  // Section K: #630 Opus 5.6 High + Neon XHigh Final Freeze Probes
  // =========================================================================
  const Q630 = `module Freeze630\nlevel L1\nrealm shared\nimport Core.Array\npub domain Qty = Int in 0..=100\npub error E = | Bad\nfn chk(n: Int) -> Int fails E = { if n == 60 { fail Bad }\n  n }\npub struct Bx(a) { v: a }\npub struct S { a: Int, b: Int }\n`;
  const kCases: Array<[string, string, TautValue[], boolean?]> = [
    ["r1-call-arg0-q", `${Q630}fn take(a: Int, b: Int) -> Int = b\npub export fn main(n: Int) -> Int fails E = { take(a: chk(n: n)?, b: 1) }`, [vInt(60)]],
    ["r1-record-spread-q", `${Q630}pub export fn main(n: Int) -> Int fails E = { let r = { a: 1, b: 2 }\n  let r2 = { ..r, a: chk(n: n)? }\n  r2.a }`, [vInt(60)]],
    ["r4-struct-div0-before-spread", `${Q630}pub struct DPair { d: Qty, b: Int }\nfn mk(q: Qty) -> DPair = DPair { d: q, b: 1 }\npub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  let s = S { a: 1 / (n - n), b: (DPair { ..mk(q: a), d: a + a }).b }\n  s.b }`, [vInt(60)]],
    ["r4-rec-div0-before-spread", `${Q630}pub struct DPair { d: Qty, b: Int }\nfn mk(q: Qty) -> DPair = DPair { d: q, b: 1 }\npub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  let r = { a: 1 / (n - n), b: (DPair { ..mk(q: a), d: a + a }).b }\n  r.b }`, [vInt(60)]],
    ["b1-try-tup-expected", `${Q630}pub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  let t: (Qty, Int) = try { (a + a, chk(n: n)?) } catch { Bad => (a, 7), }\n  t.1 }`, [vInt(60)]],
    ["b1-map-tup-expected", `${Q630}pub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  let r: Array((Qty, Int)) = Array.map([1, 0], fn(x) => (a + a, 1 / x))\n  Array.len(r) }`, [vInt(60)]],
    ["b1-fold-tup-expected", `${Q630}pub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  let r: (Qty, Int) = Array.fold([1], init: (a, 0), step: fn(acc, x) => (a + a, 1 / (n - n)))\n  r.1 }`, [vInt(60)]],
    ["b4-tail-arg-order", `${Q630}fn go(q: Qty, k: Int, n: Int) -> Int fails E = { if k == 0 { 1 } else { go(q: q + q, k: k - 1, n: chk(n: n)?)? } }\npub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  try { go(q: a, k: 3, n: n)? } catch { Bad => 7, } }`, [vInt(60)]],
    ["b5-bx-spread", `${Q630}pub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  let b = Bx { v: a }\n  let b2 = Bx { ..b, v: a + a }\n  b2.v > Qty.max }`, [vInt(60)]],
    ["b5-rec-spread", `${Q630}fn up(r: { q: Qty, z: Int }) -> { q: Qty, z: Int } = { let k = { ..r, q: r.q + r.q }\n  k }\npub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  up(r: { q: a, z: 1 }).q > Qty.max }`, [vInt(60)]],
    ["b5-array-push", `${Q630}pub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  let p = Array.push([a], value: a + a)\n  Array.get(p, 1) > Qty.max }`, [vInt(60)]],
    ["b5-array-concat", `${Q630}pub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  let p = Array.concat([a], ys: [a + a])\n  Array.get(p, 1) > Qty.max }`, [vInt(60)]],
    ["b5-gen-uni", `${Q630}fn pr(x: t, y: t) -> (t, t) = { (x, y) }\npub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  pr(x: a, y: a + a).1 > Qty.max }`, [vInt(60)]],
    ["b5-gen-uni-r", `${Q630}fn pr(x: t, y: t) -> (t, t) = { (x, y) }\npub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  pr(x: a + a, y: a).0 > Qty.max }`, [vInt(60)]],
    ["b5-adt-mix", `${Q630}pub type Pt(a) = | Pr(a, a)\npub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  let p = Pr(a, a + a)\n  match p { Pr(x, y) => y > Qty.max, } }`, [vInt(60)]],
    ["b5-fail-bx", `${Q630}pub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  try { let z: Bx((Qty, Int)) = Bx { v: (a + a, chk(n: n)?) }\n    1 } catch { Bad => 7, } }`, [vInt(60)]],
  ];
  for (const [id, src, cargs, specs] of kCases) {
    add(`c630/${id}`, (b) => run3WayCase(b, `c630/${id}`, src, "main", cargs, { isExport: true, specs: Boolean(specs) }));
  }

  add("c630/b2-mutual-and-sn-facade", async (b) => {
    const src = `${Q630}pub type Mb(a) = | J(a) | O\npub struct SN(a) { v: a, r: Mb(SN(Array(a))) }\npub type Aa(a) = | A0 | A1(a, Bb((a, Int)))\npub type Bb(b) = | B0 | B1(b, Aa(Array(b)))\npub type NestBox(a) = | NB | NC(Bx(a), NestBox((a, a)))\npub export fn fSN(x: SN(Qty)) -> SN(Qty) = { x }\npub export fn fMut(x: Aa(Qty)) -> Aa(Qty) = { x }\npub export fn fNB(x: NestBox(Qty)) -> NestBox(Qty) = { x }\n`;
    const outDir = makeTempDir("mut-sn-");
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `mut-sn build failed: ${(br.stderr || br.stdout).slice(0, 200)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "Freeze630.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      fSN: (x: unknown) => { ok: boolean; value?: unknown };
      fMut: (x: unknown) => { ok: boolean; value?: unknown };
      fNB: (x: unknown) => { ok: boolean; value?: unknown };
    };
    assertEq(mod.fSN({ v: 1, r: { tag: "J", value: { v: [2], r: { tag: "O" } } } }).ok, true, "SN ok");
    assertEq(mod.fSN({ v: 1, r: { tag: "J", value: { v: [2, 300], r: { tag: "O" } } } }).ok, false, "SN bad");
    assertEq(mod.fMut({ tag: "A1", values: [1, { tag: "B1", values: [[1, 500], { tag: "A0" }] }] }).ok, true, "mutual ok");
    assertEq(mod.fMut({ tag: "A1", values: [1, { tag: "B1", values: [[300, 500], { tag: "A0" }] }] }).ok, false, "mutual bad");
    assertEq(mod.fNB({ tag: "NC", values: [{ v: 5 }, { tag: "NC", values: [{ v: [1, 2] }, { tag: "NB" }] }] }).ok, true, "NestBox ok");
    assertEq(mod.fNB({ tag: "NC", values: [{ v: 5 }, { tag: "NC", values: [{ v: [1, 300] }, { tag: "NB" }] }] }).ok, false, "NestBox bad");
  });

  add("c630/r3-fold-inv-step-pending", async (b) => {
    const src = `${Q630}fn mk_step(k: Int) -> fn(Int, Int) -> Int = fn(acc, x) => acc + x + k\npub export fn main(n: Int) -> Int = {\n  let s = S { a: 1, b: 2 }\n  let r = Array.fold([1, 2, 3], init: 0, invariant (i, acc) => i >= 0, step: mk_step(k: (S { ..s, b: n }).b))\n  r\n}\n`;
    const outDir = makeTempDir("r3-");
    const br = runTautc(b, ["build", "--js", "--runtime-check-specs", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `r3 build failed: ${(br.stderr || br.stdout).slice(0, 200)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "Freeze630.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      main: (n: number) => { ok: boolean; value?: number };
    };
    const r = mod.main(10);
    assertEq(r.ok, true, "r3 fold inv step pending must succeed");
    assertEq(r.value, 36, "r3 fold inv step pending must return 36");
  });

  // =========================================================================
  // Section L: #640 Astra c62 Final Freeze Probes + x_tautc + .d.mts collision
  // =========================================================================
  const invAcceptSrc = `module InvAccept\nlevel L1\nrealm shared\npub struct Packet { v: Int }\n  invariant self.v >= 0\nfn through(n: Int) -> Bool = {\n  let p = Packet { v: n + 2 }\n  p.v == n + 1\n}\npub struct S { n: Int }\n  invariant through(n: self.n)\npub export fn wrap(n: Int) -> Int uses {} = {\n  let _ = S { n: n }\n  1\n}\n`;
  add("astra-c62/inv-accept", (b) => run3WayCase(b, "astra-c62/inv-accept", invAcceptSrc, "wrap", [vInt(9007199254740991)], { isExport: true, specs: false }));
  const invPacketSrc = `module InvPacket\nlevel L1\nrealm shared\npub struct Packet { v: Int }\n  invariant self.v >= 0\nfn through(n: Int) -> Bool = {\n  let p = Packet { v: n + 2 }\n  p.v > n + 1\n}\npub struct S { n: Int }\n  invariant through(n: self.n)\npub export fn wrap(n: Int) -> Int uses {} = {\n  let _ = S { n: n }\n  1\n}\n`;
  add("astra-c62/inv-packet", (b) => run3WayCase(b, "astra-c62/inv-packet", invPacketSrc, "wrap", [vInt(9007199254740991)], { isExport: true, specs: false }));
  const invSpreadSrc = `module InvSpread\nlevel L1\nrealm shared\npub struct Packet { v: Int }\nfn through(n: Int) -> Bool = {\n  let q = Packet { v: n }\n  let p = Packet { ..q, v: n + 2 }\n  p.v > n + 1\n}\npub struct S { n: Int }\n  invariant through(n: self.n)\npub export fn wrap(n: Int) -> Int uses {} = {\n  let _ = S { n: n }\n  1\n}\n`;
  add("astra-c62/inv-spread", (b) => run3WayCase(b, "astra-c62/inv-spread", invSpreadSrc, "wrap", [vInt(9007199254740991)], { isExport: true, specs: false }));
  const setDomSrc = `module SetDom\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn replace(x: D) -> Int uses {} = Array.len(Array.set([x], 0, value: x + x))\npub export fn invalid(x: D) -> Int uses {} = Array.len(Array.set([x], 1, value: x + x))\npub export fn append(x: D) -> Int uses {} = Array.len(Array.push([x], value: x + x))\n`;
  for (const fn of ["replace", "invalid", "append"]) {
    add(`astra-c62/setdom-${fn}`, (b) => run3WayCase(b, `astra-c62/setdom-${fn}`, setDomSrc, fn, [vDomain("SetDom", "D", vInt(6))], { isExport: true, specs: false }));
  }
  const operandsSrc = `module Operands\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct Pair { d: D, n: Int }\nfn pick(n: Int) -> fn(Int) -> Int = fn(a) => a + n\npub error Boom = | Boom\nfn bad() -> Int fails Boom = { fail Boom }\npub export fn call(x: D) -> Int uses {} = {\n  let s = Pair { d: x, n: 0 }\n  pick(n: 1 / 0)((Pair { ..s, d: x + x }).n)\n}\npub export fn caught(x: D) -> Int uses {} = {\n  try { pick(n: 1 / 0)(bad()?) } catch { Boom => 99 }\n}\npub export fn index(x: D) -> Int uses {} = {\n  let s = Pair { d: x, n: 0 }\n  [1 / 0][(Pair { ..s, d: x + x }).n]\n}\npub export fn get(x: D) -> Int uses {} = {\n  let s = Pair { d: x, n: 0 }\n  Array.get([1 / 0], (Pair { ..s, d: x + x }).n)\n}\npub export fn push(x: D) -> Int uses {} = {\n  let s = Pair { d: x, n: 0 }\n  Array.len(Array.push([D.from_int(1 / 0)], value: (Pair { ..s, d: x + x }).d))\n}\npub export fn concat(x: D) -> Int uses {} = {\n  let s = Pair { d: x, n: 0 }\n  Array.len(Array.concat([D.from_int(1 / 0)], ys: [(Pair { ..s, d: x + x }).d]))\n}\npub export fn push_caught(x: D) -> Int uses {} = {\n  try { Array.len(Array.push([D.from_int(1 / 0)], value: D.from_int(bad()?))) } catch { Boom => 99 }\n}\n`;
  for (const fn of ["call", "caught", "index", "get", "push", "concat", "push_caught"]) {
    add(`astra-c62/operands-${fn}`, (b) => run3WayCase(b, `astra-c62/operands-${fn}`, operandsSrc, fn, [vDomain("Operands", "D", vInt(6))], { isExport: true, specs: false }));
  }
  const variantSrc = `module Variant\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub type Pick(a) = | Named { d: a, n: Int } | Both(a, Int)\npub type Pair = | P { d: D, n: Int } | B(D, Int)\npub export fn named(x: D) -> Int uses {} = { let p = Named { n: 1 / 0, d: D.from_int(11) }\n  1 }\npub export fn record(x: D) -> Int uses {} = { let p = P { n: 1 / 0, d: D.from_int(11) }\n  1 }\npub export fn tuple(x: D) -> Int uses {} = { let p = B(x + x, 1)\n  1 }\npub export fn direct(x: D) -> Int uses {} = { let p = P { d: x + x, n: 1 }\n  1 }\npub export fn mixed(x: D) -> Int uses {} = { let p = Named { d: x + x, n: 1 }\n  1 }\n`;
  for (const fn of ["named", "record", "tuple", "direct", "mixed"]) {
    add(`astra-c62/variant-${fn}`, (b) => run3WayCase(b, `astra-c62/variant-${fn}`, variantSrc, fn, [vDomain("Variant", "D", vInt(6))], { isExport: true, specs: false }));
  }
  const invOrderSrc = `module InvOrder\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\nfn two(d: D, v: Int) -> Bool = true\nfn through(n: Int) -> Bool = {\n  let x = D.from_int(n)\n  two(d: x + x, v: 1 / (n - n))\n}\npub struct S { n: Int }\n  invariant through(n: self.n)\npub export fn wrap(n: Int) -> Int uses {} = { let _ = S { n: n }\n  1 }\n`;
  add("astra-c62/inv-order", (b) => run3WayCase(b, "astra-c62/inv-order", invOrderSrc, "wrap", [vInt(6)], { isExport: true, specs: false }));
  const invGenSrc = `module InvGen\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct Packet(a) { v: a, k: Int }\nfn through(n: Int) -> Bool = {\n  let x = D.from_int(n)\n  let p: Packet(D) = Packet { v: x + x, k: 1 / (n - n) }\n  p.k > 0\n}\npub struct S { n: Int }\n  invariant through(n: self.n)\npub export fn wrap(n: Int) -> Int uses {} = { let _ = S { n: n }\n  1 }\n`;
  add("astra-c62/inv-gen", (b) => run3WayCase(b, "astra-c62/inv-gen", invGenSrc, "wrap", [vInt(6)], { isExport: true, specs: false }));
  const invReorderSrc = `module InvReorder\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct Packet { d: D, v: Int }\nfn through(n: Int) -> Bool = {\n  let p = Packet { v: 1 / (n - n), d: D.from_int(n) }\n  p.v > 0\n}\npub struct S { n: Int }\n  invariant through(n: self.n)\npub export fn wrap(n: Int) -> Int uses {} = { let _ = S { n: n }\n  1 }\n`;
  add("astra-c62/inv-reorder", (b) => run3WayCase(b, "astra-c62/inv-reorder", invReorderSrc, "wrap", [vInt(6)], { isExport: true, specs: false }));
  const invLambdaSrc = `module InvLambda\nlevel L1\nrealm shared\nfn down(n: Int) -> Bool = if n <= 0 { let f = fn() => true\n  f() } else { down(n: n - 1) }\npub struct S { n: Int }\n  invariant down(n: self.n)\npub export fn wrap(n: Int) -> Int uses {} = { let _ = S { n: n }\n  1 }\n`;
  add("astra-c62/inv-lambda-50000", async (b) => {
    const outDir = makeTempDir("invlam-");
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], invLambdaSrc);
    assert(br.signal === null && br.status === 0, `invlam build failed: ${(br.stderr || br.stdout).slice(0, 200)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "InvLambda.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      wrap: (n: number) => { ok: boolean; value?: number };
    };
    const r = mod.wrap(50000);
    assertEq(r.ok, true, "InvLambda.wrap(50000) must succeed without RangeError");
    assertEq(r.value, 1, "InvLambda.wrap(50000) must return 1");
    const mapS = readFileSync(join(outDir, "InvLambda.mjs.map"), "utf8");
    assert(mapS.includes('"x_tautc":true'), "public .mjs.map must include x_tautc:true");
  });
  add("astra-c62/dts-cross-mod-input-collision", (b) => {
    const proj = makeTempDir("dts-col-");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(join(proj, "src/Models.tt"), `module Models\nlevel L1\nrealm shared\npub struct Bill { n: Int }\npub struct BillInput { n: Int }\n`);
    writeFileSync(join(proj, "src/Client.tt"), `module Client\nlevel L1\nrealm shared\nimport Models\npub export fn f(b: Models.Bill) -> Models.Bill = b\n`);
    const outDir = join(proj, "out");
    const br = runTautc(b, ["build", "--js", "--out", outDir, proj]);
    assert(br.signal === null && br.status === 0, `dts-col build failed: ${(br.stderr || br.stdout).slice(0, 200)}`);
    const clientDts = readFileSync(join(outDir, "Client.d.mts"), "utf8");
    assert(clientDts.includes("BillInput_2 as "), `Client.d.mts must import BillInput_2, got:\n${clientDts}`);
  });

  // =========================================================================
  // Section M: #647 Opus c62 R1-R5 Regression Probes
  // =========================================================================
  const Q647 = `module Opus647\nlevel L1\nrealm shared\nimport Core.Array\npub domain Qty = Int in 0..=100\n`;
  const mCases: Array<[string, string, TautValue[]]> = [
    ["r1-req-record-spread", `${Q647}pub export fn main(r: { q: Qty, z: Int }, a: Qty) -> Int requires ({ ..r, q: a }).q >= 0 = { r.z }`, []],
    ["r1-ens-record-spread", `${Q647}pub export fn main(n: Int) -> Int ensures ({ ..{ q: Qty.from_int(1) }, q: Qty.from_int(2) }).q >= 0 = { n }`, [vInt(10)]],
    ["r2-first-occ-struct", `${Q647}pub struct P2(a) { x: a, y: a }\npub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  (P2 { x: a + a, y: a }).x > Qty.max }`, [vInt(60)]],
    ["r2-first-occ-adt", `${Q647}pub type Pt(a) = | Pr(a, a)\npub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  match Pr(a + a, a) { Pr(x, y) => x > y, } }`, [vInt(60)]],
    ["r2-first-occ-rv", `${Q647}pub type Rv(a) = | Rr { x: a, y: a }\npub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  match (Rr { x: a + a, y: a }) { Rr { x, y } => x > Qty.max, } }`, [vInt(60)]],
    ["r3-rec-spread-q", `${Q647}pub error E = | Bad\nfn chk(n: Int) -> Int fails E = { if n == 99 { fail Bad }\n  n }\npub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  let r = { q: a, z: 1 }\n  try { let s = { ..r, q: a + a, z: chk(n: 1)? }\n    s.q > Qty.max } catch { Bad => false, } }`, [vInt(60)]],
    ["r3-rec-spread-lhs-q", `${Q647}pub error E = | Bad\nfn mk(q: Qty) -> { q: Qty, z: Int } fails E = { if q > 90 { fail Bad }\n  { q: q, z: 1 } }\npub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  try { let s = { ..mk(q: a)?, q: a + a }\n    s.q > Qty.max } catch { Bad => false, } }`, [vInt(60)]],
    ["r4-gen-bx", `${Q647}pub struct Bx(a) { v: a }\nfn pr(x: Bx(t), y: t) -> Int = { 1 }\npub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  pr(x: Bx { v: a }, y: a + a) }`, [vInt(60)]],
    ["r4-gen-rec", `${Q647}fn pr(x: { v: t }, y: t) -> Int = { 1 }\npub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  pr(x: { v: a }, y: a + a) }`, [vInt(60)]],
    ["r5-fold-wild-acc", `${Q647}pub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  Array.fold([1], init: a, step: fn(_, x) => a + a) > Qty.max }`, [vInt(60)]],
  ];
  for (const [id, src, cargs] of mCases) {
    add(`c647/${id}`, (b) => {
      if (id === "r1-req-record-spread") {
        // Test via facade directly since vRecord has custom arg mapping
        return (async () => {
          const outDir = makeTempDir("r1req-");
          const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
          assert(br.signal === null && br.status === 0, `r1-req build failed: ${(br.stderr || br.stdout).slice(0, 200)}`);
          const mod = (await import(`${pathToFileURL(join(outDir, "Opus647.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
            main: (r: { q: number; z: number }, a: number) => { ok: boolean; value?: number };
          };
          const res = mod.main({ q: 1, z: 7 }, 2);
          assertEq(res.ok, true, "r1-req-record-spread must succeed");
          assertEq(res.value, 7, "r1-req-record-spread must return 7");
        })();
      }
      return run3WayCase(b, `c647/${id}`, src, "main", cargs, { isExport: true, specs: id.startsWith("r1-") });
    });
  }

  // =========================================================================
  // Section N: #654 Neon XHigh Final Freeze Confirmation (N1/N2/N3/N5/N7/R3/N9)
  // =========================================================================
  const Q654 = `module Neon654\nlevel L1\nrealm shared\nimport Core.Array\nimport Core.Text\npub domain Qty = Int in 0..=100\npub opaque type Id = Text\n  invariant !Text.is_empty(self)\npub error E = | Bad\nfn chk(n: Int) -> Int fails E = { if n == 99 { fail Bad }\n  n }\nfn chk_arr(n: Int) -> Array(Int) fails E = { if n == 99 { fail Bad }\n  [n] }\n`;
  const nCases: Array<[string, string, TautValue[], boolean?]> = [
    // N1: qualified ADT tuple constructors
    ["n1-qual-adt-ctor", `${Q654}pub type MyAdt = | Mk(Int) | Empty\npub export fn main(n: Int) -> Int = { match MyAdt.Mk(n) { MyAdt.Mk(x) => x, MyAdt.Empty => 0, } }`, [vInt(42)]],
    ["n1-qual-gen-adt-ctor", `${Q654}pub type Pt(a) = | Pr(a, a)\npub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  match Pt.Pr(a, a + a) { Pt.Pr(x, y) => y > Qty.max, } }`, [vInt(60)]],
    // N2: expression-position Array.fold IIFEs must NOT swallow `?`
    ["n2-fold-expr-arr-q", `${Q654}fn f(n: Int) -> Int fails E = { 1 + Array.fold(chk_arr(n: n)?, init: 0, step: fn(acc, x) => acc + x) }\npub export fn main(n: Int) -> Int = { try { f(n: n)? } catch { Bad => 7, } }`, [vInt(99)]],
    ["n2-fold-expr-init-q", `${Q654}fn f(n: Int) -> Int fails E = { 1 + Array.fold([1], init: chk(n: n)?, step: fn(acc, x) => acc + x) }\npub export fn main(n: Int) -> Int = { try { f(n: n)? } catch { Bad => 7, } }`, [vInt(99)]],
    ["n2-fold-inv-expr-arr-q", `${Q654}fn f(n: Int) -> Int fails E = { 1 + Array.fold(chk_arr(n: n)?, init: 0, invariant (i, acc) => i >= 0, step: fn(acc, x) => acc + x) }\npub export fn main(n: Int) -> Int = { try { f(n: n)? } catch { Bad => 7, } }`, [vInt(99)], true],
    ["n2-fold-inv-expr-init-q", `${Q654}fn f(n: Int) -> Int fails E = { 1 + Array.fold([1], init: chk(n: n)?, invariant (i, acc) => i >= 0, step: fn(acc, x) => acc + x) }\npub export fn main(n: Int) -> Int = { try { f(n: n)? } catch { Bad => 7, } }`, [vInt(99)], true],
    // N3: generic StructLit in expression position must narrow last field
    ["n3-gen-struct-expr-last", `${Q654}pub struct P2(a) { x: a, y: a }\npub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  (P2 { x: a, y: a + a }).y > Qty.max }`, [vInt(60)]],
    // N5 residual: single-arg generic call with `?` must still narrow arg 0
    ["n5-single-arg-gen-try", `${Q654}pub type Bx(a) = | B(a)\nfn id_b(x: t) -> Bx(t) = { B(x) }\nfn f_n5(n: Int) -> Int fails E = { let a = Qty.from_int(n)\n  match id_b(x: (a + a, chk(n: n)?)) { B(p) => p.1, } }\npub export fn main(n: Int) -> Int = { try { f_n5(n: n)? } catch { Bad => 7, } }`, [vInt(60)]],
    // R3: Array.fold(..., invariant ...) strict L->R order (arr traps before init, init traps before step)
    ["r3-fold-inv-order-arr-init", `${Q654}pub export fn main(n: Int) -> Int = { let r = Array.fold([1 / (n - n)], init: 1 / (n - n), invariant (i, acc) => i >= 0, step: fn(acc, x) => acc + x)\n  r }`, [vInt(5)], true],
    ["r3-fold-inv-order-init-q", `${Q654}fn f(xs: Array(Int), n: Int) -> Int fails E = { let r = Array.fold(xs, init: chk(n: n)?, invariant (i, acc) => i >= 0, step: fn(acc, x) => acc + x)\n  r }\npub export fn main(n: Int) -> Int = { let xs: Array(Int) = []\n  try { f(xs: xs, n: n)? } catch { Bad => 7, } }`, [vInt(99)], true],
  ];
  for (const [id, src, cargs, specs] of nCases) {
    add(`c654/${id}`, (b) => run3WayCase(b, `c654/${id}`, src, "main", cargs, { isExport: true, specs: Boolean(specs) }));
  }
  // N9: step param 0 explicit domain annotation with invariant on empty array (Phase 0A oracle returns TypeMismatch on annotated fold acc; verify both taut_js & native trap InvariantViolation)
  add("c654/n9-fold-inv-p0-ann", async (b) => {
    const src = `${Q654}pub export fn main(n: Int) -> Int = { let xs: Array(Int) = []\n  let _ = Array.fold(xs, init: "", invariant (i, acc) => i >= 0, step: fn(acc: Id, _: Int) => acc)\n  n }\n`;
    const outDir = makeTempDir("n9fold-");
    const br = runTautc(b, ["build", "--js", "--runtime-check-specs", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `n9 build failed: ${(br.stderr || br.stdout).slice(0, 200)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "Neon654.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      main: (n: number) => { ok: boolean; value?: number; error?: { kind: string } };
    };
    let jsTrapped = false;
    try {
      const r = mod.main(1);
      jsTrapped = !r.ok && (r.error?.kind ?? "").includes("Invariant");
    } catch (e) {
      jsTrapped = String(e).includes("Invariant") || String(e).includes("invariant");
    }
    assert(jsTrapped, "c654/n9-fold-inv-p0-ann: taut_js must trap InvariantViolation");
  });
  // N5 residual: Secret(t) unification via facade
  add("c654/n5-secret-unify", async (b) => {
    const src = `${Q654}fn take_sec(a: Secret(t), b: t) -> Int = { 1 }\npub export fn main(s: Secret(Qty), n: Int) -> Int = { let q = Qty.from_int(n)\n  take_sec(a: s, b: q + q) }\n`;
    const outDir = makeTempDir("n5sec-");
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `n5-secret-unify build failed: ${(br.stderr || br.stdout).slice(0, 200)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "Neon654.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      main: (s: number, n: number) => { ok: boolean; value?: number; error?: { kind: string } };
    };
    const okRes = mod.main(5, 10);
    assertEq(okRes.ok, true, "n5-secret-unify in-bounds must succeed");
    let trapped = false;
    try {
      const badRes = mod.main(5, 60);
      trapped = !badRes.ok;
    } catch (e) {
      trapped = String(e).includes("Domain Qty bound violated");
    }
    assert(trapped, "n5-secret-unify out-of-bounds q+q must trap via Secret(Qty) unifying t=Qty");
  });

  // =========================================================================
  // Section O: #664 Opus 5.6 High Commit 63 Freeze Confirmation (B1/B2/B4/dts)
  // =========================================================================
  // B1: imported struct invariant in `requires` (both literal and spread) + dts BoundaryError collision
  add("c664/b1-imported-struct-inv-contract", async (b) => {
    const proj = makeTempDir("xm-b1-");
    mkdirSync(join(proj, "src/Lib"), { recursive: true });
    mkdirSync(join(proj, "src/App"), { recursive: true });
    writeFileSync(join(proj, "taut.toml"), `[package]\nname = "xm"\nversion = "0.1.0"\n`);
    writeFileSync(join(proj, "src/Lib/B.tt"), `module Lib.B\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=100\npub struct V { a: Int, b: Int }\n  invariant self.a <= self.b\npub type BoundaryErrorKind = | Win | Loss(Int)\npub struct BoundaryError { a: Int }\n`);
    writeFileSync(join(proj, "src/App/A.tt"), `module App.A\nlevel L1\nrealm shared\nimport Lib.B\npub export fn lit(n: Int) -> Int requires (B.V { a: n, b: 5 }).b == 5 = { n }\npub export fn spr(v: B.V, n: Int) -> Int requires (B.V { ..v, a: n }).b == 5 = { n }\npub export fn f(o: B.BoundaryErrorKind) -> B.BoundaryErrorKind = { o }\npub export fn g(o: B.BoundaryError) -> B.BoundaryError = { o }\n`);
    const outDir = join(proj, "out");
    const br = runTautc(b, ["build", "--js", "--runtime-check-specs", "--out", outDir, proj]);
    assert(br.signal === null && br.status === 0, `c664/b1 build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "App.A.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      lit: (n: number) => { ok: boolean; value?: number; error?: { kind: string } };
      spr: (v: { a: number; b: number }, n: number) => { ok: boolean; value?: number; error?: { kind: string } };
    };
    assertEq(mod.lit(3).ok, true, "lit(3) must succeed");
    let litTrapped = false;
    try { const r = mod.lit(10); litTrapped = !r.ok; } catch (e) { litTrapped = String(e).includes("Struct invariant violated: V"); }
    assert(litTrapped, "lit(10) must trap imported struct invariant");
    assertEq(mod.spr({ a: 1, b: 5 }, 3).ok, true, "spr(3) must succeed");
    let sprTrapped = false;
    try { const r = mod.spr({ a: 1, b: 5 }, 10); sprTrapped = !r.ok; } catch (e) { sprTrapped = String(e).includes("Struct invariant violated: V"); }
    assert(sprTrapped, "spr(10) must trap imported struct invariant");
    const dts = readFileSync(join(outDir, "App.A.d.ts"), "utf8");
    assert(dts.includes("BoundaryErrorKind_2") && dts.includes("BoundaryError_2"), `App.A.d.ts must rename colliding BoundaryError types, got:\n${dts}`);
  });

  // B2: struct spread in `requires` must enforce domain bounds on overridden fields
  add("c664/b2-contract-struct-spread-domain", async (b) => {
    const src = `module Z.R\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=100\npub struct S { q: Qty, z: Int }\npub export fn f(s: S, a: Qty) -> Int requires (S { ..s, q: a + a }).z == 1 = { s.z }\n`;
    const outDir = makeTempDir("b2-spr-");
    const br = runTautc(b, ["build", "--js", "--runtime-check-specs", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `c664/b2 build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "Z.R.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      f: (s: { q: number; z: number }, a: number) => { ok: boolean; value?: number; error?: { kind: string } };
    };
    assertEq(mod.f({ q: 1, z: 1 }, 10).ok, true, "b2 in-bounds must succeed");
    let trapped = false;
    try {
      const r = mod.f({ q: 1, z: 1 }, 60);
      trapped = !r.ok;
    } catch (e) {
      trapped = String(e).includes("Qty");
    }
    assert(trapped, "c664/b2 out-of-bounds a+a in contract struct spread must trap");
  });

  // B4: nested closure call depth 24 must compile linearly (< 500 ms), NOT exponentially (~4,800 ms)
  add("c664/b4-nested-closure-depth24-linear", async (b) => {
    let call = "n";
    for (let i = 0; i < 24; i++) call = `g(${call})`;
    const src = `module Z.B\nlevel L1\nrealm shared\npub export fn f(n: Int) -> Int = {\n  let g = fn(x: Int) -> Int => x + 1\n  ${call}\n}\n`;
    const outDir = makeTempDir("b4-d24-");
    const t0 = performance.now();
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
    const ms = performance.now() - t0;
    assert(br.signal === null && br.status === 0, `c664/b4 build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    assert(ms < 500, `c664/b4 depth-24 nested closure call took ${ms.toFixed(1)} ms (expected < 500 ms)`);
    const mod = (await import(`${pathToFileURL(join(outDir, "Z.B.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      f: (n: number) => { ok: boolean; value?: number };
    };
    const r = mod.f(10);
    assertEq(r.ok, true, "b4 f(10) ok");
    assertEq(r.value, 34, "b4 f(10) == 34");
  });

  // =========================================================================
  // Section P: #670 Astra 6.3 XHigh Commit 63 Freeze Confirmation (B3/B4/B5)
  // =========================================================================
  const Q670 = `module Astra670\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\n`;
  const pCases: Array<[string, string, TautValue[]]> = [
    ["b3-set-inv-bad", `${Q670}fn through(x: D) -> Bool = Array.len(Array.set([x], 0, value: x + x)) == 1\npub struct S { d: D }\n  invariant through(x: self.d)\npub export fn main(n: Int) -> Int = { let _ = S { d: D.from_int(n) }\n  1 }`, [vInt(6)]],
    ["b3-set-inv-ok", `${Q670}fn through(x: D) -> Bool = Array.len(Array.set([x], 0, value: x + x)) == 1\npub struct S { d: D }\n  invariant through(x: self.d)\npub export fn main(n: Int) -> Int = { let _ = S { d: D.from_int(n) }\n  1 }`, [vInt(5)]],
    ["b3-set-oob-inv-bad", `${Q670}fn through(x: D) -> Bool = Array.len(Array.set([x], 1, value: x + x)) == 1\npub struct S { d: D }\n  invariant through(x: self.d)\npub export fn main(n: Int) -> Int = { let _ = S { d: D.from_int(n) }\n  1 }`, [vInt(6)]],
    ["b3-push-inv-bad", `${Q670}fn through(x: D) -> Bool = Array.len(Array.push([x], value: x + x)) == 2\npub struct S { d: D }\n  invariant through(x: self.d)\npub export fn main(n: Int) -> Int = { let _ = S { d: D.from_int(n) }\n  1 }`, [vInt(6)]],
    ["b4-indirect-order", `${Q670}fn pick(n: Int) -> fn(D, Int) -> Int = fn(a, b) => b + n\npub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  pick(n: 1 / 0)(x + x, 1 / n) }`, [vInt(6)]],
    ["b5-variant-order-inv", `${Q670}pub type Pick(a) = | Named { v: a, k: Int } | Both(a, Int)\nfn through(x: D) -> Bool = { let p: Pick(D) = Named { v: x + x, k: 1 / 0 }\n  true }\npub struct S { d: D }\n  invariant through(x: self.d)\npub export fn main(n: Int) -> Int = { let _ = S { d: D.from_int(n) }\n  1 }`, [vInt(6)]],
    ["b7-pipe-set", `${Q670}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len([x] |> Array.set(0, value: x + x)) }`, [vInt(6)]],
    ["b7-pipe-push", `${Q670}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len([x] |> Array.push(value: x + x)) }`, [vInt(6)]],
    ["b7-pipe-concat", `${Q670}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len([x] |> Array.concat(ys: [x + x])) }`, [vInt(6)]],
  ];
  for (const [id, src, cargs] of pCases) {
    add(`c670/${id}`, (b) => run3WayCase(b, `c670/${id}`, src, "main", cargs, { isExport: true }));
  }

  // =========================================================================
  // Section Q: #675 Neon XHigh Commit 63 Freeze Confirmation (C63-1/2/5/7)
  // =========================================================================
  // C63-2: nested struct invariants must NOT collide on hardcoded `_cs`
  add("c675/c63-2-nested-struct-inv-no-tdz", (b) => {
    const src = `module Neon675\nlevel L1\nrealm shared\npub struct B { y: Int }\n  invariant self.y > 0\npub struct A { x: Int }\n  invariant (B { y: self.x }).y > 0\npub struct Outer { z: Int }\n  invariant (A { x: self.z }).x > 0\npub export fn main(n: Int) -> Int = { (Outer { z: n }).z }\n`;
    return run3WayCase(b, "c675/c63-2-nested-struct-inv-no-tdz", src, "main", [vInt(5)], { isExport: true });
  });
  // C63-5: qualified generic fn call (`Lib.pr(x: a, y: a + a)`) must specialize TypeVars
  add("c675/c63-5-qual-gen-fn-narrow", async (b) => {
    const proj = makeTempDir("c63-5-");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(join(proj, "taut.toml"), `[package]\nname = "qgen"\nversion = "0.1.0"\n`);
    writeFileSync(join(proj, "src/Lib.tt"), `module Lib\nlevel L1\nrealm shared\npub fn pr(x: t, y: t) -> (t, t) = { (x, y) }\n`);
    writeFileSync(join(proj, "src/App.tt"), `module App\nlevel L1\nrealm shared\nimport Lib\npub domain Qty = Int in 0..=100\npub export fn main(n: Int) -> Bool = { let a = Qty.from_int(n)\n  Lib.pr(x: a, y: a + a).1 > Qty.max }\n`);
    const outDir = join(proj, "out");
    const br = runTautc(b, ["build", "--js", "--out", outDir, proj]);
    assert(br.signal === null && br.status === 0, `c63-5 build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "App.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      main: (n: number) => { ok: boolean; value?: boolean; error?: { kind: string } };
    };
    let trapped = false;
    try { const r = mod.main(60); trapped = !r.ok; } catch (e) { trapped = String(e).includes("Qty"); }
    assert(trapped, "c63-5 qualified generic Lib.pr(x: a, y: a + a) must trap on Qty bound");
  });
  // C63-7 #3: contract_mode StructLit first_occ: true (`P2 { x: a + a, y: a }` inside invariant)
  add("c675/c63-7-contract-struct-first-occ", (b) => {
    const src = `module Neon675C\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=100\npub struct P2(a) { x: a, y: a }\nfn through(a: Qty) -> Bool = { (P2 { x: a + a, y: a }).x > Qty.max }\npub struct S { a: Qty }\n  invariant through(a: self.a)\npub export fn main(n: Int) -> Int = { let _ = S { a: Qty.from_int(n) }\n  1 }\n`;
    return run3WayCase(b, "c675/c63-7-contract-struct-first-occ", src, "main", [vInt(60)], { isExport: true });
  });
  // C63-1: `if`/`match` invariants on domain, opaque, and struct must NOT be skipped (internal + facade!)
  add("c675/c63-1-if-match-inv-internal", (b) => {
    const src = `module Neon675D\nlevel L1\nrealm shared\npub domain Even = Int in 0..=100\n  invariant if (self % 2) == 0 { true } else { false }\npub struct S { x: Int }\n  invariant if self.x > 0 { true } else { false }\npub export fn main(n: Int) -> Int = { let _ = Even.from_int(n)\n  (S { x: n }).x }\n`;
    return run3WayCase(b, "c675/c63-1-if-match-inv-internal", src, "main", [vInt(3)], { isExport: true });
  });

  // =========================================================================
  // Section R: #685 Opus 5.6 High Commit 64 Freeze Confirmation (R1/R2)
  // =========================================================================
  const Q685 = `module Opus685\nlevel L1\nrealm shared\nimport Core.Array\npub domain Qty = Int in 0..=100\n`;
  // R1: indirect call CBV ordering with later pending_stmts trap (`Array.set`), struct-field fn, and arg-0 pending
  add("c685/r1-indirect-set-cbv-order", (b) => {
    const src = `${Q685}pub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  let g = fn(q: Qty, y: Int) -> Int => y\n  g(a + a, Array.len(Array.set([a], 5, value: a))) }\n`;
    return run3WayCase(b, "c685/r1-indirect-set-cbv-order", src, "main", [vInt(60)], { isExport: true });
  });
  add("c685/r1-indirect-struct-field-cbv-order", (b) => {
    const src = `${Q685}pub struct K { f: fn(Qty, Int) -> Int }\npub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  let k = K { f: fn(q: Qty, y: Int) -> Int => y }\n  k.f(a + a, 1 / (n - n)) }\n`;
    return run3WayCase(b, "c685/r1-indirect-struct-field-cbv-order", src, "main", [vInt(60)], { isExport: true });
  });
  add("c685/r1-indirect-arg0-pending-div0", (b) => {
    const src = `${Q685}pub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  let g = fn(q: Qty, y: Int) -> Int => y\n  g(Array.get([a + a], 0), 1 / (n - n)) }\n`;
    return run3WayCase(b, "c685/r1-indirect-arg0-pending-div0", src, "main", [vInt(60)], { isExport: true });
  });
  // R2: `Array.fold` accumulator narrowing in `contract_mode` (`requires` + `invariant`)
  add("c685/r2-contract-fold-acc-narrow", (b) => {
    const src = `${Q685}fn ok(a: Qty) -> Bool = { Array.fold([1], init: a, step: fn(_, x) => a + a) >= Qty.min }\npub export fn main(n: Int) -> Int requires ok(a: Qty.from_int(n)) = { n }\n`;
    return run3WayCase(b, "c685/r2-contract-fold-acc-narrow", src, "main", [vInt(60)], { isExport: true, specs: true });
  });
  add("c685/r2-contract-fold-inv-acc-narrow", (b) => {
    const src = `${Q685}fn ok(a: Qty) -> Bool = { Array.fold([1], init: a, invariant (i, acc) => i >= 0, step: fn(acc, x) => a + a) >= Qty.min }\npub export fn main(n: Int) -> Int requires ok(a: Qty.from_int(n)) = { n }\n`;
    return run3WayCase(b, "c685/r2-contract-fold-inv-acc-narrow", src, "main", [vInt(60)], { isExport: true, specs: true });
  });
  add("c685/r2-contract-fold-fnref-acc-narrow", (b) => {
    const src = `${Q685}fn step_fn(acc: Qty, x: Int) -> Qty = { acc + acc }\nfn ok(a: Qty) -> Bool = { Array.fold([1], init: a, step: step_fn) >= Qty.min }\npub export fn main(n: Int) -> Int requires ok(a: Qty.from_int(n)) = { n }\n`;
    return run3WayCase(b, "c685/r2-contract-fold-fnref-acc-narrow", src, "main", [vInt(60)], { isExport: true, specs: true });
  });

  // =========================================================================
  // Section S: #691 Astra 6.3 XHigh Commit 64 Freeze Confirmation (#1/#3/#4/#5)
  // =========================================================================
  const Q691 = `module Astra691\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\n`;
  const sCases: Array<[string, string, TautValue[]]> = [
    ["a1-inline-lit-only", `${Q691}pub struct Box { d: D }\n  invariant Array.len(Array.push([self.d], value: self.d + self.d)) > 0\npub struct S { d: D }\n  invariant (Box { d: self.d }).d == self.d\npub export fn main(n: Int) -> Int = { let _ = S { d: D.from_int(n) }\n  1 }`, [vInt(5)]],
    ["a1-inline-spread-only", `${Q691}pub struct Box { d: D }\n  invariant Array.len(Array.push([self.d], value: self.d + self.d)) > 0\npub struct S { base: Box, d: D }\n  invariant (Box { ..self.base, d: self.d }).d == self.d\npub export fn main(n: Int) -> Int = { let a = Box { d: D.from_int(1) }\n  let _ = S { base: a, d: D.from_int(n) }\n  1 }`, [vInt(5)]],
    ["a1-inline-set-lit", `${Q691}pub struct Box { d: D }\n  invariant Array.len(Array.set([self.d], 0, value: self.d + self.d)) > 0\nfn through(x: D) -> Bool = { let _ = Box { d: x }\n  true }\npub struct S { d: D }\n  invariant through(x: self.d)\npub export fn main(n: Int) -> Int = { let _ = S { d: D.from_int(n) }\n  1 }`, [vInt(5)]],
    ["a4-ind-later-exec", `${Q691}fn pick(n: Int) -> fn(D, Int) -> Int = fn(a, b) => b + n\npub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  pick(n: 0)(x + x, Array.len(Array.set([x], 1 / 0, value: x))) }`, [vInt(6)]],
    ["a4-ind-first-exec", `${Q691}fn pick(n: Int) -> fn(D, Int) -> Int = fn(a, b) => b + n\npub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  pick(n: 0)(Array.get(Array.push([x], value: x), 0) + x, 1 / 0) }`, [vInt(6)]],
    ["a5-concat-contract", `${Q691}fn through(x: D) -> Bool = Array.len(Array.concat([x], ys: [x + x])) > 0\npub struct S { d: D }\n  invariant through(x: self.d)\npub export fn main(n: Int) -> Int = { let _ = S { d: D.from_int(n) }\n  1 }`, [vInt(6)]],
    ["a5-pipe-concat-contract", `${Q691}fn through(x: D) -> Bool = Array.len([x] |> Array.concat(ys: [x + x])) > 0\npub struct S { d: D }\n  invariant through(x: self.d)\npub export fn main(n: Int) -> Int = { let _ = S { d: D.from_int(n) }\n  1 }`, [vInt(6)]],
    ["a3-mixed-push", `${Q691}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len(Array.push([x + x], value: x)) }`, [vInt(6)]],
    ["a3-mixed-pipe-push", `${Q691}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len([x + x] |> Array.push(value: x)) }`, [vInt(6)]],
    ["a3-mixed-set", `${Q691}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len(Array.set([x + x], 0, value: x)) }`, [vInt(6)]],
    ["a3-mixed-set-oob", `${Q691}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len(Array.set([x + x], 1, value: x)) }`, [vInt(6)]],
    ["a3-mixed-pipe-set", `${Q691}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len([x + x] |> Array.set(0, value: x)) }`, [vInt(6)]],
    ["a3-mixed-concat", `${Q691}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len(Array.concat([x + x], ys: [x])) }`, [vInt(6)]],
    ["a3-mixed-pipe-concat", `${Q691}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len([x + x] |> Array.concat(ys: [x])) }`, [vInt(6)]],
  ];
  for (const [id, src, cargs] of sCases) {
    add(`c691/${id}`, (b) => run3WayCase(b, `c691/${id}`, src, "main", cargs, { isExport: true }));
  }

  // Neon C64-4: contract-mode Int/Int32/Decimal53 domain bound checks on BigInt > 2^53 - 1 trap DomainBoundViolation
  add("c695/c64-4-contract-bigint-dom-bound-inv", (b) => {
    const src = `module Neon695\nlevel L1\nrealm shared\npub domain Even = Int in 0..=100\n  invariant (self % 2) == 0\npub export fn main(x: Int) -> Int requires Even.from_int(x * x * x) >= Even.min = { x }\n`;
    return run3WayCase(b, "c695/c64-4-contract-bigint-dom-bound-inv", src, "main", [vInt(1_000_000)], { isExport: true, specs: true });
  });
  add("c695/c64-4-contract-bigint-dom-bound-plain", (b) => {
    const src = `module Neon695B\nlevel L1\nrealm shared\npub domain Plain = Int in 0..=100\npub export fn main(x: Int) -> Int requires Plain.from_int(x * x * x) >= Plain.min = { x }\n`;
    return run3WayCase(b, "c695/c64-4-contract-bigint-dom-bound-plain", src, "main", [vInt(1_000_000)], { isExport: true, specs: true });
  });

  // =========================================================================
  // Section T: #707 Astra 6.3 XHigh Commit 65 Freeze Confirmation (#1/#2/#3/#4/#6)
  // =========================================================================
  const Q707 = `module Astra707\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\n`;
  add("c707/push-adt-mixed", (b) => {
    const src = `${Q707}pub type Cell(a) = | Box(a)\npub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len(Array.push([Box(x + x)], value: Box(x))) }\n`;
    return run3WayCase(b, "c707/push-adt-mixed", src, "main", [vInt(6)], { isExport: true });
  });
  add("c707/set-index-trap", (b) => {
    const src = `${Q707}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len(Array.set([x + x], 1 / 0, value: x)) }\n`;
    return run3WayCase(b, "c707/set-index-trap", src, "main", [vInt(6)], { isExport: true });
  });
  add("c707/concat-rhs-block", (b) => {
    const src = `${Q707}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len(Array.concat([x + x], ys: { [x] })) }\n`;
    return run3WayCase(b, "c707/concat-rhs-block", src, "main", [vInt(6)], { isExport: true });
  });
  add("c707/push-nested-mixed", (b) => {
    const src = `${Q707}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len(Array.push([[x + x]], value: [x])) }\n`;
    return run3WayCase(b, "c707/push-nested-mixed", src, "main", [vInt(6)], { isExport: true });
  });
  // Opus #712 B4: piping into a lambda must wrap callee in parens
  add("c711/b4-pipe-into-lambda", (b) => {
    const src = `module Opus712\nlevel L1\nrealm shared\npub export fn main(n: Int) -> Int = { n |> fn(b: Int) -> Int => b + 1 }\n`;
    return run3WayCase(b, "c711/b4-pipe-into-lambda", src, "main", [vInt(41)], { isExport: true });
  });

  // =========================================================================
  // Section U: #719 Neon XHigh Commit 65 Freeze Confirmation (C65-2/3/4)
  // =========================================================================
  const Q719 = `module Neon719\nlevel L1\nrealm shared\nimport Core.Array\npub domain Qty = Int in 0..=100\n`;
  // C65-2: contract-mode fn values (`Array.fold` step_fn, `Array.map` inc in `requires`, >2^53)
  add("c719/c65-2-contract-fold-step-fn", (b) => {
    const src = `${Q719}fn step_int(acc: Int, x: Int) -> Int = { acc + x }\npub export fn main(n: Int) -> Int requires Array.fold([1, 2], init: n, step: step_int) == n + 3 = { n }\n`;
    return run3WayCase(b, "c719/c65-2-contract-fold-step-fn", src, "main", [vInt(10)], { isExport: true, specs: true });
  });
  add("c719/c65-2-contract-map-fn-ref", (b) => {
    const src = `${Q719}fn inc(x: Int) -> Int = { x + 1 }\npub export fn main(n: Int) -> Int requires Array.get(Array.map([1, 2], inc), 1) == 3 = { n }\n`;
    return run3WayCase(b, "c719/c65-2-contract-map-fn-ref", src, "main", [vInt(10)], { isExport: true, specs: true });
  });
  // C65-3: qualified imported fn values (`Lib4.inc`, contract `Lib4B.step_fn`)
  add("c719/c65-3-qualified-imported-fn-values", async (b) => {
    const proj = makeTempDir("c65-3-");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(join(proj, "taut.toml"), `[package]\nname = "c653"\nversion = "0.1.0"\n`);
    writeFileSync(join(proj, "src/Lib4.tt"), `module Lib4\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=100\npub fn inc(x: Int) -> Int = { x + 1 }\npub fn step_fn(acc: Qty, x: Int) -> Qty = { acc + acc }\n`);
    writeFileSync(join(proj, "src/App.tt"), `module App\nlevel L1\nrealm shared\nimport Core.Array\nimport Lib4\npub export fn mapped(n: Int) -> Int = { Array.get(Array.map([n, n + 1], Lib4.inc), 1) }\npub export fn foldReq(a: Lib4.Qty) -> Int requires Array.fold([1], init: a, step: Lib4.step_fn) >= a = { 1 }\n`);
    const outDir = join(proj, "out");
    const br = runTautc(b, ["build", "--js", "--runtime-check-specs", "--out", outDir, proj]);
    assert(br.signal === null && br.status === 0, `c65-3 build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "App.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      mapped: (n: number) => { ok: boolean; value?: number };
      foldReq: (a: number) => { ok: boolean; value?: number };
    };
    const mr = mod.mapped(10);
    assertEq(mr.ok, true, "mapped ok");
    assertEq(mr.value, 12, "mapped(10) == 12");
    assertEq(mod.foldReq(40).ok, true, "foldReq(40) ok");
    let trapped = false;
    try { const r = mod.foldReq(60); trapped = !r.ok; } catch (e) { trapped = String(e).includes("Qty"); }
    assert(trapped, "foldReq(60) must trap Qty bound");
  });
  // C65-4: contract `Array.fold` 3-arg `fn_ref` isolates `pending_stmts` (`arr` div0 before `step` pending)
  add("c719/c65-4-contract-fold-fnref-order", (b) => {
    const src = `${Q719}fn sfn(acc: Qty, x: Int) -> Qty = { acc }\nfn pick(k: Int) -> fn(Qty, Int) -> Qty = { sfn }\nfn ok(a: Qty) -> Bool = { Array.fold([1 / 0], init: a, step: pick(k: Array.len(Array.set([a], 0, value: a + a)))) >= Qty.min }\npub export fn main(n: Int) -> Int requires ok(a: Qty.from_int(n)) = { n }\n`;
    return run3WayCase(b, "c719/c65-4-contract-fold-fnref-order", src, "main", [vInt(60)], { isExport: true, specs: true });
  });

  // =========================================================================
  // Section V: #730 Astra 6.3 XHigh Commit 66 Freeze Confirmation (#1/#4/#5/#6)
  // =========================================================================
  const Q730 = `module Astra730\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\n`;
  add("c730/a1-helper-ab", (b) => {
    const src = `${Q730}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len(Array.push([(x, x + x)], value: (x, x + x))) + Array.len(Array.push([(x, x + x)], value: (x, x))) }\n`;
    return run3WayCase(b, "c730/a1-helper-ab", src, "main", [vInt(6)], { isExport: true });
  });
  add("c730/a1-helper-ac", (b) => {
    const src = `${Q730}pub export fn main(n: Int) -> Int = { let x = D.from_int(n)\n  Array.len(Array.push([(x, x + x)], value: (x, x + x))) + Array.len(Array.push([(x + x, x)], value: (x + x, x))) }\n`;
    return run3WayCase(b, "c730/a1-helper-ac", src, "main", [vInt(6)], { isExport: true });
  });
  add("c730/a4-public-alias-map", (b) => {
    const src = `${Q730}fn inc(x: Int) -> Int = { x + 1 }\npub let step: fn(Int) -> Int = inc\npub export fn main(n: Int) -> Int requires Array.get(Array.map([1], step), 0) == 2 = { n }\n`;
    return run3WayCase(b, "c730/a4-public-alias-map", src, "main", [vInt(5)], { isExport: true, specs: true });
  });
  add("c730/a4-contract-fold-alias", (b) => {
    const src = `${Q730}fn inc(acc: Int, x: Int) -> Int = { acc + x }\npub let step: fn(Int, Int) -> Int = inc\npub export fn main(n: Int) -> Int requires Array.fold([1, 2], init: 9007199254740991, step: step) == 9007199254740991 + 3 = { n }\n`;
    return run3WayCase(b, "c730/a4-contract-fold-alias", src, "main", [vInt(5)], { isExport: true, specs: true });
  });
  add("c730/a4-imported-alias", async (b) => {
    const proj = makeTempDir("c730-a4-imp-");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(join(proj, "taut.toml"), `[package]\nname = "impalias"\nversion = "0.1.0"\n`);
    writeFileSync(join(proj, "src/Lib.tt"), `module Lib\nlevel L1\nrealm shared\npub fn inc(x: Int) -> Int = { x + 1 }\npub let step: fn(Int) -> Int = inc\n`);
    writeFileSync(join(proj, "src/Client.tt"), `module Client\nlevel L1\nrealm shared\nimport Core.Array\nimport Lib\npub export fn wrap(n: Int) -> Int requires Array.get(Array.map([1], Lib.step), 0) == 2 = { n }\n`);
    const outDir = join(proj, "out");
    const br = runTautc(b, ["build", "--js", "--runtime-check-specs", "--out", outDir, proj]);
    assert(br.signal === null && br.status === 0, `a4-imported-alias build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "Client.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      wrap: (n: number) => { ok: boolean; value?: number };
    };
    const r = mod.wrap(7);
    assertEq(r.ok, true, "wrap(7) ok");
    assertEq(r.value, 7, "wrap(7) == 7");
  });
  add("c730/a5-private-limit-and-pub-dts", async (b) => {
    const src = `module PrivLim\nlevel L1\nrealm shared\nlet limit: Int = 1\npub let pub_limit: Int = 2\npub export fn wrap(n: Int) -> Int requires n > limit = { n }\n`;
    const outDir = makeTempDir("c730-a5-");
    const br = runTautc(b, ["build", "--js", "--runtime-check-specs", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `a5 build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "PrivLim.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      pub_limit: number;
      limit?: number;
      wrap: (n: number) => { ok: boolean; value?: number };
    };
    assertEq(mod.limit, undefined, "private let limit MUST NOT be re-exported from public facade");
    assertEq(mod.pub_limit, 2, "pub_limit must be exported");
    assertEq(mod.wrap(2).ok, true, "wrap(2) must pass n > limit");
    assertEq(mod.wrap(1).ok, false, "wrap(1) must fail n > limit");
    const dts = readFileSync(join(outDir, "PrivLim.d.mts"), "utf8");
    assert(dts.includes("export declare const pub_limit: number;"), `PrivLim.d.mts missing pub_limit decl:\n${dts}`);
    assert(!dts.includes("const limit: number;"), `PrivLim.d.mts must not declare private limit:\n${dts}`);
  });
  add("c730/a6-dag-28-linear", async (b) => {
    const lines = ["module Dag28", "level L1", "realm shared", "import Core.Array", "pub export fn f(n: Int) -> Int = {", "  let x0 = (n, n)"];
    for (let i = 1; i <= 28; i++) lines.push(`  let x${i} = (x${i - 1}, x${i - 1})`);
    lines.push("  Array.len(Array.concat([x28], ys: [x28]))", "}");
    const outDir = makeTempDir("c730-dag28-");
    const t0 = performance.now();
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], lines.join("\n"));
    const ms = performance.now() - t0;
    assert(br.signal === null && br.status === 0, `dag28 build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    assert(ms < 500, `c730/a6 dag65-direct-28 took ${ms.toFixed(1)} ms (expected < 500 ms)`);
  });

  // =========================================================================
  // Section W: #737 Neon XHigh Commit 66 Freeze Confirmation (C66-1 / C66-4)
  // =========================================================================
  const Q736 = `module Neon736\nlevel L1\nrealm shared\nimport Core.Array\npub domain Qty = Int in 0..=100\n`;
  // C66-4: strict L->R evaluation order in `emit_pipe_js` `_ =>` arm
  add("c736/c66-4-pipe-lhs-before-rhs", (b) => {
    const src = `${Q736}pub struct K { f: fn(Int) -> Int }\nfn mk(n: Int) -> K = { K { f: fn(x: Int) -> Int => x + n } }\npub export fn main(n: Int) -> Int = { (1 / (n - n)) |> (mk(n: Array.get([1], 99))).f }\n`;
    return run3WayCase(b, "c736/c66-4-pipe-lhs-before-rhs", src, "main", [vInt(5)], { isExport: true });
  });
  add("c736/c66-4-pipe-lhs-before-rhs-set", (b) => {
    const src = `${Q736}pub struct K { f: fn(Int) -> Int }\nfn mk(n: Int) -> K = { K { f: fn(x: Int) -> Int => x + n } }\npub export fn main(n: Int) -> Int = { (1 / (n - n)) |> (mk(n: Array.len(Array.set([1], 99, value: 2)))).f }\n`;
    return run3WayCase(b, "c736/c66-4-pipe-lhs-before-rhs-set", src, "main", [vInt(5)], { isExport: true });
  });
  // C66-1: compound array element join & push narrowing
  add("c736/c66-1-compound-array-push-trap", (b) => {
    const src = `${Q736}pub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  let xs = [(a, 1), (a + a, 2)]\n  Array.len(Array.push(xs, value: (a, 3))) }\n`;
    return run3WayCase(b, "c736/c66-1-compound-array-push-trap", src, "main", [vInt(60)], { isExport: true });
  });
  add("c736/c66-1-box-array-len-ok", (b) => {
    const src = `${Q736}pub struct Box { val: Qty }\npub export fn main(n: Int) -> Int = { let a = Qty.from_int(n)\n  let xs = [Box { val: a }, Box { val: a + a }]\n  Array.len(xs) }\n`;
    return run3WayCase(b, "c736/c66-1-box-array-len-ok", src, "main", [vInt(60)], { isExport: true });
  });

  // =========================================================================
  // Section X: #738 Opus 5.6 High B5 — Leaf-qualified dotted-module lookups
  // =========================================================================
  add("c738/b5-dotted-leaf-matrix", async (b) => {
    const proj = makeTempDir("c738-b5-");
    mkdirSync(join(proj, "src/M"), { recursive: true });
    mkdirSync(join(proj, "src/P"), { recursive: true });
    mkdirSync(join(proj, "src/Q"), { recursive: true });
    writeFileSync(join(proj, "taut.toml"), `[package]\nname = "b5"\nversion = "0.1.0"\n`);
    writeFileSync(join(proj, "src/M/Lib.tt"), `module M.Lib\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=100\npub struct S { k: Int }\n  invariant self.k < 50\npub type T = | Mk(Int) | Nil\npub let base: Int = 7\npub fn ok(n: Int) -> Bool = { n > 100 }\npub fn add(n: Int) -> Int = { n + 1 }\npub fn un(t: T) -> Int = { match t { Mk(k) => k + 1000, Nil => 0, } }\npub fn sk(s: S) -> Int = { s.k }\npub fn qt(q: Qty) -> Int = { 1 }\n`);
    writeFileSync(join(proj, "src/P/Aa.tt"), `module P.Aa\nlevel L1\nrealm shared\npub fn f(n: Int) -> Int = { 1 }\npub let b: Int = 1\n`);
    writeFileSync(join(proj, "src/P/Bb.tt"), `module P.Bb\nlevel L1\nrealm shared\npub fn f(n: Int) -> Int = { 2 }\npub let b: Int = 2\n`);
    writeFileSync(join(proj, "src/Q/Aa.tt"), `module Q.Aa\nlevel L1\nrealm shared\npub fn f(n: Int) -> Int = { 3 }\n`);
    writeFileSync(join(proj, "src/M/Main.tt"), `module M.Main\nlevel L1\nrealm shared\nimport Core.Array\nimport M.Lib\nimport P.Aa\nimport P.Bb\nimport Q.Aa\ndomain Qty = Int in 0..=3\nstruct S { k: Int }\n  invariant self.k < 2\ntype T = | Mk(Int) | Nil\nlet base: Int = 99\nfn ok(n: Int) -> Bool = { true }\nfn add(n: Int) -> Int = { Lib.add(n: n) }\npub export fn cCall(n: Int) -> Int = { if Lib.ok(n: n) { 1 } else { 0 } }\npub export fn cPipe(n: Int) -> Int = { n |> Lib.add }\npub export fn cVal(n: Int) -> Int = { Array.get(Array.map([n], Lib.add), 0) }\npub export fn cLet(n: Int) -> Int = { Lib.base }\npub export fn cStruct(n: Int) -> Int = { Lib.sk(s: Lib.S { k: n }) }\npub export fn cCtor(n: Int) -> Int = { Lib.un(t: Lib.T.Mk(n)) }\npub export fn cReq(n: Int) -> Int requires Lib.ok(n: n) = { n }\npub export fn cWrap(n: Int) -> Int = { add(n: n) }\npub export fn cWrapReq(n: Int) -> Int requires add(n: n) > n = { n }\npub export fn cTwoImp(n: Int) -> Int = { P.Aa.f(n: n) * 100 + Bb.f(n: n) * 10 + Q.Aa.f(n: n) }\npub export fn cTwoLet(n: Int) -> Int = { P.Aa.b * 10 + Bb.b }\n`);
    const outDir = join(proj, "out");
    const br = runTautc(b, ["build", "--js", "--runtime-check-specs", "--out", outDir, proj]);
    assert(br.signal === null && br.status === 0, `c738/b5 build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const m = (await import(`${pathToFileURL(join(outDir, "M.Main.mjs")).href}?v=${Date.now()}-${seq++}`)) as Record<
      string,
      (n: number) => { ok: boolean; value?: number | boolean }
    >;
    assertEq(m.cCall!(5).value, 0, "cCall must invoke M.Lib.ok (not local ok)");
    assertEq(m.cPipe!(5).value, 6, "cPipe must invoke M.Lib.add");
    assertEq(m.cVal!(5).value, 6, "cVal must pass M.Lib.add");
    assertEq(m.cLet!(5).value, 7, "cLet must read M.Lib.base (not local 99)");
    assertEq(m.cStruct!(5).value, 5, "cStruct must construct M.Lib.S (inv < 50, not local < 2)");
    assertEq(m.cCtor!(5).value, 1005, "cCtor must construct M.Lib.Mk");
    assertEq(m.cReq!(5).ok, false, "cReq(5) must fail M.Lib.ok precondition");
    assertEq(m.cWrap!(5).value, 6, "cWrap must call M.Lib.add (no self-recursion)");
    assertEq(m.cWrapReq!(5).ok, true, "cWrapReq must evaluate M.Lib.add in requires");
    assertEq(m.cTwoImp!(5).value, 123, "cTwoImp must resolve P.Aa, Bb, Q.Aa distinctly");
    assertEq(m.cTwoLet!(5).value, 12, "cTwoLet must resolve P.Aa.b and Bb.b distinctly");
  });

  // =========================================================================
  // Section Y: #750 Opus 5.6 High Commit 67 Freeze Confirmation (B6 + bonuses)
  // =========================================================================
  add("c750/b6-self-leaf-and-unimported-root", async (b) => {
    const proj = makeTempDir("c750-b6-");
    mkdirSync(join(proj, "src/M"), { recursive: true });
    mkdirSync(join(proj, "src/App"), { recursive: true });
    writeFileSync(join(proj, "taut.toml"), `[package]\nname = "b6"\nversion = "0.1.0"\n`);
    writeFileSync(join(proj, "src/Lib.tt"), `module Lib\nlevel L1\nrealm shared\npub fn add(n: Int) -> Int = { 0 - 999 }\npub fn ok(n: Int) -> Bool = { true }\npub let base: Int = 999\n`);
    writeFileSync(join(proj, "src/M/Lib.tt"), `module M.Lib\nlevel L1\nrealm shared\npub fn add(n: Int) -> Int = { n + 1 }\npub fn ok(n: Int) -> Bool = { n > 100 }\npub let base: Int = 7\n`);
    writeFileSync(join(proj, "src/App/Lib.tt"), `module App.Lib\nlevel L1\nrealm shared\nimport M.Lib\npub fn add(n: Int) -> Int = { 0 - 1 }\npub fn ok(n: Int) -> Bool = { true }\npub let base: Int = 88\npub export fn cAdd(n: Int) -> Int = { Lib.add(n: n) }\npub export fn cPipe(n: Int) -> Int = { n |> Lib.add }\npub export fn cLet(n: Int) -> Int = { Lib.base }\npub export fn cReq(n: Int) -> Int requires Lib.ok(n: n) = { n }\n`);
    const outDir = join(proj, "out");
    const br = runTautc(b, ["build", "--js", "--runtime-check-specs", "--out", outDir, proj]);
    assert(br.signal === null && br.status === 0, `c750/b6 build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const m = (await import(`${pathToFileURL(join(outDir, "App.Lib.mjs")).href}?v=${Date.now()}-${seq++}`)) as Record<
      string,
      (n: number) => { ok: boolean; value?: number }
    >;
    assertEq(m.cAdd!(5).value, 6, "cAdd must resolve import M.Lib over self-leaf & unimported root Lib");
    assertEq(m.cPipe!(5).value, 6, "cPipe must resolve import M.Lib");
    assertEq(m.cLet!(5).value, 7, "cLet must resolve M.Lib.base");
    assertEq(m.cReq!(5).ok, false, "cReq(5) must fail M.Lib.ok precondition");
  });
  add("c750/bonus-let-struct-fn-contract", (b) => {
    const src = `module Opus750\nlevel L1\nrealm shared\npub struct Holder { f: fn(Int) -> Int }\nfn inc(x: Int) -> Int = { x + 1 }\nlet kk: Holder = Holder { f: inc }\npub export fn main(n: Int) -> Int requires (kk.f)(n + 1) > 5 = { n }\n`;
    return run3WayCase(b, "c750/bonus-let-struct-fn-contract", src, "main", [vInt(10)], { isExport: true, specs: true });
  });

  // =========================================================================
  // Section Z: #757 Astra 6.3 XHigh Commit 67 Freeze Confirmation (#2 / #5)
  // =========================================================================
  // Astra #2: top-level `let` initializer must flush `pending_stmts`
  add("c757/a2-pipe-top-let", (b) => {
    const src = `module PipeTop\nlevel L1\nrealm shared\nstruct K { f: fn(Int) -> Int }\nlet k: K = K { f: fn(x: Int) -> Int => x + 1 }\nlet offset: Int = 5 |> k.f\npub export fn main(n: Int) -> Int = { n + offset }\n`;
    return run3WayCase(b, "c757/a2-pipe-top-let", src, "main", [vInt(10)], { isExport: true });
  });
  // Astra #5a: `pub let price: Decimal53(2) = 1.25d` exports formatted string `"1.25"` matching `.d.mts`
  add("c757/a5-pub-let-money-egress", async (b) => {
    const src = `module Money\nlevel L1\nrealm shared\npub let price: Decimal53(2) = 1.25d\npub export fn wrap(n: Int) -> Int = { n }\n`;
    const outDir = makeTempDir("c757-money-");
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `c757/money build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "Money.mjs")).href}?v=${Date.now()}-${seq++}`)) as { price: unknown };
    assertEq(mod.price, "1.25", "pub let price: Decimal53(2) must export formatted string '1.25'");
  });
  // Astra #5b: `pub let item: Model.Item` imports `Item` in `Client.d.mts` & exports frozen plain object
  add("c757/a5-pub-let-foreign-dts", async (b) => {
    const proj = makeTempDir("c757-for-");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(join(proj, "taut.toml"), `[package]\nname = "forlet"\nversion = "0.1.0"\n`);
    writeFileSync(join(proj, "src/Model.tt"), `module Model\nlevel L1\nrealm shared\npub struct Item { value: Int }\n`);
    writeFileSync(join(proj, "src/Client.tt"), `module Client\nlevel L1\nrealm shared\nimport Model\npub let item: Model.Item = Model.Item { value: 7 }\n`);
    const outDir = join(proj, "out");
    const br = runTautc(b, ["build", "--js", "--out", outDir, proj]);
    assert(br.signal === null && br.status === 0, `c757/foreign build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const dts = readFileSync(join(outDir, "Client.d.mts"), "utf8");
    assert(dts.includes("export declare const item: Item;") || dts.includes("export declare const item: _imp_Model_Item;"), `Client.d.mts must declare imported Item type, got:\n${dts}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "Client.mjs")).href}?v=${Date.now()}-${seq++}`)) as { item: { value: number } };
    assertEq(mod.item.value, 7, "Client.item.value == 7");
  });

  // =========================================================================
  // Section AA: #768 Opus 5.6 High Final Freeze Confirmation (B8 + ADT fn let)
  // =========================================================================
  add("c767/b8-let-in-requires-and-body", (b) => {
    const src = `module C767B8\nlevel L1\nrealm shared\nlet limit: Int = 5\npub export fn main(n: Int) -> Int\n  requires n >= limit\n  = { if limit == 5 { n + limit } else { 0 } }\n`;
    return run3WayCase(b, "c767/b8-let-in-requires-and-body", src, "main", [vInt(10)], { isExport: true, specs: true });
  });
  add("c767/adt-payload-fn-let-contract", (b) => {
    const src = `module C767AdtFn\nlevel L1\nrealm shared\npub type H = | Mk(fn(Int) -> Int) | Nn\nfn inc(x: Int) -> Int = { x + 1 }\nfn unh(h: H, n: Int) -> Int = { match h { Mk(f) => f(n), Nn => 0, } }\nlet hh: H = Mk(inc)\npub export fn main(n: Int) -> Int\n  requires unh(h: hh, n: n) > 5\n  = { n }\n`;
    return run3WayCase(b, "c767/adt-payload-fn-let-contract", src, "main", [vInt(10)], { isExport: true, specs: true });
  });

  // =========================================================================
  // Section AB: #773 Astra 6.3 XHigh Final Freeze Confirmation (C68)
  // =========================================================================
  add("c773/bound-top-trap", (b) => {
    const src = `module BoundTop\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\nlet x: D = D.from_int(6)\npub let bad: D = x + x\npub export fn wrap(n: Int) -> Int = if bad > x { 1 } else { 0 }\n`;
    return run3WayCase(b, "c773/bound-top-trap", src, "wrap", [vInt(1)], { isExport: true });
  });
  add("c773/unused-top-trap", (b) => {
    const src = `module UnusedTop\nlevel L1\nrealm shared\nlet unused: Int = 1 / 0\npub export fn wrap(n: Int) -> Int = n\n`;
    return run3WayCase(b, "c773/unused-top-trap", src, "wrap", [vInt(1)], { isExport: true });
  });
  add("c773/fn-opaque-let-contract", (b) => {
    const src = `module FnOpaque\nlevel L1\nrealm shared\nimport Core.Array\nfn inc(acc: Int, x: Int) -> Int = acc + x\npub opaque type Box = fn(Int, Int) -> Int\nlet box: Box = inc\nlet step: fn(Int, Int) -> Int = box\npub export fn wrap(n: Int) -> Int uses {}\n  requires Array.fold([1, 2], init: 9007199254740991, step: step) == 9007199254740991 + 3\n= n\n`;
    return run3WayCase(b, "c773/fn-opaque-let-contract", src, "wrap", [vInt(42)], { isExport: true, specs: true });
  });
  add("c773/money-fn-omitted-and-money-box-exported", async (b) => {
    const fnSrc = `module MoneyFn\nlevel L1\nrealm shared\nfn fixed(n: Int) -> Decimal53(2) = 1.25d\npub let price: fn(Int) -> Decimal53(2) = fixed\n`;
    const fnOut = makeTempDir("c773-moneyfn-");
    const br1 = runTautc(b, ["build", "--js", "--stdin", "--out", fnOut], fnSrc);
    assert(br1.signal === null && br1.status === 0, `c773/money-fn build failed: ${(br1.stderr || br1.stdout).slice(0, 300)}`);
    const fnMod = (await import(`${pathToFileURL(join(fnOut, "MoneyFn.mjs")).href}?v=${Date.now()}-${seq++}`)) as Record<string, unknown>;
    assertEq("price" in fnMod, false, "function-typed pub let price must NOT be exported on public MoneyFn.mjs");
    const fnDts = readFileSync(join(fnOut, "MoneyFn.d.mts"), "utf8");
    assertEq(fnDts.includes("price"), false, `MoneyFn.d.mts must NOT declare function-typed pub let price:\n${fnDts}`);

    const boxSrc = `module MoneyBox\nlevel L1\nrealm shared\npub struct Price { amount: Decimal53(2) }\npub struct Box(t) { thing: t }\npub let box: Box(Price) = Box { thing: Price { amount: 1.25d } }\npub let pair: (Array(Price), Price) = ([box.thing], box.thing)\n`;
    const boxOut = makeTempDir("c773-moneybox-");
    const br2 = runTautc(b, ["build", "--js", "--stdin", "--out", boxOut], boxSrc);
    assert(br2.signal === null && br2.status === 0, `c773/money-box build failed: ${(br2.stderr || br2.stdout).slice(0, 300)}`);
    const boxMod = (await import(`${pathToFileURL(join(boxOut, "MoneyBox.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      box: { thing: { amount: string } };
      pair: [{ amount: string }[], { amount: string }];
    };
    assertEq(boxMod.box.thing.amount, "1.25", "MoneyBox.box.thing.amount == '1.25'");
    assertEq(boxMod.pair[0]![0]!.amount, "1.25", "MoneyBox.pair[0][0].amount == '1.25'");
    assertEq(boxMod.pair[1].amount, "1.25", "MoneyBox.pair[1].amount == '1.25'");
  });
  add("c773/jsname-reserved-pub-let", async (b) => {
    const src = `module JsName\nlevel L1\nrealm shared\npub let class: Int = 1\npub export fn wrap(n: Int) -> Int = n\n`;
    const outDir = makeTempDir("c773-jsname-");
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `c773/jsname build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "JsName.mjs")).href}?v=${Date.now()}-${seq++}`)) as { _v$class: number; wrap: (n: number) => { ok: boolean; value: number } };
    assertEq(mod._v$class, 1, "JsName._v$class == 1");
    assertEq(mod.wrap(7).value, 7, "JsName.wrap(7) == 7");
    const dts = readFileSync(join(outDir, "JsName.d.mts"), "utf8");
    assert(dts.includes("as _v$class"), `JsName.d.mts must export reserved pub let as _v$class:\n${dts}`);
  });
  add("c773/tuple-array-fn-let-contract", (b) => {
    const src = `module C773FnCtr\nlevel L1\nrealm shared\nimport Core.Array\nfn inc(acc: Int, x: Int) -> Int = acc + x\nlet tp: (fn(Int, Int) -> Int, Int) = (inc, 0)\nlet fs: Array(fn(Int, Int) -> Int) = [inc]\npub export fn wrap(n: Int) -> Int uses {}\n  requires Array.fold([1, 2], init: 9007199254740991, step: tp.0) == 9007199254740991 + 3 && Array.fold([1, 2], init: 9007199254740991, step: Array.get(fs, 0)) == 9007199254740991 + 3\n= n\n`;
    return run3WayCase(b, "c773/tuple-array-fn-let-contract", src, "wrap", [vInt(9)], { isExport: true, specs: true });
  });
  add("c773/box-int-opaque-generic", (b) => {
    const src = `module BoxInt\nlevel L1\nrealm shared\npub opaque type Box(a) = a\npub fn boxed(n: Int) -> Box(Int) = n\npub export fn wrap(n: Int) -> Int = { let b = boxed(n: n)\n  n }\n`;
    return run3WayCase(b, "c773/box-int-opaque-generic", src, "wrap", [vInt(5)], { isExport: true });
  });
  add("c773/opaque-join-generic", (b) => {
    const src = `module OpaqueJoin\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub opaque type Box(a) = a\nfn boxed(v: a) -> Box(a) = v\npub export fn wrap(n: Int) -> Int = {\n  let a = D.from_int(n)\n  Array.len([boxed(v: a), boxed(v: a + a)])\n}\n`;
    return run3WayCase(b, "c773/opaque-join-generic", src, "wrap", [vInt(4)], { isExport: true });
  });

  // =========================================================================
  // Section AC: #782 Reviewer Commit 69 Audit (Generic Opaque Egress/.d.mts + Top Invariants)
  // =========================================================================
  add("c782/gen-opaque-pub-let-egress-and-dts", async (b) => {
    const src = `module GenOpFn\nlevel L1\nrealm shared\npub opaque type Wrap(a) = a\npub let pub_data: Wrap(Decimal53(2)) = 1.25d\npub export fn wrap_dec(x: Wrap(Decimal53(2))) -> Wrap(Decimal53(2)) = x\n`;
    const outDir = makeTempDir("c782-genop-");
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `c782/gen-opaque build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "GenOpFn.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      pub_data: unknown;
      wrap_dec: (x: string) => { ok: boolean; value?: string };
    };
    assertEq(mod.pub_data, "1.25", "generic opaque pub let pub_data: Wrap(Decimal53(2)) must export formatted '1.25', not raw 125");
    assertEq(mod.wrap_dec("2.50").value, "2.50", "generic opaque Wrap(Decimal53(2)) facade ingress/egress roundtrip");
    const dts = readFileSync(join(outDir, "GenOpFn.d.mts"), "utf8");
    assert(dts.includes("export type Wrap<a> ="), `GenOpFn.d.mts must declare generic type param Wrap<a>:\n${dts}`);
    assert(dts.includes("export declare const pub_data: Wrap<string &"), `GenOpFn.d.mts must apply type arg to Wrap<...>:\n${dts}`);
    const tsc = findTscCommand();
    writeFileSync(
      join(outDir, "use.mts"),
      `import { pub_data, wrap_dec, type Wrap } from "./GenOpFn.mjs";\nconst w: Wrap<string & { readonly __tautDec53: 2 }> = pub_data;\nconst r = wrap_dec(w);\nvoid r;\n`,
    );
    execFileSync(tsc[0]!, [...tsc.slice(1), "--noEmit", "--strict", "--module", "NodeNext", "--moduleResolution", "NodeNext", join(outDir, "use.mts")], { stdio: "pipe" });
  });
  add("c782/top-let-opaque-invariant-trap", (b) => {
    const src = `module TopOpInv\nlevel L1\nrealm shared\npub opaque type Pos = Int\n  invariant self > 0\npub let bad: Pos = 0 - 1\npub export fn wrap(n: Int) -> Int = n\n`;
    return run3WayCase(b, "c782/top-let-opaque-invariant-trap", src, "wrap", [vInt(1)], { isExport: true });
  });
  add("c782/top-let-struct-invariant-trap", (b) => {
    const src = `module TopStInv\nlevel L1\nrealm shared\npub struct PosS { k: Int }\n  invariant self.k > 0\npub let bad: PosS = PosS { k: 0 - 1 }\npub export fn wrap(n: Int) -> Int = n\n`;
    return run3WayCase(b, "c782/top-let-struct-invariant-trap", src, "wrap", [vInt(1)], { isExport: true });
  });

  // =========================================================================
  // Section AD: #788 Generic Opaque Domain Narrowing (`DomBox`, `PairBox`, `pub let`)
  // =========================================================================
  add("c788/dom-box-return-trap", (b) => {
    const src = `module DomBox\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=10\npub opaque type Box(a) = a\npub export fn f(q: Qty) -> Box(Qty) = { q + q }\n`;
    return run3WayCase(b, "c788/dom-box-return-trap", src, "f", [vDomain("DomBox", "Qty", vInt(6))], { isExport: true });
  });
  add("c788/dom-box-return-ok", (b) => {
    const src = `module DomBoxOk\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=10\npub opaque type Box(a) = a\npub export fn f(q: Qty) -> Box(Qty) = { q + q }\n`;
    return run3WayCase(b, "c788/dom-box-return-ok", src, "f", [vDomain("DomBoxOk", "Qty", vInt(4))], { isExport: true });
  });
  add("c788/pair-box-domain-trap", (b) => {
    const src = `module PairBoxDom\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=10\npub opaque type PairBox(a, b) = (a, b)\npub export fn f(q: Qty) -> PairBox(Qty, Qty) = { (q, q + q) }\n`;
    return run3WayCase(b, "c788/pair-box-domain-trap", src, "f", [vDomain("PairBoxDom", "Qty", vInt(6))], { isExport: true });
  });
  add("c788/pub-let-box-qty-trap", (b) => {
    const src = `module TopBoxQty\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=10\npub opaque type Box(a) = a\nlet q: Qty = Qty.from_int(6)\npub let bad: Box(Qty) = q + q\npub export fn wrap(n: Int) -> Int = n\n`;
    return run3WayCase(b, "c788/pub-let-box-qty-trap", src, "wrap", [vInt(1)], { isExport: true });
  });
  add("c788/pub-let-wrap-fn-omitted-and-contract", async (b) => {
    const src = `module WrapFnPub\nlevel L1\nrealm shared\nimport Core.Array\npub opaque type Wrap(a) = a\nfn inc(acc: Int, x: Int) -> Int = acc + x\npub let wf: Wrap(fn(Int, Int) -> Int) = inc\nlet step: fn(Int, Int) -> Int = wf\npub export fn wrap(n: Int) -> Int uses {}\n  requires Array.fold([1, 2], init: 9007199254740991, step: step) == 9007199254740991 + 3\n= n\n`;
    const outDir = makeTempDir("c788-wrapfn-");
    const br = runTautc(b, ["build", "--js", "--runtime-check-specs", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `c788/wrap-fn build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const mod = (await import(`${pathToFileURL(join(outDir, "WrapFnPub.mjs")).href}?v=${Date.now()}-${seq++}`)) as Record<string, any>;
    assertEq("wf" in mod, false, "pub let wf: Wrap(fn(...)) must NOT be exported on public WrapFnPub.mjs");
    const dts = readFileSync(join(outDir, "WrapFnPub.d.mts"), "utf8");
    assertEq(dts.includes("wf"), false, `WrapFnPub.d.mts must NOT declare wf:\n${dts}`);
    assertEq(mod.wrap(7).value, 7, "WrapFnPub.wrap(7) == 7");
  });

  // =========================================================================
  // Section AE: #793 Neon XHigh Commit 68 Review (C68-2 Paren Fold + C68-3 5-Shape)
  // =========================================================================
  const Q793 = `module Neon793\nlevel L1\nrealm shared\nimport Core.Array\npub domain Qty = Int in 0..=10\n`;
  // Note: frozen Phase 0A `interpreter.ts` raises `TypeMismatch` on annotated empty-array fold
  // accumulators (same quirk as `c654/n9-fold-inv-p0-ann`), so assert native `taut_interp` + `taut_js`
  // both trap `DomainBoundViolation` directly.
  const assertFoldParenTrap = async (b: string, id: string, src: string, specs: boolean) => {
    const evFlags = ["__diff-eval", "--stdin", "--fn", "Neon793.main", "--args", JSON.stringify([oracleToTagged(vInt(8))])];
    if (!specs) evFlags.push("--no-contracts");
    const ev = runTautc(b, evFlags, src);
    assert(ev.signal === null && ev.status === 0, `[${id}] __diff-eval crashed: ${(ev.stderr || ev.stdout).slice(0, 200)}`);
    const evOut = JSON.parse(ev.stdout.trim()) as { status: string; kind?: string };
    assertEq(evOut.status, "trap", `[${id}] taut_interp should trap`);
    assertEq(evOut.kind, "DomainBoundViolation", `[${id}] taut_interp trap kind`);
    const built = await buildStdin(b, src, specs);
    let trapped = "";
    try {
      const r = built.mod.main(8);
      if (r && r.ok === false) trapped = r.error?.kind ?? "";
    } catch (err) {
      trapped = (err as { kind?: string }).kind ?? "";
    }
    assert(
      trapped === "DomainBoundViolation" || trapped === "Taut.Boundary.DomainBoundViolation",
      `[${id}] taut_js must trap DomainBoundViolation, got '${trapped}'`,
    );
  };
  add("c793/c68-2-paren-lambda-fold-direct", (b) =>
    assertFoldParenTrap(
      b,
      "c793/c68-2-paren-lambda-fold-direct",
      `${Q793}pub export fn main(n: Int) -> Bool = {\n  let a = Qty.from_int(n)\n  let empty: Array(Int) = []\n  let q = Array.fold(empty, init: a + a, step: (fn(acc: Qty, x: Int) => acc))\n  q <= Qty.from_int(10)\n}\n`,
      false,
    ),
  );
  add("c793/c68-2-paren-lambda-fold-pipe", (b) =>
    assertFoldParenTrap(
      b,
      "c793/c68-2-paren-lambda-fold-pipe",
      `${Q793}pub export fn main(n: Int) -> Bool = {\n  let a = Qty.from_int(n)\n  let empty: Array(Int) = []\n  let q = empty |> Array.fold(init: a + a, step: (fn(acc: Qty, x: Int) => acc))\n  q <= Qty.from_int(10)\n}\n`,
      false,
    ),
  );
  add("c793/c68-2-paren-lambda-fold-inv-direct", (b) =>
    assertFoldParenTrap(
      b,
      "c793/c68-2-paren-lambda-fold-inv-direct",
      `${Q793}pub export fn main(n: Int) -> Bool = {\n  let a = Qty.from_int(n)\n  let empty: Array(Int) = []\n  let q = Array.fold(empty, init: a + a, invariant (i, acc) => true, step: (fn(acc: Qty, x: Int) => acc))\n  q <= Qty.from_int(10)\n}\n`,
      true,
    ),
  );
  add("c793/c68-2-paren-lambda-fold-inv-pipe", (b) =>
    assertFoldParenTrap(
      b,
      "c793/c68-2-paren-lambda-fold-inv-pipe",
      `${Q793}pub export fn main(n: Int) -> Bool = {\n  let a = Qty.from_int(n)\n  let empty: Array(Int) = []\n  let q = empty |> Array.fold(init: a + a, invariant (i, acc) => true, step: (fn(acc: Qty, x: Int) => acc))\n  q <= Qty.from_int(10)\n}\n`,
      true,
    ),
  );
  add("c793/c68-2-fnvar-fold-fallback", (b) => {
    const src = `${Q793}fn dbl(acc: Qty, x: Int) -> Qty = { acc + acc }\npub export fn main(n: Int) -> Bool = {\n  let a = Qty.from_int(n)\n  let q = Array.fold([1], init: a, step: dbl)\n  q <= Qty.from_int(10)\n}\n`;
    return run3WayCase(b, "c793/c68-2-fnvar-fold-fallback", src, "main", [vInt(8)], { isExport: true });
  });
  // C68-3: 5 contract fn-container shapes under `--runtime-check-specs` (with 9007199254740991)
  add("c793/c68-3-adt-tuple-fn-contract", (b) => {
    const src = `module C793Tup\nlevel L1\nrealm shared\npub type Op = | Step(fn(Int) -> Int) | None\nfn inc(x: Int) -> Int = { x + 1 }\nfn run_op(o: Op, n: Int) -> Int = { match o { Step(f) => f(n), None => 0, } }\nlet op: Op = Step(inc)\npub export fn main(n: Int) -> Int requires run_op(o: op, n: n) > 9007199254740991 = n\n`;
    return run3WayCase(b, "c793/c68-3-adt-tuple-fn-contract", src, "main", [vInt(9007199254740991)], { isExport: true, specs: true });
  });
  add("c793/c68-3-adt-record-fn-contract", (b) => {
    const src = `module C793Rec\nlevel L1\nrealm shared\npub type Op = | Rec { f: fn(Int) -> Int } | None\nfn inc(x: Int) -> Int = { x + 1 }\nfn run_op(o: Op, n: Int) -> Int = { match o { Rec { f } => f(n), None => 0, } }\nlet op: Op = Rec { f: inc }\npub export fn main(n: Int) -> Int requires run_op(o: op, n: n) > 9007199254740991 = n\n`;
    return run3WayCase(b, "c793/c68-3-adt-record-fn-contract", src, "main", [vInt(9007199254740991)], { isExport: true, specs: true });
  });
  add("c793/c68-3-struct-wrapping-adt-fn-contract", (b) => {
    const src = `module C793Box\nlevel L1\nrealm shared\npub type Op = | Step(fn(Int) -> Int) | None\npub struct Box { op: Op }\nfn inc(x: Int) -> Int = { x + 1 }\nfn run_box(b0: Box, n: Int) -> Int = { match b0.op { Step(f) => f(n), None => 0, } }\nlet bx: Box = Box { op: Step(inc) }\npub export fn main(n: Int) -> Int requires run_box(b0: bx, n: n) > 9007199254740991 = n\n`;
    return run3WayCase(b, "c793/c68-3-struct-wrapping-adt-fn-contract", src, "main", [vInt(9007199254740991)], { isExport: true, specs: true });
  });
  add("c793/c68-3-opaque-fn-contract", (b) => {
    const src = `module C793WrapFn\nlevel L1\nrealm shared\npub opaque type WrapFn = fn(Int) -> Int\nfn inc(x: Int) -> Int = { x + 1 }\nlet wf: WrapFn = inc\nfn call_w(w: WrapFn, n: Int) -> Int = { let f: fn(Int) -> Int = w\n  f(n) }\npub export fn main(n: Int) -> Int requires call_w(w: wf, n: n) > 9007199254740991 = n\n`;
    return run3WayCase(b, "c793/c68-3-opaque-fn-contract", src, "main", [vInt(9007199254740991)], { isExport: true, specs: true });
  });
  add("c793/c68-3-opaque-struct-fn-contract", (b) => {
    const src = `module C793WrapH\nlevel L1\nrealm shared\npub struct Holder { f: fn(Int) -> Int }\npub opaque type WrapH = Holder\nfn inc(x: Int) -> Int = { x + 1 }\nlet wh: WrapH = Holder { f: inc }\nfn call_h(w: WrapH, n: Int) -> Int = { let h: Holder = w\n  (h.f)(n) }\npub export fn main(n: Int) -> Int requires call_h(w: wh, n: n) > 9007199254740991 = n\n`;
    return run3WayCase(b, "c793/c68-3-opaque-struct-fn-contract", src, "main", [vInt(9007199254740991)], { isExport: true, specs: true });
  });

  // =========================================================================
  // Section AF: #804 Opus 5.6 High Commit 69 Review (B9, B10, P2)
  // =========================================================================
  // B9: Array.fold with `invariant` and non-lambda `step`, both default (no specs) & --runtime-check-specs
  const B9_SRC = `module Opus804B9\nlevel L1\nrealm shared\nimport Core.Array\nfn add(a: Int, x: Int) -> Int = { a + x }\npub export fn direct(n: Int) -> Int = { Array.fold([1, 2], init: n, invariant (i, a) => i >= 0, step: add) }\npub export fn piped(n: Int) -> Int = { [1, 2] |> Array.fold(init: n, invariant (i, a) => i >= 0, step: add) }\npub export fn in_req(n: Int) -> Int requires Array.fold([1, 2], init: n, invariant (i, a) => i >= 0, step: add) > 5 = { n }\n`;
  for (const specs of [false, true]) {
    const tag = specs ? "specs" : "default";
    add(`c804/b9-fold-inv-nonlam-direct-${tag}`, (b) => run3WayCase(b, `c804/b9-direct-${tag}`, B9_SRC, "direct", [vInt(10)], { isExport: true, specs }));
    add(`c804/b9-fold-inv-nonlam-pipe-${tag}`, (b) => run3WayCase(b, `c804/b9-pipe-${tag}`, B9_SRC, "piped", [vInt(10)], { isExport: true, specs }));
  }
  add("c804/b9-fold-inv-nonlam-req", (b) => run3WayCase(b, "c804/b9-req", B9_SRC, "in_req", [vInt(4)], { isExport: true, specs: true }));

  // B10: Non-generic opaque over a domain across all shapes + base-before-invariant check order
  const Q804 = `module Opus804B10\nlevel L1\nrealm shared\nimport Core.Array\npub domain Q = Int in 0..=10\n`;
  add("c804/b10-opdom-let-and-ret", (b) =>
    run3WayCase(b, "c804/b10-ret", `${Q804}pub opaque type B = Q\nfn f(q: Q) -> B = { q + q }\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let b = f(q: q)\n  1 }\n`, "main", [vInt(6)], { isExport: true }),
  );
  add("c804/b10-opdom-local-let", (b) =>
    run3WayCase(b, "c804/b10-let", `${Q804}pub opaque type B = Q\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let b: B = q + q\n  1 }\n`, "main", [vInt(6)], { isExport: true }),
  );
  add("c804/b10-opdom-top-let", (b) =>
    run3WayCase(b, "c804/b10-top", `${Q804}pub opaque type B = Q\nlet a: Q = Q.from_int(6)\nlet b: B = a + a\npub export fn main(n: Int) -> Int = { n }\n`, "main", [vInt(1)], { isExport: true }),
  );
  add("c804/b10-opdom-inv-order", (b) =>
    run3WayCase(b, "c804/b10-inv-order", `${Q804}pub opaque type B = Q\n  invariant self > Q.min\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let b: B = q + q\n  1 }\n`, "main", [vInt(6)], { isExport: true }),
  );
  add("c804/b10-genop-inv-order", (b) =>
    run3WayCase(b, "c804/b10-genop-inv-order", `${Q804}pub opaque type B(a) = Array(a)\n  invariant Array.len(self) > 0\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let b: Array(B(Q)) = [[q + q]]\n  1 }\n`, "main", [vInt(6)], { isExport: true }),
  );
  add("c804/b10-opdom-tuple", (b) =>
    run3WayCase(b, "c804/b10-tup", `${Q804}pub opaque type B = (Q, Q)\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let b: B = (q, q + q)\n  1 }\n`, "main", [vInt(6)], { isExport: true }),
  );
  add("c804/b10-opdom-array", (b) =>
    run3WayCase(b, "c804/b10-arr", `${Q804}pub opaque type B = Array(Q)\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let b: B = [q, q + q]\n  1 }\n`, "main", [vInt(6)], { isExport: true }),
  );
  add("c804/b10-opdom-struct-field", (b) =>
    run3WayCase(b, "c804/b10-field", `${Q804}pub opaque type B = Q\npub struct S { b: B }\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let s = S { b: q + q }\n  1 }\n`, "main", [vInt(6)], { isExport: true }),
  );
  add("c804/b10-opdom-struct-spread", (b) =>
    run3WayCase(b, "c804/b10-spread", `${Q804}pub opaque type B = Q\npub struct S { b: B, k: Int }\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let s = S { b: q, k: 1 }\n  let s2 = S { ..s, b: q + q }\n  s2.k }\n`, "main", [vInt(6)], { isExport: true }),
  );
  add("c804/b10-opdom-adt", (b) =>
    run3WayCase(b, "c804/b10-adt", `${Q804}pub opaque type B = Q\npub type T = | Mk(B) | No\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let s = Mk(q + q)\n  1 }\n`, "main", [vInt(6)], { isExport: true }),
  );
  add("c804/b10-opdom-tail-arg", (b) =>
    run3WayCase(b, "c804/b10-tail", `${Q804}pub opaque type B = Q\nfn g(b: B, k: Int) -> Int = { if k == 0 { 1 } else { g(b: b, k: k - 1) } }\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  g(b: q + q, k: 2) }\n`, "main", [vInt(6)], { isExport: true }),
  );

  // P2: Generic call arg narrowing when type param `a` is inferred from a `fn(a) -> Int` argument
  add("c804/p2-gen-fn-param-infer-domain", (b) =>
    run3WayCase(
      b,
      "c804/p2-h4",
      `${Q804}fn s(q: Q) -> Int = { 1 }\nfn t(q: Q) -> Int = { if q > Q.max { 99 } else { 1 } }\nfn ap(i: a, f: fn(a) -> Int) -> a = { i }\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let z = ap(i: q + q, f: s)\n  t(q: q) + (if z > Q.max { 90 } else { 0 }) }\n`,
      "main",
      [vInt(6)],
      { isExport: true },
    ),
  );
  add("c804/p2-gen-fn-param-reversed", (b) =>
    run3WayCase(
      b,
      "c804/p2-rev",
      `${Q804}fn s(q: Q) -> Int = { 1 }\nfn ap(f: fn(a) -> Int, i: a) -> a = { i }\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let z = ap(f: s, i: q + q)\n  if z > Q.max { 90 } else { 1 } }\n`,
      "main",
      [vInt(6)],
      { isExport: true },
    ),
  );
  add("c804/p2-gen-fn-param-compound", (b) =>
    run3WayCase(
      b,
      "c804/p2-cmp",
      `${Q804}fn s(p: (Q, Int)) -> Int = { p.1 }\nfn ap(i: a, f: fn(a) -> Int) -> a = { i }\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let z = ap(i: (q + q, 1), f: s)\n  if z.0 > Q.max { 90 } else { 1 } }\n`,
      "main",
      [vInt(6)],
      { isExport: true },
    ),
  );

  // =========================================================================
  // Section AG: #820 Astra & Neon Commit 69 Review (Brands, Foreign Opaque, C69-6)
  // =========================================================================
  add("c820/brand-box-qty-no-never-collapse", async (b) => {
    const src = `module Brand\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=10\npub domain OtherQty = Int in 0..=10\npub opaque type Box(a) = a\npub let q: Box(Qty) = Qty.from_int(5)\npub export fn mk_other(n: Int) -> OtherQty = { OtherQty.from_int(n) }\n`;
    const outDir = makeTempDir("c820-brand-");
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `c820/brand build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const tsc = findTscCommand();
    writeFileSync(
      join(outDir, "use.mts"),
      `import { q, mk_other, type Qty, type OtherQty } from "./Brand.mjs";\nconst s: string = q.toFixed(2);\nvoid s;\nconst o = mk_other(3);\nif (o.ok) {\n  const ov: OtherQty = o.value;\n  // @ts-expect-error distinct nominal domains must stay incompatible\n  const qv: Qty = ov;\n  void qv;\n}\n`,
    );
    execFileSync(tsc[0]!, [...tsc.slice(1), "--noEmit", "--strict", "--module", "NodeNext", "--moduleResolution", "NodeNext", join(outDir, "use.mts")], { stdio: "pipe" });
  });
  add("c820/foreign-opaque-base-dts-import", async (b) => {
    const proj = makeTempDir("c820-hold-");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(join(proj, "taut.toml"), `[package]\nname = "holdop"\nversion = "0.1.0"\n`);
    writeFileSync(join(proj, "src/ModA.tt"), `module ModA\nlevel L1\nrealm shared\npub struct Item { value: Int }\n`);
    writeFileSync(join(proj, "src/ModB.tt"), `module ModB\nlevel L1\nrealm shared\nimport ModA\npub opaque type HoldItem = ModA.Item\npub export fn wrap(x: HoldItem) -> HoldItem = { x }\n`);
    const outDir = join(proj, "out");
    const br = runTautc(b, ["build", "--js", "--out", outDir, proj]);
    assert(br.signal === null && br.status === 0, `c820/hold build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const dts = readFileSync(join(outDir, "ModB.d.mts"), "utf8");
    assert(dts.includes("import type") && dts.includes("Item"), `ModB.d.mts must import ModA.Item for HoldItem:\n${dts}`);
    assert(!dts.includes("HoldItem = unknown"), `ModB.d.mts must not degrade HoldItem to unknown:\n${dts}`);
    const tsc = findTscCommand();
    writeFileSync(
      join(outDir, "use.mts"),
      `import { wrap } from "./ModB.mjs";\nconst r = wrap({ value: 42 });\nif (r.ok) { const v: number = r.value.value; void v; }\n`,
    );
    execFileSync(tsc[0]!, [...tsc.slice(1), "--noEmit", "--strict", "--module", "NodeNext", "--moduleResolution", "NodeNext", join(outDir, "use.mts")], { stdio: "pipe" });
  });
  add("c820/phantom-opaque-top-let-trap", (b) =>
    run3WayCase(
      b,
      "c820/phantom",
      `module Phantom\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub opaque type Box(a) = (a, D)\nlet x: D = D.from_int(6)\npub let bad: Box(Int) = (1, x + x)\npub export fn wrap(n: Int) -> Int = { n }\n`,
      "wrap",
      [vInt(1)],
      { isExport: true },
    ),
  );
  add("c820/genop-inv-local-let-order", (b) =>
    run3WayCase(
      b,
      "c820/genop-inv-let",
      `module GenOpInvLet\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=10\npub opaque type PosBox(a) = (a, Int)\n  invariant self.1 > 0\npub export fn main(n: Int) -> Int = { let q = Qty.from_int(n)\n  let b: PosBox(Qty) = (q + q, 5)\n  1 }\n`,
      "main",
      [vInt(6)],
      { isExport: true },
    ),
  );
  add("c820/genop-id-box-fn-param", (b) =>
    run3WayCase(
      b,
      "c820/id-box",
      `module GenOpIdBox\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=10\npub opaque type Box(a) = a\nfn id_box(b: Box(a)) -> Box(a) = { b }\npub export fn main(n: Int) -> Int = { let q = Qty.from_int(n)\n  let b: Box(Qty) = id_box(b: q)\n  n }\n`,
      "main",
      [vInt(5)],
      { isExport: true },
    ),
  );
  add("c820/hold-struct-and-adt-generic-opaque", (b) =>
    run3WayCase(
      b,
      "c820/hold-s-adt",
      `module HoldSAdt\nlevel L1\nrealm shared\npub opaque type Box(a) = a\npub struct Hold(a) { bx: Box(a) }\npub type HoldT(a) = | Wrap(Box(a)) | Empty\npub export fn main(n: Int) -> Int = {\n  let b0: Box(Int) = n\n  let h = Hold { bx: b0 }\n  let t: HoldT(Int) = Wrap(b0)\n  match t { Wrap(b) => { let x: Int = b\n    let y: Int = h.bx\n    x + y }, Empty => 0, }\n}\n`,
      "main",
      [vInt(7)],
      { isExport: true },
    ),
  );

  // =========================================================================
  // Section AH: #837 Astra Commit 70 Review (Mixed narrowing-meet, Order brand, Ctxt)
  // =========================================================================
  add("c837/mixed-narrow-meet-order-ab", (b) =>
    run3WayCase(
      b,
      "c837/mixed-ab",
      `module MixedAB\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\nfn both(a: p, b: p) -> Int = { 1 }\npub export fn wrap(n: Int) -> Int = { let x = D.from_int(6)\n  let z = both(a: (x + x, x + x), b: (x, x + x))\n  n }\n`,
      "wrap",
      [vInt(5)],
      { isExport: true },
    ),
  );
  add("c837/mixed-narrow-meet-order-ba", (b) =>
    run3WayCase(
      b,
      "c837/mixed-ba",
      `module MixedBA\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\nfn both(a: p, b: p) -> Int = { 1 }\npub export fn wrap(n: Int) -> Int = { let x = D.from_int(6)\n  let z = both(a: (x, x + x), b: (x + x, x + x))\n  n }\n`,
      "wrap",
      [vInt(5)],
      { isExport: true },
    ),
  );
  add("c837/mixed-narrow-meet-symmetric-slots", (b) =>
    run3WayCase(
      b,
      "c837/mixed-sym",
      `module MixedSym\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\nfn both(a: p, b: p) -> Int = { 1 }\npub export fn wrap(n: Int) -> Int = { let x = D.from_int(6)\n  let z = both(a: (x + x, x), b: (x, x + x))\n  n }\n`,
      "wrap",
      [vInt(5)],
      { isExport: true },
    ),
  );
  add("c837/order-nested-generic-brands-tsc", async (b) => {
    const src = `module Order\nlevel L1\nrealm shared\npub domain Qty = Int in 0..=10\npub domain OtherQty = Int in 0..=10\npub opaque type A(a) = a\npub opaque type B(a) = a\npub opaque type PairBox(a, b) = (a, b)\npub let bq: B(Qty) = Qty.from_int(5)\npub export fn pass_ab(x: A(B(Int))) -> A(B(Int)) = { x }\npub export fn pass_ba(x: B(A(Int))) -> B(A(Int)) = { x }\npub export fn pass_aa(x: A(A(Int))) -> A(A(Int)) = { x }\npub export fn pass_pb(x: PairBox(Qty, Qty)) -> PairBox(Qty, Qty) = { x }\npub export fn mk_other(n: Int) -> OtherQty = { OtherQty.from_int(n) }\n`;
    const outDir = makeTempDir("c837-order-");
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `c837/order build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const tsc = findTscCommand();
    writeFileSync(
      join(outDir, "use.mts"),
      `import { bq, pass_ab, pass_ba, pass_aa, pass_pb, mk_other, type A, type B, type PairBox, type Qty, type OtherQty } from "./Order.mjs";
const s1: string = bq.toFixed(2);
void s1;
declare const ab: A<B<number>>;
declare const ba: B<A<number>>;
declare const aa: A<A<number>>;
declare const aNum: A<number>;
declare const q1: Qty;
declare const q2: Qty;
declare const pb: PairBox<Qty, Qty>;
const s2: string = aa.toFixed(2);
void s2;
pass_ab(ab);
pass_ba(ba);
pass_ba(5);
pass_aa(aa);
pass_pb([5, 6]);
pass_pb([q1, q2]);
pass_pb(pb);
// @ts-expect-error A<B<number>> must not be assignable to B<A<number>>
const bad1: B<A<number>> = ab;
// @ts-expect-error B<A<number>> must not be assignable to A<B<number>>
const bad2: A<B<number>> = ba;
void bad1; void bad2;
// @ts-expect-error take expects B(A(Int)), not A(B(Int))
pass_ba(ab);
// @ts-expect-error pass_ab expects A(B(Int)), not B(A(Int))
pass_ab(ba);
// @ts-expect-error pass_ba expects B(A(Int)), not A(Int)
pass_ba(aNum);
const o = mk_other(3);
if (o.ok) {
  const ov: OtherQty = o.value;
  // @ts-expect-error distinct nominal domains must stay incompatible
  const qv: Qty = ov;
  void qv;
  // @ts-expect-error distinct nominal domains must not satisfy QtyInput
  const qi: import("./Order.mjs").QtyInput = ov;
  void qi;
}
`,
    );
    execFileSync(tsc[0]!, [...tsc.slice(1), "--noEmit", "--strict", "--module", "NodeNext", "--moduleResolution", "NodeNext", join(outDir, "use.mts")], { stdio: "pipe" });
  });
  add("c837/ctxt-pipe-rec-direct-ctxt-fld", async (b) => {
    const cases: Array<[string, string]> = [
      ["c837/pipe", `module P837\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub opaque type Box(a) = a\nfn boxed(v: a) -> Box(a) = { v }\npub export fn main(n: Int) -> Int = { let x = D.from_int(6)\n  let b: Box(D) = (x + x) |> boxed()\n  n }\n`],
      ["c837/rec", `module R837\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub opaque type Box(a) = a\nfn boxed(v: a) -> Box(a) = { v }\npub export fn main(n: Int) -> Int = { let x = D.from_int(6)\n  let r: { b: Box(D) } = { b: boxed(v: x + x) }\n  n }\n`],
      ["c837/direct", `module D837\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub opaque type FnBox(a) = fn(Int) -> a\nfn mk(g: fn(Int) -> a) -> FnBox(a) = { g }\npub export fn main(n: Int) -> Int = { let x = D.from_int(6)\n  let b: FnBox(D) = mk(g: fn(i: Int) => x + x)\n  let f: fn(Int) -> D = b\n  let y: D = f(1)\n  n }\n`],
      ["c837/ctxt", `module C837\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub opaque type Box(a) = a\npub type S(a) = | Mk(Box(a))\npub export fn main(n: Int) -> Int = { let x = D.from_int(6)\n  let s: S(D) = Mk(x + x)\n  n }\n`],
      ["c837/fld", `module F837\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub opaque type Box(a) = a\npub struct S(a) { b: Box(a) }\npub export fn main(n: Int) -> Int = { let x = D.from_int(6)\n  let s: S(D) = S { b: x + x }\n  n }\n`],
    ];
    for (const [id, src] of cases) {
      await run3WayCase(b, id, src, "main", [vInt(5)], { isExport: true });
    }
  });

  // =========================================================================
  // Section AI: #848 Opus B12 (`lookup_call_inst_params`) + B14 + C70-4
  // =========================================================================
  const POS848 = `pub opaque type Pos = Int\n  invariant self > 3\n`;
  const HO848 = `fn hold(x: a) -> fn(Int) -> a = { fn(k: Int) => x }\n`;
  const B12_CASES: Array<[string, string, number]> = [
    ["c848/b12a-hold-pos", `module B12a\nlevel L1\nrealm shared\n${POS848}${HO848}pub export fn main(n: Int) -> Int = { let h: fn(Int) -> Pos = hold(x: n)\n  let i: Int = h(1)\n  i }\n`, 3],
    ["c848/b12b-hold-q", `module B12b\nlevel L1\nrealm shared\npub domain Q = Int in 0..=10\n${HO848}pub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let h: fn(Int) -> Q = hold(x: q + q)\n  if h(1) > Q.max { 99 } else { 1 } }\n`, 6],
    ["c848/b12d-mk-array-pos", `module B12d\nlevel L1\nrealm shared\nimport Core.Array\n${POS848}fn mk(x: a) -> Array(a) = { [] }\npub export fn main(n: Int) -> Int = { let p: Array(Pos) = mk(x: n)\n  Array.len(p) }\n`, 3],
    ["c848/b12d-ret-array-pos", `module B12dRet\nlevel L1\nrealm shared\nimport Core.Array\n${POS848}fn mk(x: a) -> Array(a) = { [] }\nfn g(n: Int) -> Array(Pos) = { mk(x: n) }\npub export fn main(n: Int) -> Int = { Array.len(g(n: n)) }\n`, 3],
    ["c848/b12e-struct-hold-pos", `module B12e\nlevel L1\nrealm shared\n${POS848}${HO848}pub struct W(a) { f: fn(Int) -> a }\npub export fn main(n: Int) -> Int = { let w: W(Pos) = W { f: hold(x: n) }\n  let g = w.f\n  let i: Int = g(1)\n  i }\n`, 3],
    ["c848/c70-4-wrap-pos-struct", `module C70Wrap\nlevel L1\nrealm shared\n${POS848}pub struct Wrap(a) { val: a }\npub export fn main(n: Int) -> Int = { let w: Wrap(Pos) = Wrap { val: n }\n  1 }\n`, 3],
    ["c848/c70-4-just-pos-adt", `module C70Just\nlevel L1\nrealm shared\n${POS848}pub type Maybe(a) = | Just(a) | Nothing\npub export fn main(n: Int) -> Int = { let m: Maybe(Pos) = Just(n)\n  1 }\n`, 3],
    ["c848/c70-4-pipe-id-box-q", `module C70PipeBox\nlevel L1\nrealm shared\npub domain Q = Int in 0..=10\npub opaque type Box(a) = a\nfn id_box(b: Box(a)) -> Box(a) = { b }\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let b: Box(Q) = (q + q) |> id_box()\n  1 }\n`, 6],
    ["c848/b14-tuple-lit-unwrap", `module B14Tup\nlevel L1\nrealm shared\n${POS848}pub export fn main(n: Int) -> Int = { let p: Pos = n\n  let t: (Int, Int) = (p, 1)\n  t.0 }\n`, 6],
    ["c848/b14r-record-lit-unwrap", `module B14Rec\nlevel L1\nrealm shared\n${POS848}pub export fn main(n: Int) -> Int = { let p: Pos = n\n  let t: { x: Int } = { x: p }\n  t.x }\n`, 6],
  ];
  for (const [id, src, arg] of B12_CASES) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section AJ: #872 Astra Commit 71 Review (OuterInput, OuterOrder, Repeat, Tuple Brand)
  // =========================================================================
  add("c872/dts-outer-input-order-repeat-and-tuple", async (b) => {
    const outDir = makeTempDir("c872-dts-");
    const mods: Array<[string, string]> = [
      ["OuterInput", `module OuterInput\nlevel L1\nrealm shared\npub opaque type A(a) = a\npub struct S(a) { v: a }\npub opaque type O(a) = S(a)\npub export fn pass(x: O(A(Int))) -> O(A(Int)) = { x }\n`],
      ["OuterOrder", `module OuterOrder\nlevel L1\nrealm shared\npub opaque type A(a) = a\npub opaque type B(a) = a\npub struct S(a) { v: B(a) }\npub export fn pass(x: A(B(Int))) -> A(B(Int)) = { x }\npub export fn take(x: S(A(Int))) -> Int = { 1 }\n`],
      ["Repeat", `module Repeat\nlevel L1\nrealm shared\npub opaque type A(a) = a\npub export fn pass(x: A(A(Int))) -> A(A(Int)) = { x }\npub export fn take(x: A(Int)) -> Int = { 1 }\n`],
      ["TupBrand", `module TupBrand\nlevel L1\nrealm shared\npub opaque type A(a) = a\npub opaque type PairBox(a, b) = (a, b)\npub export fn wrap_pb(x: A(PairBox(Int, Int))) -> A(PairBox(Int, Int)) = { x }\n`],
    ];
    for (const [name, src] of mods) {
      const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
      assert(br.signal === null && br.status === 0, `c872/${name} build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    }
    const tsc = findTscCommand();
    writeFileSync(
      join(outDir, "Consumer.mts"),
      `import { pass as outer } from "./OuterInput.mjs";
import { pass as ab, take as nested } from "./OuterOrder.mjs";
import { pass as aa, take as single, type A as RepA } from "./Repeat.mjs";
import { wrap_pb } from "./TupBrand.mjs";
const oRes = outer({ v: 5 });
void oRes;
const out = ab(5);
if (out.ok) {
  // @ts-expect-error Expected B(A(Int)), got A(B(Int))
  nested({ v: out.value });
}
const rep = aa(5);
if (rep.ok) {
  const s2: string = rep.value.toFixed(2);
  void s2;
  // @ts-expect-error Expected A(Int), got A(A(Int))
  single(rep.value);
  // @ts-expect-error A<A<number>> must not be assignable to A<number>
  const bad1: RepA<number> = rep.value;
  void bad1;
}
declare const oneA: RepA<number>;
// @ts-expect-error A<number> must not be assignable to A<A<number>>
const bad2: RepA<RepA<number>> = oneA;
void bad2;
const tp = wrap_pb([1, 2]);
if (tp.ok) {
  const s3: string = tp.value[0].toFixed(2);
  void s3;
}
`,
    );
    execFileSync(tsc[0]!, [...tsc.slice(1), "--noEmit", "--strict", "--module", "NodeNext", "--moduleResolution", "NodeNext", join(outDir, "Consumer.mts")], { stdio: "pipe" });
  });

  // =========================================================================
  // Section AK: #888 Neon C71-3 Qualified Generic ADT Tuple Ctor CBV Trap Order
  // =========================================================================
  const P888 = `pub opaque type Pos = Int\n  invariant self > 0\n`;
  add("c888/c71-3-qual-adt-tuple-cbv-order", (b) =>
    run3WayCase(
      b,
      "c888/qual-tuple",
      `module C888QT\nlevel L1\nrealm shared\n${P888}pub type Pair(a) = | Mk(a, Int)\npub export fn main(n: Int) -> Int = { let r: { a: Pair(Pos) } = { a: Pair.Mk(n, 1 / 0) }\n  1 }\n`,
      "main",
      [vInt(-5)],
      { isExport: true },
    ),
  );
  add("c888/c71-3-unqual-adt-tuple-cbv-order", (b) =>
    run3WayCase(
      b,
      "c888/unqual-tuple",
      `module C888UT\nlevel L1\nrealm shared\n${P888}pub type Pair(a) = | Mk(a, Int)\npub export fn main(n: Int) -> Int = { let r: { a: Pair(Pos) } = { a: Mk(n, 1 / 0) }\n  1 }\n`,
      "main",
      [vInt(-5)],
      { isExport: true },
    ),
  );
  add("c888/c71-3-adt-record-cbv-order", (b) =>
    run3WayCase(
      b,
      "c888/adt-rec",
      `module C888AR\nlevel L1\nrealm shared\n${P888}pub type Pair(a) = | Mk { x: a, y: Int }\npub export fn main(n: Int) -> Int = { let r: { a: Pair(Pos) } = { a: Mk { x: n, y: 1 / 0 } }\n  1 }\n`,
      "main",
      [vInt(-5)],
      { isExport: true },
    ),
  );
  add("c888/c71-3-struct-cbv-order", (b) =>
    run3WayCase(
      b,
      "c888/struct",
      `module C888ST\nlevel L1\nrealm shared\n${P888}pub struct Pair(a) { x: a, y: Int }\npub export fn main(n: Int) -> Int = { let r: { a: Pair(Pos) } = { a: Pair { x: n, y: 1 / 0 } }\n  1 }\n`,
      "main",
      [vInt(-5)],
      { isExport: true },
    ),
  );

  // =========================================================================
  // Section AL: #896 Opus C72 Review (B18a Bare/Paren Pipes & B18c Paren Calls)
  // =========================================================================
  const B18_HDR = `pub domain Q = Int in 0..=10\npub opaque type Pos = Int\n  invariant self > 3\nfn hold(x: a) -> fn(Int) -> a = fn(k: Int) => x\nfn em(x: a) -> Array(a) = []\n`;
  const B18_CASES: Array<[string, string, number]> = [
    ["c896/b18a-bare-pipe-q", `module B18aBare\nlevel L1\nrealm shared\nimport Core.Array\n${B18_HDR}pub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = (q + q) |> hold\n  if h(1) > Q.max { 99 } else { 1 }\n}\n`, 6],
    ["c896/b18a-bare-pipe-pos", `module B18aPos\nlevel L1\nrealm shared\nimport Core.Array\n${B18_HDR}pub export fn main(n: Int) -> Int = {\n  let h: fn(Int) -> Pos = (0 - n) |> hold\n  let i: Int = h(1)\n  i\n}\n`, 5],
    ["c896/b18a-pipe-call-q", `module B18aPipeCall\nlevel L1\nrealm shared\nimport Core.Array\n${B18_HDR}pub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = (q + q) |> hold()\n  if h(1) > Q.max { 99 } else { 1 }\n}\n`, 6],
    ["c896/b18a-phantom-em-pos", `module B18aEmPos\nlevel L1\nrealm shared\nimport Core.Array\n${B18_HDR}pub export fn main(n: Int) -> Int = {\n  let xs: Array(Pos) = n |> em\n  Array.len(xs)\n}\n`, 2],
    ["c896/b18a-phantom-em-q", `module B18aEmQ\nlevel L1\nrealm shared\nimport Core.Array\n${B18_HDR}pub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let xs: Array(Q) = (q + q) |> em\n  Array.len(xs)\n}\n`, 6],
    ["c896/b18a-bare-pipe-if-tail", `module B18aIfTail\nlevel L1\nrealm shared\nimport Core.Array\n${B18_HDR}pub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = if n > 0 { (q + q) |> hold } else { hold(x: q) }\n  if h(1) > Q.max { 99 } else { 1 }\n}\n`, 6],
    ["c896/b18a-bare-pipe-block-tail", `module B18aBlockTail\nlevel L1\nrealm shared\nimport Core.Array\n${B18_HDR}pub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = { let a = q + q\n    a |> hold }\n  if h(1) > Q.max { 99 } else { 1 }\n}\n`, 6],
    ["c896/b18a-bare-pipe-adt-fn", `module B18aAdtFn\nlevel L1\nrealm shared\nimport Core.Array\n${B18_HDR}pub type W(a) = | Mk(fn(Int) -> a)\nfn wrap_fn(x: a) -> W(a) = Mk(fn(k: Int) => x)\npub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let w: W(Q) = (q + q) |> wrap_fn\n  match w { Mk(f) => if f(1) > Q.max { 99 } else { 1 }, }\n}\n`, 6],
    ["c896/b18c-paren-call-q", `module B18cParen\nlevel L1\nrealm shared\nimport Core.Array\n${B18_HDR}pub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = (hold)(q + q)\n  if h(1) > Q.max { 99 } else { 1 }\n}\n`, 6],
    ["c896/b18c-double-paren-call-q", `module B18cDParen\nlevel L1\nrealm shared\nimport Core.Array\n${B18_HDR}pub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = ((hold))(q + q)\n  if h(1) > Q.max { 99 } else { 1 }\n}\n`, 6],
  ];
  for (const [id, src, arg] of B18_CASES) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }
  add("c896/b18-cross-mod-qual-pipe-and-paren-call", async (b) => {
    const proj = makeTempDir("c896-xmod-");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(join(proj, "taut.toml"), `[package]\nname = "b18xmod"\nversion = "0.1.0"\n`);
    writeFileSync(join(proj, "src/L.tt"), `module L\nlevel L1\nrealm shared\npub fn hold(x: a) -> fn(Int) -> a = fn(k: Int) => x\n`);
    writeFileSync(
      join(proj, "src/M.tt"),
      `module M\nlevel L1\nrealm shared\nimport L\npub domain Q = Int in 0..=10\npub export fn p_bare(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = (q + q) |> L.hold\n  if h(1) > Q.max { 99 } else { 1 }\n}\npub export fn p_paren_call(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = (L.hold)(q + q)\n  if h(1) > Q.max { 99 } else { 1 }\n}\npub export fn p_ok(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let h: fn(Int) -> Q = (q + q) |> L.hold\n  if h(1) > Q.max { 99 } else { 1 }\n}\n`,
    );
    const outDir = join(proj, "out");
    const br = runTautc(b, ["build", "--js", "--out", outDir, proj]);
    assert(br.signal === null && br.status === 0, `c896/xmod build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const m = (await import(`${pathToFileURL(join(outDir, "M.mjs")).href}?v=${Date.now()}-${seq++}`)) as Record<
      string,
      (n: number) => { ok: boolean; value?: number; error?: { kind?: string } }
    >;
    const expectTrap = (fn: (n: number) => { ok: boolean; value?: number }, arg: number, label: string) => {
      let trapped = "";
      try {
        fn(arg);
      } catch (err) {
        trapped = (err as { kind?: string }).kind ?? "";
      }
      assertEq(trapped, "DomainBoundViolation", `${label} must trap DomainBoundViolation`);
    };
    expectTrap(m.p_bare!, 6, "p_bare(6)");
    expectTrap(m.p_paren_call!, 6, "p_paren_call(6)");
    assertEq(m.p_ok!(4).value, 1, "p_ok(4) must succeed with 1");
  });

  // =========================================================================
  // Section AM: #905 Astra Commit 72 Review (#7 __taut_raw & Dual ADT Input)
  // =========================================================================
  add("c905/dts-pair-simple-adtbrand-nested-strict-tsc", async (b) => {
    const outDir = makeTempDir("c905-dts-");
    const mods: Array<[string, string]> = [
      ["Pair", `module Pair\nlevel L1\nrealm shared\npub opaque type A(a) = a\npub opaque type P = (Int, Text)\npub export fn pass(x: A(P)) -> A(P) = x\n`],
      ["Simple", `module Simple\nlevel L1\nrealm shared\npub opaque type A(a) = a\npub type M(a) = | Just(a) | Nothing\npub struct S(a) { v: M(a) }\npub export fn pass(x: S(A(Int))) -> S(A(Int)) = x\n`],
      ["AdtBrand", `module AdtBrand\nlevel L1\nrealm shared\npub opaque type A(a) = a\npub opaque type B(a) = a\npub type P(a) = | Mk { v: B(a) }\npub export fn pass(x: P(A(Int))) -> P(A(Int)) = x\npub export fn mk_ab(x: A(B(Int))) -> A(B(Int)) = x\n`],
      ["Nested", `module Nested\nlevel L1\nrealm shared\npub opaque type A(a) = a\npub opaque type B(a) = a\npub opaque type Pair = (Int, Text)\npub export fn pass(x: A(Pair)) -> A(Pair) = x\npub export fn single(x: Pair) -> Pair = x\npub export fn pack(x: B(A((Int, Text)))) -> B(A((Int, Text))) = x\n`],
      ["Adt", `module Adt\nlevel L1\nrealm shared\npub opaque type A(a) = a\npub opaque type B(a) = a\npub type M(a) = | Just(a) | Nothing\npub type P(a) = | Mk { v: B(a) }\npub opaque type O(a) = M(a)\npub export fn pass(x: O(A(Int))) -> O(A(Int)) = x\npub export fn take(x: P(A(Int))) -> Int = 1\npub export fn out(x: A(B(Int))) -> A(B(Int)) = x\n`],
    ];
    for (const [name, src] of mods) {
      const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
      assert(br.signal === null && br.status === 0, `c905/${name} build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    }
    const tsc = findTscCommand();
    writeFileSync(
      join(outDir, "Check.mts"),
      `import { pass } from "./Pair.mjs";\nconst x = pass([5, "ok"]);\nif (x.ok) { const u: string = x.value[1].toUpperCase(); void u; }\n`,
    );
    writeFileSync(
      join(outDir, "Input.mts"),
      `import { pass } from "./Simple.mjs";\nconst r = pass({ v: { tag: "Just", value: 5 } });\nvoid r;\n`,
    );
    writeFileSync(
      join(outDir, "RoundTrip.mts"),
      `import { pass, mk_ab } from "./AdtBrand.mjs";\nconst x = pass({ tag: "Mk", v: 5 });\nif (x.ok) { const r = pass({ tag: "Mk", v: x.value.v }); void r; }\nconst ab = mk_ab(5);\nif (ab.ok) {\n  // @ts-expect-error Expected B(A(Int)), got A(B(Int))\n  pass({ tag: "Mk", v: ab.value });\n}\n`,
    );
    writeFileSync(
      join(outDir, "Consumer.mts"),
      `import { pass, single, pack } from "./Nested.mjs";\nimport { pass as adt, take as adtTake, out as adtOut } from "./Adt.mjs";\nimport { pass as simple } from "./Simple.mjs";\nconst t = pass([5, "ok"]);\nif (t.ok) { const p: readonly [number, string] = t.value; t.value[1].toUpperCase(); void p; }\nconst u = single([5, "ok"]);\nif (u.ok) { const p: readonly [number, string] = u.value; u.value[1].toUpperCase(); void p; }\nconst v = pack([5, "ok"]);\nif (v.ok) { const p: readonly [number, string] = v.value; v.value[1].toUpperCase(); void p; }\nconst r1 = adt({ tag: "Just", value: 5 });\nconst r2 = simple({ v: { tag: "Just", value: 5 } });\nconst o = adtOut(5);\nif (o.ok) {\n  // @ts-expect-error Expected B(A(Int)), got A(B(Int))\n  adtTake({ tag: "Mk", v: o.value });\n}\nvoid r1; void r2;\n`,
    );
    for (const file of ["Check.mts", "Input.mts", "RoundTrip.mts", "Consumer.mts"]) {
      execFileSync(tsc[0]!, [...tsc.slice(1), "--noEmit", "--strict", "--module", "NodeNext", "--moduleResolution", "NodeNext", join(outDir, file)], { stdio: "pipe" });
    }
  });

  // =========================================================================
  // Section AN: #913 Neon C72-3 (OpaqueUnit) & C72-1 (BarePipeTrap Order)
  // =========================================================================
  add("c913/dts-opaque-unit-strict-tsc", async (b) => {
    const outDir = makeTempDir("c913-unit-");
    const src = `module OpaqueUnit\nlevel L1\nrealm shared\npub opaque type U = Unit\npub opaque type U2 = U\npub export fn pass(x: U) -> U = { x }\npub export fn pass2(x: U2) -> U2 = { x }\n`;
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `c913/opaque-unit build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const tsc = findTscCommand();
    writeFileSync(
      join(outDir, "use.mts"),
      `import { pass, pass2, type U, type U2 } from "./OpaqueUnit.mjs";\nconst r = pass(undefined);\nif (r.ok) { const u: U = r.value; pass(u); }\nconst r2 = pass2(undefined);\nif (r2.ok) { const u2: U2 = r2.value; pass2(u2); }\n`,
    );
    execFileSync(tsc[0]!, [...tsc.slice(1), "--noEmit", "--strict", "--module", "NodeNext", "--moduleResolution", "NodeNext", join(outDir, "use.mts")], { stdio: "pipe" });
    const mod = (await import(`${pathToFileURL(join(outDir, "OpaqueUnit.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      pass: (x: undefined) => { ok: boolean; value?: undefined };
      pass2: (x: undefined) => { ok: boolean; value?: undefined };
    };
    assertEq(mod.pass(undefined).ok, true, "pass(undefined) must succeed");
    assertEq(mod.pass2(undefined).ok, true, "pass2(undefined) must succeed");
  });
  add("c913/c72-1-bare-pipe-trap-before-divzero", (b) =>
    run3WayCase(
      b,
      "c913/bare-pipe-trap",
      `module BarePipeTrap\nlevel L1\nrealm shared\npub opaque type Pos = Int\n  invariant self > 0\nfn boom(x: a) -> fn(Int) -> a = { let d = 1 / 0\n  fn(k: Int) => x }\npub export fn main(n: Int) -> Int = {\n  let h: fn(Int) -> Pos = (0 - n) |> boom\n  let i: Int = h(1)\n  i\n}\n`,
      "main",
      [vInt(5)],
      { isExport: true },
    ),
  );

  // =========================================================================
  // Section AO: #919 Astra Commit 73 Review (#1 Pipe TryProp, #4 GenericUnit)
  // =========================================================================
  add("c919/try-bare-pipe-let", (b) =>
    run3WayCase(
      b,
      "c919/try-bare-let",
      `module TryBareLet\nlevel L1\nrealm shared\npub error E = | Bad\nfn boom(x: Int) -> Int fails E = fail Bad\npub export fn wrap(n: Int) -> Int = {\n  try { let j = n |> boom?\n    7 } catch { Bad => 42 }\n}\n`,
      "wrap",
      [vInt(5)],
      { isExport: true },
    ),
  );
  add("c919/try-bare-pipe-arg", (b) =>
    run3WayCase(
      b,
      "c919/try-bare-arg",
      `module TryBareArg\nlevel L1\nrealm shared\npub error E = | Bad\nfn boom(x: Int) -> Int fails E = fail Bad\npub export fn wrap(n: Int) -> Int = {\n  try { (n |> boom?) + 1 } catch { Bad => 42 }\n}\n`,
      "wrap",
      [vInt(5)],
      { isExport: true },
    ),
  );
  add("c919/good-pipe-call-try", (b) =>
    run3WayCase(
      b,
      "c919/good-call",
      `module GoodCall\nlevel L1\nrealm shared\npub error E = | Bad\nfn boom(x: Int) -> Int fails E = x + 2\npub export fn wrap(n: Int) -> Int = {\n  try { n |> boom()? } catch { Bad => 42 }\n}\n`,
      "wrap",
      [vInt(5)],
      { isExport: true },
    ),
  );
  add("c919/try-nested-pipe-tail", async (b) => {
    const src = `module TryNestedTail\nlevel L1\nrealm shared\npub error E = | Bad\nfn boom(x: Int) -> Int fails E = fail Bad\npub export fn wrap(n: Int) -> Int = {\n  try { n |> boom?? } catch { Bad => 42 }\n}\n`;
    await run3WayCase(b, "c919/try-nested-tail", src, "wrap", [vInt(5)], { isExport: true });
  });
  add("c919/dts-generic-unit-strict-tsc", async (b) => {
    const outDir = makeTempDir("c919-genunit-");
    const src = `module GenericUnit\nlevel L1\nrealm shared\npub opaque type A(a) = a\npub opaque type U = Unit\npub opaque type O = A(Unit)\npub export fn pass(x: A(Unit)) -> A(Unit) = x\npub export fn pass_aa(x: A(A(Unit))) -> A(A(Unit)) = x\npub export fn pass_au(x: A(U)) -> A(U) = x\npub export fn pass_o(x: O) -> O = x\n`;
    const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
    assert(br.signal === null && br.status === 0, `c919/generic-unit build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const tsc = findTscCommand();
    writeFileSync(
      join(outDir, "GenericUnitUse.mts"),
      `import { pass, pass_aa, pass_au, pass_o, type A, type O } from "./GenericUnit.mjs";\nconst r = pass(undefined);\nif (r.ok) { const u: A<undefined> = r.value; pass(u); }\nconst r2 = pass_aa(undefined);\nif (r2.ok) { const u2: A<A<undefined>> = r2.value; pass_aa(u2); }\nconst r3 = pass_au(undefined);\nif (r3.ok) { const u3: A<undefined> = r3.value; pass_au(u3); }\nconst r4 = pass_o(undefined);\nif (r4.ok) { const o: O = r4.value; pass_o(o); }\n`,
    );
    execFileSync(tsc[0]!, [...tsc.slice(1), "--noEmit", "--strict", "--module", "NodeNext", "--moduleResolution", "NodeNext", join(outDir, "GenericUnitUse.mts")], { stdio: "pipe" });
    const mod = (await import(`${pathToFileURL(join(outDir, "GenericUnit.mjs")).href}?v=${Date.now()}-${seq++}`)) as {
      pass: (x: undefined) => { ok: boolean; value?: undefined };
      pass_aa: (x: undefined) => { ok: boolean; value?: undefined };
      pass_au: (x: undefined) => { ok: boolean; value?: undefined };
      pass_o: (x: undefined) => { ok: boolean; value?: undefined };
    };
    assertEq(mod.pass(undefined).ok, true, "pass(undefined) must succeed");
    assertEq(mod.pass_aa(undefined).ok, true, "pass_aa(undefined) must succeed");
    assertEq(mod.pass_au(undefined).ok, true, "pass_au(undefined) must succeed");
    assertEq(mod.pass_o(undefined).ok, true, "pass_o(undefined) must succeed");
  });

  // =========================================================================
  // Section AP: #932 Opus & Neon Commit 73 Review (C73-4, Paren Builtin, C73-1)
  // =========================================================================
  // C73-4: `n |> (mk_add(k: 5))` — frozen Phase 0A has a `ParenExpr` bug here, so assert `taut_interp` + `taut_js` both return 15.
  add("c932/c73-4-pipe-paren-call-closure", async (b) => {
    const src = `module C932PipeParen\nlevel L1\nrealm shared\nfn mk_add(k: Int) -> fn(Int) -> Int = fn(x: Int) => x + k\npub export fn main(n: Int) -> Int = n |> (mk_add(k: 5))\n`;
    const built = await buildStdin(b, src, false);
    const res = built.mod.main(10);
    assertEq(res.ok, true, "c932/pipe-paren must return ok");
    assertEq(res.value, 15, "c932/pipe-paren(10) must return 15");
    const ev = runTautc(b, ["__diff-eval", "--stdin", "--fn", "C932PipeParen.main", "--args", JSON.stringify([oracleToTagged(vInt(10))])], src);
    assert(ev.signal === null && ev.status === 0, `c932/pipe-paren __diff-eval failed: ${(ev.stderr || ev.stdout).slice(0, 200)}`);
    const evOut = JSON.parse(ev.stdout.trim()) as { status: string; value?: { v?: string | number } };
    assertEq(evOut.status, "ok", "c932/pipe-paren taut_interp ok");
    assertEq(Number(evOut.value?.v), 15, "c932/pipe-paren taut_interp(10) == 15");
  });
  add("c932/paren-array-len", (b) =>
    run3WayCase(
      b,
      "c932/paren-arr-len",
      `module C932ParenLen\nlevel L1\nrealm shared\nimport Core.Array\npub export fn main(n: Int) -> Int = (Array.len)([n, n + 1])\n`,
      "main",
      [vInt(7)],
      { isExport: true },
    ),
  );
  add("c932/paren-array-get", (b) =>
    run3WayCase(
      b,
      "c932/paren-arr-get",
      `module C932ParenGet\nlevel L1\nrealm shared\nimport Core.Array\npub export fn main(n: Int) -> Int = (Array.get)([n, n + 10], 1)\n`,
      "main",
      [vInt(7)],
      { isExport: true },
    ),
  );
  add("c932/c73-1-bare-pipe-try-mid", (b) =>
    run3WayCase(
      b,
      "c932/bare-try-mid",
      `module C932TryMid\nlevel L1\nrealm shared\npub error E = | Bad\nfn boom(x: Int) -> Int fails E = { if x == 0 { fail Bad } else { x + 1 } }\npub export fn main(n: Int) -> Int = try { let a = n |> boom?\n  a + 1 } catch { Bad => 42 }\n`,
      "main",
      [vInt(0)],
      { isExport: true },
    ),
  );
  add("c932/c73-1-pipe-call-try-ok", (b) =>
    run3WayCase(
      b,
      "c932/call-try-ok",
      `module C932TryOk\nlevel L1\nrealm shared\npub error E = | Bad\nfn add_k(x: Int, k: Int) -> Int fails E = { if x == 0 { fail Bad } else { x + k } }\npub export fn main(n: Int) -> Int = try { n |> add_k(k: 10)? } catch { Bad => 42 }\n`,
      "main",
      [vInt(5)],
      { isExport: true },
    ),
  );

  // =========================================================================
  // Section AQ: #941 Astra Commit 74 Review (Pipe TCO & NeverArray)
  // =========================================================================
  add("c941/tail-try-pipe-50k", async (b) => {
    const src = `module TailTry\nlevel L1\nrealm shared\npub error E = | Bad\nfn down(i: Int) -> Int fails E = if i == 0 { 7 } else { (i - 1) |> down? }\npub export fn wrap(n: Int) -> Int = try { down(i: n)? } catch { Bad => 42 }\n`;
    const built = await buildStdin(b, src, false);
    const res = built.mod.wrap(50_000);
    assertEq(res.ok, true, "TailTry(50000) must return ok");
    assertEq(res.value, 7, "TailTry(50000) must return 7 without stack overflow");
  });
  add("c941/tail-bare-pipe-50k", async (b) => {
    const src = `module TailBare\nlevel L1\nrealm shared\nfn down(i: Int) -> Int = if i == 0 { 7 } else { (i - 1) |> down }\npub export fn wrap(n: Int) -> Int = down(i: n)\n`;
    const built = await buildStdin(b, src, false);
    const res = built.mod.wrap(50_000);
    assertEq(res.ok, true, "TailBare(50000) must return ok");
    assertEq(res.value, 7, "TailBare(50000) must return 7 without stack overflow");
  });
  add("c941/tail-paren-pipe-500", async (b) => {
    const src = `module TailParen\nlevel L1\nrealm shared\nfn down(i: Int) -> Int = if i == 0 { 7 } else { (i - 1) |> (down) }\npub export fn wrap(n: Int) -> Int = down(i: n)\n`;
    const built = await buildStdin(b, src, false);
    const res = built.mod.wrap(500);
    assertEq(res.ok, true, "TailParen(500) must return ok");
    assertEq(res.value, 7, "TailParen(500) must return 7");
  });
  add("c941/dts-never-array-and-unit-strict-tsc", async (b) => {
    const outDir = makeTempDir("c941-never-");
    const mods: Array<[string, string]> = [
      ["NeverArray", `module NeverArray\nlevel L1\nrealm shared\npub opaque type A(a) = a\npub opaque type N = Never\npub export fn pass(x: Array(A(Never))) -> Array(A(Never)) = x\npub export fn passn(x: Array(N)) -> Array(N) = x\n`],
      ["DirectUnit", `module DirectUnit\nlevel L1\nrealm shared\npub opaque type U = Unit\npub export fn pass(x: U) -> U = x\n`],
    ];
    for (const [name, src] of mods) {
      const br = runTautc(b, ["build", "--js", "--stdin", "--out", outDir], src);
      assert(br.signal === null && br.status === 0, `c941/${name} build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    }
    const tsc = findTscCommand();
    writeFileSync(
      join(outDir, "NeverArrayUse.mts"),
      `import { pass, passn, type A, type N } from "./NeverArray.mjs";
const good = pass([]);
if (good.ok) { const elts: readonly never[] = good.value; void elts; }
// @ts-expect-error Nothing inhabits A<never>.
const bad: A<never> = undefined;
// @ts-expect-error Nothing inhabits N.
const badN: N = undefined;
// @ts-expect-error An undefined element cannot inhabit an array of A<never>.
pass([undefined]);
// @ts-expect-error An undefined element cannot inhabit an array of N.
passn([undefined]);
void bad; void badN;
`,
    );
    writeFileSync(
      join(outDir, "DirectUnitUse.mts"),
      `import { pass, type U } from "./DirectUnit.mjs";\nconst r = pass(undefined);\nif (r.ok) { const u: U = r.value; pass(u); }\n`,
    );
    for (const file of ["NeverArrayUse.mts", "DirectUnitUse.mts"]) {
      execFileSync(tsc[0]!, [...tsc.slice(1), "--noEmit", "--strict", "--module", "NodeNext", "--moduleResolution", "NodeNext", join(outDir, file)], { stdio: "pipe" });
    }
  });

  // =========================================================================
  // Section AR: #950 Opus C74 Review (B20b Bare Domain Pipe & Named Tail Pipe)
  // =========================================================================
  const B20B_CASES: Array<[string, string, number]> = [
    ["c950/b20b-bare-pipe-q-from-int-ok", `module B20bOk\nlevel L1\nrealm shared\npub domain Q = Int in 0..=10\npub export fn main(n: Int) -> Q = n |> Q.from_int\n`, 5],
    ["c950/b20b-bare-pipe-q-from-int-trap", `module B20bTrap\nlevel L1\nrealm shared\npub domain Q = Int in 0..=10\npub export fn main(n: Int) -> Q = n |> Q.from_int\n`, 99],
    ["c950/b20b-bare-pipe-usd-from-dec", `module B20bDec\nlevel L1\nrealm shared\nimport Core.Decimal\npub domain Usd = Decimal53(2) in 0.00d..=100.00d\npub export fn main(n: Int) -> Usd = { let a = Decimal.mul_int(1.00d, n)\n  a |> Decimal.mul(2.50d, to: 2, round: HalfEven) |> Usd.from_decimal }\n`, 4],
    ["c950/b20b-bare-pipe-usd-from-dec-trap", `module B20bDecTrap\nlevel L1\nrealm shared\nimport Core.Decimal\npub domain Usd = Decimal53(2) in 0.00d..=100.00d\npub export fn main(n: Int) -> Usd = { let a = Decimal.mul_int(1.00d, n)\n  a |> Decimal.mul(2.50d, to: 2, round: HalfEven) |> Usd.from_decimal }\n`, 50],
    ["c950/b20b-bare-pipe-q-in-requires", `module B20bReq\nlevel L1\nrealm shared\npub domain Q = Int in 0..=10\npub export fn main(n: Int) -> Int requires (n |> Q.from_int) >= Q.min = n\n`, 5],
    ["c950/b20b-bare-pipe-q-in-opaque-inv", `module B20bInv\nlevel L1\nrealm shared\npub domain Q = Int in 0..=10\npub opaque type Pos = Int\n  invariant (self |> Q.from_int) > Q.min\npub export fn main(n: Int) -> Int = { let p: Pos = n\n  n }\n`, 5],
  ];
  for (const [id, src, arg] of B20B_CASES) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }
  add("c950/piped-self-tail-named-arg-50k", async (b) => {
    const src = `module TailNamed\nlevel L1\nrealm shared\nfn lp(n: Int, k: Int) -> Int = if k == 0 { n } else { n |> lp(k: k - 1) }\npub export fn main(n: Int) -> Int = lp(n: n, k: 50000)\n`;
    const built = await buildStdin(b, src, false);
    const res = built.mod.main(7);
    assertEq(res.ok, true, "TailNamed(7, 50000) must return ok");
    assertEq(res.value, 7, "TailNamed(7, 50000) must return 7 without stack overflow");
  });

  // =========================================================================
  // Section AS: #953 Neon C74-1 Implicit Try Propagation (no `?`) Inside `try`
  // =========================================================================
  const C953_HDR = `pub error E = | Bad\nfn boom(x: Int) -> Int fails E = { if x == 0 { fail Bad } else { x + 1 } }\n`;
  const C953_CASES: Array<[string, string, number]> = [
    ["c953/c74-1-try-let-discard-no-q", `module C953Let\nlevel L1\nrealm shared\n${C953_HDR}pub export fn main(n: Int) -> Int = try { let _ = boom(x: n)\n  7 } catch { Bad => 42 }\n`, 0],
    ["c953/c74-1-try-let-use-no-q", `module C953Use\nlevel L1\nrealm shared\n${C953_HDR}pub export fn main(n: Int) -> Int = try { let j = boom(x: n)\n  j + 1 } catch { Bad => 42 }\n`, 0],
    ["c953/c74-1-try-let-use-ok-no-q", `module C953UseOk\nlevel L1\nrealm shared\n${C953_HDR}pub export fn main(n: Int) -> Int = try { let j = boom(x: n)\n  j + 1 } catch { Bad => 42 }\n`, 5],
    ["c953/c74-1-try-tuple-no-q", `module C953Tup\nlevel L1\nrealm shared\n${C953_HDR}pub export fn main(n: Int) -> (Int, Int) = try { (boom(x: n), 1) } catch { Bad => (42, 0) }\n`, 0],
    ["c953/c74-1-try-bare-pipe-no-q", `module C953Bare\nlevel L1\nrealm shared\n${C953_HDR}pub export fn main(n: Int) -> Int = try { let _ = n |> boom\n  7 } catch { Bad => 42 }\n`, 0],
    ["c953/c74-1-try-pipe-call-no-q", `module C953PCall\nlevel L1\nrealm shared\n${C953_HDR}pub export fn main(n: Int) -> Int = try { let _ = n |> boom()\n  7 } catch { Bad => 42 }\n`, 0],
    ["c953/c74-1-try-closure-call-no-q", `module C953Clos\nlevel L1\nrealm shared\n${C953_HDR}pub export fn main(n: Int) -> Int = try { let f = boom\n  let _ = f(n)\n  7 } catch { Bad => 42 }\n`, 0],
    ["c953/c74-1-try-nested-lambda-fails", `module C953Lam\nlevel L1\nrealm shared\n${C953_HDR}pub export fn main(n: Int) -> Int = {\n  try {\n    let f = fn(x: Int) => { try { boom(x: x) } catch { Bad => 99 } }\n    let r = f(n)\n    if n == 99 { fail Bad } else { r }\n  } catch { Bad => 42 }\n}\n`, 0],
    ["c953/c74-1-try-outer-q-inner-no-q", `module C953Nest\nlevel L1\nrealm shared\n${C953_HDR}pub export fn main(n: Int) -> Int = try { boom(x: boom(x: n))? } catch { Bad => 42 }\n`, 0],
  ];
  for (const [id, src, arg] of C953_CASES) {
    add(id, (b) => run3WayCase(b, id, src, "main", [vInt(arg)], { isExport: true }));
  }

  // =========================================================================
  // Section AT: #963 Astra Commit 75 Review (#5 Outer-Paren TryProp TCO)
  // =========================================================================
  const C963_CASES: Array<[string, string]> = [
    ["c963/tail-outer-pipe-50k", `module CtailOuter\nlevel L1\nrealm shared\npub error E = | Bad\nfn down(i: Int) -> Int fails E = if i == 0 { 7 } else { ((i - 1) |> down)? }\npub export fn wrap(n: Int) -> Int = try { down(i: n)? } catch { Bad => 42 }\n`],
    ["c963/tail-outer-pipe-call-50k", `module CtailOuterCall\nlevel L1\nrealm shared\npub error E = | Bad\nfn down(i: Int) -> Int fails E = if i == 0 { 7 } else { ((i - 1) |> down())? }\npub export fn wrap(n: Int) -> Int = try { down(i: n)? } catch { Bad => 42 }\n`],
    ["c963/tail-outer-direct-50k", `module CtailOuterDirect\nlevel L1\nrealm shared\npub error E = | Bad\nfn down(i: Int) -> Int fails E = if i == 0 { 7 } else { (down(i: i - 1))? }\npub export fn wrap(n: Int) -> Int = try { down(i: n)? } catch { Bad => 42 }\n`],
  ];
  for (const [id, src] of C963_CASES) {
    add(id, async (b) => {
      const built = await buildStdin(b, src, false);
      const res = built.mod.wrap(50_000);
      assertEq(res.ok, true, `${id}(50000) must return ok`);
      assertEq(res.value, 7, `${id}(50000) must return 7 without stack overflow`);
    });
  }

  // =========================================================================
  // Section AU: #971 Opus C75 Review (B21a Pipe Lambda Opaque Ret & B21b Hint)
  // =========================================================================
  const B21_HDR = `pub opaque type Pos = Int\n  invariant self > 3\npub domain Q = Int in 0..=10\nfn wr(f: fn(Int) -> a) -> fn(Int) -> a = f\nfn wr2(f: fn(Int) -> a, k: Int) -> fn(Int) -> a = f\npub struct W(a) { f: fn(Int) -> a }\nfn wrmk(f: fn(Int) -> a) -> W(a) = W { f: f }\nfn wrarr(f: fn(Int) -> a) -> Array(fn(Int) -> a) = [f]\n`;
  const B21_CASES: Array<[string, string, number]> = [
    ["c971/b21a-pipe-lam-wr-trap", `module B21aWr\nlevel L1\nrealm shared\nimport Core.Array\n${B21_HDR}pub export fn main(n: Int) -> Int = {\n  let g: fn(Int) -> Pos = (fn(z: Int) => n) |> wr\n  let i: Int = g(1)\n  i\n}\n`, 3],
    ["c971/b21a-pipe-lam-wr-ok", `module B21aWrOk\nlevel L1\nrealm shared\nimport Core.Array\n${B21_HDR}pub export fn main(n: Int) -> Int = {\n  let g: fn(Int) -> Pos = (fn(z: Int) => n) |> wr\n  let i: Int = g(1)\n  i\n}\n`, 5],
    ["c971/b21a-pipe-lam-wr2-trap", `module B21aWr2\nlevel L1\nrealm shared\nimport Core.Array\n${B21_HDR}pub export fn main(n: Int) -> Int = {\n  let g: fn(Int) -> Pos = (fn(z: Int) => n) |> wr2(k: 1)\n  let i: Int = g(1)\n  i\n}\n`, 3],
    ["c971/b21a-pipe-lam-struct-trap", `module B21aStruct\nlevel L1\nrealm shared\nimport Core.Array\n${B21_HDR}pub export fn main(n: Int) -> Int = {\n  let w: W(Pos) = (fn(z: Int) => n) |> wrmk\n  let g = w.f\n  let i: Int = g(1)\n  i\n}\n`, 3],
    ["c971/b21a-pipe-lam-array-trap", `module B21aArr\nlevel L1\nrealm shared\nimport Core.Array\n${B21_HDR}pub export fn main(n: Int) -> Int = {\n  let xs: Array(fn(Int) -> Pos) = (fn(z: Int) => n) |> wrarr\n  let g = Array.get(xs, 0)\n  let i: Int = g(1)\n  i\n}\n`, 3],
    ["c971/b21a-pipe-lam-fn-ret-trap", `module B21aRet\nlevel L1\nrealm shared\nimport Core.Array\n${B21_HDR}fn mk(n: Int) -> fn(Int) -> Pos = (fn(z: Int) => n) |> wr\npub export fn main(n: Int) -> Int = {\n  let g = mk(n: n)\n  let i: Int = g(1)\n  i\n}\n`, 3],
    ["c971/b21a-pipe-lam-dom-narrow-trap", `module B21aDom\nlevel L1\nrealm shared\nimport Core.Array\n${B21_HDR}pub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let g: fn(Int) -> Q = (fn(z: Int) => q + q) |> wr\n  if g(1) > Q.max { 99 } else { 1 }\n}\n`, 6],
    ["c971/b21b-struct-arr-pos", `module B21bArr\nlevel L1\nrealm shared\nimport Core.Array\n${B21_HDR}pub struct R { v: Array(Pos) }\nfn id(x: a) -> a = x\npub export fn main(n: Int) -> Int = {\n  let r: R = id(x: R { v: [n] })\n  Array.len(r.v)\n}\n`, 3],
    ["c971/b21b-struct-tup-pos", `module B21bTup\nlevel L1\nrealm shared\nimport Core.Array\n${B21_HDR}pub struct R { v: (Pos, Int) }\nfn id(x: a) -> a = x\npub export fn main(n: Int) -> Int = {\n  let r: R = id(x: R { v: (n, 1) })\n  r.v.1\n}\n`, 3],
    ["c971/b21b-struct-rec-pos", `module B21bRec\nlevel L1\nrealm shared\nimport Core.Array\n${B21_HDR}pub struct R { v: { a: Pos } }\nfn id(x: a) -> a = x\npub export fn main(n: Int) -> Int = {\n  let r: R = id(x: R { v: { a: n } })\n  1\n}\n`, 3],
    ["c971/b21b-if-let-arr-pos", `module B21bIf\nlevel L1\nrealm shared\nimport Core.Array\n${B21_HDR}fn id(x: a) -> a = x\npub export fn main(n: Int) -> Int = {\n  let k: Int = id(x: if n > 0 { let t: Array(Pos) = [n]\n    Array.len(t) } else { 0 })\n  k\n}\n`, 3],
    ["c971/b21b-match-let-arr-pos", `module B21bMatch\nlevel L1\nrealm shared\nimport Core.Array\n${B21_HDR}fn id(x: a) -> a = x\npub export fn main(n: Int) -> Int = {\n  let k: Int = id(x: match n { _ => { let t: Array(Pos) = [n]\n    Array.len(t) }, })\n  k\n}\n`, 3],
  ];
  for (const [id, src, arg] of B21_CASES) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section AV: #977 Neon C75 Review (Array.try_map, Cross-Mod Domain, Chain)
  // =========================================================================
  const C977_TM = `pub error E = | Bad\nfn boom(x: Int) -> Int fails E = { if x == 0 { fail Bad } else { x + 1 } }\n`;
  // Note: frozen Phase 0A `Core.Array` omits `try_map`, so assert native `taut_interp` + `taut_js` directly.
  const assertTryMap2Way = async (b: string, id: string, src: string, arg: number, want: number) => {
    const ev = runTautc(b, ["__diff-eval", "--stdin", "--fn", `${id}.main`, "--args", JSON.stringify([oracleToTagged(vInt(arg))])], src);
    assert(ev.signal === null && ev.status === 0, `[${id}] __diff-eval crashed: ${(ev.stderr || ev.stdout).slice(0, 200)}`);
    const evOut = JSON.parse(ev.stdout.trim()) as { status: string; value?: { v?: string | number } };
    assertEq(evOut.status, "ok", `[${id}] taut_interp status`);
    assertEq(Number(evOut.value?.v), want, `[${id}] taut_interp value`);
    const built = await buildStdin(b, src, false);
    const r = built.mod.main(arg);
    assertEq(r.ok, true, `[${id}] taut_js ok`);
    assertEq(r.value, want, `[${id}] taut_js value`);
  };
  add("c977/try-map-direct-no-q-fail", (b) =>
    assertTryMap2Way(b, "C977Tm1", `module C977Tm1\nlevel L1\nrealm shared\nimport Core.Array\n${C977_TM}pub export fn main(n: Int) -> Int = try { let _ = Array.try_map([n, 1], boom)\n  7 } catch { Bad => 42 }\n`, 0, 42),
  );
  add("c977/try-map-pipe-no-q-fail", (b) =>
    assertTryMap2Way(b, "C977Tm2", `module C977Tm2\nlevel L1\nrealm shared\nimport Core.Array\n${C977_TM}pub export fn main(n: Int) -> Int = try { let _ = [n, 1] |> Array.try_map(boom)\n  7 } catch { Bad => 42 }\n`, 0, 42),
  );
  add("c977/try-map-pipe-q-fail", (b) =>
    assertTryMap2Way(b, "C977Tm3", `module C977Tm3\nlevel L1\nrealm shared\nimport Core.Array\n${C977_TM}pub export fn main(n: Int) -> Int = try { let xs = [n, 1] |> Array.try_map(boom)?\n  Array.len(xs) } catch { Bad => 42 }\n`, 0, 42),
  );
  add("c977/try-map-pipe-q-ok", (b) =>
    assertTryMap2Way(b, "C977Tm4", `module C977Tm4\nlevel L1\nrealm shared\nimport Core.Array\n${C977_TM}pub export fn main(n: Int) -> Int = try { let xs = [n, 1] |> Array.try_map(boom)?\n  Array.len(xs) } catch { Bad => 42 }\n`, 5, 2),
  );
  add("c977/chain-outer-try-ok", (b) =>
    run3WayCase(b, "c977/chain-ok", `module C977Chain\nlevel L1\nrealm shared\n${C977_TM}fn inc(x: Int) -> Int = x + 1\npub export fn main(n: Int) -> Int = try { (n |> inc |> boom)? } catch { Bad => 42 }\n`, "main", [vInt(-1)], { isExport: true }),
  );
  add("c977/cbound-dec-and-neg-int", (b) =>
    run3WayCase(b, "c977/cbound-dec", `module C977Dec\nlevel L1\nrealm shared\npub domain Usd = Decimal53(2) in 0.00d..=100.00d\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Usd = { let y: Usd = id(v: 999.00d)\n  y }\n`, "main", [vInt(0)], { isExport: true }),
  );
  add("c977/cbound-neg-int-tuple", (b) =>
    run3WayCase(b, "c977/cbound-neg", `module C977Neg\nlevel L1\nrealm shared\npub opaque type B = Int\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = { let x: B = n\n  let y: (B, D) = id(v: (x, 0 - 5))\n  1 }\n`, "main", [vInt(1)], { isExport: true }),
  );
  add("c977/cross-mod-libdom-from-int-and-max", async (b) => {
    const proj = makeTempDir("c977-libdom-");
    mkdirSync(join(proj, "src"), { recursive: true });
    writeFileSync(join(proj, "taut.toml"), `[package]\nname = "libdom"\nversion = "0.1.0"\n`);
    writeFileSync(join(proj, "src/LibDom.tt"), `module LibDom\nlevel L1\nrealm shared\npub domain Q = Int in 0..=10\n`);
    writeFileSync(
      join(proj, "src/Main.tt"),
      `module Main\nlevel L1\nrealm shared\nimport LibDom\npub export fn d_dir(n: Int) -> LibDom.Q = LibDom.Q.from_int(n)\npub export fn d_pcall(n: Int) -> LibDom.Q = n |> LibDom.Q.from_int()\npub export fn d_pbare(n: Int) -> LibDom.Q = n |> LibDom.Q.from_int\npub export fn d_max(n: Int) -> Int = if (n |> LibDom.Q.from_int) <= LibDom.Q.max && LibDom.Q.min == 0 && LibDom.Q.zero == 0 { 1 } else { 0 }\n`,
    );
    const outDir = join(proj, "out");
    const br = runTautc(b, ["build", "--js", "--out", outDir, proj]);
    assert(br.signal === null && br.status === 0, `c977/libdom build failed: ${(br.stderr || br.stdout).slice(0, 300)}`);
    const m = (await import(`${pathToFileURL(join(outDir, "Main.mjs")).href}?v=${Date.now()}-${seq++}`)) as Record<
      string,
      (n: number) => { ok: boolean; value?: number }
    >;
    assertEq(m.d_dir!(5).value, 5, "d_dir(5) == 5");
    assertEq(m.d_pcall!(5).value, 5, "d_pcall(5) == 5");
    assertEq(m.d_pbare!(5).value, 5, "d_pbare(5) == 5");
    assertEq(m.d_max!(5).value, 1, "d_max(5) == 1");
    let trapped = "";
    try {
      m.d_pbare!(99);
    } catch (err) {
      trapped = (err as { kind?: string }).kind ?? "";
    }
    assertEq(trapped, "DomainBoundViolation", "d_pbare(99) must trap DomainBoundViolation");
  });

  // =========================================================================
  // Section AW: #992 Commit 77 (Astra C76 #988 + Opus B22a & B22b)
  // =========================================================================
  const B22A_HDR = `pub domain Q = Int in 0..=10\npub struct P(a) { v: a, u: a }\npub type PR(a) = | MkR { v: a, u: a }\npub type PT(a) = | MkT(a, a)\n`;
  const C992_3WAY: Array<[string, string, number]> = [
    ["c992/b22a-struct-v-first-ok", `module B22aSv\nlevel L1\nrealm shared\nimport Core.Array\n${B22A_HDR}pub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let p = P { v: q, u: q + 1 }\n  if p.u > Q.max { 99 } else { 1 }\n}\n`, 4],
    ["c992/b22a-struct-u-first-ok", `module B22aSu\nlevel L1\nrealm shared\nimport Core.Array\n${B22A_HDR}pub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let p = P { v: q + 1, u: q }\n  if p.v > Q.max { 99 } else { 1 }\n}\n`, 4],
    ["c992/b22a-struct-mixed-arr-trap", `module B22aSArr\nlevel L1\nrealm shared\nimport Core.Array\n${B22A_HDR}pub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let xs = [P { v: q + q, u: q + q }, P { v: q, u: q + q }]\n  Array.len(xs)\n}\n`, 6],
    ["c992/b22a-struct-mixed-struct0-trap", `module B22aMS0\nlevel L1\nrealm shared\nimport Core.Array\n${B22A_HDR}pub struct Outer(a) { x: a, y: a }\npub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let o = Outer { x: (q, q + q), y: (q + q, q) }\n  let xs = [Outer { x: (q + q, q + q), y: (q + q, q + q) }, o]\n  Array.len(xs)\n}\n`, 6],
    ["c992/b22a-adt-rec-mixed-trap", `module B22aRec\nlevel L1\nrealm shared\nimport Core.Array\n${B22A_HDR}pub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let xs = [MkR { v: q + q, u: q + q }, MkR { v: q, u: q + q }]\n  Array.len(xs)\n}\n`, 6],
    ["c992/b22a-adt-tuple-mixed-trap", `module B22aTup\nlevel L1\nrealm shared\nimport Core.Array\n${B22A_HDR}pub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let xs = [MkT(q + q, q + q), MkT(q, q + q)]\n  Array.len(xs)\n}\n`, 6],
    ["c992/b22a-partial-subst-struct-ok", `module B22aPsS\nlevel L1\nrealm shared\nimport Core.Array\n${B22A_HDR}pub struct C(a, b) { first: a, pair: (a, b) }\npub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let xs = [C { first: q + 1, pair: (q + 1, "a") }, C { first: q, pair: (q + 1, "b") }]\n  Array.len(xs)\n}\n`, 3],
    ["c992/b22a-partial-subst-struct-trap", `module B22aPsST\nlevel L1\nrealm shared\nimport Core.Array\n${B22A_HDR}pub struct C(a, b) { first: a, pair: (a, b) }\npub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let xs = [C { first: q + q, pair: (q + q, "a") }, C { first: q, pair: (q + q, "b") }]\n  Array.len(xs)\n}\n`, 6],
    ["c992/b22a-partial-subst-adt-rec-trap", `module B22aPsRT\nlevel L1\nrealm shared\nimport Core.Array\n${B22A_HDR}pub type CR(a, b) = | MkCR { first: a, pair: (a, b) }\npub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let xs = [MkCR { first: q + q, pair: (q + q, "a") }, MkCR { first: q, pair: (q + q, "b") }]\n  Array.len(xs)\n}\n`, 6],
    ["c992/b22a-partial-subst-adt-tuple-trap", `module B22aPsTT\nlevel L1\nrealm shared\nimport Core.Array\n${B22A_HDR}pub type CT(a, b) = | MkCT(a, (a, b))\npub export fn main(n: Int) -> Int = {\n  let q = Q.from_int(n)\n  let xs = [MkCT(q + q, (q + q, "a")), MkCT(q, (q + q, "b"))]\n  Array.len(xs)\n}\n`, 6],
    ["c992/neg-int32-domain-from-int", `module NegI32Dom\nlevel L1\nrealm shared\npub domain J = Int32 in -2147483648..=10\npub export fn main(n: Int) -> Int = {\n  let j1 = J.from_int(-2147483648)\n  let j2 = -2147483648 |> J.from_int\n  let j3 = J.from_int(-5)\n  let j4 = -5 |> J.from_int\n  let z: J = 0\n  if j1 < 0 && j2 < z && j3 < 0 && j4 < z { 1 } else { 2 }\n}\n`, 0],
    ["c992/neg-bigint-decbig-domain-from", `module NegBigDBDom\nlevel L1\nrealm shared\npub domain B = BigInt in -100..=100\npub domain DB = DecimalBig(2) in -100.00d..=100.00d\npub export fn main(n: Int) -> Int = {\n  let b1 = B.from_int(-5)\n  let b2 = -5 |> B.from_int\n  let d1 = DB.from_decimal(-5.00d)\n  let d2 = -5.00d |> DB.from_decimal\n  if b1 == b2 && d1 == d2 { 1 } else { 2 }\n}\n`, 0],
    ["c992/b22b-neg-bigint-let-match", `module B22bMatch\nlevel L1\nrealm shared\npub export fn main(n: Int) -> Int = {\n  let i: BigInt = -5\n  match i { -5 => 1, _ => 2, }\n}\n`, 0],
    ["c992/b22b-neg-huge-bigint", `module B22bHuge\nlevel L1\nrealm shared\npub export fn main(n: Int) -> BigInt = -99999999999999999999\n`, 0],
    ["c992/b22b-neg-bigint-domain-opaque", `module B22bOBig\nlevel L1\nrealm shared\npub domain B = BigInt in -100..=100\npub opaque type OB = B\npub export fn main(n: Int) -> B = {\n  let v: OB = -5\n  let b: B = v\n  b\n}\n`, 0],
    ["c992/b22b-neg-decimal-big", `module B22bDecBig\nlevel L1\nrealm shared\npub export fn main(n: Int) -> DecimalBig(2) = -5.00d\n`, 0],
    ["c992/b22b-int32-min-control", `module B22bI32Min\nlevel L1\nrealm shared\npub export fn main(n: Int) -> Int32 = -2147483648\n`, 0],
    ["c992/c988-piped-bigint-lit", `module C988PBig\nlevel L1\nrealm shared\npub domain B = BigInt in -100..=100\npub export fn main(n: Int) -> B = 5 |> B.from_int\n`, 0],
    ["c992/c988-piped-int32-lit", `module C988PI32\nlevel L1\nrealm shared\npub domain I = Int32 in 0..=100\npub export fn main(n: Int) -> I = 5 |> I.from_int\n`, 0],
    ["c992/c988-piped-decbig-lit", `module C988PDB\nlevel L1\nrealm shared\npub domain DB = DecimalBig(2) in 0.00d..=100.00d\npub export fn main(n: Int) -> DB = 1.00d |> DB.from_decimal\n`, 0],
  ];
  for (const [id, src, arg] of C992_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }
  add("c992/b22b-neg-bigint-export-typeof-bigint", async (b) => {
    const src = `module B22bExp\nlevel L1\nrealm shared\npub export fn main() -> BigInt = -5\n`;
    const built = await buildStdin(b, src, false);
    const res = built.mod.main();
    assertEq(res.ok, true, "B22bExp.main() must return ok");
    assertEq(typeof res.value, "bigint", "B22bExp.main() must return JS bigint (not number)");
    assertEq(res.value, -5n, "B22bExp.main() must return -5n");
  });
  add("c992/c988-tm300-inline-try-map-fail", (b) =>
    assertTryMap2Way(
      b,
      "C988Tm300",
      `module C988Tm300\nlevel L1\nrealm shared\nimport Core.Array\npub error E = | Bad\npub export fn main(n: Int) -> Int = try {\n  let _ = Array.try_map([n, 1], fn(x: Int) => if x == 0 { fail Bad } else { x + 1 })\n  7\n} catch { Bad => 42 }\n`,
      0,
      42,
    ),
  );
  add("c992/c988-tm300-pipe-inline-try-map-fail", (b) =>
    assertTryMap2Way(
      b,
      "C988Tm300P",
      `module C988Tm300P\nlevel L1\nrealm shared\nimport Core.Array\npub error E = | Bad\npub export fn main(n: Int) -> Int = try {\n  let _ = [n, 1] |> Array.try_map(fn(x: Int) => if x == 0 { fail Bad } else { x + 1 })\n  7\n} catch { Bad => 42 }\n`,
      0,
      42,
    ),
  );

  // =========================================================================
  // Section AX: #1010 Neon C76 Finding #5 (Paren Callee Self-Tail TCO)
  // =========================================================================
  const C1010_CASES: Array<[string, string]> = [
    ["c1010/tail-paren-callee-try-50k", `module C1010PT\nlevel L1\nrealm shared\npub error E = | Bad\nfn down(i: Int) -> Int fails E = if i == 0 { 7 } else { ((down)(i - 1))? }\npub export fn wrap(n: Int) -> Int = try { down(i: n)? } catch { Bad => 42 }\n`],
    ["c1010/tail-multi-paren-callee-try-50k", `module C1010MPT\nlevel L1\nrealm shared\npub error E = | Bad\nfn down(i: Int) -> Int fails E = if i == 0 { 7 } else { (((down))(i - 1))? }\npub export fn wrap(n: Int) -> Int = try { down(i: n)? } catch { Bad => 42 }\n`],
    ["c1010/tail-paren-callee-infallible-50k", `module C1010PI\nlevel L1\nrealm shared\nfn down(i: Int) -> Int = if i == 0 { 7 } else { (down)(i - 1) }\npub export fn wrap(n: Int) -> Int = down(i: n)\n`],
  ];
  for (const [id, src] of C1010_CASES) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, async (b) => {
        const built = await buildStdin(b, src, specs);
        const res = built.mod.wrap(50_000);
        assertEq(res.ok, true, `${id}-${tag}(50000) must return ok`);
        assertEq(res.value, 7, `${id}-${tag}(50000) must return 7 without stack overflow`);
      });
    }
  }

  // =========================================================================
  // Section AY: #1012 Neon C76 #2, #3, #4 (3-way JS Parity Probes)
  // =========================================================================
  const N2_HDR = `pub domain Q = Int in 0..=10\npub opaque type Pos = Int\n  invariant self > 3\nfn id(x: a) -> a = x\nfn id2(x: a, y: Int) -> a = x\nfn pick(x: a, y: a) -> a = x\nfn ap_div0(f: fn(Int) -> a) -> a = { let r = f(1)\n  let _ = 1 / 0\n  r }\npub struct Box(a) { v: a }\nfn ap_s(f: fn(Int) -> a) -> Box(a) = { let r = f(1)\n  let _ = 1 / 0\n  Box { v: r } }\nfn ap_pos(f: fn(Int) -> a) -> a = f(1)\n`;
  const C1012_3WAY: Array<[string, string, number]> = [
    ["c1012/n2-id-esc-q-trap", `module N2IdEsc\nlevel L1\nrealm shared\n${N2_HDR}pub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let g: fn(Int) -> Q = (fn(z: Int) => q + q) |> id\n  if g(1) > Q.max { 99 } else { 1 } }\n`, 6],
    ["c1012/n2-id2-esc-q-trap", `module N2Id2Esc\nlevel L1\nrealm shared\n${N2_HDR}pub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let g: fn(Int) -> Q = (fn(z: Int) => q + q) |> id2(y: 1)\n  if g(1) > Q.max { 99 } else { 1 } }\n`, 6],
    ["c1012/n2-pick-esc-q-trap", `module N2PickEsc\nlevel L1\nrealm shared\n${N2_HDR}pub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let g: fn(Int) -> Q = (fn(z: Int) => q + q) |> pick(y: fn(z: Int) => q)\n  if g(1) > Q.max { 99 } else { 1 } }\n`, 6],
    ["c1012/n2-ap-div0-q-tup", `module N2ApDivQ\nlevel L1\nrealm shared\n${N2_HDR}pub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let v: (Q, Int) = (fn(z: Int) => (q + q, 1)) |> ap_div0\n  v.1 }\n`, 6],
    ["c1012/n2-ap-div0-pos", `module N2ApDivPos\nlevel L1\nrealm shared\n${N2_HDR}pub export fn main(n: Int) -> Int = { let v: Pos = (fn(z: Int) => n) |> ap_div0\n  1 }\n`, 3],
    ["c1012/n2-ap-s-div0-q", `module N2ApSDivQ\nlevel L1\nrealm shared\n${N2_HDR}pub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let s: Box(Q) = (fn(z: Int) => q + q) |> ap_s\n  1 }\n`, 6],
    ["c1012/n2-ap-pos-inv-trap", `module N2ApPos\nlevel L1\nrealm shared\n${N2_HDR}pub export fn main(n: Int) -> Int = { let v: Pos = (fn(z: Int) => n) |> ap_pos\n  let i: Int = v\n  i }\n`, 3],
    ["c1012/n41-try-dom-hint-ok", `module N41TryDomOk\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub error E = | Bad\nfn boom(x: Int) -> Int fails E = { if x == 0 { fail Bad } else { x } }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = { let y: D = id(v: try { let _ = boom(x: n)?\n    11 } catch { Bad => 1 })\n  if y > D.max { 99 } else { 1 } }\n`, 0],
    ["c1012/n41-try-dom-hint-trap", `module N41TryDom\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub error E = | Bad\nfn boom(x: Int) -> Int fails E = { if x == 0 { fail Bad } else { x } }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = { let y: D = id(v: try { let _ = boom(x: n)?\n    11 } catch { Bad => 1 })\n  if y > D.max { 99 } else { 1 } }\n`, 5],
    ["c1012/n42-tuple-div0-before-narrow", `module N42TupDiv\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = { let y: (D, Int) = id(v: (11, 1 / (n - n)))\n  y.1 }\n`, 5],
    ["c1012/n42-array-div0-before-narrow", `module N42ArrDiv\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = { let y: Array(D) = id(v: [11, D.from_int(1 / (n - n))])\n  Array.len(y) }\n`, 5],
    ["c1012/n42-record-div0-before-narrow", `module N42RecDiv\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = { let y: { a: D, b: Int } = id(v: { a: 11, b: 1 / (n - n) })\n  y.b }\n`, 5],
    ["c1012/n42-tuple-oob-trap", `module N42TupOob\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = { let y: (D, Int) = id(v: (11, 1))\n  y.1 }\n`, 5],
    ["c1012/n43-non-gen-struct-hint-trap", `module N43Struct\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct R { v: Array(D) }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = { let y: R = id(v: R { v: [11] })\n  Array.len(y.v) }\n`, 5],
  ];
  for (const [id, src, arg] of C1012_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }
  add("c1012/n3-try-map-dir-lam-q-fail", (b) =>
    assertTryMap2Way(b, "N3TmDir", `module N3TmDir\nlevel L1\nrealm shared\nimport Core.Array\npub error E = | Bad\npub export fn main(n: Int) -> Int = try { let xs = Array.try_map([n, 1], fn(x: Int) => if x == 0 { fail Bad } else { x + 1 })?\n  Array.len(xs) } catch { Bad => 42 }\n`, 0, 42),
  );
  add("c1012/n3-try-map-dir-lam-q-ok", (b) =>
    assertTryMap2Way(b, "N3TmDirOk", `module N3TmDirOk\nlevel L1\nrealm shared\nimport Core.Array\npub error E = | Bad\npub export fn main(n: Int) -> Int = try { let xs = Array.try_map([n, 1], fn(x: Int) => if x == 0 { fail Bad } else { x + 1 })?\n  Array.len(xs) } catch { Bad => 42 }\n`, 5, 2),
  );
  add("c1012/n3-try-map-pipe-lam-q-fail", (b) =>
    assertTryMap2Way(b, "N3TmPipe", `module N3TmPipe\nlevel L1\nrealm shared\nimport Core.Array\npub error E = | Bad\npub error E2 = | Other\nfn boom(x: Int) -> Int fails E = { if x == 0 { fail Bad } else { x + 1 } }\npub export fn main(n: Int) -> Int = try { let xs = [n, 1] |> Array.try_map(fn(x: Int) => boom(x: x)?)?\n  Array.len(xs) } catch { Bad => 42 }\n`, 0, 42),
  );
  add("c1012/n3-try-map-pipe-lam-q-ok", (b) =>
    assertTryMap2Way(b, "N3TmPipeOk", `module N3TmPipeOk\nlevel L1\nrealm shared\nimport Core.Array\npub error E = | Bad\nfn boom(x: Int) -> Int fails E = { if x == 0 { fail Bad } else { x + 1 } }\npub export fn main(n: Int) -> Int = try { let xs = [n, 1] |> Array.try_map(fn(x: Int) => boom(x: x)?)?\n  Array.len(xs) } catch { Bad => 42 }\n`, 5, 2),
  );

  // =========================================================================
  // Section AZ: #1023 Generic-arg compound eval order + Astra #5 closure ret
  // =========================================================================
  const C1023_HDR = `level L1\nrealm shared\nimport Core.Array\npub domain D = Int in 1..=10\npub opaque type B = Int\n  invariant self >= 0\nfn id(v: a) -> a = v\n`;
  const C1023_3WAY: Array<[string, string, number]> = [
    ["c1023/n42-tuple-opaque-b-div0", `module Z01\n${C1023_HDR}pub export fn main(n: Int) -> Int = { let b: B = 1\n  let y: (D, B, Int) = id(v: (11, b, 1 / (n - n)))\n  y.2 }\n`, 5],
    ["c1023/nested-tup-arr-div0", `module Z02\n${C1023_HDR}pub export fn main(n: Int) -> Int = { let q: D = D.from_int(6)\n  let y: (Array(D), Int) = id(v: ([q + q], 1 / (n - n)))\n  y.1 }\n`, 5],
    ["c1023/nested-tup-rec-div0", `module Z03\n${C1023_HDR}pub export fn main(n: Int) -> Int = { let q: D = D.from_int(6)\n  let y: ({ x: D }, Int) = id(v: ({ x: q + q }, 1 / (n - n)))\n  y.1 }\n`, 5],
    ["c1023/nested-tup-tup-div0", `module Z04\n${C1023_HDR}pub export fn main(n: Int) -> Int = { let q: D = D.from_int(6)\n  let y: ((D, Int), Int) = id(v: ((q + q, 1), 1 / (n - n)))\n  y.1 }\n`, 5],
    ["c1023/nested-rec-spread-div0", `module Z05\n${C1023_HDR}pub export fn main(n: Int) -> Int = { let q: D = D.from_int(6)\n  let base: { a: D, b: Int } = { a: q, b: 1 }\n  let y: ({ a: D, b: Int }, Int) = id(v: ({ ..base, a: q + q, b: 1 }, 1 / (n - n)))\n  y.1 }\n`, 5],
    ["c1023/gen-two-args-tup-div0", `module Z06\n${C1023_HDR}fn fst2(x: a, y: b) -> b = y\npub export fn main(n: Int) -> Int = { let q: D = D.from_int(6)\n  fst2(x: (q + q, 1 / (n - n)), y: 2) }\n`, 5],
    ["c1023/gen-two-args-tup-then-div0", `module Z07\n${C1023_HDR}fn fst2(x: a, y: b) -> a = x\npub export fn main(n: Int) -> Int = { let q: D = D.from_int(6)\n  let r: (D, Int) = fst2(x: (q + q, 1), y: 1 / (n - n))\n  r.1 }\n`, 5],
    ["c1023/gen-struct-r-tup-div0", `module Z08\n${C1023_HDR}pub struct R { v: (D, Int) }\npub export fn main(n: Int) -> Int = { let y: R = id(v: R { v: (11, 1 / (n - n)) })\n  1 }\n`, 5],
    ["c1023/gen-tup-try-ok", `module Z09\n${C1023_HDR}pub error E = | Bad\nfn boom(n: Int) -> Int fails E = { if n == 0 { fail Bad } else { n } }\npub export fn main(n: Int) -> Int = try { let t: (D, Int) = id(v: (11, boom(n: n)?))\n  t.1 } catch { Bad => 99 }\n`, 0],
    ["c1023/gen-tup-try-trap", `module Z10\n${C1023_HDR}pub error E = | Bad\nfn boom(n: Int) -> Int fails E = { if n == 0 { fail Bad } else { n } }\npub export fn main(n: Int) -> Int = try { let t: (D, Int) = id(v: (11, boom(n: n)?))\n  t.1 } catch { Bad => 99 }\n`, 5],
    ["c1023/a5-id-call-alias-d", `module Z11\n${C1023_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let g: fn(Int) -> D = (fn(z: Int) => q + q) |> id\n  let h = g\n  if h(1) > D.max { 99 } else { 1 } }\n`, 6],
    ["c1023/a5-wrap-fst-call-d", `module Z12\n${C1023_HDR}fn wr(f: a) -> (a, Int) = (f, 7)\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let t: (fn(Int) -> D, Int) = (fn(z: Int) => q + q) |> wr\n  let g = t.0\n  if g(1) > D.max { 99 } else { 1 } }\n`, 6],
    ["c1023/a5-id-ignore-d", `module Z13\n${C1023_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let g: fn(Int) -> D = (fn(z: Int) => q + q) |> id\n  7 }\n`, 6],
    ["c1023/a5-id-ignore-pos", `module Z14\n${C1023_HDR}pub export fn main(n: Int) -> Int = { let g: fn(Int) -> B = (fn(z: Int) => n) |> id\n  7 }\n`, -1],
    ["c1023/a5-wrap-unused-d", `module Z15\n${C1023_HDR}fn wr(f: a) -> (a, Int) = (f, 7)\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let t: (fn(Int) -> D, Int) = (fn(z: Int) => q + q) |> wr\n  t.1 }\n`, 6],
    ["c1023/a5-pipe-call-d", `module Z16\n${C1023_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let g: fn(Int) -> D = (fn(z: Int) => q + q) |> id\n  let r: D = 1 |> g\n  if r > D.max { 99 } else { 1 } }\n`, 6],
    ["c1023/a5-ap-discard-d", `module Z17\n${C1023_HDR}fn ap(g: fn(Int) -> a, x: a) -> fn(Int) -> a = { let _ = g(0)\n  fn(j: Int) => x }\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let a: fn(Int) -> D = (fn(i: Int) => q + q) |> ap(x: q)\n  if a(0) > D.max { 99 } else { 5 } }\n`, 6],
    ["c1023/a5-ap-discard-pos", `module Z18\n${C1023_HDR}pub opaque type Pos = Int\n  invariant self > 3\nfn ap(g: fn(Int) -> a, x: a) -> fn(Int) -> a = { let _ = g(0)\n  fn(j: Int) => x }\npub export fn main(n: Int) -> Int = { let p: Pos = 5\n  let a: fn(Int) -> Pos = (fn(i: Int) => n) |> ap(x: p)\n  let r: Int = a(0)\n  r }\n`, 3],
    ["c1023/a5-ap-tuple-unrelated-fn", `module Z19\n${C1023_HDR}fn ap_tup(g: fn(Int) -> a, x: a) -> (fn(Int) -> a, fn(Int) -> Int) = { let _ = g(0)\n  (fn(j: Int) => x, fn(k: Int) => k + 5) }\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let t: (fn(Int) -> D, fn(Int) -> Int) = (fn(i: Int) => q + q) |> ap_tup(x: q)\n  let f = t.1\n  f(0) }\n`, 6],
    ["c1023/a7-pipe-b-block-if-match", `module Z20\nlevel L1\nrealm shared\npub domain B = BigInt in -100..=100\npub export fn main(n: Int) -> Int = { let a = { 5 } |> B.from_int\n  let b = (if n == 5 { 5 } else { -5 }) |> B.from_int\n  let c = match n { 5 => 5, _ => -5, } |> B.from_int\n  if a == 5 && b == 5 && c == 5 { 1 } else { 2 } }\n`, 5],
    ["c1023/a7-pipe-b-else-branch", `module Z21\nlevel L1\nrealm shared\npub domain B = BigInt in -100..=100\npub export fn main(n: Int) -> Int = { let b = (if n == 5 { 5 } else { -5 }) |> B.from_int\n  let c = match n { 5 => 5, _ => -5, } |> B.from_int\n  if b == -5 && c == -5 { 7 } else { 2 } }\n`, 1],
    ["c1023/a7-pipe-i32-block-if-match", `module Z22\nlevel L1\nrealm shared\npub domain I32 = Int32 in -100..=100\npub export fn main(n: Int) -> Int = { let a = { 5 } |> I32.from_int\n  let b = (if n == 5 { 5 } else { -5 }) |> I32.from_int\n  let c = match n { 5 => 5, _ => -5, } |> I32.from_int\n  if a == 5 && b == -5 && c == -5 { 3 } else { 4 } }\n`, 1],
    ["c1023/a7-pipe-decbig-block-if-match", `module Z23\nlevel L1\nrealm shared\npub domain DB = DecimalBig(2) in -100.00d..=100.00d\npub export fn main(n: Int) -> Int = { let a = { 1.00d } |> DB.from_decimal\n  let b = (if n == 5 { 1.00d } else { -1.00d }) |> DB.from_decimal\n  let c = match n { 5 => 1.00d, _ => -1.00d, } |> DB.from_decimal\n  if a == 1.00d && b == -1.00d && c == -1.00d { 9 } else { 0 } }\n`, 1],
    ["c1023/a8-generic-opaque-lits", `module Z24\nlevel L1\nrealm shared\npub opaque type X(a) = a\npub export fn main(n: Int) -> Int = { let x1: X(BigInt) = -5\n  let x2: X(BigInt) = 5\n  let x3: X(Int32) = -5\n  let x4: X(DecimalBig(2)) = -1.00d\n  let i1: BigInt = x1\n  let i2: BigInt = x2\n  let i3: Int32 = x3\n  let d4: DecimalBig(2) = x4\n  if i1 == -5 && i2 == 5 && i3 == -5 && d4 == -1.00d { 42 } else { 0 } }\n`, 5],
  ];
  for (const [id, src, arg] of C1023_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section BA: #1045 Opus B23a/B23b/B23c + Neon #1-#4 (3-way JS Parity)
  // =========================================================================
  const B23A_HDR = `level L1\nrealm shared\nimport Core.Array\npub domain Q = Int in 0..=10\npub opaque type Op(a) = (a, Int)\nfn hd(p: (a, Int)) -> (a, Int) = p\nfn hd2(p: (a, Int), k: Int) -> (a, Int) = p\nfn two(p: (a, Int), r: (a, Int)) -> (a, Int) = r\nfn pick(x: Array(a), y: Array(a)) -> Array(a) = x\n`;
  const C1045_3WAY: Array<[string, string, number]> = [
    ["c1045/b23a-hd-op-q-trap", `module BA01\n${B23A_HDR}pub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let v: Op(Q) = hd(p: (q + q, 1))\n  let t: (Q, Int) = v\n  t.1 }\n`, 6],
    ["c1045/b23a-hd2-div0-order", `module BA02\n${B23A_HDR}pub export fn main(n: Int) -> Int = { let v: (Q, Int) = hd2(p: (12, 1), k: 1 / (n - n))\n  v.1 }\n`, 5],
    ["c1045/b23a-two-second-oob", `module BA03\n${B23A_HDR}pub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let v: (Q, Int) = two(p: (3, 1), r: (q + q, 1))\n  v.1 }\n`, 6],
    ["c1045/b23a-pick-arr-oob", `module BA04\n${B23A_HDR}pub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let v: Array(Q) = pick(x: [q], y: [11])\n  Array.len(v) }\n`, 6],
    ["c1045/b23b-i32-neg-ops", `module BA05\nlevel L1\nrealm shared\npub export fn main(n: Int) -> Int = { let i: Int32 = -5\n  let j: Int32 = 7\n  let eq = i == -5\n  let ne = j != -5\n  let lt = -5 < j\n  let s = j + -5\n  if eq && ne && lt && s == 2 { 1 } else { 2 } }\n`, 0],
    ["c1045/b23c-wrap32-neg-min", `module BA06\nlevel L1\nrealm shared\npub export fn main(n: Int) -> Int = { let w: WrapInt32 = -2147483648\n  let v = -w\n  if v == w { 1 } else { 2 } }\n`, 0],
    ["c1045/b23c-wrap32-requires-min", `module BA07\nlevel L1\nrealm shared\nfn chk(i: WrapInt32) -> Int\n  requires i > -2147483648\n= 1\npub export fn main(n: Int) -> Int = { let w: WrapInt32 = 0\n  chk(i: w) }\n`, 0],
    ["c1045/n1-s2-unrel-fn-div0", `module BA08\nlevel L1\nrealm shared\npub domain Q = Int in 0..=10\npub struct S2(a) { val: a, dummy: fn(Int) -> Int }\nfn ap_div0(f: fn(Int) -> a) -> a = { let r = f(1)\n  let _ = 1 / 0\n  r }\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let s: S2(Q) = (fn(i: Int) => S2 { val: q + q, dummy: fn(k: Int) => k }) |> ap_div0\n  1 }\n`, 6],
    ["c1045/n2-id-pair-ctor-oob", `module BA09\nlevel L1\nrealm shared\npub domain Q = Int in 0..=10\npub struct Pair(a) { x: a, y: a }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let p: Pair(Q) = id(v: Pair { x: q, y: 11 })\n  1 }\n`, 6],
    ["c1045/n2-id-mkr-ctor-oob", `module BA10\nlevel L1\nrealm shared\npub domain Q = Int in 0..=10\npub type PR(a) = | MkR { x: a, y: a }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let p: PR(Q) = id(v: MkR { x: q, y: 11 })\n  1 }\n`, 6],
    ["c1045/n2-id-mkt-ctor-oob", `module BA11\nlevel L1\nrealm shared\npub domain Q = Int in 0..=10\npub type PT(a) = | MkT(a, a)\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let p: PT(Q) = id(v: MkT(q, 11))\n  1 }\n`, 6],
    ["c1045/n2-id-pair-arr-oob", `module BA12\nlevel L1\nrealm shared\nimport Core.Array\npub domain Q = Int in 0..=10\npub struct Pair(a) { x: a, y: a }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let p: Pair(Array(Q)) = id(v: Pair { x: [q], y: [11] })\n  Array.len(p.x) }\n`, 6],
    ["c1045/n32-arr-join-fn-field-qtilde", `module BA13\nlevel L1\nrealm shared\nimport Core.Array\npub domain Q = Int in 0..=10\npub struct S(a) { x: a, f: fn(Int) -> a }\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let base = S { x: q + q, f: fn(i: Int) => q + q }\n  let xs = [base, S { x: q, f: fn(i: Int) => q + q }]\n  let s = Array.get(xs, 1)\n  let g = s.f\n  if g(1) > Q.max { 99 } else { 1 } }\n`, 6],
    ["c1045/n42-opaque-float-lits", `module BA14\nlevel L1\nrealm shared\npub opaque type OF = FiniteFloat\npub opaque type OG(a) = a\npub export fn main(n: Int) -> (FiniteFloat, FiniteFloat, FiniteFloat) = { let a: OF = 1.5\n  let b: OF = -1.5\n  let c: OG(FiniteFloat) = 2.5\n  let fa: FiniteFloat = a\n  let fb: FiniteFloat = b\n  let fc: FiniteFloat = c\n  (fa, fb, fc) }\n`, 0],
  ];
  for (const [id, src, arg] of C1045_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section BB: #1054 Opus B24a/B24b + StructLit/RecordVariant trap order
  // =========================================================================
  const B24_HDR = `level L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\n`;
  const C1054_3WAY: Array<[string, string, number]> = [
    ["c1054/b24a-adt-tup-gen", `module BB01\n${B24_HDR}pub type A(a) = | AT(a)\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let z: A((D, Int)) = AT((q + q, 1 / (n - n)))\n  1 }\n`, 6],
    ["c1054/b24a-adt-tup-mono", `module BB02\n${B24_HDR}pub type A = | AT((D, Int))\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let z = AT((q + q, 1 / (n - n)))\n  1 }\n`, 6],
    ["c1054/b24a-adt-arr-gen", `module BB03\n${B24_HDR}pub type A(a) = | AT(a)\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let z: A(Array(D)) = AT([q + q, D.from_int(1 / (n - n))])\n  1 }\n`, 6],
    ["c1054/b24a-adt-rec-gen", `module BB04\n${B24_HDR}pub type A(a) = | AT(a)\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let z: A({ a: D, b: Int }) = AT({ a: q + q, b: 1 / (n - n) })\n  1 }\n`, 6],
    ["c1054/b24a-adt-recvar-mono", `module BB05\n${B24_HDR}pub type A = | AR { v: (D, Int) }\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let z = AR { v: (q + q, 1 / (n - n)) }\n  1 }\n`, 6],
    ["c1054/b24b-id-if-tup", `module BB06\n${B24_HDR}pub export fn main(n: Int) -> Int = { let y: (D, Int) = id(v: if n > 0 { (11, 1 / (n - n)) } else { (1, 1) })\n  y.1 }\n`, 5],
    ["c1054/b24b-id-if-rec", `module BB07\n${B24_HDR}pub export fn main(n: Int) -> Int = { let y: { a: D, b: Int } = id(v: if n > 0 { { a: 11, b: 1 / (n - n) } } else { { a: 1, b: 1 } })\n  y.b }\n`, 5],
    ["c1054/b24b-id-block-tup", `module BB08\n${B24_HDR}pub export fn main(n: Int) -> Int = { let y: (D, Int) = id(v: { let k = n - n\n    (11, 1 / k) })\n  y.1 }\n`, 5],
    ["c1054/b24b-id-match-tup", `module BB09\n${B24_HDR}pub export fn main(n: Int) -> Int = { let y: (D, Int) = id(v: match n { 5 => (11, 1 / (n - n)), _ => (1, 1), })\n  y.1 }\n`, 5],
    ["c1054/b24b-id-try-tup", `module BB10\n${B24_HDR}pub error E = | Bad\nfn okv(n: Int) -> Int fails E = { if n == 0 { fail Bad } else { n } }\npub export fn main(n: Int) -> Int = { let y: (D, Int) = id(v: try { let _ = okv(n: n)?\n    (11, 1 / (n - n)) } catch { Bad => (1, 1) })\n  y.1 }\n`, 5],
    ["c1054/b24b-direct-if-tup-oob", `module BB11\n${B24_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let y: (D, Int) = if n > 0 { (q + q, 1 / (n - n)) } else { (q, 1) }\n  y.1 }\n`, 6],
    ["c1054/struct-rc-mono-oob", `module BB12\n${B24_HDR}pub struct RC { v: (D, Int) }\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let y = RC { v: (q + q, 1 / (n - n)) }\n  1 }\n`, 6],
    ["c1054/struct-rc-mono-2f-oob", `module BB13\n${B24_HDR}pub struct RC2 { v: (D, Int), k: Int }\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let y = RC2 { v: (q + q, 1 / (n - n)), k: 2 }\n  1 }\n`, 6],
    ["c1054/struct-rg-gen-oob", `module BB14\n${B24_HDR}pub struct RG(a) { v: a }\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let y: RG((D, Int)) = RG { v: (q + q, 1 / (n - n)) }\n  1 }\n`, 6],
    ["c1054/struct-id-rc-div0", `module BB15\n${B24_HDR}pub struct RC { v: (D, Int) }\npub export fn main(n: Int) -> Int = { let y: RC = id(v: RC { v: (11, 1 / (n - n)) })\n  1 }\n`, 5],
    ["c1054/struct-id-r2-scalar-oob", `module BB16\n${B24_HDR}pub struct R2 { d: D, n: Int }\npub export fn main(n: Int) -> Int = { let y: R2 = id(v: R2 { d: 11, n: 1 / (n - n) })\n  1 }\n`, 5],
  ];
  for (const [id, src, arg] of C1054_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section BC: #1060 Astra C78 #1 (HOF callback ret), #3, #9 + g1 concrete
  // =========================================================================
  const A1_HDR = `level L1\nrealm shared\nimport Core.Array\npub domain D = Int in 1..=10\npub opaque type B = Int\n  invariant self > 0\nfn id(v: a) -> a = v\n`;
  const C1060_3WAY: Array<[string, string, number]> = [
    ["c1060/a1-map-dir-d", `module BC01\n${A1_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let g: fn(Int) -> D = (fn(i: Int) => q + q) |> id\n  Array.len(Array.map([n], g)) }\n`, 6],
    ["c1060/a1-map-pipe-d", `module BC02\n${A1_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let g: fn(Int) -> D = (fn(i: Int) => q + q) |> id\n  Array.len([n] |> Array.map(g)) }\n`, 6],
    ["c1060/a1-map-dir-b", `module BC03\n${A1_HDR}pub export fn main(n: Int) -> Int = { let g: fn(Int) -> B = (fn(i: Int) => 0) |> id\n  Array.len(Array.map([n], g)) }\n`, 6],
    ["c1060/a1-map-pipe-b", `module BC04\n${A1_HDR}pub export fn main(n: Int) -> Int = { let g: fn(Int) -> B = (fn(i: Int) => 0) |> id\n  Array.len([n] |> Array.map(g)) }\n`, 6],
    ["c1060/a1-fold-step-d", `module BC05\n${A1_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let g: fn(D, Int) -> D = (fn(a: D, i: Int) => a + q) |> id\n  let r = Array.fold([1], init: q, step: g)\n  if r > D.max { 99 } else { 1 } }\n`, 6],
    ["c1060/a1-fold-step-b", `module BC06\n${A1_HDR}pub export fn main(n: Int) -> Int = { let b: B = 1\n  let g: fn(B, Int) -> B = (fn(a: B, i: Int) => 0) |> id\n  let r: B = Array.fold([1], init: b, step: g)\n  let i: Int = r\n  i }\n`, 6],
    ["c1060/a1-map-ok-d", `module BC07\n${A1_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let g: fn(Int) -> D = (fn(i: Int) => q) |> id\n  Array.len(Array.map([n], g)) }\n`, 6],
    ["c1060/a1-map-ok-b", `module BC08\n${A1_HDR}pub export fn main(n: Int) -> Int = { let g: fn(Int) -> B = (fn(i: Int) => 1) |> id\n  Array.len(Array.map([n], g)) }\n`, 6],
    ["c1060/a3-id-block-try-q", `module BC09\n${A1_HDR}pub error E = | Bad\nfn boom(n: Int) -> Int fails E = { if n == 0 { fail Bad } else { n } }\npub export fn main(n: Int) -> Int = try { let y: (D, Int) = id(v: { (11, boom(n: n)?) })\n  y.1 } catch { Bad => 42 }\n`, 0],
    ["c1060/a9-arr8-a-div0", `module BC10\n${A1_HDR}fn f8(x: (Array(Array(Array(Array(Array(Array(Array(Array(a)))))))), Int)) -> Int = x.1\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  f8(x: ([[[[[[[[q + q]]]]]]]], 1 / (n - n))) }\n`, 6],
    ["c1060/a9-arr16-d-div0", `module BC11\n${A1_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let y: (Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(D)))))))))))))))), Int) = id(v: ([[[[[[[[[[[[[[[[q + q]]]]]]]]]]]]]]]], 1 / (n - n)))\n  y.1 }\n`, 6],
    ["c1060/opus-g1-lit-div0", `module BC12\n${A1_HDR}fn g1(x: (D, Int), y: a) -> Int = x.1\npub export fn main(n: Int) -> Int = g1(x: (11, 1 / (n - n)), y: 1)\n`, 5],
  ];
  for (const [id, src, arg] of C1060_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section BD: #1069 Neon C78-2 (contract closure ret) + C78-3e..3g
  // =========================================================================
  const C782_HDR = `level L1\nrealm shared\nimport Core.Array\npub domain Q = Int in 1..=10\npub domain Dec = Decimal53(2) in 0.00d..=10.00d\npub opaque type Pos = Int\n  invariant self > 0\nfn id(v: a) -> a = v\n`;
  const C1069_3WAY: Array<[string, string, number]> = [
    ["c1069/c782-req-q", `module BD01\n${C782_HDR}fn chk(g: fn(Int) -> Q) -> Int\n  requires g(1) > 0\n= 5\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let f: fn(Int) -> Q = (fn(i: Int) => q + q) |> id\n  chk(g: f) }\n`, 6],
    ["c1069/c782-ens-q", `module BD02\n${C782_HDR}fn chk(g: fn(Int) -> Q) -> Int\n  ensures g(1) > 0\n= 5\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let f: fn(Int) -> Q = (fn(i: Int) => q + q) |> id\n  chk(g: f) }\n`, 6],
    ["c1069/c782-req-pos", `module BD03\n${C782_HDR}fn chk(g: fn(Int) -> Pos) -> Int\n  requires g(1) == g(1)\n= 5\npub export fn main(n: Int) -> Int = { let f: fn(Int) -> Pos = (fn(i: Int) => 0) |> id\n  chk(g: f) }\n`, 6],
    ["c1069/c782-req-pipe-q", `module BD04\n${C782_HDR}fn chk(g: fn(Int) -> Q) -> Int\n  requires (1 |> g) > 0\n= 5\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let f: fn(Int) -> Q = (fn(i: Int) => q + q) |> id\n  chk(g: f) }\n`, 6],
    ["c1069/c782-req-sumby-q", `module BD05\n${C782_HDR}fn chk(g: fn(Int) -> Q) -> Int\n  requires Array.sum_by([1], g) > 0\n= 5\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let f: fn(Int) -> Q = (fn(i: Int) => q + q) |> id\n  chk(g: f) }\n`, 6],
    ["c1069/c782-req-psumby-1-q", `module BD06\n${C782_HDR}fn chk(g: fn(Int) -> Q) -> Int\n  requires Array.prefix_sum_by([1], 1, g) > 0\n= 5\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let f: fn(Int) -> Q = (fn(i: Int) => q + q) |> id\n  chk(g: f) }\n`, 6],
    ["c1069/c782-req-dec", `module BD07\n${C782_HDR}fn chk(g: fn(Int) -> Dec) -> Int\n  requires g(1) > 0.00d\n= 5\npub export fn main(n: Int) -> Int = { let d = Dec.from_decimal(6.00d)\n  let f: fn(Int) -> Dec = (fn(i: Int) => d + d) |> id\n  chk(g: f) }\n`, 6],
    ["c1069/c782-req-q-ok", `module BD08\n${C782_HDR}fn chk(g: fn(Int) -> Q) -> Int\n  requires g(1) > 0\n= 5\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let f: fn(Int) -> Q = (fn(i: Int) => q) |> id\n  chk(g: f) }\n`, 6],
    ["c1069/c782-req-pos-ok", `module BD09\n${C782_HDR}fn chk(g: fn(Int) -> Pos) -> Int\n  requires g(1) == g(1)\n= 5\npub export fn main(n: Int) -> Int = { let f: fn(Int) -> Pos = (fn(i: Int) => 1) |> id\n  chk(g: f) }\n`, 6],
    ["c1069/c782-req-sumby-ok", `module BD10\n${C782_HDR}fn chk(g: fn(Int) -> Q) -> Int\n  requires Array.sum_by([1], g) > 0\n= 5\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let f: fn(Int) -> Q = (fn(i: Int) => q) |> id\n  chk(g: f) }\n`, 6],
    ["c1069/c783e-reordered", `module BD11\n${C782_HDR}pub struct R2 { v: (Q, Int), w: Int }\npub export fn main(n: Int) -> Int = { let y: R2 = id(v: R2 { w: 1, v: (11, 1 / (n - n)) })\n  y.w }\n`, 6],
    ["c1069/c783f-spread", `module BD12\n${C782_HDR}pub struct R2 { v: (Q, Int), w: Int }\npub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let base = R2 { v: (q, 1), w: 1 }\n  let y: R2 = id(v: R2 { ..base, v: (11, 1 / (n - n)) })\n  y.w }\n`, 6],
    ["c1069/c783g-try-spill", `module BD13\n${C782_HDR}pub error E = | Bad\nfn okv(n: Int) -> Int fails E = { if n == 0 { fail Bad } else { n } }\npub struct R2 { v: (Q, Int), w: Int }\npub export fn main(n: Int) -> Int = try { let y: R2 = id(v: R2 { v: (11, 1 / (n - n)), w: okv(n: n)? })\n  y.w } catch { Bad => 99 }\n`, 6],
  ];
  for (const [id, src, arg] of C1069_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section BE: #1074 Neon C78-4.1, C78-5, Astra #10 & #11
  // =========================================================================
  const C1074_HDR = `level L1\nrealm shared\npub domain Q = Int in 1..=10\npub opaque type Pos = Int\n  invariant self > 0\npub opaque type Op(a) = (a, Int)\nfn id(v: a) -> a = v\nfn hd(p: (a, Int)) -> (a, Int) = p\n`;
  const C1074_3WAY: Array<[string, string, number]> = [
    ["c1074/c7841-nested-id-div0", `module BE01\n${C1074_HDR}pub export fn main(n: Int) -> Int = { let y: ((Q, Int), Int) = id(v: (id(v: (11, 1)), 1 / (n - n)))\n  y.1 }\n`, 5],
    ["c1074/c7841-nested-id-oob", `module BE02\n${C1074_HDR}pub export fn main(n: Int) -> Int = { let y: ((Q, Int), Int) = id(v: (id(v: (11, 1)), 2))\n  y.1 }\n`, 5],
    ["c1074/c7841-hd-id-op-q-oob", `module BE03\n${C1074_HDR}pub export fn main(n: Int) -> Int = { let q = Q.from_int(n)\n  let v: Op(Q) = hd(p: id(v: (q + q, 1)))\n  let t: (Q, Int) = v\n  t.1 }\n`, 6],
    ["c1074/c785-pair-pos-q-oob", `module BE04\n${C1074_HDR}pub struct Pair(a) { x: a, y: a }\npub export fn main(n: Int) -> Int = { let p: Pos = 1\n  let q = Q.from_int(n)\n  let r: Pair((Pos, Q)) = id(v: Pair { x: (p, q), y: (p, 11) })\n  1 }\n`, 6],
    ["c1074/c785-mkt-pos-q-oob", `module BE05\n${C1074_HDR}pub type PT(a) = | MkT(a, a)\npub export fn main(n: Int) -> Int = { let p: Pos = 1\n  let q = Q.from_int(n)\n  let r: PT((Pos, Q)) = id(v: MkT((p, q), (p, 11)))\n  1 }\n`, 6],
    ["c1074/c785-mkr-pos-q-oob", `module BE06\n${C1074_HDR}pub type PR(a) = | MkR { x: a, y: a }\npub export fn main(n: Int) -> Int = { let p: Pos = 1\n  let q = Q.from_int(n)\n  let r: PR((Pos, Q)) = id(v: MkR { x: (p, q), y: (p, 11) })\n  1 }\n`, 6],
    ["c1074/a10-decbig-min-eq", `module BE07\nlevel L1\nrealm shared\npub domain B = DecimalBig(2) in -1.00d..=1.00d\npub export fn main(n: Int) -> Int = { let x = { -1.00d } |> B.from_decimal\n  if x == B.min { 1 } else { 2 } }\n`, 0],
    ["c1074/a11-opaque-ff-inv-eq", `module BE08\nlevel L1\nrealm shared\npub opaque type OFP = FiniteFloat\n  invariant self > 0.0\npub export fn main(n: Int) -> Int = { let x: OFP = 1.5\n  let y: FiniteFloat = x\n  if y == 1.5 { 1 } else { 2 } }\n`, 0],
  ];
  for (const [id, src, arg] of C1074_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section BF: #1081 Astra C79 B1/B2/B3/B6/B8 (3-way JS Parity)
  // =========================================================================
  const C1081_HDR = `level L1\nrealm shared\npub domain D = Int in 1..=10\npub struct S { v: (D, Int), w: Int }\npub struct SReord { w: Int, v: (D, Int) }\npub struct Box(a) { val: a }\nfn id(v: a) -> a = v\n`;
  const C1081_3WAY: Array<[string, string, number]> = [
    ["c1081/b1-spread-oob", `module BF01\n${C1081_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let b = S { v: (q, 1), w: 1 }\n  let z: S = id(v: S { ..b, v: (11, 1) })\n  z.w }\n`, 6],
    ["c1081/b1-spread-div0", `module BF02\n${C1081_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let b = S { v: (q, 1), w: 1 }\n  let z: S = id(v: S { ..b, v: (11, 1 / (n - n)) })\n  z.w }\n`, 6],
    ["c1081/b1-oob-then-div0", `module BF03\n${C1081_HDR}pub export fn main(n: Int) -> Int = { let z: S = id(v: S { v: (11, 1), w: 1 / (n - n) })\n  z.w }\n`, 6],
    ["c1081/b1-oob-then-try", `module BF04\n${C1081_HDR}pub error E = | Bad\nfn boom(n: Int) -> Int fails E = { if n == 6 { fail Bad } else { n } }\npub export fn main(n: Int) -> Int = try { let z: S = id(v: S { v: (11, 1), w: boom(n: n)? })\n  z.w } catch { Bad => 42 }\n`, 6],
    ["c1081/b1-reord-oob", `module BF05\n${C1081_HDR}pub export fn main(n: Int) -> Int = { let z: SReord = id(v: SReord { v: (11, 1), w: n + 1 })\n  z.w }\n`, 6],
    ["c1081/b1-reord-div0", `module BF06\n${C1081_HDR}pub export fn main(n: Int) -> Int = { let z: SReord = id(v: SReord { w: n + 1, v: (11, 1 / (n - n)) })\n  z.w }\n`, 6],
    ["c1081/b2-box8-d", `module BF07\n${C1081_HDR}pub export fn main(n: Int) -> Int = { let z: Box(Box(Box(Box(Box(Box(Box(Box(D)))))))) = id(v: Box { val: Box { val: Box { val: Box { val: Box { val: Box { val: Box { val: Box { val: 11 } } } } } } } })\n  7 }\n`, 6],
    ["c1081/b2-box-arr16-d", `module BF08\n${C1081_HDR}pub export fn main(n: Int) -> Int = { let z: Box(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(Array(D))))))))))))))))) = id(v: Box { val: [[[[[[[[[[[[[[[[11]]]]]]]]]]]]]]]] })\n  7 }\n`, 6],
    ["c1081/b3-req-gen-div0", `module BF09\n${C1081_HDR}fn f(v: (D, Int), k: a) -> Int = 1\nfn g(n: Int) -> Int\n  requires f(v: (11, 1 / (n - n)), k: n) > 0\n= 5\npub export fn main(n: Int) -> Int = g(n: n)\n`, 6],
    ["c1081/b6-ff-div-zero", `module BF10\nlevel L1\nrealm shared\npub export fn main(n: Int) -> Int = { let y: FiniteFloat = 1.5\n  if y / 0.0 > 1.0 { 1 } else { 2 } }\n`, 0],
    ["c1081/b6-ff-rem-zero", `module BF11\nlevel L1\nrealm shared\npub export fn main(n: Int) -> Int = { let y: FiniteFloat = 1.5\n  if y % 0.0 > 1.0 { 1 } else { 2 } }\n`, 0],
    ["c1081/b8-dag10-3tup", `module BF12\n${C1081_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let a0 = (q, q, q)\n  let a1 = (a0, a0, a0)\n  let a2 = (a1, a1, a1)\n  let a3 = (a2, a2, a2)\n  let a4 = (a3, a3, a3)\n  let a5 = (a4, a4, a4)\n  let a6 = (a5, a5, a5)\n  let a7 = (a6, a6, a6)\n  let a8 = (a7, a7, a7)\n  let a9 = (a8, a8, a8)\n  let a10 = (a9, a9, a9)\n  let z = id(v: Box { val: a10 })\n  7\n}\n`, 6],
  ];
  for (const [id, src, arg] of C1081_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section BG: #1090 Opus C79 B25b (nested Struct inside Tuple/Array/Record)
  // =========================================================================
  const B25B_HDR = `level L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub struct S { v: (D, Int), w: Int }\nfn id(v: a) -> a = v\n`;
  const C1090_3WAY: Array<[string, string, number]> = [
    ["c1090/b25b-id-tup-rc-div0", `module BG01\n${B25B_HDR}pub export fn main(n: Int) -> Int = { let y: (RC, Int) = id(v: (RC { v: (11, 1 / (n - n)) }, 1))\n  y.1 }\n`, 6],
    ["c1090/b25b-id-arr-rc-div0", `module BG02\n${B25B_HDR}pub export fn main(n: Int) -> Int = { let y: Array(RC) = id(v: [RC { v: (11, 1 / (n - n)) }])\n  Array.len(y) }\n`, 6],
    ["c1090/b25b-id-rec-rc-div0", `module BG03\n${B25B_HDR}pub export fn main(n: Int) -> Int = { let y: { a: RC } = id(v: { a: RC { v: (11, 1 / (n - n)) } })\n  1 }\n`, 6],
    ["c1090/b25b-id-tup2-rc-qplusq-div0", `module BG04\n${B25B_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let y: (Int, RC) = id(v: (1, RC { v: (q + q, 1 / (n - n)) }))\n  y.0 }\n`, 6],
    ["c1090/b25b-b1-tup-s-oob-then-div0", `module BG05\n${B25B_HDR}pub export fn main(n: Int) -> Int = { let y: (S, Int) = id(v: (S { v: (11, 1), w: 1 / (n - n) }, 1))\n  y.1 }\n`, 6],
    ["c1090/b25b-b1-id-spread-oob", `module BG06\n${B25B_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let b = S { v: (q, 1), w: 1 }\n  let z: S = id(v: S { ..b, v: (11, 1) })\n  z.w }\n`, 6],
  ];
  for (const [id, src, arg] of C1090_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section BH: #1093 Opus C79 B25a/B25c, B25d, B25e (3-way JS Parity)
  // =========================================================================
  const B25_HDR = `level L1\nrealm shared\nimport Core.Array\npub domain D = Int in 1..=10\npub opaque type B = Int\n  invariant self > 0\npub error E = | Bad\nfn um1(x: a, g: fn(a) -> b) -> b = g(x)\n`;
  const C1093_3WAY: Array<[string, string, number]> = [
    ["c1093/b25a-map-dir-d-oob", `module BH01\n${B25_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  Array.len(Array.map([n], fn(i: Int) -> D => q + q)) }\n`, 6],
    ["c1093/b25a-map-pipe-d-oob", `module BH02\n${B25_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  Array.len([n] |> Array.map(fn(i: Int) -> D => q + q)) }\n`, 6],
    ["c1093/b25a-map-dir-b-inv", `module BH03\n${B25_HDR}pub export fn main(n: Int) -> Int = Array.len(Array.map([n], fn(i: Int) -> B => 0 - i))\n`, 6],
    ["c1093/b25a-map-pipe-b-inv", `module BH04\n${B25_HDR}pub export fn main(n: Int) -> Int = Array.len([n] |> Array.map(fn(i: Int) -> B => 0 - i))\n`, 6],
    ["c1093/b25c-map-pipe-ctx-d", `module BH07\n${B25_HDR}pub export fn main(n: Int) -> Int = { let y: Array(D) = [n] |> Array.map(fn(i) => 5)\n  Array.len(y) }\n`, 6],
    ["c1093/b25c-map-ctx-i32", `module BH08\n${B25_HDR}pub export fn main(n: Int) -> Int = { let y: Array(Int32) = Array.map([n], fn(i) => 5)\n  Array.len(y) }\n`, 6],
    ["c1093/b25d-if-scalar-tup-arr", `module BH09\n${B25_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let a = if n > 0 { q } else { 5 }\n  let b = if n > 0 { (q, 1) } else { (5, 1) }\n  let c = if n > 0 { [q] } else { [5] }\n  if a == 6 && b.1 == 1 && Array.len(c) == 1 { 1 } else { 2 } }\n`, 6],
    ["c1093/b25d-match-dom-lit", `module BH10\n${B25_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let a = match n { 6 => q, _ => 5, }\n  let b = match n { 6 => (q, 1), _ => (5, 1), }\n  let c = match n { 6 => [q], _ => [5], }\n  if a == 5 && b.1 == 1 && Array.len(c) == 1 { 1 } else { 2 } }\n`, 3],
    ["c1093/b25e-um1-ok", `module BH11\n${B25_HDR}pub export fn main(n: Int) -> Int = { let y: D = um1(x: n, g: fn(i) => 5)\n  if y == 5 { 1 } else { 2 } }\n`, 6],
    ["c1093/b25e-um1-oob", `module BH12\n${B25_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let y: D = um1(x: n, g: fn(i) => q + q)\n  if y > D.max { 99 } else { 1 } }\n`, 6],
  ];
  for (const [id, src, arg] of C1093_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }
  const C1093_TRYMAP_TRAPS: Array<[string, string, string, number, string]> = [
    ["c1093/b25a-trymap-b-inv", "BH05", `module BH05\n${B25_HDR}pub export fn main(n: Int) -> Int = try { let xs = Array.try_map([n], fn(i: Int) -> B => if i == 0 { fail Bad } else { 0 - i })?\n  Array.len(xs) } catch { Bad => 42 }\n`, 6, "InvariantViolation"],
    ["c1093/b25a-trymap-d-oob", "BH06", `module BH06\n${B25_HDR}pub export fn main(n: Int) -> Int = try { let q = D.from_int(n)\n  let xs = Array.try_map([n], fn(i: Int) -> D => if i == 0 { fail Bad } else { q + q })?\n  Array.len(xs) } catch { Bad => 42 }\n`, 6, "DomainBoundViolation"],
  ];
  for (const [id, modName, src, arg, expectedTrap] of C1093_TRYMAP_TRAPS) {
    add(id, async (b) => {
      const ev = runTautc(b, ["__diff-eval", "--stdin", "--fn", `${modName}.main`, "--args", JSON.stringify([oracleToTagged(vInt(arg))])], src);
      assertEq(ev.status, 0, `${id}: interp failed: ${ev.stderr || ev.stdout}`);
      const evJson = JSON.parse(ev.stdout.trim()) as { status: string; kind?: string };
      assertEq(evJson.status, "trap", `${id}: expected interp trap, got ${ev.stdout.trim()}`);
      assertEq(evJson.kind, expectedTrap, `${id}: interp trap mismatch`);
      const outDir = mkdtempSync(join(tmpdir(), "taut_bh_"));
      tempDirs.push(outDir);
      const bp = runTautc(b, ["build", "--js", "--json", "--out", outDir, "--stdin"], src);
      assertEq(bp.status, 0, `${id}: build --js failed: ${bp.stderr || bp.stdout}`);
      const jm = (await import(pathToFileURL(join(outDir, `${modName}.mjs`)).href)) as { main: (x: number) => unknown };
      let caughtKind = "";
      try { jm.main(arg); } catch (e) { caughtKind = (e as { kind?: string }).kind ?? String(e); }
      assertEq(caughtKind, expectedTrap, `${id}: JS trap mismatch`);
    });
  }

  // =========================================================================
  // Section BI: #1096 Neon C79-1, C79-2, C79-3, C79-6 (3-way JS Parity)
  // =========================================================================
  const C1096_HDR = `level L1\nrealm shared\nimport Core.Array\npub domain D = Int in 1..=10\npub opaque type Pos = Int\n  invariant self > 0\nfn id(v: a) -> a = v\nfn eat(d: D) -> Int = 1\nfn pickf(f: fn(Int) -> D) -> fn(Int) -> D = f\n`;
  const C1096_3WAY: Array<[string, string, number]> = [
    ["c1096/c791-spread-pos-inv", `module BI01\n${C1096_HDR}pub struct SP { p: Pos, v: (D, Int) }\npub export fn main(n: Int) -> Int = { let p: Pos = 1\n  let q = D.from_int(n)\n  let b = SP { p: p, v: (q, 1) }\n  let z: SP = id(v: SP { ..b, v: (11, 1) })\n  1 }\n`, 6],
    ["c1096/c791-s2-multifield-oob", `module BI02\n${C1096_HDR}pub struct S2 { v: (D, Int), w: Int }\npub export fn main(n: Int) -> Int = { let z: S2 = id(v: S2 { v: (11, 1), w: 1 / (n - n) })\n  z.w }\n`, 6],
    ["c1096/c793-fold-inv-init-oob", `module BI05\n${C1096_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let g: fn(D, Int) -> D = (fn(a: D, x: Int) => a + q) |> id\n  eat(d: Array.fold([1], init: q + q, invariant (i, acc) => acc <= 10, step: g)) }\n`, 6],
    ["c1096/c793-fold-inv-step-oob", `module BI06\n${C1096_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let g: fn(D, Int) -> D = (fn(a: D, x: Int) => a + q) |> id\n  eat(d: Array.fold([1], init: q + 0, invariant (i, acc) => acc <= 10, step: g)) }\n`, 6],
    ["c1096/c793-fold-inv-empty-init-oob", `module BI07\n${C1096_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let xs: Array(Int) = []\n  let g: fn(D, Int) -> D = (fn(a: D, x: Int) => a + q) |> id\n  eat(d: Array.fold(xs, init: q + q, invariant (i, acc) => acc <= 10, step: g)) }\n`, 6],
    ["c1096/c796-nested-mono-struct-oob", `module BI08\n${C1096_HDR}pub struct Inner { v: (D, Int) }\npub struct Outer { inn: Inner, k: Int }\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let y: Outer = id(v: Outer { inn: Inner { v: (q + q, 1 / (n - n)) }, k: 1 })\n  y.k }\n`, 6],
  ];
  for (const [id, src, arg] of C1096_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }
  const C1096_2WAY_TRAPS: Array<[string, string, string, number, boolean, string]> = [
    ["c1096/c792-paren-pipe-pickf-exec", "BI03", `module BI03\n${C1096_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let f: fn(Int) -> D = (fn(i: Int) => q + q) |> id\n  let r = 1 |> (pickf(f: f))\n  if r > D.max { 999 } else { 1 } }\n`, 6, false, "DomainBoundViolation"],
    ["c1096/c792-paren-pipe-pickf-req", "BI04", `module BI04\n${C1096_HDR}fn chk(g: fn(Int) -> D) -> Int\n  requires (1 |> (pickf(f: g))) > 0\n= 5\npub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let f: fn(Int) -> D = (fn(i: Int) => q + q) |> id\n  chk(g: f) }\n`, 6, true, "DomainBoundViolation"],
  ];
  for (const [id, modName, src, arg, specs, expectedTrap] of C1096_2WAY_TRAPS) {
    add(id, async (b) => {
      const evFlags = ["__diff-eval", "--stdin", ...(specs ? ["--runtime-check-specs"] : []), "--fn", `${modName}.main`, "--args", JSON.stringify([oracleToTagged(vInt(arg))])];
      const ev = runTautc(b, evFlags, src);
      assertEq(ev.status, 0, `${id}: interp failed: ${ev.stderr || ev.stdout}`);
      const evJson = JSON.parse(ev.stdout.trim()) as { status: string; kind?: string };
      assertEq(evJson.status, "trap", `${id}: expected interp trap, got ${ev.stdout.trim()}`);
      assertEq(evJson.kind, expectedTrap, `${id}: interp trap mismatch`);
      const outDir = mkdtempSync(join(tmpdir(), "taut_bi_"));
      tempDirs.push(outDir);
      const bFlags = ["build", "--js", ...(specs ? ["--runtime-check-specs"] : []), "--json", "--out", outDir, "--stdin"];
      const bp = runTautc(b, bFlags, src);
      assertEq(bp.status, 0, `${id}: build --js failed: ${bp.stderr || bp.stdout}`);
      const jm = (await import(pathToFileURL(join(outDir, `${modName}.mjs`)).href)) as { main: (x: number) => unknown };
      let caughtKind = "";
      try { jm.main(arg); } catch (e) { caughtKind = (e as { kind?: string }).kind ?? String(e); }
      assertEq(caughtKind, expectedTrap, `${id}: JS trap mismatch`);
    });
  }

  // =========================================================================
  // Section BJ: #1110 Astra C80 (C80-1, C80-2 JS depth 65, C80-3, C80-9 d13)
  // =========================================================================
  const C1110_HDR = `level L1\nrealm shared\n`;
  const C1110_3WAY: Array<[string, string, TautValue, boolean, boolean]> = [
    ["c1110/c801-inv-div-ok", `module BJ01\n${C1110_HDR}pub opaque type F = FiniteFloat\n  invariant self / 2.0 == 0.0\npub export fn main(n: FiniteFloat) -> Int = { let z: F = n\n  7 }\n`, vFiniteFloat(0.0), false, true],
    ["c1110/c801-inv-div-trap", `module BJ02\n${C1110_HDR}pub opaque type F = FiniteFloat\n  invariant self / 2.0 == 0.0\npub export fn main(n: FiniteFloat) -> Int = { let z: F = n\n  7 }\n`, vFiniteFloat(1.0), false, true],
    ["c1110/c801-inv-add-ok", `module BJ03\n${C1110_HDR}pub opaque type F = FiniteFloat\n  invariant self + self == 2.5\npub export fn main(n: FiniteFloat) -> Int = { let z: F = n\n  7 }\n`, vFiniteFloat(1.25), false, true],
    ["c1110/c801-inv-add-trap", `module BJ04\n${C1110_HDR}pub opaque type F = FiniteFloat\n  invariant self + self == 2.5\npub export fn main(n: FiniteFloat) -> Int = { let z: F = n\n  7 }\n`, vFiniteFloat(1.0), false, true],
    ["c1110/c801-inv-neg-ok", `module BJ05\n${C1110_HDR}pub opaque type F = FiniteFloat\n  invariant -self < 0.0\npub export fn main(n: FiniteFloat) -> Int = { let z: F = n\n  7 }\n`, vFiniteFloat(1.5), false, true],
    ["c1110/c801-inv-neg-trap", `module BJ06\n${C1110_HDR}pub opaque type F = FiniteFloat\n  invariant -self < 0.0\npub export fn main(n: FiniteFloat) -> Int = { let z: F = n\n  7 }\n`, vFiniteFloat(-1.5), false, true],
    ["c1110/c801-req-div-ok", `module BJ07\n${C1110_HDR}fn g(y: FiniteFloat) -> Int\n  requires y / 2.0 == 0.0\n= 7\npub export fn main(n: FiniteFloat) -> Int = g(y: n)\n`, vFiniteFloat(0.0), true, true],
    ["c1110/c801-req-div-trap", `module BJ08\n${C1110_HDR}fn g(y: FiniteFloat) -> Int\n  requires y / 2.0 == 0.0\n= 7\npub export fn main(n: FiniteFloat) -> Int = g(y: n)\n`, vFiniteFloat(1.0), true, true],
    ["c1110/c801-inv-div0", `module BJ09\n${C1110_HDR}pub opaque type F = FiniteFloat\n  invariant self / 0.0 == 0.0\npub export fn main(n: FiniteFloat) -> Int = { let z: F = n\n  7 }\n`, vFiniteFloat(1.0), false, true],
    ["c1110/c803-add-ovf", `module BJ10\n${C1110_HDR}pub export fn main(n: Int) -> Float64 = { let y: FiniteFloat = 1.0e308\n  let x: FiniteFloat = y + y\n  0.0 }\n`, vInt(0), false, true],
    ["c1110/c803-mul-ovf", `module BJ11\n${C1110_HDR}pub export fn main(n: Int) -> Float64 = { let y: FiniteFloat = 1.0e200\n  let x: FiniteFloat = y * y\n  0.0 }\n`, vInt(0), false, true],
    ["c1110/c803-div-ovf", `module BJ12\n${C1110_HDR}pub export fn main(n: Int) -> Float64 = { let y: FiniteFloat = 1.0e308\n  let z: FiniteFloat = 1.0e-10\n  let x: FiniteFloat = y / z\n  0.0 }\n`, vInt(0), false, true],
    ["c1110/c803-inv-ovf", `module BJ13\n${C1110_HDR}pub opaque type F = FiniteFloat\n  invariant self + self > 0.0\npub export fn main(n: FiniteFloat) -> Int = { let z: F = n\n  7 }\n`, vFiniteFloat(1.0e308), false, true],
  ];
  for (const [id, src, arg, specsOnly, isExp] of C1110_3WAY) {
    if (specsOnly) {
      add(`${id}-specs`, (b) => run3WayCase(b, `${id}-specs`, src, "main", [arg], { isExport: isExp, specs: true }));
    } else {
      for (const specs of [false, true]) {
        const tag = specs ? "specs" : "default";
        add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [arg], { isExport: isExp, specs }));
      }
    }
  }
  // C80-2 JS depth 65 generic struct Array^65(a) (no semantic depth cutoff)
  const arrTy65 = "Array(".repeat(65) + "a" + ")".repeat(65);
  const arrVal65 = "[".repeat(65) + "q + q" + "]".repeat(65);
  for (const [tag, nVal, expTrap] of [["ok", 3, ""], ["oob", 6, "DomainBoundViolation"]] as const) {
    add(`c1110/c802-js-depth65-${tag}`, async (b) => {
      const modName = tag === "ok" ? "BJ14" : "BJ15";
      const src = `module ${modName}\n${C1110_HDR}pub domain D = Int in 0..=10\npub struct S(a) { v: ${arrTy65} }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let z: S(D) = id(v: S { v: ${arrVal65} })\n  7\n}\n`;
      const outDir = mkdtempSync(join(tmpdir(), "taut_bj_"));
      tempDirs.push(outDir);
      const bp = spawnSync(b, ["build", "--js", "--json", "--out", outDir, "--stdin"], { input: src, encoding: "utf8" });
      assertEq(bp.status, 0, `c802-depth65-${tag}: build --js failed: ${bp.stderr || bp.stdout}`);
      const jm = (await import(pathToFileURL(join(outDir, `${modName}.mjs`)).href)) as { main: (x: number) => unknown };
      let caughtKind = "";
      let retVal: unknown = null;
      try { retVal = jm.main(nVal); } catch (e) { caughtKind = (e as { kind?: string }).kind ?? String(e); }
      assertEq(caughtKind, expTrap, `c802-depth65-${tag}: trap mismatch`);
      if (!expTrap) assertEq((retVal as { ok: boolean; value: unknown }).value, 7, `c802-depth65-ok: value mismatch`);
    });
  }
  // C80-9 d13 Box { v: a13 } code size (< 50 KB) and runtime trap
  add("c1110/c809-d13-size-and-trap", async (b) => {
    const lines = [
      "module BJ16",
      "level L1",
      "realm shared",
      "pub domain D = Int in 0..=10",
      "pub struct Box(a) { v: a }",
      "fn id(v: a) -> a = v",
      "pub export fn main(n: Int) -> Int = {",
      "  let q = D.from_int(n)",
      "  let a0 = (q, q, q)",
    ];
    for (let i = 1; i <= 13; i++) lines.push(`  let a${i} = (a${i - 1}, a${i - 1}, a${i - 1})`);
    lines.push("  let z = id(v: Box { v: a13 })");
    lines.push("  7");
    lines.push("}");
    const outDir = mkdtempSync(join(tmpdir(), "taut_bj9_"));
    tempDirs.push(outDir);
    const bp = spawnSync(b, ["build", "--js", "--json", "--out", outDir, "--stdin"], { input: lines.join("\n") + "\n", encoding: "utf8" });
    assertEq(bp.status, 0, `c809-d13: build --js failed: ${bp.stderr || bp.stdout}`);
    const sz = statSync(join(outDir, "_internal", "BJ16.mjs")).size;
    if (sz >= 50_000) fail(`c809-d13: emitted JS too large (${sz} B >= 50000 B)`);
    const jm = (await import(pathToFileURL(join(outDir, "BJ16.mjs")).href)) as { main: (x: number) => unknown };
    let caughtKind = "";
    try { jm.main(11); } catch (e) { caughtKind = (e as { kind?: string }).kind ?? String(e); }
    assertEq(caughtKind, "DomainBoundViolation", "c809-d13: trap mismatch");
  });

  // =========================================================================
  // Section BK: #1119 C80/C81 R1-R3, S1-S3, C80-6, C80-8, bonuses (3-way)
  // =========================================================================
  const C1119_HDR = `level L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub opaque type B = Int\n  invariant self > 0\npub error E = | Bad { x: Int }\nfn id(v: a) -> a = v\nfn um1(x: a, g: fn(a) -> b) -> b = g(x)\n`;
  const C1119_3WAY: Array<[string, string, number]> = [
    ["c1119/r1-if-fold-oob", `module BK01\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let y = if n > 9 { q } else { Array.fold([n], init: q, step: fn(acc, i) => acc + acc) }\n  if y > D.max { 99 } else { 1 }\n}\n`, 6],
    ["c1119/r1-if-fold-ok", `module BK02\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let y = if n > 9 { q } else { Array.fold([n], init: q, step: fn(acc, i) => acc + acc) }\n  if y > D.max { 99 } else { 1 }\n}\n`, 5],
    ["c1119/r1-match-fold-oob", `module BK03\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let y = match n { 9 => q, _ => Array.fold([n], init: q, step: fn(acc, i) => acc + acc), }\n  if y > D.max { 99 } else { 1 }\n}\n`, 6],
    ["c1119/r1-else-block-fold-oob", `module BK04\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let y = if n > 9 { q } else { let k = n\n    Array.fold([k], init: q, step: fn(acc, i) => acc + acc) }\n  if y > D.max { 99 } else { 1 }\n}\n`, 6],
    ["c1119/s1-arr-fold-oob", `module BK05\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let y = Array.get([q, Array.fold([n], init: q, step: fn(acc, i) => acc + acc)], 1)\n  if y > D.max { 99 } else { 1 }\n}\n`, 6],
    ["c1119/s2-rec-spread-oob", `module BK06\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = id(v: { ..r, a: q + q })\n  if x.a > D.max { 99 } else { 1 }\n}\n`, 6],
    ["c1119/s2-rec-spread-ok", `module BK07\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = id(v: { ..r, a: q + q })\n  if x.a > D.max { 99 } else { 1 }\n}\n`, 5],
    ["c1119/s2-tup-spread-div0", `module BK07a\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 0 }\n  let x = id(v: ({ ..r, a: q + q, b: 1 }, 1 / (n - n)))\n  1\n}\n`, 6],
    ["c1119/s2-tup-spread-oob", `module BK07b\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 0 }\n  let x = id(v: ({ ..r, a: q + q, b: 1 }, 1))\n  1\n}\n`, 6],
    ["c1119/r3-if-um1-q", `module BK08\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let y = if n > 9 { q } else { um1(x: n, g: fn(i) => q) }\n  if y > D.max { 99 } else { 1 }\n}\n`, 5],
    ["c1119/c806-id-um1-from-int", `module BK09\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let z: D = id(v: um1(x: n, g: fn(i) => D.from_int(i)))\n  if z > D.max { 99 } else { 1 }\n}\n`, 5],
    ["c1119/c806-id-um1-qq-oob", `module BK10\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let z: D = id(v: um1(x: n, g: fn(i) => q + q))\n  if z > D.max { 99 } else { 1 }\n}\n`, 6],
    ["c1119/c808-id-map-lit-oob", `module BK11\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let xs: Array(D) = id(v: Array.map([n], fn(i) => 11))\n  Array.len(xs)\n}\n`, 3],
    ["c1119/c808-id-pipe-map-lit-oob", `module BK12\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let xs: Array(D) = id(v: [n] |> Array.map(fn(i) => 11))\n  Array.len(xs)\n}\n`, 3],
    ["c1119/bonus-arr-map-b-ok", `module BK13\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let y: Array(B) = Array.map([n], fn(i) => 1)\n  Array.len(y)\n}\n`, 3],
    ["c1119/bonus-arr-get-d-ok", `module BK14\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let y: D = Array.get([5], 0)\n  if y > D.max { 99 } else { 1 }\n}\n`, 3],
    ["c1119/bonus-qual-err-rec", `module BK15\n${C1119_HDR}fn mk(n: Int) -> Int fails E = { fail E.Bad { x: n } }\npub export fn main(n: Int) -> Int = try { mk(n: n)? } catch { Bad { x } => x }\n`, 5],
  ];
  for (const [id, src, arg] of C1119_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }
  // 2-way `taut_interp` + `taut_js` soundness check for piped `Array.fold` in later `if` branch
  // (frozen Phase 0A returns `ok: 99`, whereas both native `taut_interp` and `taut_js` trap `DomainBoundViolation`).
  for (const specs of [false, true]) {
    const tag = specs ? "specs" : "default";
    add(`c1119/r1-pipe-fold-oob-${tag}`, async (b) => {
      const src = `module BK16\n${C1119_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let y = if n > 9 { q } else { [n] |> Array.fold(init: q, step: fn(acc, i) => acc + acc) }\n  if y > D.max { 99 } else { 1 }\n}\n`;
      const evFlags = ["__diff-eval", "--stdin", "--fn", "BK16.main", "--args", JSON.stringify([{ k: "Int", v: 6 }])];
      if (!specs) evFlags.push("--no-contracts");
      const ev = spawnSync(b, evFlags, { input: src, encoding: "utf8" });
      assertEq(ev.status, 0, `r1-pipe-fold-oob-${tag}: __diff-eval failed`);
      const evRes = JSON.parse(ev.stdout.trim()) as { status: string; kind?: string };
      assertEq(evRes.status, "trap", `r1-pipe-fold-oob-${tag}: interp status mismatch`);
      assertEq(evRes.kind, "DomainBoundViolation", `r1-pipe-fold-oob-${tag}: interp trap mismatch`);
      const outDir = mkdtempSync(join(tmpdir(), "taut_bk_"));
      tempDirs.push(outDir);
      const jsFlags = specs ? ["build", "--js", "--runtime-check-specs", "--stdin", "--out", outDir] : ["build", "--js", "--stdin", "--out", outDir];
      const bp = spawnSync(b, jsFlags, { input: src, encoding: "utf8" });
      assertEq(bp.status, 0, `r1-pipe-fold-oob-${tag}: build --js failed`);
      const jm = (await import(pathToFileURL(join(outDir, "BK16.mjs")).href)) as { main: (x: number) => unknown };
      let caughtKind = "";
      try { jm.main(6); } catch (e) { caughtKind = (e as { kind?: string }).kind ?? String(e); }
      assertEq(caughtKind, "DomainBoundViolation", `r1-pipe-fold-oob-${tag}: JS trap mismatch`);
    });
  }

  // =========================================================================
  // Section BL: #1124 Neon C80 (C80-1 F64Div0/HugeFF, C80-2 Pair a17, C80-3, C80-5)
  // =========================================================================
  const C1124_HDR = `level L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub struct Box(a) { val: a }\npub type Wrap(a) = | W(a)\npub struct Inner { v: (D, Int), w: Int }\npub struct Outer { inn: Inner }\npub struct OuterG(a) { inn: Inner, k: a }\nfn id(v: a) -> a = v\nfn fbox(x: Box(RC), k: a) -> Int = 1\n`;
  const C1124_3WAY: Array<[string, string, TautValue[], boolean]> = [
    ["c1124/c801-f64-div0", `module BL01\nlevel L1\nrealm shared\nfn f(x: Float64) -> Int\n  requires { let z = x / 0.0\n    true }\n= 7\npub export fn main(n: Float64) -> Int = f(x: n)\n`, [vFloat64(1.0)], true],
    ["c1124/c801-f64-rem0", `module BL02\nlevel L1\nrealm shared\nfn f(x: Float64) -> Int\n  requires { let z = x % 0.0\n    true }\n= 7\npub export fn main(n: Float64) -> Int = f(x: n)\n`, [vFloat64(1.0)], true],
    ["c1124/c801-huge-ff", `module BL03\nlevel L1\nrealm shared\npub opaque type HugeFF = FiniteFloat\n  invariant (self + self) > 0.0\npub export fn main(n: Int) -> Int = { let y: FiniteFloat = 1.0e308\n  let h: HugeFF = y\n  7 }\n`, [vInt(0)], false],
    ["c1124/c803-box-rc-div0", `module BL04\n${C1124_HDR}pub export fn main(n: Int) -> Int = { let y: Box(RC) = id(v: Box { val: RC { v: (11, 1 / (n - n)) } })\n  1 }\n`, [vInt(6)], false],
    ["c1124/c803-wrap-rc-div0", `module BL05\n${C1124_HDR}pub export fn main(n: Int) -> Int = { let y: Wrap(RC) = id(v: W(RC { v: (11, 1 / (n - n)) }))\n  1 }\n`, [vInt(6)], false],
    ["c1124/c803-fn-box-rc-div0", `module BL06\n${C1124_HDR}pub export fn main(n: Int) -> Int = fbox(x: Box { val: RC { v: (11, 1 / (n - n)) } }, k: n)\n`, [vInt(6)], false],
    ["c1124/c803-outer-inner-oob", `module BL07\n${C1124_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let y: Outer = id(v: Outer { inn: Inner { v: (q + q, 1), w: 1 / (n - n) } })\n  1 }\n`, [vInt(6)], false],
    ["c1124/c803-outerg-inner-oob", `module BL08\n${C1124_HDR}pub export fn main(n: Int) -> Int = { let q = D.from_int(n)\n  let y: OuterG(Int) = id(v: OuterG { inn: Inner { v: (q + q, 1), w: 1 / (n - n) }, k: n })\n  1 }\n`, [vInt(6)], false],
  ];
  // 2-way `taut_interp` + `taut_js` probe for Neon C80-5 (`BuilderGen` — frozen Phase 0A rejects `ArrayBuilder(?a)` vs `ArrayBuilder(?build_elem)`).
  for (const specs of [false, true]) {
    const tag = specs ? "specs" : "default";
    add(`c1124/c805-builder-gen-div0-${tag}`, async (b) => {
      const src = `module BL09\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn helper(v: (D, Int), b: ArrayBuilder(a)) -> Int = v.1\npub export fn main(n: Int) -> Int = { let xs = Array.build(fn(b) => { let k = helper(v: (11, 1 / (n - n)), b: b)\n    ArrayBuilder.push(b, k) })\n  Array.len(xs) }\n`;
      const evFlags = ["__diff-eval", "--stdin", "--fn", "BL09.main", "--args", JSON.stringify([{ k: "Int", v: 6 }])];
      if (!specs) evFlags.push("--no-contracts");
      const ev = spawnSync(b, evFlags, { input: src, encoding: "utf8" });
      assertEq(ev.status, 0, `c805-builder-gen-div0-${tag}: __diff-eval failed`);
      const evRes = JSON.parse(ev.stdout.trim()) as { status: string; kind?: string };
      assertEq(evRes.status, "trap", `c805-builder-gen-div0-${tag}: interp status mismatch`);
      assertEq(evRes.kind, "DivByZero", `c805-builder-gen-div0-${tag}: interp trap mismatch`);
      const outDir = mkdtempSync(join(tmpdir(), "taut_bl9_"));
      tempDirs.push(outDir);
      const jsFlags = specs ? ["build", "--js", "--runtime-check-specs", "--stdin", "--out", outDir] : ["build", "--js", "--stdin", "--out", outDir];
      const bp = spawnSync(b, jsFlags, { input: src, encoding: "utf8" });
      assertEq(bp.status, 0, `c805-builder-gen-div0-${tag}: build --js failed`);
      const jm = (await import(pathToFileURL(join(outDir, "BL09.mjs")).href)) as { main: (x: number) => unknown };
      let caughtKind = "";
      try { jm.main(6); } catch (e) { caughtKind = (e as { kind?: string }).kind ?? String(e); }
      assertEq(caughtKind, "DivByZero", `c805-builder-gen-div0-${tag}: JS trap mismatch`);
    });
  }
  for (const [id, src, args, specsOnly] of C1124_3WAY) {
    if (specsOnly) {
      add(`${id}-specs`, (b) => run3WayCase(b, `${id}-specs`, src, "main", args, { isExport: true, specs: true }));
    } else {
      for (const specs of [false, true]) {
        const tag = specs ? "specs" : "default";
        add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", args, { isExport: true, specs }));
      }
    }
  }
  // C80-2 part 2: Pair(a17, q) where a0 = (1, 1, 1) .. a17 = (a16, a16, a16) (plain-Int 3-tuple DAG)
  add("c1124/c802-pair-a17-q", async (b) => {
    const lines = [
      "module BL10",
      "level L1",
      "realm shared",
      "pub domain D = Int in 0..=10",
      "pub struct Pair(a, b) { x: a, y: b }",
      "fn id(v: a) -> a = v",
      "pub export fn main(n: Int) -> Int = {",
      "  let q = D.from_int(n)",
      "  let a0 = (1, 1, 1)",
    ];
    for (let i = 1; i < 18; i++) lines.push(`  let a${i} = (a${i - 1}, a${i - 1}, a${i - 1})`);
    lines.push("  let z = id(v: Pair { x: a17, y: q })");
    lines.push("  7");
    lines.push("}");
    const outDir = mkdtempSync(join(tmpdir(), "taut_bl_"));
    tempDirs.push(outDir);
    const bp = spawnSync(b, ["build", "--js", "--json", "--out", outDir, "--stdin"], { input: lines.join("\n") + "\n", encoding: "utf8", timeout: 10_000 });
    assertEq(bp.status, 0, `c802-pair-a17-q: build --js failed: ${bp.stderr || bp.stdout}`);
    const sz = statSync(join(outDir, "_internal", "BL10.mjs")).size;
    if (sz >= 50_000) fail(`c802-pair-a17-q: emitted JS too large (${sz} B >= 50000 B)`);
    const jm = (await import(pathToFileURL(join(outDir, "BL10.mjs")).href)) as { main: (x: number) => { ok: boolean; value: unknown } };
    assertEq(jm.main(3).value, 7, "c802-pair-a17-q: value mismatch");
  });

  // =========================================================================
  // Section BM: #1138 Opus C81 T2, T3 (all 6 shapes), T6 (unann vs ann)
  // =========================================================================
  const C1138_HDR = `level L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub struct Box(a) { val: a }\npub type Wrap(a) = | W(a)\npub type WrapR(a) = | WR { f: a }\nfn id(v: a) -> a = v\n`;
  const C1138_3WAY: Array<[string, string, number]> = [
    ["c1138/t2-wr-spread-oob", `module BM01\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = id(v: WR { f: { ..r, a: q + q } })\n  1\n}\n`, 6],
    ["c1138/t3-1-tup-spread-oob", `module BM02\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: (q, 0), b: 1 }\n  let x = id(v: { ..r, a: (q + q, 1) })\n  if x.a.0 > D.max { 99 } else { 1 }\n}\n`, 6],
    ["c1138/t3-2-rec-spread-oob", `module BM03\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: { c: q }, b: 1 }\n  let x = id(v: { ..r, a: { c: q + q } })\n  if x.a.c > D.max { 99 } else { 1 }\n}\n`, 6],
    ["c1138/t3-3-blk-spread-oob", `module BM04\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = id(v: { let k = 1\n    { ..r, a: q + q } })\n  if x.a > D.max { 99 } else { 1 }\n}\n`, 6],
    ["c1138/t3-4-box-spread-oob", `module BM05\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = id(v: Box { val: { ..r, a: q + q } })\n  if x.val.a > D.max { 99 } else { 1 }\n}\n`, 6],
    ["c1138/t3-5-spread-oob-before-div0", `module BM06\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = id(v: { ..r, a: q + q, b: 1 / (n - n) })\n  1\n}\n`, 6],
    ["c1138/t3-6-if-spread-ok99", `module BM07\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = id(v: if n > 0 { { ..r, a: q + q } } else { r })\n  if x.a > D.max { 99 } else { 1 }\n}\n`, 6],
    ["c1138/t3-6-match-spread-ok99", `module BM08\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = id(v: match n { 6 => { ..r, a: q + q }, _ => r, })\n  if x.a > D.max { 99 } else { 1 }\n}\n`, 6],
    ["c1138/t6-unann-box-oob", `module BM09\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let x = id(v: Box { val: RC { v: (q + q, 1 / (n - n)) } })\n  1\n}\n`, 6],
    ["c1138/t6-unann-w-oob", `module BM10\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let x = id(v: W(RC { v: (q + q, 1 / (n - n)) }))\n  1\n}\n`, 6],
    ["c1138/t6-unann-wr-oob", `module BM11\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let x = id(v: WR { f: RC { v: (q + q, 1 / (n - n)) } })\n  1\n}\n`, 6],
    ["c1138/t6-ann-box-div0", `module BM12\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let x: Box(RC) = id(v: Box { val: RC { v: (q + q, 1 / (n - n)) } })\n  1\n}\n`, 6],
    ["c1138/t6-ann-w-div0", `module BM13\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let x: Wrap(RC) = id(v: W(RC { v: (q + q, 1 / (n - n)) }))\n  1\n}\n`, 6],
    ["c1138/t6-ann-wr-div0", `module BM14\n${C1138_HDR}pub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let x: WrapR(RC) = id(v: WR { f: RC { v: (q + q, 1 / (n - n)) } })\n  1\n}\n`, 6],
  ];
  for (const [id, src, arg] of C1138_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section BN: #1140 Opus C81 T1 (D-builder runtime narrowing) & T5
  // =========================================================================
  // T5: direct qualified generic record variant constructor (`ok: 1` 3-way)
  for (const specs of [false, true]) {
    const tag = specs ? "specs" : "default";
    add(`c1140/t5-qual-rec-var-${tag}`, (b) =>
      run3WayCase(
        b,
        `c1140/t5-qual-rec-var-${tag}`,
        `module BN01\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub type A(a) = | Mk { x: a, y: Int }\npub export fn main(n: Int) -> Int = {\n  let z: A(D) = A.Mk { x: 5, y: 1 }\n  match z { Mk { y, .. } => y, }\n}\n`,
        "main",
        [vInt(3)],
        { isExport: true, specs },
      ),
    );
  }
  // T1: 2-way `taut_interp` + `taut_js` (`pu` / `pu_d` / piped `b |> pu` — frozen Phase 0A rejects all helper calls taking `ArrayBuilder(...)`).
  const C1140_2WAY: Array<[string, string, string, number, string, number]> = [
    [
      "c1140/t1-pu-d-99",
      "BN02",
      `module BN02\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn pu(b: ArrayBuilder(a), v: a) -> () = ArrayBuilder.push(b, v)\npub export fn main(n: Int) -> Int = {\n  let xs = Array.build(fn(b) => { ArrayBuilder.push(b, D.from_int(n))\n    pu(b: b, v: 99) })\n  if Array.get(xs, 1) > D.max { 99 } else { 1 }\n}\n`,
      3,
      "DomainBoundViolation",
      0,
    ],
    [
      "c1140/t1-pipe-pu-d-99",
      "BN03",
      `module BN03\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn pu(b: ArrayBuilder(a), v: a) -> () = ArrayBuilder.push(b, v)\npub export fn main(n: Int) -> Int = {\n  let xs = Array.build(fn(b) => { ArrayBuilder.push(b, D.from_int(n))\n    b |> pu(v: 99) })\n  if Array.get(xs, 1) > D.max { 99 } else { 1 }\n}\n`,
      3,
      "DomainBoundViolation",
      0,
    ],
    [
      "c1140/t1-pu-d-ok",
      "BN04",
      `module BN04\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn pu(b: ArrayBuilder(a), v: a) -> () = ArrayBuilder.push(b, v)\npub export fn main(n: Int) -> Int = {\n  let xs = Array.build(fn(b) => { ArrayBuilder.push(b, D.from_int(n))\n    pu(b: b, v: 5) })\n  if Array.get(xs, 1) > D.max { 99 } else { 1 }\n}\n`,
      3,
      "",
      1,
    ],
    [
      "c1140/t1-pud-d-99",
      "BN05",
      `module BN05\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn pud(b: ArrayBuilder(D), v: D) -> () = ArrayBuilder.push(b, v)\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let xs = Array.build(fn(b) => { ArrayBuilder.push(b, q)\n    pud(b: b, v: q + q) })\n  if Array.get(xs, 1) > D.max { 99 } else { 1 }\n}\n`,
      6,
      "DomainBoundViolation",
      0,
    ],
  ];
  for (const [id, modName, src, arg, expTrap, expVal] of C1140_2WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, async (b) => {
        const evFlags = ["__diff-eval", "--stdin", "--fn", `${modName}.main`, "--args", JSON.stringify([{ k: "Int", v: arg }])];
        if (!specs) evFlags.push("--no-contracts");
        const ev = spawnSync(b, evFlags, { input: src, encoding: "utf8" });
        assertEq(ev.status, 0, `${id}-${tag}: __diff-eval failed`);
        const evRes = JSON.parse(ev.stdout.trim()) as { status: string; kind?: string; value?: { v: string } };
        if (expTrap) {
          assertEq(evRes.status, "trap", `${id}-${tag}: interp status mismatch`);
          assertEq(evRes.kind, expTrap, `${id}-${tag}: interp trap mismatch`);
        } else {
          assertEq(evRes.status, "ok", `${id}-${tag}: interp status mismatch`);
          assertEq(evRes.value?.v, String(expVal), `${id}-${tag}: interp value mismatch`);
        }
        const outDir = mkdtempSync(join(tmpdir(), "taut_bn_"));
        tempDirs.push(outDir);
        const jsFlags = specs ? ["build", "--js", "--runtime-check-specs", "--stdin", "--out", outDir] : ["build", "--js", "--stdin", "--out", outDir];
        const bp = spawnSync(b, jsFlags, { input: src, encoding: "utf8" });
        assertEq(bp.status, 0, `${id}-${tag}: build --js failed: ${bp.stderr || bp.stdout}`);
        const jm = (await import(pathToFileURL(join(outDir, `${modName}.mjs`)).href)) as { main: (x: number) => { ok: boolean; value: unknown } };
        let caughtKind = "";
        let retVal: unknown = null;
        try { retVal = jm.main(arg); } catch (e) { caughtKind = (e as { kind?: string }).kind ?? String(e); }
        assertEq(caughtKind, expTrap, `${id}-${tag}: JS trap mismatch`);
        if (!expTrap) assertEq((retVal as { ok: boolean; value: unknown }).value, expVal, `${id}-${tag}: JS value mismatch`);
      });
    }
  }

  // =========================================================================
  // Section BO: #1144 Astra C81 (C81-1, C81-3, C81-10) & Neon C81 (C81-2, C81-3, C81-5, C81-7)
  // =========================================================================
  const C1144_3WAY: Array<[string, string, number]> = [
    ["c1144/c81-1-shared-mk-oob", `module BO01\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub type A = | Mk { x: Int }\npub type B = | Mk { x: D }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let z: B = Mk { x: q + q }\n  match z { Mk { x } => if x > D.max { 99 } else { 1 }, }\n}\n`, 6],
    ["c1144/c81-1-shared-mk-ok", `module BO02\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub type A = | Mk { x: Int }\npub type B = | Mk { x: D }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let z: B = Mk { x: q + q }\n  match z { Mk { x } => if x > D.max { 99 } else { 1 }, }\n}\n`, 3],
    ["c1144/c81-3-arr-get-oob", `module BO03\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let z: D = Array.get([q + q, q], 1)\n  1\n}\n`, 6],
    ["c1144/c81-3-arr-get-div0", `module BO04\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let z: D = Array.get([q + q], 1 / (n - n))\n  1\n}\n`, 6],
    ["c1144/c81-3-arr-get-idx2", `module BO05\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let z: D = Array.get([q + q], 2)\n  1\n}\n`, 6],
    ["c1144/c81-10-dir-map-oob", `module BO06\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let z: Array(D) = Array.map([n, 0], fn(i) => if i == 0 { q + q } else { q / (q - q) })\n  Array.len(z)\n}\n`, 6],
    ["c1144/c81-10-pipe-map-oob", `module BO07\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let z: Array(D) = [n, 0] |> Array.map(fn(i) => if i == 0 { q + q } else { q / (q - q) })\n  Array.len(z)\n}\n`, 6],
    ["c1144/c81-10-id-dir-map-div0", `module BO08\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let z: Array(D) = id(v: Array.map([n, 0], fn(i) => if i == 0 { q / (q - q) } else { q + q }))\n  Array.len(z)\n}\n`, 6],
    ["c1144/c81-10-id-pipe-map-div0", `module BO09\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let z: Array(D) = id(v: [n, 0] |> Array.map(fn(i) => if i == 0 { q / (q - q) } else { q + q }))\n  Array.len(z)\n}\n`, 6],
    ["c1144/c81-5-p21-pipe-id-oob", `module BO10\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub struct Box(a) { val: a }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let y: Box(RC) = Box { val: RC { v: (q + q, 1 / (n - n)) } } |> id()\n  1\n}\n`, 6],
    ["c1144/c81-3-neon-f2-rec-div0", `module BO11\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\nfn f2(x: a, y: D) -> Int = 1\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 0 }\n  f2(x: (1, { ..r, a: q + q, b: 1 / (n - n) }), y: 5)\n}\n`, 6],
    ["c1144/c81-2-neon-box-spread-oob", `module BO12\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub struct Box(a) { val: a }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let b0 = Box { val: RC { v: (q, 1) } }\n  let y: Box(RC) = id(v: Box { ..b0, val: RC { v: (q + q, 1 / (n - n)) } })\n  1\n}\n`, 6],
    ["c1144/c81-7-neon-qual-w-oob", `module BO13\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub type Wrap(a) = | W(a)\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let y: Wrap(RC) = id(v: Wrap.W(RC { v: (q + q, 1 / (n - n)) }))\n  1\n}\n`, 6],
  ];
  for (const [id, src, arg] of C1144_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }
  // #1154: Annotated bare error record variant resolves to exact error owner `BP01.F.Bad` (not `BP01.E.Bad`).
  for (const specs of [false, true]) {
    const tag = specs ? "specs" : "default";
    add(`c1154/c8111-err-f-annotated-${tag}`, async (b) => {
      const src = `module BP01\nlevel L1\nrealm shared\npub error E = | Bad { x: Int }\npub error F = | Bad { x: Int }\npub export fn main(n: Int) -> Int fails F = {\n  let z: F = Bad { x: n }\n  fail z\n}\n`;
      const evFlags = ["__diff-eval", "--stdin", "--fn", "BP01.main", "--args", JSON.stringify([{ k: "Int", v: 5 }])];
      if (!specs) evFlags.push("--no-contracts");
      const ev = spawnSync(b, evFlags, { input: src, encoding: "utf8" });
      assertEq(ev.status, 0, `c8111-err-f-annotated-${tag}: __diff-eval failed`);
      const evRes = JSON.parse(ev.stdout.trim()) as { status: string; error?: { owner?: string; tag?: string } };
      assertEq(evRes.status, "fail", `c8111-err-f-annotated-${tag}: interp status mismatch`);
      assertEq(evRes.error?.owner, "BP01.F", `c8111-err-f-annotated-${tag}: interp owner mismatch`);
      assertEq(evRes.error?.tag, "Bad", `c8111-err-f-annotated-${tag}: interp tag mismatch`);
      const outDir = mkdtempSync(join(tmpdir(), "taut_bp_"));
      tempDirs.push(outDir);
      const jsFlags = specs ? ["build", "--js", "--runtime-check-specs", "--stdin", "--out", outDir] : ["build", "--js", "--stdin", "--out", outDir];
      const bp = spawnSync(b, jsFlags, { input: src, encoding: "utf8" });
      assertEq(bp.status, 0, `c8111-err-f-annotated-${tag}: build --js failed: ${bp.stderr || bp.stdout}`);
      const jm = (await import(pathToFileURL(join(outDir, "BP01.mjs")).href)) as { main: (x: number) => { ok: boolean; error?: { kind?: string } } };
      const r = jm.main(5);
      assertEq(r.ok, false, `c8111-err-f-annotated-${tag}: JS ok mismatch`);
      assertEq(r.error?.kind, "BP01.F.Bad", `c8111-err-f-annotated-${tag}: JS error kind mismatch`);
    });
  }

  // =========================================================================
  // Section BP: #1164 Opus U2–U5 Single-Source-of-Truth `expr_hint_only` Matrix (23 cases, 3-way)
  // =========================================================================
  const U2U5_PRELUDE = `level L1\nrealm shared\npub domain D = Int in 0..=10\npub struct Box(a) { val: a }\npub struct RC { v: (D, Int) }\npub type Wrap(a) = | WR { f: a }\nfn id(v: a) -> a = v\nfn app(v: a) -> Int = 99\nfn cnt2(v: a, w: a) -> Int = 99\nfn snd(v: a, w: a) -> a = w\n`;
  const U2U5_3WAY: Array<[string, string]> = [
    ["c1164/u2-app-sp", `let q = D.from_int(n)\n  let r = { a: q }\n  app(v: { ..r, a: q + q })`],
    ["c1164/u2-app-box-sp", `let q = D.from_int(n)\n  let r = { a: q }\n  app(v: Box { val: { ..r, a: q + q } })`],
    ["c1164/u2-id-id-sp", `let q = D.from_int(n)\n  let r = { a: q }\n  let _ = id(v: id(v: { ..r, a: q + q }))\n  99`],
    ["c1164/u2-id-id-sp-tup", `let q = D.from_int(n)\n  let r = { a: (q, 1) }\n  let _ = id(v: id(v: { ..r, a: (q + q, 1) }))\n  99`],
    ["c1164/u2-id-id-wr-sp", `let q = D.from_int(n)\n  let r = { a: q }\n  let _ = id(v: id(v: WR { f: { ..r, a: q + q } }))\n  99`],
    ["c1164/u2-id-id-box-sp", `let q = D.from_int(n)\n  let r = { a: q }\n  let _ = id(v: id(v: Box { val: { ..r, a: q + q } }))\n  99`],
    ["c1164/u3-cnt2-dir", `let q = D.from_int(n)\n  cnt2(v: (q, 1), w: (q + q, 1 / (n - n)))`],
    ["c1164/u3-cnt2-pipe", `let q = D.from_int(n)\n  (q, 1) |> cnt2(w: (q + q, 1 / (n - n)))`],
    ["c1164/u3-snd-sp", `let q = D.from_int(n)\n  let r = { a: q }\n  let _x: { a: D } = snd(v: { a: q }, w: { ..r, a: q + q })\n  99`],
    ["c1164/u4-dir-tup", `let q = D.from_int(n)\n  let r = { a: q }\n  let _ = ({ ..r, a: q + q }, 1)\n  99`],
    ["c1164/u4-dir-arr", `let q = D.from_int(n)\n  let r = { a: q }\n  let _ = [{ ..r, a: q + q }]\n  99`],
    ["c1164/u4-dir-rec", `let q = D.from_int(n)\n  let r = { a: q }\n  let _ = { p: { ..r, a: q + q } }\n  99`],
    ["c1164/u4-dir-blk-if", `let q = D.from_int(n)\n  let r = { a: q }\n  let _ = {\n    let k = 1\n    if n > 0 { { ..r, a: q + q } } else { r }\n  }\n  99`],
    ["c1164/u4-id-tup", `let q = D.from_int(n)\n  let r = { a: q }\n  let _ = id(v: ({ ..r, a: q + q }, 1))\n  99`],
    ["c1164/u4-id-arr", `let q = D.from_int(n)\n  let r = { a: q }\n  let _ = id(v: [{ ..r, a: q + q }])\n  99`],
    ["c1164/u4-id-rec", `let q = D.from_int(n)\n  let r = { a: q }\n  let _ = id(v: { p: { ..r, a: q + q } })\n  99`],
    ["c1164/u4-id-blk-if", `let q = D.from_int(n)\n  let r = { a: q }\n  let _ = id(v: {\n    let k = 1\n    if n > 0 { { ..r, a: q + q } } else { r }\n  })\n  99`],
    ["c1164/u5-dir-if-rc", `let q = D.from_int(n)\n  let r0 = RC { v: (q, 0) }\n  let _ = if n > 0 { RC { v: (q + q, 1 / (n - n)) } } else { r0 }\n  99`],
    ["c1164/u5-dir-arr-rc", `let q = D.from_int(n)\n  let _ = [RC { v: (q + q, 1 / (n - n)) }]\n  99`],
    ["c1164/u5-dir-sp-tup", `let q = D.from_int(n)\n  let r = { a: (q, 0) }\n  let _ = { ..r, a: (q + q, 1 / (n - n)) }\n  99`],
    ["c1164/u5-id-if-rc", `let q = D.from_int(n)\n  let r0 = RC { v: (q, 0) }\n  let _ = id(v: if n > 0 { RC { v: (q + q, 1 / (n - n)) } } else { r0 })\n  99`],
    ["c1164/u5-id-arr-rc", `let q = D.from_int(n)\n  let _ = id(v: [RC { v: (q + q, 1 / (n - n)) }])\n  99`],
    ["c1164/u5-id-sp-tup", `let q = D.from_int(n)\n  let r = { a: (q, 0) }\n  let _ = id(v: { ..r, a: (q + q, 1 / (n - n)) })\n  99`],
  ];
  for (let ui = 0; ui < U2U5_3WAY.length; ui++) {
    const [id, body] = U2U5_3WAY[ui]!;
    const modName = `BQ${String(ui + 1).padStart(2, "0")}`;
    const src = `module ${modName}\n${U2U5_PRELUDE}pub export fn main(n: Int) -> Int = {\n  ${body}\n}\n`;
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(6)], { isExport: true, specs }));
    }
  }
  // #1174: `pipe_left` evaluates under unnarrowed `expected = NO_TYPE` (matching `check_pipe_call`).
  const PIPE_LHS_PRELUDE = `${U2U5_PRELUDE}fn ftup(x: (D, Int)) -> Int = 1\nfn grec(x: { a: D, b: Int }) -> Int = 1\n`;
  const PIPE_LHS_3WAY: Array<[string, string]> = [
    ["c1174/pipe-id-tup-div0", `let q = D.from_int(n)\n  let _x: (D, Int) = (q + q, 1 / (n - n)) |> id()\n  1`],
    ["c1174/pipe-id-rec-div0", `let q = D.from_int(n)\n  let _x: { a: D, b: Int } = { a: q + q, b: 1 / (n - n) } |> id()\n  1`],
    ["c1174/pipe-nong-tup-div0", `let q = D.from_int(n)\n  (q + q, 1 / (n - n)) |> ftup()`],
    ["c1174/pipe-nong-rec-div0", `let q = D.from_int(n)\n  { a: q + q, b: 1 / (n - n) } |> grec()`],
    ["c1174/pipe-id-p21-oob", `let q = D.from_int(n)\n  let _x: Box(RC) = Box { val: RC { v: (q + q, 1 / (n - n)) } } |> id()\n  1`],
    ["c1174/pipe-id-sp-tup-oob", `let q = D.from_int(n)\n  let r = { a: (q, 0) }\n  let _x: { a: (D, Int) } = { ..r, a: (q + q, 1 / (n - n)) } |> id()\n  1`],
  ];
  for (let pi = 0; pi < PIPE_LHS_3WAY.length; pi++) {
    const [id, body] = PIPE_LHS_3WAY[pi]!;
    const modName = `BR${String(pi + 1).padStart(2, "0")}`;
    const src = `module ${modName}\n${PIPE_LHS_PRELUDE}pub export fn main(n: Int) -> Int = {\n  ${body}\n}\n`;
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(6)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section BS: #1187 Commit 82 Review Fixes (Astra/Neon C82-2..C82-13, 3-way)
  // =========================================================================
  const C82_3WAY: Array<[string, string, string, number]> = [
    // C82-2: Shared bare ADT/Error constructors (first-declared owner) + B08 qualified catch
    [
      "c1187/c82-2-b01-adt-tup-first",
      "BS01",
      `module BS01\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub type B = | Mk(D, Int)\npub type A = | Mk(Int, Int)\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z: B = Mk(q + q, 1 / (n - n))\n  1\n}\n`,
      6,
    ],
    [
      "c1187/c82-2-b02-adt-rec-first",
      "BS02",
      `module BS02\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub type B = | Mk { x: D, y: Int }\npub type A = | Mk { x: Int, y: Int }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z: B = Mk { x: q + q, y: 1 / (n - n) }\n  1\n}\n`,
      6,
    ],
    [
      "c1187/c82-2-b03-err-rec-first",
      "BS03",
      `module BS03\nlevel L1\nrealm shared\npub error E = | Bad { x: Int }\npub error F = | Bad { x: Int }\npub export fn main(n: Int) -> Int fails E = {\n  let z: E = Bad { x: n }\n  fail z\n}\n`,
      5,
    ],
    [
      "c1187/c82-2-b04-err-tup-first",
      "BS04",
      `module BS04\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub error E = | Bad(D)\npub error F = | Bad(Int)\npub export fn main(n: Int) -> Int fails E = {\n  let q = D.from_int(n)\n  let z: E = Bad(q + q)\n  fail z\n}\n`,
      6,
    ],
    [
      "c1187/c82-2-b05-err-nullary-first",
      "BS05",
      `module BS05\nlevel L1\nrealm shared\npub error E = | Boom\npub error F = | Boom\npub export fn main(n: Int) -> Int fails E = {\n  let z: E = Boom\n  fail z\n}\n`,
      5,
    ],
    [
      "c1187/c82-2-b08-catch-f",
      "BS06",
      `module BS06\nlevel L1\nrealm shared\npub error E = | Bad(Int)\npub error F = | Bad(Int)\nfn boom(n: Int) -> Int fails { E, F } = if n > 0 { fail F.Bad(n) } else { fail E.Bad(n) }\npub export fn main(n: Int) -> Int = try { boom(n: n)? } catch { E.Bad(x) => 100 + x, F.Bad(x) => 200 + x, }\n`,
      5,
    ],
    [
      "c1187/c82-2-b08-catch-e",
      "BS07",
      `module BS07\nlevel L1\nrealm shared\npub error E = | Bad(Int)\npub error F = | Bad(Int)\nfn boom(n: Int) -> Int fails { E, F } = if n > 0 { fail F.Bad(n) } else { fail E.Bad(n) }\npub export fn main(n: Int) -> Int = try { boom(n: n)? } catch { E.Bad(x) => 100 + x, F.Bad(x) => 200 + x, }\n`,
      -5,
    ],
    [
      "c1187/c82-2-b09-adt-nullary-first",
      "BS08",
      `module BS08\nlevel L1\nrealm shared\npub type A = | Z\npub type B = | Z\npub export fn main(n: Int) -> Int = {\n  let z: A = Z\n  match z { Z => 42, }\n}\n`,
      6,
    ],
    [
      "c1187/c82-2-x03-big-small-tup",
      "BS09",
      `module BS09\nlevel L1\nrealm shared\npub domain Big = Int in 0..=100\npub domain Small = Int in 0..=5\npub type B = | Mk(Big)\npub type A = | Mk(Small)\npub export fn main(n: Int) -> Int = {\n  let bg = Big.from_int(n)\n  let z: B = Mk(bg + bg)\n  match z { Mk(x) => if x > 10 { 2 } else { 1 }, }\n}\n`,
      6,
    ],
    // C82-3 / X06: unannotated TryCatch & containers around record spread
    [
      "c1187/c82-3-x06-try-spread-ok99",
      "BS10",
      `module BS10\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub error Boom = | Boom\nfn may(n: Int) -> Int fails Boom = if n < 0 { fail Boom } else { n }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let o = try { let _ = may(n: n)?\n    { ..r, a: q + q } } catch { Boom => r, }\n  if o.a > D.max { 99 } else { 1 }\n}\n`,
      6,
    ],
    [
      "c1187/c82-3-x06-try-spread-div0",
      "BS11",
      `module BS11\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub error Boom = | Boom\nfn may(n: Int) -> Int fails Boom = if n < 0 { fail Boom } else { n }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let o = try { let _ = may(n: n)?\n    { ..r, a: q + q, b: 1 / (n - n) } } catch { Boom => r, }\n  if o.a > D.max { 99 } else { 1 }\n}\n`,
      6,
    ],
    [
      "c1187/c82-3-unann-box-wr-w-sp",
      "BS12",
      `module BS12\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct Box(a) { val: a }\npub type WrapR(a) = | WR { f: a }\npub type Wrap(a) = | W(a)\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x1 = (Box { val: { ..r, a: q + q } }, 1)\n  let x2 = [WR { f: { ..r, a: q + q } }]\n  let x3 = { p: W({ ..r, a: q + q }) }\n  if x1.0.val.a > D.max { 99 } else { 1 }\n}\n`,
      6,
    ],
    // C82-4 / C82-6 / B24: Array.get element-1 trap order
    [
      "c1187/c82-6-b24-arrget-elem1-div0",
      "BS13",
      `module BS13\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z: D = Array.get([q + q, q / (q - q)], 0)\n  1\n}\n`,
      6,
    ],
    [
      "c1187/c82-6-arrget-idx-div0-oob",
      "BS14",
      `module BS14\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z: D = Array.get([q + q], 1 / (n - n))\n  1\n}\n`,
      6,
    ],
    // C82-5 / X01: qualified record-variant WrapR.WR under id(v: ...)
    [
      "c1187/c82-5-wrapr-qual-id-oob",
      "BS15",
      `module BS15\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub type WrapR(a) = | WR { val: a }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _y: WrapR(RC) = id(v: WrapR.WR { val: RC { v: (q + q, 1 / (n - n)) } })\n  1\n}\n`,
      6,
    ],
    // C82-10 / C82-11: qualified tuple ctor & shared nullary ctor
    [
      "c1187/c82-10-qual-b-mk",
      "BS16",
      `module BS16\nlevel L1\nrealm shared\npub type A = | Mk(Int)\npub type B = | Mk(Int)\npub export fn main(n: Int) -> Int = {\n  let z = B.Mk(n)\n  match z { Mk(x) => x, }\n}\n`,
      7,
    ],
    [
      "c1187/c82-11-shared-nullary-b",
      "BS17",
      `module BS17\nlevel L1\nrealm shared\npub type A = | Mk\npub type B = | Mk\npub export fn main(n: Int) -> Int = {\n  let z: B = Mk\n  match z { Mk => 11, }\n}\n`,
      7,
    ],
    // C82-7 / C82-13: piped builtins
    [
      "c1187/c82-7-pipe-arrget-ok",
      "BS18",
      `module BS18\nlevel L1\nrealm shared\nimport Core.Array\npub export fn main(n: Int) -> Int = [n, 2] |> Array.get(0)\n`,
      6,
    ],
    [
      "c1187/c82-7-pipe-arrget-elem1-div0",
      "BS19",
      `module BS19\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z: D = [q + q, q / (q - q)] |> Array.get(0)\n  1\n}\n`,
      6,
    ],
    [
      "c1187/c82-7-pipe-arrget-idx-oob",
      "BS20",
      `module BS20\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z: D = [q + q] |> Array.get(1 / (n - n))\n  1\n}\n`,
      6,
    ],
    [
      "c1187/c82-7-pipe-arr-slice",
      "BS21",
      `module BS21\nlevel L1\nrealm shared\nimport Core.Array\npub export fn main(n: Int) -> Int = Array.len([1, 2, 3] |> Array.slice(start: 0, end: 2))\n`,
      6,
    ],
    [
      "c1187/c82-7-pipe-text-utf8",
      "BS22",
      `module BS22\nlevel L1\nrealm shared\nimport Core.Text\npub export fn main(n: Int) -> Int = "hello" |> Text.utf8_byte_len()\n`,
      6,
    ],
    [
      "c1187/c82-7-pipe-int-div-euc",
      "BS23",
      `module BS23\nlevel L1\nrealm shared\nimport Core.Int\npub export fn main(n: Int) -> Int = n |> Int.div_euclid(rhs: 2)\n`,
      6,
    ],
    // C82-8 & C82-13 part 2: recursive opaque map in `if` + `Pos` coerced to `Int`
    [
      "c1187/c82-8-opaque-map-if-ok",
      "BS24",
      `module BS24\nlevel L1\nrealm shared\nimport Core.Array\npub opaque type Pos = Int\n  invariant self > 0\npub export fn main(n: Int) -> Int = {\n  let p: Pos = 1\n  let xs = if n > 9 { [(p, 1)] } else { Array.map([n], fn(i) => (i, 1)) }\n  Array.len(xs)\n}\n`,
      5,
    ],
    [
      "c1187/c82-8-opaque-map-if-inv",
      "BS25",
      `module BS25\nlevel L1\nrealm shared\nimport Core.Array\npub opaque type Pos = Int\n  invariant self > 0\npub export fn main(n: Int) -> Int = {\n  let p: Pos = 1\n  let xs = if n > 9 { [(p, 1)] } else { Array.map([n], fn(i) => (0 - i, i)) }\n  Array.len(xs)\n}\n`,
      5,
    ],
    [
      "c1187/c82-13-pos-int-if-map",
      "BS26",
      `module BS26\nlevel L1\nrealm shared\nimport Core.Array\npub opaque type Pos = Int\n  invariant self > 0\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let p: Pos = 1\n  let xs: Array(Int) = id(v: Array.map([n], fn(i) => if i > 0 { p } else { 1 }))\n  Array.get(xs, 0)\n}\n`,
      5,
    ],
  ];
  for (const [id, _mn, src, arg] of C82_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }
  // C82-9 / X12: contract-mode Array.get must NOT prematurely narrow arg 0.
  add("c1187/c82-9-arrget-req-specs", (b) =>
    run3WayCase(
      b,
      "c1187/c82-9-arrget-req-specs",
      `module BS27\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int\n  requires {\n    let z: D = Array.get([D.max + D.max, D.max], 1)\n    z <= D.max\n  }\n= 1\n`,
      "main",
      [vInt(6)],
      { isExport: true, specs: true },
    ),
  );
  add("c1187/c82-9-arrget-ens-specs", (b) =>
    run3WayCase(
      b,
      "c1187/c82-9-arrget-ens-specs",
      `module BS28\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int\n  ensures {\n    let q = D.from_int(n)\n    let z: D = Array.get([q + q], 1 / (n - n))\n    z >= 0\n  }\n= 1\n`,
      "main",
      [vInt(6)],
      { isExport: true, specs: true },
    ),
  );

  // =========================================================================
  // Section BT: #1207 Neon Commit 83 Review Fixes (C83-2, C83-4, C83-5, C83-6, 3-way)
  // =========================================================================
  const C83_3WAY: Array<[string, string, number]> = [
    // C83-2: `check_array_map` must not leak `hint_only` into nominal callback bodies (`R28`).
    [
      "c1207/c83-2-r28-dir-rc",
      `module BT01\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _xs: Array(RC) = id(v: Array.map([n], fn(i) => RC { v: (q + q, 1 / (i - i)) }))\n  1\n}\n`,
      6,
    ],
    [
      "c1207/c83-2-r28-pipe-rc",
      `module BT02\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _xs: Array(RC) = id(v: [n] |> Array.map(fn(i) => RC { v: (q + q, 1 / (i - i)) }))\n  1\n}\n`,
      6,
    ],
    [
      "c1207/c83-2-r28-dir-box-rc",
      `module BT03\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub struct Box(a) { val: a }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _xs: Array(Box(RC)) = id(v: Array.map([n], fn(i) => Box { val: RC { v: (q + q, 1 / (i - i)) } }))\n  1\n}\n`,
      6,
    ],
    [
      "c1207/c83-2-r28-dir-wr-rc",
      `module BT04\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub type WrapR(a) = | WR { f: a }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _xs: Array(WrapR(RC)) = id(v: Array.map([n], fn(i) => WR { f: RC { v: (q + q, 1 / (i - i)) } }))\n  1\n}\n`,
      6,
    ],
    // C83-4: `ArrayBuilder.push` eager `D~ -> D` narrowing (`B3a`).
    [
      "c1207/c83-4-b3a-dir-push",
      `module BT05\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _xs: Array(D) = Array.build(fn(b) => { ArrayBuilder.push(b, q + q)\n    let _ = 1 / (n - n)\n    () })\n  1\n}\n`,
      6,
    ],
    [
      "c1207/c83-4-b3a-pipe-push",
      `module BT06\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _xs: Array(D) = Array.build(fn(b) => { b |> ArrayBuilder.push(q + q)\n    let _ = 1 / (n - n)\n    () })\n  1\n}\n`,
      6,
    ],
    [
      "c1207/c83-4-b3a-tup-push",
      `module BT07\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _xs: Array((D, Int)) = Array.build(fn(b) => { ArrayBuilder.push(b, (q + q, 1 / (n - n)))\n    () })\n  1\n}\n`,
      6,
    ],
    // C83-5: bare 1-arg piped builtins without `()`.
    [
      "c1207/c83-5-bare-text-utf8",
      `module BT08\nlevel L1\nrealm shared\nimport Core.Text\npub export fn main(n: Int) -> Int = "hello" |> Text.utf8_byte_len\n`,
      6,
    ],
    [
      "c1207/c83-5-bare-arr-len",
      `module BT09\nlevel L1\nrealm shared\nimport Core.Array\npub export fn main(n: Int) -> Int = [1, 2] |> Array.len\n`,
      6,
    ],
    [
      "c1207/c83-5-bare-builder-len",
      `module BT10\nlevel L1\nrealm shared\nimport Core.Array\npub export fn main(n: Int) -> Int = {\n  let xs = Array.build(fn(b) => { b |> ArrayBuilder.push(n)\n    let k = b |> ArrayBuilder.len\n    b |> ArrayBuilder.push(k) })\n  Array.get(xs, 1)\n}\n`,
      6,
    ],
    [
      "c1207/c83-5-bare-text-empty",
      `module BT11\nlevel L1\nrealm shared\nimport Core.Text\npub export fn main(n: Int) -> Int = if ("" |> Text.is_empty) { 1 } else { 0 }\n`,
      6,
    ],
    // C83-6: `else if`, `match`, compound `(p, 1)` opaque coercion + `ErrorSet` nullary `fail Boom`.
    [
      "c1207/c83-6-elif-opaque-map",
      `module BT12\nlevel L1\nrealm shared\nimport Core.Array\npub opaque type Pos = Int\n  invariant self > 0\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let p: Pos = 1\n  let xs: Array(Int) = id(v: Array.map([n], fn(i) => if i > 9 { 2 } else if i > 0 { p } else { 3 }))\n  Array.get(xs, 0)\n}\n`,
      5,
    ],
    [
      "c1207/c83-6-match-opaque-map",
      `module BT13\nlevel L1\nrealm shared\nimport Core.Array\npub opaque type Pos = Int\n  invariant self > 0\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let p: Pos = 1\n  let xs: Array(Int) = id(v: Array.map([n], fn(i) => match i { 5 => p, _ => 3, }))\n  Array.get(xs, 0)\n}\n`,
      5,
    ],
    [
      "c1207/c83-6-compound-tup-opaque-map",
      `module BT14\nlevel L1\nrealm shared\nimport Core.Array\npub opaque type Pos = Int\n  invariant self > 0\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let p: Pos = 1\n  let xs: Array((Int, Int)) = id(v: Array.map([n], fn(i) => if i > 0 { (p, 1) } else { (2, 1) }))\n  (Array.get(xs, 0)).0 + (Array.get(xs, 0)).1\n}\n`,
      5,
    ],
    [
      "c1207/c83-6-fail-boom-errorset",
      `module BT15\nlevel L1\nrealm shared\npub type A = | Boom\npub error E = | Boom\npub error F = | Other\nfn go(n: Int) -> Int fails { E, F } = if n > 0 { fail Boom } else { fail Other }\npub export fn main(n: Int) -> Int = try { go(n: n)? } catch { E.Boom => 77, F.Other => 88, }\n`,
      5,
    ],
  ];
  for (const [id, src, arg] of C83_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section BU: #1222 Opus V2–V5 & Astra C83-4..C83-8 (3-way)
  // =========================================================================
  const C84_3WAY: Array<[string, string, number]> = [
    // Opus V2: `Array.map` callback must NOT inherit outer `hint_only`.
    [
      "c1222/v2-map-spread-dir",
      `module BU01\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let _x = (Array.map([n], fn(k) => { ..r, a: q + q }), 1)\n  99\n}\n`,
      6,
    ],
    [
      "c1222/v2-map-spread-pipe",
      `module BU02\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let _x = ([n] |> Array.map(fn(k) => { ..r, a: q + q }), 1)\n  99\n}\n`,
      6,
    ],
    [
      "c1222/v2-map-if-spread",
      `module BU03\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let _x = if n > 0 { Array.map([n], fn(k) => { ..r, a: q + q }) } else { [r] }\n  99\n}\n`,
      6,
    ],
    // Opus V3 / Astra C83-8: qualified record variants.
    [
      "c1222/v3-qual-wr-sp-ok99",
      `module BU04\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub type WrapR(a) = | WR { f: a }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let _x = (WrapR.WR { f: { ..r, a: q + q } }, 1)\n  99\n}\n`,
      6,
    ],
    [
      "c1222/v3-qual-w-id-div0",
      `module BU05\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub type W(a) = | Mk { x: a }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { v: (q, 0) }\n  let _z: W({ v: (D, Int) }) = id(v: W.Mk { x: { ..r, v: (q + q, 1 / (n - n)) } })\n  1\n}\n`,
      6,
    ],
    [
      "c1222/v3-qual-wrapr-rc-oob",
      `module BU06\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub type WrapR(a) = | WR { val: a }\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _y: WrapR(RC) = id(v: WrapR.WR { val: RC { v: (q + q, 1 / (n - n)) } })\n  1\n}\n`,
      6,
    ],
    // Opus V4: shared nullary `Z` in unannotated `if`.
    [
      "c1222/v4-if-b-mk-z",
      `module BU07\nlevel L1\nrealm shared\npub type A = | Mk(Int) | Z\npub type B = | Mk(Int) | Z\nfn tb(b: B) -> Int = match b { Mk(x) => x, Z => 42, }\npub export fn main(n: Int) -> Int = {\n  let z = if n > 0 { B.Mk(n) } else { Z }\n  tb(b: z)\n}\n`,
      -5,
    ],
    // Opus V5: all 5 annotated trap-order cases.
    [
      "c1222/v5-arr1-tup",
      `module BU08\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: Array((D, Int)) = [(q + q, 1 / (n - n))]\n  1\n}\n`,
      6,
    ],
    [
      "c1222/v5-ret-rec-tup",
      `module BU09\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\nfn f(n: Int) -> { p: (D, Int) } = {\n  let q = D.from_int(n)\n  { p: (q + q, 1 / (n - n)) }\n}\npub export fn main(n: Int) -> Int = {\n  let _r = f(n: n)\n  1\n}\n`,
      6,
    ],
    [
      "c1222/v5-arrget-rc",
      `module BU10\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: RC = Array.get([RC { v: (q + q, 1 / (n - n)) }], 0)\n  1\n}\n`,
      6,
    ],
    [
      "c1222/v5-fold-init",
      `module BU11\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: (D, Int) = Array.fold([1], init: (q + q, 1 / (n - n)), step: fn(acc, x) => acc)\n  1\n}\n`,
      6,
    ],
    [
      "c1222/v5-slice-rc",
      `module BU12\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: Array(RC) = Array.slice([RC { v: (q + q, 1 / (n - n)) }], start: 0, end: 1)\n  1\n}\n`,
      6,
    ],
    // Astra C83-4: `Array.get` domain check inside `Array.map` callback.
    [
      "c1222/c83-4-map-arrget-dir",
      `module BU13\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { x: q }\n  let _z: Array({ x: D }) = Array.map([n], fn(i) => Array.get([{ ..r, x: q + q }, r], 1))\n  7\n}\n`,
      6,
    ],
    [
      "c1222/c83-4-map-arrget-pipe",
      `module BU14\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { x: q }\n  let _z: Array({ x: D }) = Array.map([n], fn(i) => [{ ..r, x: q + q }, r] |> Array.get(1))\n  7\n}\n`,
      6,
    ],
    // Astra C83-5: `Array.get` inside `hint_only` `id(v: if/match ...)`.
    [
      "c1222/c83-5-id-if-arrget",
      `module BU15\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z: D = id(v: if n > 0 { Array.get([q + q, q], 1) } else { q })\n  7\n}\n`,
      6,
    ],
    [
      "c1222/c83-5-id-match-arrget",
      `module BU16\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z: D = id(v: match n { 6 => Array.get([q + q, q], 1), _ => q, })\n  7\n}\n`,
      6,
    ],
    // Astra C83-6: `if`/`match`/2nd array elem `RC` trap order (`DivByZero`).
    [
      "c1222/c83-6-if-rc-2nd",
      `module BU17\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z = if n == 0 { RC { v: (q, n) } } else { RC { v: (q + q, 1 / (n - n)) } }\n  1\n}\n`,
      6,
    ],
    [
      "c1222/c83-6-match-rc-2nd",
      `module BU18\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z = match n { 0 => RC { v: (q, n) }, _ => RC { v: (q + q, 1 / (n - n)) }, }\n  1\n}\n`,
      6,
    ],
    [
      "c1222/c83-6-arr-rc-2nd",
      `module BU19\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z = [RC { v: (q, n) }, RC { v: (q + q, 1 / (n - n)) }]\n  1\n}\n`,
      6,
    ],
    // Astra C83-7: piped `Array.slice` on `RC` array.
    [
      "c1222/c83-7-arr-slice-rc-pipe",
      `module BU20\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: Array(RC) = [RC { v: (q + q, 1 / (n - n)) }] |> Array.slice(start: 0, end: 1)\n  1\n}\n`,
      6,
    ],
  ];
  for (const [id, src, arg] of C84_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // =========================================================================
  // Section BV: Commit 85 (#1238–#1259) Neon B1–B6, Opus B2–B5, Astra §3–§4
  // =========================================================================
  const C85_3WAY: Array<[string, string, number]> = [
    // B1 / Opus B2: TryCatch SSOT (`try_err_tys`) & `ErrorSet` dispatch.
    [
      "c1259/b1a-errorset-collider",
      `module BV01\nlevel L1\nrealm shared\npub error E0 = | Bad(Text)\npub error E1 = | Bad(Int)\nfn f(n: Int) -> Int fails { E1 } = { if n > 0 { fail E1.Bad(7) } else { n } }\nfn wrap(n: Int) -> Int = {\n  try {\n    f(n: n)?\n  } catch {\n    E1.Bad(x) => x,\n  }\n}\npub export fn main(n: Int) -> Int = wrap(n: n)\n`,
      6,
    ],
    [
      "c1259/b1b-field-tail",
      `module BV02\nlevel L1\nrealm shared\npub error E0 = | Bad\npub error E1 = | Bad\npub struct S { x: Int }\nfn mk(n: Int) -> S fails { E1 } = { if n > 0 { fail E1.Bad } else { S { x: n } } }\npub export fn main(n: Int) -> Int = {\n  try {\n    (mk(n: n)?).x\n  } catch {\n    Bad => 7,\n  }\n}\n`,
      6,
    ],
    [
      "c1259/b1b-field-expr",
      `module BV03\nlevel L1\nrealm shared\npub error E0 = | Bad\npub error E1 = | Bad\npub struct S { x: Int }\nfn mk(n: Int) -> S fails { E1 } = { if n > 0 { fail E1.Bad } else { S { x: n } } }\npub export fn main(n: Int) -> Int = {\n  try {\n    let _r = (mk(n: n)?).x\n    9\n  } catch {\n    Bad => 7,\n  }\n}\n`,
      6,
    ],
    [
      "c1259/b1c-closure-cb",
      `module BV04\nlevel L1\nrealm shared\npub error E0 = | Bad\npub error E1 = | Bad\nfn f(n: Int) -> Int fails { E1 } = { if n > 0 { fail E1.Bad } else { n } }\nfn run_cb(cb: fn() -> Int fails { E1 }) -> Int = { try { cb()? } catch { Bad => 7, } }\npub export fn main(n: Int) -> Int = run_cb(cb: fn() => f(n: n)?)\n`,
      6,
    ],
    [
      "c1259/b1d-pipe-f",
      `module BV05\nlevel L1\nrealm shared\npub error E0 = | Bad\npub error E1 = | Bad\nfn f(n: Int) -> Int fails { E1 } = { if n > 0 { fail E1.Bad } else { n } }\npub export fn main(n: Int) -> Int = {\n  try {\n    (n |> f())?\n  } catch {\n    Bad => 7,\n  }\n}\n`,
      6,
    ],
    [
      "c1259/b2-tuple-proj",
      `module BV07\nlevel L1\nrealm shared\npub error E = | Bad\nfn f(n: Int) -> (Int, Int) fails { E } = { if n > 0 { fail E.Bad } else { (n, 9) } }\npub export fn main(n: Int) -> Int = {\n  try { f(n: n)?.0 } catch { Bad => 7, }\n}\n`,
      6,
    ],
    [
      "c1259/b2-struct-field",
      `module BV08\nlevel L1\nrealm shared\npub error E = | Bad\npub struct S { x: Int }\nfn f(n: Int) -> Int fails { E } = { if n > 0 { fail E.Bad } else { n } }\npub export fn main(n: Int) -> Int = {\n  try { (S { x: f(n: n)? }).x } catch { Bad => 7, }\n}\n`,
      6,
    ],
    [
      "c1259/b2-let-fn",
      `module BV09\nlevel L1\nrealm shared\npub error E = | Bad\nfn f(n: Int) -> Int fails { E } = { if n > 0 { fail E.Bad } else { n } }\npub export fn main(n: Int) -> Int = {\n  let h = f\n  try { h(n)? } catch { Bad => 7, }\n}\n`,
      6,
    ],
    // B3: Array.slice pre-slice narrowing.
    [
      "c1259/b3-slice-dir-oob",
      `module BV10\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: Array(D) = Array.slice([q + q, q], start: 1, end: 2)\n  7\n}\n`,
      6,
    ],
    [
      "c1259/b3-slice-pipe-oob",
      `module BV11\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: Array(D) = [q + q, q] |> Array.slice(start: 1, end: 2)\n  7\n}\n`,
      6,
    ],
    [
      "c1259/b3-slice-idx-div0-oob",
      `module BV12\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: Array(D) = Array.slice([q + q, q], start: 1 / (n - n), end: 2)\n  7\n}\n`,
      6,
    ],
    // B4: arbitrary ArrayBuilder receivers.
    [
      "c1259/b4-b-push-oob",
      `module BV13\nlevel L1\nrealm shared\nimport Core.Array\nimport Core.ArrayBuilder\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _xs: Array(D) = Array.build(fn(b) => { b.push(q + q)\n    let _ = 1 / (n - n)\n    () })\n  7\n}\n`,
      6,
    ],
    [
      "c1259/b4-rb-push-oob",
      `module BV14\nlevel L1\nrealm shared\nimport Core.Array\nimport Core.ArrayBuilder\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _xs: Array(D) = Array.build(fn(b) => { let r = { b: b }\n    (r.b).push(q + q)\n    let _ = 1 / (n - n)\n    () })\n  7\n}\n`,
      6,
    ],
    [
      "c1259/b4-hb-push-oob",
      `module BV15\nlevel L1\nrealm shared\nimport Core.Array\nimport Core.ArrayBuilder\npub domain D = Int in 0..=10\npub struct H(a) { b: ArrayBuilder(a) }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _xs: Array(D) = Array.build(fn(b) => { let h = H { b: b }\n    h.b.push(q + q)\n    let _ = 1 / (n - n)\n    () })\n  7\n}\n`,
      6,
    ],
    // B6: first-class Array.* builtins.
    [
      "c1259/b6-map-arr-len",
      `module BV16\nlevel L1\nrealm shared\nimport Core.Array\npub export fn main(n: Int) -> Int = {\n  let xs = Array.map([[1, 2], [n]], Array.len)\n  Array.get(xs, 0)\n}\n`,
      6,
    ],
    [
      "c1259/b6-let-arr-len",
      `module BV17\nlevel L1\nrealm shared\nimport Core.Array\npub export fn main(n: Int) -> Int = {\n  let f: fn(Array(Int)) -> Int = Array.len\n  f([1, 2, n])\n}\n`,
      6,
    ],
    [
      "c1259/b6-let-arr-push",
      `module BV18\nlevel L1\nrealm shared\nimport Core.Array\npub export fn main(n: Int) -> Int = {\n  let _xs = Array.push\n  1\n}\n`,
      6,
    ],
    // Opus B3: Array.fold init: domain check.
    [
      "c1259/opus-b3-fold-init-arg",
      `module BV19\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn tk(v: D) -> Int = 7\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  tk(v: Array.fold([1], init: q + q, step: fn(acc, x) => q))\n}\n`,
      6,
    ],
    // Opus B4: V4 for record variants in unannotated if.
    [
      "c1259/opus-b4-recvar-if",
      `module BV20\nlevel L1\nrealm shared\npub type A = | R { x: Int } | Z\npub type B = | R { x: Int } | Z\npub export fn main(n: Int) -> Int = {\n  let y = if n > 9 { B.Z } else { R { x: n } }\n  match y { B.R { x } => x, B.Z => 0, }\n}\n`,
      6,
    ],
    // Opus B5: all 7 rows.
    [
      "c1259/b5-row1-pipe-fold-init",
      `module BV21\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let _x = ([1] |> Array.fold(init: { ..r, a: q + q }, step: fn(acc, x) => acc), 1)\n  7\n}\n`,
      6,
    ],
    [
      "c1259/b5-row2-unann-push",
      `module BV22\nlevel L1\nrealm shared\nimport Core.Array\nimport Core.ArrayBuilder\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let _xs = Array.build(fn(k) => ArrayBuilder.push(k, { ..r, a: q + q }))\n  7\n}\n`,
      6,
    ],
    [
      "c1259/b5-row3-catch-rc",
      `module BV23\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub error E = | Boom\nfn may(n: Int) -> Int fails { E } = { if n == 6 { fail E.Boom } else { n } }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x = try { RC { v: (D.from_int(may(n: n)?), 1) } } catch { Boom => RC { v: (q + q, 1 / (n - n)) }, }\n  7\n}\n`,
      6,
    ],
    [
      "c1259/b5-row4-box-spread",
      `module BV24\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub struct Box(a) { val: a }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x = (Box { ..Box { val: (q, 1) }, val: (q + q, 1 / (n - n)) }, 1)\n  7\n}\n`,
      6,
    ],
    [
      "c1259/b5-row5-arr-push-lit",
      `module BV25\nlevel L1\nrealm shared\nimport Core.Array\nimport Core.ArrayBuilder\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _xs: Array(Array(D)) = Array.build(fn(k) => ArrayBuilder.push(k, [q + q, D.from_int(1 / (n - n))]))\n  7\n}\n`,
      6,
    ],
    [
      "c1259/b5-row6-ret-map-tup",
      `module BV26\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn ret(q: D, n: Int) -> Array((D, Int)) = Array.map([1], fn(k) => (q + q, 1 / (n - n)))\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x = ret(q: q, n: n)\n  7\n}\n`,
      6,
    ],
    [
      "c1259/b5-row7-fold-step-tup",
      `module BV27\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let p = (Array.fold([1], init: (q, 1), step: fn(acc, x) => (q + q, 1 / (n - n))), 1)\n  p.1\n}\n`,
      6,
    ],
    // Astra §3–§4: record spread override, struct spread eval order, nested/generic Array.map, opaque record callback.
    [
      "c1259/astra-rec-spread-reset",
      `module BV28\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\nfn reset(r: { x: D }) -> { x: Int } = { { ..r, x: 99 } }\npub export fn main(n: Int) -> Int = {\n  let r = { x: D.from_int(n) }\n  reset(r: r).x\n}\n`,
      6,
    ],
    [
      "c1259/astra-struct-spread-arrget",
      `module BV29\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub struct RC { v: (D, Int) }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let rc = RC { v: (q, 1) }\n  let _z: RC = Array.get([RC { ..rc, v: (q + q, 1 / (n - n)) }, rc], 1)\n  7\n}\n`,
      6,
    ],
    [
      "c1259/astra-map-if-id",
      `module BV30\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z: Array(D) = id(v: if n > 0 { Array.map([n, 0], fn(i) => if i == 0 { q / (q - q) } else { q + q }) } else { [q] })\n  7\n}\n`,
      6,
    ],
    [
      "c1259/astra-map-nested-id",
      `module BV31\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _z: Array(Array(D)) = id(v: Array.map([1], fn(_) => Array.map([n, 0], fn(i) => if i == 0 { q / (q - q) } else { q + q })))\n  7\n}\n`,
      6,
    ],
    [
      "c1259/astra-opaque-rec-map",
      `module BV32\nlevel L1\nrealm shared\nimport Core.Array\npub opaque type P = Int\n  invariant self > 0\nfn mk_p(n: Int) -> P = n\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  let _z: Array({ x: Int }) = id(v: Array.map([n], fn(i) => if n > 0 { { x: p } } else { { x: 0 - n } }))\n  7\n}\n`,
      6,
    ],
  ];
  for (const [id, src, arg] of C85_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }
  // Phase 1 extension (`Core.Array.try_map`) — 2-way `taut_interp` vs `taut_js` (`B1e`).
  const b1eTryMapSrc = `module BV06\nlevel L1\nrealm shared\nimport Core.Array\npub error E0 = | Bad\npub error E1 = | Bad\nfn f(x: Int) -> Int fails { E1 } = { if x > 0 { fail E1.Bad } else { x } }\npub export fn main(n: Int) -> Int = {\n  let xs = try {\n    Array.try_map([n], f)?\n  } catch {\n    Bad => [7],\n  }\n  Array.get(xs, 0)\n}\n`;
  for (const specs of [false, true]) {
    const tag = specs ? "specs" : "default";
    add(`c1259/b1e-try-map-${tag}`, async (b) => {
      const projDir = makeTempDir(`c1259-b1e-${tag}-`);
      writeFileSync(join(projDir, "taut.toml"), `[project]\nname = "b1e"\n`);
      mkdirSync(join(projDir, "src"), { recursive: true });
      writeFileSync(join(projDir, "src", "BV06.tt"), b1eTryMapSrc);
      const ir = runTautc(b, ["__diff-eval", projDir, "--fn", "BV06.main", "--args", JSON.stringify([oracleToTagged(vInt(6))]), ...(specs ? [] : ["--no-contracts"])], undefined);
      assertEq(ir.status, 0, `b1e-try-map-${tag}: __diff-eval failed: ${ir.stderr || ir.stdout}`);
      const ij = JSON.parse(ir.stdout.trim()) as EvalOutcome;
      assertEq(ij.status, "ok", `b1e-try-map-${tag}: interp expected ok, got ${ir.stdout.trim()}`);
      assertEq(JSON.stringify(ij.value), JSON.stringify(oracleToTagged(vInt(7))), `b1e-try-map-${tag}: interp expected 7`);
      const outDir = makeTempDir(`c1259-b1e-js-${tag}-`);
      const br = runTautc(b, ["build", "--js", "--no-cache", ...(specs ? ["--runtime-check-specs"] : []), projDir, "--out", outDir], undefined);
      assertEq(br.status, 0, `b1e-try-map-${tag}: build --js failed: ${br.stderr || br.stdout}`);
      const jm = (await import(pathToFileURL(join(outDir, "BV06.mjs")).href)) as Record<string, (...a: unknown[]) => { ok: boolean; value: unknown }>;
      const jr = jm.main!(6);
      assertEq(jr.ok, true, `b1e-try-map-${tag}: JS expected ok`);
      assertEq(jr.value, 7, `b1e-try-map-${tag}: JS expected 7`);
    });
  }

  // =========================================================================
  // Section BW: Commit 86 (#1275–#1288) Neon C1/C3/C5, Astra P0 #2 & §3, Opus R1–R5 & Gap #1
  // =========================================================================
  const C86_3WAY: Array<[string, string, number]> = [
    [
      "c1288/c5-push-fc-dom-oob",
      `module BW01\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D), D) -> Array(D) = Array.push\n  let _xs = f([q], q + q)\n  7\n}\n`,
      6,
    ],
    [
      "c1288/c5-core-arr-len",
      `module BW02\nlevel L1\nrealm shared\nimport Core.Array\npub export fn main(n: Int) -> Int = {\n  let f: fn(Array(Int)) -> Int = Core.Array.len\n  f([1, 2, n])\n}\n`,
      6,
    ],
    [
      "c1288/c5-map-arr-arr-int",
      `module BW03\nlevel L1\nrealm shared\nimport Core.Array\npub export fn main(n: Int) -> Int = {\n  let xs: Array(Int) = Array.map([[1, 2], [n]], Array.len)\n  Array.get(xs, 0)\n}\n`,
      6,
    ],
    [
      "c1288/a2-b-len-prop",
      `module BW04\nlevel L1\nrealm shared\nimport Core.Array\nimport Core.ArrayBuilder\npub export fn main(n: Int) -> Int = {\n  let xs = Array.build(fn(b) => {\n    b.push(b.len)\n  })\n  Array.get(xs, 0)\n}\n`,
      6,
    ],
    [
      "c1288/a2-let-put-b-push",
      `module BW05\nlevel L1\nrealm shared\nimport Core.Array\nimport Core.ArrayBuilder\npub export fn main(n: Int) -> Int = {\n  let xs: Array(Int) = Array.build(fn(b) => {\n    let put = b.push\n    put(n)\n  })\n  Array.get(xs, 0)\n}\n`,
      6,
    ],
    [
      "c1288/a2-pipe-b-push",
      `module BW06\nlevel L1\nrealm shared\nimport Core.Array\nimport Core.ArrayBuilder\npub export fn main(n: Int) -> Int = {\n  let xs: Array(Int) = Array.build(fn(b) => {\n    n |> b.push()\n  })\n  Array.get(xs, 0)\n}\n`,
      6,
    ],
    [
      "c1288/a3-arr-contains-dir",
      `module BW07\nlevel L1\nrealm shared\nimport Core.Array\npub export fn main(n: Int) -> Int = {\n  if Array.contains([n], n) { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1288/a3-arr-contains-fc",
      `module BW08\nlevel L1\nrealm shared\nimport Core.Array\npub export fn main(n: Int) -> Int = {\n  let f: fn(Array(Int), Int) -> Bool = Array.contains\n  if f([n], n) { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1288/a3-mixed-dom-opaque",
      `module BW09\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub opaque type Pos = Int\n  invariant self > 0\nfn mk_p(n: Int) -> Pos = n\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  let q = D.from_int(n)\n  let _z: Array({ x: Int, d: D }) = id(v: Array.map([n], fn(i) => { x: p, d: q }))\n  7\n}\n`,
      6,
    ],
    [
      "c1288/opus-r1-id-fold-dir",
      `module BW10\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _d: D = id(v: Array.fold([1, 2], init: q + q, step: fn(ac, x) => q))\n  61\n}\n`,
      6,
    ],
    [
      "c1288/opus-r2-match-pipe-fold",
      `module BW11\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let _y = match n { 0 => r, _ => [1] |> Array.fold(init: { ..r, a: q + q }, step: fn(ac, x) => r), }\n  6\n}\n`,
      6,
    ],
    [
      "c1288/opus-r4-k-push-if-widen",
      `module BW12\nlevel L1\nrealm shared\nimport Core.Array\nimport Core.ArrayBuilder\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let y: Array({ a: Int, b: Int }) = Array.build(fn(k) => k.push(if n > 0 { { ..r, a: 99 } } else { { a: 1, b: 2 } }))\n  Array.get(y, 0).a\n}\n`,
      6,
    ],
    [
      "c1288/opus-r5-try-catch-widen",
      `module BW13\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub error E = | Boom\nfn mk(n: Int) -> { a: Int, b: Int } fails { E } = { if n > 0 { fail E.Boom } else { { a: 1, b: 2 } } }\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let y: { g: { a: Int, b: Int }, h: Int } = { g: try { mk(n: n)? } catch { Boom => { ..r, a: 99 }, }, h: 1 }\n  y.g.a\n}\n`,
      6,
    ],
    [
      "c1288/opus-gap1-2field-rec",
      `module BW14\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: { g: (D, Int), h: Int } = { g: (q + q, 1 / (n - n)), h: 1 }\n  7\n}\n`,
      6,
    ],
  ];
  for (const [id, src, arg] of C86_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }

  // Multi-module Commit 86 probes (`Neon C1` / `Astra P0 #4`, `Neon C3`, `Opus R3`, default-mode internal `requires`).
  const C86_MULTIMOD: Array<[string, Record<string, string>, string, string, number, number]> = [
    [
      "c1288/c1-local-vs-modA-err",
      {
        "ModA.tt": `module ModA\nlevel L1\nrealm shared\npub error E = | Bad(Int)\npub fn f(n: Int) -> Int fails { E } = { fail E.Bad(n) }\n`,
        "Main.tt": `module Main\nlevel L1\nrealm shared\nimport ModA\npub error E = | Bad(Text)\npub export fn main(n: Int) -> Int = { try { ModA.f(n: n)? } catch { E.Bad(x) => x, } }\n`,
      },
      "Main",
      "main",
      7,
      7,
    ],
    [
      "c1288/c1-modA-vs-modB-err",
      {
        "ModA.tt": `module ModA\nlevel L1\nrealm shared\npub error E = | Bad(Text)\n`,
        "ModB.tt": `module ModB\nlevel L1\nrealm shared\npub error E = | Bad(Int)\npub fn f(n: Int) -> Int fails { E } = { fail E.Bad(n) }\n`,
        "Main.tt": `module Main\nlevel L1\nrealm shared\nimport ModA\nimport ModB\npub export fn main(n: Int) -> Int = { try { ModB.f(n: n)? } catch { E.Bad(x) => x, } }\n`,
      },
      "Main",
      "main",
      7,
      7,
    ],
    [
      "c1288/c1-modA-vs-modB-adt",
      {
        "ModA.tt": `module ModA\nlevel L1\nrealm shared\npub type T = | Mk(Text)\n`,
        "ModB.tt": `module ModB\nlevel L1\nrealm shared\npub type T = | Mk(Int)\npub fn mk(n: Int) -> T = T.Mk(n)\n`,
        "Main.tt": `module Main\nlevel L1\nrealm shared\nimport ModA\nimport ModB\npub export fn main(n: Int) -> Int = { match ModB.mk(n: n) { T.Mk(x) => x, } }\n`,
      },
      "Main",
      "main",
      7,
      7,
    ],
    [
      "c1288/c1-modA-vs-modB-recvar",
      {
        "ModA.tt": `module ModA\nlevel L1\nrealm shared\npub type T = | R { x: Text }\n`,
        "ModB.tt": `module ModB\nlevel L1\nrealm shared\npub type T = | R { x: Int }\npub fn mk(n: Int) -> T = T.R { x: n }\n`,
        "Main.tt": `module Main\nlevel L1\nrealm shared\nimport ModA\nimport ModB\npub export fn main(n: Int) -> Int = { match ModB.mk(n: n) { T.R { x } => x, } }\n`,
      },
      "Main",
      "main",
      7,
      7,
    ],
    [
      "c1288/opus-r3-lib-g-gr-empty",
      {
        "Lib.tt": `module Lib\nlevel L1\nrealm shared\npub type G(a) = | GR { x: a, ys: Array(a) } | GN\n`,
        "Main.tt": `module Main\nlevel L1\nrealm shared\nimport Lib\npub export fn main(n: Int) -> Int = { match (Lib.G.GR { x: n, ys: [] }) { Lib.G.GR { x, ys } => x, Lib.G.GN => 0, } }\n`,
      },
      "Main",
      "main",
      6,
      6,
    ],
  ];
  for (const [id, files, entryMod, fnName, arg, expectVal] of C86_MULTIMOD) {
    add(id, async (b) => {
      const projDir = makeTempDir(`c1288-mm-`);
      writeFileSync(join(projDir, "taut.toml"), `[project]\nname = "c1288"\n`);
      mkdirSync(join(projDir, "src"), { recursive: true });
      for (const [k, v] of Object.entries(files)) writeFileSync(join(projDir, "src", k), v);
      const ir = runTautc(b, ["__diff-eval", projDir, "--fn", `${entryMod}.${fnName}`, "--args", JSON.stringify([oracleToTagged(vInt(arg))])], undefined);
      assertEq(ir.status, 0, `${id}: __diff-eval failed: ${ir.stderr || ir.stdout}`);
      const ij = JSON.parse(ir.stdout.trim()) as EvalOutcome;
      assertEq(ij.status, "ok", `${id}: interp expected ok, got ${ir.stdout.trim()}`);
      assertEq(JSON.stringify(ij.value), JSON.stringify(oracleToTagged(vInt(expectVal))), `${id}: interp value mismatch`);
      const outDir = makeTempDir(`c1288-mm-js-`);
      const br = runTautc(b, ["build", "--js", "--no-cache", projDir, "--out", outDir], undefined);
      assertEq(br.status, 0, `${id}: build --js failed: ${br.stderr || br.stdout}`);
      const jm = (await import(pathToFileURL(join(outDir, `${entryMod}.mjs`)).href)) as Record<string, (...a: unknown[]) => { ok: boolean; value: unknown }>;
      const jr = jm[fnName]!(arg);
      assertEq(jr.ok, true, `${id}: JS expected ok`);
      assertEq(jr.value, expectVal, `${id}: JS value mismatch`);
    });
  }
  // Neon C3: 3-seg cross-module generic record variant under `id(v: ...)` traps `DivByZero` (not `DomainBoundViolation`).
  add("c1288/c3-modA-box-mk-id-div0", async (b) => {
    const projDir = makeTempDir("c1288-c3-");
    writeFileSync(join(projDir, "taut.toml"), `[project]\nname = "c1288c3"\n`);
    mkdirSync(join(projDir, "src"), { recursive: true });
    writeFileSync(join(projDir, "src", "ModA.tt"), `module ModA\nlevel L1\nrealm shared\npub type Box(a) = | Mk { val: a }\n`);
    writeFileSync(join(projDir, "src", "Main.tt"), `module Main\nlevel L1\nrealm shared\nimport ModA\npub domain D = Int in 0..=10\nfn id(v: a) -> a = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let _x: ModA.Box((D, Int)) = id(v: ModA.Box.Mk { val: (q + q, 1 / (n - n)) })\n  7\n}\n`);
    const ir = runTautc(b, ["__diff-eval", projDir, "--fn", "Main.main", "--args", JSON.stringify([oracleToTagged(vInt(6))])], undefined);
    assertEq(ir.status, 0, `c3: __diff-eval failed: ${ir.stderr || ir.stdout}`);
    const ij = JSON.parse(ir.stdout.trim()) as EvalOutcome;
    assertEq(ij.status, "trap", `c3: interp expected trap`);
    assert(isTrapKindCompat("DivByZero", ij.kind), `c3: interp expected DivByZero, got ${ij.kind}`);
    const outDir = makeTempDir("c1288-c3-js-");
    const br = runTautc(b, ["build", "--js", "--no-cache", projDir, "--out", outDir], undefined);
    assertEq(br.status, 0, `c3: build --js failed: ${br.stderr || br.stdout}`);
    const jm = (await import(pathToFileURL(join(outDir, "Main.mjs")).href)) as Record<string, (...a: unknown[]) => unknown>;
    let caught = "";
    try { jm.main!(6); } catch (e) { caught = String((e as { kind?: string; name?: string }).kind ?? (e as { name?: string }).name ?? ""); }
    assert(isTrapKindCompat("DivByZero", caught), `c3: JS expected DivByZero, got ${caught}`);
  });
  // Astra §3: default-mode internal wrapper does NOT enforce `requires Array.len(xs) <= 1` when `!runtime_check_specs`.
  add("c1288/a3-internal-req-default-vs-specs", async (b) => {
    const projDir = makeTempDir("c1288-req-");
    writeFileSync(join(projDir, "taut.toml"), `[project]\nname = "c1288req"\n`);
    mkdirSync(join(projDir, "src"), { recursive: true });
    writeFileSync(join(projDir, "src", "Main.tt"), `module Main\nlevel L1\nrealm shared\nimport Core.Array\npub fn f(xs: Array(Int)) -> Int requires Array.len(xs) <= 1 = 7\n`);
    const outDef = makeTempDir("c1288-req-d-");
    const bDef = runTautc(b, ["build", "--js", "--no-cache", projDir, "--out", outDef], undefined);
    assertEq(bDef.status, 0, `a3-req default build failed: ${bDef.stderr || bDef.stdout}`);
    const jmDef = (await import(pathToFileURL(join(outDef, "_internal", "Main.mjs")).href)) as Record<string, (...a: unknown[]) => unknown>;
    assertEq(jmDef.f!([6, 6]), 7, "a3-req default: expected 7");
    const outSp = makeTempDir("c1288-req-s-");
    const bSp = runTautc(b, ["build", "--js", "--no-cache", "--runtime-check-specs", projDir, "--out", outSp], undefined);
    assertEq(bSp.status, 0, `a3-req specs build failed: ${bSp.stderr || bSp.stdout}`);
    const jmSp = (await import(pathToFileURL(join(outSp, "_internal", "Main.mjs")).href)) as Record<string, (...a: unknown[]) => unknown>;
    let caught = "";
    try { jmSp.f!([6, 6]); } catch (e) { caught = String((e as { kind?: string; name?: string }).kind ?? (e as { name?: string }).name ?? ""); }
    assertEq(caught, "PreconditionViolation", `a3-req specs: expected PreconditionViolation, got ${caught}`);
  });

  // =========================================================================
  // Section BX: Commit 87 (#1303–#1315) Neon D3/D4, Opus B1/B3/B5, Astra P0 #4 & P1 #4
  // =========================================================================
  const C87_3WAY: Array<[string, string, number]> = [
    [
      "c1315/d3-contains-dir-r",
      `module BX01\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q], q + q) { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1315/d3-contains-dir-l",
      `module BX02\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q + q], q) { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1315/d3-contains-pipe-r",
      `module BX03\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if [q] |> Array.contains(q + q) { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1315/d3-contains-pipe-l",
      `module BX04\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if [q + q] |> Array.contains(q) { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1315/d3-fc-contains",
      `module BX05\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D), D) -> Bool = Array.contains\n  if f([q], q + q) { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1315/d3-fc-len",
      `module BX06\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D)) -> Int = Array.len\n  f([q + q])\n}\n`,
      6,
    ],
    [
      "c1315/d3-fc-slice",
      `module BX07\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D), Int, Int) -> Array(D) = Array.slice\n  Array.len(f([q + q], 0, 1))\n}\n`,
      6,
    ],
    [
      "c1315/d3-fc-set",
      `module BX08\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D), Int, D) -> Array(D) = Array.set\n  Array.len(f([q], 0, q + q))\n}\n`,
      6,
    ],
    [
      "c1315/d3-fc-all",
      `module BX09\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D), fn(D) -> Bool) -> Bool = Array.all\n  if f([q + q], fn(x) => x >= 0) { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1315/opus-b1-int32-eq-if",
      `module BX10\nlevel L1\nrealm shared\npub export fn main(n: Int) -> Int = {\n  let x: Int32 = 1\n  if x == if n > 0 { 1 } else { x } { 7 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1315/opus-b1-bigint-eq-if",
      `module BX11\nlevel L1\nrealm shared\npub export fn main(n: Int) -> Int = {\n  let x: BigInt = 1\n  if x == if n > 0 { 1 } else { x } { 7 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1315/opus-b3-pipe-k-push",
      `module BX12\nlevel L1\nrealm shared\nimport Core.Array\nimport Core.ArrayBuilder\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { a: q, b: 1 }\n  let x = if n == 0 { r } else { Array.get(Array.build(fn(k) => { ..r, a: q + q } |> k.push()), 0) }\n  if x.a > 10 { 666 } else { 5 }\n}\n`,
      6,
    ],
    [
      "c1315/opus-b5-if-n-s",
      `module BX13\nlevel L1\nrealm shared\npub type O(a) = | S(a) | N\npub export fn main(n: Int) -> Int = {\n  let y = if n > 9 { N } else { S(n) }\n  match y { S(v) => v + 1, N => 0, }\n}\n`,
      6,
    ],
    [
      "c1315/astra-p0-4-lhs-eq-spread",
      `module BX14\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { x: q, y: 1 }\n  if ({ ..r, x: q + q }) == r { 1 } else { 7 }\n}\n`,
      6,
    ],
    [
      "c1315/astra-p1-4-opaque-eq-fold",
      `module BX15\nlevel L1\nrealm shared\nimport Core.Array\npub opaque type Pos = Int\n  invariant self > 0\nfn mk_p(n: Int) -> Pos = n\npub export fn main(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  if ({ x: p }) == ([n] |> Array.fold(init: { x: n }, step: fn(a, i) => a)) { 7 } else { 0 }\n}\n`,
      6,
    ],
  ];
  for (const [id, src, arg] of C87_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }
  // Neon D4: shadowed `fail Bad(n)` in multi-module fn returning Int.
  add("c1315/d4-fail-shadow", async (b) => {
    const projDir = makeTempDir("c1315-d4-");
    writeFileSync(join(projDir, "taut.toml"), `[project]\nname = "c1315d4"\n`);
    mkdirSync(join(projDir, "src"), { recursive: true });
    writeFileSync(join(projDir, "src", "ModB.tt"), `module ModB\nlevel L1\nrealm shared\npub error F = | Bad(Int)\n`);
    writeFileSync(join(projDir, "src", "Main.tt"), `module Main\nlevel L1\nrealm shared\nimport ModB\npub error LocalE = | Bad(Text)\nfn g(n: Int) -> Int fails { ModB.F } = { fail Bad(n) }\npub export fn main(n: Int) -> Int = { try { g(n: n)? } catch { ModB.F.Bad(x) => x, } }\n`);
    const ir = runTautc(b, ["__diff-eval", projDir, "--fn", "Main.main", "--args", JSON.stringify([oracleToTagged(vInt(17))])], undefined);
    assertEq(ir.status, 0, `d4: __diff-eval failed: ${ir.stderr || ir.stdout}`);
    const ij = JSON.parse(ir.stdout.trim()) as EvalOutcome;
    assertEq(ij.status, "ok", `d4: interp expected ok`);
    assertEq(JSON.stringify(ij.value), JSON.stringify(oracleToTagged(vInt(17))), `d4: interp expected 17`);
    const outDir = makeTempDir("c1315-d4-js-");
    const br = runTautc(b, ["build", "--js", "--no-cache", projDir, "--out", outDir], undefined);
    assertEq(br.status, 0, `d4: build --js failed: ${br.stderr || br.stdout}`);
    const jm = (await import(pathToFileURL(join(outDir, "Main.mjs")).href)) as Record<string, (...a: unknown[]) => { ok: boolean; value: unknown }>;
    const jr = jm.main!(17);
    assertEq(jr.ok, true, `d4: JS expected ok`);
    assertEq(jr.value, 17, `d4: JS expected 17`);
  });

  // =========================================================================
  // Section BY: Commit 88 (#1330–#1341) Neon E3a/§4, Opus B3/B4/Gap, Astra P0 #1/#2/#4/#5 & P1 #2
  // =========================================================================
  const C88_3WAY: Array<[string, string, number]> = [
    [
      "c1341/e3a-pipe-decbig-mul-int",
      `module BY01\nlevel L1\nrealm shared\nimport Core.Decimal\npub export fn main(n: Int) -> Int = {\n  let a: DecimalBig(2) = 1.00d\n  let b: BigInt = 6\n  let z: DecimalBig(2) = a |> Decimal.mul_int(b)\n  if z == 6.00d { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1341/e3a-pipe-decbig-mul",
      `module BY02\nlevel L1\nrealm shared\nimport Core.Decimal\npub export fn main(n: Int) -> Int = {\n  let a: DecimalBig(2) = 1.00d\n  let b: DecimalBig(2) = 2.00d\n  let z: DecimalBig(2) = a |> Decimal.mul(b, to: 2, round: HalfEven)\n  if z == 2.00d { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1341/e3a-pipe-decbig-div",
      `module BY03\nlevel L1\nrealm shared\nimport Core.Decimal\npub export fn main(n: Int) -> Int = {\n  let a: DecimalBig(2) = 6.00d\n  let b: DecimalBig(2) = 3.00d\n  let z: DecimalBig(2) = a |> Decimal.div(divisor: b, to: 2, round: HalfEven)\n  if z == 2.00d { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1341/s4-fc-text-all",
      `module BY04\nlevel L1\nrealm shared\nimport Core.Text\npub export fn main(n: Int) -> Int = {\n  let f_e = Core.Text.is_empty\n  let f_16 = Core.Text.utf16_len\n  let f_8 = Core.Text.utf8_byte_len\n  let f_sc = Core.Text.scalar_count\n  let f_cs = Core.Text.compare_scalar\n  let f_cu = Core.Text.compare_utf16\n  let s = "𝄞"\n  let e_bit = if f_e("") { 10000 } else { 0 }\n  e_bit + f_16(s) * 1000 + f_8(s) * 100 + f_sc(s) * 10 + (f_cs("a", "b") + 1) + (f_cu("a", "b") + 1)\n}\n`,
      6,
    ],
    [
      "c1341/s4-fc-int-euclid",
      `module BY05\nlevel L1\nrealm shared\nimport Core.Int\npub export fn main(n: Int) -> Int = {\n  let fd = Core.Int.div_euclid\n  let fr = Core.Int.rem_euclid\n  fd(-7, 3) * 10 + fr(-7, 3)\n}\n`,
      6,
    ],
    [
      "c1341/s4-fc-f64-total-cmp",
      `module BY06\nlevel L1\nrealm shared\nimport Core.Float64\npub export fn main(n: Int) -> Int = {\n  let fc = Core.Float64.total_cmp\n  fc(-0.0, 0.0)\n}\n`,
      6,
    ],
    [
      "c1341/s4-consts-unqual",
      `module BY07\nlevel L1\nrealm shared\nimport Core.Array\nimport Core.Int\nimport Core.Int32\npub export fn main(n: Int) -> Int = {\n  if Int.MIN < 0 && Int.MAX > 0 && Int32.MIN < 0 && Int32.MAX > 0 && Array.MAX_LEN == 4294967295 && Core.Int.MIN == Int.MIN && Core.Int.MAX == Int.MAX && Core.Int32.MIN == Int32.MIN && Core.Int32.MAX == Int32.MAX && Core.Array.MAX_LEN == Array.MAX_LEN { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1341/b3-contains-tup-qq",
      `module BY08\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([(q, q + q)], (q + q, q + q)) { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1341/b3-contains-rec-qq",
      `module BY09\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([{ a: q, b: q - q }], { a: q + q, b: q }) { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1341/b3-contains-fold-ok",
      `module BY10\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([q], Array.fold([1], init: q + q, step: fn(ac, x) => q)) { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1341/b3-contains-tup-div0",
      `module BY11\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if Array.contains([(q, 1)], (q + q, 1 / (n - n))) { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1341/gap-arr-get-unannot",
      `module BY12\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub type O(a) = | S(a) | N\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = Array.get([{ a: q, b: S(q + q) }, { a: q + q, b: N }], 0)\n  if r.a == q { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1341/b4-eq-lhs-fold",
      `module BY13\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (Array.fold([1], init: q, step: fn(ac, x) => q + q), 1) == (q, 1) { 2 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1341/b4-arr-get-fold-oob",
      `module BY14\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = Array.get([{ a: q - q, b: q - q }, Array.fold([1], init: { a: q, b: q }, step: fn(ac, x) => { a: q + q, b: q })], 1)\n  if r.a > 10 { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1341/astra-p0-1-nested-len",
      `module BY15\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let f: fn(Array(D)) -> Int = Array.get(Array.map([n], fn(i) => Array.len), 0)\n  f([q + q])\n}\n`,
      6,
    ],
    [
      "c1341/astra-p0-2-paren-contains",
      `module BY16\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  if (Array.contains)([q + q], q) { 1 } else { 7 }\n}\n`,
      6,
    ],
    [
      "c1341/astra-p0-2-spread-contains",
      `module BY17\nlevel L1\nrealm shared\nimport Core.Array\npub domain D = Int in 0..=10\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { x: q, y: 1 }\n  if Array.contains([{ ..r, x: q + q }], { ..r, x: q + q }) { 1 } else { 0 }\n}\n`,
      6,
    ],
    [
      "c1341/astra-p0-4-tryprop-eq",
      `module BY18\nlevel L1\nrealm shared\npub domain D = Int in 0..=10\npub error E = | Boom\nfn val(v: a) -> a fails { E } = v\npub export fn main(n: Int) -> Int = {\n  let q = D.from_int(n)\n  let r = { x: q, y: 1 }\n  if r == (try { val(v: { ..r, x: q + q })? } catch { Boom => r, }) { 1 } else { 7 }\n}\n`,
      6,
    ],
    [
      "c1341/astra-p1-2-pipe-fold-op",
      `module BY19\nlevel L1\nrealm shared\nimport Core.Array\npub opaque type Pos = Int\n  invariant self > 0\nfn mk_p(n: Int) -> Pos = n\npub export fn main(n: Int) -> Int = {\n  let p = mk_p(n: n)\n  if ({ x: n }) == ([n] |> Array.fold(init: { x: p }, step: fn(a, i) => a)) { 1 } else { 7 }\n}\n`,
      6,
    ],
  ];
  for (const [id, src, arg] of C88_3WAY) {
    for (const specs of [false, true]) {
      const tag = specs ? "specs" : "default";
      add(`${id}-${tag}`, (b) => run3WayCase(b, `${id}-${tag}`, src, "main", [vInt(arg)], { isExport: true, specs }));
    }
  }
  // Astra P0 #5: user-defined `module Array` & `module Int` must not be shadowed by Core builtins.
  add("c1341/astra-p0-5-user-mod-shadow", async (b) => {
    const projDir = makeTempDir("c1341-p0-5-");
    writeFileSync(join(projDir, "taut.toml"), `[project]\nname = "c1341p05"\n`);
    mkdirSync(join(projDir, "src"), { recursive: true });
    writeFileSync(join(projDir, "src", "Array.tt"), `module Array\nlevel L1\nrealm shared\npub fn contains(xs: Array(Int), x: Int) -> Int = 99\n`);
    writeFileSync(join(projDir, "src", "Int.tt"), `module Int\nlevel L1\nrealm shared\npub fn div_euclid(a: Int, b: Int) -> Int = 77\n`);
    writeFileSync(join(projDir, "src", "Main.tt"), `module Main\nlevel L1\nrealm shared\nimport Array\nimport Int\npub export fn main(n: Int) -> Int = {\n  let f: fn(Array(Int), Int) -> Int = Array.contains\n  let g: fn(Int, Int) -> Int = Int.div_euclid\n  f([n], n) * 100 + g(n, 2) + Array.contains(xs: [n], x: n) + Int.div_euclid(a: n, b: 2)\n}\n`);
    const ir = runTautc(b, ["__diff-eval", projDir, "--fn", "Main.main", "--args", JSON.stringify([oracleToTagged(vInt(6))])], undefined);
    assertEq(ir.status, 0, `p0-5: __diff-eval failed: ${ir.stderr || ir.stdout}`);
    const ij = JSON.parse(ir.stdout.trim()) as EvalOutcome;
    assertEq(ij.status, "ok", `p0-5: interp expected ok, got ${JSON.stringify(ij)}`);
    assertEq(JSON.stringify(ij.value), JSON.stringify(oracleToTagged(vInt(10153))), `p0-5: interp expected 10153`);
    const outDir = makeTempDir("c1341-p0-5-js-");
    const br = runTautc(b, ["build", "--js", "--no-cache", projDir, "--out", outDir], undefined);
    assertEq(br.status, 0, `p0-5: build --js failed: ${br.stderr || br.stdout}`);
    const jm = (await import(pathToFileURL(join(outDir, "Main.mjs")).href)) as Record<string, (...a: unknown[]) => { ok: boolean; value: unknown }>;
    const jr = jm.main!(6);
    assertEq(jr.ok, true, `p0-5: JS expected ok`);
    assertEq(jr.value, 10153, `p0-5: JS expected 10153`);
  });

  return cases;
}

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
    console.error("Usage: bun run compiler/tests/diff_gate2_probes.ts <path-to-tautc> [--filter <substr>]");
    console.error("       node compiler/tests/diff_gate2_probes.ts <path-to-tautc> [--filter <substr>]");
    process.exit(2);
  }

  const cases = buildCases().filter((c) => !filter || c.id.includes(filter));
  const started = performance.now();
  let failures = 0;
  try {
    for (const tc of cases) {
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
    console.error(`FAIL: ${failures}/${cases.length} Gate #2 probes failed (${elapsedMs.toFixed(1)} ms)`);
    process.exit(1);
  }
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        runtime: typeof Bun !== "undefined" ? `bun-${Bun.version}` : `node-${process.version}`,
        totalCases: cases.length,
        elapsedMs: Number(elapsedMs.toFixed(1)),
      },
      null,
      2,
    ),
  );
}

void main();
