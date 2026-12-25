/**
 * Taut Phase 0C — ES Module (.mjs) & Strict TypeScript (.d.ts) Code Generator.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §3.2, §3.3, §5.3, §5.4, §6.2.
 *
 * Key architectural invariants:
 * - Consumes `CheckedModule` / `CheckedProgram` and the shared typed `DecisionTree` from `phase0/0a-kernel`.
 * - Module-private internal fast path (`_fn$<name>$raw`): NEVER exported from generated ESM.
 * - Frozen-shape ES classes for structs, payload ADTs, errors, and egress records (NEVER `Object.create(null)`).
 * - Nullary data enums emit contiguous SMIs (0, 1, ...); `error` types are NEVER erased to raw SMIs
 *   (nullary error variants emit zero-alloc singletons of their distinct `error` class).
 * - PACKED array emission (`const out = []; for (...) out.push(...);` and `arr.slice()`, NEVER `new Array(n)`).
 * - Cold out-of-line trap helpers & cold out-of-line boundary failure constructors (`_bf*`),
 *   keeping hot ingress/exec bytecode compact for V8 TurboFan & JSC FTL inlining + escape analysis.
 * - Zero-alloc internal `_Fail` sentinel ABI + zero-alloc `_BndFail` boundary decode sentinel.
 * - Exact 53-bit `number` fast path + `BigInt` fallback for `Decimal53` (integer quotient/remainder `div`, NEVER float).
 * - Guaranteed `while (true)` self-tail-call lowering (closure-capture-safe per-iteration `const` bindings)
 *   and flat-loop `Array.fold` lowering.
 * - Hostile JS boundary defense at `export fn`: single-read `Object.hasOwn` dense ingress, concrete safety caps
 *   (depth <= 32, nodes <= 250_000, bytes <= 32 MiB, array <= 1_000_000, string <= 2^24 UTF-16),
 *   `typeof s === "string" && s.isWellFormed()`, `-0` canonicalization, sparse-array & `__proto__` rejection,
 *   exact canonical decimal string decoding (defeating `9007199254740991.4` & huge decimal DoS),
 *   unconditional `then` field mangling (`$then`) + `Object.prototype.then` shadowing,
 *   relational invariants & `MathInt`/`MathDecimal`/`WrapInt32`-exact `requires` checked strictly on completed
 *   private copies (never re-reading hostile JS inputs), copy-on-egress deep-frozen detachment,
 *   qualified error kinds (`<Mod>.<Err>.<Var>` & `Taut.Boundary.*`), and `Secret(a)` redaction.
 * - Strict `.d.ts` output with branded decimal/opaque types, discriminated `Outcome<T, E>` unions, and zero `any`.
 */

import {
  type AdtDecl,
  type BinaryExpr,
  type BlockExpr,
  type CallArg,
  type CallExpr,
  type DomainDecl,
  type ErrorDecl,
  type Expr,
  type FieldExpr,
  type FnDecl,
  type ForExpr,
  type IfExpr,
  type LambdaExpr,
  type LetDecl,
  type MatchExpr,
  type OpaqueTypeDecl,
  type Pattern,
  type PipeExpr,
  type RecordLitExpr,
  type StructDecl,
  type StructLitExpr,
  type TryExpr,
  type UnaryExpr,
} from "../../0a-kernel/src/ast.ts";
import {
  MAX_INT32_BIG,
  MAX_SAFE_INT_BIG,
  MIN_INT32_BIG,
  MIN_SAFE_INT_BIG,
  parseDecimal53Literal,
  parseDecimalBigLiteral,
} from "../../0a-kernel/src/numerics.ts";
import {
  type AccessPath,
  type CompiledMatch,
  type DecisionBranch,
  type DecisionTree,
  type DomainTy,
  type ErrorTy,
  type OpaqueTy,
  type StructTy,
  type SwitchTest,
  type Ty,
  type VariantShape,
} from "../../0a-kernel/src/patterns.ts";
import {
  type AdtDef,
  type CheckedModule,
  type CheckedProgram,
  type DomainDef,
  type ErrorDef,
  type NarrowingObligation,
  type OpaqueDef,
  type OpaqueObligation,
  type StructDef,
  formatType,
} from "../../0a-kernel/src/typecheck.ts";

// ============================================================================
// Public API
// ============================================================================

export interface CodegenOptions {
  /** Emit header/section comments (default: true). */
  readonly comments?: boolean | undefined;
}

export interface CompiledModuleOutput {
  readonly moduleName: string;
  readonly js: string;
  readonly dts: string;
}

export function compileModule(
  checked: CheckedModule,
  opts: CodegenOptions = {},
): CompiledModuleOutput {
  const ctx = new ModuleCodegen(checked, new Map([[checked.iface.moduleName, checked]]), opts);
  return ctx.compile();
}

export function compileProgram(
  program: CheckedProgram,
  opts: CodegenOptions = {},
): ReadonlyMap<string, CompiledModuleOutput> {
  const out = new Map<string, CompiledModuleOutput>();
  for (const modName of program.order) {
    const checked = program.modules.get(modName);
    if (checked !== undefined) {
      const ctx = new ModuleCodegen(checked, program.modules, opts);
      out.set(modName, ctx.compile());
    }
  }
  return out;
}

// ============================================================================
// Identifier Escaping, Type Substitution & Unconditional `then` Field Mangling
// ============================================================================

const JS_RESERVED = new Set<string>([
  "await", "break", "case", "catch", "class", "const", "continue", "debugger",
  "default", "delete", "do", "else", "enum", "export", "extends", "false",
  "finally", "for", "function", "if", "import", "in", "instanceof", "let",
  "new", "null", "package", "private", "protected", "public", "return",
  "static", "super", "switch", "this", "throw", "true", "try", "typeof",
  "var", "void", "while", "with", "yield", "arguments", "eval", "undefined",
  "NaN", "Infinity", "globalThis", "Object", "Array", "Number", "String",
  "Boolean", "BigInt", "Math", "Error", "TypeError", "Promise", "Proxy",
]);

function jsLocalIdent(name: string): string {
  if (name === "_") return "_unused";
  if (JS_RESERVED.has(name) || name.startsWith("_")) {
    return `_v$${name}`;
  }
  return name;
}

/**
 * Unconditionally mangles internal struct/record/variant fields named `then` (and
 * prototype-sensitive / `$`-prefixed names) so internal Taut values can NEVER be
 * assimilated as JS thenables or collide with Object.prototype keys.
 */
export function mangleInternalField(name: string): string {
  if (
    name === "then" ||
    name === "__proto__" ||
    name === "constructor" ||
    name === "prototype" ||
    name === "toString" ||
    name === "valueOf" ||
    name === "_tag" ||
    name === "_variant"
  ) {
    return `$${name}`;
  }
  if (name.startsWith("$")) {
    return `$${name}`;
  }
  return name;
}

function isSimpleJsProp(name: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
}

function propAccess(objExpr: string, fieldName: string): string {
  if (isSimpleJsProp(fieldName)) {
    return `${objExpr}.${fieldName}`;
  }
  return `${objExpr}[${JSON.stringify(fieldName)}]`;
}

function sanitizeSym(name: string): string {
  return name.replace(/[^A-Za-z0-9_]/g, "_");
}

function parseIntDigitsToBigInt(digits: string): bigint {
  return BigInt(digits);
}

function substituteTy(ty: Ty, subst: ReadonlyMap<string, Ty>): Ty {
  if (subst.size === 0) return ty;
  switch (ty.kind) {
    case "TypeVar":
      return subst.get(ty.name) ?? ty;
    case "Array": {
      const el = substituteTy(ty.element, subst);
      return el === ty.element ? ty : { kind: "Array", element: el };
    }
    case "Tuple":
      return { kind: "Tuple", elements: ty.elements.map((e) => substituteTy(e, subst)) };
    case "Record": {
      const m = new Map<string, Ty>();
      for (const [k, v] of ty.fields) m.set(k, substituteTy(v, subst));
      return { kind: "Record", fields: m };
    }
    case "Struct":
      return ty.args.length === 0
        ? ty
        : { ...ty, args: ty.args.map((a) => substituteTy(a, subst)) };
    case "Adt":
      return ty.args.length === 0
        ? ty
        : { ...ty, args: ty.args.map((a) => substituteTy(a, subst)) };
    case "Opaque":
      return ty.args.length === 0
        ? ty
        : { ...ty, args: ty.args.map((a) => substituteTy(a, subst)) };
    case "Secret": {
      const inner = substituteTy(ty.inner, subst);
      return inner === ty.inner ? ty : { kind: "Secret", inner };
    }
    case "Fn":
      return {
        ...ty,
        params: ty.params.map((p) => substituteTy(p, subst)),
        returnType: substituteTy(ty.returnType, subst),
      };
    default:
      return ty;
  }
}

function makeTypeSubst(typeParams: readonly string[], args: readonly Ty[]): Map<string, Ty> {
  const m = new Map<string, Ty>();
  for (let i = 0; i < typeParams.length && i < args.length; i++) {
    m.set(typeParams[i]!, args[i]!);
  }
  return m;
}

// ============================================================================
// Runtime Helper Flags (Pay-As-You-Go Emission)
// ============================================================================

type RuntimeHelper =
  | "trapOverflow"
  | "trapDivByZero"
  | "trapBound"
  | "trapInvariant"
  | "trapIndex"
  | "trapUnreachable"
  | "failSentinel"
  | "contractWD"
  | "cIntDiv"
  | "cIntRem"
  | "cW32Div"
  | "cW32Rem"
  | "cBigDiv"
  | "cBigRem"
  | "i53Add"
  | "i53Sub"
  | "i53Mul"
  | "i53Div"
  | "i53Rem"
  | "i53Neg"
  | "i53DivEuclid"
  | "i53RemEuclid"
  | "i32Add"
  | "i32Sub"
  | "i32Mul"
  | "i32Div"
  | "i32Rem"
  | "i32Neg"
  | "w32Div"
  | "w32Rem"
  | "bigDiv"
  | "bigRem"
  | "d53Add"
  | "d53Sub"
  | "d53Neg"
  | "d53MulInt"
  | "d53Mul"
  | "d53MulHalfEven"
  | "d53Div"
  | "d53FromBig"
  | "dBigMul"
  | "dBigDiv"
  | "roundSafeDiv"
  | "roundBigDiv"
  | "pow10"
  | "finiteFloat"
  | "float64TotalCmp"
  | "textUtf8ByteLen"
  | "textScalarCount"
  | "textCompareScalar"
  | "textCompareUtf16"
  | "arrGet"
  | "arrSet"
  | "arrPush"
  | "arrConcat"
  | "arrSlice"
  | "tautEq"
  | "boundaryCore"
  | "budget"
  | "inInt"
  | "inInt32"
  | "inBigInt"
  | "inFloat"
  | "inBool"
  | "inText"
  | "inDec53"
  | "inDecBig"
  | "fmtDec53"
  | "fmtDecBig"
  | "outOkErr"
  | "adtTagObjs";

const ROUNDING_MODE_SMI: Readonly<Record<string, number>> = {
  HalfEven: 0,
  Floor: 1,
  Ceil: 2,
  Trunc: 3,
};

// ============================================================================
// Lexical Scope & Control-Flow Contexts
// ============================================================================

interface LoopContext {
  readonly fnName: string;
  /** Mutable loop variables reassigned on self-tail-call (`param` or `_lp0` when closure-capturing). */
  readonly loopVars: readonly string[];
  readonly tailEnabled: boolean;
}

interface TryContext {
  readonly label: string;
  readonly errVar: string;
}

class LexicalScope {
  private readonly bindings: Map<string, string>;
  private readonly declaredInFn: Set<string>;

  constructor(declaredInFn: Set<string>, parent?: LexicalScope) {
    this.declaredInFn = declaredInFn;
    this.bindings = parent !== undefined ? new Map(parent.bindings) : new Map();
  }

  child(): LexicalScope {
    return new LexicalScope(this.declaredInFn, this);
  }

  bind(tautName: string): string {
    if (tautName === "_") return "_unused";
    const base = jsLocalIdent(tautName);
    let candidate = base;
    let suffix = 1;
    while (this.declaredInFn.has(candidate)) {
      candidate = `${base}$${suffix++}`;
    }
    this.declaredInFn.add(candidate);
    this.bindings.set(tautName, candidate);
    return candidate;
  }

  bindExact(tautName: string, jsName: string): void {
    this.declaredInFn.add(jsName);
    this.bindings.set(tautName, jsName);
  }

  lookup(tautName: string): string | undefined {
    return this.bindings.get(tautName);
  }
}

type PathObligation =
  | { readonly kind: "Domain"; readonly target: DomainTy; readonly path: string }
  | { readonly kind: "Opaque"; readonly target: OpaqueTy; readonly path: string };

// ============================================================================
// Module Code Generator
// ============================================================================

class ModuleCodegen {
  private readonly checked: CheckedModule;
  private readonly allModules: ReadonlyMap<string, CheckedModule>;
  private readonly comments: boolean;

  private readonly helpers = new Set<RuntimeHelper>();
  private readonly narrowingsByExpr = new Map<Expr, NarrowingObligation[]>();
  private readonly opaquesByExpr = new Map<Expr, OpaqueObligation[]>();
  private readonly nullaryAdts = new Set<string>();
  private readonly adtVariantTags = new Map<string, ReadonlyMap<string, number>>();
  private readonly errVariantTags = new Map<string, ReadonlyMap<string, number>>();
  private readonly generatedIngress = new Set<string>();
  private readonly generatedEgress = new Set<string>();
  private readonly ingressFns: string[] = [];
  private readonly egressFns: string[] = [];

  private tmpCounter = 0;

  constructor(
    checked: CheckedModule,
    allModules: ReadonlyMap<string, CheckedModule>,
    opts: CodegenOptions,
  ) {
    this.checked = checked;
    this.allModules = allModules;
    this.comments = opts.comments ?? true;

    // Perf P2: mutable .push() instead of O(n^2) array spread copies
    for (const n of checked.narrowings) {
      let list = this.narrowingsByExpr.get(n.expr);
      if (list === undefined) {
        list = [];
        this.narrowingsByExpr.set(n.expr, list);
      }
      list.push(n);
    }
    for (const o of checked.opaqueObligations) {
      let list = this.opaquesByExpr.get(o.expr);
      if (list === undefined) {
        list = [];
        this.opaquesByExpr.set(o.expr, list);
      }
      list.push(o);
    }

    for (const [name, adt] of checked.iface.adts) {
      let allNullary = true;
      const tags = new Map<string, number>();
      let idx = 0;
      for (const [vName, shape] of adt.variants) {
        tags.set(vName, idx++);
        if (shape.kind !== "Nullary") allNullary = false;
      }
      const key = `${adt.moduleName}.${name}`;
      this.adtVariantTags.set(key, tags);
      if (allNullary) this.nullaryAdts.add(key);
    }

    this.adtVariantTags.set("Core.Option", new Map([["None", 0], ["Some", 1]]));
    this.adtVariantTags.set("Core.Outcome", new Map([["Ok", 0], ["Fail", 1]]));

    for (const [name, err] of checked.iface.errors) {
      const tags = new Map<string, number>();
      let idx = 0;
      for (const [vName] of err.variants) {
        tags.set(vName, idx++);
      }
      this.errVariantTags.set(`${err.moduleName}.${name}`, tags);
    }
  }

  private need(h: RuntimeHelper): void {
    this.helpers.add(h);
    switch (h) {
      case "cIntDiv":
      case "cIntRem":
      case "cW32Div":
      case "cW32Rem":
      case "cBigDiv":
      case "cBigRem":
        this.helpers.add("contractWD");
        break;
      case "i53Add":
      case "i53Sub":
      case "i53Mul":
      case "i53Neg":
      case "i32Add":
      case "i32Sub":
      case "i32Mul":
      case "i32Neg":
      case "d53Add":
      case "d53Sub":
      case "d53Neg":
      case "d53MulInt":
      case "d53FromBig":
      case "finiteFloat":
        this.helpers.add("trapOverflow");
        break;
      case "i53Div":
      case "i53Rem":
      case "i53DivEuclid":
      case "i53RemEuclid":
      case "w32Div":
      case "w32Rem":
      case "bigDiv":
      case "bigRem":
        this.helpers.add("trapDivByZero");
        break;
      case "i32Div":
      case "i32Rem":
        this.helpers.add("trapDivByZero");
        this.helpers.add("trapOverflow");
        break;
      case "d53Mul":
        this.helpers.add("trapOverflow");
        this.helpers.add("pow10");
        this.helpers.add("roundSafeDiv");
        this.helpers.add("roundBigDiv");
        this.helpers.add("d53FromBig");
        break;
      case "d53MulHalfEven":
        this.helpers.add("trapOverflow");
        this.helpers.add("d53FromBig");
        break;
      case "d53Div":
        this.helpers.add("trapDivByZero");
        this.helpers.add("trapOverflow");
        this.helpers.add("pow10");
        this.helpers.add("roundSafeDiv");
        this.helpers.add("roundBigDiv");
        this.helpers.add("d53FromBig");
        break;
      case "dBigMul":
        this.helpers.add("pow10");
        this.helpers.add("roundBigDiv");
        break;
      case "dBigDiv":
        this.helpers.add("trapDivByZero");
        this.helpers.add("pow10");
        this.helpers.add("roundBigDiv");
        break;
      case "roundSafeDiv":
      case "roundBigDiv":
        this.helpers.add("trapDivByZero");
        break;
      case "arrGet":
      case "arrSet":
      case "arrSlice":
        this.helpers.add("trapIndex");
        break;
      case "arrPush":
      case "arrConcat":
        this.helpers.add("trapBound");
        break;
      case "inInt":
      case "inInt32":
      case "inBigInt":
      case "inFloat":
      case "inBool":
      case "inText":
      case "inDec53":
      case "inDecBig":
        this.helpers.add("boundaryCore");
        break;
      case "boundaryCore":
        this.helpers.add("outOkErr");
        break;
      default:
        break;
    }
  }

  private fresh(prefix = "_t"): string {
    return `${prefix}${this.tmpCounter++}`;
  }

  compile(): CompiledModuleOutput {
    const mod = this.checked.module;
    const declChunks: string[] = [];
    const fnChunks: string[] = [];
    const exportChunks: string[] = [];

    for (const item of mod.decls) {
      switch (item.kind) {
        case "DomainDecl":
          declChunks.push(this.emitDomainDecl(item));
          break;
        case "OpaqueTypeDecl":
          declChunks.push(this.emitOpaqueDecl(item));
          break;
        case "StructDecl":
          declChunks.push(this.emitStructDecl(item));
          break;
        case "AdtDecl":
          declChunks.push(this.emitAdtDecl(item));
          break;
        case "ErrorDecl":
          declChunks.push(this.emitErrorDecl(item));
          break;
        default:
          break;
      }
    }

    for (const item of mod.decls) {
      if (item.kind === "LetDecl") {
        fnChunks.push(this.emitTopLevelLet(item));
      } else if (item.kind === "FnDecl") {
        if (item.modifier === "spec" || item.modifier === "proof" || item.body === null) {
          continue;
        }
        fnChunks.push(this.emitInternalFn(item));
      }
    }

    for (const item of mod.decls) {
      if (item.kind === "FnDecl" && item.isExport && item.body !== null) {
        exportChunks.push(this.emitExportFacade(item));
      }
    }

    const sections: string[] = [];
    if (this.comments) {
      sections.push(`// Generated by Taut Phase 0C JS/TS Codegen — module ${this.checked.iface.moduleName}`);
    }
    const runtime = this.emitRuntimeHelpers();
    if (runtime.length > 0) sections.push(runtime);
    if (declChunks.length > 0) sections.push(declChunks.filter((s) => s.length > 0).join("\n\n"));
    if (fnChunks.length > 0) sections.push(fnChunks.filter((s) => s.length > 0).join("\n\n"));
    if (this.ingressFns.length > 0) sections.push(this.ingressFns.join("\n\n"));
    if (this.egressFns.length > 0) sections.push(this.egressFns.join("\n\n"));
    if (exportChunks.length > 0) sections.push(exportChunks.join("\n\n"));

    const js = `${sections.join("\n\n")}\n`;
    const dts = this.emitDts();
    return {
      moduleName: this.checked.iface.moduleName,
      js,
      dts,
    };
  }

  // --------------------------------------------------------------------------
  // Declarations: Domain, Opaque, Struct, ADT, Error
  // --------------------------------------------------------------------------

  private emitDomainDecl(decl: DomainDecl): string {
    const def = this.checked.iface.domains.get(decl.name.name);
    if (def === undefined) return "";
    const sym = sanitizeSym(def.name);
    const isBig = def.base.kind === "BigInt" || def.base.kind === "DecimalBig";
    const minLit = isBig ? `${def.min}n` : `${def.min}`;
    const maxLit = isBig ? `${def.max}n` : `${def.max}`;

    const lines: string[] = [
      `const _Dom$${sym}$min = ${minLit};`,
      `const _Dom$${sym}$max = ${maxLit};`,
    ];
    if (def.base.kind === "Decimal53" || def.base.kind === "DecimalBig") {
      lines.push(`const _Dom$${sym}$scale = ${def.base.scale};`);
    }

    this.need("trapBound");
    const invChecks: string[] = [];
    if (decl.invariants.length > 0) {
      this.need("trapInvariant");
      const env = new Map<string, { js: string; ty: Ty }>([["self", { js: "v", ty: this.domainAsTy(def) }]]);
      const needsWd = decl.invariants.some((inv) => this.contractExprMayTrapWD(inv));
      if (needsWd) {
        this.need("contractWD");
        lines.push(`function _checkDomInv$${sym}(v) {`, `  try {`);
        for (const inv of decl.invariants) {
          lines.push(`    if (!(${this.emitContractExpr(inv, env)})) return false;`);
        }
        lines.push(`    return true;`, `  } catch (_e) { if (_e === _WD) return false; throw _e; }`, `}`);
      } else {
        lines.push(`function _checkDomInv$${sym}(v) {`);
        for (const inv of decl.invariants) {
          lines.push(`  if (!(${this.emitContractExpr(inv, env)})) return false;`);
        }
        lines.push(`  return true;`, `}`);
      }
      invChecks.push(`if (!_checkDomInv$${sym}(v)) _trapInvariant(${JSON.stringify(`${def.name} invariant violated`)});`);
    }

    const canon = isBig
      ? "v"
      : def.min >= MIN_INT32_BIG && def.max <= MAX_INT32_BIG
        ? "v | 0"
        : "v + 0";
    lines.push(
      `function _narrow$${sym}(v) {`,
      `  if (!(v >= ${minLit} && v <= ${maxLit})) _trapBound(${JSON.stringify(`${def.name} out of bounds`)});`,
      ...invChecks.map((s) => `  ${s}`),
      `  return ${canon};`,
      `}`,
    );
    return lines.join("\n");
  }

  private domainAsTy(def: DomainDef): DomainTy {
    return {
      kind: "Domain",
      moduleName: def.moduleName,
      name: def.name,
      base: def.base,
      min: def.min,
      max: def.max,
      unnarrowed: false,
    };
  }

  private emitOpaqueDecl(decl: OpaqueTypeDecl): string {
    const def = this.checked.iface.opaques.get(decl.name.name);
    if (def === undefined || def.baseType === null) return "";
    const sym = sanitizeSym(def.name);
    if (decl.invariants.length === 0) {
      return `function _checkOpaque$${sym}(v) { return v; }`;
    }
    this.need("trapInvariant");
    const env = new Map<string, { js: string; ty: Ty }>([["self", { js: "v", ty: def.baseType }]]);
    const needsWd = decl.invariants.some((inv) => this.contractExprMayTrapWD(inv));
    const lines: string[] = [];
    if (needsWd) {
      this.need("contractWD");
      lines.push(`function _checkOpInv$${sym}(v) {`, `  try {`);
      for (const inv of decl.invariants) {
        lines.push(`    if (!(${this.emitContractExpr(inv, env)})) return false;`);
      }
      lines.push(`    return true;`, `  } catch (_e) { if (_e === _WD) return false; throw _e; }`, `}`);
    } else {
      lines.push(`function _checkOpInv$${sym}(v) {`);
      for (const inv of decl.invariants) {
        lines.push(`  if (!(${this.emitContractExpr(inv, env)})) return false;`);
      }
      lines.push(`  return true;`, `}`);
    }
    lines.push(
      `function _checkOpaque$${sym}(v) {`,
      `  if (!_checkOpInv$${sym}(v)) _trapInvariant(${JSON.stringify(`${def.name} invariant violated`)});`,
      `  return v;`,
      `}`,
    );
    return lines.join("\n");
  }

  private emitStructDecl(decl: StructDecl): string {
    const def = this.checked.iface.structs.get(decl.name.name);
    if (def === undefined) return "";
    const sym = sanitizeSym(def.name);
    const params = def.fieldOrder.map((_, i) => `_f${i}`);
    const assignments = def.fieldOrder.map(
      (f, i) => `    this.${mangleInternalField(f)} = _f${i};`,
    );

    const lines: string[] = [
      `class _S$${sym} {`,
      `  constructor(${params.join(", ")}) {`,
      ...assignments,
      `  }`,
      `}`,
      `Object.defineProperty(_S$${sym}.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
    ];

    if (decl.invariants.length > 0) {
      this.need("trapInvariant");
      const structTy: StructTy = {
        kind: "Struct",
        moduleName: def.moduleName,
        name: def.name,
        args: def.typeParams.map((tp) => ({ kind: "TypeVar", name: tp })),
      };
      const env = new Map<string, { js: string; ty: Ty }>([["self", { js: "s", ty: structTy }]]);
      const needsWd = decl.invariants.some((inv) => this.contractExprMayTrapWD(inv));
      if (needsWd) {
        this.need("contractWD");
        lines.push(`function _checkInv$${sym}(s) {`, `  try {`);
        for (const inv of decl.invariants) {
          lines.push(`    if (!(${this.emitContractExpr(inv, env)})) return false;`);
        }
        lines.push(`    return true;`, `  } catch (_e) { if (_e === _WD) return false; throw _e; }`, `}`);
      } else {
        lines.push(`function _checkInv$${sym}(s) {`);
        for (const inv of decl.invariants) {
          lines.push(`  if (!(${this.emitContractExpr(inv, env)})) return false;`);
        }
        lines.push(`  return true;`, `}`);
      }
      lines.push(
        `function _mk$${sym}(${params.join(", ")}) {`,
        `  const _s = new _S$${sym}(${params.join(", ")});`,
        `  if (!_checkInv$${sym}(_s)) _trapInvariant(${JSON.stringify(`${def.name} invariant violated`)});`,
        `  return _s;`,
        `}`,
      );
    }
    return lines.join("\n");
  }

  private emitAdtDecl(decl: AdtDecl): string {
    const def = this.checked.iface.adts.get(decl.name.name);
    if (def === undefined) return "";
    const sym = sanitizeSym(def.name);
    const key = `${def.moduleName}.${def.name}`;

    if (this.nullaryAdts.has(key)) {
      const lines: string[] = [];
      let idx = 0;
      for (const [vName] of def.variants) {
        lines.push(`const _C$${sym}$${sanitizeSym(vName)} = ${idx++};`);
      }
      return lines.join("\n");
    }

    const lines: string[] = [];
    let idx = 0;
    for (const [vName, shape] of def.variants) {
      const vSym = sanitizeSym(vName);
      const cls = `_V$${sym}$${vSym}`;
      if (shape.kind === "Nullary") {
        lines.push(
          `class ${cls}$Cls {`,
          `  constructor() { this._tag = ${idx}; }`,
          `}`,
          `Object.defineProperty(${cls}$Cls.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
          `const ${cls} = Object.freeze(new ${cls}$Cls());`,
        );
      } else if (shape.kind === "Tuple") {
        const ps = shape.types.map((_, i) => `_${i}`);
        const body = ps.map((p) => `    this.${p} = ${p};`).join("\n");
        lines.push(
          `class ${cls} {`,
          `  constructor(${ps.join(", ")}) {`,
          `    this._tag = ${idx};`,
          body,
          `  }`,
          `}`,
          `Object.defineProperty(${cls}.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
        );
      } else {
        const fNames = [...shape.fields.keys()];
        const ps = fNames.map((_, i) => `_f${i}`);
        const body = fNames
          .map((f, i) => `    this.${mangleInternalField(f)} = _f${i};`)
          .join("\n");
        lines.push(
          `class ${cls} {`,
          `  constructor(${ps.join(", ")}) {`,
          `    this._tag = ${idx};`,
          body,
          `  }`,
          `}`,
          `Object.defineProperty(${cls}.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
        );
      }
      idx++;
    }
    return lines.join("\n");
  }

  private emitErrorDecl(decl: ErrorDecl): string {
    const def = this.checked.iface.errors.get(decl.name.name);
    if (def === undefined) return "";
    const sym = sanitizeSym(def.name);
    const qualifiedErr = `${def.moduleName}.${def.name}`;

    const lines: string[] = [
      `class _Err$${sym} {`,
      `  constructor(_tag, _variant) {`,
      `    this._tag = _tag;`,
      `    this._variant = _variant;`,
      `  }`,
      `}`,
      `Object.defineProperty(_Err$${sym}.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
      `_Err$${sym}._errType = ${JSON.stringify(qualifiedErr)};`,
    ];

    let idx = 0;
    for (const [vName, shape] of def.variants) {
      const vSym = sanitizeSym(vName);
      if (shape.kind === "Nullary") {
        lines.push(
          `const _Err$${sym}$${vSym} = Object.freeze(new _Err$${sym}(${idx}, ${JSON.stringify(vName)}));`,
        );
      } else if (shape.kind === "Tuple") {
        const ps = shape.types.map((_, i) => `_${i}`);
        const body = ps.map((p) => `    this.${p} = ${p};`).join("\n");
        lines.push(
          `class _Err$${sym}$${vSym} extends _Err$${sym} {`,
          `  constructor(${ps.join(", ")}) {`,
          `    super(${idx}, ${JSON.stringify(vName)});`,
          body,
          `  }`,
          `}`,
        );
      } else {
        const fNames = [...shape.fields.keys()];
        const ps = fNames.map((_, i) => `_f${i}`);
        const body = fNames
          .map((f, i) => `    this.${mangleInternalField(f)} = _f${i};`)
          .join("\n");
        lines.push(
          `class _Err$${sym}$${vSym} extends _Err$${sym} {`,
          `  constructor(${ps.join(", ")}) {`,
          `    super(${idx}, ${JSON.stringify(vName)});`,
          body,
          `  }`,
          `}`,
        );
      }
      idx++;
    }
    return lines.join("\n");
  }

  // --------------------------------------------------------------------------
  // Top-Level Lets & Module-Private Internal Functions (`_fn$<name>$raw`)
  // --------------------------------------------------------------------------

  private emitTopLevelLet(decl: LetDecl): string {
    const scope = new LexicalScope(new Set());
    const stmts: string[] = [];
    const valExpr = this.emitExpr(decl.value, stmts, scope, null);
    const name = `_val$${sanitizeSym(decl.name.name)}`;
    if (stmts.length === 0) {
      return `const ${name} = ${valExpr};`;
    }
    return `const ${name} = (() => {\n${stmts.map((s) => `  ${s}`).join("\n")}\n  return ${valExpr};\n})();`;
  }

  private emitInternalFn(decl: FnDecl): string {
    const fnName = decl.name.name;
    const rawSym = `_fn$${sanitizeSym(fnName)}$raw`;
    const body = decl.body!;

    const hasSelfTail = this.containsSelfTailCall(body, fnName);
    const hasClosure = hasSelfTail && this.exprContainsLambda(body);

    const declared = new Set<string>();
    const scope = new LexicalScope(declared);
    const paramNames: string[] = [];
    const loopVars: string[] = [];

    if (hasClosure) {
      // B5: When TCO function contains a lambda, keep mutable `_lp$i` loop state outside `while (true)`
      // and bind fresh per-iteration `const` param copies inside `while (true)` so closures capture
      // that iteration's immutable parameter values!
      for (let i = 0; i < decl.params.length; i++) {
        const p = decl.params[i]!;
        const lp = `_lp${i}`;
        declared.add(lp);
        paramNames.push(lp);
        loopVars.push(lp);
      }
    } else {
      for (const p of decl.params) {
        const jsP = scope.bind(p.name.name);
        paramNames.push(jsP);
        loopVars.push(jsP);
      }
    }

    const loopCtx: LoopContext = {
      fnName,
      loopVars,
      tailEnabled: hasSelfTail,
    };

    const bodyLines: string[] = [];
    if (hasSelfTail) {
      bodyLines.push(`  while (true) {`);
      const iterScope = hasClosure ? scope.child() : scope;
      if (hasClosure) {
        for (let i = 0; i < decl.params.length; i++) {
          const p = decl.params[i]!;
          const jsP = iterScope.bind(p.name.name);
          bodyLines.push(`    const ${jsP} = ${loopVars[i]};`);
        }
      }
      const inner: string[] = [];
      this.emitTailReturn(body, inner, loopCtx, iterScope, null, "    ");
      bodyLines.push(...inner);
      bodyLines.push(`  }`);
    } else {
      this.emitTailReturn(body, bodyLines, loopCtx, scope, null, "  ");
    }

    return `function ${rawSym}(${paramNames.join(", ")}) {\n${bodyLines.join("\n")}\n}`;
  }

  private exprContainsLambda(expr: Expr): boolean {
    switch (expr.kind) {
      case "LambdaExpr":
        return true;
      case "ParenExpr":
        return this.exprContainsLambda(expr.inner);
      case "UnaryExpr":
        return this.exprContainsLambda(expr.operand);
      case "BinaryExpr":
        return this.exprContainsLambda(expr.left) || this.exprContainsLambda(expr.right);
      case "PipeExpr":
        return this.exprContainsLambda(expr.left) || this.exprContainsLambda(expr.right);
      case "FieldExpr":
      case "TupleIndexExpr":
      case "AwaitExpr":
      case "TryPropagateExpr":
        return this.exprContainsLambda(expr.target);
      case "IndexExpr":
        return this.exprContainsLambda(expr.target) || this.exprContainsLambda(expr.index);
      case "FailExpr":
        return this.exprContainsLambda(expr.error);
      case "TupleExpr":
      case "ArrayExpr":
        return expr.elements.some((e) => this.exprContainsLambda(e));
      case "RecordLitExpr":
      case "StructLitExpr":
        return (
          (expr.spread !== null && this.exprContainsLambda(expr.spread)) ||
          expr.fields.some((f) => this.exprContainsLambda(f.value))
        );
      case "CallExpr":
        return (
          this.exprContainsLambda(expr.callee) ||
          expr.args.some((a) =>
            a.kind === "FoldInvariantArg" ? false : this.exprContainsLambda(a.value),
          )
        );
      case "BlockExpr":
        return (
          expr.stmts.some((s) =>
            this.exprContainsLambda(s.kind === "LetStmt" ? s.value : s.expr),
          ) ||
          (expr.tail !== null && this.exprContainsLambda(expr.tail))
        );
      case "IfExpr":
        return (
          this.exprContainsLambda(expr.condition) ||
          this.exprContainsLambda(expr.thenBranch) ||
          (expr.elseBranch !== null && this.exprContainsLambda(expr.elseBranch))
        );
      case "MatchExpr":
        return (
          this.exprContainsLambda(expr.scrutinee) ||
          expr.arms.some((a) => this.exprContainsLambda(a.body))
        );
      case "TryExpr":
        return (
          this.exprContainsLambda(expr.body) ||
          expr.arms.some((a) => this.exprContainsLambda(a.body))
        );
      case "ForExpr":
        return (
          this.exprContainsLambda(expr.iterable) ||
          this.exprContainsLambda(expr.body)
        );
      default:
        return false;
    }
  }

  private containsSelfTailCall(expr: Expr, fnName: string): boolean {
    switch (expr.kind) {
      case "ParenExpr":
        return this.containsSelfTailCall(expr.inner, fnName);
      case "TryPropagateExpr":
        return this.containsSelfTailCall(expr.target, fnName);
      case "BlockExpr":
        return expr.tail !== null && this.containsSelfTailCall(expr.tail, fnName);
      case "IfExpr":
        return (
          this.containsSelfTailCall(expr.thenBranch, fnName) ||
          (expr.elseBranch !== null && this.containsSelfTailCall(expr.elseBranch, fnName))
        );
      case "MatchExpr":
        return expr.arms.some((a) => this.containsSelfTailCall(a.body, fnName));
      case "CallExpr":
        return (
          expr.callee.kind === "VarExpr" &&
          expr.callee.name === fnName &&
          !this.narrowingsByExpr.has(expr) &&
          !this.opaquesByExpr.has(expr)
        );
      default:
        return false;
    }
  }

  private emitTailReturn(
    expr: Expr,
    out: string[],
    loopCtx: LoopContext,
    scope: LexicalScope,
    tryCtx: TryContext | null,
    indent: string,
  ): void {
    const hasPostCheck = this.narrowingsByExpr.has(expr) || this.opaquesByExpr.has(expr);

    if (!hasPostCheck) {
      if (expr.kind === "ParenExpr") {
        this.emitTailReturn(expr.inner, out, loopCtx, scope, tryCtx, indent);
        return;
      }

      if (
        tryCtx === null &&
        expr.kind === "TryPropagateExpr" &&
        this.containsSelfTailCall(expr.target, loopCtx.fnName)
      ) {
        this.emitTailReturn(expr.target, out, loopCtx, scope, null, indent);
        return;
      }

      if (expr.kind === "BlockExpr") {
        const blockScope = scope.child();
        for (const stmt of expr.stmts) {
          this.emitStmt(stmt, out, blockScope, tryCtx, indent);
        }
        if (expr.tail !== null) {
          this.emitTailReturn(expr.tail, out, loopCtx, blockScope, tryCtx, indent);
        } else {
          out.push(`${indent}return undefined;`);
        }
        return;
      }

      if (expr.kind === "IfExpr") {
        const condStmts: string[] = [];
        const condJs = this.emitExpr(expr.condition, condStmts, scope, tryCtx);
        for (const s of condStmts) out.push(`${indent}${s}`);
        out.push(`${indent}if (${condJs}) {`);
        if (expr.elseBranch !== null) {
          this.emitTailReturn(expr.thenBranch, out, loopCtx, scope.child(), tryCtx, `${indent}  `);
          out.push(`${indent}} else {`);
          this.emitTailReturn(expr.elseBranch, out, loopCtx, scope.child(), tryCtx, `${indent}  `);
          out.push(`${indent}}`);
        } else {
          // B9: Guard-form `if cond { ... }` without `else` evaluates body for effects and returns `Unit` (undefined)
          if (this.isAlwaysReturning(expr.thenBranch)) {
            this.emitTailReturn(expr.thenBranch, out, loopCtx, scope.child(), tryCtx, `${indent}  `);
          } else {
            const effectStmts: string[] = [];
            const v = this.emitExpr(expr.thenBranch, effectStmts, scope.child(), tryCtx);
            for (const s of effectStmts) out.push(`${indent}  ${s}`);
            if (v !== "undefined" && !/^[A-Za-z0-9_$]+$/.test(v)) out.push(`${indent}  ${v};`);
          }
          out.push(`${indent}}`, `${indent}return undefined;`);
        }
        return;
      }

      if (expr.kind === "MatchExpr") {
        const compiled = this.checked.compiledMatches.get(expr);
        if (compiled !== undefined) {
          this.emitMatchTail(expr, compiled, out, loopCtx, scope, tryCtx, indent);
          return;
        }
      }

      if (expr.kind === "FailExpr") {
        const valStmts: string[] = [];
        const errJs = this.emitExpr(expr.error, valStmts, scope, tryCtx);
        for (const s of valStmts) out.push(`${indent}${s}`);
        if (tryCtx !== null) {
          out.push(`${indent}${tryCtx.errVar} = ${errJs};`, `${indent}break ${tryCtx.label};`);
        } else {
          this.need("failSentinel");
          out.push(`${indent}return new _Fail(${errJs});`);
        }
        return;
      }

      if (
        tryCtx === null &&
        loopCtx.tailEnabled &&
        expr.kind === "CallExpr" &&
        expr.callee.kind === "VarExpr" &&
        expr.callee.name === loopCtx.fnName
      ) {
        const argStmts: string[] = [];
        const orderedArgs = this.orderCallArgsForFn(loopCtx.fnName, expr.args);
        const tmps: string[] = [];
        for (const argExpr of orderedArgs) {
          const valJs = this.emitExpr(argExpr, argStmts, scope, null);
          const t = this.fresh("_tc");
          argStmts.push(`const ${t} = ${valJs};`);
          tmps.push(t);
        }
        for (const s of argStmts) out.push(`${indent}${s}`);
        for (let i = 0; i < loopCtx.loopVars.length; i++) {
          out.push(`${indent}${loopCtx.loopVars[i]} = ${tmps[i]};`);
        }
        out.push(`${indent}continue;`);
        return;
      }
    }

    const stmts: string[] = [];
    const valJs = this.emitExpr(expr, stmts, scope, tryCtx);
    for (const s of stmts) out.push(`${indent}${s}`);
    out.push(`${indent}return ${valJs};`);
  }

  private emitStmt(
    stmt: BlockExpr["stmts"][number],
    out: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
    indent: string,
  ): void {
    if (stmt.kind === "LetStmt") {
      const valStmts: string[] = [];
      const valJs = this.emitExpr(stmt.value, valStmts, scope, tryCtx);
      for (const s of valStmts) out.push(`${indent}${s}`);
      this.emitPatternBinding(stmt.pattern, valJs, out, scope, indent);
      return;
    }

    const e = stmt.expr;
    if (e.kind === "IfExpr" && e.elseBranch === null && this.isAlwaysReturning(e.thenBranch)) {
      const condStmts: string[] = [];
      const condJs = this.emitExpr(e.condition, condStmts, scope, tryCtx);
      for (const s of condStmts) out.push(`${indent}${s}`);
      out.push(`${indent}if (${condJs}) {`);
      this.emitTailReturn(
        e.thenBranch,
        out,
        { fnName: "", loopVars: [], tailEnabled: false },
        scope.child(),
        tryCtx,
        `${indent}  `,
      );
      out.push(`${indent}}`);
      return;
    }

    if (e.kind === "FailExpr") {
      const valStmts: string[] = [];
      const errJs = this.emitExpr(e.error, valStmts, scope, tryCtx);
      for (const s of valStmts) out.push(`${indent}${s}`);
      if (tryCtx !== null) {
        out.push(`${indent}${tryCtx.errVar} = ${errJs};`, `${indent}break ${tryCtx.label};`);
      } else {
        this.need("failSentinel");
        out.push(`${indent}return new _Fail(${errJs});`);
      }
      return;
    }

    const exprStmts: string[] = [];
    const resJs = this.emitExpr(e, exprStmts, scope, tryCtx);
    for (const s of exprStmts) out.push(`${indent}${s}`);
    if (resJs !== "undefined" && !/^[A-Za-z0-9_$]+$/.test(resJs)) {
      out.push(`${indent}${resJs};`);
    }
  }

  private isAlwaysReturning(expr: Expr): boolean {
    switch (expr.kind) {
      case "FailExpr":
      case "UnreachableExpr":
        return true;
      case "BlockExpr":
        if (expr.tail !== null && this.isAlwaysReturning(expr.tail)) return true;
        return expr.stmts.some((s) => s.kind === "ExprStmt" && this.isAlwaysReturning(s.expr));
      case "ParenExpr":
        return this.isAlwaysReturning(expr.inner);
      default:
        return false;
    }
  }

  private emitPatternBinding(
    pat: Pattern,
    valExpr: string,
    out: string[],
    scope: LexicalScope,
    indent: string,
  ): void {
    switch (pat.kind) {
      case "WildcardPat":
        if (!/^[A-Za-z0-9_$]+$/.test(valExpr)) {
          out.push(`${indent}${valExpr};`);
        }
        return;
      case "VarPat": {
        const jsName = scope.bind(pat.name.name);
        out.push(`${indent}const ${jsName} = ${valExpr};`);
        return;
      }
      case "TuplePat": {
        const tmp = /^[A-Za-z0-9_$]+$/.test(valExpr) ? valExpr : this.fresh("_tup");
        if (tmp !== valExpr) out.push(`${indent}const ${tmp} = ${valExpr};`);
        for (let i = 0; i < pat.elements.length; i++) {
          this.emitPatternBinding(pat.elements[i]!, `${tmp}[${i}]`, out, scope, indent);
        }
        return;
      }
      case "RecordPat": {
        const tmp = /^[A-Za-z0-9_$]+$/.test(valExpr) ? valExpr : this.fresh("_rec");
        if (tmp !== valExpr) out.push(`${indent}const ${tmp} = ${valExpr};`);
        for (const f of pat.fields) {
          this.emitPatternBinding(
            f.pattern,
            propAccess(tmp, mangleInternalField(f.name.name)),
            out,
            scope,
            indent,
          );
        }
        return;
      }
      case "ConstructorPat": {
        const tmp = /^[A-Za-z0-9_$]+$/.test(valExpr) ? valExpr : this.fresh("_ctor");
        if (tmp !== valExpr) out.push(`${indent}const ${tmp} = ${valExpr};`);
        if (pat.payload !== null) {
          if (pat.payload.kind === "Tuple") {
            for (let i = 0; i < pat.payload.args.length; i++) {
              this.emitPatternBinding(pat.payload.args[i]!, `${tmp}._${i}`, out, scope, indent);
            }
          } else {
            for (const f of pat.payload.fields) {
              this.emitPatternBinding(
                f.pattern,
                propAccess(tmp, mangleInternalField(f.name.name)),
                out,
                scope,
                indent,
              );
            }
          }
        }
        return;
      }
      default:
        return;
    }
  }

  // --------------------------------------------------------------------------
  // Expression Lowering (with B1 Path-Aware Narrowing & Opaque Obligations)
  // --------------------------------------------------------------------------

  private emitExpr(
    expr: Expr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    const narrowings = this.narrowingsByExpr.get(expr);
    const opaques = this.opaquesByExpr.get(expr);

    // Fast path: single scalar narrowing directly fused with 53-bit arithmetic
    if (
      narrowings !== undefined &&
      narrowings.length === 1 &&
      (narrowings[0]!.path === undefined || narrowings[0]!.path === "") &&
      opaques === undefined
    ) {
      const fused = this.tryEmitFusedNarrowing(expr, narrowings[0]!.targetDomain, stmts, scope, tryCtx);
      if (fused !== null) return fused;
    }

    let raw = this.emitExprRaw(expr, stmts, scope, tryCtx);

    const allObs: PathObligation[] = [];
    if (narrowings !== undefined) {
      for (const n of narrowings) {
        const p = n.path ?? "";
        if (p === "") {
          const prefix = `_narrow$${sanitizeSym(n.targetDomain.name)}(`;
          if (this.isExplicitNarrowingCallTo(expr, n.targetDomain.name) || raw.startsWith(prefix)) {
            continue;
          }
        }
        allObs.push({ kind: "Domain", target: n.targetDomain, path: p });
      }
    }
    if (opaques !== undefined) {
      for (const o of opaques) {
        const def = this.checked.iface.opaques.get(o.targetOpaque.name);
        if (def !== undefined && def.decl.invariants.length > 0) {
          allObs.push({ kind: "Opaque", target: o.targetOpaque, path: o.path ?? "" });
        }
      }
    }

    if (allObs.length > 0) {
      raw = this.applyPathObligations(raw, this.checked.exprTypes.get(expr), allObs, stmts);
    }

    return raw;
  }

  /**
   * B1: Applies scalar AND container-nested narrowing/opaque obligations (`path`: `.0`, `.field`, `[]`, `Variant.0`)
   * recursively without ever passing a whole container into `_narrow$D(...)`!
   */
  private applyPathObligations(
    valExpr: string,
    ty: Ty | undefined,
    obs: readonly PathObligation[],
    stmts: string[],
  ): string {
    let cur = valExpr;
    const nested: PathObligation[] = [];

    for (const o of obs) {
      if (o.path === "") {
        if (o.kind === "Domain") {
          const prefix = `_narrow$${sanitizeSym(o.target.name)}(`;
          if (!cur.startsWith(prefix)) cur = `${prefix}${cur})`;
        } else {
          cur = `_checkOpaque$${sanitizeSym(o.target.name)}(${cur})`;
        }
      } else {
        nested.push(o);
      }
    }

    if (nested.length === 0) return cur;

    const tmp = /^[A-Za-z0-9_$]+$/.test(cur) ? cur : this.fresh("_co");
    if (tmp !== cur) stmts.push(`const ${tmp} = ${cur};`);

    // Group nested obligations by leading path segment
    const bySeg = new Map<string, PathObligation[]>();
    for (const o of nested) {
      const { head, rest } = this.splitObligationPath(o.path);
      let list = bySeg.get(head);
      if (list === undefined) {
        list = [];
        bySeg.set(head, list);
      }
      list.push({ ...o, path: rest });
    }

    // Helper: extract `<k>` generic type-arg obligations into a map keyed by `typeParams[k]`.
    const buildParamObs = (typeParams: readonly string[]): Map<string, PathObligation[]> => {
      const m = new Map<string, PathObligation[]>();
      for (let k = 0; k < typeParams.length; k++) {
        const obs = bySeg.get(`<${k}>`);
        if (obs !== undefined) m.set(typeParams[k]!, obs);
      }
      return m;
    };

    // 1. Array element obligations (`[]`)
    const arrObs = bySeg.get("[]");
    if (arrObs !== undefined && ty?.kind === "Array") {
      const outTmp = this.fresh("_carr");
      const iTmp = this.fresh("_ci");
      const elStmts: string[] = [];
      const coercedEl = this.applyPathObligations(`${tmp}[${iTmp}]`, ty.element, arrObs, elStmts);
      stmts.push(`const ${outTmp} = [];`);
      stmts.push(`for (let ${iTmp} = 0; ${iTmp} < ${tmp}.length; ${iTmp}++) {`);
      for (const s of elStmts) stmts.push(`  ${s}`);
      stmts.push(`  ${outTmp}.push(${coercedEl});`);
      stmts.push(`}`);
      return outTmp;
    }

    // 2. Tuple element obligations (`.0`, `.1`, ...)
    if (ty?.kind === "Tuple") {
      const elems: string[] = [];
      for (let i = 0; i < ty.elements.length; i++) {
        const sub = bySeg.get(String(i));
        if (sub !== undefined) {
          elems.push(this.applyPathObligations(`${tmp}[${i}]`, ty.elements[i]!, sub, stmts));
        } else {
          elems.push(`${tmp}[${i}]`);
        }
      }
      return `[${elems.join(", ")}]`;
    }

    // 3. Struct field obligations (`.field` and/or generic `<k>`)
    if (ty?.kind === "Struct") {
      const def = this.checked.iface.structs.get(ty.name);
      if (def !== undefined) {
        const subst = makeTypeSubst(def.typeParams, ty.args);
        const paramObs = buildParamObs(def.typeParams);
        const sym = sanitizeSym(def.name);
        const args = def.fieldOrder.map((fName) => {
          const access = propAccess(tmp, mangleInternalField(fName));
          const rawFTy = def.fields.get(fName)!;
          const combined: PathObligation[] = [];
          const direct = bySeg.get(fName);
          if (direct !== undefined) combined.push(...direct);
          if (paramObs.size > 0) {
            this.collectTypeParamObligations(rawFTy, paramObs, "", combined);
          }
          if (combined.length > 0) {
            const fTy = substituteTy(rawFTy, subst);
            return this.applyPathObligations(access, fTy, combined, stmts);
          }
          return access;
        });
        return def.decl.invariants.length > 0
          ? `_mk$${sym}(${args.join(", ")})`
          : `new _S$${sym}(${args.join(", ")})`;
      }
    }

    // 4. Record field obligations (`.field`)
    if (ty?.kind === "Record") {
      const entries: string[] = [];
      for (const [fName, fTy] of ty.fields) {
        const mf = mangleInternalField(fName);
        const access = propAccess(tmp, mf);
        const sub = bySeg.get(fName);
        const val = sub !== undefined ? this.applyPathObligations(access, fTy, sub, stmts) : access;
        entries.push(`${mf}: ${val}`);
      }
      return `({ ${entries.join(", ")} })`;
    }

    // 5. Opaque type-arg obligations (`<k>`)
    if (ty?.kind === "Opaque") {
      const def = this.checked.iface.opaques.get(ty.name);
      if (def !== undefined && def.baseType !== null) {
        const paramObs = buildParamObs(def.typeParams);
        if (paramObs.size > 0) {
          const combined: PathObligation[] = [];
          this.collectTypeParamObligations(def.baseType, paramObs, "", combined);
          if (combined.length > 0) {
            const baseTy = substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args));
            return this.applyPathObligations(tmp, baseTy, combined, stmts);
          }
        }
      }
    }

    // 6. ADT payload obligations (`Variant.0`, `Variant.field`, positional `.0`/`.field`, and/or generic `<k>`)
    if (ty?.kind === "Adt") {
      const def = this.checked.iface.adts.get(ty.name);
      if (def !== undefined && !this.nullaryAdts.has(`${def.moduleName}.${def.name}`)) {
        const subst = makeTypeSubst(def.typeParams, ty.args);
        const paramObs = buildParamObs(def.typeParams);
        const sym = sanitizeSym(def.name);
        const outTmp = this.fresh("_cadt");
        stmts.push(`let ${outTmp} = ${tmp};`);
        let idx = 0;
        for (const [vName, shape] of def.variants) {
          const vObs = bySeg.get(vName);
          const vSym = sanitizeSym(vName);
          if (shape.kind === "Tuple") {
            const subMap = new Map<string, PathObligation[]>();
            if (vObs !== undefined) {
              for (const o of vObs) {
                const { head, rest } = this.splitObligationPath(o.path);
                const list = subMap.get(head) ?? [];
                list.push({ ...o, path: rest });
                subMap.set(head, list);
              }
            }
            for (let i = 0; i < shape.types.length; i++) {
              const direct = bySeg.get(String(i));
              if (direct !== undefined) {
                const list = subMap.get(String(i)) ?? [];
                list.push(...direct);
                subMap.set(String(i), list);
              }
              if (paramObs.size > 0) {
                const expanded: PathObligation[] = [];
                this.collectTypeParamObligations(shape.types[i]!, paramObs, "", expanded);
                if (expanded.length > 0) {
                  const list = subMap.get(String(i)) ?? [];
                  list.push(...expanded);
                  subMap.set(String(i), list);
                }
              }
            }
            if (subMap.size > 0) {
              const bStmts: string[] = [];
              const args = shape.types.map((t, i) => {
                const sub = subMap.get(String(i));
                return sub !== undefined
                  ? this.applyPathObligations(`${tmp}._${i}`, substituteTy(t, subst), sub, bStmts)
                  : `${tmp}._${i}`;
              });
              stmts.push(`if (${tmp}._tag === ${idx}) {`, ...bStmts.map((s) => `  ${s}`), `  ${outTmp} = new _V$${sym}$${vSym}(${args.join(", ")});`, `}`);
            }
          } else if (shape.kind === "Record") {
            const subMap = new Map<string, PathObligation[]>();
            if (vObs !== undefined) {
              for (const o of vObs) {
                const { head, rest } = this.splitObligationPath(o.path);
                const list = subMap.get(head) ?? [];
                list.push({ ...o, path: rest });
                subMap.set(head, list);
              }
            }
            for (const [fName, rawFTy] of shape.fields) {
              const direct = bySeg.get(fName);
              if (direct !== undefined) {
                const list = subMap.get(fName) ?? [];
                list.push(...direct);
                subMap.set(fName, list);
              }
              if (paramObs.size > 0) {
                const expanded: PathObligation[] = [];
                this.collectTypeParamObligations(rawFTy, paramObs, "", expanded);
                if (expanded.length > 0) {
                  const list = subMap.get(fName) ?? [];
                  list.push(...expanded);
                  subMap.set(fName, list);
                }
              }
            }
            if (subMap.size > 0) {
              const bStmts: string[] = [];
              const args = [...shape.fields.entries()].map(([fName, fTy]) => {
                const access = propAccess(tmp, mangleInternalField(fName));
                const sub = subMap.get(fName);
                return sub !== undefined
                  ? this.applyPathObligations(access, substituteTy(fTy, subst), sub, bStmts)
                  : access;
              });
              stmts.push(`if (${tmp}._tag === ${idx}) {`, ...bStmts.map((s) => `  ${s}`), `  ${outTmp} = new _V$${sym}$${vSym}(${args.join(", ")});`, `}`);
            }
          }
          idx++;
        }
        return outTmp;
      }
    }

    return tmp;
  }

  private collectTypeParamObligations(
    rawTy: Ty,
    paramObs: ReadonlyMap<string, readonly PathObligation[]>,
    prefix: string,
    out: PathObligation[],
  ): void {
    switch (rawTy.kind) {
      case "TypeVar": {
        const obs = paramObs.get(rawTy.name);
        if (obs !== undefined) {
          for (const o of obs) {
            out.push({ ...o, path: prefix + o.path });
          }
        }
        return;
      }
      case "Array":
        this.collectTypeParamObligations(rawTy.element, paramObs, `${prefix}[]`, out);
        return;
      case "Tuple":
        for (let i = 0; i < rawTy.elements.length; i++) {
          this.collectTypeParamObligations(rawTy.elements[i]!, paramObs, `${prefix}.${i}`, out);
        }
        return;
      case "Record":
        for (const [fName, fTy] of rawTy.fields) {
          this.collectTypeParamObligations(fTy, paramObs, `${prefix}.${fName}`, out);
        }
        return;
      case "Struct":
      case "Adt":
      case "Opaque":
        for (let i = 0; i < rawTy.args.length; i++) {
          this.collectTypeParamObligations(rawTy.args[i]!, paramObs, `${prefix}<${i}>`, out);
        }
        return;
      default:
        return;
    }
  }

  private splitObligationPath(path: string): { readonly head: string; readonly rest: string } {
    const p = path.startsWith(".") ? path.slice(1) : path;
    if (p.startsWith("[]")) {
      return { head: "[]", rest: p.slice(2) };
    }
    if (p.startsWith("<")) {
      const close = p.indexOf(">");
      if (close > 1) {
        return { head: p.slice(0, close + 1), rest: p.slice(close + 1) };
      }
    }
    let end = p.length;
    for (let i = 0; i < p.length; i++) {
      const ch = p[i]!;
      if (ch === "." || ch === "[" || ch === "<") {
        end = i;
        break;
      }
    }
    return { head: p.slice(0, end), rest: p.slice(end) };
  }

  private tryEmitFusedNarrowing(
    expr: Expr,
    dom: DomainTy,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string | null {
    if (dom.base.kind !== "Int" && dom.base.kind !== "Int32" && dom.base.kind !== "Decimal53") {
      return null;
    }
    if (dom.min < MIN_SAFE_INT_BIG || dom.max > MAX_SAFE_INT_BIG) {
      return null;
    }
    const sym = sanitizeSym(dom.name);
    if (expr.kind === "BinaryExpr" && (expr.op === "+" || expr.op === "-" || expr.op === "*")) {
      const leftTy = this.unwrapDomain(this.checked.exprTypes.get(expr.left));
      if (leftTy?.kind === "Int" || leftTy?.kind === "Int32" || leftTy?.kind === "Decimal53") {
        const lJs = this.emitExpr(expr.left, stmts, scope, tryCtx);
        const rJs = this.emitExpr(expr.right, stmts, scope, tryCtx);
        return `_narrow$${sym}(${lJs} ${expr.op} ${rJs})`;
      }
    }
    if (expr.kind === "CallExpr") {
      const qa = this.extractQualifiedAccess(expr.callee);
      if (qa !== null && qa.head === "Decimal" && qa.member === "mul_int") {
        const aExpr = this.getPositionalArg(expr.args, 0);
        const nExpr = this.getPositionalArg(expr.args, 1);
        const aTy = this.unwrapDomain(this.checked.exprTypes.get(aExpr));
        if (aTy?.kind === "Decimal53") {
          const aJs = this.emitExpr(aExpr, stmts, scope, tryCtx);
          const nJs = this.emitExpr(nExpr, stmts, scope, tryCtx);
          return `_narrow$${sym}(${aJs} * ${nJs})`;
        }
      }
    }
    return null;
  }

  private extractQualifiedAccess(expr: Expr): { readonly head: string; readonly member: string } | null {
    if (expr.kind === "FieldExpr") {
      if (expr.target.kind === "VarExpr") {
        return { head: expr.target.name, member: expr.field.name };
      }
      if (expr.target.kind === "PathExpr" && expr.target.path.segments.length === 1) {
        return { head: expr.target.path.segments[0]!.name, member: expr.field.name };
      }
    }
    if (expr.kind === "PathExpr" && expr.path.segments.length === 2) {
      return { head: expr.path.segments[0]!.name, member: expr.path.segments[1]!.name };
    }
    return null;
  }

  private isExplicitNarrowingCallTo(expr: Expr, domName: string): boolean {
    if (expr.kind !== "CallExpr") return false;
    const qa = this.extractQualifiedAccess(expr.callee);
    if (qa === null) return false;
    return qa.head === domName && (qa.member === "from_decimal" || qa.member === "from_int");
  }

  private emitExprRaw(
    expr: Expr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    const ty = this.checked.exprTypes.get(expr);

    switch (expr.kind) {
      case "IntLitExpr": {
        if (ty?.kind === "BigInt" || (ty?.kind === "Domain" && ty.base.kind === "BigInt")) {
          return `${parseIntDigitsToBigInt(expr.digits)}n`;
        }
        if (ty?.kind === "WrapInt32") {
          return `${Number(BigInt.asIntN(32, parseIntDigitsToBigInt(expr.digits)))}`;
        }
        return `${Number(parseIntDigitsToBigInt(expr.digits))}`;
      }

      case "DecimalLitExpr": {
        if (
          ty?.kind === "DecimalBig" ||
          (ty?.kind === "Domain" && ty.base.kind === "DecimalBig")
        ) {
          const parsed = parseDecimalBigLiteral(expr.raw);
          return `${parsed.coeff}n`;
        }
        const parsed = parseDecimal53Literal(expr.raw);
        return `${parsed.coeff}`;
      }

      case "FloatLitExpr":
        return Object.is(expr.value, -0) ? "0" : `${expr.value}`;

      case "StringLitExpr":
      case "MultilineStringLitExpr":
        return JSON.stringify(expr.value);

      case "BoolLitExpr":
        return expr.value ? "true" : "false";

      case "UnitExpr":
        return "undefined";

      case "ParenExpr":
        return this.emitExpr(expr.inner, stmts, scope, tryCtx);

      case "VarExpr": {
        const name = expr.name;
        const local = scope.lookup(name);
        if (local !== undefined) return local;
        const ctor = this.resolveNullaryCtor(name, ty);
        if (ctor !== null) return ctor;
        if (this.checked.iface.values.has(name)) {
          return `_val$${sanitizeSym(name)}`;
        }
        if (this.checked.iface.fns.has(name)) {
          return `_fn$${sanitizeSym(name)}$raw`;
        }
        return jsLocalIdent(name);
      }

      case "PathExpr": {
        const segs = expr.path.segments.map((s) => s.name);
        if (segs.length === 1) {
          const name = segs[0]!;
          const local = scope.lookup(name);
          if (local !== undefined) return local;
          const ctor = this.resolveNullaryCtor(name, ty);
          if (ctor !== null) return ctor;
          if (this.checked.iface.values.has(name)) return `_val$${sanitizeSym(name)}`;
          if (this.checked.iface.fns.has(name)) return `_fn$${sanitizeSym(name)}$raw`;
          return jsLocalIdent(name);
        }
        return this.emitQualifiedPath(segs, ty);
      }

      case "TupleExpr": {
        const elems = expr.elements.map((e) => this.emitExpr(e, stmts, scope, tryCtx));
        return `[${elems.join(", ")}]`;
      }

      case "ArrayExpr": {
        const elems = expr.elements.map((e) => this.emitExpr(e, stmts, scope, tryCtx));
        return `[${elems.join(", ")}]`;
      }

      case "RecordLitExpr":
        return this.emitRecordLit(expr, stmts, scope, tryCtx);

      case "StructLitExpr":
        return this.emitStructLit(expr, stmts, scope, tryCtx);

      case "FieldExpr":
        return this.emitFieldExpr(expr, stmts, scope, tryCtx);

      case "TupleIndexExpr": {
        const targetJs = this.emitExpr(expr.target, stmts, scope, tryCtx);
        return `${targetJs}[${expr.index}]`;
      }

      case "IndexExpr": {
        this.need("arrGet");
        const targetJs = this.emitExpr(expr.target, stmts, scope, tryCtx);
        const idxJs = this.emitExpr(expr.index, stmts, scope, tryCtx);
        return `_arrGet(${targetJs}, ${idxJs})`;
      }

      case "UnaryExpr":
        return this.emitUnaryExpr(expr, stmts, scope, tryCtx, ty);

      case "BinaryExpr":
        return this.emitBinaryExpr(expr, stmts, scope, tryCtx, ty);

      case "PipeExpr":
        return this.emitPipeExpr(expr, stmts, scope, tryCtx);

      case "CallExpr":
        return this.emitCallExpr(expr, stmts, scope, tryCtx, ty);

      case "BlockExpr":
        return this.emitBlockExprValue(expr, stmts, scope, tryCtx);

      case "IfExpr":
        return this.emitIfExprValue(expr, stmts, scope, tryCtx);

      case "MatchExpr":
        return this.emitMatchExprValue(expr, stmts, scope, tryCtx);

      case "TryPropagateExpr": {
        this.need("failSentinel");
        const innerJs = this.emitExpr(expr.target, stmts, scope, tryCtx);
        const tmp = this.fresh("_try");
        stmts.push(`const ${tmp} = ${innerJs};`);
        if (tryCtx !== null) {
          stmts.push(`if (${tmp} instanceof _Fail) { ${tryCtx.errVar} = ${tmp}.error; break ${tryCtx.label}; }`);
        } else {
          stmts.push(`if (${tmp} instanceof _Fail) return ${tmp};`);
        }
        return tmp;
      }

      case "FailExpr": {
        const errJs = this.emitExpr(expr.error, stmts, scope, tryCtx);
        if (tryCtx !== null) {
          stmts.push(`${tryCtx.errVar} = ${errJs}; break ${tryCtx.label};`);
        } else {
          this.need("failSentinel");
          stmts.push(`return new _Fail(${errJs});`);
        }
        return "undefined";
      }

      case "UnreachableExpr": {
        this.need("trapUnreachable");
        stmts.push(`_trapUnreachable();`);
        return "undefined";
      }

      case "LambdaExpr":
        return this.emitLambdaExpr(expr, scope);

      case "TryExpr":
        return this.emitTryExpr(expr, stmts, scope, tryCtx);

      case "ForExpr":
        return this.emitForExpr(expr, stmts, scope, tryCtx);

      case "AwaitExpr":
        return `(await ${this.emitExpr(expr.target, stmts, scope, tryCtx)})`;
    }
  }

  private resolveNullaryCtor(name: string, ty: Ty | undefined): string | null {
    if (name in ROUNDING_MODE_SMI) {
      return `${ROUNDING_MODE_SMI[name]}`;
    }
    if (ty?.kind === "Error") {
      const def = this.checked.iface.errors.get(ty.name);
      if (def?.variants.has(name)) {
        return `_Err$${sanitizeSym(def.name)}$${sanitizeSym(name)}`;
      }
    }
    if (ty?.kind === "ErrorSet") {
      for (const e of ty.errors) {
        const def = this.checked.iface.errors.get(e.name);
        if (def?.variants.has(name)) {
          return `_Err$${sanitizeSym(def.name)}$${sanitizeSym(name)}`;
        }
      }
    }
    if (ty?.kind === "Adt") {
      const def = this.checked.iface.adts.get(ty.name);
      if (def?.variants.has(name)) {
        const key = `${def.moduleName}.${def.name}`;
        if (this.nullaryAdts.has(key)) {
          return `_C$${sanitizeSym(def.name)}$${sanitizeSym(name)}`;
        }
        return `_V$${sanitizeSym(def.name)}$${sanitizeSym(name)}`;
      }
    }
    for (const [eName, eDef] of this.checked.iface.errors) {
      const shape = eDef.variants.get(name);
      if (shape?.kind === "Nullary") {
        return `_Err$${sanitizeSym(eName)}$${sanitizeSym(name)}`;
      }
    }
    for (const [aName, aDef] of this.checked.iface.adts) {
      const shape = aDef.variants.get(name);
      if (shape?.kind === "Nullary") {
        const key = `${aDef.moduleName}.${aName}`;
        return this.nullaryAdts.has(key)
          ? `_C$${sanitizeSym(aName)}$${sanitizeSym(name)}`
          : `_V$${sanitizeSym(aName)}$${sanitizeSym(name)}`;
      }
    }
    return null;
  }

  private emitQualifiedPath(segs: readonly string[], ty: Ty | undefined): string {
    const head = segs[0]!;
    const last = segs[segs.length - 1]!;
    if (segs.length === 2) {
      if (head === "Int") {
        if (last === "MAX") return "9007199254740991";
        if (last === "MIN") return "-9007199254740991";
      }
      if (head === "Int32") {
        if (last === "MAX") return "2147483647";
        if (last === "MIN") return "-2147483648";
      }
      if (head === "Array" && last === "MAX_LEN") return "4294967295";
      if (head === "RoundingMode" && last in ROUNDING_MODE_SMI) {
        return `${ROUNDING_MODE_SMI[last]}`;
      }
      const dom = this.checked.iface.domains.get(head);
      if (dom !== undefined) {
        const sym = sanitizeSym(dom.name);
        if (last === "min") return `_Dom$${sym}$min`;
        if (last === "max") return `_Dom$${sym}$max`;
        if (last === "zero") {
          return dom.base.kind === "BigInt" || dom.base.kind === "DecimalBig" ? "0n" : "0";
        }
      }
      const err = this.checked.iface.errors.get(head);
      if (err?.variants.has(last)) {
        return `_Err$${sanitizeSym(head)}$${sanitizeSym(last)}`;
      }
      const adt = this.checked.iface.adts.get(head);
      if (adt?.variants.has(last)) {
        const key = `${adt.moduleName}.${head}`;
        return this.nullaryAdts.has(key)
          ? `_C$${sanitizeSym(head)}$${sanitizeSym(last)}`
          : `_V$${sanitizeSym(head)}$${sanitizeSym(last)}`;
      }
    }
    const ctor = this.resolveNullaryCtor(last, ty);
    if (ctor !== null) return ctor;
    return segs.map((s) => jsLocalIdent(s)).join(".");
  }

  private emitFieldExpr(
    expr: FieldExpr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    const qa = this.extractQualifiedAccess(expr);
    if (qa !== null && scope.lookup(qa.head) === undefined) {
      const { head, member: field } = qa;
      const dom = this.checked.iface.domains.get(head);
      if (dom !== undefined) {
        const sym = sanitizeSym(dom.name);
        if (field === "min") return `_Dom$${sym}$min`;
        if (field === "max") return `_Dom$${sym}$max`;
        if (field === "zero") {
          return dom.base.kind === "BigInt" || dom.base.kind === "DecimalBig" ? "0n" : "0";
        }
      }
      if (head === "Int") {
        if (field === "MAX") return "9007199254740991";
        if (field === "MIN") return "-9007199254740991";
      }
      if (head === "Int32") {
        if (field === "MAX") return "2147483647";
        if (field === "MIN") return "-2147483648";
      }
      if (head === "Array" && field === "MAX_LEN") return "4294967295";
      if (head === "RoundingMode" && field in ROUNDING_MODE_SMI) {
        return `${ROUNDING_MODE_SMI[field]}`;
      }
      const err = this.checked.iface.errors.get(head);
      if (err?.variants.has(field)) {
        return `_Err$${sanitizeSym(head)}$${sanitizeSym(field)}`;
      }
      const adt = this.checked.iface.adts.get(head);
      if (adt?.variants.has(field)) {
        const key = `${adt.moduleName}.${head}`;
        return this.nullaryAdts.has(key)
          ? `_C$${sanitizeSym(head)}$${sanitizeSym(field)}`
          : `_V$${sanitizeSym(head)}$${sanitizeSym(field)}`;
      }
    }

    const targetJs = this.emitExpr(expr.target, stmts, scope, tryCtx);
    return propAccess(targetJs, mangleInternalField(expr.field.name));
  }

  private emitRecordLit(
    expr: RecordLitExpr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    const parts: string[] = [];
    if (expr.spread !== null) {
      parts.push(`...${this.emitExpr(expr.spread, stmts, scope, tryCtx)}`);
    }
    for (const f of expr.fields) {
      const vJs = this.emitExpr(f.value, stmts, scope, tryCtx);
      const mf = mangleInternalField(f.name.name);
      parts.push(`${mf}: ${vJs}`);
    }
    return `({ ${parts.join(", ")} })`;
  }

  private emitStructLit(
    expr: StructLitExpr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    const segs = expr.path.segments.map((s) => s.name);
    const name = segs[segs.length - 1]!;
    const ty = this.checked.exprTypes.get(expr);

    const structDef = this.checked.iface.structs.get(name);
    if (structDef !== undefined && (ty === undefined || ty.kind === "Struct")) {
      const sym = sanitizeSym(structDef.name);
      let spreadJs: string | null = null;
      if (expr.spread !== null) {
        const sVal = this.emitExpr(expr.spread, stmts, scope, tryCtx);
        if (/^[A-Za-z0-9_$]+$/.test(sVal)) {
          spreadJs = sVal;
        } else {
          spreadJs = this.fresh("_sp");
          stmts.push(`const ${spreadJs} = ${sVal};`);
        }
      }
      const overrides = new Map<string, string>();
      for (const f of expr.fields) {
        overrides.set(f.name.name, this.emitExpr(f.value, stmts, scope, tryCtx));
      }
      const args = structDef.fieldOrder.map((fName) => {
        const ov = overrides.get(fName);
        if (ov !== undefined) return ov;
        return propAccess(spreadJs!, mangleInternalField(fName));
      });
      if (structDef.decl.invariants.length > 0) {
        return `_mk$${sym}(${args.join(", ")})`;
      }
      return `new _S$${sym}(${args.join(", ")})`;
    }

    const resolvedErr = this.resolveRecordErrorVariant(segs, ty);
    if (resolvedErr !== null) {
      const { errDef, variantName, shape } = resolvedErr;
      const overrides = new Map<string, string>();
      for (const f of expr.fields) {
        overrides.set(f.name.name, this.emitExpr(f.value, stmts, scope, tryCtx));
      }
      const args = [...shape.fields.keys()].map((fName) => overrides.get(fName)!);
      return `new _Err$${sanitizeSym(errDef.name)}$${sanitizeSym(variantName)}(${args.join(", ")})`;
    }

    const resolvedAdt = this.resolveRecordAdtVariant(segs, ty);
    if (resolvedAdt !== null) {
      const { adtDef, variantName, shape } = resolvedAdt;
      const overrides = new Map<string, string>();
      for (const f of expr.fields) {
        overrides.set(f.name.name, this.emitExpr(f.value, stmts, scope, tryCtx));
      }
      const args = [...shape.fields.keys()].map((fName) => overrides.get(fName)!);
      return `new _V$${sanitizeSym(adtDef.name)}$${sanitizeSym(variantName)}(${args.join(", ")})`;
    }

    const entries = expr.fields.map(
      (f) => `${mangleInternalField(f.name.name)}: ${this.emitExpr(f.value, stmts, scope, tryCtx)}`,
    );
    return `({ ${entries.join(", ")} })`;
  }

  private resolveRecordErrorVariant(
    segs: readonly string[],
    ty: Ty | undefined,
  ): { errDef: ErrorDef; variantName: string; shape: Extract<VariantShape, { kind: "Record" }> } | null {
    const vName = segs[segs.length - 1]!;
    if (segs.length >= 2) {
      const owner = segs[segs.length - 2]!;
      const errDef = this.checked.iface.errors.get(owner);
      const shape = errDef?.variants.get(vName);
      if (errDef !== undefined && shape?.kind === "Record") {
        return { errDef, variantName: vName, shape };
      }
    }
    if (ty?.kind === "Error") {
      const errDef = this.checked.iface.errors.get(ty.name);
      const shape = errDef?.variants.get(vName);
      if (errDef !== undefined && shape?.kind === "Record") {
        return { errDef, variantName: vName, shape };
      }
    }
    if (ty?.kind === "ErrorSet") {
      for (const e of ty.errors) {
        const errDef = this.checked.iface.errors.get(e.name);
        const shape = errDef?.variants.get(vName);
        if (errDef !== undefined && shape?.kind === "Record") {
          return { errDef, variantName: vName, shape };
        }
      }
    }
    for (const errDef of this.checked.iface.errors.values()) {
      const shape = errDef.variants.get(vName);
      if (shape?.kind === "Record") {
        return { errDef, variantName: vName, shape };
      }
    }
    return null;
  }

  private resolveRecordAdtVariant(
    segs: readonly string[],
    ty: Ty | undefined,
  ): { adtDef: AdtDef; variantName: string; shape: Extract<VariantShape, { kind: "Record" }> } | null {
    const vName = segs[segs.length - 1]!;
    if (segs.length >= 2) {
      const owner = segs[segs.length - 2]!;
      const adtDef = this.checked.iface.adts.get(owner);
      const shape = adtDef?.variants.get(vName);
      if (adtDef !== undefined && shape?.kind === "Record") {
        return { adtDef, variantName: vName, shape };
      }
    }
    if (ty?.kind === "Adt") {
      const adtDef = this.checked.iface.adts.get(ty.name);
      const shape = adtDef?.variants.get(vName);
      if (adtDef !== undefined && shape?.kind === "Record") {
        return { adtDef, variantName: vName, shape };
      }
    }
    for (const adtDef of this.checked.iface.adts.values()) {
      const shape = adtDef.variants.get(vName);
      if (shape?.kind === "Record") {
        return { adtDef, variantName: vName, shape };
      }
    }
    return null;
  }

  private emitUnaryExpr(
    expr: UnaryExpr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
    ty: Ty | undefined,
  ): string {
    const opJs = this.emitExpr(expr.operand, stmts, scope, tryCtx);
    if (expr.op === "!") {
      return `!(${opJs})`;
    }
    const base = this.unwrapDomain(ty);
    switch (base?.kind) {
      case "Int":
        this.need("i53Neg");
        return `_i53Neg(${opJs})`;
      case "Int32":
        this.need("i32Neg");
        return `_i32Neg(${opJs})`;
      case "WrapInt32":
        return `(-(${opJs}) | 0)`;
      case "BigInt":
      case "DecimalBig":
        return `(-(${opJs}))`;
      case "Decimal53":
        this.need("d53Neg");
        return `_d53Neg(${opJs})`;
      case "FiniteFloat":
        this.need("finiteFloat");
        return `_finiteFloat(-(${opJs}))`;
      default:
        return `(-(${opJs}))`;
    }
  }

  private emitBinaryExpr(
    expr: BinaryExpr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
    ty: Ty | undefined,
  ): string {
    if (expr.op === "&&" || expr.op === "||") {
      const lhsJs = this.emitExpr(expr.left, stmts, scope, tryCtx);
      const rhsStmts: string[] = [];
      const rhsJs = this.emitExpr(expr.right, rhsStmts, scope, tryCtx);
      if (rhsStmts.length === 0) {
        return `((${lhsJs}) ${expr.op} (${rhsJs}))`;
      }
      const tmp = this.fresh("_sc");
      if (expr.op === "&&") {
        stmts.push(`let ${tmp} = false;`);
        stmts.push(`if (${lhsJs}) {`, ...rhsStmts.map((s) => `  ${s}`), `  ${tmp} = ${rhsJs};`, `}`);
      } else {
        stmts.push(`let ${tmp} = true;`);
        stmts.push(`if (!(${lhsJs})) {`, ...rhsStmts.map((s) => `  ${s}`), `  ${tmp} = ${rhsJs};`, `}`);
      }
      return tmp;
    }

    const leftTy = this.checked.exprTypes.get(expr.left);
    const lJs = this.emitExpr(expr.left, stmts, scope, tryCtx);
    const rJs = this.emitExpr(expr.right, stmts, scope, tryCtx);

    if (expr.op === "++") {
      return `((${lJs}) + (${rJs}))`;
    }

    if (expr.op === "==" || expr.op === "!=") {
      if (this.isPrimitiveEqTy(leftTy)) {
        const jsOp = expr.op === "==" ? "===" : "!==";
        return `((${lJs}) ${jsOp} (${rJs}))`;
      }
      this.need("tautEq");
      const eq = `_tautEq(${lJs}, ${rJs})`;
      return expr.op === "==" ? eq : `!(${eq})`;
    }

    if (expr.op === "<" || expr.op === "<=" || expr.op === ">" || expr.op === ">=") {
      const base = this.unwrapOpaqueAndDomain(leftTy);
      if (base?.kind === "Text") {
        this.need("textCompareScalar");
        return `(_textCompareScalar(${lJs}, ${rJs}) ${expr.op} 0)`;
      }
      return `((${lJs}) ${expr.op} (${rJs}))`;
    }

    const base = this.unwrapDomain(ty ?? leftTy);
    switch (base?.kind) {
      case "Int":
        switch (expr.op) {
          case "+": this.need("i53Add"); return `_i53Add(${lJs}, ${rJs})`;
          case "-": this.need("i53Sub"); return `_i53Sub(${lJs}, ${rJs})`;
          case "*": this.need("i53Mul"); return `_i53Mul(${lJs}, ${rJs})`;
          case "/": this.need("i53Div"); return `_i53Div(${lJs}, ${rJs})`;
          case "%": this.need("i53Rem"); return `_i53Rem(${lJs}, ${rJs})`;
        }
        break;
      case "Int32":
        switch (expr.op) {
          case "+": this.need("i32Add"); return `_i32Add(${lJs}, ${rJs})`;
          case "-": this.need("i32Sub"); return `_i32Sub(${lJs}, ${rJs})`;
          case "*": this.need("i32Mul"); return `_i32Mul(${lJs}, ${rJs})`;
          case "/": this.need("i32Div"); return `_i32Div(${lJs}, ${rJs})`;
          case "%": this.need("i32Rem"); return `_i32Rem(${lJs}, ${rJs})`;
        }
        break;
      case "WrapInt32":
        switch (expr.op) {
          case "+": return `(((${lJs}) + (${rJs})) | 0)`;
          case "-": return `(((${lJs}) - (${rJs})) | 0)`;
          case "*": return `Math.imul(${lJs}, ${rJs})`;
          case "/": this.need("w32Div"); return `_w32Div(${lJs}, ${rJs})`;
          case "%": this.need("w32Rem"); return `_w32Rem(${lJs}, ${rJs})`;
        }
        break;
      case "BigInt":
        switch (expr.op) {
          case "+": return `((${lJs}) + (${rJs}))`;
          case "-": return `((${lJs}) - (${rJs}))`;
          case "*": return `((${lJs}) * (${rJs}))`;
          case "/": this.need("bigDiv"); return `_bigDiv(${lJs}, ${rJs})`;
          case "%": this.need("bigRem"); return `_bigRem(${lJs}, ${rJs})`;
        }
        break;
      case "Decimal53":
        if (expr.op === "+") { this.need("d53Add"); return `_d53Add(${lJs}, ${rJs})`; }
        if (expr.op === "-") { this.need("d53Sub"); return `_d53Sub(${lJs}, ${rJs})`; }
        break;
      case "DecimalBig":
        if (expr.op === "+") return `((${lJs}) + (${rJs}))`;
        if (expr.op === "-") return `((${lJs}) - (${rJs}))`;
        break;
      case "FiniteFloat":
        this.need("finiteFloat");
        return `_finiteFloat((${lJs}) ${expr.op} (${rJs}))`;
      default:
        return `((${lJs}) ${expr.op} (${rJs}))`;
    }
    return `((${lJs}) ${expr.op} (${rJs}))`;
  }

  private emitPipeExpr(
    expr: PipeExpr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    const lhsArg: CallArg = { kind: "PositionalArg", value: expr.left, span: expr.left.span };
    if (expr.right.kind === "CallExpr") {
      const synthCall: CallExpr = {
        kind: "CallExpr",
        callee: expr.right.callee,
        args: [lhsArg, ...expr.right.args],
        trailingBlock: expr.right.trailingBlock,
        span: expr.span,
      };
      return this.emitCallExpr(synthCall, stmts, scope, tryCtx, this.checked.exprTypes.get(expr));
    }
    const synthCall: CallExpr = {
      kind: "CallExpr",
      callee: expr.right,
      args: [lhsArg],
      trailingBlock: null,
      span: expr.span,
    };
    return this.emitCallExpr(synthCall, stmts, scope, tryCtx, this.checked.exprTypes.get(expr));
  }

  private emitCallExpr(
    expr: CallExpr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
    ty: Ty | undefined,
  ): string {
    const qa = this.extractQualifiedAccess(expr.callee);
    if (qa !== null && scope.lookup(qa.head) === undefined) {
      const modOrDom = qa.head;
      const member = qa.member;

      const domDef = this.checked.iface.domains.get(modOrDom);
      if (domDef !== undefined && (member === "from_decimal" || member === "from_int")) {
        const innerExpr = this.getPositionalArg(expr.args, 0);
        const fusedInner = this.tryEmitFusedNarrowing(innerExpr, this.domainAsTy(domDef), stmts, scope, tryCtx);
        if (fusedInner !== null) return fusedInner;
        const argVal = this.emitExpr(innerExpr, stmts, scope, tryCtx);
        const prefix = `_narrow$${sanitizeSym(domDef.name)}(`;
        if (argVal.startsWith(prefix)) return argVal;
        return `${prefix}${argVal})`;
      }

      if (modOrDom === "Decimal") return this.emitDecimalCall(member, expr.args, stmts, scope, tryCtx);
      if (modOrDom === "Array") return this.emitArrayCall(member, expr.args, stmts, scope, tryCtx);
      if (modOrDom === "Text") return this.emitTextCall(member, expr.args, stmts, scope, tryCtx);
      if (modOrDom === "Int") return this.emitIntCall(member, expr.args, stmts, scope, tryCtx);
      if (modOrDom === "Float64" && member === "total_cmp") {
        this.need("float64TotalCmp");
        const lhs = this.emitExpr(this.getArg(expr.args, "lhs", 0), stmts, scope, tryCtx);
        const rhs = this.emitExpr(this.getArg(expr.args, "rhs", 1), stmts, scope, tryCtx);
        return `_float64TotalCmp(${lhs}, ${rhs})`;
      }

      const errDef = this.checked.iface.errors.get(modOrDom);
      if (errDef?.variants.has(member)) {
        const argsJs = expr.args.map((a) => this.emitExpr(this.argExpr(a), stmts, scope, tryCtx));
        return `new _Err$${sanitizeSym(modOrDom)}$${sanitizeSym(member)}(${argsJs.join(", ")})`;
      }
      const adtDef = this.checked.iface.adts.get(modOrDom);
      if (adtDef?.variants.has(member)) {
        const argsJs = expr.args.map((a) => this.emitExpr(this.argExpr(a), stmts, scope, tryCtx));
        return `new _V$${sanitizeSym(modOrDom)}$${sanitizeSym(member)}(${argsJs.join(", ")})`;
      }
    }

    const simpleCalleeName =
      expr.callee.kind === "VarExpr"
        ? expr.callee.name
        : expr.callee.kind === "PathExpr" && expr.callee.path.segments.length === 1
          ? expr.callee.path.segments[0]!.name
          : null;
    if (simpleCalleeName !== null && scope.lookup(simpleCalleeName) === undefined) {
      const name = simpleCalleeName;
      if (ty?.kind === "Error") {
        const eDef = this.checked.iface.errors.get(ty.name);
        if (eDef?.variants.has(name)) {
          const argsJs = expr.args.map((a) => this.emitExpr(this.argExpr(a), stmts, scope, tryCtx));
          return `new _Err$${sanitizeSym(eDef.name)}$${sanitizeSym(name)}(${argsJs.join(", ")})`;
        }
      }
      if (ty?.kind === "Adt") {
        const aDef = this.checked.iface.adts.get(ty.name);
        if (aDef?.variants.has(name)) {
          const argsJs = expr.args.map((a) => this.emitExpr(this.argExpr(a), stmts, scope, tryCtx));
          return `new _V$${sanitizeSym(aDef.name)}$${sanitizeSym(name)}(${argsJs.join(", ")})`;
        }
      }
      for (const [eName, eDef] of this.checked.iface.errors) {
        if (eDef.variants.get(name)?.kind === "Tuple") {
          const argsJs = expr.args.map((a) => this.emitExpr(this.argExpr(a), stmts, scope, tryCtx));
          return `new _Err$${sanitizeSym(eName)}$${sanitizeSym(name)}(${argsJs.join(", ")})`;
        }
      }
      for (const [aName, aDef] of this.checked.iface.adts) {
        if (aDef.variants.get(name)?.kind === "Tuple") {
          const argsJs = expr.args.map((a) => this.emitExpr(this.argExpr(a), stmts, scope, tryCtx));
          return `new _V$${sanitizeSym(aName)}$${sanitizeSym(name)}(${argsJs.join(", ")})`;
        }
      }
      if (this.checked.iface.fns.has(name)) {
        const ordered = this.orderCallArgsForFn(name, expr.args);
        const argsJs = ordered.map((a) => this.emitExpr(a, stmts, scope, tryCtx));
        return `_fn$${sanitizeSym(name)}$raw(${argsJs.join(", ")})`;
      }
    }

    const calleeJs = this.emitExpr(expr.callee, stmts, scope, tryCtx);
    const argsJs = expr.args
      .filter((a) => a.kind !== "FoldInvariantArg")
      .map((a) => this.emitExpr(this.argExpr(a), stmts, scope, tryCtx));
    return `(${calleeJs})(${argsJs.join(", ")})`;
  }

  private orderCallArgsForFn(fnName: string, args: readonly CallArg[]): Expr[] {
    const sig = this.checked.iface.fns.get(fnName);
    if (sig === undefined) {
      return args.filter((a) => a.kind !== "FoldInvariantArg").map((a) => this.argExpr(a));
    }
    const result: (Expr | undefined)[] = new Array(sig.params.length);
    let posIdx = 0;
    for (const a of args) {
      if (a.kind === "FoldInvariantArg") continue;
      if (a.kind === "NamedArg") {
        const idx = sig.params.findIndex((p) => p.name === a.label.name);
        if (idx >= 0) result[idx] = a.value;
      } else {
        while (posIdx < result.length && result[posIdx] !== undefined) posIdx++;
        if (posIdx < result.length) result[posIdx++] = a.value;
      }
    }
    return result.filter((e): e is Expr => e !== undefined);
  }

  private emitDecimalCall(
    member: string,
    args: readonly CallArg[],
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    if (member === "mul_int") {
      const aExpr = this.getPositionalArg(args, 0);
      const nExpr = this.getPositionalArg(args, 1);
      const aTy = this.unwrapDomain(this.checked.exprTypes.get(aExpr));
      const aJs = this.emitExpr(aExpr, stmts, scope, tryCtx);
      const nJs = this.emitExpr(nExpr, stmts, scope, tryCtx);
      if (aTy?.kind === "DecimalBig") {
        return `((${aJs}) * (${nJs}))`;
      }
      this.need("d53MulInt");
      return `_d53MulInt(${aJs}, ${nJs})`;
    }

    if (member === "mul" || member === "div") {
      const aExpr = this.getPositionalArg(args, 0);
      const bExpr = member === "mul" ? this.getPositionalArg(args, 1) : this.getArg(args, "divisor", 1);
      const toExpr = this.getArg(args, "to", 2);
      const roundExpr = this.getArg(args, "round", 3);

      const aTy = this.unwrapDomain(this.checked.exprTypes.get(aExpr));
      const bTy = this.unwrapDomain(this.checked.exprTypes.get(bExpr));
      const sA = aTy?.kind === "Decimal53" || aTy?.kind === "DecimalBig" ? aTy.scale : 2;
      const sB = bTy?.kind === "Decimal53" || bTy?.kind === "DecimalBig" ? bTy.scale : 2;
      const sOut = toExpr.kind === "IntLitExpr" ? Number(toExpr.digits) : 2;

      const aJs = this.emitExpr(aExpr, stmts, scope, tryCtx);
      const bJs = this.emitExpr(bExpr, stmts, scope, tryCtx);
      const roundJs = this.emitExpr(roundExpr, stmts, scope, tryCtx);

      const isBig = aTy?.kind === "DecimalBig" || bTy?.kind === "DecimalBig";
      if (isBig) {
        if (member === "mul") {
          this.need("dBigMul");
          return `_dBigMul(${aJs}, ${sA}, ${bJs}, ${sB}, ${sOut}, ${roundJs})`;
        }
        this.need("dBigDiv");
        return `_dBigDiv(${aJs}, ${sA}, ${bJs}, ${sB}, ${sOut}, ${roundJs})`;
      }

      if (member === "mul") {
        const shift = sA + sB - sOut;
        if (roundJs === "0" && shift > 0 && shift <= 15) {
          this.need("d53MulHalfEven");
          const den = 10 ** shift;
          return `_d53MulHalfEven(${aJs}, ${bJs}, ${den}, ${den}n)`;
        }
        this.need("d53Mul");
        return `_d53Mul(${aJs}, ${sA}, ${bJs}, ${sB}, ${sOut}, ${roundJs})`;
      }
      this.need("d53Div");
      return `_d53Div(${aJs}, ${sA}, ${bJs}, ${sB}, ${sOut}, ${roundJs})`;
    }

    throw new Error(`Unsupported Decimal builtin: Decimal.${member}`);
  }

  private emitArrayCall(
    member: string,
    args: readonly CallArg[],
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    switch (member) {
      case "len": {
        const xsJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        return `${xsJs}.length`;
      }
      case "get": {
        this.need("arrGet");
        const xsJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        const iJs = this.emitExpr(this.getPositionalArg(args, 1), stmts, scope, tryCtx);
        return `_arrGet(${xsJs}, ${iJs})`;
      }
      case "set": {
        this.need("arrSet");
        const xsJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        const iJs = this.emitExpr(this.getPositionalArg(args, 1), stmts, scope, tryCtx);
        const vJs = this.emitExpr(this.getArg(args, "value", 2), stmts, scope, tryCtx);
        return `_arrSet(${xsJs}, ${iJs}, ${vJs})`;
      }
      case "push": {
        this.need("arrPush");
        const xsJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        const vJs = this.emitExpr(this.getArg(args, "value", 1), stmts, scope, tryCtx);
        return `_arrPush(${xsJs}, ${vJs})`;
      }
      case "concat": {
        this.need("arrConcat");
        const xsJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        const ysJs = this.emitExpr(this.getArg(args, "ys", 1), stmts, scope, tryCtx);
        return `_arrConcat(${xsJs}, ${ysJs})`;
      }
      case "slice": {
        this.need("arrSlice");
        const xsJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        const sJs = this.emitExpr(this.getArg(args, "start", 1), stmts, scope, tryCtx);
        const eJs = this.emitExpr(this.getArg(args, "end", 2), stmts, scope, tryCtx);
        return `_arrSlice(${xsJs}, ${sJs}, ${eJs})`;
      }
      case "fold": {
        const itemsExpr = this.getPositionalArg(args, 0);
        const initExpr = this.getArg(args, "init", 1);
        const stepExpr = this.getArg(args, "step", args.length - 1);

        const itemsJs = this.emitExpr(itemsExpr, stmts, scope, tryCtx);
        const initJs = this.emitExpr(initExpr, stmts, scope, tryCtx);
        const arrTmp = /^[A-Za-z0-9_$]+$/.test(itemsJs) ? itemsJs : this.fresh("_arr");
        if (arrTmp !== itemsJs) stmts.push(`const ${arrTmp} = ${itemsJs};`);

        const accTmp = this.fresh("_acc");
        const idxTmp = this.fresh("_i");
        const lenTmp = this.fresh("_len");
        stmts.push(`let ${accTmp} = ${initJs};`);

        if (stepExpr.kind === "LambdaExpr" && stepExpr.params.length === 2) {
          const loopScope = scope.child();
          const pAcc = loopScope.bind(stepExpr.params[0]!.name.name);
          const pItem = loopScope.bind(stepExpr.params[1]!.name.name);
          const bodyStmts: string[] = [];
          const bodyVal = this.emitExpr(stepExpr.body, bodyStmts, loopScope, tryCtx);
          stmts.push(`for (let ${idxTmp} = 0, ${lenTmp} = ${arrTmp}.length; ${idxTmp} < ${lenTmp}; ${idxTmp}++) {`);
          stmts.push(`  const ${pAcc} = ${accTmp};`);
          stmts.push(`  const ${pItem} = ${arrTmp}[${idxTmp}];`);
          for (const s of bodyStmts) stmts.push(`  ${s}`);
          stmts.push(`  ${accTmp} = ${bodyVal};`);
          stmts.push(`}`);
        } else {
          const stepJs = this.emitExpr(stepExpr, stmts, scope, tryCtx);
          const fnTmp = this.fresh("_step");
          stmts.push(`const ${fnTmp} = ${stepJs};`);
          stmts.push(`for (let ${idxTmp} = 0, ${lenTmp} = ${arrTmp}.length; ${idxTmp} < ${lenTmp}; ${idxTmp}++) {`);
          stmts.push(`  ${accTmp} = ${fnTmp}(${accTmp}, ${arrTmp}[${idxTmp}]);`);
          stmts.push(`}`);
        }
        return accTmp;
      }
      case "map": {
        const xsJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        const fnExpr = this.getPositionalArg(args, 1);
        const arrTmp = /^[A-Za-z0-9_$]+$/.test(xsJs) ? xsJs : this.fresh("_arr");
        if (arrTmp !== xsJs) stmts.push(`const ${arrTmp} = ${xsJs};`);
        const outTmp = this.fresh("_out");
        const idxTmp = this.fresh("_i");
        const lenTmp = this.fresh("_len");
        stmts.push(`const ${outTmp} = [];`);
        if (fnExpr.kind === "LambdaExpr" && fnExpr.params.length === 1) {
          const loopScope = scope.child();
          const pEl = loopScope.bind(fnExpr.params[0]!.name.name);
          const bodyStmts: string[] = [];
          const bodyVal = this.emitExpr(fnExpr.body, bodyStmts, loopScope, tryCtx);
          stmts.push(`for (let ${idxTmp} = 0, ${lenTmp} = ${arrTmp}.length; ${idxTmp} < ${lenTmp}; ${idxTmp}++) {`);
          stmts.push(`  const ${pEl} = ${arrTmp}[${idxTmp}];`);
          for (const s of bodyStmts) stmts.push(`  ${s}`);
          stmts.push(`  ${outTmp}.push(${bodyVal});`);
          stmts.push(`}`);
        } else {
          const fnJs = this.emitExpr(fnExpr, stmts, scope, tryCtx);
          const fnTmp = this.fresh("_f");
          stmts.push(`const ${fnTmp} = ${fnJs};`);
          stmts.push(`for (let ${idxTmp} = 0, ${lenTmp} = ${arrTmp}.length; ${idxTmp} < ${lenTmp}; ${idxTmp}++) {`);
          stmts.push(`  ${outTmp}.push(${fnTmp}(${arrTmp}[${idxTmp}]));`);
          stmts.push(`}`);
        }
        return outTmp;
      }
      case "all": {
        const xsJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        const fnExpr = this.getPositionalArg(args, 1);
        const arrTmp = /^[A-Za-z0-9_$]+$/.test(xsJs) ? xsJs : this.fresh("_arr");
        if (arrTmp !== xsJs) stmts.push(`const ${arrTmp} = ${xsJs};`);
        const resTmp = this.fresh("_all");
        const idxTmp = this.fresh("_i");
        const lenTmp = this.fresh("_len");
        stmts.push(`let ${resTmp} = true;`);
        if (fnExpr.kind === "LambdaExpr" && fnExpr.params.length === 1) {
          const loopScope = scope.child();
          const pEl = loopScope.bind(fnExpr.params[0]!.name.name);
          const bodyStmts: string[] = [];
          const bodyVal = this.emitExpr(fnExpr.body, bodyStmts, loopScope, tryCtx);
          stmts.push(`for (let ${idxTmp} = 0, ${lenTmp} = ${arrTmp}.length; ${idxTmp} < ${lenTmp}; ${idxTmp}++) {`);
          stmts.push(`  const ${pEl} = ${arrTmp}[${idxTmp}];`);
          for (const s of bodyStmts) stmts.push(`  ${s}`);
          stmts.push(`  if (!(${bodyVal})) { ${resTmp} = false; break; }`);
          stmts.push(`}`);
        } else {
          const fnJs = this.emitExpr(fnExpr, stmts, scope, tryCtx);
          const fnTmp = this.fresh("_f");
          stmts.push(`const ${fnTmp} = ${fnJs};`);
          stmts.push(`for (let ${idxTmp} = 0, ${lenTmp} = ${arrTmp}.length; ${idxTmp} < ${lenTmp}; ${idxTmp}++) {`);
          stmts.push(`  if (!${fnTmp}(${arrTmp}[${idxTmp}])) { ${resTmp} = false; break; }`);
          stmts.push(`}`);
        }
        return resTmp;
      }
      case "count_by": {
        const xsJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        const fnExpr = this.getPositionalArg(args, 1);
        const arrTmp = /^[A-Za-z0-9_$]+$/.test(xsJs) ? xsJs : this.fresh("_arr");
        if (arrTmp !== xsJs) stmts.push(`const ${arrTmp} = ${xsJs};`);
        const cntTmp = this.fresh("_cnt");
        const idxTmp = this.fresh("_i");
        const lenTmp = this.fresh("_len");
        stmts.push(`let ${cntTmp} = 0;`);
        if (fnExpr.kind === "LambdaExpr" && fnExpr.params.length === 1) {
          const loopScope = scope.child();
          const pEl = loopScope.bind(fnExpr.params[0]!.name.name);
          const bodyStmts: string[] = [];
          const bodyVal = this.emitExpr(fnExpr.body, bodyStmts, loopScope, tryCtx);
          stmts.push(`for (let ${idxTmp} = 0, ${lenTmp} = ${arrTmp}.length; ${idxTmp} < ${lenTmp}; ${idxTmp}++) {`);
          stmts.push(`  const ${pEl} = ${arrTmp}[${idxTmp}];`);
          for (const s of bodyStmts) stmts.push(`  ${s}`);
          stmts.push(`  if (${bodyVal}) ${cntTmp}++;`);
          stmts.push(`}`);
        } else {
          const fnJs = this.emitExpr(fnExpr, stmts, scope, tryCtx);
          const fnTmp = this.fresh("_f");
          stmts.push(`const ${fnTmp} = ${fnJs};`);
          stmts.push(`for (let ${idxTmp} = 0, ${lenTmp} = ${arrTmp}.length; ${idxTmp} < ${lenTmp}; ${idxTmp}++) {`);
          stmts.push(`  if (${fnTmp}(${arrTmp}[${idxTmp}])) ${cntTmp}++;`);
          stmts.push(`}`);
        }
        return cntTmp;
      }
      case "contains": {
        this.need("tautEq");
        const xsJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        const xJs = this.emitExpr(this.getPositionalArg(args, 1), stmts, scope, tryCtx);
        const arrTmp = this.fresh("_arr");
        const xTmp = this.fresh("_x");
        const resTmp = this.fresh("_has");
        const idxTmp = this.fresh("_i");
        stmts.push(
          `const ${arrTmp} = ${xsJs};`,
          `const ${xTmp} = ${xJs};`,
          `let ${resTmp} = false;`,
          `for (let ${idxTmp} = 0; ${idxTmp} < ${arrTmp}.length; ${idxTmp}++) {`,
          `  if (_tautEq(${arrTmp}[${idxTmp}], ${xTmp})) { ${resTmp} = true; break; }`,
          `}`,
        );
        return resTmp;
      }
      default:
        throw new Error(`Unsupported Array builtin: Array.${member}`);
    }
  }

  private emitTextCall(
    member: string,
    args: readonly CallArg[],
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    switch (member) {
      case "is_empty": {
        const sJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        return `(${sJs}.length === 0)`;
      }
      case "utf16_len": {
        const sJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        return `${sJs}.length`;
      }
      case "utf8_byte_len": {
        this.need("textUtf8ByteLen");
        const sJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        return `_textUtf8ByteLen(${sJs})`;
      }
      case "scalar_count": {
        this.need("textScalarCount");
        const sJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        return `_textScalarCount(${sJs})`;
      }
      case "compare_scalar": {
        this.need("textCompareScalar");
        const lhs = this.emitExpr(this.getArg(args, "lhs", 0), stmts, scope, tryCtx);
        const rhs = this.emitExpr(this.getArg(args, "rhs", 1), stmts, scope, tryCtx);
        return `_textCompareScalar(${lhs}, ${rhs})`;
      }
      case "compare_utf16": {
        this.need("textCompareUtf16");
        const lhs = this.emitExpr(this.getArg(args, "lhs", 0), stmts, scope, tryCtx);
        const rhs = this.emitExpr(this.getArg(args, "rhs", 1), stmts, scope, tryCtx);
        return `_textCompareUtf16(${lhs}, ${rhs})`;
      }
      default:
        throw new Error(`Unsupported Text builtin: Text.${member}`);
    }
  }

  private emitIntCall(
    member: string,
    args: readonly CallArg[],
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    const lhs = this.emitExpr(this.getArg(args, "lhs", 0), stmts, scope, tryCtx);
    const rhs = this.emitExpr(this.getArg(args, "rhs", 1), stmts, scope, tryCtx);
    if (member === "div_euclid") {
      this.need("i53DivEuclid");
      return `_i53DivEuclid(${lhs}, ${rhs})`;
    }
    if (member === "rem_euclid") {
      this.need("i53RemEuclid");
      return `_i53RemEuclid(${lhs}, ${rhs})`;
    }
    throw new Error(`Unsupported Int builtin: Int.${member}`);
  }

  private emitBlockExprValue(
    expr: BlockExpr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    // B8: Child lexical scope alpha-renames any duplicate `let` names across sibling blocks!
    const blockScope = scope.child();
    for (const s of expr.stmts) {
      this.emitStmt(s, stmts, blockScope, tryCtx, "");
    }
    if (expr.tail === null) return "undefined";
    return this.emitExpr(expr.tail, stmts, blockScope, tryCtx);
  }

  private emitIfExprValue(
    expr: IfExpr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    const condJs = this.emitExpr(expr.condition, stmts, scope, tryCtx);

    // B9: Guard-form `if cond { body }` without `else` evaluates body for effects and yields `undefined` (`Unit`)!
    if (expr.elseBranch === null) {
      const thenStmts: string[] = [];
      const thenVal = this.emitExpr(expr.thenBranch, thenStmts, scope.child(), tryCtx);
      stmts.push(`if (${condJs}) {`);
      for (const s of thenStmts) stmts.push(`  ${s}`);
      if (thenVal !== "undefined" && !/^[A-Za-z0-9_$]+$/.test(thenVal)) {
        stmts.push(`  ${thenVal};`);
      }
      stmts.push(`}`);
      return "undefined";
    }

    const thenStmts: string[] = [];
    const thenVal = this.emitExpr(expr.thenBranch, thenStmts, scope.child(), tryCtx);
    const elseStmts: string[] = [];
    const elseVal = this.emitExpr(expr.elseBranch, elseStmts, scope.child(), tryCtx);

    if (thenStmts.length === 0 && elseStmts.length === 0) {
      return `((${condJs}) ? (${thenVal}) : (${elseVal}))`;
    }
    const res = this.fresh("_if");
    stmts.push(`let ${res};`);
    stmts.push(`if (${condJs}) {`);
    for (const s of thenStmts) stmts.push(`  ${s}`);
    stmts.push(`  ${res} = ${thenVal};`);
    stmts.push(`} else {`);
    for (const s of elseStmts) stmts.push(`  ${s}`);
    stmts.push(`  ${res} = ${elseVal};`);
    stmts.push(`}`);
    return res;
  }

  private emitLambdaExpr(expr: LambdaExpr, parentScope: LexicalScope): string {
    // Fresh declaredInFn set for lambda body, inheriting outer scope bindings;
    // reset tryCtx to null so `fail` inside closure returns `_Fail` instead of jumping to an outer try label!
    const lamScope = new LexicalScope(new Set(), parentScope);
    const ps = expr.params.map((p) => lamScope.bind(p.name.name));
    const bodyStmts: string[] = [];
    const val = this.emitExpr(expr.body, bodyStmts, lamScope, null);
    if (bodyStmts.length === 0) {
      return `(${ps.join(", ")}) => (${val})`;
    }
    return `(${ps.join(", ")}) => {\n${bodyStmts.map((s) => `  ${s}`).join("\n")}\n  return ${val};\n}`;
  }

  private emitForExpr(
    expr: ForExpr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    const iterJs = this.emitExpr(expr.iterable, stmts, scope, tryCtx);
    const arrTmp = this.fresh("_arr");
    const idxTmp = this.fresh("_i");
    stmts.push(`const ${arrTmp} = ${iterJs};`);
    stmts.push(`for (let ${idxTmp} = 0; ${idxTmp} < ${arrTmp}.length; ${idxTmp}++) {`);
    const loopScope = scope.child();
    this.emitPatternBinding(expr.pattern, `${arrTmp}[${idxTmp}]`, stmts, loopScope, "  ");
    const bodyStmts: string[] = [];
    this.emitExpr(expr.body, bodyStmts, loopScope, tryCtx);
    for (const s of bodyStmts) stmts.push(`  ${s}`);
    stmts.push(`}`);
    return "undefined";
  }

  private emitTryExpr(
    expr: TryExpr,
    stmts: string[],
    scope: LexicalScope,
    outerTryCtx: TryContext | null,
  ): string {
    // B4: Labeled try block captures BOTH direct `fail` and `?` propagation without escaping the function!
    const label = this.fresh("_tryL");
    const errVar = this.fresh("_tryErr");
    const okVar = this.fresh("_tryOk");
    const valVar = this.fresh("_tryVal");
    const innerTryCtx: TryContext = { label, errVar };

    const bodyStmts: string[] = [];
    const bodyVal = this.emitExpr(expr.body, bodyStmts, scope.child(), innerTryCtx);

    stmts.push(`let ${errVar}, ${valVar}, ${okVar} = false;`);
    stmts.push(`${label}: {`);
    for (const s of bodyStmts) stmts.push(`  ${s}`);
    stmts.push(`  ${valVar} = ${bodyVal};`, `  ${okVar} = true;`, `}`);

    const compiled = this.checked.compiledMatches.get(expr);
    const outTmp = this.fresh("_caught");
    stmts.push(`let ${outTmp};`);
    stmts.push(`if (!${okVar}) {`);
    if (compiled !== undefined) {
      this.emitDecisionTreeAssign(
        compiled.tree,
        errVar,
        expr.arms.map((a) => a.body),
        outTmp,
        stmts,
        scope,
        outerTryCtx,
        "  ",
      );
    } else if (outerTryCtx !== null) {
      stmts.push(`  ${outerTryCtx.errVar} = ${errVar}; break ${outerTryCtx.label};`);
    } else {
      this.need("failSentinel");
      stmts.push(`  return new _Fail(${errVar});`);
    }
    stmts.push(`} else {`, `  ${outTmp} = ${valVar};`, `}`);
    return outTmp;
  }

  // --------------------------------------------------------------------------
  // Shared Typed `DecisionTree` Lowering (SPEC §4.2 / §6.2)
  // --------------------------------------------------------------------------

  private emitMatchTail(
    expr: MatchExpr,
    compiled: CompiledMatch,
    out: string[],
    loopCtx: LoopContext,
    scope: LexicalScope,
    tryCtx: TryContext | null,
    indent: string,
  ): void {
    const scrutStmts: string[] = [];
    const scrutJs = this.emitExpr(expr.scrutinee, scrutStmts, scope, tryCtx);
    for (const s of scrutStmts) out.push(`${indent}${s}`);
    const scrutTmp = /^[A-Za-z0-9_$]+$/.test(scrutJs) ? scrutJs : this.fresh("_m");
    if (scrutTmp !== scrutJs) out.push(`${indent}const ${scrutTmp} = ${scrutJs};`);
    this.emitDecisionTreeTail(
      compiled.tree,
      scrutTmp,
      expr.arms.map((a) => a.body),
      out,
      loopCtx,
      scope,
      tryCtx,
      indent,
    );
  }

  private emitMatchExprValue(
    expr: MatchExpr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    const compiled = this.checked.compiledMatches.get(expr);
    if (compiled === undefined) {
      this.need("trapUnreachable");
      stmts.push(`_trapUnreachable();`);
      return "undefined";
    }
    const scrutJs = this.emitExpr(expr.scrutinee, stmts, scope, tryCtx);
    const scrutTmp = /^[A-Za-z0-9_$]+$/.test(scrutJs) ? scrutJs : this.fresh("_m");
    if (scrutTmp !== scrutJs) stmts.push(`const ${scrutTmp} = ${scrutJs};`);
    const outTmp = this.fresh("_mres");
    stmts.push(`let ${outTmp};`);
    this.emitDecisionTreeAssign(
      compiled.tree,
      scrutTmp,
      expr.arms.map((a) => a.body),
      outTmp,
      stmts,
      scope,
      tryCtx,
      "",
    );
    return outTmp;
  }

  private emitDecisionTreeTail(
    tree: DecisionTree,
    rootVar: string,
    armBodies: readonly Expr[],
    out: string[],
    loopCtx: LoopContext,
    scope: LexicalScope,
    tryCtx: TryContext | null,
    indent: string,
  ): void {
    if (tree.kind === "Fail") {
      this.need("trapUnreachable");
      out.push(`${indent}_trapUnreachable();`);
      return;
    }
    if (tree.kind === "Leaf") {
      if (tree.isUnreachable) {
        this.need("trapUnreachable");
        out.push(`${indent}_trapUnreachable();`);
        return;
      }
      const armScope = scope.child();
      for (const b of tree.bindings) {
        const pathJs = this.emitAccessPath(rootVar, b.path);
        const jsName = armScope.bind(b.name);
        out.push(`${indent}const ${jsName} = ${pathJs};`);
      }
      this.emitTailReturn(armBodies[tree.armIndex]!, out, loopCtx, armScope, tryCtx, indent);
      return;
    }

    const scrutJs = this.emitAccessPath(rootVar, tree.path);
    const valTmp = /^[A-Za-z0-9_$]+$/.test(scrutJs) ? scrutJs : this.fresh("_sw");
    if (valTmp !== scrutJs) out.push(`${indent}const ${valTmp} = ${scrutJs};`);

    for (let i = 0; i < tree.branches.length; i++) {
      const br = tree.branches[i]!;
      const condJs = this.emitSwitchCond(valTmp, tree.scrutineeType, br.test);
      const kw = i === 0 ? "if" : "} else if";
      out.push(`${indent}${kw} (${condJs}) {`);
      this.emitDecisionTreeTail(br.subtree, rootVar, armBodies, out, loopCtx, scope, tryCtx, `${indent}  `);
    }
    if (tree.defaultBranch !== null) {
      if (tree.branches.length > 0) {
        out.push(`${indent}} else {`);
        this.emitDecisionTreeTail(tree.defaultBranch, rootVar, armBodies, out, loopCtx, scope, tryCtx, `${indent}  `);
        out.push(`${indent}}`);
      } else {
        this.emitDecisionTreeTail(tree.defaultBranch, rootVar, armBodies, out, loopCtx, scope, tryCtx, indent);
      }
    } else if (tree.branches.length > 0) {
      this.need("trapUnreachable");
      out.push(`${indent}} else {`, `${indent}  _trapUnreachable();`, `${indent}}`);
    }
  }

  private emitDecisionTreeAssign(
    tree: DecisionTree,
    rootVar: string,
    armBodies: readonly Expr[],
    outVar: string,
    out: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
    indent: string,
  ): void {
    if (tree.kind === "Fail") {
      this.need("trapUnreachable");
      out.push(`${indent}_trapUnreachable();`);
      return;
    }
    if (tree.kind === "Leaf") {
      if (tree.isUnreachable) {
        this.need("trapUnreachable");
        out.push(`${indent}_trapUnreachable();`);
        return;
      }
      const armScope = scope.child();
      for (const b of tree.bindings) {
        const pathJs = this.emitAccessPath(rootVar, b.path);
        const jsName = armScope.bind(b.name);
        out.push(`${indent}const ${jsName} = ${pathJs};`);
      }
      const armStmts: string[] = [];
      const armVal = this.emitExpr(armBodies[tree.armIndex]!, armStmts, armScope, tryCtx);
      for (const s of armStmts) out.push(`${indent}${s}`);
      out.push(`${indent}${outVar} = ${armVal};`);
      return;
    }

    const scrutJs = this.emitAccessPath(rootVar, tree.path);
    const valTmp = /^[A-Za-z0-9_$]+$/.test(scrutJs) ? scrutJs : this.fresh("_sw");
    if (valTmp !== scrutJs) out.push(`${indent}const ${valTmp} = ${scrutJs};`);

    for (let i = 0; i < tree.branches.length; i++) {
      const br: DecisionBranch = tree.branches[i]!;
      const condJs = this.emitSwitchCond(valTmp, tree.scrutineeType, br.test);
      const kw = i === 0 ? "if" : "} else if";
      out.push(`${indent}${kw} (${condJs}) {`);
      this.emitDecisionTreeAssign(br.subtree, rootVar, armBodies, outVar, out, scope, tryCtx, `${indent}  `);
    }
    if (tree.defaultBranch !== null) {
      if (tree.branches.length > 0) {
        out.push(`${indent}} else {`);
        this.emitDecisionTreeAssign(tree.defaultBranch, rootVar, armBodies, outVar, out, scope, tryCtx, `${indent}  `);
        out.push(`${indent}}`);
      } else {
        this.emitDecisionTreeAssign(tree.defaultBranch, rootVar, armBodies, outVar, out, scope, tryCtx, indent);
      }
    } else if (tree.branches.length > 0) {
      this.need("trapUnreachable");
      out.push(`${indent}} else {`, `${indent}  _trapUnreachable();`, `${indent}}`);
    }
  }

  private emitAccessPath(rootVar: string, path: AccessPath): string {
    switch (path.kind) {
      case "Root":
        return rootVar;
      case "TupleElem":
        return `${this.emitAccessPath(rootVar, path.parent)}[${path.index}]`;
      case "CtorArg":
        return `${this.emitAccessPath(rootVar, path.parent)}._${path.index}`;
      case "CtorField":
      case "RecordField":
        return propAccess(
          this.emitAccessPath(rootVar, path.parent),
          mangleInternalField(path.field),
        );
    }
  }

  private emitSwitchCond(valExpr: string, scrutTy: Ty, test: SwitchTest): string {
    switch (test.kind) {
      case "Bool":
        return test.value ? `${valExpr} === true` : `${valExpr} === false`;
      case "Int": {
        const base = this.unwrapDomain(scrutTy);
        if (base?.kind === "BigInt") return `${valExpr} === ${test.value}n`;
        // M1: Canonicalize WrapInt32 switch tests to signed 32-bit so 4294967295 matches -1!
        if (base?.kind === "WrapInt32") {
          return `${valExpr} === ${Number(BigInt.asIntN(32, test.value))}`;
        }
        return `${valExpr} === ${test.value}`;
      }
      case "Decimal": {
        const base = this.unwrapDomain(scrutTy);
        if (base?.kind === "DecimalBig") {
          const parsed = parseDecimalBigLiteral(test.raw);
          const c = test.negative && parsed.coeff !== 0n ? -parsed.coeff : parsed.coeff;
          return `${valExpr} === ${c}n`;
        }
        const parsed = parseDecimal53Literal(test.raw);
        const c = test.negative && parsed.coeff !== 0 ? -parsed.coeff : parsed.coeff;
        return `${valExpr} === ${c}`;
      }
      case "String":
        return `${valExpr} === ${JSON.stringify(test.value)}`;
      case "Ctor": {
        if (test.ownerName === "RoundingMode" && test.variant in ROUNDING_MODE_SMI) {
          return `${valExpr} === ${ROUNDING_MODE_SMI[test.variant]}`;
        }
        const key = `${test.ownerModule}.${test.ownerName}`;
        if (this.nullaryAdts.has(key)) {
          const tag = this.adtVariantTags.get(key)?.get(test.variant) ?? 0;
          return `${valExpr} === ${tag}`;
        }
        const errTags = this.errVariantTags.get(key);
        if (errTags !== undefined) {
          const tag = errTags.get(test.variant) ?? 0;
          if (scrutTy.kind === "ErrorSet") {
            return `(${valExpr} instanceof _Err$${sanitizeSym(test.ownerName)} && ${valExpr}._tag === ${tag})`;
          }
          return `${valExpr}._tag === ${tag}`;
        }
        const adtTags = this.adtVariantTags.get(key);
        const tag = adtTags?.get(test.variant) ?? 0;
        return `${valExpr}._tag === ${tag}`;
      }
    }
  }

  // --------------------------------------------------------------------------
  // B3: Contract Expression Emitter (`requires` & `invariant` — Exact Semantics)
  // --------------------------------------------------------------------------

  private contractExprMayTrapWD(expr: Expr): boolean {
    switch (expr.kind) {
      case "ParenExpr":
        return this.contractExprMayTrapWD(expr.inner);
      case "UnaryExpr":
        return this.contractExprMayTrapWD(expr.operand);
      case "BinaryExpr":
        return (
          expr.op === "/" ||
          expr.op === "%" ||
          this.contractExprMayTrapWD(expr.left) ||
          this.contractExprMayTrapWD(expr.right)
        );
      case "IndexExpr":
        return true;
      case "FieldExpr":
      case "TupleIndexExpr":
        return this.contractExprMayTrapWD(expr.target);
      case "CallExpr":
        return (
          this.contractExprMayTrapWD(expr.callee) ||
          expr.args.some((a) => a.kind !== "FoldInvariantArg" && this.contractExprMayTrapWD(a.value))
        );
      case "IfExpr":
        return (
          this.contractExprMayTrapWD(expr.condition) ||
          this.contractExprMayTrapWD(expr.thenBranch) ||
          (expr.elseBranch !== null && this.contractExprMayTrapWD(expr.elseBranch))
        );
      case "BlockExpr":
        return (
          expr.stmts.some((s) => this.contractExprMayTrapWD(s.kind === "LetStmt" ? s.value : s.expr)) ||
          (expr.tail !== null && this.contractExprMayTrapWD(expr.tail))
        );
      default:
        return false;
    }
  }

  private emitContractExpr(
    expr: Expr,
    env: ReadonlyMap<string, { js: string; ty: Ty }>,
  ): string {
    switch (expr.kind) {
      case "ParenExpr":
        return `(${this.emitContractExpr(expr.inner, env)})`;
      case "BoolLitExpr":
        return expr.value ? "true" : "false";
      case "IntLitExpr": {
        const ty = this.inferContractTy(expr, env);
        const big = parseIntDigitsToBigInt(expr.digits);
        if (ty?.kind === "BigInt" || (ty?.kind === "Domain" && ty.base.kind === "BigInt")) {
          return `${big}n`;
        }
        if (ty?.kind === "WrapInt32") {
          return `${Number(BigInt.asIntN(32, big))}`;
        }
        if (big < MIN_SAFE_INT_BIG || big > MAX_SAFE_INT_BIG) return `${big}n`;
        return `${Number(big)}`;
      }
      case "DecimalLitExpr": {
        // B3: Exact BigInt parsing so >53-bit DecimalBig literals never crash!
        const big = BigInt(expr.intPart + expr.fracPart);
        const ty = this.inferContractTy(expr, env);
        if (
          ty?.kind === "DecimalBig" ||
          (ty?.kind === "Domain" && ty.base.kind === "DecimalBig") ||
          big > MAX_SAFE_INT_BIG
        ) {
          return `${big}n`;
        }
        return `${Number(big)}`;
      }
      case "FloatLitExpr":
        return Object.is(expr.value, -0) ? "0" : `${expr.value}`;
      case "StringLitExpr":
      case "MultilineStringLitExpr":
        return JSON.stringify(expr.value);
      case "UnitExpr":
        return "undefined";
      case "VarExpr": {
        const bound = env.get(expr.name);
        if (bound !== undefined) return bound.js;
        const ctor = this.resolveNullaryCtor(expr.name, this.checked.exprTypes.get(expr));
        if (ctor !== null) return ctor;
        if (this.checked.iface.values.has(expr.name)) return `_val$${sanitizeSym(expr.name)}`;
        return jsLocalIdent(expr.name);
      }
      case "PathExpr": {
        const segs = expr.path.segments.map((s) => s.name);
        if (segs.length === 1) {
          const bound = env.get(segs[0]!);
          if (bound !== undefined) return bound.js;
        }
        return this.emitQualifiedPath(segs, this.checked.exprTypes.get(expr));
      }
      case "FieldExpr": {
        const qa = this.extractQualifiedAccess(expr);
        if (qa !== null && !env.has(qa.head)) {
          const dom = this.checked.iface.domains.get(qa.head);
          if (dom !== undefined) {
            const sym = sanitizeSym(dom.name);
            if (qa.member === "min") return `_Dom$${sym}$min`;
            if (qa.member === "max") return `_Dom$${sym}$max`;
            if (qa.member === "zero") {
              return dom.base.kind === "BigInt" || dom.base.kind === "DecimalBig" ? "0n" : "0";
            }
          }
          if (qa.head === "Int" && qa.member === "MAX") return "9007199254740991";
          if (qa.head === "Int" && qa.member === "MIN") return "-9007199254740991";
          if (qa.head === "Int32" && qa.member === "MAX") return "2147483647";
          if (qa.head === "Int32" && qa.member === "MIN") return "-2147483648";
          if (qa.head === "Array" && qa.member === "MAX_LEN") return "4294967295";
        }
        const tJs = this.emitContractExpr(expr.target, env);
        return propAccess(tJs, mangleInternalField(expr.field.name));
      }
      case "TupleIndexExpr":
        return `${this.emitContractExpr(expr.target, env)}[${expr.index}]`;
      case "IndexExpr": {
        this.need("contractWD");
        const arr = this.emitContractExpr(expr.target, env);
        const idx = this.emitContractExpr(expr.index, env);
        return `((_a, _i) => { if (_i < 0 || _i >= _a.length) throw _WD; return _a[_i]; })(${arr}, ${idx})`;
      }
      case "TupleExpr":
      case "ArrayExpr":
        return `[${expr.elements.map((e) => this.emitContractExpr(e, env)).join(", ")}]`;
      case "UnaryExpr": {
        const opTy = this.unwrapDomain(this.inferContractTy(expr.operand, env));
        const inner = this.emitContractExpr(expr.operand, env);
        if (expr.op === "!") return `!(${inner})`;
        if (opTy?.kind === "WrapInt32") return `(-(${inner}) | 0)`;
        return `(-(${inner}))`;
      }
      case "BinaryExpr": {
        if (expr.op === "&&" || expr.op === "||") {
          return `((${this.emitContractExpr(expr.left, env)}) ${expr.op} (${this.emitContractExpr(expr.right, env)}))`;
        }
        if (expr.op === "++") {
          return `((${this.emitContractExpr(expr.left, env)}) + (${this.emitContractExpr(expr.right, env)}))`;
        }

        const leftTy = this.unwrapDomain(this.inferContractTy(expr.left, env));

        // B3: WrapInt32 uses exact 32-bit wrapping semantics in contracts (SPEC §3.2), NEVER unbounded MathInt!
        if (leftTy?.kind === "WrapInt32") {
          const lJs = this.emitContractExpr(expr.left, env);
          const rJs = this.emitContractExpr(expr.right, env);
          switch (expr.op) {
            case "+": return `(((${lJs}) + (${rJs})) | 0)`;
            case "-": return `(((${lJs}) - (${rJs})) | 0)`;
            case "*": return `Math.imul(${lJs}, ${rJs})`;
            case "/": this.need("cW32Div"); return `_cW32Div(${lJs}, ${rJs})`;
            case "%": this.need("cW32Rem"); return `_cW32Rem(${lJs}, ${rJs})`;
            case "==": return `((${lJs}) === (${rJs}))`;
            case "!=": return `((${lJs}) !== (${rJs}))`;
            default: return `((${lJs}) ${expr.op} (${rJs}))`;
          }
        }

        if (
          expr.op === "+" ||
          expr.op === "-" ||
          expr.op === "*" ||
          expr.op === "/" ||
          expr.op === "%" ||
          expr.op === "<" ||
          expr.op === "<=" ||
          expr.op === ">" ||
          expr.op === ">=" ||
          expr.op === "==" ||
          expr.op === "!="
        ) {
          if (this.contractExprNeedsBigInt(expr, env)) {
            const lBig = this.emitContractBigInt(expr.left, env);
            const rBig = this.emitContractBigInt(expr.right, env);
            if (expr.op === "/") { this.need("cBigDiv"); return `_cBigDiv(${lBig}, ${rBig})`; }
            if (expr.op === "%") { this.need("cBigRem"); return `_cBigRem(${lBig}, ${rBig})`; }
            const op = expr.op === "==" ? "===" : expr.op === "!=" ? "!==" : expr.op;
            return `((${lBig}) ${op} (${rBig}))`;
          }
          const lJs = this.emitContractExpr(expr.left, env);
          const rJs = this.emitContractExpr(expr.right, env);
          if (expr.op === "/") { this.need("cIntDiv"); return `_cIntDiv(${lJs}, ${rJs})`; }
          if (expr.op === "%") { this.need("cIntRem"); return `_cIntRem(${lJs}, ${rJs})`; }
          if (expr.op === "==" || expr.op === "!=") {
            const rawLeftTy = this.inferContractTy(expr.left, env);
            if (!this.isPrimitiveEqTy(rawLeftTy)) {
              this.need("tautEq");
              const eq = `_tautEq(${lJs}, ${rJs})`;
              return expr.op === "==" ? eq : `!(${eq})`;
            }
            const jsOp = expr.op === "==" ? "===" : "!==";
            return `((${lJs}) ${jsOp} (${rJs}))`;
          }
          if (expr.op === "<" || expr.op === "<=" || expr.op === ">" || expr.op === ">=") {
            const base = this.unwrapOpaqueAndDomain(this.inferContractTy(expr.left, env));
            if (base?.kind === "Text") {
              this.need("textCompareScalar");
              return `(_textCompareScalar(${lJs}, ${rJs}) ${expr.op} 0)`;
            }
          }
          return `((${lJs}) ${expr.op} (${rJs}))`;
        }
        return `((${this.emitContractExpr(expr.left, env)}) ${expr.op} (${this.emitContractExpr(expr.right, env)}))`;
      }
      case "CallExpr": {
        // B3: ALWAYS lower contract call arguments through `emitContractExpr(..., env)`
        // so `self` is bound and validated private params `_p0` are read (NEVER raw hostile proxies)!
        const qa = this.extractQualifiedAccess(expr.callee);
        if (qa !== null && !env.has(qa.head)) {
          const mod = qa.head;
          const fn = qa.member;
          if (mod === "Text") {
            if (fn === "is_empty") return `(${this.emitContractExpr(this.getPositionalArg(expr.args, 0), env)}.length === 0)`;
            if (fn === "utf16_len") return `${this.emitContractExpr(this.getPositionalArg(expr.args, 0), env)}.length`;
            if (fn === "utf8_byte_len") { this.need("textUtf8ByteLen"); return `_textUtf8ByteLen(${this.emitContractExpr(this.getPositionalArg(expr.args, 0), env)})`; }
            if (fn === "scalar_count") { this.need("textScalarCount"); return `_textScalarCount(${this.emitContractExpr(this.getPositionalArg(expr.args, 0), env)})`; }
            if (fn === "compare_scalar") { this.need("textCompareScalar"); return `_textCompareScalar(${this.emitContractExpr(this.getArg(expr.args, "lhs", 0), env)}, ${this.emitContractExpr(this.getArg(expr.args, "rhs", 1), env)})`; }
            if (fn === "compare_utf16") { this.need("textCompareUtf16"); return `_textCompareUtf16(${this.emitContractExpr(this.getArg(expr.args, "lhs", 0), env)}, ${this.emitContractExpr(this.getArg(expr.args, "rhs", 1), env)})`; }
          }
          if (mod === "Array") {
            if (fn === "len") return `${this.emitContractExpr(this.getPositionalArg(expr.args, 0), env)}.length`;
          }
          if (mod === "Int") {
            if (fn === "div_euclid") { this.need("i53DivEuclid"); return `_i53DivEuclid(${this.emitContractExpr(this.getArg(expr.args, "lhs", 0), env)}, ${this.emitContractExpr(this.getArg(expr.args, "rhs", 1), env)})`; }
            if (fn === "rem_euclid") { this.need("i53RemEuclid"); return `_i53RemEuclid(${this.emitContractExpr(this.getArg(expr.args, "lhs", 0), env)}, ${this.emitContractExpr(this.getArg(expr.args, "rhs", 1), env)})`; }
          }
          const domDef = this.checked.iface.domains.get(mod);
          if (domDef !== undefined && (fn === "from_decimal" || fn === "from_int")) {
            return `_narrow$${sanitizeSym(domDef.name)}(${this.emitContractExpr(this.getPositionalArg(expr.args, 0), env)})`;
          }
        }
        const simpleName =
          expr.callee.kind === "VarExpr"
            ? expr.callee.name
            : expr.callee.kind === "PathExpr" && expr.callee.path.segments.length === 1
              ? expr.callee.path.segments[0]!.name
              : null;
        if (simpleName !== null && this.checked.iface.fns.has(simpleName)) {
          const ordered = this.orderCallArgsForFn(simpleName, expr.args);
          const argsJs = ordered.map((a) => this.emitContractExpr(a, env));
          return `_fn$${sanitizeSym(simpleName)}$raw(${argsJs.join(", ")})`;
        }
        const calleeJs = this.emitContractExpr(expr.callee, env);
        const argsJs = expr.args
          .filter((a) => a.kind !== "FoldInvariantArg")
          .map((a) => this.emitContractExpr(this.argExpr(a), env));
        return `(${calleeJs})(${argsJs.join(", ")})`;
      }
      case "PipeExpr": {
        const lhsArg: CallArg = { kind: "PositionalArg", value: expr.left, span: expr.left.span };
        const synth: CallExpr =
          expr.right.kind === "CallExpr"
            ? { kind: "CallExpr", callee: expr.right.callee, args: [lhsArg, ...expr.right.args], trailingBlock: null, span: expr.span }
            : { kind: "CallExpr", callee: expr.right, args: [lhsArg], trailingBlock: null, span: expr.span };
        return this.emitContractExpr(synth, env);
      }
      case "IfExpr": {
        const c = this.emitContractExpr(expr.condition, env);
        const t = this.emitContractExpr(expr.thenBranch, env);
        const e = expr.elseBranch !== null ? this.emitContractExpr(expr.elseBranch, env) : "true";
        return `((${c}) ? (${t}) : (${e}))`;
      }
      case "BlockExpr": {
        const nextEnv = new Map(env);
        const bodyLines: string[] = [];
        for (const s of expr.stmts) {
          if (s.kind === "LetStmt" && s.pattern.kind === "VarPat") {
            const tmp = this.fresh("_cl");
            bodyLines.push(`const ${tmp} = ${this.emitContractExpr(s.value, nextEnv)};`);
            const vTy = this.checked.exprTypes.get(s.value) ?? { kind: "Int" };
            nextEnv.set(s.pattern.name.name, { js: tmp, ty: vTy });
          }
        }
        const tailJs = expr.tail !== null ? this.emitContractExpr(expr.tail, nextEnv) : "undefined";
        if (bodyLines.length === 0) return tailJs;
        return `(() => { ${bodyLines.join(" ")} return ${tailJs}; })()`;
      }
      default: {
        // Bind `env` variables into a LexicalScope so fallback never references unbound `self` or raw params!
        const fallbackScope = new LexicalScope(new Set());
        for (const [k, v] of env) fallbackScope.bindExact(k, v.js);
        const stmts: string[] = [];
        const js = this.emitExpr(expr, stmts, fallbackScope, null);
        if (stmts.length === 0) return js;
        return `(() => { ${stmts.join(" ")} return ${js}; })()`;
      }
    }
  }

  private emitContractBigInt(
    expr: Expr,
    env: ReadonlyMap<string, { js: string; ty: Ty }>,
  ): string {
    switch (expr.kind) {
      case "ParenExpr":
        return `(${this.emitContractBigInt(expr.inner, env)})`;
      case "IntLitExpr":
        return `${parseIntDigitsToBigInt(expr.digits)}n`;
      case "DecimalLitExpr":
        return `${BigInt(expr.intPart + expr.fracPart)}n`;
      case "UnaryExpr":
        if (expr.op === "-") return `(-(${this.emitContractBigInt(expr.operand, env)}))`;
        break;
      case "BinaryExpr":
        if (expr.op === "+" || expr.op === "-" || expr.op === "*") {
          return `((${this.emitContractBigInt(expr.left, env)}) ${expr.op} (${this.emitContractBigInt(expr.right, env)}))`;
        }
        if (expr.op === "/" || expr.op === "%") {
          this.need(expr.op === "/" ? "cBigDiv" : "cBigRem");
          const fn = expr.op === "/" ? "_cBigDiv" : "_cBigRem";
          return `${fn}(${this.emitContractBigInt(expr.left, env)}, ${this.emitContractBigInt(expr.right, env)})`;
        }
        break;
      default:
        break;
    }
    const ty = this.inferContractTy(expr, env);
    const js = this.emitContractExpr(expr, env);
    const base = this.unwrapDomain(ty);
    if (base?.kind === "BigInt" || base?.kind === "DecimalBig") {
      return js;
    }
    return `BigInt(${js})`;
  }

  private contractExprNeedsBigInt(
    expr: Expr,
    env: ReadonlyMap<string, { js: string; ty: Ty }>,
  ): boolean {
    const b = this.contractIntBounds(expr, env);
    if (b === null) return false;
    if (b.isWrap32) return false;
    if (b.hasArithmetic && (b.min < MIN_SAFE_INT_BIG || b.max > MAX_SAFE_INT_BIG)) {
      return true;
    }
    return b.isBigIntTy;
  }

  private contractIntBounds(
    expr: Expr,
    env: ReadonlyMap<string, { js: string; ty: Ty }>,
  ): { min: bigint; max: bigint; hasArithmetic: boolean; isBigIntTy: boolean; isWrap32: boolean } | null {
    switch (expr.kind) {
      case "ParenExpr":
        return this.contractIntBounds(expr.inner, env);
      case "IntLitExpr": {
        const v = parseIntDigitsToBigInt(expr.digits);
        const isBig = v < MIN_SAFE_INT_BIG || v > MAX_SAFE_INT_BIG;
        return { min: v, max: v, hasArithmetic: false, isBigIntTy: isBig, isWrap32: false };
      }
      case "DecimalLitExpr": {
        const v = BigInt(expr.intPart + expr.fracPart);
        const isBig = v > MAX_SAFE_INT_BIG;
        return { min: v, max: v, hasArithmetic: false, isBigIntTy: isBig, isWrap32: false };
      }
      case "UnaryExpr": {
        if (expr.op !== "-") return null;
        const inner = this.contractIntBounds(expr.operand, env);
        if (inner === null) return null;
        return {
          min: -inner.max,
          max: -inner.min,
          hasArithmetic: true,
          isBigIntTy: inner.isBigIntTy,
          isWrap32: inner.isWrap32,
        };
      }
      case "BinaryExpr": {
        const l = this.contractIntBounds(expr.left, env);
        const r = this.contractIntBounds(expr.right, env);
        if (l === null || r === null) return null;
        const isBig = l.isBigIntTy || r.isBigIntTy;
        const isWrap = l.isWrap32 || r.isWrap32;
        switch (expr.op) {
          case "+":
            return { min: l.min + r.min, max: l.max + r.max, hasArithmetic: true, isBigIntTy: isBig, isWrap32: isWrap };
          case "-":
            return { min: l.min - r.max, max: l.max - r.min, hasArithmetic: true, isBigIntTy: isBig, isWrap32: isWrap };
          case "*": {
            const p1 = l.min * r.min;
            const p2 = l.min * r.max;
            const p3 = l.max * r.min;
            const p4 = l.max * r.max;
            const min = [p1, p2, p3, p4].reduce((a, c) => (c < a ? c : a));
            const max = [p1, p2, p3, p4].reduce((a, c) => (c > a ? c : a));
            return { min, max, hasArithmetic: true, isBigIntTy: isBig, isWrap32: isWrap };
          }
          case "/":
          case "%": {
            const absMax = [l.min, l.max].reduce((a, c) => ((c < 0n ? -c : c) > a ? (c < 0n ? -c : c) : a), 0n);
            return { min: -absMax, max: absMax, hasArithmetic: true, isBigIntTy: isBig, isWrap32: isWrap };
          }
          case "<":
          case "<=":
          case ">":
          case ">=":
          case "==":
          case "!=": {
            const min = l.min < r.min ? l.min : r.min;
            const max = l.max > r.max ? l.max : r.max;
            return { min, max, hasArithmetic: l.hasArithmetic || r.hasArithmetic, isBigIntTy: isBig, isWrap32: isWrap };
          }
          default:
            return null;
        }
      }
      case "FieldExpr": {
        const qa = this.extractQualifiedAccess(expr);
        if (qa !== null && !env.has(qa.head)) {
          const dom = this.checked.iface.domains.get(qa.head);
          if (dom !== undefined) {
            const isBig = dom.base.kind === "BigInt" || dom.base.kind === "DecimalBig";
            if (qa.member === "min") return { min: dom.min, max: dom.min, hasArithmetic: false, isBigIntTy: isBig, isWrap32: false };
            if (qa.member === "max") return { min: dom.max, max: dom.max, hasArithmetic: false, isBigIntTy: isBig, isWrap32: false };
            if (qa.member === "zero") return { min: 0n, max: 0n, hasArithmetic: false, isBigIntTy: isBig, isWrap32: false };
          }
        }
        return this.tyToIntBounds(this.inferContractTy(expr, env));
      }
      default:
        return this.tyToIntBounds(this.inferContractTy(expr, env));
    }
  }

  private tyToIntBounds(
    ty: Ty | undefined,
  ): { min: bigint; max: bigint; hasArithmetic: boolean; isBigIntTy: boolean; isWrap32: boolean } | null {
    if (ty === undefined) return null;
    if (ty.kind === "Domain") {
      const isBig = ty.base.kind === "BigInt" || ty.base.kind === "DecimalBig";
      return { min: ty.min, max: ty.max, hasArithmetic: false, isBigIntTy: isBig, isWrap32: false };
    }
    if (ty.kind === "Int" || ty.kind === "Decimal53") {
      return { min: MIN_SAFE_INT_BIG, max: MAX_SAFE_INT_BIG, hasArithmetic: false, isBigIntTy: false, isWrap32: false };
    }
    if (ty.kind === "Int32") {
      return { min: MIN_INT32_BIG, max: MAX_INT32_BIG, hasArithmetic: false, isBigIntTy: false, isWrap32: false };
    }
    if (ty.kind === "WrapInt32") {
      return { min: MIN_INT32_BIG, max: MAX_INT32_BIG, hasArithmetic: false, isBigIntTy: false, isWrap32: true };
    }
    if (ty.kind === "BigInt" || ty.kind === "DecimalBig") {
      return { min: -(1n << 128n), max: 1n << 128n, hasArithmetic: true, isBigIntTy: true, isWrap32: false };
    }
    return null;
  }

  private inferContractTy(
    expr: Expr,
    env: ReadonlyMap<string, { js: string; ty: Ty }>,
  ): Ty | undefined {
    const known = this.checked.exprTypes.get(expr);
    if (known !== undefined) return known;
    if (expr.kind === "VarExpr") return env.get(expr.name)?.ty;
    if (expr.kind === "FieldExpr") {
      const tTy = this.inferContractTy(expr.target, env);
      if (tTy?.kind === "Struct") {
        const sDef = this.checked.iface.structs.get(tTy.name);
        if (sDef !== undefined) {
          const raw = sDef.fields.get(expr.field.name);
          return raw !== undefined ? substituteTy(raw, makeTypeSubst(sDef.typeParams, tTy.args)) : undefined;
        }
      }
      if (tTy?.kind === "Record") return tTy.fields.get(expr.field.name);
    }
    return undefined;
  }

  // --------------------------------------------------------------------------
  // Public Validated `export fn` Facade (Hostile JS Boundary Defense)
  // --------------------------------------------------------------------------

  private emitExportFacade(decl: FnDecl): string {
    const sig = this.checked.fnSigs.get(decl);
    if (sig === undefined) return "";
    this.need("boundaryCore");
    this.need("outOkErr");

    const fnName = decl.name.name;
    const rawSym = `_fn$${sanitizeSym(fnName)}$raw`;
    const paramNames = sig.params.map((p) => jsLocalIdent(p.name));

    const needsBudget =
      sig.params.some((p) => this.typeNeedsBudget(p.type)) ||
      sig.params.filter((p) => this.typeHasString(p.type)).length >= 2;
    if (needsBudget) this.need("budget");

    const lines: string[] = [`export function ${fnName}(${paramNames.join(", ")}) {`];
    if (needsBudget) {
      lines.push(`  const _b = new _Budget();`);
    }
    const bArg = needsBudget ? "_b" : "null";

    const decodedVars: string[] = [];
    const reqEnv = new Map<string, { js: string; ty: Ty }>();

    for (let i = 0; i < sig.params.length; i++) {
      const p = sig.params[i]!;
      const pRaw = paramNames[i]!;
      const pDec = `_p${i}`;
      decodedVars.push(pDec);
      reqEnv.set(p.name, { js: pDec, ty: p.type });

      // Perf P1: For flat top-level non-budget structs with zero secret fields (e.g. `StockRow`),
      // emit a super-compact flat decoder `_inFlat$S$*` so JSC FTL / V8 TurboFan inline + escape-analyze!
      const decExpr =
        !needsBudget &&
        p.type.kind === "Struct" &&
        !this.containsSecret(p.type) &&
        !this.typeNeedsBudget(p.type)
          ? this.emitFlatStructIngressCall(p.type, pRaw)
          : this.emitIngressCall(p.type, pRaw, "0", bArg, "false");
      const checkGuard = this.ingressFailGuard(p.type, pDec);
      lines.push(`  const ${pDec} = ${decExpr};`);
      lines.push(`  if (${checkGuard}) return _toBndErr(${pDec}.root(${JSON.stringify(p.name)}));`);
    }

    // 2. Evaluate `requires` strictly on completed private copies (MathInt/MathDecimal/WrapInt32-exact!)
    if (decl.requires.length > 0) {
      const hasSecretParam = sig.params.some((p) => this.containsSecret(p.type));
      const needsWd = decl.requires.some((r) => this.contractExprMayTrapWD(r));
      if (needsWd) {
        this.need("contractWD");
        lines.push(`  try {`);
        for (let i = 0; i < decl.requires.length; i++) {
          const condJs = this.emitContractExpr(decl.requires[i]!, reqEnv);
          lines.push(
            `    if (!(${condJs})) return _toBndErr(_bfPre(${JSON.stringify(fnName)}, ${i + 1}, ${hasSecretParam}));`,
          );
        }
        lines.push(
          `  } catch (_e) { if (_e === _WD) return _toBndErr(_bfPre(${JSON.stringify(fnName)}, 0, ${hasSecretParam})); throw _e; }`,
        );
      } else {
        for (let i = 0; i < decl.requires.length; i++) {
          const condJs = this.emitContractExpr(decl.requires[i]!, reqEnv);
          lines.push(
            `  if (!(${condJs})) return _toBndErr(_bfPre(${JSON.stringify(fnName)}, ${i + 1}, ${hasSecretParam}));`,
          );
        }
      }
    }

    // 3. Call module-private `_fn$<name>$raw(...)`
    lines.push(`  const _res = ${rawSym}(${decodedVars.join(", ")});`);

    // 4. Handle typed `fail` sentinel -> qualified frozen error outcome
    if (sig.fails.length > 0) {
      this.need("failSentinel");
      lines.push(`  if (_res instanceof _Fail) {`);
      const errOut = this.emitErrorEgressExpr(sig.fails, "_res.error");
      lines.push(`    return Object.freeze(new _Err(${errOut}));`);
      lines.push(`  }`);
    }

    // 5. Copy-on-egress & deep-freeze return value
    const valOut = this.emitEgressCall(sig.returnType, "_res");
    lines.push(`  return Object.freeze(new _Ok(${valOut}));`);
    lines.push(`}`);

    return lines.join("\n");
  }

  private ingressFailGuard(ty: Ty, varName: string): string {
    switch (ty.kind) {
      case "Int":
      case "Int32":
      case "WrapInt32":
      case "Decimal53":
      case "Float64":
      case "FiniteFloat":
        return `typeof ${varName} !== "number"`;
      case "BigInt":
      case "DecimalBig":
        return `typeof ${varName} !== "bigint"`;
      case "Bool":
        return `typeof ${varName} !== "boolean"`;
      case "Text":
        return `typeof ${varName} !== "string"`;
      case "Domain":
        if (ty.base.kind === "BigInt" || ty.base.kind === "DecimalBig") {
          return `typeof ${varName} !== "bigint"`;
        }
        return `typeof ${varName} !== "number"`;
      case "Opaque": {
        const def = this.checked.iface.opaques.get(ty.name);
        if (def?.baseType !== null && def?.baseType !== undefined) {
          const subBase = substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args));
          return this.ingressFailGuard(subBase, varName);
        }
        return `${varName} instanceof _BndFail`;
      }
      case "Secret":
        return this.ingressFailGuard(ty.inner, varName);
      default:
        return `${varName} instanceof _BndFail`;
    }
  }

  private typeNeedsBudget(ty: Ty, visited = new Set<string>()): boolean {
    switch (ty.kind) {
      case "Array":
        return true;
      case "Tuple":
        return ty.elements.some((e) => this.typeNeedsBudget(e, visited));
      case "Record": {
        let strCount = 0;
        for (const v of ty.fields.values()) {
          if (this.typeNeedsBudget(v, visited)) return true;
          if (this.typeHasString(v)) strCount++;
        }
        return strCount >= 2;
      }
      case "Opaque": {
        // B6: Recurse through Opaque baseType so `opaque type WrappedTree = Tree` enforces 250k node & 32 MiB byte caps!
        const key = `O:${this.tyKey(ty)}`;
        if (visited.has(key)) return true;
        visited.add(key);
        const def = this.checked.iface.opaques.get(ty.name);
        if (def?.baseType !== null && def?.baseType !== undefined) {
          const sub = substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args));
          return this.typeNeedsBudget(sub, visited);
        }
        return false;
      }
      case "Struct": {
        const key = `S:${this.tyKey(ty)}`;
        if (visited.has(key)) return true;
        visited.add(key);
        const def = this.checked.iface.structs.get(ty.name);
        if (def !== undefined) {
          const subst = makeTypeSubst(def.typeParams, ty.args);
          let strCount = 0;
          for (const v of def.fields.values()) {
            const sub = substituteTy(v, subst);
            if (this.typeNeedsBudget(sub, visited)) return true;
            if (this.typeHasString(sub)) strCount++;
          }
          if (strCount >= 2) return true;
        }
        return false;
      }
      case "Adt": {
        const key = `A:${this.tyKey(ty)}`;
        if (visited.has(key)) return true;
        visited.add(key);
        const def = this.checked.iface.adts.get(ty.name);
        if (def !== undefined) {
          const subst = makeTypeSubst(def.typeParams, ty.args);
          for (const shape of def.variants.values()) {
            if (shape.kind === "Tuple") {
              if (shape.types.some((t) => this.typeNeedsBudget(substituteTy(t, subst), visited))) return true;
            } else if (shape.kind === "Record") {
              for (const t of shape.fields.values()) {
                if (this.typeNeedsBudget(substituteTy(t, subst), visited)) return true;
              }
            }
          }
        }
        return false;
      }
      case "Secret":
        return this.typeNeedsBudget(ty.inner, visited);
      default:
        return false;
    }
  }

  private typeHasString(ty: Ty, visited = new Set<string>()): boolean {
    switch (ty.kind) {
      case "Text":
        return true;
      case "Opaque": {
        const key = `O:${this.tyKey(ty)}`;
        if (visited.has(key)) return false;
        visited.add(key);
        const def = this.checked.iface.opaques.get(ty.name);
        if (def?.baseType != null) {
          return this.typeHasString(substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args)), visited);
        }
        return false;
      }
      case "Struct": {
        const key = `S:${this.tyKey(ty)}`;
        if (visited.has(key)) return false;
        visited.add(key);
        const def = this.checked.iface.structs.get(ty.name);
        if (def !== undefined) {
          const subst = makeTypeSubst(def.typeParams, ty.args);
          for (const v of def.fields.values()) {
            if (this.typeHasString(substituteTy(v, subst), visited)) return true;
          }
        }
        return false;
      }
      case "Record":
        for (const v of ty.fields.values()) if (this.typeHasString(v, visited)) return true;
        return false;
      case "Tuple":
        return ty.elements.some((e) => this.typeHasString(e, visited));
      case "Array":
        return this.typeHasString(ty.element, visited);
      case "Secret":
        return this.typeHasString(ty.inner, visited);
      default:
        return false;
    }
  }

  private containsSecret(ty: Ty, visited = new Set<string>()): boolean {
    if (ty.kind === "Secret") return true;
    if (ty.kind === "Array") return this.containsSecret(ty.element, visited);
    if (ty.kind === "Tuple") return ty.elements.some((e) => this.containsSecret(e, visited));
    if (ty.kind === "Record") {
      for (const v of ty.fields.values()) if (this.containsSecret(v, visited)) return true;
      return false;
    }
    if (ty.kind === "Opaque") {
      const key = `O:${this.tyKey(ty)}`;
      if (visited.has(key)) return false;
      visited.add(key);
      const def = this.checked.iface.opaques.get(ty.name);
      if (def?.baseType != null) {
        return this.containsSecret(substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args)), visited);
      }
      return false;
    }
    if (ty.kind === "Struct") {
      const key = `S:${this.tyKey(ty)}`;
      if (visited.has(key)) return false;
      visited.add(key);
      const def = this.checked.iface.structs.get(ty.name);
      if (def !== undefined) {
        const subst = makeTypeSubst(def.typeParams, ty.args);
        for (const v of def.fields.values()) {
          if (this.containsSecret(substituteTy(v, subst), visited)) return true;
        }
      }
      return false;
    }
    if (ty.kind === "Adt") {
      const key = `A:${this.tyKey(ty)}`;
      if (visited.has(key)) return false;
      visited.add(key);
      const def = this.checked.iface.adts.get(ty.name);
      if (def !== undefined) {
        const subst = makeTypeSubst(def.typeParams, ty.args);
        for (const shape of def.variants.values()) {
          if (shape.kind === "Tuple") {
            if (shape.types.some((t) => this.containsSecret(substituteTy(t, subst), visited))) return true;
          } else if (shape.kind === "Record") {
            for (const t of shape.fields.values()) {
              if (this.containsSecret(substituteTy(t, subst), visited)) return true;
            }
          }
        }
      }
      return false;
    }
    return false;
  }

  // --------------------------------------------------------------------------
  // Ingress Decoders (Single-Read, Dense, Capped, Secret-Redacted, Compact Cold Errors)
  // --------------------------------------------------------------------------

  private emitIngressCall(
    ty: Ty,
    valJs: string,
    depthJs: string,
    budgetJs: string,
    secretExpr: string,
  ): string {
    switch (ty.kind) {
      case "Int":
        this.need("inInt");
        return `_inInt(${valJs}, -9007199254740991, 9007199254740991, "Int", ${secretExpr})`;
      case "Int32":
        this.need("inInt32");
        return `_inInt32(${valJs}, -2147483648, 2147483647, "Int32", ${secretExpr})`;
      case "WrapInt32":
        this.need("inInt32");
        return `_inInt32(${valJs}, -2147483648, 2147483647, "WrapInt32", ${secretExpr})`;
      case "BigInt":
        this.need("inBigInt");
        return `_inBigInt(${valJs}, null, null, "BigInt", ${secretExpr})`;
      case "Float64":
        this.need("inFloat");
        return `_inFloat(${valJs}, false, ${secretExpr})`;
      case "FiniteFloat":
        this.need("inFloat");
        return `_inFloat(${valJs}, true, ${secretExpr})`;
      case "Bool":
        this.need("inBool");
        return `_inBool(${valJs}, ${secretExpr})`;
      case "Text":
        this.need("inText");
        return `_inText(${valJs}, ${budgetJs}, ${secretExpr})`;
      case "Unit":
        return `(${valJs} === undefined ? undefined : _bfType("Unit", ${secretExpr}))`;
      case "Decimal53":
        this.need("inDec53");
        return `_inDec53(${valJs}, ${ty.scale}, -9007199254740991, 9007199254740991, "Decimal53(${ty.scale})", ${budgetJs}, ${secretExpr})`;
      case "DecimalBig":
        this.need("inDecBig");
        return `_inDecBig(${valJs}, ${ty.scale}, null, null, "DecimalBig(${ty.scale})", ${budgetJs}, ${secretExpr})`;
      case "Domain": {
        const def = this.checked.iface.domains.get(ty.name);
        const sym = sanitizeSym(ty.name);
        if (def !== undefined && def.decl.invariants.length > 0) {
          this.ensureDomainIngress(def);
          return `_in$Dom$${sym}(${valJs}, ${budgetJs}, ${secretExpr})`;
        }
        if (ty.base.kind === "Decimal53") {
          this.need("inDec53");
          return `_inDec53(${valJs}, ${ty.base.scale}, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(ty.name)}, ${budgetJs}, ${secretExpr})`;
        }
        if (ty.base.kind === "DecimalBig") {
          this.need("inDecBig");
          return `_inDecBig(${valJs}, ${ty.base.scale}, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(ty.name)}, ${budgetJs}, ${secretExpr})`;
        }
        if (ty.base.kind === "BigInt") {
          this.need("inBigInt");
          return `_inBigInt(${valJs}, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(ty.name)}, ${secretExpr})`;
        }
        if (ty.min >= MIN_INT32_BIG && ty.max <= MAX_INT32_BIG) {
          this.need("inInt32");
          return `_inInt32(${valJs}, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(ty.name)}, ${secretExpr})`;
        }
        this.need("inInt");
        return `_inInt(${valJs}, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(ty.name)}, ${secretExpr})`;
      }
      case "Opaque": {
        const def = this.checked.iface.opaques.get(ty.name);
        if (def !== undefined && def.baseType !== null) {
          const fnName = this.ensureOpaqueIngress(ty, def);
          return `${fnName}(${valJs}, ${depthJs}, ${budgetJs}, ${secretExpr})`;
        }
        return valJs;
      }
      case "Struct": {
        const def = this.checked.iface.structs.get(ty.name);
        if (def !== undefined) {
          const fnName = this.ensureStructIngress(ty, def);
          return `${fnName}(${valJs}, ${depthJs}, ${budgetJs}, ${secretExpr})`;
        }
        return valJs;
      }
      case "Record": {
        // B2: Anonymous Record ingress validation!
        const fnName = this.ensureRecordIngress(ty.fields);
        return `${fnName}(${valJs}, ${depthJs}, ${budgetJs}, ${secretExpr})`;
      }
      case "Adt": {
        const def = this.checked.iface.adts.get(ty.name);
        if (def !== undefined) {
          const fnName = this.ensureAdtIngress(ty, def);
          return `${fnName}(${valJs}, ${depthJs}, ${budgetJs}, ${secretExpr})`;
        }
        return valJs;
      }
      case "Array": {
        const fnName = this.ensureArrayIngress(ty.element);
        return `${fnName}(${valJs}, ${depthJs}, ${budgetJs}, ${secretExpr})`;
      }
      case "Tuple": {
        const fnName = this.ensureTupleIngress(ty.elements);
        return `${fnName}(${valJs}, ${depthJs}, ${budgetJs}, ${secretExpr})`;
      }
      case "Secret":
        // B7: Pass `"true"` directly into emitIngressCall — zero string-replace hacks!
        return this.emitIngressCall(ty.inner, valJs, depthJs, budgetJs, "true");
      case "RoundingMode":
        return `(${valJs} === "HalfEven" ? 0 : ${valJs} === "Floor" ? 1 : ${valJs} === "Ceil" ? 2 : ${valJs} === "Trunc" ? 3 : _bfEnum("RoundingMode", ${secretExpr}, ["HalfEven", "Floor", "Ceil", "Trunc"]))`;
      default:
        return valJs;
    }
  }

  /**
   * Perf P1: Compact non-budget, non-recursive top-level struct decoder (e.g. `StockRow`),
   * omitting dead `d >= 32` / `b !== null` / `secret` branches & using dot property access so
   * JSC FTL and V8 TurboFan inline the decoder directly into the export facade!
   */
  private emitFlatStructIngressCall(ty: StructTy, valJs: string): string {
    const def = this.checked.iface.structs.get(ty.name)!;
    const key = `SFlat:${this.tyKey(ty)}`;
    const fnName = `_inF$${sanitizeSym(this.tyKey(ty))}`;
    if (!this.generatedIngress.has(key)) {
      this.generatedIngress.add(key);
      const sym = sanitizeSym(def.name);
      const subst = makeTypeSubst(def.typeParams, ty.args);
      const lines: string[] = [
        `function ${fnName}(raw) {`,
        `  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return _bfType(${JSON.stringify(def.name)}, false);`,
        `  if (Object.hasOwn(raw, "__proto__")) return _bfProto(${JSON.stringify(def.name)}, false);`,
      ];
      const decVars: string[] = [];
      for (let i = 0; i < def.fieldOrder.length; i++) {
        const fName = def.fieldOrder[i]!;
        const fTy = substituteTy(def.fields.get(fName)!, subst);
        const fLit = JSON.stringify(fName);
        const rawVar = `_r${i}`;
        const decVar = `_f${i}`;
        decVars.push(decVar);
        lines.push(`  if (!Object.hasOwn(raw, ${fLit})) return _bfMiss(${fLit}, ${JSON.stringify(formatType(fTy))}, false);`);
        lines.push(`  const ${rawVar} = ${propAccess("raw", fName)};`);
        const callExpr = this.emitIngressCall(fTy, rawVar, "1", "null", "false");
        lines.push(`  const ${decVar} = ${callExpr};`);
        lines.push(`  if (${this.ingressFailGuard(fTy, decVar)}) return ${decVar}.field(${fLit});`);
      }
      lines.push(`  const _s = new _S$${sym}(${decVars.join(", ")});`);
      if (def.decl.invariants.length > 0) {
        lines.push(`  if (!_checkInv$${sym}(_s)) return _bfInv(${JSON.stringify(def.name)}, false);`);
      }
      lines.push(`  return _s;`, `}`);
      this.ingressFns.push(lines.join("\n"));
    }
    return `${fnName}(${valJs})`;
  }

  private ensureDomainIngress(def: DomainDef): void {
    const key = `Dom:${def.name}`;
    if (this.generatedIngress.has(key)) return;
    this.generatedIngress.add(key);
    const sym = sanitizeSym(def.name);
    let baseCall: string;
    if (def.base.kind === "Decimal53") {
      this.need("inDec53");
      baseCall = `_inDec53(raw, ${def.base.scale}, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(def.name)}, b, secret)`;
    } else if (def.base.kind === "DecimalBig") {
      this.need("inDecBig");
      baseCall = `_inDecBig(raw, ${def.base.scale}, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(def.name)}, b, secret)`;
    } else if (def.base.kind === "BigInt") {
      this.need("inBigInt");
      baseCall = `_inBigInt(raw, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(def.name)}, secret)`;
    } else if (def.min >= MIN_INT32_BIG && def.max <= MAX_INT32_BIG) {
      this.need("inInt32");
      baseCall = `_inInt32(raw, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(def.name)}, secret)`;
    } else {
      this.need("inInt");
      baseCall = `_inInt(raw, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(def.name)}, secret)`;
    }
    const guard =
      def.base.kind === "BigInt" || def.base.kind === "DecimalBig"
        ? `typeof v !== "bigint"`
        : `typeof v !== "number"`;
    this.ingressFns.push([
      `function _in$Dom$${sym}(raw, b, secret) {`,
      `  const v = ${baseCall};`,
      `  if (${guard}) return v;`,
      `  if (!_checkDomInv$${sym}(v)) return _bfInv(${JSON.stringify(def.name)}, secret);`,
      `  return v;`,
      `}`,
    ].join("\n"));
  }

  private ensureOpaqueIngress(ty: OpaqueTy, def: OpaqueDef): string {
    const key = `Op:${this.tyKey(ty)}`;
    const fnName = `_in$Op$${sanitizeSym(this.tyKey(ty))}`;
    if (this.generatedIngress.has(key)) return fnName;
    this.generatedIngress.add(key);
    const sym = sanitizeSym(def.name);
    const baseTy = substituteTy(def.baseType!, makeTypeSubst(def.typeParams, ty.args));
    const baseCall = this.emitIngressCall(baseTy, "raw", "d", "b", "secret");
    const guard = this.ingressFailGuard(baseTy, "v");
    const invLine =
      def.decl.invariants.length > 0
        ? `  if (!_checkOpInv$${sym}(v)) return _bfInv(${JSON.stringify(def.name)}, secret);\n`
        : "";
    this.ingressFns.push(
      `function ${fnName}(raw, d, b, secret) {\n  const v = ${baseCall};\n  if (${guard}) return v;\n${invLine}  return v;\n}`,
    );
    return fnName;
  }

  private ensureStructIngress(ty: StructTy, def: StructDef): string {
    const key = `S:${this.tyKey(ty)}`;
    const fnName = `_in$S$${sanitizeSym(this.tyKey(ty))}`;
    if (this.generatedIngress.has(key)) return fnName;
    this.generatedIngress.add(key);
    const sym = sanitizeSym(def.name);
    const subst = makeTypeSubst(def.typeParams, ty.args);
    const lines: string[] = [
      `function ${fnName}(raw, d, b, secret) {`,
      `  if (d >= 32) return _bfCap("Taut.Boundary.DepthLimitExceeded", "Maximum nesting depth (32) exceeded", ${JSON.stringify(def.name)}, secret);`,
      `  if (b !== null && ++b.nodes > 250000) return _bfCap("Taut.Boundary.NodeLimitExceeded", "Maximum node count (250000) exceeded", ${JSON.stringify(def.name)}, secret);`,
      `  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return _bfType(${JSON.stringify(def.name)}, secret);`,
      `  if (Object.hasOwn(raw, "__proto__")) return _bfProto(${JSON.stringify(def.name)}, secret);`,
    ];

    const decVars: string[] = [];
    for (let i = 0; i < def.fieldOrder.length; i++) {
      const fName = def.fieldOrder[i]!;
      const fTy = substituteTy(def.fields.get(fName)!, subst);
      const fLit = JSON.stringify(fName);
      const rawVar = `_r${i}`;
      const decVar = `_f${i}`;
      decVars.push(decVar);
      const isFieldSecret = fTy.kind === "Secret";
      const subSecret = isFieldSecret ? "true" : "secret";
      const innerTy = isFieldSecret ? fTy.inner : fTy;

      lines.push(`  if (!Object.hasOwn(raw, ${fLit})) return _bfMiss(${fLit}, ${JSON.stringify(formatType(fTy))}, ${subSecret});`);
      lines.push(`  const ${rawVar} = ${propAccess("raw", fName)};`);
      const callExpr = this.emitIngressCall(innerTy, rawVar, "d + 1", "b", subSecret);
      lines.push(`  const ${decVar} = ${callExpr};`);
      lines.push(`  if (${this.ingressFailGuard(innerTy, decVar)}) return ${decVar}.field(${fLit});`);
    }

    lines.push(`  const _s = new _S$${sym}(${decVars.join(", ")});`);
    if (def.decl.invariants.length > 0) {
      const hasSecretField = this.containsSecret(ty);
      lines.push(`  if (!_checkInv$${sym}(_s)) return _bfInv(${JSON.stringify(def.name)}, secret || ${hasSecretField});`);
    }
    lines.push(`  return _s;`, `}`);
    this.ingressFns.push(lines.join("\n"));
    return fnName;
  }

  private ensureRecordIngress(fields: ReadonlyMap<string, Ty>): string {
    const recTy: Ty = { kind: "Record", fields };
    const key = `Rec:${this.tyKey(recTy)}`;
    const fnName = `_in$Rec$${sanitizeSym(this.tyKey(recTy))}`;
    if (this.generatedIngress.has(key)) return fnName;
    this.generatedIngress.add(key);

    const fieldOrder = [...fields.keys()];
    const lines: string[] = [
      `function ${fnName}(raw, d, b, secret) {`,
      `  if (d >= 32) return _bfCap("Taut.Boundary.DepthLimitExceeded", "Maximum nesting depth (32) exceeded", "Record", secret);`,
      `  if (b !== null && ++b.nodes > 250000) return _bfCap("Taut.Boundary.NodeLimitExceeded", "Maximum node count (250000) exceeded", "Record", secret);`,
      `  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return _bfType("Record", secret);`,
      `  if (Object.hasOwn(raw, "__proto__")) return _bfProto("Record", secret);`,
    ];

    const entries: string[] = [];
    for (let i = 0; i < fieldOrder.length; i++) {
      const fName = fieldOrder[i]!;
      const fTy = fields.get(fName)!;
      const fLit = JSON.stringify(fName);
      const rawVar = `_r${i}`;
      const decVar = `_f${i}`;
      const isFieldSecret = fTy.kind === "Secret";
      const subSecret = isFieldSecret ? "true" : "secret";
      const innerTy = isFieldSecret ? fTy.inner : fTy;

      lines.push(`  if (!Object.hasOwn(raw, ${fLit})) return _bfMiss(${fLit}, ${JSON.stringify(formatType(fTy))}, ${subSecret});`);
      lines.push(`  const ${rawVar} = ${propAccess("raw", fName)};`);
      const callExpr = this.emitIngressCall(innerTy, rawVar, "d + 1", "b", subSecret);
      lines.push(`  const ${decVar} = ${callExpr};`);
      lines.push(`  if (${this.ingressFailGuard(innerTy, decVar)}) return ${decVar}.field(${fLit});`);
      entries.push(`${mangleInternalField(fName)}: ${decVar}`);
    }

    lines.push(`  return { ${entries.join(", ")} };`, `}`);
    this.ingressFns.push(lines.join("\n"));
    return fnName;
  }

  private ensureAdtIngress(ty: Extract<Ty, { kind: "Adt" }>, def: AdtDef): string {
    const key = `A:${this.tyKey(ty)}`;
    const fnName = `_in$A$${sanitizeSym(this.tyKey(ty))}`;
    if (this.generatedIngress.has(key)) return fnName;
    this.generatedIngress.add(key);
    const sym = sanitizeSym(def.name);
    const adtKey = `${def.moduleName}.${def.name}`;
    const isNullaryEnum = this.nullaryAdts.has(adtKey);
    const subst = makeTypeSubst(def.typeParams, ty.args);

    const lines: string[] = [
      `function ${fnName}(raw, d, b, secret) {`,
      `  if (d >= 32) return _bfCap("Taut.Boundary.DepthLimitExceeded", "Maximum nesting depth (32) exceeded", ${JSON.stringify(def.name)}, secret);`,
      `  if (b !== null && ++b.nodes > 250000) return _bfCap("Taut.Boundary.NodeLimitExceeded", "Maximum node count (250000) exceeded", ${JSON.stringify(def.name)}, secret);`,
    ];

    if (isNullaryEnum) {
      const variants = [...def.variants.keys()];
      lines.push(`  if (typeof raw !== "string") return _bfEnum(${JSON.stringify(def.name)}, secret, ${JSON.stringify(variants)});`);
      let idx = 0;
      for (const vName of variants) {
        lines.push(`  if (raw === ${JSON.stringify(vName)}) return ${idx++};`);
      }
      lines.push(`  return _bfEnum(${JSON.stringify(def.name)}, secret, ${JSON.stringify(variants)});`, `}`);
      this.ingressFns.push(lines.join("\n"));
      return fnName;
    }

    lines.push(
      `  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return _bfType(${JSON.stringify(def.name)}, secret);`,
      `  if (Object.hasOwn(raw, "__proto__")) return _bfProto(${JSON.stringify(def.name)}, secret);`,
      `  if (!Object.hasOwn(raw, "tag")) return _bfMiss("tag", "string", secret);`,
      `  const _tag = raw.tag;`,
    );

    const variantNames = [...def.variants.keys()];
    for (const [vName, shape] of def.variants) {
      const vSym = sanitizeSym(vName);
      lines.push(`  if (_tag === ${JSON.stringify(vName)}) {`);
      if (shape.kind === "Nullary") {
        lines.push(`    return _V$${sym}$${vSym};`);
      } else if (shape.kind === "Tuple") {
        if (shape.types.length === 1) {
          const elemTy = substituteTy(shape.types[0]!, subst);
          const isSec = elemTy.kind === "Secret";
          const subSecret = isSec ? "true" : "secret";
          const innerTy = isSec ? elemTy.inner : elemTy;
          lines.push(`    if (!Object.hasOwn(raw, "value")) return _bfMiss("value", ${JSON.stringify(formatType(elemTy))}, ${subSecret});`);
          lines.push(`    const _r0 = raw.value;`);
          lines.push(`    const _v0 = ${this.emitIngressCall(innerTy, "_r0", "d + 1", "b", subSecret)};`);
          lines.push(`    if (${this.ingressFailGuard(innerTy, "_v0")}) return _v0.field("value");`);
          lines.push(`    return new _V$${sym}$${vSym}(_v0);`);
        } else {
          lines.push(`    if (!Object.hasOwn(raw, "values")) return _bfMiss("values", "tuple", secret);`);
          lines.push(`    const _vals = raw.values;`);
          lines.push(`    if (!Array.isArray(_vals) || _vals.length !== ${shape.types.length}) return _bfType("tuple", secret).field("values");`);
          const vs: string[] = [];
          for (let i = 0; i < shape.types.length; i++) {
            const elemTy = substituteTy(shape.types[i]!, subst);
            const isSec = elemTy.kind === "Secret";
            const subSecret = isSec ? "true" : "secret";
            const innerTy = isSec ? elemTy.inner : elemTy;
            vs.push(`_v${i}`);
            lines.push(`    if (!Object.hasOwn(_vals, ${i})) return _bfSparse(${i}, ${JSON.stringify(formatType(elemTy))}, ${subSecret}).field("values");`);
            lines.push(`    const _r${i} = _vals[${i}];`);
            lines.push(`    const _v${i} = ${this.emitIngressCall(innerTy, `_r${i}`, "d + 1", "b", subSecret)};`);
            lines.push(`    if (${this.ingressFailGuard(innerTy, `_v${i}`)}) return _v${i}.idx(${i}).field("values");`);
          }
          lines.push(`    return new _V$${sym}$${vSym}(${vs.join(", ")});`);
        }
      } else {
        const decVars: string[] = [];
        let i = 0;
        for (const [fName, rawFTy] of shape.fields) {
          // B2 & B7: Substitute generic ADT type args AND check `fTy.kind === "Secret"` on every variant field!
          const fTy = substituteTy(rawFTy, subst);
          const isSec = fTy.kind === "Secret";
          const subSecret = isSec ? "true" : "secret";
          const innerTy = isSec ? fTy.inner : fTy;
          const fLit = JSON.stringify(fName);
          decVars.push(`_f${i}`);
          lines.push(`    if (!Object.hasOwn(raw, ${fLit})) return _bfMiss(${fLit}, ${JSON.stringify(formatType(fTy))}, ${subSecret});`);
          lines.push(`    const _r${i} = ${propAccess("raw", fName)};`);
          lines.push(`    const _f${i} = ${this.emitIngressCall(innerTy, `_r${i}`, "d + 1", "b", subSecret)};`);
          lines.push(`    if (${this.ingressFailGuard(innerTy, `_f${i}`)}) return _f${i}.field(${fLit});`);
          i++;
        }
        lines.push(`    return new _V$${sym}$${vSym}(${decVars.join(", ")});`);
      }
      lines.push(`  }`);
    }

    lines.push(`  return _bfEnum(${JSON.stringify(def.name)}, secret, ${JSON.stringify(variantNames)}).field("tag");`, `}`);
    this.ingressFns.push(lines.join("\n"));
    return fnName;
  }

  private ensureArrayIngress(elemTy: Ty): string {
    const key = `Arr:${this.tyKey(elemTy)}`;
    const fnName = `_in$Arr$${sanitizeSym(this.tyKey(elemTy))}`;
    if (this.generatedIngress.has(key)) return fnName;
    this.generatedIngress.add(key);

    const isSec = elemTy.kind === "Secret";
    const subSecret = isSec ? "true" : "secret";
    const innerTy = isSec ? elemTy.inner : elemTy;
    const elemCall = this.emitIngressCall(innerTy, "_el", "d + 1", "b", subSecret);
    const guard = this.ingressFailGuard(innerTy, "_dec");

    this.ingressFns.push([
      `function ${fnName}(raw, d, b, secret) {`,
      `  if (d >= 32) return _bfCap("Taut.Boundary.DepthLimitExceeded", "Maximum nesting depth (32) exceeded", "Array", secret);`,
      `  if (b !== null && ++b.nodes > 250000) return _bfCap("Taut.Boundary.NodeLimitExceeded", "Maximum node count (250000) exceeded", "Array", secret);`,
      `  if (!Array.isArray(raw)) return _bfType("Array", secret);`,
      `  const _len = raw.length;`,
      `  if (_len > 1000000) return _bfCap("Taut.Boundary.ArrayLimitExceeded", "Array length exceeds 1000000 limit", "Array", secret);`,
      `  const _out = [];`,
      `  for (let _i = 0; _i < _len; _i++) {`,
      `    if (!Object.hasOwn(raw, _i)) return _bfSparse(_i, ${JSON.stringify(formatType(elemTy))}, ${subSecret});`,
      `    const _el = raw[_i];`,
      `    const _dec = ${elemCall};`,
      `    if (${guard}) return _dec.idx(_i);`,
      `    _out.push(_dec);`,
      `  }`,
      `  return _out;`,
      `}`,
    ].join("\n"));
    return fnName;
  }

  private ensureTupleIngress(elems: readonly Ty[]): string {
    const key = `Tup:${elems.map((e) => this.tyKey(e)).join("_")}`;
    const fnName = `_in$Tup$${sanitizeSym(key)}`;
    if (this.generatedIngress.has(key)) return fnName;
    this.generatedIngress.add(key);

    const lines: string[] = [
      `function ${fnName}(raw, d, b, secret) {`,
      `  if (d >= 32) return _bfCap("Taut.Boundary.DepthLimitExceeded", "Maximum nesting depth (32) exceeded", "Tuple", secret);`,
      `  if (b !== null && ++b.nodes > 250000) return _bfCap("Taut.Boundary.NodeLimitExceeded", "Maximum node count (250000) exceeded", "Tuple", secret);`,
      `  if (!Array.isArray(raw) || raw.length !== ${elems.length}) return _bfType("Tuple", secret);`,
    ];
    const vars: string[] = [];
    for (let i = 0; i < elems.length; i++) {
      const eTy = elems[i]!;
      const isSec = eTy.kind === "Secret";
      const subSecret = isSec ? "true" : "secret";
      const innerTy = isSec ? eTy.inner : eTy;
      vars.push(`_e${i}`);
      lines.push(`  if (!Object.hasOwn(raw, ${i})) return _bfSparse(${i}, ${JSON.stringify(formatType(eTy))}, ${subSecret});`);
      lines.push(`  const _r${i} = raw[${i}];`);
      lines.push(`  const _e${i} = ${this.emitIngressCall(innerTy, `_r${i}`, "d + 1", "b", subSecret)};`);
      lines.push(`  if (${this.ingressFailGuard(innerTy, `_e${i}`)}) return _e${i}.idx(${i});`);
    }
    lines.push(`  return [${vars.join(", ")}];`, `}`);
    this.ingressFns.push(lines.join("\n"));
    return fnName;
  }

  // --------------------------------------------------------------------------
  // Copy-on-Egress (Deep-Frozen Detached Output + Generic & Record Support)
  // --------------------------------------------------------------------------

  private emitEgressCall(ty: Ty, valJs: string): string {
    switch (ty.kind) {
      case "Int":
      case "Int32":
      case "WrapInt32":
      case "BigInt":
      case "Float64":
      case "FiniteFloat":
      case "Bool":
      case "Text":
      case "Unit":
        return valJs;
      case "Decimal53":
        this.need("fmtDec53");
        return `_fmtDec53(${valJs}, ${ty.scale})`;
      case "DecimalBig":
        this.need("fmtDecBig");
        return `_fmtDecBig(${valJs}, ${ty.scale})`;
      case "Domain":
        if (ty.base.kind === "Decimal53") {
          this.need("fmtDec53");
          return `_fmtDec53(${valJs}, ${ty.base.scale})`;
        }
        if (ty.base.kind === "DecimalBig") {
          this.need("fmtDecBig");
          return `_fmtDecBig(${valJs}, ${ty.base.scale})`;
        }
        return valJs;
      case "Opaque": {
        const def = this.checked.iface.opaques.get(ty.name);
        if (def?.baseType !== null && def?.baseType !== undefined) {
          const sub = substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args));
          return this.emitEgressCall(sub, valJs);
        }
        return valJs;
      }
      case "Secret":
        return `"[REDACTED]"`;
      case "Struct": {
        const def = this.checked.iface.structs.get(ty.name);
        if (def !== undefined) {
          const fnName = this.ensureStructEgress(ty, def);
          return `${fnName}(${valJs})`;
        }
        return valJs;
      }
      case "Record": {
        const fnName = this.ensureRecordEgress(ty.fields);
        return `${fnName}(${valJs})`;
      }
      case "Adt": {
        const def = this.checked.iface.adts.get(ty.name);
        if (def !== undefined) {
          const fnName = this.ensureAdtEgress(ty, def);
          return `${fnName}(${valJs})`;
        }
        return valJs;
      }
      case "Tuple": {
        const fnName = this.ensureTupleEgress(ty.elements);
        return `${fnName}(${valJs})`;
      }
      case "Array": {
        const fnName = this.ensureArrayEgress(ty.element);
        return `${fnName}(${valJs})`;
      }
      case "RoundingMode":
        return `(${valJs} === 0 ? "HalfEven" : ${valJs} === 1 ? "Floor" : ${valJs} === 2 ? "Ceil" : "Trunc")`;
      default:
        return valJs;
    }
  }

  private ensureStructEgress(ty: StructTy, def: StructDef): string {
    const key = `S:${this.tyKey(ty)}`;
    const sym = sanitizeSym(this.tyKey(ty));
    const fnName = `_out$S$${sym}`;
    if (this.generatedEgress.has(key)) return fnName;
    this.generatedEgress.add(key);

    const subst = makeTypeSubst(def.typeParams, ty.args);
    const hasThenField = def.fieldOrder.includes("then");
    const params = def.fieldOrder.map((_, i) => `_f${i}`);
    const assigns = def.fieldOrder.map((f, i) => {
      if (f === "__proto__") {
        return `    Object.defineProperty(this, "__proto__", { value: _f${i}, enumerable: true, writable: false, configurable: false });`;
      }
      return `    ${propAccess("this", f)} = _f${i};`;
    });

    const args = def.fieldOrder.map((f) => {
      const fTy = substituteTy(def.fields.get(f)!, subst);
      return this.emitEgressCall(fTy, propAccess("s", mangleInternalField(f)));
    });

    const lines: string[] = [
      `class _Out$${sym} {`,
      `  constructor(${params.join(", ")}) {`,
      ...assigns,
      `  }`,
      `}`,
    ];
    if (!hasThenField) {
      lines.push(
        `Object.defineProperty(_Out$${sym}.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
      );
    }
    lines.push(
      `function ${fnName}(s) {`,
      `  return Object.freeze(new _Out$${sym}(${args.join(", ")}));`,
      `}`,
    );
    this.egressFns.push(lines.join("\n"));
    return fnName;
  }

  private ensureRecordEgress(fields: ReadonlyMap<string, Ty>): string {
    const recTy: Ty = { kind: "Record", fields };
    const key = `Rec:${this.tyKey(recTy)}`;
    const sym = sanitizeSym(this.tyKey(recTy));
    const fnName = `_out$Rec$${sym}`;
    if (this.generatedEgress.has(key)) return fnName;
    this.generatedEgress.add(key);

    const fieldOrder = [...fields.keys()];
    const hasThenField = fieldOrder.includes("then");
    const params = fieldOrder.map((_, i) => `_f${i}`);
    const assigns = fieldOrder.map((f, i) => {
      if (f === "__proto__") {
        return `    Object.defineProperty(this, "__proto__", { value: _f${i}, enumerable: true, writable: false, configurable: false });`;
      }
      return `    ${propAccess("this", f)} = _f${i};`;
    });
    const args = fieldOrder.map((f) =>
      this.emitEgressCall(fields.get(f)!, propAccess("r", mangleInternalField(f))),
    );

    const lines: string[] = [
      `class _OutRec$${sym} {`,
      `  constructor(${params.join(", ")}) {`,
      ...assigns,
      `  }`,
      `}`,
    ];
    if (!hasThenField) {
      lines.push(
        `Object.defineProperty(_OutRec$${sym}.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
      );
    }
    lines.push(
      `function ${fnName}(r) {`,
      `  return Object.freeze(new _OutRec$${sym}(${args.join(", ")}));`,
      `}`,
    );
    this.egressFns.push(lines.join("\n"));
    return fnName;
  }

  private ensureAdtEgress(ty: Extract<Ty, { kind: "Adt" }>, def: AdtDef): string {
    const key = `A:${this.tyKey(ty)}`;
    const sym = sanitizeSym(this.tyKey(ty));
    const fnName = `_out$A$${sym}`;
    if (this.generatedEgress.has(key)) return fnName;
    this.generatedEgress.add(key);
    const adtKey = `${def.moduleName}.${def.name}`;

    if (this.nullaryAdts.has(adtKey)) {
      const names = [...def.variants.keys()];
      this.egressFns.push(
        `const _Out$Names$${sym} = ${JSON.stringify(names)};\nfunction ${fnName}(v) { return _Out$Names$${sym}[v]; }`,
      );
      return fnName;
    }

    const subst = makeTypeSubst(def.typeParams, ty.args);
    const lines: string[] = [`function ${fnName}(v) {`];
    let idx = 0;
    for (const [vName, shape] of def.variants) {
      lines.push(`  if (v._tag === ${idx}) {`);
      if (shape.kind === "Nullary") {
        this.need("adtTagObjs");
        lines.push(`    return Object.freeze(new _TagObj(${JSON.stringify(vName)}));`);
      } else if (shape.kind === "Tuple") {
        this.need("adtTagObjs");
        if (shape.types.length === 1) {
          const e0 = this.emitEgressCall(substituteTy(shape.types[0]!, subst), "v._0");
          lines.push(`    return Object.freeze(new _TagValObj(${JSON.stringify(vName)}, ${e0}));`);
        } else {
          const es = shape.types.map((t, i) => this.emitEgressCall(substituteTy(t, subst), `v._${i}`));
          lines.push(`    return Object.freeze(new _TagValsObj(${JSON.stringify(vName)}, Object.freeze([${es.join(", ")}])));`);
        }
      } else {
        const clsName = `_Out$A$${sym}$${sanitizeSym(vName)}`;
        const fNames = [...shape.fields.keys()];
        const ps = fNames.map((_, i) => `_f${i}`);
        const assigns = fNames.map((f, i) => `    ${propAccess("this", f)} = _f${i};`);
        const args = fNames.map((f) =>
          this.emitEgressCall(
            substituteTy(shape.fields.get(f)!, subst),
            propAccess("v", mangleInternalField(f)),
          ),
        );
        this.egressFns.push([
          `class ${clsName} {`,
          `  constructor(${ps.join(", ")}) {`,
          `    this.tag = ${JSON.stringify(vName)};`,
          ...assigns,
          `  }`,
          `}`,
          ...(fNames.includes("then")
            ? []
            : [`Object.defineProperty(${clsName}.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`]),
        ].join("\n"));
        lines.push(`    return Object.freeze(new ${clsName}(${args.join(", ")}));`);
      }
      lines.push(`  }`);
      idx++;
    }
    lines.push(`}`);
    this.egressFns.push(lines.join("\n"));
    return fnName;
  }

  private ensureTupleEgress(elems: readonly Ty[]): string {
    const key = `Tup:${elems.map((e) => this.tyKey(e)).join("_")}`;
    const fnName = `_out$Tup$${sanitizeSym(key)}`;
    if (this.generatedEgress.has(key)) return fnName;
    this.generatedEgress.add(key);

    const items = elems.map((t, i) => this.emitEgressCall(t, `t[${i}]`));
    this.egressFns.push(`function ${fnName}(t) {\n  return Object.freeze([${items.join(", ")}]);\n}`);
    return fnName;
  }

  private ensureArrayEgress(elemTy: Ty): string {
    const key = `Arr:${this.tyKey(elemTy)}`;
    const fnName = `_out$Arr$${sanitizeSym(key)}`;
    if (this.generatedEgress.has(key)) return fnName;
    this.generatedEgress.add(key);

    const itemOut = this.emitEgressCall(elemTy, "arr[_i]");
    this.egressFns.push([
      `function ${fnName}(arr) {`,
      `  const _out = [];`,
      `  for (let _i = 0, _len = arr.length; _i < _len; _i++) {`,
      `    _out.push(${itemOut});`,
      `  }`,
      `  return Object.freeze(_out);`,
      `}`,
    ].join("\n"));
    return fnName;
  }

  private emitErrorEgressExpr(fails: readonly ErrorTy[], errVar: string): string {
    for (const f of fails) {
      const def = this.checked.iface.errors.get(f.name);
      if (def !== undefined) this.ensureErrorEgress(def);
    }
    if (fails.length === 1) {
      return `_out$Err$${sanitizeSym(fails[0]!.name)}(${errVar})`;
    }
    let expr = `Object.freeze(new _ErrObj("Taut.UnknownError", "Unknown error", _EMPTY_DETAILS, undefined))`;
    for (let i = fails.length - 1; i >= 0; i--) {
      const sym = sanitizeSym(fails[i]!.name);
      expr = `(${errVar} instanceof _Err$${sym} ? _out$Err$${sym}(${errVar}) : ${expr})`;
    }
    return expr;
  }

  private ensureErrorEgress(def: ErrorDef): void {
    const key = `Err:${def.name}`;
    if (this.generatedEgress.has(key)) return;
    this.generatedEgress.add(key);
    const sym = sanitizeSym(def.name);
    const qualPrefix = `${def.moduleName}.${def.name}`;

    const lines: string[] = [`function _out$Err$${sym}(e) {`];
    let idx = 0;
    for (const [vName, shape] of def.variants) {
      const kindStr = `${qualPrefix}.${vName}`;
      const vSym = sanitizeSym(vName);
      if (shape.kind === "Nullary") {
        this.egressFns.push(
          `const _Out$ErrObj$${sym}$${vSym} = Object.freeze(new _ErrObj(${JSON.stringify(kindStr)}, ${JSON.stringify(kindStr)}, _EMPTY_DETAILS, undefined));`,
        );
        lines.push(`  if (e._tag === ${idx}) return _Out$ErrObj$${sym}$${vSym};`);
      } else if (shape.kind === "Tuple") {
        const es = shape.types.map((t, i) => this.emitEgressCall(t, `e._${i}`));
        lines.push(
          `  if (e._tag === ${idx}) return Object.freeze(new _ErrObj(${JSON.stringify(kindStr)}, ${JSON.stringify(kindStr)}, Object.freeze([${es.join(", ")}]), undefined));`,
        );
      } else {
        const dCls = `_Out$ErrDet$${sym}$${vSym}`;
        const fNames = [...shape.fields.keys()];
        const ps = fNames.map((_, i) => `_f${i}`);
        const assigns = fNames.map((f, i) => `    ${propAccess("this", f)} = _f${i};`);
        const args = fNames.map((f) =>
          this.emitEgressCall(shape.fields.get(f)!, propAccess("e", mangleInternalField(f))),
        );
        this.egressFns.push([
          `class ${dCls} {`,
          `  constructor(${ps.join(", ")}) {`,
          ...assigns,
          `  }`,
          `}`,
          ...(fNames.includes("then")
            ? []
            : [`Object.defineProperty(${dCls}.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`]),
        ].join("\n"));
        lines.push(
          `  if (e._tag === ${idx}) return Object.freeze(new _ErrObj(${JSON.stringify(kindStr)}, ${JSON.stringify(kindStr)}, Object.freeze(new ${dCls}(${args.join(", ")})), undefined));`,
        );
      }
      idx++;
    }
    lines.push(`  return Object.freeze(new _ErrObj(${JSON.stringify(`${qualPrefix}.Unknown`)}, "Unknown error", _EMPTY_DETAILS, undefined));`, `}`);
    this.egressFns.push(lines.join("\n"));
  }

  // --------------------------------------------------------------------------
  // Pay-As-You-Go Runtime Helpers
  // --------------------------------------------------------------------------

  private emitRuntimeHelpers(): string {
    const out: string[] = [];
    const has = (h: RuntimeHelper) => this.helpers.has(h);

    const anyTrap =
      has("trapOverflow") ||
      has("trapDivByZero") ||
      has("trapBound") ||
      has("trapInvariant") ||
      has("trapIndex") ||
      has("trapUnreachable");

    if (anyTrap) {
      out.push([
        `class _TautTrap extends Error {`,
        `  constructor(kind, message) {`,
        `    super(message);`,
        `    this.name = "TautTrap";`,
        `    this.kind = kind;`,
        `  }`,
        `}`,
      ].join("\n"));
    }
    if (has("trapOverflow")) out.push(`function _trapOverflow(msg) { throw new _TautTrap("Overflow", msg); }`);
    if (has("trapDivByZero")) out.push(`function _trapDivByZero(msg) { throw new _TautTrap("DivByZero", msg); }`);
    if (has("trapBound")) out.push(`function _trapBound(msg) { throw new _TautTrap("DomainBoundViolation", msg); }`);
    if (has("trapInvariant")) out.push(`function _trapInvariant(msg) { throw new _TautTrap("InvariantViolation", msg); }`);
    if (has("trapIndex")) out.push(`function _trapIndex(msg) { throw new _TautTrap("IndexOutOfBounds", msg); }`);
    if (has("trapUnreachable")) out.push(`function _trapUnreachable() { throw new _TautTrap("Unreachable", "Reached unreachable branch"); }`);

    if (has("contractWD")) out.push(`const _WD = {};`);
    if (has("cIntDiv")) out.push(`function _cIntDiv(a, b) { if (b === 0) throw _WD; const r = a % b; return ((a - r) / b) + 0; }`);
    if (has("cIntRem")) out.push(`function _cIntRem(a, b) { if (b === 0) throw _WD; return (a % b) + 0; }`);
    if (has("cW32Div")) out.push(`function _cW32Div(a, b) { const x = a | 0, y = b | 0; if (y === 0) throw _WD; if (x === -2147483648 && y === -1) return -2147483648; return ((x - (x % y)) / y) | 0; }`);
    if (has("cW32Rem")) out.push(`function _cW32Rem(a, b) { const x = a | 0, y = b | 0; if (y === 0) throw _WD; if (x === -2147483648 && y === -1) return 0; return (x % y) | 0; }`);
    if (has("cBigDiv")) out.push(`function _cBigDiv(a, b) { if (b === 0n) throw _WD; return a / b; }`);
    if (has("cBigRem")) out.push(`function _cBigRem(a, b) { if (b === 0n) throw _WD; return a % b; }`);

    if (has("failSentinel")) {
      out.push([
        `class _Fail {`,
        `  constructor(error) { this.error = error; }`,
        `}`,
        `Object.defineProperty(_Fail.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
      ].join("\n"));
    }

    if (has("outOkErr")) {
      out.push([
        `class _Ok {`,
        `  constructor(value) { this.ok = true; this.value = value; }`,
        `}`,
        `Object.defineProperty(_Ok.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
        `class _Err {`,
        `  constructor(error) { this.ok = false; this.error = error; }`,
        `}`,
        `Object.defineProperty(_Err.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
        `class _ErrObj {`,
        `  constructor(kind, message, details, suggestions) {`,
        `    this.kind = kind;`,
        `    this.message = message;`,
        `    this.details = details;`,
        `    if (suggestions !== undefined) this.suggestions = suggestions;`,
        `  }`,
        `}`,
        `Object.defineProperty(_ErrObj.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
        `class _EmptyDet {}`,
        `Object.defineProperty(_EmptyDet.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
        `const _EMPTY_DETAILS = Object.freeze(new _EmptyDet());`,
      ].join("\n"));
    }

    if (has("adtTagObjs")) {
      out.push([
        `class _TagObj {`,
        `  constructor(tag) { this.tag = tag; }`,
        `}`,
        `Object.defineProperty(_TagObj.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
        `class _TagValObj {`,
        `  constructor(tag, value) { this.tag = tag; this.value = value; }`,
        `}`,
        `Object.defineProperty(_TagValObj.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
        `class _TagValsObj {`,
        `  constructor(tag, values) { this.tag = tag; this.values = values; }`,
        `}`,
        `Object.defineProperty(_TagValsObj.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
      ].join("\n"));
    }

    if (has("i53Add")) out.push(`function _i53Add(a, b) { const r = a + b; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapOverflow("Int add overflow"); return r + 0; }`);
    if (has("i53Sub")) out.push(`function _i53Sub(a, b) { const r = a - b; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapOverflow("Int sub overflow"); return r + 0; }`);
    if (has("i53Mul")) out.push(`function _i53Mul(a, b) { const r = a * b; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapOverflow("Int mul overflow"); return r + 0; }`);
    if (has("i53Neg")) out.push(`function _i53Neg(a) { const r = -a; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapOverflow("Int neg overflow"); return r + 0; }`);
    if (has("i53Div")) out.push(`function _i53Div(a, b) { if (b === 0) _trapDivByZero("Int div by zero"); const r = a % b; return ((a - r) / b) + 0; }`);
    if (has("i53Rem")) out.push(`function _i53Rem(a, b) { if (b === 0) _trapDivByZero("Int rem by zero"); return (a % b) + 0; }`);
    if (has("i53DivEuclid")) out.push(`function _i53DivEuclid(a, b) { if (b === 0) _trapDivByZero("Int div_euclid by zero"); const r = a % b; let q = (a - r) / b; if (r < 0) q = b > 0 ? q - 1 : q + 1; return q + 0; }`);
    if (has("i53RemEuclid")) out.push(`function _i53RemEuclid(a, b) { if (b === 0) _trapDivByZero("Int rem_euclid by zero"); let r = a % b; if (r < 0) r += b > 0 ? b : -b; return r + 0; }`);
    if (has("i32Add")) out.push(`function _i32Add(a, b) { const r = a + b; if (!(r >= -2147483648 && r <= 2147483647)) _trapOverflow("Int32 add overflow"); return r + 0; }`);
    if (has("i32Sub")) out.push(`function _i32Sub(a, b) { const r = a - b; if (!(r >= -2147483648 && r <= 2147483647)) _trapOverflow("Int32 sub overflow"); return r + 0; }`);
    if (has("i32Mul")) out.push(`function _i32Mul(a, b) { const r = a * b; if (!(r >= -2147483648 && r <= 2147483647)) _trapOverflow("Int32 mul overflow"); return r + 0; }`);
    if (has("i32Neg")) out.push(`function _i32Neg(a) { if (a === -2147483648) _trapOverflow("-Int32.MIN overflow"); return (-a) + 0; }`);
    if (has("i32Div")) out.push(`function _i32Div(a, b) { if (b === 0) _trapDivByZero("Int32 div by zero"); if (a === -2147483648 && b === -1) _trapOverflow("Int32.MIN / -1 overflow"); const r = a % b; return ((a - r) / b) + 0; }`);
    if (has("i32Rem")) out.push(`function _i32Rem(a, b) { if (b === 0) _trapDivByZero("Int32 rem by zero"); if (a === -2147483648 && b === -1) return 0; return (a % b) + 0; }`);
    if (has("w32Div")) out.push(`function _w32Div(a, b) { const x = a | 0, y = b | 0; if (y === 0) _trapDivByZero("WrapInt32 div by zero"); if (x === -2147483648 && y === -1) return -2147483648; return ((x - (x % y)) / y) | 0; }`);
    if (has("w32Rem")) out.push(`function _w32Rem(a, b) { const x = a | 0, y = b | 0; if (y === 0) _trapDivByZero("WrapInt32 rem by zero"); if (x === -2147483648 && y === -1) return 0; return (x % y) | 0; }`);
    if (has("bigDiv")) out.push(`function _bigDiv(a, b) { if (b === 0n) _trapDivByZero("BigInt div by zero"); return a / b; }`);
    if (has("bigRem")) out.push(`function _bigRem(a, b) { if (b === 0n) _trapDivByZero("BigInt rem by zero"); return a % b; }`);

    if (has("d53Add")) out.push(`function _d53Add(a, b) { const r = a + b; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapOverflow("Decimal53 add overflow"); return r + 0; }`);
    if (has("d53Sub")) out.push(`function _d53Sub(a, b) { const r = a - b; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapOverflow("Decimal53 sub overflow"); return r + 0; }`);
    if (has("d53Neg")) out.push(`function _d53Neg(a) { const r = -a; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapOverflow("Decimal53 neg overflow"); return r + 0; }`);
    if (has("d53MulInt")) out.push(`function _d53MulInt(a, n) { const r = a * n; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapOverflow("Decimal53 mul_int overflow"); return r + 0; }`);
    if (has("pow10")) {
      out.push([
        `const _POW10 = [1, 10, 100, 1000, 10000, 100000, 1000000, 10000000, 100000000, 1000000000, 10000000000, 100000000000, 1000000000000, 10000000000000, 100000000000000, 1000000000000000];`,
        `function _pow10Big(k) { return 10n ** BigInt(k); }`,
      ].join("\n"));
    }
    if (has("roundSafeDiv")) {
      out.push([
        `function _roundSafeDiv(n, d, mode) {`,
        `  if (d === 0) _trapDivByZero("Decimal division by zero");`,
        `  if (d < 0) { n = -n; d = -d; }`,
        `  const r = n % d;`,
        `  const q = (n - r) / d;`,
        `  if (r === 0) return q + 0;`,
        `  if (mode === 3) return q + 0;`,
        `  if (mode === 1) return (r < 0 ? q - 1 : q) + 0;`,
        `  if (mode === 2) return (r > 0 ? q + 1 : q) + 0;`,
        `  const absR = r < 0 ? -r : r;`,
        `  const other = d - absR;`,
        `  if (absR < other) return q + 0;`,
        `  if (absR > other) return (r > 0 ? q + 1 : q - 1) + 0;`,
        `  return (q % 2 === 0 ? q : (r > 0 ? q + 1 : q - 1)) + 0;`,
        `}`,
      ].join("\n"));
    }
    if (has("roundBigDiv")) {
      out.push([
        `function _roundBigDiv(n, d, mode) {`,
        `  if (d === 0n) _trapDivByZero("Decimal division by zero");`,
        `  if (d < 0n) { n = -n; d = -d; }`,
        `  const q = n / d;`,
        `  const r = n % d;`,
        `  if (r === 0n) return q;`,
        `  if (mode === 3) return q;`,
        `  if (mode === 1) return r < 0n ? q - 1n : q;`,
        `  if (mode === 2) return r > 0n ? q + 1n : q;`,
        `  const absR = r < 0n ? -r : r;`,
        `  const other = d - absR;`,
        `  if (absR < other) return q;`,
        `  if (absR > other) return r > 0n ? q + 1n : q - 1n;`,
        `  return q % 2n === 0n ? q : (r > 0n ? q + 1n : q - 1n);`,
        `}`,
      ].join("\n"));
    }
    if (has("d53FromBig")) {
      out.push(`function _d53FromBig(b) { if (b < -9007199254740991n || b > 9007199254740991n) _trapOverflow("Decimal53 overflow"); return Number(b) + 0; }`);
    }
    if (has("d53MulHalfEven")) {
      out.push([
        `function _d53MulHalfEven(a, b, den, denBig) {`,
        `  const p = a * b;`,
        `  if (p >= -9007199254740991 && p <= 9007199254740991) {`,
        `    const r = p % den;`,
        `    const q = (p - r) / den;`,
        `    if (r === 0) return q + 0;`,
        `    const absR = r < 0 ? -r : r;`,
        `    const other = den - absR;`,
        `    if (absR < other) return q + 0;`,
        `    if (absR > other) return (r > 0 ? q + 1 : q - 1) + 0;`,
        `    return (q % 2 === 0 ? q : (r > 0 ? q + 1 : q - 1)) + 0;`,
        `  }`,
        `  const n = BigInt(a) * BigInt(b);`,
        `  const q = n / denBig;`,
        `  const r = n % denBig;`,
        `  if (r === 0n) return _d53FromBig(q);`,
        `  const absR = r < 0n ? -r : r;`,
        `  const other = denBig - absR;`,
        `  if (absR < other) return _d53FromBig(q);`,
        `  if (absR > other) return _d53FromBig(r > 0n ? q + 1n : q - 1n);`,
        `  return _d53FromBig(q % 2n === 0n ? q : (r > 0n ? q + 1n : q - 1n));`,
        `}`,
      ].join("\n"));
    }
    if (has("d53Mul")) {
      out.push([
        `function _d53Mul(a, sA, b, sB, sOut, mode) {`,
        `  const shift = sA + sB - sOut;`,
        `  if (shift === 0) {`,
        `    const r = a * b;`,
        `    if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapOverflow("Decimal53 mul overflow");`,
        `    return r + 0;`,
        `  }`,
        `  if (shift > 0) {`,
        `    const p = a * b;`,
        `    if (p >= -9007199254740991 && p <= 9007199254740991 && shift <= 15) {`,
        `      return _roundSafeDiv(p, _POW10[shift], mode);`,
        `    }`,
        `    return _d53FromBig(_roundBigDiv(BigInt(a) * BigInt(b), _pow10Big(shift), mode));`,
        `  }`,
        `  const k = -shift;`,
        `  const p = a * b;`,
        `  if (p >= -9007199254740991 && p <= 9007199254740991 && k <= 15) {`,
        `    const sc = p * _POW10[k];`,
        `    if (sc >= -9007199254740991 && sc <= 9007199254740991) return sc + 0;`,
        `  }`,
        `  return _d53FromBig(BigInt(a) * BigInt(b) * _pow10Big(k));`,
        `}`,
      ].join("\n"));
    }
    if (has("d53Div")) {
      out.push([
        `function _d53Div(a, sA, b, sB, sOut, mode) {`,
        `  if (b === 0) _trapDivByZero("Decimal53 division by zero");`,
        `  const k = sOut + sB - sA;`,
        `  if (k === 0) return _roundSafeDiv(a, b, mode);`,
        `  if (k > 0) {`,
        `    if (k <= 15) {`,
        `      const num = a * _POW10[k];`,
        `      if (num >= -9007199254740991 && num <= 9007199254740991) return _roundSafeDiv(num, b, mode);`,
        `    }`,
        `    return _d53FromBig(_roundBigDiv(BigInt(a) * _pow10Big(k), BigInt(b), mode));`,
        `  }`,
        `  const nk = -k;`,
        `  if (nk <= 15) {`,
        `    const den = b * _POW10[nk];`,
        `    if (den >= -9007199254740991 && den <= 9007199254740991) return _roundSafeDiv(a, den, mode);`,
        `  }`,
        `  return _d53FromBig(_roundBigDiv(BigInt(a), BigInt(b) * _pow10Big(nk), mode));`,
        `}`,
      ].join("\n"));
    }
    if (has("dBigMul")) {
      out.push([
        `function _dBigMul(a, sA, b, sB, sOut, mode) {`,
        `  const shift = sA + sB - sOut;`,
        `  if (shift === 0) return a * b;`,
        `  if (shift > 0) return _roundBigDiv(a * b, _pow10Big(shift), mode);`,
        `  return a * b * _pow10Big(-shift);`,
        `}`,
      ].join("\n"));
    }
    if (has("dBigDiv")) {
      out.push([
        `function _dBigDiv(a, sA, b, sB, sOut, mode) {`,
        `  if (b === 0n) _trapDivByZero("DecimalBig division by zero");`,
        `  const k = sOut + sB - sA;`,
        `  if (k === 0) return _roundBigDiv(a, b, mode);`,
        `  if (k > 0) return _roundBigDiv(a * _pow10Big(k), b, mode);`,
        `  return _roundBigDiv(a, b * _pow10Big(-k), mode);`,
        `}`,
      ].join("\n"));
    }
    if (has("finiteFloat")) out.push(`function _finiteFloat(x) { if (!Number.isFinite(x)) _trapOverflow("Non-finite float"); return x === 0 ? 0 : x; }`);
    if (has("float64TotalCmp")) {
      out.push([
        `const _f64Buf = new ArrayBuffer(8);`,
        `const _f64F = new Float64Array(_f64Buf);`,
        `const _f64U = new BigUint64Array(_f64Buf);`,
        `function _f64Key(x) { _f64F[0] = Number.isNaN(x) ? NaN : x; const b = _f64U[0]; return (b >> 63n) === 0n ? (b ^ 0x8000000000000000n) : ~b; }`,
        `function _float64TotalCmp(a, b) { const ka = _f64Key(a), kb = _f64Key(b); return ka < kb ? -1 : ka > kb ? 1 : 0; }`,
      ].join("\n"));
    }
    if (has("textUtf8ByteLen")) {
      out.push([
        `function _textUtf8ByteLen(s) {`,
        `  let bytes = 0;`,
        `  for (let i = 0, n = s.length; i < n; i++) {`,
        `    const c = s.charCodeAt(i);`,
        `    if (c < 0x80) bytes += 1;`,
        `    else if (c < 0x800) bytes += 2;`,
        `    else if (c >= 0xD800 && c <= 0xDBFF) { bytes += 4; i++; }`,
        `    else bytes += 3;`,
        `  }`,
        `  return bytes;`,
        `}`,
      ].join("\n"));
    }
    if (has("textScalarCount")) {
      out.push([
        `function _textScalarCount(s) {`,
        `  let count = 0;`,
        `  for (let i = 0, n = s.length; i < n; i++) {`,
        `    const c = s.charCodeAt(i);`,
        `    if (c >= 0xD800 && c <= 0xDBFF) i++;`,
        `    count++;`,
        `  }`,
        `  return count;`,
        `}`,
      ].join("\n"));
    }
    if (has("textCompareScalar")) {
      out.push([
        `function _textCompareScalar(a, b) {`,
        `  let i = 0, j = 0;`,
        `  const na = a.length, nb = b.length;`,
        `  while (i < na && j < nb) {`,
        `    const ca = a.codePointAt(i), cb = b.codePointAt(j);`,
        `    if (ca !== cb) return ca < cb ? -1 : 1;`,
        `    i += ca > 0xFFFF ? 2 : 1;`,
        `    j += cb > 0xFFFF ? 2 : 1;`,
        `  }`,
        `  return i < na ? 1 : j < nb ? -1 : 0;`,
        `}`,
      ].join("\n"));
    }
    if (has("textCompareUtf16")) out.push(`function _textCompareUtf16(a, b) { return a < b ? -1 : a > b ? 1 : 0; }`);

    // Perf P2: Native arr.slice() preserves PACKED_*_ELEMENTS and is 5-10x faster than JS push loops!
    if (has("arrGet")) out.push(`function _arrGet(arr, i) { if (i < 0 || i >= arr.length) _trapIndex("Array index out of bounds"); return arr[i]; }`);
    if (has("arrSet")) out.push(`function _arrSet(arr, i, v) { if (i < 0 || i >= arr.length) _trapIndex("Array index out of bounds"); const out = arr.slice(); out[i] = v; return out; }`);
    if (has("arrPush")) out.push(`function _arrPush(arr, v) { if (arr.length >= 4294967295) _trapBound("Array MAX_LEN exceeded"); const out = arr.slice(); out.push(v); return out; }`);
    if (has("arrConcat")) out.push(`function _arrConcat(a, b) { if (a.length + b.length > 4294967295) _trapBound("Array MAX_LEN exceeded"); return a.concat(b); }`);
    if (has("arrSlice")) out.push(`function _arrSlice(arr, s, e) { if (s < 0 || e < s || e > arr.length) _trapIndex("Array slice out of bounds"); return arr.slice(s, e); }`);

    if (has("tautEq")) {
      out.push([
        `function _tautEq(a, b) {`,
        `  if (a === b) return true;`,
        `  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;`,
        `  if (Array.isArray(a)) {`,
        `    if (!Array.isArray(b) || a.length !== b.length) return false;`,
        `    for (let i = 0; i < a.length; i++) if (!_tautEq(a[i], b[i])) return false;`,
        `    return true;`,
        `  }`,
        `  if (a.constructor !== b.constructor) return false;`,
        `  const ka = Object.keys(a), kb = Object.keys(b);`,
        `  if (ka.length !== kb.length) return false;`,
        `  for (let i = 0; i < ka.length; i++) {`,
        `    const k = ka[i];`,
        `    if (!Object.hasOwn(b, k) || !_tautEq(a[k], b[k])) return false;`,
        `  }`,
        `  return true;`,
        `}`,
      ].join("\n"));
    }

    if (has("budget")) out.push(`class _Budget { constructor() { this.nodes = 0; this.bytes = 0; } }`);
    if (has("boundaryCore")) {
      // Perf P1: Cold out-of-line `_bf*` boundary error helpers keep hot ingress functions tiny & inlineable!
      out.push([
        `class _BndFail {`,
        `  constructor(kind, message, expected, redacted, suggestions) {`,
        `    this.kind = kind;`,
        `    this.message = message;`,
        `    this.expected = expected;`,
        `    this.redacted = redacted;`,
        `    this.suggestions = suggestions;`,
        `    this.segs = [];`,
        `  }`,
        `  field(name) { this.segs.push("." + name); return this; }`,
        `  idx(i) { this.segs.push("[" + i + "]"); return this; }`,
        `  root(name) { this.segs.push(name); return this; }`,
        `  path() { let s = ""; for (let i = this.segs.length - 1; i >= 0; i--) s += this.segs[i]; return s; }`,
        `}`,
        `class _BndDet {`,
        `  constructor(path, expected, redacted) {`,
        `    this.path = path;`,
        `    if (expected !== undefined) this.expected = expected;`,
        `    if (redacted) this.redacted = true;`,
        `  }`,
        `}`,
        `Object.defineProperty(_BndDet.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
        `function _bfType(exp, sec) { return new _BndFail("Taut.Boundary.TypeMismatch", sec ? "Invalid secret value (redacted)" : "Expected " + exp, exp, sec, undefined); }`,
        `function _bfMiss(f, exp, sec) { return new _BndFail("Taut.Boundary.MissingField", sec ? "Missing required secret field (redacted)" : "Missing required field '" + f + "'", exp, sec, undefined).field(f); }`,
        `function _bfProto(exp, sec) { return new _BndFail("Taut.Boundary.PrototypePollution", "Forbidden own '__proto__' property", exp, sec, undefined); }`,
        `function _bfNum(exp, sec) { return new _BndFail("Taut.Boundary.InvalidNumber", sec ? "Invalid secret integer (redacted)" : "Expected valid number for " + exp, exp, sec, undefined); }`,
        `function _bfRange(exp, sec) { return new _BndFail("Taut.Boundary.RangeError", sec ? "Secret value out of range (redacted)" : exp + " out of range", exp, sec, undefined); }`,
        `function _bfDec(exp, sec, msg) { return new _BndFail("Taut.Boundary.InvalidDecimal", sec ? "Invalid secret decimal (redacted)" : msg + " for " + exp, exp, sec, undefined); }`,
        `function _bfInv(exp, sec) { return new _BndFail("Taut.Boundary.InvariantViolation", sec ? "Invalid secret value (redacted)" : exp + " invariant violated", exp, sec, undefined); }`,
        `function _bfCap(kind, msg, exp, sec) { return new _BndFail(kind, sec ? "Secret limit exceeded (redacted)" : msg, exp, sec, undefined); }`,
        `function _bfSparse(i, exp, sec) { return new _BndFail("Taut.Boundary.SparseArray", "Sparse array hole at index " + i, exp, sec, undefined).idx(i); }`,
        `function _bfEnum(exp, sec, opts) { return new _BndFail("Taut.Boundary.TypeMismatch", sec ? "Invalid secret variant (redacted)" : "Expected " + exp, exp, sec, sec ? undefined : opts); }`,
        `function _bfPre(fn, idx, sec) { return new _BndFail("Taut.Boundary.PreconditionViolation", sec ? "Precondition violated (redacted)" : "Precondition #" + idx + " violated for " + fn, "requires clause", sec, undefined).root(fn); }`,
        `function _toBndErr(f) {`,
        `  const det = Object.freeze(new _BndDet(f.path(), f.redacted ? undefined : f.expected, f.redacted));`,
        `  const sugg = f.redacted || f.suggestions === undefined ? undefined : Object.freeze(f.suggestions);`,
        `  return Object.freeze(new _Err(Object.freeze(new _ErrObj(f.kind, f.message, det, sugg))));`,
        `}`,
      ].join("\n"));
    }

    if (has("inInt32")) {
      out.push([
        `function _inInt32(raw, min, max, label, secret) {`,
        `  if (typeof raw !== "number") return _bfType(label, secret);`,
        `  const v = raw | 0;`,
        `  if (v !== raw) return _bfNum(label, secret);`,
        `  if (v < min || v > max) return _bfRange(label, secret);`,
        `  return v;`,
        `}`,
      ].join("\n"));
    }
    if (has("inInt")) {
      out.push([
        `function _inInt(raw, min, max, label, secret) {`,
        `  if (typeof raw !== "number") return _bfType(label, secret);`,
        `  if (!Number.isSafeInteger(raw)) return _bfNum(label, secret);`,
        `  const v = raw === 0 ? 0 : raw;`,
        `  if (v < min || v > max) return _bfRange(label, secret);`,
        `  return v;`,
        `}`,
      ].join("\n"));
    }
    if (has("inBigInt")) {
      out.push([
        `function _inBigInt(raw, min, max, label, secret) {`,
        `  let v;`,
        `  if (typeof raw === "bigint") v = raw;`,
        `  else if (typeof raw === "string" && raw.length <= 1024 && /^-?(0|[1-9][0-9]*)$/.test(raw)) v = BigInt(raw);`,
        `  else return _bfType(label, secret);`,
        `  if ((min !== null && v < min) || (max !== null && v > max)) return _bfRange(label, secret);`,
        `  return v;`,
        `}`,
      ].join("\n"));
    }
    if (has("inFloat")) {
      out.push([
        `function _inFloat(raw, finiteOnly, secret) {`,
        `  if (typeof raw !== "number") return _bfType(finiteOnly ? "FiniteFloat" : "Float64", secret);`,
        `  if (finiteOnly && !Number.isFinite(raw)) return _bfNum("FiniteFloat", secret);`,
        `  return finiteOnly && raw === 0 ? 0 : raw;`,
        `}`,
      ].join("\n"));
    }
    if (has("inBool")) {
      out.push(`function _inBool(raw, secret) { return typeof raw === "boolean" ? raw : _bfType("Bool", secret); }`);
    }
    if (has("inText")) {
      out.push([
        `function _inText(raw, b, secret) {`,
        `  if (typeof raw !== "string") return _bfType("Text", secret);`,
        `  const len = raw.length;`,
        `  if (len > 16777216) return _bfCap("Taut.Boundary.StringLimitExceeded", "String exceeds 2^24 UTF-16 code unit limit", "Text", secret);`,
        `  if (b !== null) {`,
        `    b.bytes += len * 2;`,
        `    if (b.bytes > 33554432) return _bfCap("Taut.Boundary.ByteLimitExceeded", "Payload exceeds 32 MiB byte limit", "Text", secret);`,
        `  }`,
        `  if (!raw.isWellFormed()) return new _BndFail("Taut.Boundary.InvalidUtf16", secret ? "Invalid secret string (redacted)" : "String contains lone UTF-16 surrogate", "Text", secret, undefined);`,
        `  return raw;`,
        `}`,
      ].join("\n"));
    }
    if (has("inDec53")) {
      out.push([
        `function _inDec53(raw, scale, min, max, label, b, secret) {`,
        `  if (typeof raw !== "string") return _bfType(label, secret);`,
        `  const len = raw.length;`,
        `  if (len > 24) return _bfDec(label, secret, "Decimal string exceeds maximum precision");`,
        `  if (b !== null) {`,
        `    b.bytes += len * 2;`,
        `    if (b.bytes > 33554432) return _bfCap("Taut.Boundary.ByteLimitExceeded", "Payload exceeds 32 MiB byte limit", label, secret);`,
        `  }`,
        `  let i = 0;`,
        `  let neg = false;`,
        `  if (i < len && raw.charCodeAt(i) === 45) { neg = true; i++; }`,
        `  const intStart = i;`,
        `  let acc = 0;`,
        `  let sigDigits = 0;`,
        `  while (i < len) {`,
        `    const c = raw.charCodeAt(i);`,
        `    if (c === 46) break;`,
        `    if (c < 48 || c > 57) return _bfDec(label, secret, "Invalid decimal syntax");`,
        `    const d = c - 48;`,
        `    if (sigDigits === 0 && d === 0) {`,
        `      if (i > intStart) return _bfDec(label, secret, "Redundant leading zero");`,
        `    } else {`,
        `      if (i === intStart + 1 && raw.charCodeAt(intStart) === 48) return _bfDec(label, secret, "Redundant leading zero");`,
        `      sigDigits++;`,
        `      if (sigDigits > 16 || (sigDigits === 16 && (acc > 900719925474099 || (acc === 900719925474099 && d > 1)))) return _bfRange(label, secret);`,
        `      acc = acc * 10 + d;`,
        `    }`,
        `    i++;`,
        `  }`,
        `  if (i === intStart || i >= len || raw.charCodeAt(i) !== 46) return _bfDec(label, secret, "Expected decimal point");`,
        `  i++;`,
        `  if (len - i !== scale) return _bfDec(label, secret, "Invalid decimal scale");`,
        `  while (i < len) {`,
        `    const c = raw.charCodeAt(i);`,
        `    if (c < 48 || c > 57) return _bfDec(label, secret, "Invalid fractional digit");`,
        `    const d = c - 48;`,
        `    if (sigDigits > 0 || d !== 0) {`,
        `      sigDigits++;`,
        `      if (sigDigits > 16 || (sigDigits === 16 && (acc > 900719925474099 || (acc === 900719925474099 && d > 1)))) return _bfRange(label, secret);`,
        `      acc = acc * 10 + d;`,
        `    }`,
        `    i++;`,
        `  }`,
        `  const v = neg && acc !== 0 ? -acc : acc;`,
        `  if (v < min || v > max) return _bfRange(label, secret);`,
        `  return v;`,
        `}`,
      ].join("\n"));
    }
    if (has("inDecBig")) {
      out.push([
        `function _inDecBig(raw, scale, min, max, label, b, secret) {`,
        `  if (typeof raw !== "string") return _bfType(label, secret);`,
        `  if (raw.length > 1028) return _bfDec(label, secret, "Decimal string exceeds 1024-digit limit");`,
        `  if (b !== null) {`,
        `    b.bytes += raw.length * 2;`,
        `    if (b.bytes > 33554432) return _bfCap("Taut.Boundary.ByteLimitExceeded", "Payload exceeds 32 MiB byte limit", label, secret);`,
        `  }`,
        `  const m = /^(-?)(0|[1-9][0-9]*)\\.([0-9]+)$/.exec(raw);`,
        `  if (m === null || m[3].length !== scale) return _bfDec(label, secret, "Invalid decimal syntax or scale");`,
        `  const mag = BigInt(m[2] + m[3]);`,
        `  const v = m[1] === "-" && mag !== 0n ? -mag : mag;`,
        `  if ((min !== null && v < min) || (max !== null && v > max)) return _bfRange(label, secret);`,
        `  return v;`,
        `}`,
      ].join("\n"));
    }
    if (has("fmtDec53")) {
      out.push([
        `const _ZERO_PAD = ["", "0", "00", "000", "0000", "00000", "000000"];`,
        `function _fmtDec53(c, scale) {`,
        `  const neg = c < 0;`,
        `  const s = "" + (neg ? -c : c);`,
        `  const len = s.length;`,
        `  if (len <= scale) return (neg ? "-0." : "0.") + _ZERO_PAD[scale - len] + s;`,
        `  const split = len - scale;`,
        `  return (neg ? "-" : "") + s.slice(0, split) + "." + s.slice(split);`,
        `}`,
      ].join("\n"));
    }
    if (has("fmtDecBig")) {
      out.push([
        `function _fmtDecBig(c, scale) {`,
        `  const neg = c < 0n;`,
        `  const s = (neg ? -c : c).toString().padStart(scale + 1, "0");`,
        `  const split = s.length - scale;`,
        `  return (neg ? "-" : "") + s.slice(0, split) + "." + s.slice(split);`,
        `}`,
      ].join("\n"));
    }

    return out.join("\n");
  }

  // --------------------------------------------------------------------------
  // Strict `.d.ts` Generator (Branded Types, Discriminated Unions, Zero `any`)
  // --------------------------------------------------------------------------

  private emitDts(): string {
    const mod = this.checked.module;
    const modName = this.checked.iface.moduleName;
    const lines: string[] = [];
    if (this.comments) {
      lines.push(`// Generated by Taut Phase 0C JS/TS Codegen — module ${modName}`, "");
    }

    lines.push(
      `export type BoundaryErrorKind =`,
      `  | "Taut.Boundary.TypeMismatch"`,
      `  | "Taut.Boundary.MissingField"`,
      `  | "Taut.Boundary.InvalidNumber"`,
      `  | "Taut.Boundary.InvalidDecimal"`,
      `  | "Taut.Boundary.InvalidUtf16"`,
      `  | "Taut.Boundary.RangeError"`,
      `  | "Taut.Boundary.SparseArray"`,
      `  | "Taut.Boundary.PrototypePollution"`,
      `  | "Taut.Boundary.DepthLimitExceeded"`,
      `  | "Taut.Boundary.NodeLimitExceeded"`,
      `  | "Taut.Boundary.ByteLimitExceeded"`,
      `  | "Taut.Boundary.ArrayLimitExceeded"`,
      `  | "Taut.Boundary.StringLimitExceeded"`,
      `  | "Taut.Boundary.InvariantViolation"`,
      `  | "Taut.Boundary.PreconditionViolation";`,
      ``,
      `export interface BoundaryError {`,
      `  readonly kind: BoundaryErrorKind;`,
      `  readonly message: string;`,
      `  readonly details: {`,
      `    readonly path: string;`,
      `    readonly expected?: string;`,
      `    readonly redacted?: boolean;`,
      `  };`,
      `  readonly suggestions?: readonly string[];`,
      `}`,
      ``,
      `export type Outcome<T, E> =`,
      `  | { readonly ok: true; readonly value: T }`,
      `  | { readonly ok: false; readonly error: E };`,
      ``,
    );

    for (const item of mod.decls) {
      if (item.kind === "DomainDecl" && item.isPub) {
        const def = this.checked.iface.domains.get(item.name.name);
        if (def === undefined) continue;
        const brand = `${modName}.${def.name}`;
        const rawTs = this.domainBaseTs(def.base);
        lines.push(
          `export type ${def.name} = ${rawTs} & { readonly __taut_brand: ${JSON.stringify(brand)} };`,
          `export type ${def.name}Input = ${def.name} | ${rawTs};`,
          ``,
        );
      } else if (item.kind === "OpaqueTypeDecl" && item.isPub) {
        const def = this.checked.iface.opaques.get(item.name.name);
        if (def === undefined || def.baseType === null) continue;
        const brand = `${modName}.${def.name}`;
        const tps = def.typeParams.length > 0 ? `<${def.typeParams.join(", ")}>` : "";
        const rawOut = this.tyToTs(def.baseType, "out");
        const rawIn = this.tyToTs(def.baseType, "in");
        lines.push(
          `export type ${def.name}${tps} = ${rawOut} & { readonly __taut_brand: ${JSON.stringify(brand)} };`,
          `export type ${def.name}Input${tps} = ${def.name}${tps} | ${rawIn};`,
          ``,
        );
      } else if (item.kind === "StructDecl" && item.isPub) {
        const def = this.checked.iface.structs.get(item.name.name);
        if (def === undefined) continue;
        const tps = def.typeParams.length > 0 ? `<${def.typeParams.join(", ")}>` : "";
        lines.push(`export interface ${def.name}${tps} {`);
        for (const fName of def.fieldOrder) {
          const fTy = def.fields.get(fName)!;
          lines.push(`  readonly ${fName}: ${this.tyToTs(fTy, "out")};`);
        }
        lines.push(`}`, ``);
        lines.push(`export interface ${def.name}Input${tps} {`);
        for (const fName of def.fieldOrder) {
          const fTy = def.fields.get(fName)!;
          lines.push(`  readonly ${fName}: ${this.tyToTs(fTy, "in")};`);
        }
        lines.push(`}`, ``);
      } else if (item.kind === "AdtDecl" && item.isPub) {
        const def = this.checked.iface.adts.get(item.name.name);
        if (def === undefined) continue;
        const key = `${def.moduleName}.${def.name}`;
        const tps = def.typeParams.length > 0 ? `<${def.typeParams.join(", ")}>` : "";
        if (this.nullaryAdts.has(key)) {
          const union = [...def.variants.keys()].map((v) => JSON.stringify(v)).join(" | ");
          lines.push(`export type ${def.name} = ${union};`, `export type ${def.name}Input = ${def.name};`, ``);
        } else {
          for (const mode of ["out", "in"] as const) {
            const suffix = mode === "in" ? "Input" : "";
            const alts: string[] = [];
            for (const [vName, shape] of def.variants) {
              if (shape.kind === "Nullary") {
                alts.push(`  | { readonly tag: ${JSON.stringify(vName)} }`);
              } else if (shape.kind === "Tuple") {
                if (shape.types.length === 1) {
                  alts.push(`  | { readonly tag: ${JSON.stringify(vName)}; readonly value: ${this.tyToTs(shape.types[0]!, mode)} }`);
                } else {
                  const tsElems = shape.types.map((t) => this.tyToTs(t, mode)).join(", ");
                  alts.push(`  | { readonly tag: ${JSON.stringify(vName)}; readonly values: readonly [${tsElems}] }`);
                }
              } else {
                const fs = [...shape.fields.entries()]
                  .map(([k, t]) => `readonly ${k}: ${this.tyToTs(t, mode)}`)
                  .join("; ");
                alts.push(`  | { readonly tag: ${JSON.stringify(vName)}; ${fs} }`);
              }
            }
            lines.push(`export type ${def.name}${suffix}${tps} =\n${alts.join("\n")};`, ``);
          }
        }
      } else if (item.kind === "ErrorDecl" && item.isPub) {
        const def = this.checked.iface.errors.get(item.name.name);
        if (def === undefined) continue;
        const qual = `${def.moduleName}.${def.name}`;
        const alts: string[] = [];
        for (const [vName, shape] of def.variants) {
          const kindStr = `${qual}.${vName}`;
          let detTs: string;
          if (shape.kind === "Nullary") {
            detTs = `Readonly<Record<string, never>>`;
          } else if (shape.kind === "Tuple") {
            detTs = `readonly [${shape.types.map((t) => this.tyToTs(t, "out")).join(", ")}]`;
          } else {
            const fs = [...shape.fields.entries()]
              .map(([k, t]) => `readonly ${k}: ${this.tyToTs(t, "out")}`)
              .join("; ");
            detTs = `{ ${fs} }`;
          }
          alts.push(
            `  | {\n      readonly kind: ${JSON.stringify(kindStr)};\n      readonly message: string;\n      readonly details: ${detTs};\n    }`,
          );
        }
        lines.push(`export type ${def.name} =\n${alts.join("\n")};`, ``);
      }
    }

    for (const item of mod.decls) {
      if (item.kind === "FnDecl" && item.isExport && item.body !== null) {
        const sig = this.checked.fnSigs.get(item);
        if (sig === undefined) continue;
        const params = sig.params
          .map((p) => `  ${p.name}: ${this.tyToTs(p.type, "in")},`)
          .join("\n");
        const retOk = this.tyToTs(sig.returnType, "out");
        const errUnion = [...sig.fails.map((e) => e.name), "BoundaryError"].join(" | ");
        lines.push(`export function ${sig.name}(`, params, `): Outcome<${retOk}, ${errUnion}>;`, ``);
      }
    }

    return lines.join("\n");
  }

  private domainBaseTs(base: DomainDef["base"]): string {
    switch (base.kind) {
      case "Int":
      case "Int32":
        return "number";
      case "BigInt":
        return "bigint | string";
      case "Decimal53":
      case "DecimalBig":
        return "string";
    }
  }

  private tyToTs(ty: Ty, mode: "in" | "out"): string {
    switch (ty.kind) {
      case "Int":
      case "Int32":
      case "WrapInt32":
      case "Float64":
      case "FiniteFloat":
        return "number";
      case "BigInt":
        return mode === "in" ? "bigint | string" : "bigint";
      case "Decimal53":
      case "DecimalBig":
        return mode === "in"
          ? `string`
          : `string & { readonly __taut_decimal_scale: ${ty.scale} }`;
      case "Bool":
        return "boolean";
      case "Text":
        return "string";
      case "Unit":
        return "undefined";
      case "Never":
        return "never";
      case "RoundingMode":
        return `"HalfEven" | "Floor" | "Ceil" | "Trunc"`;
      case "Domain":
        return mode === "in" ? `${ty.name}Input` : ty.name;
      case "Opaque": {
        const args = ty.args.length > 0 ? `<${ty.args.map((a) => this.tyToTs(a, mode)).join(", ")}>` : "";
        return mode === "in" ? `${ty.name}Input${args}` : `${ty.name}${args}`;
      }
      case "Struct": {
        const args = ty.args.length > 0 ? `<${ty.args.map((a) => this.tyToTs(a, mode)).join(", ")}>` : "";
        return mode === "in" ? `${ty.name}Input${args}` : `${ty.name}${args}`;
      }
      case "Adt": {
        const args = ty.args.length > 0 ? `<${ty.args.map((a) => this.tyToTs(a, mode)).join(", ")}>` : "";
        return mode === "in" ? `${ty.name}Input${args}` : `${ty.name}${args}`;
      }
      case "Error":
        return ty.name;
      case "ErrorSet":
        return ty.errors.map((e) => e.name).join(" | ");
      case "Array":
        return `readonly (${this.tyToTs(ty.element, mode)})[]`;
      case "Tuple":
        return `readonly [${ty.elements.map((e) => this.tyToTs(e, mode)).join(", ")}]`;
      case "Record": {
        const fs = [...ty.fields.entries()]
          .map(([k, v]) => `readonly ${k}: ${this.tyToTs(v, mode)}`)
          .join("; ");
        return `{ ${fs} }`;
      }
      case "Secret":
        return mode === "in" ? this.tyToTs(ty.inner, "in") : `"[REDACTED]"`;
      case "TypeVar":
        return ty.name;
      case "Fn":
        return `(${ty.params.map((p, i) => `a${i}: ${this.tyToTs(p, "in")}`).join(", ")}) => ${this.tyToTs(ty.returnType, "out")}`;
    }
  }

  // --------------------------------------------------------------------------
  // Small Helpers
  // --------------------------------------------------------------------------

  private unwrapDomain(ty: Ty | undefined): Ty | undefined {
    if (ty === undefined) return undefined;
    if (ty.kind === "Domain") {
      switch (ty.base.kind) {
        case "Int": return { kind: "Int" };
        case "Int32": return { kind: "Int32" };
        case "BigInt": return { kind: "BigInt" };
        case "Decimal53": return { kind: "Decimal53", scale: ty.base.scale };
        case "DecimalBig": return { kind: "DecimalBig", scale: ty.base.scale };
      }
    }
    return ty;
  }

  private unwrapOpaqueAndDomain(ty: Ty | undefined): Ty | undefined {
    let cur = ty;
    while (cur !== undefined) {
      if (cur.kind === "Domain") {
        cur = this.unwrapDomain(cur);
      } else if (cur.kind === "Opaque") {
        const def = this.checked.iface.opaques.get(cur.name);
        if (def?.baseType != null) {
          cur = substituteTy(def.baseType, makeTypeSubst(def.typeParams, cur.args));
        } else {
          break;
        }
      } else {
        break;
      }
    }
    return cur;
  }

  private isPrimitiveEqTy(ty: Ty | undefined): boolean {
    const u = this.unwrapOpaqueAndDomain(ty);
    if (u === undefined) return false;
    switch (u.kind) {
      case "Int":
      case "Int32":
      case "WrapInt32":
      case "BigInt":
      case "Decimal53":
      case "DecimalBig":
      case "FiniteFloat":
      case "Bool":
      case "Text":
      case "Unit":
      case "RoundingMode":
        return true;
      case "Adt":
        return this.nullaryAdts.has(`${u.moduleName}.${u.name}`);
      default:
        return false;
    }
  }

  private tyKey(ty: Ty): string {
    switch (ty.kind) {
      case "Decimal53": return `D53_${ty.scale}`;
      case "DecimalBig": return `DBig_${ty.scale}`;
      case "Domain": return `Dom_${ty.name}`;
      case "Opaque":
        return ty.args.length === 0
          ? `Op_${ty.name}`
          : `Op_${ty.name}__${ty.args.map((a) => this.tyKey(a)).join("_")}`;
      case "Struct":
        return ty.args.length === 0
          ? `S_${ty.name}`
          : `S_${ty.name}__${ty.args.map((a) => this.tyKey(a)).join("_")}`;
      case "Adt":
        return ty.args.length === 0
          ? `A_${ty.name}`
          : `A_${ty.name}__${ty.args.map((a) => this.tyKey(a)).join("_")}`;
      case "Record":
        return `Rec_${[...ty.fields.entries()].map(([k, v]) => `${k}_${this.tyKey(v)}`).join("__")}`;
      case "Array": return `Arr_${this.tyKey(ty.element)}`;
      case "Tuple": return `Tup_${ty.elements.map((e) => this.tyKey(e)).join("_")}`;
      case "Secret": return `Sec_${this.tyKey(ty.inner)}`;
      default: return ty.kind;
    }
  }

  private argExpr(arg: CallArg): Expr {
    if (arg.kind === "PositionalArg" || arg.kind === "NamedArg") return arg.value;
    throw new Error("Unexpected FoldInvariantArg outside Array.fold");
  }

  private getPositionalArg(args: readonly CallArg[], posIndex: number): Expr {
    let seen = 0;
    for (const a of args) {
      if (a.kind === "PositionalArg") {
        if (seen === posIndex) return a.value;
        seen++;
      }
    }
    throw new Error(`Missing positional argument #${posIndex}`);
  }

  private getArg(args: readonly CallArg[], label: string, fallbackIdx: number): Expr {
    for (const a of args) {
      if (a.kind === "NamedArg" && a.label.name === label) return a.value;
    }
    const nonInv = args.filter((a) => a.kind !== "FoldInvariantArg");
    const chosen = nonInv[fallbackIdx];
    if (chosen !== undefined) return chosen.value;
    throw new Error(`Missing argument '${label}' (index ${fallbackIdx})`);
  }
}
