// Runs one Taut function in the frozen Phase 0A interpreter, in tautc's
// interpreter and in tautc's JavaScript, and compares the three outcomes.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TautTrap } from "../../../phase0/0a-kernel/src/errors.ts";
import { runProgramFn, type TautValue } from "../../../phase0/0a-kernel/src/interpreter.ts";
import { formatDecimal53 } from "../../../phase0/0a-kernel/src/numerics.ts";
import { parseModule } from "../../../phase0/0a-kernel/src/parser.ts";
import { typecheckProgram } from "../../../phase0/0a-kernel/src/typecheck.ts";
import { oracleInput, tautInput } from "../oracleInput.ts";
import { mkTmp, run, writeFiles } from "./harness.ts";

export type Outcome =
  | { status: "ok"; value: TautValue }
  | { status: "fail"; error: TautValue }
  | { status: "trap"; kind: string };

/** A module, or the files of a project. */
export type Source = string | Readonly<Record<string, string>>;

/** What to run: `fn` is `Module.name`. Contracts are checked unless `contracts` is false. */
export interface Call { src: Source; fn: string; args: readonly TautValue[]; contracts?: boolean }

export function evalOracle({ src, fn, args, contracts = true }: Call): Outcome {
  const program = typecheckProgram((typeof src === "string" ? [src] : Object.values(src)).map((s) => parseModule(oracleInput(s))));
  const dot = fn.lastIndexOf(".");
  try {
    const out = runProgramFn(program, fn.slice(0, dot), fn.slice(dot + 1), args, { checkContracts: contracts });
    return out.ok ? { status: "ok", value: out.value } : { status: "fail", error: out.error };
  } catch (e) {
    if (e instanceof TautTrap) return { status: "trap", kind: e.kind };
    throw e;
  }
}

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

const bits = (n: number) => new DataView(new Float64Array([n]).buffer).getBigUint64(0, true).toString(16).padStart(16, "0");
const byName = ([a]: readonly [string, unknown], [b]: readonly [string, unknown]) => (a < b ? -1 : 1);
const tagFields = (fields: ReadonlyMap<string, TautValue>): Json => [...fields].sort(byName).map(([k, v]) => [k, tag(v)]);

/** The JSON encoding that `tautc __diff-eval` reads and prints. */
export function tag(v: TautValue): Json {
  switch (v.kind) {
    case "Int":
    case "Int32":
    case "BigInt":
      return { k: v.kind, v: String(v.value) };
    case "WrapInt32":
      return { k: v.kind, v: v.value | 0 };
    case "Bool":
    case "Text":
      return { k: v.kind, v: v.value };
    case "Decimal53":
    case "DecimalBig":
      return { k: v.kind, c: String(v.coeff), s: v.scale };
    case "Float64":
    case "FiniteFloat":
      return { k: "Float64", bits: bits(v.value) };
    case "Unit":
      return { k: v.kind };
    case "Tuple":
    case "Array":
      return { k: v.kind, v: v.elements.map(tag) };
    case "Record":
      return { k: v.kind, v: tagFields(v.fields) };
    case "Struct":
      return { k: v.kind, def: `${v.moduleName}.${v.name}`, v: tagFields(v.fields) };
    case "Domain":
    case "Opaque":
      return { k: v.kind, def: `${v.moduleName}.${v.name}`, inner: tag(v.inner) };
    case "Variant": {
      if (v.ownerModule === "Core" && v.ownerName === "RoundingMode") return { k: "RoundingMode", v: v.variant };
      const p = v.payload;
      const payload = p.kind === "Nullary" ? null
        : p.kind === "Record" ? { k: "Record", v: tagFields(p.fields) }
        : p.args.length === 1 ? tag(p.args[0]!) : p.args.map(tag);
      return { k: v.kind, owner: `${v.ownerModule}.${v.ownerName}`, tag: v.variant, payload };
    }
    default:
      throw new Error(`${v.kind} values have no JSON encoding`);
  }
}

function describe(o: Outcome): string {
  if (o.status === "trap") return `trap ${o.kind}`;
  return `${o.status} ${JSON.stringify(tag(o.status === "ok" ? o.value : o.error))}`;
}

/** Runs the call in tautc's interpreter; the result reads like `describe` of the oracle's. */
export function evalNative(bin: string, { src, fn, args, contracts = true }: Call): string {
  const flags = ["--fn", fn, "--args", JSON.stringify(args.map(tag)), ...(contracts ? [] : ["--no-contracts"])];
  let r;
  if (typeof src === "string") r = run(bin, ["__diff-eval", "--stdin", ...flags], { input: tautInput(src) });
  else {
    const root = mkTmp();
    writeFiles(root, src);
    r = run(bin, ["__diff-eval", root, ...flags]);
  }
  if (r.status !== 0) throw new Error(`__diff-eval exited ${r.status}: ${r.stderr || r.stdout}`);
  const out = JSON.parse(r.stdout);
  return out.status === "trap" ? `trap ${out.kind}` : `${out.status} ${JSON.stringify(out.status === "ok" ? out.value : out.error)}`;
}

function formatDecimal(coeff: number | bigint, scale: number): string {
  if (typeof coeff === "number") return formatDecimal53(coeff, scale);
  const digits = String(coeff < 0n ? -coeff : coeff).padStart(scale + 1, "0");
  return `${coeff < 0n ? "-" : ""}${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

/** The value as an exported function takes and returns it in JavaScript. */
export function toJs(v: TautValue): unknown {
  switch (v.kind) {
    case "Int":
    case "Int32":
    case "WrapInt32":
    case "BigInt":
    case "Float64":
    case "FiniteFloat":
    case "Bool":
    case "Text":
      return v.value;
    case "Unit":
      return undefined;
    case "Decimal53":
    case "DecimalBig":
      return formatDecimal(v.coeff, v.scale);
    case "Domain":
    case "Opaque":
      return toJs(v.inner);
    case "Tuple":
    case "Array":
      return v.elements.map(toJs);
    case "Struct":
    case "Record":
      return Object.fromEntries([...v.fields].map(([k, f]) => [k, toJs(f)]));
    case "Variant": {
      const p = v.payload;
      if (p.kind === "Nullary") return v.variant;
      if (p.kind === "Record") return { tag: v.variant, ...Object.fromEntries([...p.fields].map(([k, f]) => [k, toJs(f)])) };
      return p.args.length === 1 ? { tag: v.variant, value: toJs(p.args[0]!) } : { tag: v.variant, values: p.args.map(toJs) };
    }
    default:
      throw new Error(`${v.kind} values do not cross the JavaScript boundary`);
  }
}

/** Prints a JavaScript value so that `-0`, NaN, bigint and undefined stay distinct. */
export function show(x: unknown): string {
  if (typeof x === "bigint") return `${x}n`;
  if (typeof x === "string") return JSON.stringify(x);
  if (Array.isArray(x)) return `[${x.map(show).join(", ")}]`;
  // An argument may write a variant without fields as its bare name.
  if (typeof x === "object" && x !== null && "tag" in x && Object.keys(x).length === 1) return show(x.tag);
  if (typeof x === "object" && x !== null) return `{${Object.entries(x).sort(byName).map(([k, v]) => `${k}: ${show(v)}`).join(", ")}}`;
  return Object.is(x, -0) ? "-0" : String(x);
}

type JsResult = { ok: true; value: unknown } | { ok: false; error: { kind: string } };
export type JsModule = Record<string, (...args: unknown[]) => JsResult>;

/** Builds JavaScript and returns the output folder. */
export function buildJs(bin: string, src: Source, contracts: boolean): string {
  const out = mkTmp();
  const flags = ["build", "--js", "--no-cache", "--out", out, ...(contracts ? ["--runtime-check-specs"] : [])];
  let r;
  if (typeof src === "string") r = run(bin, [...flags, "--stdin"], { input: tautInput(src) });
  else {
    const root = mkTmp();
    writeFiles(root, src);
    r = run(bin, [...flags, root]);
  }
  if (r.status !== 0) throw new Error(`build --js exited ${r.status}: ${r.stderr || r.stdout}`);
  return out;
}

export const importJs = (out: string, module: string): Promise<JsModule> => import(pathToFileURL(join(out, `${module}.mjs`)).href);

/** The outcome of the exported function in JavaScript, printed. */
export async function evalJs(bin: string, { src, fn, args, contracts = true }: Call): Promise<string> {
  const out = buildJs(bin, src, contracts);
  const dot = fn.lastIndexOf(".");
  try {
    const f = (await importJs(out, fn.slice(0, dot)))[fn.slice(dot + 1)];
    if (!f) throw new Error(`the JavaScript module does not export ${fn}`);
    const r = f(...args.map(toJs));
    // A contract that fails at the boundary is an error value; deeper traps are thrown.
    return r.ok ? `ok ${show(r.value)}` : `fail ${r.error.kind}`.replace("fail Taut.Boundary.", "trap ");
  } catch (e) {
    if (e instanceof Error && "kind" in e) return `trap ${e.kind}`;
    throw e;
  }
}

export function expectedJs(o: Outcome): string {
  switch (o.status) {
    case "ok":
      return `ok ${show(toJs(o.value))}`;
    case "trap":
      return `trap ${o.kind}`;
    case "fail":
      if (o.error.kind !== "Variant") throw new Error(`${o.error.kind} is not an error value`);
      return `fail ${o.error.ownerModule}.${o.error.ownerName}.${o.error.variant}`;
  }
}

function same(who: string, got: string, want: string): void {
  if (got !== want) throw new Error(`${who} gave ${got}, the oracle ${want}`);
}

export function compareNative(bin: string, call: Call): void {
  same("tautc's interpreter", evalNative(bin, call), describe(evalOracle(call)));
}

/** The oracle, tautc's interpreter and the exported JavaScript function must agree. */
export async function compareAll(bin: string, call: Call): Promise<void> {
  const want = evalOracle(call);
  same("tautc's interpreter", evalNative(bin, call), describe(want));
  same("JavaScript", await evalJs(bin, call), expectedJs(want));
}
