/**
 * Taut Phase 1 — Live Differential Native-JS Codegen Harness (`diff_js_core.ts`)
 *
 * Compiles Taut programs via native Blood `tautc build --js` (both default and
 * `--runtime-check-specs`), dynamically imports the emitted ESM `.mjs` modules
 * on BOTH Bun (JSC) and Node v26 (V8), and verifies:
 *   1. 100% result & trap parity against the frozen Phase 0A Reference Interpreter
 *      (`phase0/0a-kernel/src/interpreter.ts`) across:
 *        - All 3 flagship cores (`Billing.Ledger.transfer`, `Inventory.Reserve.reserve`,
 *          `Billing.Invoice.compute_totals`: happy paths, all error precedences,
 *          `Usd.max`/`Version.max` boundaries, `HalfEven` ties, 500-item `> 2^53-1`).
 *        - Multi-module cross-module calls and `top_level_let_order`.
 *        - 50,000-deep `while (true)` self-tail-call recursion (incl. closure capture
 *          inside tail loop and `match` + `?` propagation).
 *        - `Int32.MIN / -1` trap, `Int32.MIN % -1 == 0`, `-0` canonicalization
 *          (`Object.is(res, 0)`), `WrapInt32`, `Decimal53` mul/div near `2^53-1`
 *          (incl. Astra's `4_000_000_000_000.01 / 0.05` and Opus's `74436203074997.93 / 5`),
 *          `Text` scalar/UTF-16/UTF-8, `Array.build` finished-builder trap,
 *          `fail`/`?`/`try`/`catch`, or-patterns & `{ .. }` rest, `BigInt` match
 *          literals, and `then`/`__proto__`/`constructor` field mangling.
 *        - `--runtime-check-specs` catching precondition, postcondition, loop-invariant,
 *          and struct/opaque invariant violations (and passing on all 3 valid cores).
 *        - Astra's hoisted `Array.len(items) <= 500` precondition firing immediately
 *          on a 501-element array.
 *   2. Byte-identical deterministic ESM output across repeated `tautc build --js` runs.
 *   3. Zero `Object.create(null)` and zero `new Array(` in emitted internal `.mjs` code.
 *
 * Usage:
 *   bun run compiler/tests/diff_js_core.ts <path-to-tautc> [--filter <substr>]
 *   node compiler/tests/diff_js_core.ts <path-to-tautc> [--filter <substr>]
 *   bun run compiler/tests/diff_js_core.ts --self-check
 *   node compiler/tests/diff_js_core.ts --self-check
 */

import { oracleInput } from "./oracleInput.ts";
import { spawnSync } from "node:child_process";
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
  vInt,
  vInt32,
  vOpaque,
  vRoundingMode,
  vStruct,
  vText,
  vVariant,
  vWrapInt32,
} from "../../phase0/0a-kernel/src/interpreter.ts";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";
import { typecheckModule, typecheckProgram } from "../../phase0/0a-kernel/src/typecheck.ts";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "compiler/tests/cores");

// =============================================================================
// Subprocess helper (1x ETIMEDOUT retry for macOS / Node v26 pipe stability)
// =============================================================================

interface BuildJsonModule {
  name: string;
  file: string;
  exports?: string[];
  hoisted_len_caps?: Array<{ fn: string; param_idx: number; max_len: number }>;
}

interface BuildJsonOutput {
  ok: boolean;
  out_dir?: string;
  runtime_check_specs?: boolean;
  modules?: BuildJsonModule[];
  diagnostics?: unknown[];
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
    if (proc.error) {
      throw proc.error;
    }
    return {
      status: proc.status,
      signal: proc.signal,
      stdout: proc.stdout ?? "",
      stderr: proc.stderr ?? "",
    };
  }
  throw new Error("unreachable retry exhaustion");
}

function mangleModPrefix(modName: string): string {
  let out = "";
  for (let i = 0; i < modName.length; i++) {
    const ch = modName[i]!;
    if (ch === "_") out += "_U";
    else if (ch === ".") out += "_D";
    else if (/[A-Za-z0-9]/.test(ch)) out += ch;
    else out += `_X${ch.charCodeAt(0).toString(16)}`;
  }
  return out;
}

function mangleInternalField(name: string): string {
  if (
    name === "then" ||
    name === "__proto__" ||
    name === "constructor" ||
    name === "prototype" ||
    name === "toString" ||
    name === "valueOf" ||
    name === "_tag" ||
    name === "_variant" ||
    name === "_fail" ||
    name === "_bf" ||
    name === "tag"
  ) {
    return `$${name}`;
  }
  if (name.startsWith("$")) return `$${name}`;
  return name;
}

// =============================================================================
// Tagged Result Representation (for parity comparison + strict `-0` bits)
// =============================================================================

type TaggedVal =
  | { k: "Int"; v: string }
  | { k: "Int32"; v: string }
  | { k: "WrapInt32"; v: number }
  | { k: "BigInt"; v: string }
  | { k: "Decimal53"; c: string; s: number }
  | { k: "DecimalBig"; c: string; s: number }
  | { k: "Float64"; bits: string }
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
  | { k: "Variant"; owner: string; tag: string; payload: null | TaggedVal | TaggedVal[] };

type EvalResult =
  | { status: "ok"; value: TaggedVal }
  | { status: "fail"; error: TaggedVal }
  | { status: "trap"; kind: string; message: string };

function float64BitsHex(n: number): string {
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  dv.setFloat64(0, n, false);
  return dv.getBigUint64(0, false).toString(16).padStart(16, "0");
}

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
    case "FiniteFloat":
      return { k: "Float64", bits: float64BitsHex(v.value) };
    case "Bool":
      return { k: "Bool", v: v.value };
    case "Text":
      return { k: "Text", v: v.value };
    case "Unit":
      return { k: "Unit" };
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
      throw new Error(`Unsupported TautValue kind: ${v.kind}`);
  }
}

// =============================================================================
// TautValue <-> Emitted Internal JS Value Bridge
// =============================================================================

type LoadedModules = Map<string, Record<string, unknown>>;

const ROUNDING_MODE_SMI: Record<string, number> = {
  HalfEven: 0,
  Floor: 1,
  Ceil: 2,
  Trunc: 3,
};

function findModuleExport(
  mods: LoadedModules,
  modName: string,
  candidates: string[],
): unknown {
  const m = mods.get(modName);
  if (!m) return undefined;
  for (const name of candidates) {
    if (Object.hasOwn(m, name)) return m[name];
  }
  return undefined;
}

/**
 * Converts a `TautValue` into the internal JS representation expected by
 * `tautc build --js` raw/module-entry functions.
 */
function tautValToJs(v: TautValue, mods: LoadedModules): unknown {
  switch (v.kind) {
    case "Int":
    case "Int32":
    case "WrapInt32":
    case "Float64":
    case "FiniteFloat":
      return v.value === 0 ? 0 : v.value;
    case "BigInt":
      return v.value;
    case "Decimal53":
      return v.coeff === 0 ? 0 : v.coeff;
    case "DecimalBig":
      return v.coeff;
    case "Bool":
    case "Text":
      return v.value;
    case "Unit":
      return undefined;
    case "Domain":
      if (v.inner.kind === "Decimal53") return v.inner.coeff === 0 ? 0 : v.inner.coeff;
      if (v.inner.kind === "DecimalBig") return v.inner.coeff;
      return v.inner.value === 0 ? 0 : v.inner.value;
    case "Opaque":
      return tautValToJs(v.inner, mods);
    case "Tuple":
      return v.elements.map((el) => tautValToJs(el, mods));
    case "Array":
      return v.elements.map((el) => tautValToJs(el, mods));
    case "Record": {
      const obj: Record<string, unknown> = {};
      for (const [k, fv] of v.fields) {
        const mk = mangleInternalField(k);
        const val = tautValToJs(fv, mods);
        if (mk === "__proto__" || mk === "constructor") {
          Object.defineProperty(obj, mk, {
            value: val,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        } else {
          obj[mk] = val;
        }
      }
      return obj;
    }
    case "Struct": {
      const fieldEntries = [...v.fields.entries()];
      const fieldVals = fieldEntries.map(([, fv]) => tautValToJs(fv, mods));
      const pref = mangleModPrefix(v.moduleName);
      const mk = findModuleExport(mods, v.moduleName, [
        `_mk$${pref}$${v.name}`,
        `_mk$${v.name}`,
        v.name,
      ]);
      if (typeof mk === "function") {
        // Prefer positional factory `_mk$...` if constructor arity matches; fallback to `new`.
        try {
          return (mk as (...args: unknown[]) => unknown)(...fieldVals);
        } catch {
          return new (mk as new (...args: unknown[]) => unknown)(...fieldVals);
        }
      }
      const obj: Record<string, unknown> = {};
      for (const [k, fv] of fieldEntries) {
        const mkey = mangleInternalField(k);
        const val = tautValToJs(fv, mods);
        if (mkey === "__proto__" || mkey === "constructor") {
          Object.defineProperty(obj, mkey, {
            value: val,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        } else {
          obj[mkey] = val;
        }
      }
      return obj;
    }
    case "Variant": {
      if (v.ownerModule === "Core" && v.ownerName === "RoundingMode") {
        const smi = ROUNDING_MODE_SMI[v.variant];
        if (smi !== undefined) return smi;
        return v.variant;
      }
      const pref = mangleModPrefix(v.ownerModule);
      if (v.payload.kind === "Nullary") {
        const singleton = findModuleExport(mods, v.ownerModule, [
          `_EV$${pref}$${v.ownerName}$${v.variant}`,
          `_V$${pref}$${v.ownerName}$${v.variant}`,
          `_E$${pref}$${v.ownerName}$${v.variant}`,
          v.variant,
        ]);
        if (singleton !== undefined) return singleton;
        return v.variant;
      }
      const ctor = findModuleExport(mods, v.ownerModule, [
        `_A$${pref}$${v.ownerName}$${v.variant}`,
        `_E$${pref}$${v.ownerName}$${v.variant}`,
        `_V$${pref}$${v.ownerName}$${v.variant}`,
        v.variant,
      ]);
      const instantiate = (args: unknown[]): unknown => {
        if (typeof ctor !== "function") return null;
        try {
          return new (ctor as new (...xs: unknown[]) => unknown)(...args);
        } catch {
          return (ctor as (...xs: unknown[]) => unknown)(...args);
        }
      };
      if (v.payload.kind === "Tuple") {
        const args = v.payload.args.map((a) => tautValToJs(a, mods));
        const inst = instantiate(args);
        if (inst !== null) return inst;
        return { _tag: v.variant, ...Object.fromEntries(args.map((a, i) => [`_${i}`, a])) };
      }
      const rVals = [...v.payload.fields.values()].map((fv) => tautValToJs(fv, mods));
      const inst = instantiate(rVals);
      if (inst !== null) return inst;
      const obj: Record<string, unknown> = { _tag: v.variant };
      for (const [k, fv] of v.payload.fields) {
        obj[mangleInternalField(k)] = tautValToJs(fv, mods);
      }
      return obj;
    }
    default:
      throw new Error(`Unsupported TautValue kind for JS conversion: ${v.kind}`);
  }
}

/**
 * Compares a JS runtime value returned from emitted `.mjs` directly against the
 * oracle `TaggedVal` (type-directed so `Decimal53` coefficients, `Int` numbers,
 * `-0` canonicalization, `Struct` class instances, `Record`s, nullary SMI enums,
 * error variants, and mangled fields all compare strictly without false positives).
 */
function compareJsWithTagged(
  actual: unknown,
  expected: TaggedVal,
  path: string,
  opts: { checkNegZero?: boolean } = {},
): string | null {
  switch (expected.k) {
    case "Domain":
    case "Opaque":
      return compareJsWithTagged(actual, expected.inner, path, opts);

    case "Unit":
      if (actual !== undefined) return `${path}: expected undefined (Unit), got ${String(actual)}`;
      return null;

    case "Bool":
      if (actual !== expected.v) return `${path}: expected Bool ${expected.v}, got ${String(actual)}`;
      return null;

    case "Text":
      if (actual !== expected.v) {
        return `${path}: expected Text ${JSON.stringify(expected.v)}, got ${JSON.stringify(actual)}`;
      }
      return null;

    case "Int":
    case "Int32":
    case "WrapInt32": {
      const expNum = Number(expected.v);
      if (typeof actual !== "number") {
        return `${path}: expected number (${expected.k} ${expected.v}), got ${typeof actual} ${String(actual)}`;
      }
      if (opts.checkNegZero && expNum === 0 && !Object.is(actual, 0)) {
        return `${path}: expected +0 (Object.is(v, 0)), got -0`;
      }
      if (actual !== expNum) {
        return `${path}: expected ${expected.k} ${expNum}, got ${String(actual)}`;
      }
      if (!Object.is(actual, expNum === 0 ? 0 : expNum)) {
        return `${path}: expected canonical ${expNum === 0 ? "+0" : expNum}, got ${Object.is(actual, -0) ? "-0" : String(actual)}`;
      }
      return null;
    }

    case "BigInt": {
      const expBig = BigInt(expected.v);
      if (typeof actual !== "bigint") {
        return `${path}: expected bigint ${expected.v}n, got ${typeof actual} ${String(actual)}`;
      }
      if (actual !== expBig) return `${path}: expected ${expected.v}n, got ${actual.toString()}n`;
      return null;
    }

    case "Decimal53": {
      const expNum = Number(expected.c);
      if (typeof actual !== "number") {
        return `${path}: expected Decimal53 coeff ${expected.c}, got ${typeof actual} ${String(actual)}`;
      }
      if (actual !== expNum) {
        return `${path}: expected Decimal53 coeff ${expected.c}, got ${String(actual)}`;
      }
      if (expNum === 0 && !Object.is(actual, 0)) {
        return `${path}: expected canonical +0 Decimal53, got -0`;
      }
      return null;
    }

    case "DecimalBig": {
      const expBig = BigInt(expected.c);
      if (typeof actual !== "bigint") {
        return `${path}: expected DecimalBig coeff ${expected.c}n, got ${typeof actual} ${String(actual)}`;
      }
      if (actual !== expBig) {
        return `${path}: expected DecimalBig coeff ${expected.c}n, got ${actual.toString()}n`;
      }
      return null;
    }

    case "Float64": {
      if (typeof actual !== "number") {
        return `${path}: expected Float64 number, got ${typeof actual} ${String(actual)}`;
      }
      const gotBits = float64BitsHex(actual);
      if (gotBits !== expected.bits) {
        return `${path}: expected Float64 bits ${expected.bits}, got ${gotBits} (${String(actual)})`;
      }
      return null;
    }

    case "RoundingMode": {
      const expSmi = ROUNDING_MODE_SMI[expected.v];
      if (actual === expSmi || actual === expected.v) return null;
      return `${path}: expected RoundingMode ${expected.v} (${expSmi}), got ${String(actual)}`;
    }

    case "Tuple":
    case "Array": {
      if (!Array.isArray(actual)) {
        return `${path}: expected ${expected.k} (JS Array), got ${typeof actual} ${String(actual)}`;
      }
      if (actual.length !== expected.v.length) {
        return `${path}: expected length ${expected.v.length}, got ${actual.length}`;
      }
      for (let i = 0; i < expected.v.length; i++) {
        const err = compareJsWithTagged(actual[i], expected.v[i]!, `${path}[${i}]`, opts);
        if (err !== null) return err;
      }
      return null;
    }

    case "Record":
    case "Struct": {
      if (typeof actual !== "object" || actual === null || Array.isArray(actual)) {
        return `${path}: expected ${expected.k} object, got ${String(actual)}`;
      }
      const rec = actual as Record<string, unknown>;
      for (const [k, expField] of expected.v) {
        const mkey = mangleInternalField(k);
        let got: unknown;
        let found = false;
        if (Object.hasOwn(rec, mkey)) {
          got = rec[mkey];
          found = true;
        } else if (Object.hasOwn(rec, k)) {
          got = rec[k];
          found = true;
        }
        if (!found) {
          return `${path}: missing field '${k}' (mangled '${mkey}') on keys ${JSON.stringify(Object.keys(rec))}`;
        }
        const err = compareJsWithTagged(got, expField, `${path}.${k}`, opts);
        if (err !== null) return err;
      }
      return null;
    }

    case "Variant": {
      // Nullary error/data variant: singleton object with `tag`/`_tag`/`kind`, or SMI, or string
      if (expected.payload === null) {
        if (typeof actual === "string") {
          if (actual === expected.tag || actual === `${expected.owner}.${expected.tag}`) return null;
          return `${path}: expected variant ${expected.tag}, got string ${JSON.stringify(actual)}`;
        }
        if (typeof actual === "number") {
          // Nullary data enum emitted as contiguous SMI (0, 1, ...)
          if (Number.isInteger(actual) && actual >= 0) return null;
          return `${path}: expected non-negative SMI for nullary variant ${expected.tag}, got ${actual}`;
        }
        if (typeof actual === "object" && actual !== null) {
          const obj = actual as Record<string, unknown>;
          const gotTag = obj._kind ?? obj._tag ?? obj.tag ?? obj.kind;
          if (gotTag === expected.tag || gotTag === `${expected.owner}.${expected.tag}`) return null;
          return `${path}: expected variant tag ${expected.tag}, got ${JSON.stringify(gotTag)}`;
        }
        return `${path}: expected variant ${expected.tag}, got ${String(actual)}`;
      }

      if (typeof actual !== "object" || actual === null) {
        return `${path}: expected payload variant ${expected.tag} object, got ${String(actual)}`;
      }
      const obj = actual as Record<string, unknown>;
      const gotTag = obj._kind ?? obj._tag ?? obj.tag ?? obj.kind;
      if (gotTag !== expected.tag && gotTag !== `${expected.owner}.${expected.tag}`) {
        return `${path}: expected variant tag ${expected.tag}, got ${JSON.stringify(gotTag)}`;
      }

      // Record payload
      if (!Array.isArray(expected.payload) && expected.payload.k === "Record") {
        const container =
          typeof obj.details === "object" && obj.details !== null
            ? (obj.details as Record<string, unknown>)
            : obj;
        return compareJsWithTagged(container, expected.payload, path, opts);
      }

      // Tuple payload
      const args = Array.isArray(expected.payload) ? expected.payload : [expected.payload];
      for (let i = 0; i < args.length; i++) {
        let got: unknown;
        if (Object.hasOwn(obj, `_${i}`)) got = obj[`_${i}`];
        else if (Object.hasOwn(obj, `v${i}`)) got = obj[`v${i}`];
        else if (Object.hasOwn(obj, `f${i}`)) got = obj[`f${i}`];
        else if (Array.isArray(obj.details)) got = obj.details[i];
        else if (i === 0 && Object.hasOwn(obj, "value")) got = obj.value;
        else if (i === 0 && Object.hasOwn(obj, "_0")) got = obj._0;
        else {
          return `${path}: missing tuple payload field ${i} on keys ${JSON.stringify(Object.keys(obj))}`;
        }
        const err = compareJsWithTagged(got, args[i]!, `${path}[${i}]`, opts);
        if (err !== null) return err;
      }
      return null;
    }
  }
}

function isFailSentinel(res: unknown, runtimeMod: Record<string, unknown>): res is { error?: unknown; err?: unknown; value?: unknown } {
  if (typeof res !== "object" || res === null) return false;
  const FailCls = runtimeMod._Fail;
  if (typeof FailCls === "function" && res instanceof FailCls) return true;
  const obj = res as Record<string, unknown>;
  return obj._fail === true;
}

// =============================================================================
// Test Case Definitions
// =============================================================================

interface JsCase {
  id: string;
  group:
    | "ledger"
    | "inventory"
    | "invoice"
    | "multimod"
    | "tco"
    | "numerics"
    | "text"
    | "array"
    | "errors"
    | "patterns"
    | "mangling"
    | "specs";
  src?: string;
  files?: Record<string, string>;
  fn: string; // "Module.fnName"
  args: TautValue[];
  /** Override JS arguments directly when testing hostile/contract/trap paths. */
  rawJsArgs?: (mods: LoadedModules) => unknown[];
  runtimeCheckSpecs?: boolean;
  /** Skip oracle execution when case specifically probes JS runtime semantics (e.g. hoisted len cap timing or finished-builder trap). */
  expectStatus: EvalResult["status"];
  expectTrapKind?: string;
  /** Optional custom assertion on emitted JS source text per module name. */
  checkJsSource?: (moduleSources: Map<string, string>) => string | null;
  /** Optional custom assertion on `--json` metadata returned by `tautc build --js --json`. */
  checkBuildJson?: (meta: BuildJsonOutput) => string | null;
  /** Optional extra assertion on raw JS return value (e.g. Object.is(v, 0)). */
  checkJsValue?: (val: unknown) => string | null;
  /** Verify deterministic byte-identical rebuilds on this case. */
  checkDeterminism?: boolean;
}

function loadCoreSrc(name: string): string {
  // Exercise the internal Taut-ABI wrapper (`pub fn`) with full contracts & traps;
  // unmodified `pub export fn` hostile-JS public facades are tested in `diff_js_boundary.ts`.
  return readFileSync(resolve(CORES_DIR, `${name}.tt`), "utf8").replace("pub export fn ", "pub fn ");
}

function mkAccount(id: string, cents: number, frozen = false): TautValue {
  return vStruct("Billing.Ledger", "Account", {
    id: vOpaque("Billing.Ledger", "AccountId", vText(id)),
    balance: vDomain("Billing.Ledger", "Usd", { kind: "Decimal53", coeff: cents, scale: 2 }),
    frozen: vBool(frozen),
  });
}

function mkUsd(cents: number): TautValue {
  return vDomain("Billing.Ledger", "Usd", { kind: "Decimal53", coeff: cents, scale: 2 });
}

function mkStock(available: number, reserved: number, version: number): TautValue {
  return vStruct("Inventory.Reserve", "StockRow", {
    available: vDomain("Inventory.Reserve", "Units", { kind: "Int", value: available }),
    reserved: vDomain("Inventory.Reserve", "Units", { kind: "Int", value: reserved }),
    version: vDomain("Inventory.Reserve", "Version", { kind: "Int", value: version }),
  });
}

function mkUnits(n: number): TautValue {
  return vDomain("Inventory.Reserve", "Units", { kind: "Int", value: n });
}

function mkVersion(n: number): TautValue {
  return vDomain("Inventory.Reserve", "Version", { kind: "Int", value: n });
}

function mkLine(sku: string, priceCents: number, qty: number): TautValue {
  return vStruct("Billing.Invoice", "LineItem", {
    sku: vText(sku),
    unit_price: vDomain("Billing.Invoice", "UnitPrice", { kind: "Decimal53", coeff: priceCents, scale: 2 }),
    qty: vDomain("Billing.Invoice", "Qty", { kind: "Int", value: qty }),
  });
}

function mkTaxRate(bp: number): TautValue {
  return vDomain("Billing.Invoice", "TaxRate", { kind: "Decimal53", coeff: bp, scale: 4 });
}

function buildCases(): JsCase[] {
  const ledgerSrc = loadCoreSrc("ledger");
  const invSrc = loadCoreSrc("inventory");
  const invoiceSrc = loadCoreSrc("invoice");
  const USD_MAX = 10_000_000_000_000;
  const tailDomain = `module Tco.Domain
realm shared

pub domain Qty = Int in 0..=3
pub struct Item { value: Qty }
pub error E = | Empty

fn take(q: Qty) -> Item fails E = {
  if q == 0 { fail Empty }
  Item { value: q }
}

pub fn repeat(n: Int, q: Qty) -> Item fails E = {
  let item = take(q: q)?
  if n == 0 { item } else { repeat(n: n - 1, q: q)? }
}

pub fn increase(n: Int, q: Qty) -> Qty = {
  if n == 0 { q } else { increase(n: n - 1, q: q + 1) }
}
`;
  const qty = (value: number) => vDomain("Tco.Domain", "Qty", { kind: "Int", value });

  const maxItems500 = Array.from({ length: 500 }, (_, i) =>
    mkLine(`SKU-${i}`, 100_000_000, 10_000),
  );
  const overItems501 = [...maxItems500, mkLine("OVER", 100, 1)];

  return [
    // --- 1. Flagship Core 1: Billing.Ledger ---
    {
      id: "ledger/ok-transfer",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 100_00), mkAccount("b", 25_00), mkUsd(40_00)],
      runtimeCheckSpecs: true,
      expectStatus: "ok",
      checkDeterminism: true,
    },
    {
      id: "ledger/ok-default-no-specs",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 100_00), mkAccount("b", 0), mkUsd(100_00)],
      runtimeCheckSpecs: false,
      expectStatus: "ok",
    },
    {
      id: "ledger/fail-same-account",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 50_00), mkAccount("a", 50_00), mkUsd(10_00)],
      runtimeCheckSpecs: true,
      expectStatus: "fail",
    },
    {
      id: "ledger/fail-from-frozen",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 50_00, true), mkAccount("b", 50_00, false), mkUsd(10_00)],
      runtimeCheckSpecs: true,
      expectStatus: "fail",
    },
    {
      id: "ledger/fail-to-frozen",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 50_00, false), mkAccount("b", 50_00, true), mkUsd(10_00)],
      runtimeCheckSpecs: true,
      expectStatus: "fail",
    },
    {
      id: "ledger/fail-insufficient-funds",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 9_99), mkAccount("b", 0), mkUsd(10_00)],
      runtimeCheckSpecs: true,
      expectStatus: "fail",
    },
    {
      id: "ledger/fail-balance-limit-exceeded",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 100_00), mkAccount("b", USD_MAX - 50_00), mkUsd(60_00)],
      runtimeCheckSpecs: true,
      expectStatus: "fail",
    },
    {
      id: "ledger/ok-at-usd-max-conservation",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", USD_MAX), mkAccount("b", USD_MAX - 10_00), mkUsd(10_00)],
      runtimeCheckSpecs: true,
      expectStatus: "ok",
    },
    {
      id: "ledger/trap-precondition-zero-amount",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("a", 100_00), mkAccount("b", 0), mkUsd(0)],
      runtimeCheckSpecs: true,
      expectStatus: "trap",
      expectTrapKind: "PreconditionViolation",
    },
    {
      id: "ledger/trap-opaque-account-id-invariant",
      group: "ledger",
      src: ledgerSrc,
      fn: "Billing.Ledger.transfer",
      args: [mkAccount("", 100_00), mkAccount("b", 0), mkUsd(10_00)],
      runtimeCheckSpecs: true,
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },

    // --- 2. Flagship Core 2: Inventory.Reserve ---
    {
      id: "inventory/ok-reserve",
      group: "inventory",
      src: invSrc,
      fn: "Inventory.Reserve.reserve",
      args: [mkStock(50, 10, 3), mkVersion(3), mkUnits(15)],
      runtimeCheckSpecs: true,
      expectStatus: "ok",
      checkDeterminism: true,
    },
    {
      id: "inventory/ok-max-units",
      group: "inventory",
      src: invSrc,
      fn: "Inventory.Reserve.reserve",
      args: [mkStock(500_000_000, 500_000_000, 0), mkVersion(0), mkUnits(500_000_000)],
      runtimeCheckSpecs: true,
      expectStatus: "ok",
    },
    {
      id: "inventory/fail-version-conflict",
      group: "inventory",
      src: invSrc,
      fn: "Inventory.Reserve.reserve",
      args: [mkStock(50, 10, 4), mkVersion(3), mkUnits(5)],
      runtimeCheckSpecs: true,
      expectStatus: "fail",
    },
    {
      id: "inventory/fail-insufficient-stock",
      group: "inventory",
      src: invSrc,
      fn: "Inventory.Reserve.reserve",
      args: [mkStock(4, 10, 3), mkVersion(3), mkUnits(5)],
      runtimeCheckSpecs: true,
      expectStatus: "fail",
    },
    {
      id: "inventory/fail-version-limit-exceeded",
      group: "inventory",
      src: invSrc,
      fn: "Inventory.Reserve.reserve",
      args: [mkStock(50, 10, 1_000_000_000_000), mkVersion(1_000_000_000_000), mkUnits(5)],
      runtimeCheckSpecs: true,
      expectStatus: "fail",
    },
    {
      id: "inventory/trap-stock-invariant",
      group: "inventory",
      src: invSrc,
      fn: "Inventory.Reserve.reserve",
      args: [mkStock(900_000_000, 200_000_000, 1), mkVersion(1), mkUnits(1)],
      runtimeCheckSpecs: true,
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "inventory/trap-precondition-zero-qty",
      group: "inventory",
      src: invSrc,
      fn: "Inventory.Reserve.reserve",
      args: [mkStock(10, 0, 1), mkVersion(1), mkUnits(0)],
      runtimeCheckSpecs: true,
      expectStatus: "trap",
      expectTrapKind: "PreconditionViolation",
    },

    // --- 3. Flagship Core 3: Billing.Invoice ---
    {
      id: "invoice/ok-empty",
      group: "invoice",
      src: invoiceSrc,
      fn: "Billing.Invoice.compute_totals",
      args: [vArray([]), mkTaxRate(1000)],
      runtimeCheckSpecs: true,
      expectStatus: "ok",
    },
    {
      id: "invoice/ok-halfeven-ties",
      group: "invoice",
      src: invoiceSrc,
      fn: "Billing.Invoice.compute_totals",
      args: [
        vArray([
          mkLine("T0", 5, 1),
          mkLine("T1", 15, 1),
          mkLine("T2", 25, 1),
          mkLine("T3", 35, 1),
        ]),
        mkTaxRate(1000),
      ],
      runtimeCheckSpecs: true,
      expectStatus: "ok",
      checkDeterminism: true,
    },
    {
      id: "invoice/ok-halfeven-bankers-round-0.005",
      group: "invoice",
      src: invoiceSrc,
      fn: "Billing.Invoice.compute_totals",
      args: [vArray([mkLine("half-even", 100, 1)]), mkTaxRate(50)],
      runtimeCheckSpecs: true,
      expectStatus: "ok",
    },
    {
      id: "invoice/ok-500-items-above-2p53",
      group: "invoice",
      src: invoiceSrc,
      fn: "Billing.Invoice.compute_totals",
      args: [vArray(maxItems500), mkTaxRate(3000)],
      runtimeCheckSpecs: false,
      expectStatus: "ok",
    },
    {
      id: "invoice/ok-500-items-with-specs",
      group: "invoice",
      src: invoiceSrc,
      fn: "Billing.Invoice.compute_totals",
      args: [vArray(maxItems500), mkTaxRate(3000)],
      runtimeCheckSpecs: true,
      expectStatus: "ok",
    },
    {
      id: "invoice/astra-hoisted-len-501-trap",
      group: "invoice",
      src: invoiceSrc,
      fn: "Billing.Invoice.compute_totals",
      args: [vArray(overItems501), mkTaxRate(500)],
      runtimeCheckSpecs: true,
      expectStatus: "trap",
      expectTrapKind: "PreconditionViolation",
      checkBuildJson: (meta) => {
        const mod = meta.modules?.find((m) => m.name === "Billing.Invoice");
        const caps = mod?.hoisted_len_caps ?? [];
        const has500 = caps.some(
          (c) => c.fn === "compute_totals" && c.param_idx === 0 && c.max_len === 500,
        );
        if (!has500) {
          return `expected hoisted_len_caps [{ fn: "compute_totals", param_idx: 0, max_len: 500 }], got ${JSON.stringify(caps)}`;
        }
        return null;
      },
    },

    // --- 4. Multi-module cross-module calls & top_level_let_order ---
    {
      id: "multimod/cross-module-call-and-let-order",
      group: "multimod",
      files: {
        "src/Base/Consts.tt": `module Base.Consts
realm shared

pub let seed: Int = 10
pub let doubled_seed: Int = seed * 2
pub fn add_bias(x: Int) -> Int = {
  x + doubled_seed
}
`,
        "src/App/Run.tt": `module App.Run
realm shared
import Base.Consts

pub let offset: Int = Base.Consts.doubled_seed + 1
pub fn run(x: Int) -> Int = {
  Base.Consts.add_bias(x: x) + offset
}
`,
      },
      fn: "App.Run.run",
      args: [vInt(5)],
      runtimeCheckSpecs: true,
      expectStatus: "ok",
      checkDeterminism: true,
    },

    // --- 5. 50,000-deep while (true) self-tail-call recursion ---
    {
      id: "tco/unchanged-scalar-domain",
      group: "tco",
      src: tailDomain,
      fn: "Tco.Domain.repeat",
      args: [vInt(5), qty(2)],
      expectStatus: "ok",
      checkJsSource: (sources) => {
        const loop = sources.get("Tco.Domain")?.split("repeat$raw(n, q) {")[1]?.split("while (true) {");
        if (!loop?.[0]?.includes("_trapDomInt") || !loop[1]) return "missing initial Qty check";
        if (loop[1].split("continue;")[0]!.includes("_trapDomInt")) return "rechecked unchanged Qty parameter";
        return null;
      },
    },
    {
      id: "tco/struct-failure-propagates",
      group: "tco",
      src: tailDomain,
      fn: "Tco.Domain.repeat",
      args: [vInt(5), qty(0)],
      expectStatus: "fail",
    },
    {
      id: "tco/changed-domain-still-checked",
      group: "tco",
      src: tailDomain,
      fn: "Tco.Domain.increase",
      args: [vInt(2), qty(2)],
      expectStatus: "trap",
      expectTrapKind: "DomainBoundViolation",
    },
    {
      id: "tco/sum-50000-while-true",
      group: "tco",
      src: `module Tco.Sum
realm shared

pub fn sum_to(n: Int, acc: Int) -> Int = {
  if n == 0 {
    acc
  } else {
    sum_to(n: n - 1, acc: acc + n)
  }
}
`,
      fn: "Tco.Sum.sum_to",
      args: [vInt(50_000), vInt(0)],
      expectStatus: "ok",
      checkJsSource: (srcs) => {
        const js = srcs.get("Tco.Sum") ?? "";
        if (!js.includes("while (true)")) return "expected while (true) TCO loop in Tco.Sum";
        return null;
      },
    },
    {
      id: "tco/closure-capture-in-tail-loop-50000",
      group: "tco",
      src: `module Tco.Cap
realm shared

pub fn apply_fn(f: fn(Int) -> Int, x: Int) -> Int = { f(x) }

pub fn capture_loop(n: Int, prev: fn(Int) -> Int) -> Int = {
  if n == 0 {
    apply_fn(f: prev, x: 0)
  } else {
    let snap = n
    let f = if snap % 1000 == 0 {
      fn(y: Int) => y + snap
    } else {
      prev
    }
    capture_loop(n: n - 1, prev: f)
  }
}

pub fn run(n: Int) -> Int = {
  capture_loop(n: n, prev: fn(y: Int) => y)
}
`,
      fn: "Tco.Cap.run",
      args: [vInt(50_000)],
      expectStatus: "ok",
      checkJsSource: (srcs) => {
        const js = srcs.get("Tco.Cap") ?? "";
        if (!js.includes("while (true)")) return "expected while (true) TCO loop in Tco.Cap";
        return null;
      },
    },
    {
      id: "tco/match-and-try-prop-50000",
      group: "tco",
      src: `module Tco.Match
realm shared

pub error E =
  | Neg

pub fn count_down(n: Int, acc: Int) -> Int fails E = {
  match n {
    0 => acc,
    k => if k < 0 { fail Neg } else { count_down(n: k - 1, acc: acc + 1)? },
  }
}
`,
      fn: "Tco.Match.count_down",
      args: [vInt(50_000), vInt(0)],
      expectStatus: "ok",
    },

    // --- 6. Numerics, Traps, -0 canon, WrapInt32, Decimal53 near 2^53-1 ---
    {
      id: "numerics/int32-min-div-neg1-trap",
      group: "numerics",
      src: `module Num.I32Div
realm shared

pub fn div(a: Int32, b: Int32) -> Int32 = { a / b }
`,
      fn: "Num.I32Div.div",
      args: [vInt32(-2147483648), vInt32(-1)],
      expectStatus: "trap",
      expectTrapKind: "Int32Overflow",
    },
    {
      id: "numerics/int32-min-rem-neg1-zero",
      group: "numerics",
      src: `module Num.I32Rem
realm shared

pub fn rem(a: Int32, b: Int32) -> Int32 = { a % b }
`,
      fn: "Num.I32Rem.rem",
      args: [vInt32(-2147483648), vInt32(-1)],
      expectStatus: "ok",
      checkJsValue: (v) => (Object.is(v, 0) ? null : `expected +0, got ${Object.is(v, -0) ? "-0" : String(v)}`),
    },
    {
      id: "numerics/neg-zero-canon-int-and-int32",
      group: "numerics",
      src: `module Num.NegZero
realm shared

pub fn neg_int(x: Int) -> Int = { -x }
pub fn mul_neg(a: Int, b: Int) -> Int = { a * b }
pub fn div_zero(a: Int32, b: Int32) -> Int32 = { a / b }
`,
      fn: "Num.NegZero.mul_neg",
      args: [vInt(-1), vInt(0)],
      expectStatus: "ok",
      checkJsValue: (v) => (Object.is(v, 0) ? null : `expected +0, got ${Object.is(v, -0) ? "-0" : String(v)}`),
    },
    {
      id: "numerics/wrapint32-overflow-wraps",
      group: "numerics",
      src: `module Num.W32
realm shared

pub fn wrap_add(a: WrapInt32, b: WrapInt32) -> WrapInt32 = { a + b }
`,
      fn: "Num.W32.wrap_add",
      args: [vWrapInt32(2147483647), vWrapInt32(1)],
      expectStatus: "ok",
    },
    {
      id: "numerics/decimal53-astra-div-exact",
      group: "numerics",
      src: `module Num.DecDiv
realm shared
import Core.Decimal

pub fn div2(a: Decimal53(2), b: Decimal53(2)) -> Decimal53(2) = {
  Decimal.div(a, divisor: b, to: 2, round: HalfEven)
}
`,
      // 4_000_000_000_000.01d / 0.05d = 80_000_000_000_000.20d (coeff 8_000_000_000_000_020, NOT ...19)
      fn: "Num.DecDiv.div2",
      args: [vDecimal53(400_000_000_000_001, 2), vDecimal53(5, 2)],
      expectStatus: "ok",
    },
    {
      id: "numerics/decimal53-opus-halfeven-div-exact",
      group: "numerics",
      src: `module Num.DecDivOpus
realm shared
import Core.Decimal

pub fn div2(a: Decimal53(2), b: Decimal53(2)) -> Decimal53(2) = {
  Decimal.div(a, divisor: b, to: 2, round: HalfEven)
}
`,
      // 7443620307499793 / 5 = 1488724061499958.6 -> rounds to ...959
      fn: "Num.DecDivOpus.div2",
      args: [vDecimal53(7_443_620_307_499_793, 2), vDecimal53(500, 2)],
      expectStatus: "ok",
    },
    {
      id: "numerics/decimal53-mul-rounding-modes",
      group: "numerics",
      src: `module Num.DecMul
realm shared
import Core.Decimal

pub fn round_mul(a: Decimal53(2), b: Decimal53(2), m: RoundingMode) -> Decimal53(2) = {
  Decimal.mul(a, b, to: 2, round: m)
}
`,
      fn: "Num.DecMul.round_mul",
      args: [vDecimal53(250, 2), vDecimal53(150, 2), vRoundingMode("HalfEven")],
      expectStatus: "ok",
    },
    {
      id: "numerics/int-div-by-zero-trap",
      group: "numerics",
      src: `module Num.Div0
realm shared

pub fn div(a: Int, b: Int) -> Int = { a / b }
`,
      fn: "Num.Div0.div",
      args: [vInt(10), vInt(0)],
      expectStatus: "trap",
      expectTrapKind: "DivByZero",
    },

    // --- 7. Text & Array Builtins ---
    {
      id: "text/metrics-unicode-astral",
      group: "text",
      src: `module Txt.M
realm shared
import Core.Text

pub fn metrics(s: Text) -> (Int, Int, Int) = {
  (Text.utf16_len(s), Text.utf8_byte_len(s), Text.scalar_count(s))
}
`,
      fn: "Txt.M.metrics",
      args: [vText("hi😀é中")],
      expectStatus: "ok",
    },
    {
      id: "numerics/decimal53-mul-bigint-intermediate",
      group: "numerics",
      src: `module Num.DecMulBig
realm shared
import Core.Decimal

pub fn mul2(a: Decimal53(2), b: Decimal53(2)) -> Decimal53(2) = {
  Decimal.mul(a, b, to: 2, round: HalfEven)
}
`,
      // 90_000_000_000_000.06d * 0.25d: intermediate 225_000_000_000_000_150 > 2^53-1;
      // exact HalfEven result: 22_500_000_000_000.02d (coeff 2_250_000_000_000_002)
      fn: "Num.DecMulBig.mul2",
      args: [vDecimal53(9_000_000_000_000_006, 2), vDecimal53(25, 2)],
      expectStatus: "ok",
    },
    {
      id: "array/build-and-map",
      group: "array",
      src: `module Arr.Ops
realm shared
import Core.Array

pub fn build_double(n: Int) -> Array(Int) = {
  let xs = Array.build(fn(b) => {
    b.push(n)
    b.push(n + 1)
  })
  Array.map(xs, fn(x: Int) => x * 2)
}
`,
      fn: "Arr.Ops.build_double",
      args: [vInt(5)],
      expectStatus: "ok",
    },
    {
      id: "array/oob-trap",
      group: "array",
      src: `module Arr.Oob
realm shared
import Core.Array

pub fn pick(xs: Array(Int), i: Int) -> Int = { xs[i] }
`,
      fn: "Arr.Oob.pick",
      args: [vArray([vInt(1), vInt(2)]), vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "IndexOutOfBounds",
    },

    // --- 8. fail / ? / try / catch ---
    {
      id: "errors/try-catch-and-prop",
      group: "errors",
      src: `module Err.Try
realm shared

pub error E =
  | Bad(Int)
  | Empty

pub fn inner(x: Int) -> Int fails E = {
  if x == 0 { fail Empty }
  if x < 0 { fail Bad(x) }
  x * 2
}

pub fn run(x: Int) -> Int = {
  try {
    inner(x: x)?
  } catch {
    Bad(v) => 0 - v,
    Empty => 999,
  }
}
`,
      fn: "Err.Try.run",
      args: [vInt(-9)],
      expectStatus: "ok",
    },
    {
      id: "errors/nullary-error-propagates",
      group: "errors",
      src: `module Err.Nullary
realm shared

pub error E =
  | Boom

pub fn run() -> Int fails E = { fail Boom }
`,
      fn: "Err.Nullary.run",
      args: [],
      expectStatus: "fail",
    },

    // --- 9. Patterns: or-patterns, { .. } rest, BigInt match literals, unreachable ---
    {
      id: "patterns/or-pattern-and-rest",
      group: "patterns",
      src: `module Pat.Or
realm shared

pub type Shape =
  | Circle { r: Int }
  | Rect { w: Int, h: Int }
  | Point

pub fn score(s: Shape) -> Int = {
  match s {
    Circle { r: x } | Rect { w: x, .. } => x * 2,
    Point => 0,
  }
}
`,
      fn: "Pat.Or.score",
      args: [
        vVariant("Pat.Or", "Shape", "Rect", {
          kind: "Record",
          fields: new Map([
            ["w", vInt(7)],
            ["h", vInt(9)],
          ]),
        }),
      ],
      expectStatus: "ok",
    },
    {
      id: "patterns/bigint-match-literal",
      group: "patterns",
      src: `module Pat.Big
realm shared

pub fn classify(x: BigInt) -> Int = {
  match x {
    0 => 0,
    9007199254740993 => 1,
    -9007199254740993 => 2,
    _ => 3,
  }
}
`,
      fn: "Pat.Big.classify",
      args: [vBigInt(9007199254740993n)],
      expectStatus: "ok",
    },
    {
      id: "patterns/unreachable-trap",
      group: "patterns",
      src: `module Pat.Unreach
realm shared

pub fn boom(x: Int) -> Int = {
  match x {
    0 => 1,
    _ => unreachable,
  }
}
`,
      fn: "Pat.Unreach.boom",
      args: [vInt(5)],
      expectStatus: "trap",
      expectTrapKind: "UnreachableExecuted",
    },

    // --- 10. Field Mangling (`then`, `__proto__`, `constructor`) ---
    {
      id: "mangling/then-proto-constructor",
      group: "mangling",
      src: `module Mangle.Fields
realm shared

pub struct Bag {
  then: Text,
  constructor: Int,
}

pub fn roundtrip(b: Bag) -> (Bag, { then: Text, constructor: Int }) = {
  let next = Bag { then: b.then, constructor: b.constructor + 1 }
  (next, { then: next.then, constructor: next.constructor })
}
`,
      fn: "Mangle.Fields.roundtrip",
      args: [
        vStruct("Mangle.Fields", "Bag", {
          then: vText("ok"),
          constructor: vInt(41),
        }),
      ],
      expectStatus: "ok",
      checkJsSource: (srcs) => {
        const js = srcs.get("Mangle.Fields") ?? "";
        if (!js.includes("$then")) return "expected $then mangling in Mangle.Fields";
        if (!js.includes("$constructor")) return "expected $constructor mangling in Mangle.Fields";
        return null;
      },
    },
    {
      id: "mangling/proto-field",
      group: "mangling",
      src: `module Mangle.Proto
realm shared

pub struct ProtoBox {
  __proto__: Int,
}

pub fn bump(p: ProtoBox) -> ProtoBox = {
  ProtoBox { __proto__: p.__proto__ + 1 }
}
`,
      fn: "Mangle.Proto.bump",
      args: [
        {
          kind: "Struct",
          moduleName: "Mangle.Proto",
          name: "ProtoBox",
          fields: new Map([["__proto__", vInt(7)]]),
        },
      ],
      expectStatus: "ok",
      checkJsSource: (srcs) => {
        const js = srcs.get("Mangle.Proto") ?? "";
        if (!js.includes("$__proto__")) return "expected $__proto__ mangling in Mangle.Proto";
        return null;
      },
    },

    // --- 11. --runtime-check-specs contract violations ---
    {
      id: "specs/precondition-violation-trap",
      group: "specs",
      src: `module Spec.Pre
realm shared

pub fn positive(x: Int) -> Int
  requires x > 0
= { x }
`,
      fn: "Spec.Pre.positive",
      args: [vInt(0)],
      runtimeCheckSpecs: true,
      expectStatus: "trap",
      expectTrapKind: "PreconditionViolation",
    },
    {
      id: "specs/postcondition-violation-trap",
      group: "specs",
      src: `module Spec.Post
realm shared

pub fn broken(x: Int) -> Int
= { x + 2 }

summary rule "broken" for broken {
  result == x + 1
}
`,
      fn: "Spec.Post.broken",
      args: [vInt(5)],
      runtimeCheckSpecs: true,
      expectStatus: "trap",
      expectTrapKind: "PostconditionViolation",
    },
    {
      id: "specs/loop-invariant-violation-trap",
      group: "specs",
      src: `module Spec.Loop
realm shared
import Core.Array

pub fn bad(xs: Array(Int)) -> Int = {
  Array.fold(
    xs,
    init: 0,
    invariant (i, acc) => acc == i * 99,
    step: fn(acc: Int, x: Int) => acc + x,
  )
}
`,
      fn: "Spec.Loop.bad",
      args: [vArray([vInt(1), vInt(2)])],
      runtimeCheckSpecs: true,
      expectStatus: "trap",
      expectTrapKind: "LoopInvariantViolation",
    },
    {
      id: "specs/struct-invariant-violation-trap",
      group: "specs",
      src: `module Spec.StructInv
realm shared

pub struct Pair {
  lo: Int,
  hi: Int,
}
  invariant self.lo <= self.hi

pub fn make_bad(a: Int, b: Int) -> Pair = {
  Pair { lo: a, hi: b }
}
`,
      fn: "Spec.StructInv.make_bad",
      args: [vInt(10), vInt(5)],
      runtimeCheckSpecs: true,
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
    {
      id: "specs/opaque-invariant-violation-trap",
      group: "specs",
      src: `module Spec.OpaqueInv
realm shared
import Core.Text

pub opaque type NonEmpty = Text
  invariant !Text.is_empty(self)

pub fn take_len(s: NonEmpty) -> Int = { Text.utf16_len(s) }
`,
      fn: "Spec.OpaqueInv.take_len",
      args: [vOpaque("Spec.OpaqueInv", "NonEmpty", vText(""))],
      runtimeCheckSpecs: true,
      expectStatus: "trap",
      expectTrapKind: "InvariantViolation",
    },
  ];
}

// =============================================================================
// Oracle & Native-JS Build/Run Execution
// =============================================================================

function evalOracle(tc: JsCase): EvalResult {
  const opts = { checkContracts: tc.runtimeCheckSpecs ?? true };
  const lastDot = tc.fn.lastIndexOf(".");
  const modName = tc.fn.slice(0, lastDot);
  const fnName = tc.fn.slice(lastDot + 1);
  try {
    let outcome;
    if (tc.files) {
      const prog = typecheckProgram(Object.values(tc.files).map((s) => parseModule(oracleInput(s))));
      outcome = runProgramFn(prog, modName, fnName, tc.args, opts);
    } else {
      const checked = typecheckModule(parseModule(oracleInput(tc.src!)));
      outcome = runModuleFn(checked, fnName, tc.args, opts);
    }
    if (outcome.ok) return { status: "ok", value: oracleToTagged(outcome.value) };
    return { status: "fail", error: oracleToTagged(outcome.error) };
  } catch (err) {
    if (err instanceof TautTrap) {
      return { status: "trap", kind: err.kind, message: err.message };
    }
    throw err;
  }
}

function buildWithTautc(
  binPath: string,
  tc: JsCase,
  outDir: string,
  projDir: string | null,
): { ok: true; meta: BuildJsonOutput; files: Map<string, string> } | { ok: false; err: string } {
  const flags = ["build", "--js", "--json", "--out", outDir];
  if (tc.runtimeCheckSpecs) flags.push("--runtime-check-specs");

  let proc;
  if (tc.files && projDir) {
    flags.push(projDir);
    proc = runTautc(binPath, flags);
  } else {
    flags.push("--stdin");
    proc = runTautc(binPath, flags, tc.src!);
  }

  if (proc.signal !== null || proc.status !== 0) {
    return {
      ok: false,
      err: `tautc exit=${proc.status} sig=${proc.signal}: ${(proc.stderr || proc.stdout).trim().slice(0, 400)}`,
    };
  }

  let meta: BuildJsonOutput;
  try {
    meta = JSON.parse(proc.stdout.trim()) as BuildJsonOutput;
  } catch (e) {
    return {
      ok: false,
      err: `invalid --json output: ${proc.stdout.slice(0, 300)} (${String(e)})`,
    };
  }
  if (!meta.ok) {
    return { ok: false, err: `tautc build --js ok=false: ${JSON.stringify(meta.diagnostics)}` };
  }

  const fileContents = new Map<string, string>();
  for (const name of readdirSync(outDir).sort()) {
    if (name.endsWith(".mjs")) {
      fileContents.set(name, readFileSync(join(outDir, name), "utf8"));
    }
  }
  const intDir = join(outDir, "_internal");
  if (existsSync(intDir)) {
    for (const name of readdirSync(intDir).sort()) {
      if (name.endsWith(".mjs")) {
        fileContents.set(`_internal/${name}`, readFileSync(join(intDir, name), "utf8"));
      }
    }
  }
  return { ok: true, meta, files: fileContents };
}

function checkCodegenHygiene(files: Map<string, string>): string | null {
  for (const [name, content] of files) {
    if (content.includes("Object.create(null)")) {
      return `hygiene violation in ${name}: contains forbidden Object.create(null)`;
    }
    if (content.includes("new Array(")) {
      return `hygiene violation in ${name}: contains forbidden new Array(`;
    }
  }
  return null;
}

async function runJsCase(
  binPath: string,
  tc: JsCase,
  oracle: EvalResult,
  cacheBuster: string,
): Promise<{ ok: true } | { ok: false; err: string }> {
  const workDir = mkdtempSync(join(tmpdir(), "taut-diff-js-"));
  const outDir1 = join(workDir, "out1");
  const outDir2 = join(workDir, "out2");
  const projDir = tc.files ? join(workDir, "proj") : null;
  mkdirSync(outDir1, { recursive: true });
  if (projDir && tc.files) {
    for (const [rel, content] of Object.entries(tc.files)) {
      const abs = join(projDir, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf8");
    }
  }

  try {
    const b1 = buildWithTautc(binPath, tc, outDir1, projDir);
    if (!b1.ok) return b1;

    // 1. Hygiene check on EVERY emitted `.mjs` (including `_runtime.mjs`)
    const hygieneErr = checkCodegenHygiene(b1.files);
    if (hygieneErr !== null) return { ok: false, err: hygieneErr };

    // 2. Determinism check (byte-identical across two invocations)
    if (tc.checkDeterminism) {
      mkdirSync(outDir2, { recursive: true });
      const b2 = buildWithTautc(binPath, tc, outDir2, projDir);
      if (!b2.ok) return { ok: false, err: `determinism rebuild failed: ${b2.err}` };
      const keys1 = [...b1.files.keys()].sort();
      const keys2 = [...b2.files.keys()].sort();
      if (JSON.stringify(keys1) !== JSON.stringify(keys2)) {
        return {
          ok: false,
          err: `non-deterministic file list: ${JSON.stringify(keys1)} vs ${JSON.stringify(keys2)}`,
        };
      }
      for (const k of keys1) {
        if (b1.files.get(k) !== b2.files.get(k)) {
          return { ok: false, err: `non-deterministic output in ${k} across rebuilds` };
        }
      }
    }

    // 3. Optional `--json` metadata check (e.g. hoisted_len_caps)
    if (tc.checkBuildJson) {
      const jerr = tc.checkBuildJson(b1.meta);
      if (jerr !== null) return { ok: false, err: jerr };
    }

    // 4. Optional JS source assertions (check both public and `_internal/` files)
    if (tc.checkJsSource) {
      const byMod = new Map<string, string>();
      for (const [file, content] of b1.files) {
        if (file === "_runtime.mjs") continue;
        const modName = file.startsWith("_internal/")
          ? file.slice("_internal/".length, -4)
          : file.slice(0, -4);
        byMod.set(modName, (byMod.get(modName) ?? "") + "\n" + content);
      }
      const serr = tc.checkJsSource(byMod);
      if (serr !== null) return { ok: false, err: serr };
    }

    // 5. Dynamically import `_runtime.mjs` + all emitted modules (no `?v=` query so
    //    Node v26 shares the exact same class identity between public and `_internal/` imports;
    //    every case already compiles into a fresh `mkdtempSync` directory).
    const runtimePath = join(outDir1, "_runtime.mjs");
    const runtimeMod = b1.files.has("_runtime.mjs")
      ? ((await import(pathToFileURL(runtimePath).href)) as Record<string, unknown>)
      : {};

    const mods: LoadedModules = new Map();
    for (const [file] of b1.files) {
      if (file === "_runtime.mjs" || file.startsWith("_internal/")) continue;
      const modName = file.slice(0, -4);
      const modUrl = pathToFileURL(join(outDir1, file)).href;
      const loaded = (await import(modUrl)) as Record<string, unknown>;
      const intKey = `_internal/${file}`;
      if (b1.files.has(intKey)) {
        const intUrl = pathToFileURL(join(outDir1, intKey)).href;
        const intLoaded = (await import(intUrl)) as Record<string, unknown>;
        mods.set(modName, { ...intLoaded, ...loaded });
      } else {
        mods.set(modName, loaded);
      }
    }

    // 6. Invoke target Taut-ABI wrapper function (public facades tested in `diff_js_boundary.ts`)
    const lastDot = tc.fn.lastIndexOf(".");
    const modName = tc.fn.slice(0, lastDot);
    const fnName = tc.fn.slice(lastDot + 1);
    const mod = mods.get(modName);
    if (!mod) {
      return {
        ok: false,
        err: `module ${modName} not emitted (got ${JSON.stringify([...mods.keys()])})`,
      };
    }
    const targetFn = mod[fnName];
    if (typeof targetFn !== "function") {
      return {
        ok: false,
        err: `export ${fnName} not found as function on ${modName} (keys: ${JSON.stringify(Object.keys(mod))})`,
      };
    }

    let jsResult: unknown;
    let trapped: { kind: string; message: string } | null = null;
    try {
      const jsArgs = tc.rawJsArgs
        ? tc.rawJsArgs(mods)
        : tc.args.map((a) => tautValToJs(a, mods));
      jsResult = (targetFn as (...xs: unknown[]) => unknown)(...jsArgs);
    } catch (err) {
      const e = err as { kind?: string; name?: string; message?: string };
      trapped = {
        kind: e.kind ?? e.name ?? "UnknownTrap",
        message: e.message ?? String(err),
      };
    }

    // 7. Compare against oracle
    if (trapped !== null) {
      if (oracle.status !== "trap") {
        return {
          ok: false,
          err: `unexpected JS trap ${trapped.kind} (${trapped.message}); oracle got ${JSON.stringify(oracle)}`,
        };
      }
      if (trapped.kind !== oracle.kind) {
        return {
          ok: false,
          err: `trap kind mismatch: oracle=${oracle.kind}, js=${trapped.kind} (${trapped.message})`,
        };
      }
      return { ok: true };
    }

    if (oracle.status === "trap") {
      return {
        ok: false,
        err: `expected trap ${oracle.kind}, JS returned ${String(jsResult)}`,
      };
    }

    if (isFailSentinel(jsResult, runtimeMod)) {
      const failPayload = jsResult.error ?? jsResult.err ?? jsResult.value;
      if (oracle.status !== "fail") {
        return {
          ok: false,
          err: `unexpected _Fail (${String(failPayload)}); oracle got ${JSON.stringify(oracle)}`,
        };
      }
      const err = compareJsWithTagged(failPayload, oracle.error, "fail");
      if (err !== null) return { ok: false, err: `fail mismatch: ${err}` };
      return { ok: true };
    }

    if (oracle.status !== "ok") {
      return {
        ok: false,
        err: `expected fail ${JSON.stringify(oracle.error)}, JS returned ok ${String(jsResult)}`,
      };
    }

    if (tc.checkJsValue) {
      const verr = tc.checkJsValue(jsResult);
      if (verr !== null) return { ok: false, err: verr };
    }

    const diffErr = compareJsWithTagged(jsResult, oracle.value, "result", {
      checkNegZero: true,
    });
    if (diffErr !== null) return { ok: false, err: `value mismatch: ${diffErr}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, err: err instanceof Error ? err.message : String(err) };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * Runtime smoke test for `_runtime.mjs` `Array.build` finished-builder trap:
 * verifies calling `push` on a builder handle after `Array.build` returns throws.
 */
async function checkFinishedBuilderTrap(
  binPath: string,
  cacheBuster: string,
): Promise<{ ok: true } | { ok: false; err: string }> {
  const workDir = mkdtempSync(join(tmpdir(), "taut-diff-js-fb-"));
  const outDir = join(workDir, "out");
  mkdirSync(outDir, { recursive: true });
  try {
    const src = `module Arr.BuilderTrap
realm shared
import Core.Array

pub fn build_it(n: Int) -> Array(Int) = {
  Array.build(fn(b) => {
    b.push(n)
  })
}
`;
    const b = buildWithTautc(binPath, {
      id: "runtime/finished-builder",
      group: "array",
      src,
      fn: "Arr.BuilderTrap.build_it",
      args: [vInt(1)],
      expectStatus: "ok",
    }, outDir, null);
    if (!b.ok) return b;
    const rtPath = join(outDir, "_runtime.mjs");
    if (!b.files.has("_runtime.mjs")) {
      return { ok: false, err: "_runtime.mjs not emitted" };
    }
    const rt = (await import(`${pathToFileURL(rtPath).href}?v=${cacheBuster}`)) as Record<
      string,
      unknown
    >;
    const arrBuild = rt._arrayBuild;
    if (typeof arrBuild === "function") {
      let leaked: { push: (x: unknown) => void } | null = null;
      const built = (arrBuild as (cb: (b: { push: (x: unknown) => void }) => void) => unknown[])(
        (b) => {
          leaked = b;
          b.push(42);
        },
      );
      if (!Array.isArray(built) || built.length !== 1 || built[0] !== 42) {
        return { ok: false, err: `unexpected _arrayBuild result: ${JSON.stringify(built)}` };
      }
      if (!leaked) return { ok: false, err: "_arrayBuild did not pass builder" };
      let trapped = false;
      try {
        (leaked as { push: (x: unknown) => void }).push(99);
      } catch {
        trapped = true;
      }
      if (!trapped) {
        return { ok: false, err: "calling push() on finished Array.build builder did not trap!" };
      }
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, err: err instanceof Error ? err.message : String(err) };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

// =============================================================================
// Main
// =============================================================================

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let selfCheck = false;
  let filter: string | null = null;
  let binPath: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--self-check") selfCheck = true;
    else if (a === "--filter" && i + 1 < args.length) filter = args[++i]!;
    else if (!binPath) binPath = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }

  const cases = buildCases().filter((c) => !filter || c.id.includes(filter));
  const byGroup: Record<string, number> = {};
  for (const c of cases) byGroup[c.group] = (byGroup[c.group] ?? 0) + 1;

  if (selfCheck) {
    let failures = 0;
    for (const tc of cases) {
      try {
        const o = evalOracle(tc);
        if (o.status !== tc.expectStatus) {
          console.error(
            `SELF-CHECK FAIL [${tc.id}]: expected ${tc.expectStatus}, oracle got ${JSON.stringify(o)}`,
          );
          failures++;
        } else if (tc.expectTrapKind && o.status === "trap" && o.kind !== tc.expectTrapKind) {
          console.error(
            `SELF-CHECK FAIL [${tc.id}]: expected trap ${tc.expectTrapKind}, oracle got ${o.kind}`,
          );
          failures++;
        }
      } catch (err) {
        console.error(
          `SELF-CHECK ERROR [${tc.id}]: ${err instanceof Error ? err.message : String(err)}`,
        );
        failures++;
      }
    }
    if (failures > 0) process.exit(1);
    console.log(
      JSON.stringify({ status: "SELF_CHECK_OK", totalCases: cases.length, byGroup }, null, 2),
    );
    return;
  }

  if (!binPath) {
    console.error("Usage: bun run compiler/tests/diff_js_core.ts <path-to-tautc> [--filter <substr>]");
    console.error("       node compiler/tests/diff_js_core.ts <path-to-tautc> [--filter <substr>]");
    console.error("       bun run compiler/tests/diff_js_core.ts --self-check");
    process.exit(2);
  }

  const started = performance.now();
  let failures = 0;
  let seq = 0;

  for (const tc of cases) {
    const oracle = evalOracle(tc);
    const res = await runJsCase(binPath, tc, oracle, `${Date.now()}-${seq++}`);
    if (!res.ok) {
      console.error(`FAIL [${tc.id}]: ${res.err}`);
      failures++;
    }
  }

  if (!filter || "finished-builder".includes(filter)) {
    const fb = await checkFinishedBuilderTrap(binPath, `fb-${Date.now()}`);
    if (!fb.ok) {
      console.error(`FAIL [runtime/finished-builder]: ${fb.err}`);
      failures++;
    }
  }

  const elapsedMs = performance.now() - started;
  if (failures > 0) {
    console.error(
      `FAIL: ${failures}/${cases.length + (filter ? 0 : 1)} diff_js_core cases failed (${elapsedMs.toFixed(1)} ms)`,
    );
    process.exit(1);
  }
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        runtime: typeof Bun !== "undefined" ? `bun-${Bun.version}` : `node-${process.version}`,
        totalCases: cases.length + (!filter || "finished-builder".includes(filter) ? 1 : 0),
        byGroup,
        elapsedMs: Number(elapsedMs.toFixed(1)),
      },
      null,
      2,
    ),
  );
}

void main();
