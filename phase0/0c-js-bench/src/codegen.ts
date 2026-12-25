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
  "finally", "for", "function", "if", "implements", "import", "in", "instanceof",
  "interface", "let", "new", "null", "package", "private", "protected", "public",
  "return", "static", "super", "switch", "this", "throw", "true", "try", "typeof",
  "var", "void", "while", "with", "yield", "arguments", "eval", "undefined",
  "NaN", "Infinity", "globalThis", "Object", "Array", "Number", "String",
  "Boolean", "BigInt", "Math", "Error", "TypeError", "Promise", "Proxy",
]);

const TS_RESERVED = new Set<string>([
  ...JS_RESERVED,
  "any", "as", "asserts", "bigint", "boolean", "declare", "get", "implements",
  "infer", "interface", "is", "keyof", "module", "namespace", "never", "number",
  "object", "override", "readonly", "require", "satisfies", "set", "string",
  "symbol", "type", "unique", "unknown", "using",
]);

function jsLocalIdent(name: string, unusedCounter?: { n: number }): string {
  if (name === "_") return unusedCounter !== undefined ? `_unused${unusedCounter.n++}` : "_unused";
  if (JS_RESERVED.has(name) || name.startsWith("_")) {
    return `_v$${name}`;
  }
  return name;
}

function tsParamIdent(name: string, idx: number): string {
  if (name === "_") return `_p${idx}`;
  if (TS_RESERVED.has(name)) return `${name}_`;
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) return `_p${idx}`;
  return name;
}

/**
 * Unconditionally mangles internal struct/record/variant fields named `then` (and
 * prototype-sensitive / `$`-prefixed names) so internal Taut values can NEVER be
 * assimilated as JS thenables or collide with Object.prototype keys or internal tags.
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
    name === "_variant" ||
    name === "_fail" ||
    name === "_bf" ||
    name === "tag"
  ) {
    return `$${name}`;
  }
  if (name.startsWith("$")) {
    return `$${name}`;
  }
  return name;
}

/**
 * Wire/egress property key for a record-shaped ADT variant field so a field named
 * `tag` NEVER clobbers the discriminant `tag` on the egress/ingress object (M6).
 */
function adtVariantBoundaryKey(name: string): string {
  if (name === "tag" || name === "__proto__") {
    return `$${name}`;
  }
  if (name.startsWith("$")) {
    return `$${name}`;
  }
  return name;
}

/**
 * Injective module symbol encoding so `A.B` (`A_DB`) and `A_B` (`A_UB`) NEVER collide.
 */
function encodeModSymbol(modName: string): string {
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

function assignOwnPropLines(fieldName: string, rhsExpr: string, indent = "    ", mutable = false): string {
  if (fieldName === "__proto__" || fieldName === "constructor") {
    return `${indent}Object.defineProperty(this, ${JSON.stringify(fieldName)}, { value: ${rhsExpr}, enumerable: true, writable: ${mutable}, configurable: ${mutable} });`;
  }
  return `${indent}${propAccess("this", fieldName)} = ${rhsExpr};`;
}

function freezeProtoLines(clsName: string, hasThenField = false): string[] {
  const lines: string[] = [];
  if (!hasThenField) {
    lines.push(
      `Object.defineProperty(${clsName}.prototype, "then", { value: undefined, enumerable: false, writable: false, configurable: false });`,
    );
  }
  lines.push(
    `Object.defineProperty(${clsName}.prototype, "constructor", { value: undefined, enumerable: false, writable: false, configurable: false });`,
  );
  lines.push(`Object.freeze(${clsName}.prototype);`);
  return lines;
}

function needsUnionParensInTs(ts: string): boolean {
  let depth = 0;
  for (let i = 0; i < ts.length; i++) {
    const c = ts[i];
    if (c === "(" || c === "[" || c === "{" || c === "<") depth++;
    else if (c === ")" || c === "]" || c === "}" || c === ">") depth--;
    else if (depth === 0 && (c === "|" || c === "&")) return true;
    else if (depth === 0 && c === "=" && ts[i + 1] === ">") return true;
  }
  return false;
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
  | "trapIntOverflow"
  | "trapInt32Overflow"
  | "trapDecimalOverflow"
  | "trapOverflow"
  | "trapDivByZero"
  | "trapBound"
  | "trapDomInt"
  | "trapDomInt32"
  | "trapDomDec"
  | "trapArrayMaxLen"
  | "trapBuilderFinished"
  | "trapInvariant"
  | "trapPrecondition"
  | "trapIndex"
  | "trapUnreachable"
  | "failSentinel"
  | "contractWD"
  | "cEq"
  | "cIntDiv"
  | "cIntRem"
  | "cW32Div"
  | "cW32Rem"
  | "cW32BigDiv"
  | "cW32BigRem"
  | "cBigDiv"
  | "cBigRem"
  | "cBigDivEuclid"
  | "cBigRemEuclid"
  | "cDecMul"
  | "cDecDiv"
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
  | "arrayBuilder"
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
  private readonly unusedCounter: { n: number };

  constructor(declaredInFn: Set<string>, parent?: LexicalScope) {
    this.declaredInFn = declaredInFn;
    this.bindings = parent !== undefined ? new Map(parent.bindings) : new Map();
    this.unusedCounter = parent !== undefined ? parent.unusedCounter : { n: 0 };
  }

  child(): LexicalScope {
    return new LexicalScope(this.declaredInFn, this);
  }

  bind(tautName: string): string {
    if (tautName === "_") {
      let candidate = `_unused${this.unusedCounter.n++}`;
      while (this.declaredInFn.has(candidate)) {
        candidate = `_unused${this.unusedCounter.n++}`;
      }
      this.declaredInFn.add(candidate);
      return candidate;
    }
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
  private checked: CheckedModule;
  private readonly rootChecked: CheckedModule;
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
  private readonly emittedIterClasses = new Set<string>();
  private readonly ingressFns: string[] = [];
  private readonly egressFns: string[] = [];
  private readonly importAliases = new Map<string, string>();
  private readonly tyIdMap = new Map<string, number>();
  private readonly contractFnQueue: Array<{ readonly mod: CheckedModule; readonly fnDecl: FnDecl }> = [];
  private readonly queuedContractFns = new Set<string>();
  private readonly contractFnChunks: string[] = [];
  private readonly emittedFns = new Map<string, FnDecl>();
  private flatFieldOverrides: ReadonlyMap<string, ReadonlyMap<string, string>> | null = null;
  private activeFacadeWrap: { ok: (v: string) => string; fail: (e: string) => string } | null = null;
  private emittingInvariantForStruct: string | null = null;

  private tmpCounter = 0;
  private exportAliasCounter = 0;
  private nextTyId = 0;

  constructor(
    checked: CheckedModule,
    allModules: ReadonlyMap<string, CheckedModule>,
    opts: CodegenOptions,
  ) {
    this.checked = checked;
    this.rootChecked = checked;
    this.allModules = allModules;
    this.comments = opts.comments ?? true;

    // Register all modules' AST metadata (narrowings, opaque obligations, ADT/Error tags, fnDecls).
    for (const mod of this.collectTransitiveModules()) {
      this.registerModuleMeta(mod);
    }
    this.buildImportAliases(checked);
  }

  private collectTransitiveModules(): CheckedModule[] {
    const visited = new Set<string>();
    const order: CheckedModule[] = [];
    const visit = (mod: CheckedModule): void => {
      const name = mod.iface.moduleName;
      if (visited.has(name)) return;
      visited.add(name);
      for (const imp of mod.module.imports) {
        const depName = imp.path.segments.map((s) => s.name).join(".");
        const dep = this.allModules.get(depName);
        if (dep !== undefined) visit(dep);
      }
      order.push(mod);
    };
    visit(this.rootChecked);
    return order;
  }

  private buildImportAliases(mod: CheckedModule): void {
    this.importAliases.clear();
    this.importAliases.set(mod.iface.moduleName, mod.iface.moduleName);
    for (const imp of mod.module.imports) {
      const segs = imp.path.segments.map((s) => s.name);
      const full = segs.join(".");
      const last = segs[segs.length - 1]!;
      this.importAliases.set(full, full);
      if (!this.importAliases.has(last)) {
        this.importAliases.set(last, full);
      }
    }
  }

  private registerModuleMeta(mod: CheckedModule): void {
    // Perf P2: mutable .push() instead of O(n^2) array spread copies
    for (const n of mod.narrowings) {
      let list = this.narrowingsByExpr.get(n.expr);
      if (list === undefined) {
        list = [];
        this.narrowingsByExpr.set(n.expr, list);
      }
      list.push(n);
    }
    for (const o of mod.opaqueObligations) {
      let list = this.opaquesByExpr.get(o.expr);
      if (list === undefined) {
        list = [];
        this.opaquesByExpr.set(o.expr, list);
      }
      list.push(o);
    }

    for (const [name, adt] of mod.iface.adts) {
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

    for (const [name, err] of mod.iface.errors) {
      const tags = new Map<string, number>();
      let idx = 0;
      for (const [vName] of err.variants) {
        tags.set(vName, idx++);
      }
      this.errVariantTags.set(`${err.moduleName}.${name}`, tags);
    }

    for (const decl of mod.module.decls) {
      if (decl.kind === "FnDecl" && decl.body !== null && decl.modifier !== "spec" && decl.modifier !== "proof") {
        this.emittedFns.set(`${mod.iface.moduleName}.${decl.name.name}`, decl);
      }
    }
  }

  private findModule(moduleName: string): CheckedModule | undefined {
    if (moduleName === this.checked.iface.moduleName) return this.checked;
    if (moduleName === this.rootChecked.iface.moduleName) return this.rootChecked;
    return this.allModules.get(moduleName);
  }

  private typeSymbol(moduleName: string, name: string): string {
    if (moduleName === "" || moduleName === this.rootChecked.iface.moduleName) {
      return sanitizeSym(name);
    }
    return `m${encodeModSymbol(moduleName)}$$${sanitizeSym(name)}`;
  }

  private resolveDomainDef(moduleName: string, name: string): DomainDef | undefined {
    return this.findModule(moduleName)?.iface.domains.get(name)
      ?? (moduleName === "" ? this.checked.iface.domains.get(name) : undefined);
  }

  private resolveOpaqueDef(moduleName: string, name: string): OpaqueDef | undefined {
    return this.findModule(moduleName)?.iface.opaques.get(name)
      ?? (moduleName === "" ? this.checked.iface.opaques.get(name) : undefined);
  }

  private resolveStructDef(moduleName: string, name: string): StructDef | undefined {
    return this.findModule(moduleName)?.iface.structs.get(name)
      ?? (moduleName === "" ? this.checked.iface.structs.get(name) : undefined);
  }

  private resolveAdtDef(moduleName: string, name: string): AdtDef | undefined {
    return this.findModule(moduleName)?.iface.adts.get(name)
      ?? (moduleName === "" ? this.checked.iface.adts.get(name) : undefined);
  }

  private resolveErrorDef(moduleName: string, name: string): ErrorDef | undefined {
    return this.findModule(moduleName)?.iface.errors.get(name)
      ?? (moduleName === "" ? this.checked.iface.errors.get(name) : undefined);
  }

  private resolveImportedModuleName(alias: string): string | undefined {
    return this.importAliases.get(alias);
  }

  private tyKeyId(key: string): number {
    let id = this.tyIdMap.get(key);
    if (id === undefined) {
      id = this.nextTyId++;
      this.tyIdMap.set(key, id);
    }
    return id;
  }

  private need(h: RuntimeHelper): void {
    this.helpers.add(h);
    switch (h) {
      case "cIntDiv":
      case "cIntRem":
      case "cW32Div":
      case "cW32Rem":
      case "cW32BigDiv":
      case "cW32BigRem":
      case "cBigDiv":
      case "cBigRem":
      case "cBigDivEuclid":
      case "cBigRemEuclid":
        this.helpers.add("contractWD");
        break;
      case "cDecMul":
        this.helpers.add("pow10");
        this.helpers.add("roundBigDiv");
        this.helpers.add("contractWD");
        break;
      case "cDecDiv":
        this.helpers.add("pow10");
        this.helpers.add("roundBigDiv");
        this.helpers.add("contractWD");
        break;
      case "trapDomInt":
        this.helpers.add("trapIntOverflow");
        this.helpers.add("trapBound");
        break;
      case "trapDomInt32":
        this.helpers.add("trapInt32Overflow");
        this.helpers.add("trapBound");
        break;
      case "trapDomDec":
        this.helpers.add("trapDecimalOverflow");
        this.helpers.add("trapBound");
        break;
      case "i53Add":
      case "i53Sub":
      case "i53Mul":
      case "i53Neg":
        this.helpers.add("trapIntOverflow");
        break;
      case "i32Add":
      case "i32Sub":
      case "i32Mul":
      case "i32Neg":
        this.helpers.add("trapInt32Overflow");
        break;
      case "d53Add":
      case "d53Sub":
      case "d53Neg":
      case "d53MulInt":
      case "d53FromBig":
        this.helpers.add("trapDecimalOverflow");
        break;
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
        this.helpers.add("trapInt32Overflow");
        break;
      case "d53Mul":
        this.helpers.add("trapDecimalOverflow");
        this.helpers.add("pow10");
        this.helpers.add("roundSafeDiv");
        this.helpers.add("roundBigDiv");
        this.helpers.add("d53FromBig");
        break;
      case "d53MulHalfEven":
        this.helpers.add("trapDecimalOverflow");
        this.helpers.add("d53FromBig");
        break;
      case "d53Div":
        this.helpers.add("trapDivByZero");
        this.helpers.add("trapDecimalOverflow");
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
        this.helpers.add("trapArrayMaxLen");
        break;
      case "arrayBuilder":
        this.helpers.add("trapBuilderFinished");
        this.helpers.add("trapArrayMaxLen");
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
    const declChunks: string[] = [];
    const fnChunks: string[] = [];
    const exportChunks: string[] = [];

    const orderedModules = this.collectTransitiveModules();

    // Emit declarations & internal functions for all transitive dependencies first (NEVER exported!).
    for (const modObj of orderedModules) {
      this.checked = modObj;
      this.buildImportAliases(modObj);
      const mod = modObj.module;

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

      // M5: Emit top-level `let`s in `CheckedModule.topLevelLetOrder` topological order!
      const letsByName = new Map<string, LetDecl>();
      for (const item of mod.decls) {
        if (item.kind === "LetDecl") letsByName.set(item.name.name, item);
      }
      const emittedLets = new Set<string>();
      if (modObj.topLevelLetOrder !== undefined && modObj.topLevelLetOrder.length > 0) {
        for (const letName of modObj.topLevelLetOrder) {
          const decl = letsByName.get(letName);
          if (decl !== undefined && !emittedLets.has(letName)) {
            emittedLets.add(letName);
            fnChunks.push(this.emitTopLevelLet(decl));
          }
        }
      }
      for (const item of mod.decls) {
        if (item.kind === "LetDecl" && !emittedLets.has(item.name.name)) {
          emittedLets.add(item.name.name);
          fnChunks.push(this.emitTopLevelLet(item));
        }
      }

      for (const item of mod.decls) {
        if (item.kind === "FnDecl") {
          if (item.modifier === "spec" || item.modifier === "proof" || item.body === null) {
            continue;
          }
          fnChunks.push(this.emitInternalFn(item));
        }
      }
    }

    // Restore root module context for exports and `.d.ts`.
    this.checked = this.rootChecked;
    this.buildImportAliases(this.rootChecked);

    for (const item of this.rootChecked.module.decls) {
      if (item.kind === "FnDecl" && item.isExport && item.body !== null) {
        exportChunks.push(this.emitExportFacade(item));
      }
    }

    // B7: Drain queued contract-mode helper functions (`_c$fn`) transitively!
    this.drainContractFnQueue();
    this.checked = this.rootChecked;
    this.buildImportAliases(this.rootChecked);

    const sections: string[] = [];
    if (this.comments) {
      sections.push(`// Generated by Taut Phase 0C JS/TS Codegen — module ${this.rootChecked.iface.moduleName}`);
    }
    const runtime = this.emitRuntimeHelpers();
    if (runtime.length > 0) sections.push(runtime);
    if (declChunks.length > 0) sections.push(declChunks.filter((s) => s.length > 0).join("\n\n"));
    if (this.contractFnChunks.length > 0) sections.push(this.contractFnChunks.join("\n\n"));
    if (fnChunks.length > 0) sections.push(fnChunks.filter((s) => s.length > 0).join("\n\n"));
    if (this.ingressFns.length > 0) sections.push(this.ingressFns.join("\n\n"));
    if (this.egressFns.length > 0) sections.push(this.egressFns.join("\n\n"));
    if (exportChunks.length > 0) sections.push(exportChunks.join("\n\n"));

    const js = `${sections.join("\n\n")}\n`;
    const dts = this.emitDts();
    return {
      moduleName: this.rootChecked.iface.moduleName,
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
    const sym = this.typeSymbol(def.moduleName, def.name);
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
    const trapHelper =
      def.base.kind === "Decimal53"
        ? "trapDomDec"
        : def.base.kind === "Int32"
          ? "trapDomInt32"
          : def.base.kind === "Int"
            ? "trapDomInt"
            : null;
    if (trapHelper !== null) this.need(trapHelper);
    const trapCall = trapHelper !== null ? `_${trapHelper}(v, ${JSON.stringify(`${def.name} out of bounds`)})` : `_trapBound(${JSON.stringify(`${def.name} out of bounds`)})`;
    const invChecks: string[] = [];
    if (decl.invariants.length > 0) {
      this.need("trapInvariant");
      const env = new Map<string, { js: string; ty: Ty; isNum?: boolean }>([["self", { js: "v", ty: this.domainAsTy(def), isNum: !isBig }]]);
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
      `  if (!(v >= ${minLit} && v <= ${maxLit})) ${trapCall};`,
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
    const sym = this.typeSymbol(def.moduleName, def.name);
    if (decl.invariants.length === 0) {
      return `function _checkOpaque$${sym}(v) { return v; }`;
    }
    this.need("trapInvariant");
    const env = new Map<string, { js: string; ty: Ty; isNum?: boolean }>([["self", { js: "v", ty: def.baseType, isNum: true }]]);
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
    const sym = this.typeSymbol(def.moduleName, def.name);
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
      ...freezeProtoLines(`_S$${sym}`),
    ];

    if (decl.invariants.length > 0) {
      this.need("trapInvariant");
      const structTy: StructTy = {
        kind: "Struct",
        moduleName: def.moduleName,
        name: def.name,
        args: def.typeParams.map((tp) => ({ kind: "TypeVar", name: tp })),
      };
      const env = new Map<string, { js: string; ty: Ty; isNum?: boolean }>([["self", { js: "s", ty: structTy, isNum: true }]]);
      const needsWd = decl.invariants.some((inv) => this.contractExprMayTrapWD(inv));
      const prevInvStruct = this.emittingInvariantForStruct;
      this.emittingInvariantForStruct = `${def.moduleName}.${def.name}`;
      try {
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
        // N3 residual (#190): Contract-mode BigInt invariant helper so _c$fn & StructLitExpr in
        // contracts never mix BigInt (`3n`) with JS Number (`3`).
        const cEnv = new Map<string, { js: string; ty: Ty; isBig?: boolean; isNum?: boolean }>([["self", { js: "s", ty: structTy, isBig: true, isNum: false }]]);
        if (needsWd) {
          this.need("contractWD");
          lines.push(`function _checkInvC$${sym}(s) {`, `  try {`);
          for (const inv of decl.invariants) {
            lines.push(`    if (!(${this.emitContractExpr(inv, cEnv)})) return false;`);
          }
          lines.push(`    return true;`, `  } catch (_e) { if (_e === _WD) return false; throw _e; }`, `}`);
        } else {
          lines.push(`function _checkInvC$${sym}(s) {`);
          for (const inv of decl.invariants) {
            lines.push(`  if (!(${this.emitContractExpr(inv, cEnv)})) return false;`);
          }
          lines.push(`  return true;`, `}`);
        }
      } finally {
        this.emittingInvariantForStruct = prevInvStruct;
      }
    }
    return lines.join("\n");
  }

  private emitAdtDecl(decl: AdtDecl): string {
    const def = this.checked.iface.adts.get(decl.name.name);
    if (def === undefined) return "";
    const sym = this.typeSymbol(def.moduleName, def.name);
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
          ...freezeProtoLines(`${cls}$Cls`),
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
          ...freezeProtoLines(cls),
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
          ...freezeProtoLines(cls),
        );
      }
      idx++;
    }
    return lines.join("\n");
  }

  private emitErrorDecl(decl: ErrorDecl): string {
    const def = this.checked.iface.errors.get(decl.name.name);
    if (def === undefined) return "";
    const sym = this.typeSymbol(def.moduleName, def.name);
    const qualifiedErr = `${def.moduleName}.${def.name}`;

    const lines: string[] = [
      `class _Err$${sym} {`,
      `  constructor(_tag, _variant) {`,
      `    this._tag = _tag;`,
      `    this._variant = _variant;`,
      `  }`,
      `}`,
      ...freezeProtoLines(`_Err$${sym}`),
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
          ...freezeProtoLines(`_Err$${sym}$${vSym}`),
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
          ...freezeProtoLines(`_Err$${sym}$${vSym}`),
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
    const name = `_val$${this.typeSymbol(this.checked.iface.moduleName, decl.name.name)}`;
    if (stmts.length === 0) {
      return `const ${name} = ${valExpr};`;
    }
    return `const ${name} = (() => {\n${stmts.map((s) => `  ${s}`).join("\n")}\n  return ${valExpr};\n})();`;
  }

  private emitInternalFn(decl: FnDecl): string {
    const fnName = decl.name.name;
    const rawSym = `_fn$${this.typeSymbol(this.checked.iface.moduleName, fnName)}$raw`;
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

    // M2: Emit `requires` precondition checks on internal/callee calls too (matching interpreter.ts)!
    const emitRequiresCheckLines = (
      envScope: LexicalScope,
      indent: string,
    ): string[] => {
      if (decl.requires.length === 0) return [];
      const sig = this.checked.fnSigs.get(decl);
      if (sig === undefined) return [];
      this.need("trapPrecondition");
      const reqEnv = new Map<string, { js: string; ty: Ty; isNum?: boolean }>();
      for (let i = 0; i < sig.params.length; i++) {
        const p = sig.params[i]!;
        const jsP = envScope.lookup(p.name) ?? loopVars[i]!;
        reqEnv.set(p.name, { js: jsP, ty: p.type, isNum: true });
      }
      const needsWd = decl.requires.some((r) => this.contractExprMayTrapWD(r));
      const out: string[] = [];
      if (needsWd) {
        this.need("contractWD");
        out.push(`${indent}try {`);
        for (let i = 0; i < decl.requires.length; i++) {
          const condJs = this.emitContractExpr(decl.requires[i]!, reqEnv);
          out.push(
            `${indent}  if (!(${condJs})) _trapPrecondition(${JSON.stringify(`Precondition #${i + 1} violated for ${fnName}`)});`,
          );
        }
        out.push(
          `${indent}} catch (_e) { if (_e === _WD) _trapPrecondition(${JSON.stringify(`Precondition undefined for ${fnName}`)}); throw _e; }`,
        );
      } else {
        for (let i = 0; i < decl.requires.length; i++) {
          const condJs = this.emitContractExpr(decl.requires[i]!, reqEnv);
          out.push(
            `${indent}if (!(${condJs})) _trapPrecondition(${JSON.stringify(`Precondition #${i + 1} violated for ${fnName}`)});`,
          );
        }
      }
      return out;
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
      bodyLines.push(...emitRequiresCheckLines(iterScope, "    "));
      const inner: string[] = [];
      this.emitTailReturn(body, inner, loopCtx, iterScope, null, "    ");
      bodyLines.push(...inner);
      bodyLines.push(`  }`);
    } else {
      bodyLines.push(...emitRequiresCheckLines(scope, "  "));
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
      case "PipeExpr": {
        if (this.narrowingsByExpr.has(expr) || this.opaquesByExpr.has(expr)) return false;
        if (expr.right.kind === "CallExpr") {
          return expr.right.callee.kind === "VarExpr" && expr.right.callee.name === fnName;
        }
        return (
          (expr.right.kind === "VarExpr" && expr.right.name === fnName) ||
          (expr.right.kind === "PathExpr" &&
            expr.right.path.segments.length === 1 &&
            expr.right.path.segments[0]!.name === fnName)
        );
      }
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
        } else if (this.activeFacadeWrap !== null) {
          const fe = this.fresh("_fe");
          out.push(`${indent}const ${fe} = ${errJs};`, `${indent}return ${this.activeFacadeWrap.fail(fe)};`);
        } else {
          this.need("failSentinel");
          out.push(`${indent}return new _Fail(${errJs});`);
        }
        return;
      }

      if (
        tryCtx === null &&
        loopCtx.tailEnabled &&
        expr.kind === "PipeExpr" &&
        this.containsSelfTailCall(expr, loopCtx.fnName)
      ) {
        // M4: Desugar piped self-tail-call `(n - 1) |> lp(a: a + 1)` into `while (true)` loop!
        const lhsArg: CallArg = { kind: "PositionalArg", value: expr.left, span: expr.left.span };
        const synthArgs: CallArg[] =
          expr.right.kind === "CallExpr" ? [lhsArg, ...expr.right.args] : [lhsArg];
        const argStmts: string[] = [];
        const orderedArgs = this.orderCallArgsForFn(loopCtx.fnName, synthArgs);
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
    if (this.activeFacadeWrap !== null && tryCtx === null) {
      out.push(`${indent}return ${this.activeFacadeWrap.ok(valJs)};`);
    } else {
      out.push(`${indent}return ${valJs};`);
    }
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
      } else if (this.activeFacadeWrap !== null) {
        const fe = this.fresh("_fe");
        out.push(`${indent}const ${fe} = ${errJs};`, `${indent}return ${this.activeFacadeWrap.fail(fe)};`);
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
          const sym = this.typeSymbol(o.target.moduleName, o.target.name);
          const prefix = `_narrow$${sym}(`;
          if (!cur.startsWith(prefix)) cur = `${prefix}${cur})`;
        } else {
          const sym = this.typeSymbol(o.target.moduleName, o.target.name);
          cur = `_checkOpaque$${sym}(${cur})`;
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
      const def = this.resolveStructDef(ty.moduleName, ty.name);
      if (def !== undefined) {
        const subst = makeTypeSubst(def.typeParams, ty.args);
        const paramObs = buildParamObs(def.typeParams);
        const sym = this.typeSymbol(def.moduleName, def.name);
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
      const def = this.resolveOpaqueDef(ty.moduleName, ty.name);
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
      const def = this.resolveAdtDef(ty.moduleName, ty.name);
      if (def !== undefined && !this.nullaryAdts.has(`${def.moduleName}.${def.name}`)) {
        const subst = makeTypeSubst(def.typeParams, ty.args);
        const paramObs = buildParamObs(def.typeParams);
        const sym = this.typeSymbol(def.moduleName, def.name);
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

  private exprExactDomainBounds(expr: Expr): { min: bigint; max: bigint } | null {
    switch (expr.kind) {
      case "ParenExpr":
        return this.exprExactDomainBounds(expr.inner);
      case "IntLitExpr": {
        const v = parseIntDigitsToBigInt(expr.digits);
        return { min: v, max: v };
      }
      case "DecimalLitExpr": {
        const v = BigInt(expr.intPart + expr.fracPart);
        return { min: v, max: v };
      }
      case "UnaryExpr": {
        if (expr.op !== "-") return null;
        const inner = this.exprExactDomainBounds(expr.operand);
        return inner !== null ? { min: -inner.max, max: -inner.min } : null;
      }
      case "BinaryExpr": {
        const l = this.exprExactDomainBounds(expr.left);
        const r = this.exprExactDomainBounds(expr.right);
        if (l === null || r === null) return null;
        if (expr.op === "+") return { min: l.min + r.min, max: l.max + r.max };
        if (expr.op === "-") return { min: l.min - r.max, max: l.max - r.min };
        if (expr.op === "*") {
          const p1 = l.min * r.min;
          const p2 = l.min * r.max;
          const p3 = l.max * r.min;
          const p4 = l.max * r.max;
          let min = p1;
          let max = p1;
          if (p2 < min) min = p2;
          if (p2 > max) max = p2;
          if (p3 < min) min = p3;
          if (p3 > max) max = p3;
          if (p4 < min) min = p4;
          if (p4 > max) max = p4;
          return { min, max };
        }
        return null;
      }
      case "CallExpr": {
        const qa = this.extractQualifiedAccess(expr.callee);
        if (qa !== null && qa.head === "Decimal" && qa.member === "mul_int") {
          const l = this.exprExactDomainBounds(this.getPositionalArg(expr.args, 0));
          const r = this.exprExactDomainBounds(this.getPositionalArg(expr.args, 1));
          if (l === null || r === null) return null;
          const p1 = l.min * r.min;
          const p2 = l.min * r.max;
          const p3 = l.max * r.min;
          const p4 = l.max * r.max;
          let min = p1;
          let max = p1;
          if (p2 < min) min = p2;
          if (p2 > max) max = p2;
          if (p3 < min) min = p3;
          if (p3 > max) max = p3;
          if (p4 < min) min = p4;
          if (p4 > max) max = p4;
          return { min, max };
        }
        return null;
      }
      default: {
        const ty = this.checked.exprTypes.get(expr);
        if (ty?.kind === "Domain" && !ty.unnarrowed) {
          return { min: ty.min, max: ty.max };
        }
        if (ty?.kind === "Int32") {
          return { min: MIN_INT32_BIG, max: MAX_INT32_BIG };
        }
        if (ty?.kind === "Int") {
          return { min: MIN_SAFE_INT_BIG, max: MAX_SAFE_INT_BIG };
        }
        return null;
      }
    }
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
    const domDef = this.resolveDomainDef(dom.moduleName, dom.name);
    const hasInvs = domDef !== undefined && domDef.decl.invariants.length > 0;
    const repMin = dom.base.kind === "Int32" ? MIN_INT32_BIG : MIN_SAFE_INT_BIG;
    const repMax = dom.base.kind === "Int32" ? MAX_INT32_BIG : MAX_SAFE_INT_BIG;
    const sym = this.typeSymbol(dom.moduleName, dom.name);
    if (expr.kind === "BinaryExpr" && (expr.op === "+" || expr.op === "-" || expr.op === "*")) {
      const leftTy = this.unwrapDomain(this.checked.exprTypes.get(expr.left));
      if (leftTy?.kind === "Int" || leftTy?.kind === "Int32" || leftTy?.kind === "Decimal53") {
        // Hot path: fuse directly into `_narrow$sym(l op r)`. On failure, cold `_trapDomInt/Int32/Dec`
        // reports IntOverflow/Int32Overflow/DecimalOverflow before DomainBoundViolation!
        const [lJs, rJs] = this.emitExprsLeftToRight([expr.left, expr.right], stmts, scope, tryCtx);
        if (!hasInvs) {
          const b = this.exprExactDomainBounds(expr);
          if (b !== null && b.min >= dom.min && b.max <= dom.max && b.min >= repMin && b.max <= repMax) {
            const lb = this.exprExactDomainBounds(expr.left);
            const rb = this.exprExactDomainBounds(expr.right);
            const noNegZero = expr.op !== "*" || (lb !== null && lb.min >= 0n && rb !== null && rb.min >= 0n);
            const raw = `(${lJs} ${expr.op} ${rJs})`;
            if (dom.min >= MIN_INT32_BIG && dom.max <= MAX_INT32_BIG) {
              return noNegZero ? raw : `(${raw} | 0)`;
            }
            return noNegZero ? raw : `(${raw} + 0)`;
          }
        }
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
          const [aJs, nJs] = this.emitExprsLeftToRight([aExpr, nExpr], stmts, scope, tryCtx);
          if (!hasInvs) {
            const b = this.exprExactDomainBounds(expr);
            if (b !== null && b.min >= dom.min && b.max <= dom.max && b.min >= repMin && b.max <= repMax) {
              const ab = this.exprExactDomainBounds(aExpr);
              const nb = this.exprExactDomainBounds(nExpr);
              const noNegZero = ab !== null && ab.min >= 0n && nb !== null && nb.min >= 0n;
              return noNegZero ? `(${aJs} * ${nJs})` : `((${aJs} * ${nJs}) + 0)`;
            }
          }
          return `_narrow$${sym}(${aJs} * ${nJs})`;
        }
      }
    }
    return null;
  }

  /**
   * M1: Strict left-to-right CBV evaluation helper.
   * Whenever any later operand emits statements (`?`, `match`, blocks, `try`, traps via statements),
   * spills earlier non-trivial expressions into `const` temporaries in exact source order BEFORE
   * emitting the later operand's statements!
   */
  private isSafePureAtom(js: string): boolean {
    return (
      js === "undefined" ||
      js === "true" ||
      js === "false" ||
      /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?n?$/.test(js) ||
      /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(js)
    );
  }

  private emitExprsLeftToRight(
    exprs: readonly Expr[],
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string[] {
    if (exprs.length === 0) return [];
    if (exprs.length === 1) return [this.emitExpr(exprs[0]!, stmts, scope, tryCtx)];

    const emitted: Array<{ js: string; subStmts: string[] }> = [];
    let anyLaterHasStmts = false;
    for (const e of exprs) {
      const subStmts: string[] = [];
      const js = this.emitExpr(e, subStmts, scope, tryCtx);
      emitted.push({ js, subStmts });
    }
    // Find rightmost operand that emits statements.
    let lastStmtIdx = -1;
    for (let i = emitted.length - 1; i >= 0; i--) {
      if (emitted[i]!.subStmts.length > 0) {
        lastStmtIdx = i;
        anyLaterHasStmts = true;
        break;
      }
    }
    if (!anyLaterHasStmts) {
      return emitted.map((x) => x.js);
    }
    const results: string[] = [];
    for (let i = 0; i < emitted.length; i++) {
      const item = emitted[i]!;
      for (const s of item.subStmts) stmts.push(s);
      if (i < lastStmtIdx && !this.isSafePureAtom(item.js)) {
        const tmp = this.fresh("_cbv");
        stmts.push(`const ${tmp} = ${item.js};`);
        results.push(tmp);
      } else {
        results.push(item.js);
      }
    }
    return results;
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
          return `_val$${this.typeSymbol(this.checked.iface.moduleName, name)}`;
        }
        if (this.checked.iface.fns.has(name)) {
          return `_fn$${this.typeSymbol(this.checked.iface.moduleName, name)}$raw`;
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
          if (this.checked.iface.values.has(name)) return `_val$${this.typeSymbol(this.checked.iface.moduleName, name)}`;
          if (this.checked.iface.fns.has(name)) return `_fn$${this.typeSymbol(this.checked.iface.moduleName, name)}$raw`;
          return jsLocalIdent(name);
        }
        return this.emitQualifiedPath(segs, ty);
      }

      case "TupleExpr": {
        const elems = this.emitExprsLeftToRight(expr.elements, stmts, scope, tryCtx);
        return `[${elems.join(", ")}]`;
      }

      case "ArrayExpr": {
        const elems = this.emitExprsLeftToRight(expr.elements, stmts, scope, tryCtx);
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
        const [targetJs, idxJs] = this.emitExprsLeftToRight([expr.target, expr.index], stmts, scope, tryCtx);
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
          stmts.push(`if (${tmp} !== null && typeof ${tmp} === "object" && ${tmp}._fail === true) { ${tryCtx.errVar} = ${tmp}.error; break ${tryCtx.label}; }`);
        } else {
          stmts.push(`if (${tmp} !== null && typeof ${tmp} === "object" && ${tmp}._fail === true) return ${tmp};`);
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
    // B5: Check expected Error / ErrorSet / Adt / RoundingMode type BEFORE falling back to RoundingMode!
    if (ty?.kind === "RoundingMode" && name in ROUNDING_MODE_SMI) {
      return `${ROUNDING_MODE_SMI[name]}`;
    }
    if (ty?.kind === "Error") {
      const def = this.resolveErrorDef(ty.moduleName, ty.name);
      if (def?.variants.has(name)) {
        return `_Err$${this.typeSymbol(def.moduleName, def.name)}$${sanitizeSym(name)}`;
      }
    }
    if (ty?.kind === "ErrorSet") {
      for (const e of ty.errors) {
        const def = this.resolveErrorDef(e.moduleName, e.name);
        if (def?.variants.has(name)) {
          return `_Err$${this.typeSymbol(def.moduleName, def.name)}$${sanitizeSym(name)}`;
        }
      }
    }
    if (ty?.kind === "Adt") {
      const def = this.resolveAdtDef(ty.moduleName, ty.name);
      if (def?.variants.has(name)) {
        const key = `${def.moduleName}.${def.name}`;
        const sym = this.typeSymbol(def.moduleName, def.name);
        if (this.nullaryAdts.has(key)) {
          return `_C$${sym}$${sanitizeSym(name)}`;
        }
        return `_V$${sym}$${sanitizeSym(name)}`;
      }
    }
    for (const [eName, eDef] of this.checked.iface.errors) {
      const shape = eDef.variants.get(name);
      if (shape?.kind === "Nullary") {
        return `_Err$${this.typeSymbol(eDef.moduleName, eName)}$${sanitizeSym(name)}`;
      }
    }
    for (const [aName, aDef] of this.checked.iface.adts) {
      const shape = aDef.variants.get(name);
      if (shape?.kind === "Nullary") {
        const key = `${aDef.moduleName}.${aName}`;
        const sym = this.typeSymbol(aDef.moduleName, aName);
        return this.nullaryAdts.has(key)
          ? `_C$${sym}$${sanitizeSym(name)}`
          : `_V$${sym}$${sanitizeSym(name)}`;
      }
    }
    if (name in ROUNDING_MODE_SMI) {
      return `${ROUNDING_MODE_SMI[name]}`;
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
        const sym = this.typeSymbol(dom.moduleName, dom.name);
        if (last === "min") return `_Dom$${sym}$min`;
        if (last === "max") return `_Dom$${sym}$max`;
        if (last === "zero") {
          return dom.base.kind === "BigInt" || dom.base.kind === "DecimalBig" ? "0n" : "0";
        }
      }
      const err = this.checked.iface.errors.get(head);
      if (err?.variants.has(last)) {
        return `_Err$${this.typeSymbol(err.moduleName, head)}$${sanitizeSym(last)}`;
      }
      const adt = this.checked.iface.adts.get(head);
      if (adt?.variants.has(last)) {
        const key = `${adt.moduleName}.${head}`;
        const sym = this.typeSymbol(adt.moduleName, head);
        return this.nullaryAdts.has(key)
          ? `_C$${sym}$${sanitizeSym(last)}`
          : `_V$${sym}$${sanitizeSym(last)}`;
      }
      // M3: Check imported module value/fn/type reference (`Util.val`, `Util.fn`).
      const impModName = this.resolveImportedModuleName(head);
      if (impModName !== undefined) {
        const impMod = this.allModules.get(impModName);
        if (impMod?.iface.values.has(last)) {
          return `_val$${this.typeSymbol(impModName, last)}`;
        }
        if (impMod?.iface.fns.has(last)) {
          return `_fn$${this.typeSymbol(impModName, last)}$raw`;
        }
      }
    }
    // M3: Handle 3+ segments like `Math.Util.val` or `Money.Dir.Up` or `Money.Usd.min`
    if (segs.length >= 3) {
      const modCandidate = segs.slice(0, segs.length - 1).join(".");
      const impModName = this.resolveImportedModuleName(modCandidate);
      if (impModName !== undefined) {
        const impMod = this.allModules.get(impModName);
        if (impMod?.iface.values.has(last)) {
          return `_val$${this.typeSymbol(impModName, last)}`;
        }
        if (impMod?.iface.fns.has(last)) {
          return `_fn$${this.typeSymbol(impModName, last)}$raw`;
        }
      }
      const ownerModCandidate = segs.slice(0, segs.length - 2).join(".");
      const ownerName = segs[segs.length - 2]!;
      const resolvedOwnerMod = this.resolveImportedModuleName(ownerModCandidate);
      if (resolvedOwnerMod !== undefined) {
        const impMod = this.allModules.get(resolvedOwnerMod);
        const dom = impMod?.iface.domains.get(ownerName);
        if (dom !== undefined) {
          const sym = this.typeSymbol(dom.moduleName, dom.name);
          if (last === "min") return `_Dom$${sym}$min`;
          if (last === "max") return `_Dom$${sym}$max`;
          if (last === "zero") {
            return dom.base.kind === "BigInt" || dom.base.kind === "DecimalBig" ? "0n" : "0";
          }
        }
        const err = impMod?.iface.errors.get(ownerName);
        if (err?.variants.has(last)) {
          return `_Err$${this.typeSymbol(err.moduleName, err.name)}$${sanitizeSym(last)}`;
        }
        const adt = impMod?.iface.adts.get(ownerName);
        if (adt?.variants.has(last)) {
          const key = `${adt.moduleName}.${adt.name}`;
          const sym = this.typeSymbol(adt.moduleName, adt.name);
          return this.nullaryAdts.has(key)
            ? `_C$${sym}$${sanitizeSym(last)}`
            : `_V$${sym}$${sanitizeSym(last)}`;
        }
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
    if (this.flatFieldOverrides !== null && expr.target.kind === "VarExpr") {
      const fm = this.flatFieldOverrides.get(expr.target.name);
      const localVar = fm?.get(expr.field.name);
      if (localVar !== undefined) return localVar;
    }
    const qa = this.extractQualifiedAccess(expr);
    if (qa !== null && scope.lookup(qa.head) === undefined) {
      const { head, member: field } = qa;
      const dom = this.checked.iface.domains.get(head);
      if (dom !== undefined) {
        const sym = this.typeSymbol(dom.moduleName, dom.name);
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
        return `_Err$${this.typeSymbol(err.moduleName, head)}$${sanitizeSym(field)}`;
      }
      const adt = this.checked.iface.adts.get(head);
      if (adt?.variants.has(field)) {
        const key = `${adt.moduleName}.${head}`;
        const sym = this.typeSymbol(adt.moduleName, head);
        return this.nullaryAdts.has(key)
          ? `_C$${sym}$${sanitizeSym(field)}`
          : `_V$${sym}$${sanitizeSym(field)}`;
      }
      const impModName = this.resolveImportedModuleName(head);
      if (impModName !== undefined) {
        const impMod = this.allModules.get(impModName);
        if (impMod?.iface.values.has(field)) {
          return `_val$${this.typeSymbol(impModName, field)}`;
        }
        if (impMod?.iface.fns.has(field)) {
          return `_fn$${this.typeSymbol(impModName, field)}$raw`;
        }
      }
    }
    // Check 3+ segment module path as FieldExpr chain (e.g. `Money.Dir.Up`, `Money.Usd.min`)
    const segs = this.extractExprPathSegments(expr);
    if (segs !== null && segs.length >= 2 && scope.lookup(segs[0]!) === undefined) {
      const ownerModCandidate = segs.slice(0, segs.length - 2).join(".");
      const ownerName = segs[segs.length - 2]!;
      const last = segs[segs.length - 1]!;
      const resolvedOwnerMod = ownerModCandidate !== "" ? this.resolveImportedModuleName(ownerModCandidate) : undefined;
      if (resolvedOwnerMod !== undefined) {
        const impMod = this.allModules.get(resolvedOwnerMod);
        const dom = impMod?.iface.domains.get(ownerName);
        if (dom !== undefined) {
          const sym = this.typeSymbol(dom.moduleName, dom.name);
          if (last === "min") return `_Dom$${sym}$min`;
          if (last === "max") return `_Dom$${sym}$max`;
          if (last === "zero") {
            return dom.base.kind === "BigInt" || dom.base.kind === "DecimalBig" ? "0n" : "0";
          }
        }
        const err = impMod?.iface.errors.get(ownerName);
        if (err?.variants.has(last)) {
          return `_Err$${this.typeSymbol(err.moduleName, err.name)}$${sanitizeSym(last)}`;
        }
        const adt = impMod?.iface.adts.get(ownerName);
        if (adt?.variants.has(last)) {
          const key = `${adt.moduleName}.${adt.name}`;
          const sym = this.typeSymbol(adt.moduleName, adt.name);
          return this.nullaryAdts.has(key)
            ? `_C$${sym}$${sanitizeSym(last)}`
            : `_V$${sym}$${sanitizeSym(last)}`;
        }
      }
    }

    const targetJs = this.emitExpr(expr.target, stmts, scope, tryCtx);
    return propAccess(targetJs, mangleInternalField(expr.field.name));
  }

  private extractExprPathSegments(expr: Expr): string[] | null {
    if (expr.kind === "VarExpr") return [expr.name];
    if (expr.kind === "PathExpr") return expr.path.segments.map((s) => s.name);
    if (expr.kind === "FieldExpr") {
      const parent = this.extractExprPathSegments(expr.target);
      if (parent !== null) return [...parent, expr.field.name];
    }
    return null;
  }

  private emitRecordLit(
    expr: RecordLitExpr,
    stmts: string[],
    scope: LexicalScope,
    tryCtx: TryContext | null,
  ): string {
    const evalList: Expr[] = [];
    if (expr.spread !== null) evalList.push(expr.spread);
    for (const f of expr.fields) evalList.push(f.value);
    const evalJs = this.emitExprsLeftToRight(evalList, stmts, scope, tryCtx);
    let cursor = 0;
    const parts: string[] = [];
    if (expr.spread !== null) {
      parts.push(`...${evalJs[cursor++]!}`);
    }
    for (const f of expr.fields) {
      const mf = mangleInternalField(f.name.name);
      parts.push(`${mf}: ${evalJs[cursor++]!}`);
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

    let structDef: StructDef | undefined;
    if (ty?.kind === "Struct") {
      structDef = this.resolveStructDef(ty.moduleName, ty.name);
    }
    if (structDef === undefined && segs.length >= 2) {
      const impModName = this.resolveImportedModuleName(segs.slice(0, segs.length - 1).join("."));
      if (impModName !== undefined) {
        structDef = this.allModules.get(impModName)?.iface.structs.get(name);
      }
    }
    if (structDef === undefined) {
      structDef = this.checked.iface.structs.get(name);
    }
    if (structDef !== undefined && (ty === undefined || ty.kind === "Struct")) {
      const sym = this.typeSymbol(structDef.moduleName, structDef.name);
      const evalList: Expr[] = [];
      if (expr.spread !== null) evalList.push(expr.spread);
      for (const f of expr.fields) evalList.push(f.value);
      const evalJs = this.emitExprsLeftToRight(evalList, stmts, scope, tryCtx);
      let cursor = 0;
      let spreadJs: string | null = null;
      if (expr.spread !== null) {
        const sVal = evalJs[cursor++]!;
        if (/^[A-Za-z0-9_$]+$/.test(sVal)) {
          spreadJs = sVal;
        } else {
          spreadJs = this.fresh("_sp");
          stmts.push(`const ${spreadJs} = ${sVal};`);
        }
      }
      const overrides = new Map<string, string>();
      for (const f of expr.fields) {
        overrides.set(f.name.name, evalJs[cursor++]!);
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
      const vals = this.emitExprsLeftToRight(expr.fields.map((f) => f.value), stmts, scope, tryCtx);
      const overrides = new Map<string, string>();
      for (let i = 0; i < expr.fields.length; i++) {
        overrides.set(expr.fields[i]!.name.name, vals[i]!);
      }
      const args = [...shape.fields.keys()].map((fName) => overrides.get(fName)!);
      return `new _Err$${this.typeSymbol(errDef.moduleName, errDef.name)}$${sanitizeSym(variantName)}(${args.join(", ")})`;
    }

    const resolvedAdt = this.resolveRecordAdtVariant(segs, ty);
    if (resolvedAdt !== null) {
      const { adtDef, variantName, shape } = resolvedAdt;
      const vals = this.emitExprsLeftToRight(expr.fields.map((f) => f.value), stmts, scope, tryCtx);
      const overrides = new Map<string, string>();
      for (let i = 0; i < expr.fields.length; i++) {
        overrides.set(expr.fields[i]!.name.name, vals[i]!);
      }
      const args = [...shape.fields.keys()].map((fName) => overrides.get(fName)!);
      return `new _V$${this.typeSymbol(adtDef.moduleName, adtDef.name)}$${sanitizeSym(variantName)}(${args.join(", ")})`;
    }

    const vals = this.emitExprsLeftToRight(expr.fields.map((f) => f.value), stmts, scope, tryCtx);
    const entries = expr.fields.map((f, i) => `${mangleInternalField(f.name.name)}: ${vals[i]!}`);
    return `({ ${entries.join(", ")} })`;
  }

  private resolveRecordErrorVariant(
    segs: readonly string[],
    ty: Ty | undefined,
  ): { errDef: ErrorDef; variantName: string; shape: Extract<VariantShape, { kind: "Record" }> } | null {
    const vName = segs[segs.length - 1]!;
    if (segs.length >= 2) {
      const owner = segs[segs.length - 2]!;
      const modPrefix = segs.slice(0, segs.length - 2).join(".");
      if (modPrefix !== "") {
        const impMod = this.allModules.get(this.resolveImportedModuleName(modPrefix) ?? modPrefix);
        const errDef = impMod?.iface.errors.get(owner);
        const shape = errDef?.variants.get(vName);
        if (errDef !== undefined && shape?.kind === "Record") return { errDef, variantName: vName, shape };
      }
      const errDef = this.checked.iface.errors.get(owner);
      const shape = errDef?.variants.get(vName);
      if (errDef !== undefined && shape?.kind === "Record") {
        return { errDef, variantName: vName, shape };
      }
    }
    if (ty?.kind === "Error") {
      const errDef = this.resolveErrorDef(ty.moduleName, ty.name);
      const shape = errDef?.variants.get(vName);
      if (errDef !== undefined && shape?.kind === "Record") {
        return { errDef, variantName: vName, shape };
      }
    }
    if (ty?.kind === "ErrorSet") {
      for (const e of ty.errors) {
        const errDef = this.resolveErrorDef(e.moduleName, e.name);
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
      const modPrefix = segs.slice(0, segs.length - 2).join(".");
      if (modPrefix !== "") {
        const impMod = this.allModules.get(this.resolveImportedModuleName(modPrefix) ?? modPrefix);
        const adtDef = impMod?.iface.adts.get(owner);
        const shape = adtDef?.variants.get(vName);
        if (adtDef !== undefined && shape?.kind === "Record") return { adtDef, variantName: vName, shape };
      }
      const adtDef = this.checked.iface.adts.get(owner);
      const shape = adtDef?.variants.get(vName);
      if (adtDef !== undefined && shape?.kind === "Record") {
        return { adtDef, variantName: vName, shape };
      }
    }
    if (ty?.kind === "Adt") {
      const adtDef = this.resolveAdtDef(ty.moduleName, ty.name);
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
    const [lJs, rJs] = this.emitExprsLeftToRight([expr.left, expr.right], stmts, scope, tryCtx);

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
        const sym = this.typeSymbol(domDef.moduleName, domDef.name);
        const prefix = `_narrow$${sym}(`;
        if (argVal.startsWith(prefix)) return argVal;
        return `${prefix}${argVal})`;
      }

      if (modOrDom === "Decimal") return this.emitDecimalCall(member, expr.args, stmts, scope, tryCtx);
      if (modOrDom === "Array") return this.emitArrayCall(member, expr.args, stmts, scope, tryCtx);
      if (modOrDom === "ArrayBuilder") {
        // M10: Scoped ArrayBuilder methods (`ArrayBuilder.push(b, x)`, `ArrayBuilder.len(b)`).
        this.need("arrayBuilder");
        if (member === "push") {
          const [bJs, vJs] = this.emitExprsLeftToRight(
            [this.getPositionalArg(expr.args, 0), this.getPositionalArg(expr.args, 1)],
            stmts, scope, tryCtx,
          );
          return `${bJs}.push(${vJs})`;
        }
        if (member === "len") {
          const bJs = this.emitExpr(this.getPositionalArg(expr.args, 0), stmts, scope, tryCtx);
          return `${bJs}.len()`;
        }
        throw new Error(`Unsupported ArrayBuilder builtin: ArrayBuilder.${member}`);
      }
      if (modOrDom === "Text") return this.emitTextCall(member, expr.args, stmts, scope, tryCtx);
      if (modOrDom === "Int") return this.emitIntCall(member, expr.args, stmts, scope, tryCtx);
      if (modOrDom === "Float64" && member === "total_cmp") {
        this.need("float64TotalCmp");
        const [lhs, rhs] = this.emitExprsLeftToRight(
          [this.getArg(expr.args, "lhs", 0), this.getArg(expr.args, "rhs", 1)],
          stmts, scope, tryCtx,
        );
        return `_float64TotalCmp(${lhs}, ${rhs})`;
      }

      const errDef = this.checked.iface.errors.get(modOrDom);
      if (errDef?.variants.has(member)) {
        const argsJs = this.emitExprsLeftToRight(expr.args.map((a) => this.argExpr(a)), stmts, scope, tryCtx);
        return `new _Err$${this.typeSymbol(errDef.moduleName, errDef.name)}$${sanitizeSym(member)}(${argsJs.join(", ")})`;
      }
      const adtDef = this.checked.iface.adts.get(modOrDom);
      if (adtDef?.variants.has(member)) {
        const argsJs = this.emitExprsLeftToRight(expr.args.map((a) => this.argExpr(a)), stmts, scope, tryCtx);
        return `new _V$${this.typeSymbol(adtDef.moduleName, adtDef.name)}$${sanitizeSym(member)}(${argsJs.join(", ")})`;
      }

      // M3: Qualified call to imported module function (`Util.add_one(x)`).
      const impModName = this.resolveImportedModuleName(modOrDom);
      if (impModName !== undefined) {
        const impMod = this.allModules.get(impModName);
        const impSig = impMod?.iface.fns.get(member);
        if (impSig !== undefined) {
          const ordered = this.orderCallArgsForSig(impSig, expr.args);
          const argsJs = this.emitExprsLeftToRight(ordered, stmts, scope, tryCtx);
          return `_fn$${this.typeSymbol(impModName, member)}$raw(${argsJs.join(", ")})`;
        }
      }
    }

    // M3: Multi-segment qualified call (`Math.Util.add_one(x)`, `Money.Usd.from_decimal(x)`, `Money.Err.Bad(x)`).
    const calleeSegs = this.extractExprPathSegments(expr.callee);
    if (calleeSegs !== null && calleeSegs.length >= 3 && scope.lookup(calleeSegs[0]!) === undefined) {
      const last = calleeSegs[calleeSegs.length - 1]!;
      const modCandidate = calleeSegs.slice(0, calleeSegs.length - 1).join(".");
      const impModName = this.resolveImportedModuleName(modCandidate);
      if (impModName !== undefined) {
        const impMod = this.allModules.get(impModName);
        const impSig = impMod?.iface.fns.get(last);
        if (impSig !== undefined) {
          const ordered = this.orderCallArgsForSig(impSig, expr.args);
          const argsJs = this.emitExprsLeftToRight(ordered, stmts, scope, tryCtx);
          return `_fn$${this.typeSymbol(impModName, last)}$raw(${argsJs.join(", ")})`;
        }
      }
      const ownerModCandidate = calleeSegs.slice(0, calleeSegs.length - 2).join(".");
      const ownerName = calleeSegs[calleeSegs.length - 2]!;
      const ownerMod = this.resolveImportedModuleName(ownerModCandidate);
      if (ownerMod !== undefined) {
        const impMod = this.allModules.get(ownerMod);
        const domDef = impMod?.iface.domains.get(ownerName);
        if (domDef !== undefined && (last === "from_decimal" || last === "from_int")) {
          const innerExpr = this.getPositionalArg(expr.args, 0);
          const argVal = this.emitExpr(innerExpr, stmts, scope, tryCtx);
          return `_narrow$${this.typeSymbol(domDef.moduleName, domDef.name)}(${argVal})`;
        }
        const errDef = impMod?.iface.errors.get(ownerName);
        if (errDef?.variants.has(last)) {
          const argsJs = this.emitExprsLeftToRight(expr.args.map((a) => this.argExpr(a)), stmts, scope, tryCtx);
          return `new _Err$${this.typeSymbol(errDef.moduleName, errDef.name)}$${sanitizeSym(last)}(${argsJs.join(", ")})`;
        }
        const adtDef = impMod?.iface.adts.get(ownerName);
        if (adtDef?.variants.has(last)) {
          const argsJs = this.emitExprsLeftToRight(expr.args.map((a) => this.argExpr(a)), stmts, scope, tryCtx);
          return `new _V$${this.typeSymbol(adtDef.moduleName, adtDef.name)}$${sanitizeSym(last)}(${argsJs.join(", ")})`;
        }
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
        const eDef = this.resolveErrorDef(ty.moduleName, ty.name);
        if (eDef?.variants.has(name)) {
          const argsJs = this.emitExprsLeftToRight(expr.args.map((a) => this.argExpr(a)), stmts, scope, tryCtx);
          return `new _Err$${this.typeSymbol(eDef.moduleName, eDef.name)}$${sanitizeSym(name)}(${argsJs.join(", ")})`;
        }
      }
      if (ty?.kind === "Adt") {
        const aDef = this.resolveAdtDef(ty.moduleName, ty.name);
        if (aDef?.variants.has(name)) {
          const argsJs = this.emitExprsLeftToRight(expr.args.map((a) => this.argExpr(a)), stmts, scope, tryCtx);
          return `new _V$${this.typeSymbol(aDef.moduleName, aDef.name)}$${sanitizeSym(name)}(${argsJs.join(", ")})`;
        }
      }
      for (const [eName, eDef] of this.checked.iface.errors) {
        if (eDef.variants.get(name)?.kind === "Tuple") {
          const argsJs = this.emitExprsLeftToRight(expr.args.map((a) => this.argExpr(a)), stmts, scope, tryCtx);
          return `new _Err$${this.typeSymbol(eDef.moduleName, eName)}$${sanitizeSym(name)}(${argsJs.join(", ")})`;
        }
      }
      for (const [aName, aDef] of this.checked.iface.adts) {
        if (aDef.variants.get(name)?.kind === "Tuple") {
          const argsJs = this.emitExprsLeftToRight(expr.args.map((a) => this.argExpr(a)), stmts, scope, tryCtx);
          return `new _V$${this.typeSymbol(aDef.moduleName, aName)}$${sanitizeSym(name)}(${argsJs.join(", ")})`;
        }
      }
      if (this.checked.iface.fns.has(name)) {
        const ordered = this.orderCallArgsForFn(name, expr.args);
        const argsJs = this.emitExprsLeftToRight(ordered, stmts, scope, tryCtx);
        return `_fn$${this.typeSymbol(this.checked.iface.moduleName, name)}$raw(${argsJs.join(", ")})`;
      }
    }

    const nonInvArgs = expr.args.filter((a) => a.kind !== "FoldInvariantArg").map((a) => this.argExpr(a));
    const [calleeJs, ...argsJs] = this.emitExprsLeftToRight([expr.callee, ...nonInvArgs], stmts, scope, tryCtx);
    return `(${calleeJs})(${argsJs.join(", ")})`;
  }

  private orderCallArgsForSig(
    sig: { readonly params: readonly { readonly name: string }[] },
    args: readonly CallArg[],
  ): Expr[] {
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

  private orderCallArgsForFn(fnName: string, args: readonly CallArg[]): Expr[] {
    const sig = this.checked.iface.fns.get(fnName);
    if (sig === undefined) {
      return args.filter((a) => a.kind !== "FoldInvariantArg").map((a) => this.argExpr(a));
    }
    return this.orderCallArgsForSig(sig, args);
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
      const [aJs, nJs] = this.emitExprsLeftToRight([aExpr, nExpr], stmts, scope, tryCtx);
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

      const [aJs, bJs, roundJs] = this.emitExprsLeftToRight([aExpr, bExpr, roundExpr], stmts, scope, tryCtx);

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
        const [xsJs, iJs] = this.emitExprsLeftToRight(
          [this.getPositionalArg(args, 0), this.getPositionalArg(args, 1)],
          stmts, scope, tryCtx,
        );
        return `_arrGet(${xsJs}, ${iJs})`;
      }
      case "set": {
        this.need("arrSet");
        const [xsJs, iJs, vJs] = this.emitExprsLeftToRight(
          [this.getPositionalArg(args, 0), this.getPositionalArg(args, 1), this.getArg(args, "value", 2)],
          stmts, scope, tryCtx,
        );
        return `_arrSet(${xsJs}, ${iJs}, ${vJs})`;
      }
      case "push": {
        this.need("arrPush");
        const [xsJs, vJs] = this.emitExprsLeftToRight(
          [this.getPositionalArg(args, 0), this.getArg(args, "value", 1)],
          stmts, scope, tryCtx,
        );
        return `_arrPush(${xsJs}, ${vJs})`;
      }
      case "concat": {
        this.need("arrConcat");
        const [xsJs, ysJs] = this.emitExprsLeftToRight(
          [this.getPositionalArg(args, 0), this.getArg(args, "ys", 1)],
          stmts, scope, tryCtx,
        );
        return `_arrConcat(${xsJs}, ${ysJs})`;
      }
      case "slice": {
        this.need("arrSlice");
        const [xsJs, sJs, eJs] = this.emitExprsLeftToRight(
          [this.getPositionalArg(args, 0), this.getArg(args, "start", 1), this.getArg(args, "end", 2)],
          stmts, scope, tryCtx,
        );
        return `_arrSlice(${xsJs}, ${sJs}, ${eJs})`;
      }
      case "fold": {
        const itemsExpr = this.getPositionalArg(args, 0);
        const initExpr = this.getArg(args, "init", 1);
        const stepExpr = this.getArg(args, "step", args.length - 1);

        // Should-Fix #1: Left-to-right CBV spilling so `Array.fold(xs(z: 0), init: f()?, ...)` traps DivByZero first!
        const isInlineLambda = stepExpr.kind === "LambdaExpr" && stepExpr.params.length === 2;
        const evalList = isInlineLambda ? [itemsExpr, initExpr] : [itemsExpr, initExpr, stepExpr];
        const evalJs = this.emitExprsLeftToRight(evalList, stmts, scope, tryCtx);
        const itemsJs = evalJs[0]!;
        const initJs = evalJs[1]!;
        const arrTmp = /^[A-Za-z0-9_$]+$/.test(itemsJs) ? itemsJs : this.fresh("_arr");
        if (arrTmp !== itemsJs) stmts.push(`const ${arrTmp} = ${itemsJs};`);

        const accTmp = this.fresh("_acc");
        const idxTmp = this.fresh("_i");
        const lenTmp = this.fresh("_len");
        stmts.push(`let ${accTmp} = ${initJs};`);

        if (isInlineLambda) {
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
          const fnTmp = this.fresh("_step");
          stmts.push(`const ${fnTmp} = ${evalJs[2]!};`);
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
        const [xsJs, xJs] = this.emitExprsLeftToRight(
          [this.getPositionalArg(args, 0), this.getPositionalArg(args, 1)],
          stmts, scope, tryCtx,
        );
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
      case "build": {
        // M10: Scoped `Array.build` with private `#items` detached on finish!
        this.need("arrayBuilder");
        const cbJs = this.emitExpr(this.getPositionalArg(args, 0), stmts, scope, tryCtx);
        return `_arrayBuild(${cbJs})`;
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
        const [lhs, rhs] = this.emitExprsLeftToRight(
          [this.getArg(args, "lhs", 0), this.getArg(args, "rhs", 1)],
          stmts, scope, tryCtx,
        );
        return `_textCompareScalar(${lhs}, ${rhs})`;
      }
      case "compare_utf16": {
        this.need("textCompareUtf16");
        const [lhs, rhs] = this.emitExprsLeftToRight(
          [this.getArg(args, "lhs", 0), this.getArg(args, "rhs", 1)],
          stmts, scope, tryCtx,
        );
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
    const [lhs, rhs] = this.emitExprsLeftToRight(
      [this.getArg(args, "lhs", 0), this.getArg(args, "rhs", 1)],
      stmts, scope, tryCtx,
    );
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
    const bodyVal = this.emitExpr(expr.body, bodyStmts, loopScope, tryCtx);
    for (const s of bodyStmts) stmts.push(`  ${s}`);
    // B6: Always emit non-trivial tail expression of `for` loop body for side effects/traps!
    if (bodyVal !== "undefined" && !/^[A-Za-z0-9_$]+$/.test(bodyVal)) {
      stmts.push(`  ${bodyVal};`);
    }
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

  private emitSwitchCond(valExpr: string, scrutTy: Ty, test: SwitchTest, contractMode = false): string {
    switch (test.kind) {
      case "Bool":
        return test.value ? `${valExpr} === true` : `${valExpr} === false`;
      case "Int": {
        const base = this.unwrapDomain(scrutTy);
        if (contractMode) {
          if (base?.kind === "WrapInt32") {
            return `BigInt.asIntN(32, BigInt(${valExpr})) === ${BigInt.asIntN(32, test.value)}n`;
          }
          return `BigInt(${valExpr}) === ${test.value}n`;
        }
        if (base?.kind === "BigInt") return `${valExpr} === ${test.value}n`;
        // M1: Canonicalize WrapInt32 switch tests to signed 32-bit so 4294967295 matches -1!
        if (base?.kind === "WrapInt32") {
          return `${valExpr} === ${Number(BigInt.asIntN(32, test.value))}`;
        }
        return `${valExpr} === ${test.value}`;
      }
      case "Decimal": {
        const base = this.unwrapDomain(scrutTy);
        if (contractMode || base?.kind === "DecimalBig") {
          const parsed = parseDecimalBigLiteral(test.raw);
          const c = test.negative && parsed.coeff !== 0n ? -parsed.coeff : parsed.coeff;
          return `${contractMode ? `BigInt(${valExpr})` : valExpr} === ${c}n`;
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
            // N4: Qualify ErrorSet `instanceof` with full module prefix so imported & same-named errors never clash!
            return `(${valExpr} instanceof _Err$${this.typeSymbol(test.ownerModule, test.ownerName)} && ${valExpr}._tag === ${tag})`;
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
      case "MatchExpr":
        return true;
      case "FieldExpr":
      case "TupleIndexExpr":
        return this.contractExprMayTrapWD(expr.target);
      case "PipeExpr":
        return this.contractExprMayTrapWD(expr.left) || this.contractExprMayTrapWD(expr.right);
      case "CallExpr": {
        const qa = this.extractQualifiedAccess(expr.callee);
        if (qa !== null) {
          const isTotalBuiltin =
            (qa.head === "Array" && qa.member === "len") ||
            (qa.head === "Text" &&
              (qa.member === "is_empty" ||
                qa.member === "utf16_len" ||
                qa.member === "utf8_byte_len" ||
                qa.member === "scalar_count" ||
                qa.member === "compare_scalar" ||
                qa.member === "compare_utf16"));
          if (isTotalBuiltin) {
            return expr.args.some(
              (a) => a.kind !== "FoldInvariantArg" && this.contractExprMayTrapWD(a.value),
            );
          }
        }
        return true;
      }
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
      case "StructLitExpr": {
        const segs = expr.path.segments.map((s) => s.name);
        const name = segs[segs.length - 1]!;
        const ty = this.checked.exprTypes.get(expr);
        const structDef = ty?.kind === "Struct"
          ? this.resolveStructDef(ty.moduleName, ty.name)
          : this.checked.iface.structs.get(name);
        if (
          structDef !== undefined &&
          structDef.decl.invariants.length > 0 &&
          `${structDef.moduleName}.${structDef.name}` !== this.emittingInvariantForStruct
        ) return true;
        return (
          (expr.spread !== null && this.contractExprMayTrapWD(expr.spread)) ||
          expr.fields.some((f) => this.contractExprMayTrapWD(f.value))
        );
      }
      case "RecordLitExpr":
        return (
          (expr.spread !== null && this.contractExprMayTrapWD(expr.spread)) ||
          expr.fields.some((f) => this.contractExprMayTrapWD(f.value))
        );
      case "TupleExpr":
      case "ArrayExpr":
        return expr.elements.some((e) => this.contractExprMayTrapWD(e));
      default:
        return false;
    }
  }

  private queueContractFn(mod: CheckedModule, fnDecl: FnDecl): string {
    const modName = mod.iface.moduleName;
    const key = `${modName}.${fnDecl.name.name}`;
    const sym = `_c$${this.typeSymbol(modName, fnDecl.name.name)}`;
    if (!this.queuedContractFns.has(key)) {
      this.queuedContractFns.add(key);
      this.contractFnQueue.push({ mod, fnDecl });
    }
    return sym;
  }

  private drainContractFnQueue(): void {
    while (this.contractFnQueue.length > 0) {
      const { mod, fnDecl } = this.contractFnQueue.shift()!;
      if (fnDecl.body === null) continue;
      const savedChecked = this.checked;
      this.checked = mod;
      this.buildImportAliases(mod);

      const sym = `_c$${this.typeSymbol(mod.iface.moduleName, fnDecl.name.name)}`;
      const sig = mod.fnSigs.get(fnDecl);
      const env = new Map<string, { js: string; ty: Ty; isBig?: boolean; isNum?: boolean }>();
      const params: string[] = [];
      const unused = { n: 0 };
      for (let i = 0; i < fnDecl.params.length; i++) {
        const p = fnDecl.params[i]!;
        const pJs = jsLocalIdent(p.name.name, unused);
        params.push(pJs);
        const pTy = sig?.params[i]?.type ?? { kind: "Int" as const };
        env.set(p.name.name, { js: pJs, ty: pTy, isBig: this.isExactBigCapableTy(pTy), isNum: false });
      }
      // N3: Inside `_c$fn`, enforce callee's own `requires` AND return domain/invariant checks (throwing `_WD`)!
      const fnLines: string[] = [`function ${sym}(${params.join(", ")}) {`];
      for (const req of fnDecl.requires) {
        this.need("contractWD");
        fnLines.push(`  if (!(${this.emitContractExpr(req, env, false)})) throw _WD;`);
      }
      const retTy = sig?.returnType;
      const forceRetBig = retTy !== undefined && this.isExactBigCapableTy(retTy);
      const bodyJs = this.emitContractExpr(fnDecl.body, env, forceRetBig);
      if (retTy?.kind === "Domain") {
        const dDef = this.resolveDomainDef(retTy.moduleName, retTy.name);
        const dSym = this.typeSymbol(retTy.moduleName, retTy.name);
        this.need("contractWD");
        fnLines.push(`  const _ret = ${bodyJs};`);
        fnLines.push(`  if (!(_ret >= ${retTy.min}n && _ret <= ${retTy.max}n)) throw _WD;`);
        if (dDef !== undefined && dDef.decl.invariants.length > 0) {
          const invArg =
            dDef.base.kind === "BigInt" || dDef.base.kind === "DecimalBig" ? "_ret" : "Number(_ret)";
          fnLines.push(`  if (!_checkDomInv$${dSym}(${invArg})) throw _WD;`);
        }
        fnLines.push(`  return _ret;`);
      } else if (retTy?.kind === "Opaque") {
        const oDef = this.resolveOpaqueDef(retTy.moduleName, retTy.name);
        if (oDef !== undefined && oDef.decl.invariants.length > 0) {
          this.need("contractWD");
          fnLines.push(`  const _ret = ${bodyJs};`);
          fnLines.push(`  if (!_checkOpInv$${this.typeSymbol(retTy.moduleName, retTy.name)}(_ret)) throw _WD;`);
          fnLines.push(`  return _ret;`);
        } else {
          fnLines.push(`  return ${bodyJs};`);
        }
      } else if (retTy?.kind === "Struct") {
        const sDef = this.resolveStructDef(retTy.moduleName, retTy.name);
        if (sDef !== undefined && sDef.decl.invariants.length > 0) {
          this.need("contractWD");
          fnLines.push(`  const _ret = ${bodyJs};`);
          fnLines.push(`  if (!_checkInvC$${this.typeSymbol(retTy.moduleName, retTy.name)}(_ret)) throw _WD;`);
          fnLines.push(`  return _ret;`);
        } else {
          fnLines.push(`  return ${bodyJs};`);
        }
      } else {
        fnLines.push(`  return ${bodyJs};`);
      }
      fnLines.push(`}`);
      this.contractFnChunks.push(fnLines.join("\n"));

      this.checked = savedChecked;
      this.buildImportAliases(savedChecked);
    }
  }

  private isExactBigCapableTy(ty: Ty | undefined): boolean {
    const u = this.unwrapOpaqueAndDomain(ty);
    if (u === undefined) return false;
    return (
      u.kind === "Int" ||
      u.kind === "Int32" ||
      u.kind === "WrapInt32" ||
      u.kind === "BigInt" ||
      u.kind === "Decimal53" ||
      u.kind === "DecimalBig"
    );
  }

  private isFloatTy(ty: Ty | undefined): boolean {
    const u = this.unwrapOpaqueAndDomain(ty);
    return u?.kind === "Float64" || u?.kind === "FiniteFloat";
  }

  private emitContractExpr(
    expr: Expr,
    env: ReadonlyMap<string, { js: string; ty: Ty; isBig?: boolean; isNum?: boolean }>,
    forceBig = false,
  ): string {
    switch (expr.kind) {
      case "ParenExpr":
        return `(${this.emitContractExpr(expr.inner, env, forceBig)})`;
      case "BoolLitExpr":
        return expr.value ? "true" : "false";
      case "IntLitExpr": {
        const ty = this.unwrapOpaqueAndDomain(this.inferContractTy(expr, env));
        const big = parseIntDigitsToBigInt(expr.digits);
        if (forceBig || ty?.kind === "BigInt") {
          if (ty?.kind === "WrapInt32") return `${BigInt.asIntN(32, big)}n`;
          return `${big}n`;
        }
        if (ty?.kind === "WrapInt32") {
          return `${Number(BigInt.asIntN(32, big))}`;
        }
        if (big < MIN_SAFE_INT_BIG || big > MAX_SAFE_INT_BIG) return `${big}n`;
        return `${Number(big)}`;
      }
      case "DecimalLitExpr": {
        const big = BigInt(expr.intPart + expr.fracPart);
        const ty = this.unwrapOpaqueAndDomain(this.inferContractTy(expr, env));
        if (forceBig || ty?.kind === "DecimalBig" || big > MAX_SAFE_INT_BIG) {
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
        if (bound !== undefined) {
          if (forceBig && this.isExactBigCapableTy(bound.ty) && !bound.isBig) {
            return `BigInt(${bound.js})`;
          }
          return bound.js;
        }
        const ctor = this.resolveNullaryCtor(expr.name, this.checked.exprTypes.get(expr));
        if (ctor !== null) return ctor;
        if (this.checked.iface.values.has(expr.name)) {
          const vJs = `_val$${this.typeSymbol(this.checked.iface.moduleName, expr.name)}`;
          const vTy = this.checked.iface.values.get(expr.name)?.type;
          if (forceBig && this.isExactBigCapableTy(vTy)) return `BigInt(${vJs})`;
          return vJs;
        }
        if (this.checked.iface.fns.has(expr.name)) {
          const fnDecl = this.emittedFns.get(`${this.checked.iface.moduleName}.${expr.name}`);
          if (fnDecl !== undefined) return this.queueContractFn(this.checked, fnDecl);
        }
        return jsLocalIdent(expr.name);
      }
      case "PathExpr": {
        const segs = expr.path.segments.map((s) => s.name);
        if (segs.length === 1) {
          const bound = env.get(segs[0]!);
          if (bound !== undefined) {
            if (forceBig && this.isExactBigCapableTy(bound.ty) && !bound.isBig) {
              return `BigInt(${bound.js})`;
            }
            return bound.js;
          }
        }
        const js = this.emitQualifiedPath(segs, this.checked.exprTypes.get(expr));
        if (forceBig && this.isExactBigCapableTy(this.checked.exprTypes.get(expr))) {
          return `BigInt(${js})`;
        }
        return js;
      }
      case "FieldExpr": {
        if (this.flatFieldOverrides !== null && expr.target.kind === "VarExpr") {
          const fm = this.flatFieldOverrides.get(expr.target.name);
          const localVar = fm?.get(expr.field.name);
          if (localVar !== undefined) {
            const fTy = this.inferContractTy(expr, env);
            if (forceBig && this.isExactBigCapableTy(fTy)) {
              return `BigInt(${localVar})`;
            }
            return localVar;
          }
        }
        const qa = this.extractQualifiedAccess(expr);
        if (qa !== null && !env.has(qa.head)) {
          const dom = this.checked.iface.domains.get(qa.head);
          if (dom !== undefined) {
            const sym = this.typeSymbol(dom.moduleName, dom.name);
            const isBigDom = forceBig || dom.base.kind === "BigInt" || dom.base.kind === "DecimalBig";
            if (qa.member === "min") return isBigDom ? `BigInt(_Dom$${sym}$min)` : `_Dom$${sym}$min`;
            if (qa.member === "max") return isBigDom ? `BigInt(_Dom$${sym}$max)` : `_Dom$${sym}$max`;
            if (qa.member === "zero") return isBigDom ? "0n" : "0";
          }
          if (qa.head === "Int" && qa.member === "MAX") return forceBig ? "9007199254740991n" : "9007199254740991";
          if (qa.head === "Int" && qa.member === "MIN") return forceBig ? "-9007199254740991n" : "-9007199254740991";
          if (qa.head === "Int32" && qa.member === "MAX") return forceBig ? "2147483647n" : "2147483647";
          if (qa.head === "Int32" && qa.member === "MIN") return forceBig ? "-2147483648n" : "-2147483648";
          if (qa.head === "Array" && qa.member === "MAX_LEN") return forceBig ? "4294967295n" : "4294967295";
          const adt = this.checked.iface.adts.get(qa.head);
          if (adt?.variants.has(qa.member)) {
            const key = `${adt.moduleName}.${adt.name}`;
            const sym = this.typeSymbol(adt.moduleName, adt.name);
            return this.nullaryAdts.has(key) ? `_C$${sym}$${sanitizeSym(qa.member)}` : `_V$${sym}$${sanitizeSym(qa.member)}`;
          }
          // N4: Resolve imported module top-level `let` in contracts (e.g. `Money.lim`)!
          const impModName = this.resolveImportedModuleName(qa.head);
          if (impModName !== undefined) {
            const impMod = this.allModules.get(impModName);
            const impVal = impMod?.iface.values.get(qa.member);
            if (impVal !== undefined) {
              const vJs = `_val$${this.typeSymbol(impModName, qa.member)}`;
              return forceBig && this.isExactBigCapableTy(impVal.type) ? `BigInt(${vJs})` : vJs;
            }
          }
        }
        // N4: Resolve 3+ segment chains in contracts (`A.Money.lim`, `Money.Usd.max`, `Money.Dir.Up`)!
        const segs = this.extractExprPathSegments(expr);
        if (segs !== null && segs.length >= 2 && !env.has(segs[0]!)) {
          const last = segs[segs.length - 1]!;
          const modCand = segs.slice(0, segs.length - 1).join(".");
          const impModForVal = this.resolveImportedModuleName(modCand);
          if (impModForVal !== undefined) {
            const impMod = this.allModules.get(impModForVal);
            const impVal = impMod?.iface.values.get(last);
            if (impVal !== undefined) {
              const vJs = `_val$${this.typeSymbol(impModForVal, last)}`;
              return forceBig && this.isExactBigCapableTy(impVal.type) ? `BigInt(${vJs})` : vJs;
            }
          }
          if (segs.length >= 3) {
            const ownerModCand = segs.slice(0, segs.length - 2).join(".");
            const ownerName = segs[segs.length - 2]!;
            const resolvedOwnerMod = this.resolveImportedModuleName(ownerModCand);
            if (resolvedOwnerMod !== undefined) {
              const impMod = this.allModules.get(resolvedOwnerMod);
              const dom = impMod?.iface.domains.get(ownerName);
              if (dom !== undefined) {
                const sym = this.typeSymbol(dom.moduleName, dom.name);
                const isBigDom = forceBig || dom.base.kind === "BigInt" || dom.base.kind === "DecimalBig";
                if (last === "min") return isBigDom ? `BigInt(_Dom$${sym}$min)` : `_Dom$${sym}$min`;
                if (last === "max") return isBigDom ? `BigInt(_Dom$${sym}$max)` : `_Dom$${sym}$max`;
                if (last === "zero") return isBigDom ? "0n" : "0";
              }
              const adt = impMod?.iface.adts.get(ownerName);
              if (adt?.variants.has(last)) {
                const key = `${adt.moduleName}.${adt.name}`;
                const sym = this.typeSymbol(adt.moduleName, adt.name);
                return this.nullaryAdts.has(key) ? `_C$${sym}$${sanitizeSym(last)}` : `_V$${sym}$${sanitizeSym(last)}`;
              }
            }
          }
        }
        const tJs = this.emitContractExpr(expr.target, env, false);
        const fJs = propAccess(tJs, mangleInternalField(expr.field.name));
        const fTy = this.inferContractTy(expr, env);
        if (forceBig && this.isExactBigCapableTy(fTy)) {
          return `BigInt(${fJs})`;
        }
        return fJs;
      }
      case "TupleIndexExpr": {
        const elJs = `${this.emitContractExpr(expr.target, env, false)}[${expr.index}]`;
        if (forceBig && this.isExactBigCapableTy(this.inferContractTy(expr, env))) {
          return `BigInt(${elJs})`;
        }
        return elJs;
      }
      case "IndexExpr": {
        this.need("contractWD");
        const arr = this.emitContractExpr(expr.target, env, false);
        const idx = this.emitContractExpr(expr.index, env, false);
        const elJs = `((_a, _i) => { const _k = Number(_i); if (_k < 0 || _k >= _a.length) throw _WD; return _a[_k]; })(${arr}, ${idx})`;
        if (forceBig && this.isExactBigCapableTy(this.inferContractTy(expr, env))) {
          return `BigInt(${elJs})`;
        }
        return elJs;
      }
      case "TupleExpr":
      case "ArrayExpr":
        return `[${expr.elements.map((e) => this.emitContractExpr(e, env, forceBig && this.isExactBigCapableTy(this.inferContractTy(e, env)))).join(", ")}]`;
      case "RecordLitExpr": {
        const parts: string[] = [];
        if (expr.spread !== null) parts.push(`...${this.emitContractExpr(expr.spread, env, false)}`);
        for (const f of expr.fields) {
          parts.push(`${mangleInternalField(f.name.name)}: ${this.emitContractExpr(f.value, env, false)}`);
        }
        return `({ ${parts.join(", ")} })`;
      }
      case "StructLitExpr": {
        const segs = expr.path.segments.map((s) => s.name);
        const name = segs[segs.length - 1]!;
        const ty = this.checked.exprTypes.get(expr);
        const structDef = ty?.kind === "Struct"
          ? this.resolveStructDef(ty.moduleName, ty.name)
          : this.checked.iface.structs.get(name);
        if (structDef !== undefined && (ty === undefined || ty.kind === "Struct")) {
          const sym = this.typeSymbol(structDef.moduleName, structDef.name);
          const overrides = new Map<string, string>();
          for (const f of expr.fields) {
            overrides.set(f.name.name, this.emitContractExpr(f.value, env, false));
          }
          const spreadJs = expr.spread !== null ? this.emitContractExpr(expr.spread, env, false) : null;
          const args = structDef.fieldOrder.map((fName) =>
            overrides.get(fName) ?? propAccess(spreadJs!, mangleInternalField(fName)),
          );
          if (
            structDef.decl.invariants.length > 0 &&
            `${structDef.moduleName}.${structDef.name}` !== this.emittingInvariantForStruct
          ) {
            this.need("contractWD");
            return `((_s) => { if (!_checkInvC$${sym}(_s)) throw _WD; return _s; })(new _S$${sym}(${args.join(", ")}))`;
          }
          return `new _S$${sym}(${args.join(", ")})`;
        }
        const resolvedAdt = this.resolveRecordAdtVariant(segs, ty);
        if (resolvedAdt !== null) {
          const overrides = new Map<string, string>();
          for (const f of expr.fields) {
            overrides.set(f.name.name, this.emitContractExpr(f.value, env, false));
          }
          const args = [...resolvedAdt.shape.fields.keys()].map((fName) => overrides.get(fName)!);
          return `new _V$${this.typeSymbol(resolvedAdt.adtDef.moduleName, resolvedAdt.adtDef.name)}$${sanitizeSym(resolvedAdt.variantName)}(${args.join(", ")})`;
        }
        const entries = expr.fields.map(
          (f) => `${mangleInternalField(f.name.name)}: ${this.emitContractExpr(f.value, env, false)}`,
        );
        return `({ ${entries.join(", ")} })`;
      }
      case "UnaryExpr": {
        const opTy = this.unwrapOpaqueAndDomain(this.inferContractTy(expr.operand, env));
        if (expr.op === "!") return `!(${this.emitContractExpr(expr.operand, env, false)})`;
        if (this.isFloatTy(opTy)) {
          return `(-(${this.emitContractExpr(expr.operand, env, false)}))`;
        }
        // B7: Uniform exact BigInt negation (with exact 32-bit wrapping for WrapInt32)!
        const innerBig = this.emitContractBigInt(expr.operand, env);
        if (opTy?.kind === "WrapInt32") {
          return `BigInt.asIntN(32, -(${innerBig}))`;
        }
        return `(-(${innerBig}))`;
      }
      case "BinaryExpr": {
        if (expr.op === "&&" || expr.op === "||") {
          return `((${this.emitContractExpr(expr.left, env, false)}) ${expr.op} (${this.emitContractExpr(expr.right, env, false)}))`;
        }
        if (expr.op === "++") {
          return `((${this.emitContractExpr(expr.left, env, false)}) + (${this.emitContractExpr(expr.right, env, false)}))`;
        }

        const leftTy = this.unwrapOpaqueAndDomain(this.inferContractTy(expr.left, env));
        const rightTy = this.unwrapOpaqueAndDomain(this.inferContractTy(expr.right, env));

        if (
          expr.op === "+" ||
          expr.op === "-" ||
          expr.op === "*" ||
          expr.op === "/" ||
          expr.op === "%"
        ) {
          if (this.isFloatTy(leftTy)) {
            const lJs = this.emitContractExpr(expr.left, env, false);
            const rJs = this.emitContractExpr(expr.right, env, false);
            return `((${lJs}) ${expr.op} (${rJs}))`;
          }
          // Fast exact path: when NOT in forceBig mode and interval bounds PROVE all intermediates
          // stay strictly inside [-2^53+1, 2^53-1] (and no BigInt/DecimalBig/WrapInt32 types), emit
          // zero-alloc native number arithmetic (mathematically identical to MathInt/BigInt!).
          if (!forceBig && this.contractExprProvenSafeNumber(expr, env)) {
            const lJs = this.emitContractExpr(expr.left, env, false);
            const rJs = this.emitContractExpr(expr.right, env, false);
            if (expr.op === "/") { this.need("cIntDiv"); return `_cIntDiv(${lJs}, ${rJs})`; }
            if (expr.op === "%") { this.need("cIntRem"); return `_cIntRem(${lJs}, ${rJs})`; }
            return `((${lJs}) ${expr.op} (${rJs}))`;
          }
          // B7: Uniform exact BigInt arithmetic for ALL Int/Int32/WrapInt32/BigInt/Decimal53/DecimalBig!
          const lBig = this.emitContractBigInt(expr.left, env);
          const rBig = this.emitContractBigInt(expr.right, env);
          if (leftTy?.kind === "WrapInt32") {
            if (expr.op === "/") { this.need("cW32BigDiv"); return `_cW32BigDiv(${lBig}, ${rBig})`; }
            if (expr.op === "%") { this.need("cW32BigRem"); return `_cW32BigRem(${lBig}, ${rBig})`; }
            return `BigInt.asIntN(32, (${lBig}) ${expr.op} (${rBig}))`;
          }
          if (expr.op === "/") { this.need("cBigDiv"); return `_cBigDiv(${lBig}, ${rBig})`; }
          if (expr.op === "%") { this.need("cBigRem"); return `_cBigRem(${lBig}, ${rBig})`; }
          return `((${lBig}) ${expr.op} (${rBig}))`;
        }

        if (
          expr.op === "<" ||
          expr.op === "<=" ||
          expr.op === ">" ||
          expr.op === ">=" ||
          expr.op === "==" ||
          expr.op === "!="
        ) {
          const isText = leftTy?.kind === "Text";
          if (isText && (expr.op === "<" || expr.op === "<=" || expr.op === ">" || expr.op === ">=")) {
            this.need("textCompareScalar");
            return `(_textCompareScalar(${this.emitContractExpr(expr.left, env, false)}, ${this.emitContractExpr(expr.right, env, false)}) ${expr.op} 0)`;
          }
          const isExactNumeric =
            !this.isFloatTy(leftTy) &&
            (this.isExactBigCapableTy(leftTy) || this.isExactBigCapableTy(rightTy));
          // N3: Purely type-driven BigInt selection! Zero fragile syntax heuristics.
          const bothProvenSafe =
            !forceBig &&
            this.contractExprProvenSafeNumber(expr.left, env) &&
            this.contractExprProvenSafeNumber(expr.right, env);
          if (isExactNumeric && !bothProvenSafe) {
            const lBig = this.emitContractBigInt(expr.left, env);
            const rBig = this.emitContractBigInt(expr.right, env);
            const op = expr.op === "==" ? "===" : expr.op === "!=" ? "!==" : expr.op;
            return `((${lBig}) ${op} (${rBig}))`;
          }
          const lJs = this.emitContractExpr(expr.left, env, false);
          const rJs = this.emitContractExpr(expr.right, env, false);
          if (expr.op === "==" || expr.op === "!=") {
            const rawLeftTy = this.inferContractTy(expr.left, env);
            if (!this.isPrimitiveEqTy(rawLeftTy)) {
              this.need("cEq");
              const eq = `_cEq(${lJs}, ${rJs})`;
              return expr.op === "==" ? eq : `!(${eq})`;
            }
            const jsOp = expr.op === "==" ? "===" : "!==";
            return `((${lJs}) ${jsOp} (${rJs}))`;
          }
          return `((${lJs}) ${expr.op} (${rJs}))`;
        }
        return `((${this.emitContractExpr(expr.left, env, false)}) ${expr.op} (${this.emitContractExpr(expr.right, env, false)}))`;
      }
      case "CallExpr": {
        const qa = this.extractQualifiedAccess(expr.callee);
        if (qa !== null && !env.has(qa.head)) {
          const mod = qa.head;
          const fn = qa.member;
          if (mod === "Text") {
            if (fn === "is_empty") return `(${this.emitContractExpr(this.getPositionalArg(expr.args, 0), env, false)}.length === 0)`;
            if (fn === "utf16_len") {
              const e = `${this.emitContractExpr(this.getPositionalArg(expr.args, 0), env, false)}.length`;
              return forceBig ? `BigInt(${e})` : e;
            }
            if (fn === "utf8_byte_len") {
              this.need("textUtf8ByteLen");
              const e = `_textUtf8ByteLen(${this.emitContractExpr(this.getPositionalArg(expr.args, 0), env, false)})`;
              return forceBig ? `BigInt(${e})` : e;
            }
            if (fn === "scalar_count") {
              this.need("textScalarCount");
              const e = `_textScalarCount(${this.emitContractExpr(this.getPositionalArg(expr.args, 0), env, false)})`;
              return forceBig ? `BigInt(${e})` : e;
            }
            if (fn === "compare_scalar") {
              this.need("textCompareScalar");
              const e = `_textCompareScalar(${this.emitContractExpr(this.getArg(expr.args, "lhs", 0), env, false)}, ${this.emitContractExpr(this.getArg(expr.args, "rhs", 1), env, false)})`;
              return forceBig ? `BigInt(${e})` : e;
            }
            if (fn === "compare_utf16") {
              this.need("textCompareUtf16");
              const e = `_textCompareUtf16(${this.emitContractExpr(this.getArg(expr.args, "lhs", 0), env, false)}, ${this.emitContractExpr(this.getArg(expr.args, "rhs", 1), env, false)})`;
              return forceBig ? `BigInt(${e})` : e;
            }
          }
          if (mod === "Array") {
            if (fn === "len") {
              const e = `${this.emitContractExpr(this.getPositionalArg(expr.args, 0), env, false)}.length`;
              return forceBig ? `BigInt(${e})` : e;
            }
            if (fn === "get") {
              this.need("contractWD");
              const arrJs = this.emitContractExpr(this.getPositionalArg(expr.args, 0), env, false);
              const idxJs = this.emitContractExpr(this.getPositionalArg(expr.args, 1), env, false);
              const el = `((_a, _i) => { const _k = Number(_i); if (_k < 0 || _k >= _a.length) throw _WD; return _a[_k]; })(${arrJs}, ${idxJs})`;
              return forceBig && this.isExactBigCapableTy(this.inferContractTy(expr, env)) ? `BigInt(${el})` : el;
            }
            if (fn === "contains") {
              this.need("cEq");
              const arrJs = this.emitContractExpr(this.getPositionalArg(expr.args, 0), env, false);
              const xJs = this.emitContractExpr(this.getPositionalArg(expr.args, 1), env, false);
              return `((_a, _x) => { for (let _i = 0; _i < _a.length; _i++) if (_cEq(_a[_i], _x)) return true; return false; })(${arrJs}, ${xJs})`;
            }
            if (fn === "all") {
              const arrJs = this.emitContractExpr(this.getPositionalArg(expr.args, 0), env, false);
              const predExpr = this.getPositionalArg(expr.args, 1);
              if (predExpr.kind === "LambdaExpr" && predExpr.params.length === 1) {
                const pName = predExpr.params[0]!.name.name;
                const pJs = this.fresh("_ce");
                const subEnv = new Map(env);
                const arrTy = this.unwrapOpaqueAndDomain(this.inferContractTy(this.getPositionalArg(expr.args, 0), env));
                const elTy: Ty = arrTy?.kind === "Array" ? arrTy.element : { kind: "Int" };
                subEnv.set(pName, { js: pJs, ty: elTy });
                const bodyJs = this.emitContractExpr(predExpr.body, subEnv, false);
                return `((_a) => { for (let _i = 0; _i < _a.length; _i++) { const ${pJs} = _a[_i]; if (!(${bodyJs})) return false; } return true; })(${arrJs})`;
              }
              const predJs = this.emitContractExpr(predExpr, env, false);
              return `((_a, _p) => { for (let _i = 0; _i < _a.length; _i++) if (!_p(_a[_i])) return false; return true; })(${arrJs}, ${predJs})`;
            }
            if (fn === "sum_by" || fn === "prefix_sum_by") {
              this.need("contractWD");
              const arrExpr = this.getPositionalArg(expr.args, 0);
              const arrJs = this.emitContractExpr(arrExpr, env, false);
              const isPrefix = fn === "prefix_sum_by";
              const kJs = isPrefix ? this.emitContractBigInt(this.getPositionalArg(expr.args, 1), env) : null;
              const fnExpr = isPrefix ? this.getPositionalArg(expr.args, 2) : this.getPositionalArg(expr.args, 1);
              const arrTy = this.unwrapOpaqueAndDomain(this.inferContractTy(arrExpr, env));
              const elTy: Ty = arrTy?.kind === "Array" ? arrTy.element : { kind: "Int" };
              let itemSumJs: string;
              let pBind = "_el";
              if (fnExpr.kind === "LambdaExpr" && fnExpr.params.length === 1) {
                const subEnv = new Map(env);
                pBind = this.fresh("_ce");
                subEnv.set(fnExpr.params[0]!.name.name, { js: pBind, ty: elTy });
                itemSumJs = this.emitContractBigInt(fnExpr.body, subEnv);
              } else {
                const fJs = this.emitContractExpr(fnExpr, env, false);
                itemSumJs = `BigInt((${fJs})(${pBind}))`;
              }
              if (isPrefix) {
                return `((_a, _k) => { if (_k < 0n || _k > BigInt(_a.length)) throw _WD; let _s = 0n; const _n = Number(_k); for (let _i = 0; _i < _n; _i++) { const ${pBind} = _a[_i]; _s += ${itemSumJs}; } return _s; })(${arrJs}, ${kJs})`;
              }
              return `((_a) => { let _s = 0n; for (let _i = 0; _i < _a.length; _i++) { const ${pBind} = _a[_i]; _s += ${itemSumJs}; } return _s; })(${arrJs})`;
            }
          }
          if (mod === "Int") {
            if (fn === "div_euclid") {
              this.need("cBigDivEuclid");
              return `_cBigDivEuclid(${this.emitContractBigInt(this.getArg(expr.args, "lhs", 0), env)}, ${this.emitContractBigInt(this.getArg(expr.args, "rhs", 1), env)})`;
            }
            if (fn === "rem_euclid") {
              this.need("cBigRemEuclid");
              return `_cBigRemEuclid(${this.emitContractBigInt(this.getArg(expr.args, "lhs", 0), env)}, ${this.emitContractBigInt(this.getArg(expr.args, "rhs", 1), env)})`;
            }
          }
          if (mod === "Decimal") {
            if (fn === "mul_int") {
              return `((${this.emitContractBigInt(this.getPositionalArg(expr.args, 0), env)}) * (${this.emitContractBigInt(this.getPositionalArg(expr.args, 1), env)}))`;
            }
            if (fn === "mul" || fn === "div") {
              const aExpr = this.getPositionalArg(expr.args, 0);
              const bExpr = fn === "mul" ? this.getPositionalArg(expr.args, 1) : this.getArg(expr.args, "divisor", 1);
              const toExpr = this.getArg(expr.args, "to", 2);
              const roundExpr = this.getArg(expr.args, "round", 3);
              const aTy = this.unwrapOpaqueAndDomain(this.inferContractTy(aExpr, env));
              const bTy = this.unwrapOpaqueAndDomain(this.inferContractTy(bExpr, env));
              const sA = aTy?.kind === "Decimal53" || aTy?.kind === "DecimalBig" ? aTy.scale : 2;
              const sB = bTy?.kind === "Decimal53" || bTy?.kind === "DecimalBig" ? bTy.scale : 2;
              const sOut = toExpr.kind === "IntLitExpr" ? Number(toExpr.digits) : 2;
              const helper = fn === "mul" ? "cDecMul" : "cDecDiv";
              this.need(helper);
              return `_${helper}(${this.emitContractBigInt(aExpr, env)}, ${sA}, ${this.emitContractBigInt(bExpr, env)}, ${sB}, ${sOut}, ${this.emitContractExpr(roundExpr, env, false)})`;
            }
          }
          const domDef = this.checked.iface.domains.get(mod);
          if (domDef !== undefined && (fn === "from_decimal" || fn === "from_int")) {
            this.need("contractWD");
            const vJs = this.emitContractBigInt(this.getPositionalArg(expr.args, 0), env);
            const sym = this.typeSymbol(domDef.moduleName, domDef.name);
            const invChk = domDef.decl.invariants.length > 0
              ? `if (!_checkDomInv$${sym}(${domDef.base.kind === "BigInt" || domDef.base.kind === "DecimalBig" ? "_v" : "Number(_v)"})) throw _WD; `
              : "";
            return `((_v) => { if (_v < ${domDef.min}n || _v > ${domDef.max}n) throw _WD; ${invChk}return _v; })(${vJs})`;
          }
          const adtDef = this.checked.iface.adts.get(mod);
          if (adtDef?.variants.has(fn)) {
            const argsJs = expr.args.map((a) => this.emitContractExpr(this.argExpr(a), env, false));
            return `new _V$${this.typeSymbol(adtDef.moduleName, adtDef.name)}$${sanitizeSym(fn)}(${argsJs.join(", ")})`;
          }
          const impModName = this.resolveImportedModuleName(mod);
          if (impModName !== undefined) {
            const impMod = this.allModules.get(impModName);
            const fnDecl = this.emittedFns.get(`${impModName}.${fn}`);
            const impSig = impMod?.iface.fns.get(fn);
            if (impMod !== undefined && fnDecl !== undefined && impSig !== undefined) {
              const cSym = this.queueContractFn(impMod, fnDecl);
              const ordered = this.orderCallArgsForSig(impSig, expr.args);
              const argsJs = ordered.map((a, i) =>
                this.emitContractExpr(a, env, this.isExactBigCapableTy(impSig.params[i]?.type)),
              );
              return `${cSym}(${argsJs.join(", ")})`;
            }
          }
        }
        const calleeSegs = this.extractExprPathSegments(expr.callee);
        if (calleeSegs !== null && calleeSegs.length >= 3 && !env.has(calleeSegs[0]!)) {
          const last = calleeSegs[calleeSegs.length - 1]!;
          const ownerModCand = calleeSegs.slice(0, calleeSegs.length - 2).join(".");
          const ownerName = calleeSegs[calleeSegs.length - 2]!;
          const ownerMod = this.resolveImportedModuleName(ownerModCand);
          if (ownerMod !== undefined) {
            const impMod = this.allModules.get(ownerMod);
            const domDef = impMod?.iface.domains.get(ownerName);
            if (domDef !== undefined && (last === "from_decimal" || last === "from_int")) {
              this.need("contractWD");
              const vJs = this.emitContractBigInt(this.getPositionalArg(expr.args, 0), env);
              const sym = this.typeSymbol(domDef.moduleName, domDef.name);
              const invChk = domDef.decl.invariants.length > 0
                ? `if (!_checkDomInv$${sym}(${domDef.base.kind === "BigInt" || domDef.base.kind === "DecimalBig" ? "_v" : "Number(_v)"})) throw _WD; `
                : "";
              return `((_v) => { if (_v < ${domDef.min}n || _v > ${domDef.max}n) throw _WD; ${invChk}return _v; })(${vJs})`;
            }
            const adtDef = impMod?.iface.adts.get(ownerName);
            if (adtDef?.variants.has(last)) {
              const argsJs = expr.args.map((a) => this.emitContractExpr(this.argExpr(a), env, false));
              return `new _V$${this.typeSymbol(adtDef.moduleName, adtDef.name)}$${sanitizeSym(last)}(${argsJs.join(", ")})`;
            }
          }
        }
        const simpleName =
          expr.callee.kind === "VarExpr"
            ? expr.callee.name
            : expr.callee.kind === "PathExpr" && expr.callee.path.segments.length === 1
              ? expr.callee.path.segments[0]!.name
              : null;
        if (simpleName !== null && !env.has(simpleName)) {
          const exprTy = this.checked.exprTypes.get(expr);
          if (exprTy?.kind === "Adt") {
            const aDef = this.resolveAdtDef(exprTy.moduleName, exprTy.name);
            if (aDef?.variants.has(simpleName)) {
              const argsJs = expr.args.map((a) => this.emitContractExpr(this.argExpr(a), env, false));
              return `new _V$${this.typeSymbol(aDef.moduleName, aDef.name)}$${sanitizeSym(simpleName)}(${argsJs.join(", ")})`;
            }
          }
          for (const [aName, aDef] of this.checked.iface.adts) {
            if (aDef.variants.get(simpleName)?.kind === "Tuple") {
              const argsJs = expr.args.map((a) => this.emitContractExpr(this.argExpr(a), env, false));
              return `new _V$${this.typeSymbol(aDef.moduleName, aName)}$${sanitizeSym(simpleName)}(${argsJs.join(", ")})`;
            }
          }
          const fnDecl = this.emittedFns.get(`${this.checked.iface.moduleName}.${simpleName}`);
          const sig = this.checked.iface.fns.get(simpleName);
          if (fnDecl !== undefined && sig !== undefined) {
            // B7: Emit and call contract-mode `_c$fn` helper (uniform BigInt exact math)!
            const cSym = this.queueContractFn(this.checked, fnDecl);
            const ordered = this.orderCallArgsForFn(simpleName, expr.args);
            const argsJs = ordered.map((a, i) =>
              this.emitContractExpr(a, env, this.isExactBigCapableTy(sig.params[i]?.type)),
            );
            return `${cSym}(${argsJs.join(", ")})`;
          }
        }
        const calleeJs = this.emitContractExpr(expr.callee, env, false);
        const argsJs = expr.args
          .filter((a) => a.kind !== "FoldInvariantArg")
          .map((a) => this.emitContractExpr(this.argExpr(a), env, false));
        return `(${calleeJs})(${argsJs.join(", ")})`;
      }
      case "PipeExpr": {
        const lhsArg: CallArg = { kind: "PositionalArg", value: expr.left, span: expr.left.span };
        const synth: CallExpr =
          expr.right.kind === "CallExpr"
            ? { kind: "CallExpr", callee: expr.right.callee, args: [lhsArg, ...expr.right.args], trailingBlock: null, span: expr.span }
            : { kind: "CallExpr", callee: expr.right, args: [lhsArg], trailingBlock: null, span: expr.span };
        return this.emitContractExpr(synth, env, forceBig);
      }
      case "IfExpr": {
        const c = this.emitContractExpr(expr.condition, env, false);
        const t = this.emitContractExpr(expr.thenBranch, env, forceBig);
        const e = expr.elseBranch !== null ? this.emitContractExpr(expr.elseBranch, env, forceBig) : "true";
        return `((${c}) ? (${t}) : (${e}))`;
      }
      case "BlockExpr": {
        const nextEnv = new Map(env);
        const bodyLines: string[] = [];
        for (const s of expr.stmts) {
          if (s.kind === "LetStmt") {
            const vTy = this.checked.exprTypes.get(s.value) ?? { kind: "Int" as const };
            const useBig = this.isExactBigCapableTy(vTy) && forceBig;
            const valJs = this.emitContractExpr(s.value, nextEnv, useBig);
            if (s.pattern.kind === "VarPat") {
              const tmp = this.fresh("_cl");
              const isNum = !useBig && this.contractExprProvenSafeNumber(s.value, nextEnv);
              bodyLines.push(`const ${tmp} = ${valJs};`);
              nextEnv.set(s.pattern.name.name, { js: tmp, ty: vTy, isBig: useBig, isNum });
            } else {
              const bindPat = (pat: Pattern, srcJs: string, patTy: Ty | undefined): void => {
                if (pat.kind === "VarPat") {
                  const tmp = this.fresh("_cl");
                  bodyLines.push(`const ${tmp} = ${srcJs};`);
                  nextEnv.set(pat.name.name, { js: tmp, ty: patTy ?? { kind: "Int" }, isBig: false, isNum: false });
                } else if (pat.kind === "TuplePat") {
                  const t = this.fresh("_ct");
                  bodyLines.push(`const ${t} = ${srcJs};`);
                  for (let i = 0; i < pat.elements.length; i++) {
                    const eTy = patTy?.kind === "Tuple" ? patTy.elements[i] : undefined;
                    bindPat(pat.elements[i]!, `${t}[${i}]`, eTy);
                  }
                } else if (pat.kind === "RecordPat") {
                  const t = this.fresh("_cr");
                  bodyLines.push(`const ${t} = ${srcJs};`);
                  for (const f of pat.fields) {
                    const fTy = patTy?.kind === "Record" ? patTy.fields.get(f.name.name) : undefined;
                    bindPat(f.pattern, propAccess(t, mangleInternalField(f.name.name)), fTy);
                  }
                } else if (pat.kind === "ConstructorPat" && pat.payload !== null) {
                  const t = this.fresh("_cc");
                  bodyLines.push(`const ${t} = ${srcJs};`);
                  if (pat.payload.kind === "Tuple") {
                    for (let i = 0; i < pat.payload.args.length; i++) {
                      bindPat(pat.payload.args[i]!, `${t}._${i}`, undefined);
                    }
                  } else {
                    for (const f of pat.payload.fields) {
                      bindPat(f.pattern, propAccess(t, mangleInternalField(f.name.name)), undefined);
                    }
                  }
                }
              };
              bindPat(s.pattern, valJs, vTy);
            }
          }
        }
        const tailJs = expr.tail !== null ? this.emitContractExpr(expr.tail, nextEnv, forceBig) : "undefined";
        if (bodyLines.length === 0) return tailJs;
        return `(() => { ${bodyLines.join(" ")} return ${tailJs}; })()`;
      }
      case "MatchExpr": {
        const compiled = this.checked.compiledMatches.get(expr);
        if (compiled !== undefined) {
          const scrutTmp = this.fresh("_cm");
          const scrutJs = this.emitContractExpr(expr.scrutinee, env, false);
          const outTmp = this.fresh("_cmr");
          const lines: string[] = [`const ${scrutTmp} = ${scrutJs};`, `let ${outTmp};`];
          const emitTree = (tree: DecisionTree, curEnv: ReadonlyMap<string, { js: string; ty: Ty; isBig?: boolean; isNum?: boolean }>): void => {
            if (tree.kind === "Fail") {
              this.need("contractWD");
              lines.push(`throw _WD;`);
              return;
            }
            if (tree.kind === "Leaf") {
              if (tree.isUnreachable) {
                this.need("contractWD");
                lines.push(`throw _WD;`);
                return;
              }
              const armEnv = new Map(curEnv);
              for (const b of tree.bindings) {
                const bTmp = this.fresh("_cb");
                lines.push(`const ${bTmp} = ${this.emitAccessPath(scrutTmp, b.path)};`);
                armEnv.set(b.name, { js: bTmp, ty: b.type });
              }
              const armVal = this.emitContractExpr(expr.arms[tree.armIndex]!.body, armEnv, forceBig);
              lines.push(`${outTmp} = ${armVal};`);
              return;
            }
            const valJs = this.emitAccessPath(scrutTmp, tree.path);
            const swTmp = this.fresh("_csw");
            lines.push(`const ${swTmp} = ${valJs};`);
            for (let i = 0; i < tree.branches.length; i++) {
              const br = tree.branches[i]!;
              const cond = this.emitSwitchCond(swTmp, tree.scrutineeType, br.test, true);
              lines.push(`${i === 0 ? "if" : "} else if"} (${cond}) {`);
              emitTree(br.subtree, curEnv);
            }
            if (tree.defaultBranch !== null) {
              if (tree.branches.length > 0) {
                lines.push(`} else {`);
                emitTree(tree.defaultBranch, curEnv);
                lines.push(`}`);
              } else {
                emitTree(tree.defaultBranch, curEnv);
              }
            } else if (tree.branches.length > 0) {
              this.need("contractWD");
              lines.push(`} else { throw _WD; }`);
            }
          };
          emitTree(compiled.tree, env);
          return `(() => { ${lines.join(" ")} return ${outTmp}; })()`;
        }
        this.need("contractWD");
        return `(() => { throw _WD; })()`;
      }
      case "LambdaExpr": {
        const subEnv = new Map(env);
        const ps = expr.params.map((p) => {
          const pn = this.fresh("_cp");
          subEnv.set(p.name.name, { js: pn, ty: { kind: "Int" } });
          return pn;
        });
        return `(${ps.join(", ")}) => (${this.emitContractExpr(expr.body, subEnv, false)})`;
      }
      default: {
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
    env: ReadonlyMap<string, { js: string; ty: Ty; isBig?: boolean; isNum?: boolean }>,
  ): string {
    switch (expr.kind) {
      case "ParenExpr":
        return `(${this.emitContractBigInt(expr.inner, env)})`;
      case "IntLitExpr":
        return `${parseIntDigitsToBigInt(expr.digits)}n`;
      case "DecimalLitExpr":
        return `${BigInt(expr.intPart + expr.fracPart)}n`;
      case "UnaryExpr":
        if (expr.op === "-") {
          const opTy = this.unwrapOpaqueAndDomain(this.inferContractTy(expr.operand, env));
          const inner = this.emitContractBigInt(expr.operand, env);
          return opTy?.kind === "WrapInt32" ? `BigInt.asIntN(32, -(${inner}))` : `(-(${inner}))`;
        }
        break;
      case "BinaryExpr": {
        const lTy = this.unwrapOpaqueAndDomain(this.inferContractTy(expr.left, env));
        if (expr.op === "+" || expr.op === "-" || expr.op === "*") {
          const inner = `((${this.emitContractBigInt(expr.left, env)}) ${expr.op} (${this.emitContractBigInt(expr.right, env)}))`;
          return lTy?.kind === "WrapInt32" ? `BigInt.asIntN(32, ${inner})` : inner;
        }
        if (expr.op === "/" || expr.op === "%") {
          if (lTy?.kind === "WrapInt32") {
            const h = expr.op === "/" ? "cW32BigDiv" : "cW32BigRem";
            this.need(h);
            return `_${h}(${this.emitContractBigInt(expr.left, env)}, ${this.emitContractBigInt(expr.right, env)})`;
          }
          const h = expr.op === "/" ? "cBigDiv" : "cBigRem";
          this.need(h);
          return `_${h}(${this.emitContractBigInt(expr.left, env)}, ${this.emitContractBigInt(expr.right, env)})`;
        }
        break;
      }
      default:
        break;
    }
    const js = this.emitContractExpr(expr, env, true);
    if (
      /^-?(?:0|[1-9][0-9]*)n$/.test(js) ||
      js.startsWith("BigInt(") ||
      js.startsWith("BigInt.asIntN(") ||
      js.startsWith("_cBig") ||
      js.startsWith("_cW32Big") ||
      js.startsWith("_cDec")
    ) {
      return js;
    }
    return `BigInt(${js})`;
  }

  private contractExprIsProvenNumTarget(
    expr: Expr,
    env: ReadonlyMap<string, { js: string; ty: Ty; isBig?: boolean; isNum?: boolean }>,
  ): boolean {
    switch (expr.kind) {
      case "ParenExpr":
        return this.contractExprIsProvenNumTarget(expr.inner, env);
      case "VarExpr": {
        const b = env.get(expr.name);
        if (b !== undefined) return b.isNum === true && !b.isBig;
        return this.checked.iface.values.has(expr.name);
      }
      case "FieldExpr": {
        const qa = this.extractQualifiedAccess(expr);
        if (qa !== null && !env.has(qa.head)) {
          const impModName = this.resolveImportedModuleName(qa.head);
          if (impModName !== undefined && this.allModules.get(impModName)?.iface.values.has(qa.member)) {
            return true;
          }
        }
        return this.contractExprIsProvenNumTarget(expr.target, env);
      }
      case "TupleIndexExpr":
        return this.contractExprIsProvenNumTarget(expr.target, env);
      default:
        return false;
    }
  }

  private contractExprProvenSafeNumber(
    expr: Expr,
    env: ReadonlyMap<string, { js: string; ty: Ty; isBig?: boolean; isNum?: boolean }>,
  ): boolean {
    const b = this.contractIntBounds(expr, env);
    if (b === null || b.isBigIntTy || b.isWrap32) return false;
    return b.min >= MIN_SAFE_INT_BIG && b.max <= MAX_SAFE_INT_BIG;
  }

  private contractIntBounds(
    expr: Expr,
    env: ReadonlyMap<string, { js: string; ty: Ty; isBig?: boolean; isNum?: boolean }>,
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
        if (inner.min < MIN_SAFE_INT_BIG || inner.max > MAX_SAFE_INT_BIG) return null;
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
        if (l.min < MIN_SAFE_INT_BIG || l.max > MAX_SAFE_INT_BIG || r.min < MIN_SAFE_INT_BIG || r.max > MAX_SAFE_INT_BIG) {
          return null;
        }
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
          default:
            return null;
        }
      }
      case "VarExpr": {
        const b = env.get(expr.name);
        if (b !== undefined) {
          if (b.isBig || b.isNum !== true) return null;
          return this.tyToIntBounds(b.ty);
        }
        return this.tyToIntBounds(this.inferContractTy(expr, env));
      }
      case "CallExpr": {
        const qa = this.extractQualifiedAccess(expr.callee);
        if (qa !== null && !env.has(qa.head)) {
          if (
            (qa.head === "Array" && qa.member === "len") ||
            (qa.head === "Text" &&
              (qa.member === "utf16_len" || qa.member === "utf8_byte_len" || qa.member === "scalar_count"))
          ) {
            return { min: 0n, max: 4294967295n, hasArithmetic: false, isBigIntTy: false, isWrap32: false };
          }
        }
        return null;
      }
      case "FieldExpr": {
        if (this.flatFieldOverrides !== null && expr.target.kind === "VarExpr") {
          const fm = this.flatFieldOverrides.get(expr.target.name);
          const localVar = fm?.get(expr.field.name);
          if (localVar !== undefined) {
            return this.tyToIntBounds(this.inferContractTy(expr, env));
          }
        }
        const qa = this.extractQualifiedAccess(expr);
        if (qa !== null && !env.has(qa.head)) {
          const dom = this.checked.iface.domains.get(qa.head);
          if (dom !== undefined) {
            const isBig = dom.base.kind === "BigInt" || dom.base.kind === "DecimalBig";
            if (qa.member === "min") return { min: dom.min, max: dom.min, hasArithmetic: false, isBigIntTy: isBig, isWrap32: false };
            if (qa.member === "max") return { min: dom.max, max: dom.max, hasArithmetic: false, isBigIntTy: isBig, isWrap32: false };
            if (qa.member === "zero") return { min: 0n, max: 0n, hasArithmetic: false, isBigIntTy: isBig, isWrap32: false };
          }
          if (qa.head === "Int32" && qa.member === "MAX") return { min: MAX_INT32_BIG, max: MAX_INT32_BIG, hasArithmetic: false, isBigIntTy: false, isWrap32: false };
          if (qa.head === "Int32" && qa.member === "MIN") return { min: MIN_INT32_BIG, max: MIN_INT32_BIG, hasArithmetic: false, isBigIntTy: false, isWrap32: false };
          if (qa.head === "Int" && qa.member === "MAX") return { min: MAX_SAFE_INT_BIG, max: MAX_SAFE_INT_BIG, hasArithmetic: false, isBigIntTy: false, isWrap32: false };
          if (qa.head === "Int" && qa.member === "MIN") return { min: MIN_SAFE_INT_BIG, max: MIN_SAFE_INT_BIG, hasArithmetic: false, isBigIntTy: false, isWrap32: false };
          const impModName = this.resolveImportedModuleName(qa.head);
          if (impModName !== undefined) {
            const impVal = this.allModules.get(impModName)?.iface.values.get(qa.member);
            if (impVal !== undefined) return this.tyToIntBounds(impVal.type);
          }
        }
        const segs = this.extractExprPathSegments(expr);
        if (segs !== null && segs.length >= 3 && !env.has(segs[0]!)) {
          const last = segs[segs.length - 1]!;
          const ownerName = segs[segs.length - 2]!;
          const ownerMod = this.resolveImportedModuleName(segs.slice(0, segs.length - 2).join("."));
          if (ownerMod !== undefined) {
            const dom = this.allModules.get(ownerMod)?.iface.domains.get(ownerName);
            if (dom !== undefined) {
              const isBig = dom.base.kind === "BigInt" || dom.base.kind === "DecimalBig";
              if (last === "min") return { min: dom.min, max: dom.min, hasArithmetic: false, isBigIntTy: isBig, isWrap32: false };
              if (last === "max") return { min: dom.max, max: dom.max, hasArithmetic: false, isBigIntTy: isBig, isWrap32: false };
              if (last === "zero") return { min: 0n, max: 0n, hasArithmetic: false, isBigIntTy: isBig, isWrap32: false };
            }
          }
        }
        if (!this.contractExprIsProvenNumTarget(expr.target, env)) return null;
        return this.tyToIntBounds(this.inferContractTy(expr, env));
      }
      default:
        return null;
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
    env: ReadonlyMap<string, { js: string; ty: Ty; isBig?: boolean; isNum?: boolean }>,
  ): Ty | undefined {
    const known = this.checked.exprTypes.get(expr);
    if (known !== undefined) return known;
    if (expr.kind === "VarExpr") return env.get(expr.name)?.ty;
    if (expr.kind === "FieldExpr") {
      const tTy = this.inferContractTy(expr.target, env);
      if (tTy?.kind === "Struct") {
        const sDef = this.resolveStructDef(tTy.moduleName, tTy.name);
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
  // Export Signature Validation (B2 / M7 — Fail Closed)
  // --------------------------------------------------------------------------

  private validateExportType(ty: Ty, where: string, visited = new Set<string>()): void {
    switch (ty.kind) {
      case "TypeVar":
        throw new Error(`TautCodegenError: Uninstantiated type variable '${ty.name}' is forbidden in export signature (${where})`);
      case "Fn":
        throw new Error(`TautCodegenError: Function values are forbidden in export signature (${where})`);
      case "Error":
      case "ErrorSet":
        throw new Error(`TautCodegenError: Error values are forbidden in export signature (${where})`);
      case "Opaque": {
        if (ty.moduleName === "Core.ArrayBuilder" || (ty.moduleName === "Core" && ty.name === "ArrayBuilder")) {
          throw new Error(`TautCodegenError: Scoped ArrayBuilder is forbidden in export signature (${where})`);
        }
        const key = `O:${this.tyKey(ty)}`;
        if (visited.has(key)) return;
        visited.add(key);
        const def = this.resolveOpaqueDef(ty.moduleName, ty.name);
        if (def === undefined || def.baseType === null) {
          throw new Error(`TautCodegenError: Opaque type '${ty.moduleName}.${ty.name}' has no concrete representation for export (${where})`);
        }
        this.validateExportType(substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args)), where, visited);
        return;
      }
      case "Struct": {
        const key = `S:${this.tyKey(ty)}`;
        if (visited.has(key)) return;
        visited.add(key);
        const def = this.resolveStructDef(ty.moduleName, ty.name);
        if (def === undefined) {
          throw new Error(`TautCodegenError: Unknown struct '${ty.moduleName}.${ty.name}' in export signature (${where})`);
        }
        const subst = makeTypeSubst(def.typeParams, ty.args);
        for (const fTy of def.fields.values()) {
          this.validateExportType(substituteTy(fTy, subst), where, visited);
        }
        return;
      }
      case "Adt": {
        const key = `A:${this.tyKey(ty)}`;
        if (visited.has(key)) return;
        visited.add(key);
        const def = this.resolveAdtDef(ty.moduleName, ty.name);
        if (def === undefined) {
          throw new Error(`TautCodegenError: Unknown ADT '${ty.moduleName}.${ty.name}' in export signature (${where})`);
        }
        const subst = makeTypeSubst(def.typeParams, ty.args);
        for (const shape of def.variants.values()) {
          if (shape.kind === "Tuple") {
            for (const t of shape.types) this.validateExportType(substituteTy(t, subst), where, visited);
          } else if (shape.kind === "Record") {
            for (const t of shape.fields.values()) this.validateExportType(substituteTy(t, subst), where, visited);
          }
        }
        return;
      }
      case "Array":
        this.validateExportType(ty.element, where, visited);
        return;
      case "Tuple":
        for (const e of ty.elements) this.validateExportType(e, where, visited);
        return;
      case "Record":
        for (const v of ty.fields.values()) this.validateExportType(v, where, visited);
        return;
      case "Secret":
        this.validateExportType(ty.inner, where, visited);
        return;
      case "Int":
      case "Int32":
      case "WrapInt32":
      case "BigInt":
      case "Float64":
      case "FiniteFloat":
      case "Bool":
      case "Text":
      case "Unit":
      case "Never":
      case "Decimal53":
      case "DecimalBig":
      case "Domain":
      case "RoundingMode":
        return;
    }
  }

  // --------------------------------------------------------------------------
  // Public Validated `export fn` Facade (Hostile JS Boundary Defense)
  // --------------------------------------------------------------------------

  private emitExportFacade(decl: FnDecl): string {
    const sig = this.checked.fnSigs.get(decl);
    if (sig === undefined) return "";
    const fnName = decl.name.name;

    // M7: Reject `export fn then` because it makes the module namespace a thenable and hangs `await import()`.
    if (fnName === "then") {
      throw new Error(`TautCodegenError: export fn 'then' is forbidden (creates a JS module namespace thenable that hangs await import())`);
    }

    // B2: Fail closed on invalid/unrepresentable export types.
    for (const p of sig.params) {
      this.validateExportType(p.type, `param '${p.name}' of export fn '${fnName}'`);
    }
    this.validateExportType(sig.returnType, `return type of export fn '${fnName}'`);

    this.need("boundaryCore");
    this.need("outOkErr");

    const rawSym = `_fn$${this.typeSymbol(this.checked.iface.moduleName, fnName)}$raw`;
    const unused = { n: 0 };
    const paramNames = sig.params.map((p) => jsLocalIdent(p.name, unused));

    const needsBudget =
      sig.params.some((p) => this.typeNeedsBudget(p.type)) ||
      sig.params.filter((p) => this.typeHasString(p.type)).length >= 2;
    if (needsBudget) this.need("budget");

    // M7 / Should-Fix #3: Quote JS reserved export names AND `_`-prefixed names (avoid clashing with runtime helpers like `_inInt`!).
    const needsAlias =
      JS_RESERVED.has(fnName) ||
      fnName.startsWith("_") ||
      !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(fnName);
    const localExportSym = needsAlias ? `_ex$${this.exportAliasCounter++}` : fnName;
    const header = needsAlias
      ? `function ${localExportSym}(${paramNames.join(", ")}) {`
      : `export function ${fnName}(${paramNames.join(", ")}) {`;

    const lines: string[] = [header];
    if (needsBudget) {
      lines.push(`  const _b = new _Budget();`);
    }
    const bArg = needsBudget ? "_b" : "null";

    const decodedVars: string[] = [];
    const reqEnv = new Map<string, { js: string; ty: Ty; isBig?: boolean; isNum?: boolean }>();

    // Minor: Wrap ingress decoding in `try/catch` so revoked Proxies or throwing getters
    // become clean `Taut.Boundary.TypeMismatch` outcomes rather than uncaught exceptions!
    const needsProxyCatch = sig.params.some((p) => !this.isScalarPrimTy(p.type));
    const inIndent = needsProxyCatch ? "    " : "  ";
    const letDecls: string[] = [];
    const bodyStmts: string[] = [];
    const flatFieldMap = new Map<string, Map<string, string>>();

    // Pre-pass: check whether we can emit a direct flat facade (no throwaway input `_S$*` alloc or
    // redundant `_fn$*$raw` wrapper call — huge Bun JSC & V8 win while preserving 100% of defenses!).
    const candidateFlatParams = new Set<string>();
    if (!needsBudget) {
      for (const p of sig.params) {
        if (p.type.kind === "Struct" && !this.containsSecret(p.type) && !this.typeNeedsBudget(p.type)) {
          candidateFlatParams.add(p.name);
        }
      }
    }
    const useDirectFlatFacade =
      !needsBudget &&
      decl.body !== null &&
      candidateFlatParams.size > 0 &&
      this.canFreezeStructInPlace(sig.returnType) &&
      this.canInlineFlatFacade(decl, candidateFlatParams);

    if (needsProxyCatch) {
      for (let i = 0; i < sig.params.length; i++) {
        const p = sig.params[i]!;
        if (useDirectFlatFacade && candidateFlatParams.has(p.name)) continue;
        letDecls.push(`_p${i}`);
      }
    }

    for (let i = 0; i < sig.params.length; i++) {
      const p = sig.params[i]!;
      const pRaw = paramNames[i]!;
      const pDec = `_p${i}`;
      decodedVars.push(pDec);
      reqEnv.set(p.name, { js: pDec, ty: p.type, isNum: true });

      // Perf P1: For flat top-level non-budget structs with zero secret fields (e.g. `StockRow`),
      // inline decoding directly into the facade with early `return _toBndErr(...)`!
      const inlinedParam = this.tryEmitInlinedScalarCheck(p.type, pRaw, pDec, null);
      if (inlinedParam !== null) {
        if (needsProxyCatch) {
          for (const ln of inlinedParam) {
            const fixed = ln.replace(`const ${pDec} = `, `${pDec} = `);
            bodyStmts.push(`${inIndent}${fixed.trimStart().replace(/return (_bf\w+\([^)]*\));/, `return _toBndErr($1.root(${JSON.stringify(p.name)}));`)}`);
          }
        } else {
          for (const ln of inlinedParam) {
            bodyStmts.push(`${inIndent}${ln.trimStart().replace(/return (_bf\w+\([^)]*\));/, `return _toBndErr($1.root(${JSON.stringify(p.name)}));`)}`);
          }
        }
      } else if (
        !needsBudget &&
        p.type.kind === "Struct" &&
        !this.containsSecret(p.type) &&
        !this.typeNeedsBudget(p.type)
      ) {
        const def = this.resolveStructDef(p.type.moduleName, p.type.name);
        if (def === undefined) {
          throw new Error(`TautCodegenError: Unknown struct '${p.type.moduleName}.${p.type.name}' in export ingress`);
        }
        const sym = this.typeSymbol(def.moduleName, def.name);
        const subst = makeTypeSubst(def.typeParams, p.type.args);
        const rootLit = JSON.stringify(p.name);
        const stName = JSON.stringify(def.name);
        const skipAlloc = useDirectFlatFacade && candidateFlatParams.has(p.name);
        const pFieldMap = new Map<string, string>();
        bodyStmts.push(`${inIndent}if (typeof ${pRaw} !== "object" || ${pRaw} === null || Array.isArray(${pRaw})) return _toBndErr(_bfType(${stName}, false).root(${rootLit}));`);
        bodyStmts.push(`${inIndent}if (Object.hasOwn(${pRaw}, "__proto__")) return _toBndErr(_bfProto(${stName}, false).root(${rootLit}));`);
        const decVars: string[] = [];
        for (let fi = 0; fi < def.fieldOrder.length; fi++) {
          const fName = def.fieldOrder[fi]!;
          const fTy = substituteTy(def.fields.get(fName)!, subst);
          const fLit = JSON.stringify(fName);
          const rVar = this.fresh("_fr");
          const dVar = this.fresh("_fd");
          decVars.push(dVar);
          pFieldMap.set(fName, dVar);
          if (skipAlloc && needsProxyCatch) letDecls.push(dVar);
          bodyStmts.push(`${inIndent}if (!Object.hasOwn(${pRaw}, ${fLit})) return _toBndErr(_bfMiss(${fLit}, ${JSON.stringify(formatType(fTy))}, false).root(${rootLit}));`);
          bodyStmts.push(`${inIndent}const ${rVar} = ${propAccess(pRaw, fName)};`);
          const inl = this.tryEmitInlinedScalarCheck(fTy, rVar, dVar, fLit);
          if (inl !== null) {
            for (const ln of inl) {
              const adjusted = skipAlloc && needsProxyCatch ? ln.replace(`const ${dVar} = `, `${dVar} = `) : ln;
              bodyStmts.push(`${inIndent}${adjusted.trimStart().replace(/return (_bf\w+\([^;]*);/, `return _toBndErr($1.root(${rootLit}));`)}`);
            }
          } else {
            const callExpr = this.emitIngressCall(fTy, rVar, "1", "null", "false");
            if (skipAlloc && needsProxyCatch) {
              bodyStmts.push(`${inIndent}${dVar} = ${callExpr};`);
            } else {
              bodyStmts.push(`${inIndent}const ${dVar} = ${callExpr};`);
            }
            bodyStmts.push(`${inIndent}if (${this.ingressFailGuard(fTy, dVar)}) return _toBndErr(${dVar}.field(${fLit}).root(${rootLit}));`);
          }
        }
        flatFieldMap.set(p.name, pFieldMap);
        const invLines: string[] = [];
        const canHoistInv =
          def.decl.invariants.length > 0 &&
          def.decl.invariants.every(
            (inv) => !this.contractExprMayTrapWD(inv) && this.exprUsesVarOnlyAsFieldTarget(inv, "self"),
          );
        if (def.decl.invariants.length > 0) {
          if (canHoistInv) {
            const structTy: StructTy = {
              kind: "Struct",
              moduleName: def.moduleName,
              name: def.name,
              args: p.type.args,
            };
            const invEnv = new Map<string, { js: string; ty: Ty; isNum?: boolean }>([["self", { js: pDec, ty: structTy, isNum: true }]]);
            const prevOverrides = this.flatFieldOverrides;
            this.flatFieldOverrides = new Map([["self", pFieldMap]]);
            try {
              for (const inv of def.decl.invariants) {
                invLines.push(`${inIndent}if (!(${this.emitContractExpr(inv, invEnv)})) return _toBndErr(_bfInv(${stName}, false).root(${rootLit}));`);
              }
            } finally {
              this.flatFieldOverrides = prevOverrides;
            }
          } else {
            invLines.push(`${inIndent}if (!_checkInv$${sym}(${skipAlloc ? `new _S$${sym}(${decVars.join(", ")})` : pDec})) return _toBndErr(_bfInv(${stName}, false).root(${rootLit}));`);
          }
        }
        // R1 (#190): Hoist simple invariants before allocating `new _S$sym(...)` ONLY when `self`
        // appears solely as `self.field` (never bare `self`, e.g. `self != Q { a: 0, b: 0 }`)!
        if (canHoistInv) {
          bodyStmts.push(...invLines);
          if (!skipAlloc) {
            if (needsProxyCatch) bodyStmts.push(`${inIndent}${pDec} = new _S$${sym}(${decVars.join(", ")});`);
            else bodyStmts.push(`${inIndent}const ${pDec} = new _S$${sym}(${decVars.join(", ")});`);
          }
        } else {
          if (!skipAlloc) {
            if (needsProxyCatch) bodyStmts.push(`${inIndent}${pDec} = new _S$${sym}(${decVars.join(", ")});`);
            else bodyStmts.push(`${inIndent}const ${pDec} = new _S$${sym}(${decVars.join(", ")});`);
          }
          bodyStmts.push(...invLines);
        }
      } else {
        const decExpr = this.emitIngressCall(p.type, pRaw, "0", bArg, "false");
        const checkGuard = this.ingressFailGuard(p.type, pDec);
        if (needsProxyCatch) {
          bodyStmts.push(`${inIndent}${pDec} = ${decExpr};`);
        } else {
          bodyStmts.push(`${inIndent}const ${pDec} = ${decExpr};`);
        }
        bodyStmts.push(`${inIndent}if (${checkGuard}) return _toBndErr(${pDec}.root(${JSON.stringify(p.name)}));`);
      }
    }

    if (needsProxyCatch) {
      lines.push(`  let ${letDecls.join(", ")};`);
      lines.push(`  try {`);
      lines.push(...bodyStmts);
      lines.push(`  } catch (_hostile) {`);
      lines.push(`    return _toBndErr(_bfType("valid input (hostile getter/Proxy threw)", false));`);
      lines.push(`  }`);
    } else {
      lines.push(...bodyStmts);
    }

    // 2. Evaluate `requires` strictly on completed private copies (uniform BigInt exact math!)
    if (decl.requires.length > 0) {
      const hasSecretParam = sig.params.some((p) => this.containsSecret(p.type));
      const needsWd = decl.requires.some((r) => this.contractExprMayTrapWD(r));
      const prevOverrides = this.flatFieldOverrides;
      if (useDirectFlatFacade) this.flatFieldOverrides = flatFieldMap;
      try {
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
      } finally {
        this.flatFieldOverrides = prevOverrides;
      }
    }

    // 3. Perf P1: Direct flat facade body (skips throwaway input `_S$*` alloc & `_Fail` wrapper!).
    if (useDirectFlatFacade && decl.body !== null) {
      const flatScope = new LexicalScope(new Set(sig.params.map((p) => p.name)));
      for (let i = 0; i < sig.params.length; i++) {
        const p = sig.params[i]!;
        if (!flatFieldMap.has(p.name)) {
          flatScope.bindExact(p.name, `_p${i}`);
        }
      }
      const prevOverrides = this.flatFieldOverrides;
      const prevWrap = this.activeFacadeWrap;
      this.flatFieldOverrides = flatFieldMap;
      this.activeFacadeWrap = {
        ok: (valJs) => `Object.freeze(new _Ok(Object.freeze(${valJs})))`,
        fail: (errJs) =>
          sig.fails.length > 0
            ? `Object.freeze(new _Err(${this.emitErrorEgressExpr(sig.fails, errJs)}))`
            : `Object.freeze(new _Err(${errJs}))`,
      };
      try {
        this.emitTailReturn(
          decl.body,
          lines,
          { fnName, loopVars: [], tailEnabled: false },
          flatScope,
          null,
          "  ",
        );
      } finally {
        this.flatFieldOverrides = prevOverrides;
        this.activeFacadeWrap = prevWrap;
      }
      lines.push(`}`);
      if (needsAlias) {
        lines.push(`export { ${localExportSym} as ${JSON.stringify(fnName)} };`);
      }
      return lines.join("\n");
    }

    // 3b. Call module-private `_fn$<name>$raw(...)`
    lines.push(`  const _res = ${rawSym}(${decodedVars.join(", ")});`);

    // 4. Handle typed `fail` sentinel using fast property discriminator (Perf P1)
    if (sig.fails.length > 0) {
      this.need("failSentinel");
      lines.push(`  if (_res !== null && typeof _res === "object" && _res._fail === true) {`);
      const errOut = this.emitErrorEgressExpr(sig.fails, "_res.error");
      lines.push(`    return Object.freeze(new _Err(${errOut}));`);
      lines.push(`  }`);
    }

    // 5. Copy-on-egress & deep-freeze return value
    // Perf P1 (Should-Fix #6): For flat scalar structs with zero Decimal/Secret/mangled fields,
    // freeze the module-private `_S$*` instance directly in place (zero redundant `_Out$` allocation!).
    const valOut = this.canFreezeStructInPlace(sig.returnType)
      ? `Object.freeze(_res)`
      : this.emitEgressCall(sig.returnType, "_res");
    lines.push(`  return Object.freeze(new _Ok(${valOut}));`);
    lines.push(`}`);
    if (needsAlias) {
      lines.push(`export { ${localExportSym} as ${JSON.stringify(fnName)} };`);
    }

    return lines.join("\n");
  }

  private exprUsesVarOnlyAsFieldTarget(expr: Expr, varName: string): boolean {
    switch (expr.kind) {
      case "ParenExpr":
        return this.exprUsesVarOnlyAsFieldTarget(expr.inner, varName);
      case "BoolLitExpr":
      case "IntLitExpr":
      case "DecimalLitExpr":
      case "FloatLitExpr":
      case "StringLitExpr":
      case "MultilineStringLitExpr":
      case "UnitExpr":
        return true;
      case "VarExpr":
        return expr.name !== varName;
      case "PathExpr":
        return expr.path.segments.length > 1 || expr.path.segments[0]!.name !== varName;
      case "FieldExpr":
        if (expr.target.kind === "VarExpr" && expr.target.name === varName) return true;
        return this.exprUsesVarOnlyAsFieldTarget(expr.target, varName);
      case "TupleIndexExpr":
      case "AwaitExpr":
      case "TryPropagateExpr":
        return this.exprUsesVarOnlyAsFieldTarget(expr.target, varName);
      case "IndexExpr":
        return (
          this.exprUsesVarOnlyAsFieldTarget(expr.target, varName) &&
          this.exprUsesVarOnlyAsFieldTarget(expr.index, varName)
        );
      case "UnaryExpr":
        return this.exprUsesVarOnlyAsFieldTarget(expr.operand, varName);
      case "BinaryExpr":
      case "PipeExpr":
        return (
          this.exprUsesVarOnlyAsFieldTarget(expr.left, varName) &&
          this.exprUsesVarOnlyAsFieldTarget(expr.right, varName)
        );
      case "FailExpr":
        return this.exprUsesVarOnlyAsFieldTarget(expr.error, varName);
      case "TupleExpr":
      case "ArrayExpr":
        return expr.elements.every((e) => this.exprUsesVarOnlyAsFieldTarget(e, varName));
      case "RecordLitExpr":
      case "StructLitExpr":
        return (
          (expr.spread === null || this.exprUsesVarOnlyAsFieldTarget(expr.spread, varName)) &&
          expr.fields.every((f) => this.exprUsesVarOnlyAsFieldTarget(f.value, varName))
        );
      case "CallExpr":
        return (
          this.exprUsesVarOnlyAsFieldTarget(expr.callee, varName) &&
          expr.args.every(
            (a) => a.kind === "FoldInvariantArg" || this.exprUsesVarOnlyAsFieldTarget(a.value, varName),
          )
        );
      case "IfExpr":
        return (
          this.exprUsesVarOnlyAsFieldTarget(expr.condition, varName) &&
          this.exprUsesVarOnlyAsFieldTarget(expr.thenBranch, varName) &&
          (expr.elseBranch === null || this.exprUsesVarOnlyAsFieldTarget(expr.elseBranch, varName))
        );
      case "BlockExpr":
        for (const s of expr.stmts) {
          if (s.kind === "LetStmt") {
            if (!this.exprUsesVarOnlyAsFieldTarget(s.value, varName)) return false;
            if (s.pattern.kind === "VarPat" && s.pattern.name.name === varName) return true;
          } else if (!this.exprUsesVarOnlyAsFieldTarget(s.expr, varName)) {
            return false;
          }
        }
        return expr.tail === null || this.exprUsesVarOnlyAsFieldTarget(expr.tail, varName);
      case "MatchExpr":
        return (
          this.exprUsesVarOnlyAsFieldTarget(expr.scrutinee, varName) &&
          expr.arms.every((a) => this.exprUsesVarOnlyAsFieldTarget(a.body, varName))
        );
      case "LambdaExpr":
        if (expr.params.some((p) => p.name.name === varName)) return true;
        return this.exprUsesVarOnlyAsFieldTarget(expr.body, varName);
      default:
        return false;
    }
  }

  private canInlineFlatFacade(
    decl: FnDecl,
    flatParams: ReadonlySet<string>,
  ): boolean {
    if (decl.body === null) return false;
    // R2 (#190): Verify flat struct params appear ONLY as `param.field` in `decl.requires` too!
    for (const pName of flatParams) {
      for (const req of decl.requires) {
        if (!this.exprUsesVarOnlyAsFieldTarget(req, pName)) return false;
      }
    }
    const visit = (expr: Expr, allowFail: boolean): boolean => {
      switch (expr.kind) {
        case "ParenExpr":
          return visit(expr.inner, allowFail);
        case "BoolLitExpr":
        case "IntLitExpr":
        case "DecimalLitExpr":
        case "FloatLitExpr":
        case "StringLitExpr":
        case "MultilineStringLitExpr":
        case "UnitExpr":
          return true;
        case "VarExpr":
          return !flatParams.has(expr.name);
        case "PathExpr":
          return expr.path.segments.length > 1 || !flatParams.has(expr.path.segments[0]!.name);
        case "FieldExpr":
          if (expr.target.kind === "VarExpr" && flatParams.has(expr.target.name)) {
            return true;
          }
          return visit(expr.target, false);
        case "UnaryExpr":
          return visit(expr.operand, false);
        case "BinaryExpr":
          return visit(expr.left, false) && visit(expr.right, false);
        case "StructLitExpr":
          if (expr.spread !== null && !visit(expr.spread, false)) return false;
          return expr.fields.every((f) => visit(f.value, false));
        case "RecordLitExpr":
          if (expr.spread !== null && !visit(expr.spread, false)) return false;
          return expr.fields.every((f) => visit(f.value, false));
        case "FailExpr":
          return allowFail && visit(expr.error, false);
        case "CallExpr": {
          const qa = this.extractQualifiedAccess(expr.callee);
          if (qa !== null) {
            const dom = this.checked.iface.domains.get(qa.head);
            if (dom !== undefined && (qa.member === "from_int" || qa.member === "from_decimal")) {
              return expr.args.every((a) => a.kind !== "FoldInvariantArg" && visit(a.value, false));
            }
            if (qa.head === "Decimal" && qa.member === "mul_int") {
              return expr.args.every((a) => a.kind !== "FoldInvariantArg" && visit(a.value, false));
            }
            return false;
          }
          const simple =
            expr.callee.kind === "VarExpr"
              ? expr.callee.name
              : expr.callee.kind === "PathExpr" && expr.callee.path.segments.length === 1
                ? expr.callee.path.segments[0]!.name
                : null;
          if (simple !== null) {
            const isCtor = [...this.checked.iface.errors.values()].some((e) => e.variants.has(simple));
            if (isCtor) {
              return expr.args.every((a) => a.kind !== "FoldInvariantArg" && visit(a.value, false));
            }
          }
          return false;
        }
        case "IfExpr":
          if (!visit(expr.condition, false)) return false;
          if (!visit(expr.thenBranch, allowFail)) return false;
          return expr.elseBranch === null || visit(expr.elseBranch, allowFail);
        case "BlockExpr":
          for (const s of expr.stmts) {
            if (s.kind === "LetStmt") {
              if (s.pattern.kind === "VarPat" && flatParams.has(s.pattern.name.name)) return false;
              if (!visit(s.value, false)) return false;
            } else {
              const isGuardFail =
                s.expr.kind === "IfExpr" &&
                s.expr.elseBranch === null &&
                this.isAlwaysReturning(s.expr.thenBranch);
              if (!visit(s.expr, allowFail && (isGuardFail || s.expr.kind === "FailExpr"))) return false;
            }
          }
          return expr.tail === null || visit(expr.tail, allowFail);
        default:
          return false;
      }
    };
    return visit(decl.body, true);
  }

  private canFreezeStructInPlace(ty: Ty): boolean {
    if (ty.kind !== "Struct" || this.isRecursiveTy(ty)) return false;
    const def = this.resolveStructDef(ty.moduleName, ty.name);
    if (def === undefined) return false;
    const subst = makeTypeSubst(def.typeParams, ty.args);
    for (const fName of def.fieldOrder) {
      if (mangleInternalField(fName) !== fName) return false;
      const fTy = substituteTy(def.fields.get(fName)!, subst);
      switch (fTy.kind) {
        case "Int":
        case "Int32":
        case "WrapInt32":
        case "BigInt":
        case "Float64":
        case "FiniteFloat":
        case "Bool":
        case "Text":
        case "Unit":
          break;
        case "Domain":
          if (fTy.base.kind === "Decimal53" || fTy.base.kind === "DecimalBig") return false;
          break;
        default:
          return false;
      }
    }
    return true;
  }

  private isScalarPrimTy(ty: Ty): boolean {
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
      case "Decimal53":
      case "DecimalBig":
      case "Domain":
      case "RoundingMode":
        return true;
      default:
        return false;
    }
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
        const def = this.resolveOpaqueDef(ty.moduleName, ty.name);
        if (def?.baseType !== null && def?.baseType !== undefined) {
          const subBase = substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args));
          return this.ingressFailGuard(subBase, varName);
        }
        return `(${varName} !== null && typeof ${varName} === "object" && ${varName}._bf === true)`;
      }
      case "Secret":
        return this.ingressFailGuard(ty.inner, varName);
      default:
        return `(${varName} !== null && typeof ${varName} === "object" && ${varName}._bf === true)`;
    }
  }

  private isContainerTy(ty: Ty): boolean {
    switch (ty.kind) {
      case "Array":
      case "Tuple":
      case "Record":
      case "Struct":
        return true;
      case "Adt":
        return !this.nullaryAdts.has(`${ty.moduleName}.${ty.name}`);
      case "Opaque": {
        const def = this.resolveOpaqueDef(ty.moduleName, ty.name);
        if (def?.baseType != null) {
          return this.isContainerTy(substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args)));
        }
        return false;
      }
      case "Secret":
        return this.isContainerTy(ty.inner);
      default:
        return false;
    }
  }

  private isRecursiveTy(ty: Ty, path = new Set<string>()): boolean {
    switch (ty.kind) {
      case "Array":
        return this.isRecursiveTy(ty.element, path);
      case "Tuple":
        return ty.elements.some((e) => this.isRecursiveTy(e, path));
      case "Record":
        for (const v of ty.fields.values()) if (this.isRecursiveTy(v, path)) return true;
        return false;
      case "Secret":
        return this.isRecursiveTy(ty.inner, path);
      case "Opaque": {
        const key = `O:${ty.moduleName}.${ty.name}`;
        if (path.has(key)) return true;
        const def = this.resolveOpaqueDef(ty.moduleName, ty.name);
        if (def?.baseType != null) {
          path.add(key);
          const r = this.isRecursiveTy(substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args)), path);
          path.delete(key);
          return r;
        }
        return false;
      }
      case "Struct": {
        const key = `S:${ty.moduleName}.${ty.name}`;
        if (path.has(key)) return true;
        const def = this.resolveStructDef(ty.moduleName, ty.name);
        if (def !== undefined) {
          path.add(key);
          const subst = makeTypeSubst(def.typeParams, ty.args);
          for (const v of def.fields.values()) {
            if (this.isRecursiveTy(substituteTy(v, subst), path)) {
              path.delete(key);
              return true;
            }
          }
          path.delete(key);
        }
        return false;
      }
      case "Adt": {
        const key = `A:${ty.moduleName}.${ty.name}`;
        if (path.has(key)) return true;
        const def = this.resolveAdtDef(ty.moduleName, ty.name);
        if (def !== undefined) {
          path.add(key);
          const subst = makeTypeSubst(def.typeParams, ty.args);
          for (const shape of def.variants.values()) {
            if (shape.kind === "Tuple") {
              for (const t of shape.types) {
                if (this.isRecursiveTy(substituteTy(t, subst), path)) {
                  path.delete(key);
                  return true;
                }
              }
            } else if (shape.kind === "Record") {
              for (const t of shape.fields.values()) {
                if (this.isRecursiveTy(substituteTy(t, subst), path)) {
                  path.delete(key);
                  return true;
                }
              }
            }
          }
          path.delete(key);
        }
        return false;
      }
      default:
        return false;
    }
  }

  private typeNeedsBudget(ty: Ty, visited = new Set<string>()): boolean {
    switch (ty.kind) {
      case "Array":
        return true;
      case "Tuple": {
        let strCount = 0;
        for (const e of ty.elements) {
          if (this.typeNeedsBudget(e, visited)) return true;
          if (this.typeHasString(e)) strCount++;
        }
        return strCount >= 2;
      }
      case "Record": {
        let strCount = 0;
        for (const v of ty.fields.values()) {
          if (this.typeNeedsBudget(v, visited)) return true;
          if (this.typeHasString(v)) strCount++;
        }
        return strCount >= 2;
      }
      case "Opaque": {
        const key = `O:${this.tyKey(ty)}`;
        if (visited.has(key)) return true;
        visited.add(key);
        const def = this.resolveOpaqueDef(ty.moduleName, ty.name);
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
        const def = this.resolveStructDef(ty.moduleName, ty.name);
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
        const def = this.resolveAdtDef(ty.moduleName, ty.name);
        if (def !== undefined) {
          const subst = makeTypeSubst(def.typeParams, ty.args);
          for (const shape of def.variants.values()) {
            if (shape.kind === "Tuple") {
              let strCount = 0;
              for (const t of shape.types) {
                const sub = substituteTy(t, subst);
                if (this.typeNeedsBudget(sub, visited)) return true;
                if (this.typeHasString(sub)) strCount++;
              }
              if (strCount >= 2) return true;
            } else if (shape.kind === "Record") {
              let strCount = 0;
              for (const t of shape.fields.values()) {
                const sub = substituteTy(t, subst);
                if (this.typeNeedsBudget(sub, visited)) return true;
                if (this.typeHasString(sub)) strCount++;
              }
              if (strCount >= 2) return true;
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
        const def = this.resolveOpaqueDef(ty.moduleName, ty.name);
        if (def?.baseType != null) {
          return this.typeHasString(substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args)), visited);
        }
        return false;
      }
      case "Struct": {
        const key = `S:${this.tyKey(ty)}`;
        if (visited.has(key)) return false;
        visited.add(key);
        const def = this.resolveStructDef(ty.moduleName, ty.name);
        if (def !== undefined) {
          const subst = makeTypeSubst(def.typeParams, ty.args);
          for (const v of def.fields.values()) {
            if (this.typeHasString(substituteTy(v, subst), visited)) return true;
          }
        }
        return false;
      }
      case "Adt": {
        // B4.3: Check ADT variants for strings (with cycle guard)!
        const key = `A:${this.tyKey(ty)}`;
        if (visited.has(key)) return false;
        visited.add(key);
        const def = this.resolveAdtDef(ty.moduleName, ty.name);
        if (def !== undefined) {
          const subst = makeTypeSubst(def.typeParams, ty.args);
          for (const shape of def.variants.values()) {
            if (shape.kind === "Tuple") {
              for (const t of shape.types) {
                if (this.typeHasString(substituteTy(t, subst), visited)) return true;
              }
            } else if (shape.kind === "Record") {
              for (const t of shape.fields.values()) {
                if (this.typeHasString(substituteTy(t, subst), visited)) return true;
              }
            }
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
      const def = this.resolveOpaqueDef(ty.moduleName, ty.name);
      if (def?.baseType != null) {
        return this.containsSecret(substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args)), visited);
      }
      return false;
    }
    if (ty.kind === "Struct") {
      const key = `S:${this.tyKey(ty)}`;
      if (visited.has(key)) return false;
      visited.add(key);
      const def = this.resolveStructDef(ty.moduleName, ty.name);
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
      const def = this.resolveAdtDef(ty.moduleName, ty.name);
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
        return `_inBigInt(${valJs}, null, null, "BigInt", ${budgetJs}, ${secretExpr})`;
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
        const def = this.resolveDomainDef(ty.moduleName, ty.name);
        const sym = this.typeSymbol(ty.moduleName, ty.name);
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
          return `_inBigInt(${valJs}, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(ty.name)}, ${budgetJs}, ${secretExpr})`;
        }
        if (ty.min >= MIN_INT32_BIG && ty.max <= MAX_INT32_BIG) {
          this.need("inInt32");
          return `_inInt32(${valJs}, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(ty.name)}, ${secretExpr})`;
        }
        this.need("inInt");
        return `_inInt(${valJs}, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(ty.name)}, ${secretExpr})`;
      }
      case "Opaque": {
        const def = this.resolveOpaqueDef(ty.moduleName, ty.name);
        if (def === undefined || def.baseType === null) {
          throw new Error(`TautCodegenError: Cannot emit ingress decoder for unknown/abstract opaque type '${ty.moduleName}.${ty.name}'`);
        }
        const fnName = this.ensureOpaqueIngress(ty, def);
        return `${fnName}(${valJs}, ${depthJs}, ${budgetJs}, ${secretExpr})`;
      }
      case "Struct": {
        const def = this.resolveStructDef(ty.moduleName, ty.name);
        if (def === undefined) {
          throw new Error(`TautCodegenError: Cannot emit ingress decoder for unknown struct '${ty.moduleName}.${ty.name}'`);
        }
        const fnName = this.ensureStructIngress(ty, def);
        return `${fnName}(${valJs}, ${depthJs}, ${budgetJs}, ${secretExpr})`;
      }
      case "Record": {
        const fnName = this.ensureRecordIngress(ty.fields);
        return `${fnName}(${valJs}, ${depthJs}, ${budgetJs}, ${secretExpr})`;
      }
      case "Adt": {
        const def = this.resolveAdtDef(ty.moduleName, ty.name);
        if (def === undefined) {
          throw new Error(`TautCodegenError: Cannot emit ingress decoder for unknown ADT '${ty.moduleName}.${ty.name}'`);
        }
        const fnName = this.ensureAdtIngress(ty, def);
        return `${fnName}(${valJs}, ${depthJs}, ${budgetJs}, ${secretExpr})`;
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
        return this.emitIngressCall(ty.inner, valJs, depthJs, budgetJs, "true");
      case "RoundingMode":
        return `(${valJs} === "HalfEven" ? 0 : ${valJs} === "Floor" ? 1 : ${valJs} === "Ceil" ? 2 : ${valJs} === "Trunc" ? 3 : _bfEnum("RoundingMode", ${secretExpr}, ["HalfEven", "Floor", "Ceil", "Trunc"]))`;
      default:
        // B2: Fail closed — NEVER silently pass an unhandled type through ingress!
        throw new Error(`TautCodegenError: Unsupported type in ingress decoder: ${formatType(ty)}`);
    }
  }

  /**
   * Perf P1: Compact non-budget, non-recursive top-level struct decoder (e.g. `StockRow`),
   * inlining scalar checks directly with cold `_bf*` error paths out of line so
   * JSC FTL and V8 TurboFan inline the decoder directly into the export facade!
   */
  private emitFlatStructIngressCall(ty: StructTy, valJs: string): string {
    const def = this.resolveStructDef(ty.moduleName, ty.name);
    if (def === undefined) {
      throw new Error(`TautCodegenError: Unknown struct '${ty.moduleName}.${ty.name}' in flat ingress`);
    }
    const key = `SFlat:${this.tyKey(ty)}`;
    const fnName = `_inF$${this.tyKeyId(key)}`;
    if (!this.generatedIngress.has(key)) {
      this.generatedIngress.add(key);
      const sym = this.typeSymbol(def.moduleName, def.name);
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

        // Perf P1: Inline scalar integer/bool checks directly while keeping `_bf*` cold!
        const inlined = this.tryEmitInlinedScalarCheck(fTy, rawVar, decVar, fLit);
        if (inlined !== null) {
          lines.push(...inlined);
        } else {
          const callExpr = this.emitIngressCall(fTy, rawVar, "1", "null", "false");
          lines.push(`  const ${decVar} = ${callExpr};`);
          lines.push(`  if (${this.ingressFailGuard(fTy, decVar)}) return ${decVar}.field(${fLit});`);
        }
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

  private tryEmitInlinedScalarCheck(
    ty: Ty,
    rawVar: string,
    decVar: string,
    fieldLit: string | null,
  ): string[] | null {
    const suffix = fieldLit !== null ? `.field(${fieldLit})` : "";
    if (ty.kind === "Bool") {
      return [
        `  if (typeof ${rawVar} !== "boolean") return _bfType("Bool", false)${suffix};`,
        `  const ${decVar} = ${rawVar};`,
      ];
    }
    if (ty.kind === "Int32" || ty.kind === "WrapInt32") {
      const label = JSON.stringify(ty.kind);
      return [
        `  if (typeof ${rawVar} !== "number") return _bfType(${label}, false)${suffix};`,
        `  const ${decVar} = ${rawVar} | 0;`,
        `  if (${decVar} !== ${rawVar}) return _bfNum(${label}, false)${suffix};`,
      ];
    }
    if (ty.kind === "Int") {
      return [
        `  if (typeof ${rawVar} !== "number") return _bfType("Int", false)${suffix};`,
        `  if ((${rawVar} | 0) !== ${rawVar} && !Number.isSafeInteger(${rawVar})) return _bfNum("Int", false)${suffix};`,
        `  const ${decVar} = ${rawVar} === 0 ? 0 : ${rawVar};`,
      ];
    }
    if (ty.kind === "Domain") {
      const def = this.resolveDomainDef(ty.moduleName, ty.name);
      if (def !== undefined && def.decl.invariants.length > 0) return null;
      const sym = this.typeSymbol(ty.moduleName, ty.name);
      const label = JSON.stringify(ty.name);
      if (ty.base.kind === "Int32" || (ty.base.kind === "Int" && ty.min >= MIN_INT32_BIG && ty.max <= MAX_INT32_BIG)) {
        return [
          `  if (typeof ${rawVar} !== "number") return _bfType(${label}, false)${suffix};`,
          `  const ${decVar} = ${rawVar} | 0;`,
          `  if (${decVar} !== ${rawVar}) return _bfNum(${label}, false)${suffix};`,
          `  if (${decVar} < _Dom$${sym}$min || ${decVar} > _Dom$${sym}$max) return _bfRange(${label}, false)${suffix};`,
        ];
      }
      if (ty.base.kind === "Int") {
        return [
          `  if (typeof ${rawVar} !== "number") return _bfType(${label}, false)${suffix};`,
          `  if ((${rawVar} | 0) !== ${rawVar} && !Number.isSafeInteger(${rawVar})) return _bfNum(${label}, false)${suffix};`,
          `  const ${decVar} = ${rawVar} === 0 ? 0 : ${rawVar};`,
          `  if (${decVar} < _Dom$${sym}$min || ${decVar} > _Dom$${sym}$max) return _bfRange(${label}, false)${suffix};`,
        ];
      }
    }
    return null;
  }

  private ensureDomainIngress(def: DomainDef): void {
    const key = `Dom:${def.moduleName}.${def.name}`;
    if (this.generatedIngress.has(key)) return;
    this.generatedIngress.add(key);
    const sym = this.typeSymbol(def.moduleName, def.name);
    let baseCall: string;
    if (def.base.kind === "Decimal53") {
      this.need("inDec53");
      baseCall = `_inDec53(raw, ${def.base.scale}, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(def.name)}, b, secret)`;
    } else if (def.base.kind === "DecimalBig") {
      this.need("inDecBig");
      baseCall = `_inDecBig(raw, ${def.base.scale}, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(def.name)}, b, secret)`;
    } else if (def.base.kind === "BigInt") {
      this.need("inBigInt");
      baseCall = `_inBigInt(raw, _Dom$${sym}$min, _Dom$${sym}$max, ${JSON.stringify(def.name)}, b, secret)`;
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
    const fnName = `_in$Op$${this.tyKeyId(key)}`;
    if (this.generatedIngress.has(key)) return fnName;
    this.generatedIngress.add(key);
    const sym = this.typeSymbol(def.moduleName, def.name);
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
    const fnName = `_in$S$${this.tyKeyId(key)}`;
    if (this.generatedIngress.has(key)) return fnName;
    this.generatedIngress.add(key);
    const sym = this.typeSymbol(def.moduleName, def.name);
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
      if (!this.isContainerTy(innerTy)) {
        lines.push(`  if (b !== null && ++b.nodes > 250000) return _bfCap("Taut.Boundary.NodeLimitExceeded", "Maximum node count (250000) exceeded", ${JSON.stringify(def.name)}, ${subSecret});`);
      }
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
    const fnName = `_in$Rec$${this.tyKeyId(key)}`;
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
      if (!this.isContainerTy(innerTy)) {
        lines.push(`  if (b !== null && ++b.nodes > 250000) return _bfCap("Taut.Boundary.NodeLimitExceeded", "Maximum node count (250000) exceeded", "Record", ${subSecret});`);
      }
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
    const fnName = `_in$A$${this.tyKeyId(key)}`;
    if (this.generatedIngress.has(key)) return fnName;
    this.generatedIngress.add(key);
    const sym = this.typeSymbol(def.moduleName, def.name);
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
          if (!this.isContainerTy(innerTy)) {
            lines.push(`    if (b !== null && ++b.nodes > 250000) return _bfCap("Taut.Boundary.NodeLimitExceeded", "Maximum node count (250000) exceeded", ${JSON.stringify(def.name)}, ${subSecret});`);
          }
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
            if (!this.isContainerTy(innerTy)) {
              lines.push(`    if (b !== null && ++b.nodes > 250000) return _bfCap("Taut.Boundary.NodeLimitExceeded", "Maximum node count (250000) exceeded", ${JSON.stringify(def.name)}, ${subSecret});`);
            }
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
          const fTy = substituteTy(rawFTy, subst);
          const isSec = fTy.kind === "Secret";
          const subSecret = isSec ? "true" : "secret";
          const innerTy = isSec ? fTy.inner : fTy;
          // M6: Mangle variant field named `tag` on wire boundary (`$tag`) so it NEVER collides with discriminant!
          const wireName = adtVariantBoundaryKey(fName);
          const fLit = JSON.stringify(wireName);
          decVars.push(`_f${i}`);
          lines.push(`    if (!Object.hasOwn(raw, ${fLit})) return _bfMiss(${fLit}, ${JSON.stringify(formatType(fTy))}, ${subSecret});`);
          if (!this.isContainerTy(innerTy)) {
            lines.push(`    if (b !== null && ++b.nodes > 250000) return _bfCap("Taut.Boundary.NodeLimitExceeded", "Maximum node count (250000) exceeded", ${JSON.stringify(def.name)}, ${subSecret});`);
          }
          lines.push(`    const _r${i} = ${propAccess("raw", wireName)};`);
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
    const fnName = `_in$Arr$${this.tyKeyId(key)}`;
    if (this.generatedIngress.has(key)) return fnName;
    this.generatedIngress.add(key);

    const isSec = elemTy.kind === "Secret";
    const subSecret = isSec ? "true" : "secret";
    const innerTy = isSec ? elemTy.inner : elemTy;
    const elemCall = this.emitIngressCall(innerTy, "_el", "d + 1", "b", subSecret);
    const guard = this.ingressFailGuard(innerTy, "_dec");
    const countScalarNode = !this.isContainerTy(innerTy);

    this.ingressFns.push([
      `function ${fnName}(raw, d, b, secret) {`,
      `  if (d >= 32) return _bfCap("Taut.Boundary.DepthLimitExceeded", "Maximum nesting depth (32) exceeded", "Array", secret);`,
      `  if (b !== null && ++b.nodes > 250000) return _bfCap("Taut.Boundary.NodeLimitExceeded", "Maximum node count (250000) exceeded", "Array", secret);`,
      `  if (!Array.isArray(raw)) return _bfType("Array", secret);`,
      // B4.2: Single read of raw.length, validated as safe non-negative integer before cap check!
      `  const _len = raw.length;`,
      `  if (typeof _len !== "number" || !Number.isSafeInteger(_len) || _len < 0 || _len > 1000000) return _bfCap("Taut.Boundary.ArrayLimitExceeded", "Array length exceeds 1000000 limit or is invalid", "Array", secret);`,
      `  const _out = [];`,
      `  for (let _i = 0; _i < _len; _i++) {`,
      // B4.1: Count every decoded scalar element toward 250,000 node cap!
      ...(countScalarNode
        ? [`    if (b !== null && ++b.nodes > 250000) return _bfCap("Taut.Boundary.NodeLimitExceeded", "Maximum node count (250000) exceeded", "Array", ${subSecret});`]
        : []),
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
    const key = `Tup[${elems.length}:${elems.map((e) => this.tyKey(e)).join(",")}]`;
    const fnName = `_in$Tup$${this.tyKeyId(key)}`;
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
      if (!this.isContainerTy(innerTy)) {
        lines.push(`  if (b !== null && ++b.nodes > 250000) return _bfCap("Taut.Boundary.NodeLimitExceeded", "Maximum node count (250000) exceeded", "Tuple", ${subSecret});`);
      }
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
        const def = this.resolveOpaqueDef(ty.moduleName, ty.name);
        if (def === undefined || def.baseType === null) {
          throw new Error(`TautCodegenError: Cannot emit egress encoder for unknown/abstract opaque type '${ty.moduleName}.${ty.name}'`);
        }
        const sub = substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args));
        return this.emitEgressCall(sub, valJs);
      }
      case "Secret":
        return `"[REDACTED]"`;
      case "Struct": {
        const def = this.resolveStructDef(ty.moduleName, ty.name);
        if (def === undefined) {
          throw new Error(`TautCodegenError: Cannot emit egress encoder for unknown struct '${ty.moduleName}.${ty.name}'`);
        }
        const fnName = this.ensureStructEgress(ty, def);
        return `${fnName}(${valJs})`;
      }
      case "Record": {
        const fnName = this.ensureRecordEgress(ty.fields);
        return `${fnName}(${valJs})`;
      }
      case "Adt": {
        const def = this.resolveAdtDef(ty.moduleName, ty.name);
        if (def === undefined) {
          throw new Error(`TautCodegenError: Cannot emit egress encoder for unknown ADT '${ty.moduleName}.${ty.name}'`);
        }
        const fnName = this.ensureAdtEgress(ty, def);
        return `${fnName}(${valJs})`;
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
        // B2: Fail closed — NEVER silently pass an unhandled type through egress!
        throw new Error(`TautCodegenError: Unsupported type in egress encoder: ${formatType(ty)}`);
    }
  }

  private ensureStructEgress(ty: StructTy, def: StructDef): string {
    const key = `S:${this.tyKey(ty)}`;
    const id = this.tyKeyId(key);
    const fnName = `_out$S$${id}`;
    if (this.generatedEgress.has(key)) return fnName;
    this.generatedEgress.add(key);

    if (this.isRecursiveTy(ty)) {
      return this.emitIterativeEgressFn(key, fnName, ty);
    }

    const subst = makeTypeSubst(def.typeParams, ty.args);
    const hasThenField = def.fieldOrder.includes("then");
    const params = def.fieldOrder.map((_, i) => `_f${i}`);
    const assigns = def.fieldOrder.map((f, i) => assignOwnPropLines(f, `_f${i}`));

    const args = def.fieldOrder.map((f) => {
      const fTy = substituteTy(def.fields.get(f)!, subst);
      return this.emitEgressCall(fTy, propAccess("s", mangleInternalField(f)));
    });

    const lines: string[] = [
      `class _Out$${id} {`,
      `  constructor(${params.join(", ")}) {`,
      ...assigns,
      `  }`,
      `}`,
      ...freezeProtoLines(`_Out$${id}`, hasThenField),
      `function ${fnName}(s) {`,
      `  return Object.freeze(new _Out$${id}(${args.join(", ")}));`,
      `}`,
    ];
    this.egressFns.push(lines.join("\n"));
    return fnName;
  }

  private ensureRecordEgress(fields: ReadonlyMap<string, Ty>): string {
    const recTy: Ty = { kind: "Record", fields };
    const key = `Rec:${this.tyKey(recTy)}`;
    const id = this.tyKeyId(key);
    const fnName = `_out$Rec$${id}`;
    if (this.generatedEgress.has(key)) return fnName;
    this.generatedEgress.add(key);

    const fieldOrder = [...fields.keys()];
    const hasThenField = fieldOrder.includes("then");
    const params = fieldOrder.map((_, i) => `_f${i}`);
    const assigns = fieldOrder.map((f, i) => assignOwnPropLines(f, `_f${i}`));
    const args = fieldOrder.map((f) =>
      this.emitEgressCall(fields.get(f)!, propAccess("r", mangleInternalField(f))),
    );

    const lines: string[] = [
      `class _OutRec$${id} {`,
      `  constructor(${params.join(", ")}) {`,
      ...assigns,
      `  }`,
      `}`,
      ...freezeProtoLines(`_OutRec$${id}`, hasThenField),
      `function ${fnName}(r) {`,
      `  return Object.freeze(new _OutRec$${id}(${args.join(", ")}));`,
      `}`,
    ];
    this.egressFns.push(lines.join("\n"));
    return fnName;
  }

  /**
   * Minor: Iterative worklist egress with explicit node cap (1,000,000) for recursive
   * ADTs / Structs so a 100k-node linked list NEVER hits `RangeError: Maximum call stack size exceeded`!
   */
  private emitIterativeEgressFn(_key: string, fnName: string, rootTy: Ty): string {
    this.need("adtTagObjs");
    this.need("trapBound");
    const dispatcherName = `_egStep$${this.tyKeyId(`Iter:${this.tyKey(rootTy)}`)}`;
    const emittedCases = new Set<string>();
    const caseLines: string[] = [];

    const ensureNodeClass = (
      clsId: string,
      hasThenField: boolean,
      propDefs: readonly { readonly prop: string; readonly arg: string }[],
      fixedTag?: string,
    ): void => {
      // N2: Deduplicate `_OutIter*` class declarations globally per module!
      if (this.emittedIterClasses.has(clsId)) return;
      this.emittedIterClasses.add(clsId);
      const clsLines: string[] = [
        `class ${clsId} {`,
        `  constructor(${propDefs.map((p) => p.arg).join(", ")}) {`,
        ...(fixedTag !== undefined ? [`    this.tag = ${JSON.stringify(fixedTag)};`] : []),
        ...propDefs.map((p) => assignOwnPropLines(p.prop, p.arg, "    ", true)),
        `  }`,
        `}`,
        ...freezeProtoLines(clsId, hasThenField),
      ];
      this.egressFns.push(clsLines.join("\n"));
    };

    const visitTy = (ty: Ty): number => {
      const tKey = this.tyKey(ty);
      const tId = this.tyKeyId(tKey);
      if (emittedCases.has(tKey)) return tId;
      emittedCases.add(tKey);

      // N1: Build each `if (_tid === ...)` case in its OWN local buffer so child `visitTy`
      // calls NEVER interleave into the middle of the parent's `if` block!
      const localLines: string[] = [`  if (_tid === ${tId}) {`];
      switch (ty.kind) {
        case "Struct": {
          const def = this.resolveStructDef(ty.moduleName, ty.name)!;
          const subst = makeTypeSubst(def.typeParams, ty.args);
          const cls = `_OutIterS$${tId}`;
          const props = def.fieldOrder.map((f, i) => ({ prop: f, arg: `_f${i}` }));
          ensureNodeClass(cls, def.fieldOrder.includes("then"), props);
          localLines.push(`    const _n = new ${cls}(${def.fieldOrder.map(() => "undefined").join(", ")});`);
          localLines.push(`    _assign(_p, _k, _n);`);
          localLines.push(`    _toFreeze.push(_n);`);
          for (const f of def.fieldOrder) {
            const fTy = substituteTy(def.fields.get(f)!, subst);
            const srcExpr = propAccess("_v", mangleInternalField(f));
            if (this.isContainerTy(fTy)) {
              const childTid = visitTy(fTy);
              localLines.push(`    _stk.push(${childTid}, ${srcExpr}, _n, ${JSON.stringify(f)});`);
            } else {
              localLines.push(`    ${propAccess("_n", f)} = ${this.emitEgressCall(fTy, srcExpr)};`);
            }
          }
          break;
        }
        case "Adt": {
          const def = this.resolveAdtDef(ty.moduleName, ty.name)!;
          const adtKey = `${def.moduleName}.${def.name}`;
          if (this.nullaryAdts.has(adtKey)) {
            const names = [...def.variants.keys()];
            localLines.push(`    _assign(_p, _k, ${JSON.stringify(names)}[_v]);`);
          } else {
            const subst = makeTypeSubst(def.typeParams, ty.args);
            let idx = 0;
            for (const [vName, shape] of def.variants) {
              localLines.push(`    ${idx === 0 ? "if" : "} else if"} (_v._tag === ${idx}) {`);
              if (shape.kind === "Nullary") {
                localLines.push(`      _assign(_p, _k, Object.freeze(new _TagObj(${JSON.stringify(vName)})));`);
              } else if (shape.kind === "Tuple") {
                if (shape.types.length === 1) {
                  const eTy = substituteTy(shape.types[0]!, subst);
                  if (this.isContainerTy(eTy)) {
                    const cTid = visitTy(eTy);
                    localLines.push(`      const _n = new _TagValObj(${JSON.stringify(vName)}, undefined);`);
                    localLines.push(`      _assign(_p, _k, _n);`);
                    localLines.push(`      _toFreeze.push(_n);`);
                    localLines.push(`      _stk.push(${cTid}, _v._0, _n, "value");`);
                  } else {
                    localLines.push(`      _assign(_p, _k, Object.freeze(new _TagValObj(${JSON.stringify(vName)}, ${this.emitEgressCall(eTy, "_v._0")})));`);
                  }
                } else {
                  localLines.push(`      const _arr = [];`);
                  localLines.push(`      const _n = new _TagValsObj(${JSON.stringify(vName)}, _arr);`);
                  localLines.push(`      _assign(_p, _k, _n);`);
                  localLines.push(`      _toFreeze.push(_n);`);
                  localLines.push(`      _toFreeze.push(_arr);`);
                  for (let i = 0; i < shape.types.length; i++) {
                    const eTy = substituteTy(shape.types[i]!, subst);
                    localLines.push(`      _arr.push(undefined);`);
                    if (this.isContainerTy(eTy)) {
                      const cTid = visitTy(eTy);
                      localLines.push(`      _stk.push(${cTid}, _v._${i}, _arr, ${i});`);
                    } else {
                      localLines.push(`      _arr[${i}] = ${this.emitEgressCall(eTy, `_v._${i}`)};`);
                    }
                  }
                }
              } else {
                const fNames = [...shape.fields.keys()];
                const cls = `_OutIterA$${tId}$${sanitizeSym(vName)}`;
                const props = fNames.map((f, i) => ({ prop: adtVariantBoundaryKey(f), arg: `_f${i}` }));
                ensureNodeClass(cls, fNames.includes("then"), props, vName);
                localLines.push(`      const _n = new ${cls}(${fNames.map(() => "undefined").join(", ")});`);
                localLines.push(`      _assign(_p, _k, _n);`);
                localLines.push(`      _toFreeze.push(_n);`);
                for (const f of fNames) {
                  const fTy = substituteTy(shape.fields.get(f)!, subst);
                  const wire = adtVariantBoundaryKey(f);
                  const srcExpr = propAccess("_v", mangleInternalField(f));
                  if (this.isContainerTy(fTy)) {
                    const cTid = visitTy(fTy);
                    localLines.push(`      _stk.push(${cTid}, ${srcExpr}, _n, ${JSON.stringify(wire)});`);
                  } else {
                    localLines.push(`      ${propAccess("_n", wire)} = ${this.emitEgressCall(fTy, srcExpr)};`);
                  }
                }
              }
              idx++;
            }
            localLines.push(`    }`);
          }
          break;
        }
        case "Array": {
          localLines.push(`    const _arr = [];`);
          localLines.push(`    _assign(_p, _k, _arr);`);
          localLines.push(`    _toFreeze.push(_arr);`);
          if (this.isContainerTy(ty.element)) {
            const cTid = visitTy(ty.element);
            localLines.push(`    for (let _i = 0, _l = _v.length; _i < _l; _i++) { _arr.push(undefined); _stk.push(${cTid}, _v[_i], _arr, _i); }`);
          } else {
            localLines.push(`    for (let _i = 0, _l = _v.length; _i < _l; _i++) { _arr.push(${this.emitEgressCall(ty.element, "_v[_i]")}); }`);
          }
          break;
        }
        case "Tuple": {
          localLines.push(`    const _arr = [];`);
          localLines.push(`    _assign(_p, _k, _arr);`);
          localLines.push(`    _toFreeze.push(_arr);`);
          for (let i = 0; i < ty.elements.length; i++) {
            const eTy = ty.elements[i]!;
            localLines.push(`    _arr.push(undefined);`);
            if (this.isContainerTy(eTy)) {
              const cTid = visitTy(eTy);
              localLines.push(`    _stk.push(${cTid}, _v[${i}], _arr, ${i});`);
            } else {
              localLines.push(`    _arr[${i}] = ${this.emitEgressCall(eTy, `_v[${i}]`)};`);
            }
          }
          break;
        }
        case "Record": {
          const fNames = [...ty.fields.keys()];
          const cls = `_OutIterR$${tId}`;
          const props = fNames.map((f, i) => ({ prop: f, arg: `_f${i}` }));
          ensureNodeClass(cls, fNames.includes("then"), props);
          localLines.push(`    const _n = new ${cls}(${fNames.map(() => "undefined").join(", ")});`);
          localLines.push(`    _assign(_p, _k, _n);`);
          localLines.push(`    _toFreeze.push(_n);`);
          for (const f of fNames) {
            const fTy = ty.fields.get(f)!;
            const srcExpr = propAccess("_v", mangleInternalField(f));
            if (this.isContainerTy(fTy)) {
              const cTid = visitTy(fTy);
              localLines.push(`    _stk.push(${cTid}, ${srcExpr}, _n, ${JSON.stringify(f)});`);
            } else {
              localLines.push(`    ${propAccess("_n", f)} = ${this.emitEgressCall(fTy, srcExpr)};`);
            }
          }
          break;
        }
        case "Opaque": {
          const def = this.resolveOpaqueDef(ty.moduleName, ty.name)!;
          const baseTy = substituteTy(def.baseType!, makeTypeSubst(def.typeParams, ty.args));
          if (this.isContainerTy(baseTy)) {
            const cTid = visitTy(baseTy);
            localLines.push(`    _stk.push(${cTid}, _v, _p, _k);`);
          } else {
            localLines.push(`    _assign(_p, _k, ${this.emitEgressCall(baseTy, "_v")});`);
          }
          break;
        }
        case "Secret":
          localLines.push(`    _assign(_p, _k, "[REDACTED]");`);
          break;
        default:
          localLines.push(`    _assign(_p, _k, ${this.emitEgressCall(ty, "_v")});`);
          break;
      }
      localLines.push(`    continue;`);
      localLines.push(`  }`);
      caseLines.push(...localLines);
      return tId;
    };

    const rootTid = visitTy(rootTy);
    this.egressFns.push([
      `function ${dispatcherName}(_rootTid, _rootVal) {`,
      `  const _holder = { v: undefined };`,
      `  const _stk = [_rootTid, _rootVal, _holder, "v"];`,
      `  const _toFreeze = [];`,
      `  let _nodes = 0;`,
      `  const _assign = (p, k, val) => { p[k] = val; };`,
      `  while (_stk.length > 0) {`,
      `    if (++_nodes > 1000000) _trapBound("Egress node limit (1000000) exceeded");`,
      `    const _k = _stk.pop(), _p = _stk.pop(), _v = _stk.pop(), _tid = _stk.pop();`,
      ...caseLines,
      `  }`,
      `  for (let _i = _toFreeze.length - 1; _i >= 0; _i--) Object.freeze(_toFreeze[_i]);`,
      `  return _holder.v;`,
      `}`,
      `function ${fnName}(v) { return ${dispatcherName}(${rootTid}, v); }`,
    ].join("\n"));
    return fnName;
  }

  private ensureAdtEgress(ty: Extract<Ty, { kind: "Adt" }>, def: AdtDef): string {
    const key = `A:${this.tyKey(ty)}`;
    const id = this.tyKeyId(key);
    const fnName = `_out$A$${id}`;
    if (this.generatedEgress.has(key)) return fnName;
    this.generatedEgress.add(key);
    const adtKey = `${def.moduleName}.${def.name}`;

    if (this.nullaryAdts.has(adtKey)) {
      const names = [...def.variants.keys()];
      this.egressFns.push(
        `const _Out$Names$${id} = ${JSON.stringify(names)};\nfunction ${fnName}(v) { return _Out$Names$${id}[v]; }`,
      );
      return fnName;
    }

    if (this.isRecursiveTy(ty)) {
      return this.emitIterativeEgressFn(key, fnName, ty);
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
        const clsName = `_Out$A$${id}$${sanitizeSym(vName)}`;
        const fNames = [...shape.fields.keys()];
        const ps = fNames.map((_, i) => `_f${i}`);
        // M6 / N5: Mangle variant field named `tag` on egress (`$tag`) and safely define `constructor`/`__proto__`!
        const assigns = fNames.map((f, i) => assignOwnPropLines(adtVariantBoundaryKey(f), `_f${i}`));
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
          ...freezeProtoLines(clsName, fNames.includes("then")),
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
    const key = `Tup[${elems.length}:${elems.map((e) => this.tyKey(e)).join(",")}]`;
    const fnName = `_out$Tup$${this.tyKeyId(key)}`;
    if (this.generatedEgress.has(key)) return fnName;
    this.generatedEgress.add(key);

    const items = elems.map((t, i) => this.emitEgressCall(t, `t[${i}]`));
    this.egressFns.push(`function ${fnName}(t) {\n  return Object.freeze([${items.join(", ")}]);\n}`);
    return fnName;
  }

  private ensureArrayEgress(elemTy: Ty): string {
    const key = `Arr:${this.tyKey(elemTy)}`;
    const fnName = `_out$Arr$${this.tyKeyId(key)}`;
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
      const def = this.resolveErrorDef(f.moduleName, f.name);
      if (def !== undefined) this.ensureErrorEgress(def);
    }
    if (fails.length === 1) {
      return `_out$Err$${this.typeSymbol(fails[0]!.moduleName, fails[0]!.name)}(${errVar})`;
    }
    let expr = `Object.freeze(new _ErrObj("Taut.UnknownError", "Unknown error", _EMPTY_DETAILS, undefined))`;
    for (let i = fails.length - 1; i >= 0; i--) {
      const sym = this.typeSymbol(fails[i]!.moduleName, fails[i]!.name);
      expr = `(${errVar} instanceof _Err$${sym} ? _out$Err$${sym}(${errVar}) : ${expr})`;
    }
    return expr;
  }

  private ensureErrorEgress(def: ErrorDef): void {
    const key = `Err:${def.moduleName}.${def.name}`;
    if (this.generatedEgress.has(key)) return;
    this.generatedEgress.add(key);
    const sym = this.typeSymbol(def.moduleName, def.name);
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
        const assigns = fNames.map((f, i) => assignOwnPropLines(f, `_f${i}`));
        const args = fNames.map((f) =>
          this.emitEgressCall(shape.fields.get(f)!, propAccess("e", mangleInternalField(f))),
        );
        this.egressFns.push([
          `class ${dCls} {`,
          `  constructor(${ps.join(", ")}) {`,
          ...assigns,
          `  }`,
          `}`,
          ...freezeProtoLines(dCls, fNames.includes("then")),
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
      has("trapIntOverflow") ||
      has("trapInt32Overflow") ||
      has("trapDecimalOverflow") ||
      has("trapOverflow") ||
      has("trapDivByZero") ||
      has("trapBound") ||
      has("trapArrayMaxLen") ||
      has("trapBuilderFinished") ||
      has("trapInvariant") ||
      has("trapPrecondition") ||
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
        `Object.freeze(_TautTrap.prototype);`,
      ].join("\n"));
    }
    if (has("trapIntOverflow")) out.push(`function _trapIntOverflow(msg) { throw new _TautTrap("IntOverflow", msg); }`);
    if (has("trapInt32Overflow")) out.push(`function _trapInt32Overflow(msg) { throw new _TautTrap("Int32Overflow", msg); }`);
    if (has("trapDecimalOverflow")) out.push(`function _trapDecimalOverflow(msg) { throw new _TautTrap("DecimalOverflow", msg); }`);
    if (has("trapOverflow")) out.push(`function _trapOverflow(msg) { throw new _TautTrap("Overflow", msg); }`);
    if (has("trapDivByZero")) out.push(`function _trapDivByZero(msg) { throw new _TautTrap("DivByZero", msg); }`);
    if (has("trapBound")) out.push(`function _trapBound(msg) { throw new _TautTrap("DomainBoundViolation", msg); }`);
    if (has("trapDomInt")) out.push(`function _trapDomInt(v, msg) { if (!(v >= -9007199254740991 && v <= 9007199254740991)) _trapIntOverflow(msg); _trapBound(msg); }`);
    if (has("trapDomInt32")) out.push(`function _trapDomInt32(v, msg) { if (!(v >= -2147483648 && v <= 2147483647)) _trapInt32Overflow(msg); _trapBound(msg); }`);
    if (has("trapDomDec")) out.push(`function _trapDomDec(v, msg) { if (!(v >= -9007199254740991 && v <= 9007199254740991)) _trapDecimalOverflow(msg); _trapBound(msg); }`);
    if (has("trapArrayMaxLen")) out.push(`function _trapArrayMaxLen(msg) { throw new _TautTrap("ArrayMaxLenExceeded", msg); }`);
    if (has("trapBuilderFinished")) out.push(`function _trapBuilderFinished(msg) { throw new _TautTrap("BuilderFinished", msg); }`);
    if (has("trapInvariant")) out.push(`function _trapInvariant(msg) { throw new _TautTrap("InvariantViolation", msg); }`);
    if (has("trapPrecondition")) out.push(`function _trapPrecondition(msg) { throw new _TautTrap("PreconditionViolation", msg); }`);
    if (has("trapIndex")) out.push(`function _trapIndex(msg) { throw new _TautTrap("IndexOutOfBounds", msg); }`);
    if (has("trapUnreachable")) out.push(`function _trapUnreachable() { throw new _TautTrap("UnreachableExecuted", "Reached unreachable branch"); }`);

    if (has("contractWD")) out.push(`const _WD = {};`);
    if (has("cIntDiv")) out.push(`function _cIntDiv(a, b) { if (b === 0) throw _WD; const r = a % b; return ((a - r) / b) + 0; }`);
    if (has("cIntRem")) out.push(`function _cIntRem(a, b) { if (b === 0) throw _WD; return (a % b) + 0; }`);
    if (has("cW32Div")) out.push(`function _cW32Div(a, b) { const x = a | 0, y = b | 0; if (y === 0) throw _WD; if (x === -2147483648 && y === -1) return -2147483648; return ((x - (x % y)) / y) | 0; }`);
    if (has("cW32Rem")) out.push(`function _cW32Rem(a, b) { const x = a | 0, y = b | 0; if (y === 0) throw _WD; if (x === -2147483648 && y === -1) return 0; return (x % y) | 0; }`);
    if (has("cW32BigDiv")) out.push(`function _cW32BigDiv(a, b) { const x = BigInt.asIntN(32, a), y = BigInt.asIntN(32, b); if (y === 0n) throw _WD; if (x === -2147483648n && y === -1n) return -2147483648n; return BigInt.asIntN(32, x / y); }`);
    if (has("cW32BigRem")) out.push(`function _cW32BigRem(a, b) { const x = BigInt.asIntN(32, a), y = BigInt.asIntN(32, b); if (y === 0n) throw _WD; if (x === -2147483648n && y === -1n) return 0n; return BigInt.asIntN(32, x % y); }`);
    if (has("cBigDiv")) out.push(`function _cBigDiv(a, b) { if (b === 0n) throw _WD; return a / b; }`);
    if (has("cBigRem")) out.push(`function _cBigRem(a, b) { if (b === 0n) throw _WD; return a % b; }`);
    if (has("cBigDivEuclid")) out.push(`function _cBigDivEuclid(a, b) { if (b === 0n) throw _WD; const r = a % b; let q = a / b; if (r < 0n) q = b > 0n ? q - 1n : q + 1n; return q; }`);
    if (has("cBigRemEuclid")) out.push(`function _cBigRemEuclid(a, b) { if (b === 0n) throw _WD; let r = a % b; if (r < 0n) r += b > 0n ? b : -b; return r; }`);
    if (has("cDecMul")) {
      out.push([
        `function _cDecMul(a, sA, b, sB, sOut, mode) {`,
        `  const shift = sA + sB - sOut;`,
        `  if (shift === 0) return a * b;`,
        `  if (shift > 0) return _roundBigDiv(a * b, _pow10Big(shift), mode);`,
        `  return a * b * _pow10Big(-shift);`,
        `}`,
      ].join("\n"));
    }
    if (has("cDecDiv")) {
      out.push([
        `function _cDecDiv(a, sA, b, sB, sOut, mode) {`,
        `  if (b === 0n) throw _WD;`,
        `  const k = sOut + sB - sA;`,
        `  if (k === 0) return _roundBigDiv(a, b, mode);`,
        `  if (k > 0) return _roundBigDiv(a * _pow10Big(k), b, mode);`,
        `  return _roundBigDiv(a, b * _pow10Big(-k), mode);`,
        `}`,
      ].join("\n"));
    }
    if (has("cEq")) {
      out.push([
        `function _cEq(a, b) {`,
        `  const stk = [a, b];`,
        `  while (stk.length > 0) {`,
        `    const y = stk.pop(), x = stk.pop();`,
        `    if (x === y) continue;`,
        `    if ((typeof x === "bigint" && typeof y === "number") || (typeof x === "number" && typeof y === "bigint")) { if (x == y) continue; return false; }`,
        `    if (x === null || y === null || typeof x !== "object" || typeof y !== "object") return false;`,
        `    if (Array.isArray(x)) {`,
        `      if (!Array.isArray(y) || x.length !== y.length) return false;`,
        `      for (let i = 0; i < x.length; i++) stk.push(x[i], y[i]);`,
        `      continue;`,
        `    }`,
        `    if (Object.getPrototypeOf(x) !== Object.getPrototypeOf(y)) return false;`,
        `    const kx = Object.keys(x), ky = Object.keys(y);`,
        `    if (kx.length !== ky.length) return false;`,
        `    for (let i = 0; i < kx.length; i++) {`,
        `      const k = kx[i];`,
        `      if (!Object.hasOwn(y, k)) return false;`,
        `      stk.push(x[k], y[k]);`,
        `    }`,
        `  }`,
        `  return true;`,
        `}`,
      ].join("\n"));
    }

    if (has("failSentinel")) {
      // Perf P1: Prototype `_fail = true` enables faster discriminator than `instanceof _Fail`!
      out.push([
        `class _Fail {`,
        `  constructor(error) { this.error = error; }`,
        `}`,
        `Object.defineProperty(_Fail.prototype, "_fail", { value: true, enumerable: false, writable: false, configurable: false });`,
        ...freezeProtoLines("_Fail"),
      ].join("\n"));
    }

    if (has("outOkErr")) {
      out.push([
        `class _Ok {`,
        `  constructor(value) { this.ok = true; this.value = value; }`,
        `}`,
        ...freezeProtoLines("_Ok"),
        `class _Err {`,
        `  constructor(error) { this.ok = false; this.error = error; }`,
        `}`,
        ...freezeProtoLines("_Err"),
        `class _ErrObj {`,
        `  constructor(kind, message, details, suggestions) {`,
        `    this.kind = kind;`,
        `    this.message = message;`,
        `    this.details = details;`,
        `    if (suggestions !== undefined) this.suggestions = suggestions;`,
        `  }`,
        `}`,
        ...freezeProtoLines("_ErrObj"),
        `class _EmptyDet {}`,
        ...freezeProtoLines("_EmptyDet"),
        `const _EMPTY_DETAILS = Object.freeze(new _EmptyDet());`,
      ].join("\n"));
    }

    if (has("adtTagObjs")) {
      out.push([
        `class _TagObj {`,
        `  constructor(tag) { this.tag = tag; }`,
        `}`,
        ...freezeProtoLines("_TagObj"),
        `class _TagValObj {`,
        `  constructor(tag, value) { this.tag = tag; this.value = value; }`,
        `}`,
        ...freezeProtoLines("_TagValObj"),
        `class _TagValsObj {`,
        `  constructor(tag, values) { this.tag = tag; this.values = values; }`,
        `}`,
        ...freezeProtoLines("_TagValsObj"),
      ].join("\n"));
    }

    if (has("i53Add")) out.push(`function _i53Add(a, b) { const r = a + b; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapIntOverflow("Int add overflow"); return r + 0; }`);
    if (has("i53Sub")) out.push(`function _i53Sub(a, b) { const r = a - b; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapIntOverflow("Int sub overflow"); return r + 0; }`);
    if (has("i53Mul")) out.push(`function _i53Mul(a, b) { const r = a * b; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapIntOverflow("Int mul overflow"); return r + 0; }`);
    if (has("i53Neg")) out.push(`function _i53Neg(a) { const r = -a; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapIntOverflow("Int neg overflow"); return r + 0; }`);
    if (has("i53Div")) out.push(`function _i53Div(a, b) { if (b === 0) _trapDivByZero("Int div by zero"); const r = a % b; return ((a - r) / b) + 0; }`);
    if (has("i53Rem")) out.push(`function _i53Rem(a, b) { if (b === 0) _trapDivByZero("Int rem by zero"); return (a % b) + 0; }`);
    if (has("i53DivEuclid")) out.push(`function _i53DivEuclid(a, b) { if (b === 0) _trapDivByZero("Int div_euclid by zero"); const r = a % b; let q = (a - r) / b; if (r < 0) q = b > 0 ? q - 1 : q + 1; return q + 0; }`);
    if (has("i53RemEuclid")) out.push(`function _i53RemEuclid(a, b) { if (b === 0) _trapDivByZero("Int rem_euclid by zero"); let r = a % b; if (r < 0) r += b > 0 ? b : -b; return r + 0; }`);
    if (has("i32Add")) out.push(`function _i32Add(a, b) { const r = a + b; if (!(r >= -2147483648 && r <= 2147483647)) _trapInt32Overflow("Int32 add overflow"); return r + 0; }`);
    if (has("i32Sub")) out.push(`function _i32Sub(a, b) { const r = a - b; if (!(r >= -2147483648 && r <= 2147483647)) _trapInt32Overflow("Int32 sub overflow"); return r + 0; }`);
    if (has("i32Mul")) out.push(`function _i32Mul(a, b) { const r = a * b; if (!(r >= -2147483648 && r <= 2147483647)) _trapInt32Overflow("Int32 mul overflow"); return r + 0; }`);
    if (has("i32Neg")) out.push(`function _i32Neg(a) { if (a === -2147483648) _trapInt32Overflow("-Int32.MIN overflow"); return (-a) + 0; }`);
    if (has("i32Div")) out.push(`function _i32Div(a, b) { if (b === 0) _trapDivByZero("Int32 div by zero"); if (a === -2147483648 && b === -1) _trapInt32Overflow("Int32.MIN / -1 overflow"); const r = a % b; return ((a - r) / b) + 0; }`);
    if (has("i32Rem")) out.push(`function _i32Rem(a, b) { if (b === 0) _trapDivByZero("Int32 rem by zero"); if (a === -2147483648 && b === -1) return 0; return (a % b) + 0; }`);
    if (has("w32Div")) out.push(`function _w32Div(a, b) { const x = a | 0, y = b | 0; if (y === 0) _trapDivByZero("WrapInt32 div by zero"); if (x === -2147483648 && y === -1) return -2147483648; return ((x - (x % y)) / y) | 0; }`);
    if (has("w32Rem")) out.push(`function _w32Rem(a, b) { const x = a | 0, y = b | 0; if (y === 0) _trapDivByZero("WrapInt32 rem by zero"); if (x === -2147483648 && y === -1) return 0; return (x % y) | 0; }`);
    if (has("bigDiv")) out.push(`function _bigDiv(a, b) { if (b === 0n) _trapDivByZero("BigInt div by zero"); return a / b; }`);
    if (has("bigRem")) out.push(`function _bigRem(a, b) { if (b === 0n) _trapDivByZero("BigInt rem by zero"); return a % b; }`);

    if (has("d53Add")) out.push(`function _d53Add(a, b) { const r = a + b; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapDecimalOverflow("Decimal53 add overflow"); return r + 0; }`);
    if (has("d53Sub")) out.push(`function _d53Sub(a, b) { const r = a - b; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapDecimalOverflow("Decimal53 sub overflow"); return r + 0; }`);
    if (has("d53Neg")) out.push(`function _d53Neg(a) { const r = -a; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapDecimalOverflow("Decimal53 neg overflow"); return r + 0; }`);
    if (has("d53MulInt")) out.push(`function _d53MulInt(a, n) { const r = a * n; if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapDecimalOverflow("Decimal53 mul_int overflow"); return r + 0; }`);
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
      out.push(`function _d53FromBig(b) { if (b < -9007199254740991n || b > 9007199254740991n) _trapDecimalOverflow("Decimal53 overflow"); return Number(b) + 0; }`);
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
        `    if (!(r >= -9007199254740991 && r <= 9007199254740991)) _trapDecimalOverflow("Decimal53 mul overflow");`,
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
    if (has("arrPush")) out.push(`function _arrPush(arr, v) { if (arr.length >= 4294967295) _trapArrayMaxLen("Array MAX_LEN exceeded"); const out = arr.slice(); out.push(v); return out; }`);
    if (has("arrConcat")) out.push(`function _arrConcat(a, b) { if (a.length + b.length > 4294967295) _trapArrayMaxLen("Array MAX_LEN exceeded"); return a.concat(b); }`);
    if (has("arrSlice")) out.push(`function _arrSlice(arr, s, e) { if (s < 0 || e < s || e > arr.length) _trapIndex("Array slice out of bounds"); return arr.slice(s, e); }`);
    if (has("arrayBuilder")) {
      // M10: Scoped ArrayBuilder with true private `#items` detached on finish!
      out.push([
        `class _ArrayBuilder {`,
        `  #items = [];`,
        `  push(x) {`,
        `    const a = this.#items;`,
        `    if (a === null) _trapBuilderFinished("Cannot push to a finished ArrayBuilder");`,
        `    if (a.length >= 4294967295) _trapArrayMaxLen("Array MAX_LEN exceeded");`,
        `    a.push(x);`,
        `  }`,
        `  len() {`,
        `    const a = this.#items;`,
        `    if (a === null) _trapBuilderFinished("Cannot read length of a finished ArrayBuilder");`,
        `    return a.length;`,
        `  }`,
        `  static _finish(b) {`,
        `    const a = b.#items;`,
        `    if (a === null) _trapBuilderFinished("ArrayBuilder already finished");`,
        `    b.#items = null;`,
        `    return a;`,
        `  }`,
        `  static _abort(b) { b.#items = null; }`,
        `}`,
        ...freezeProtoLines("_ArrayBuilder"),
        `function _arrayBuild(fn) {`,
        `  const b = new _ArrayBuilder();`,
        `  let res;`,
        `  try {`,
        `    res = fn(b);`,
        `  } catch (e) {`,
        `    _ArrayBuilder._abort(b);`,
        `    throw e;`,
        `  }`,
        `  if (res !== null && (typeof res === "object" || typeof res === "function") && typeof res.then === "function") {`,
        `    _ArrayBuilder._abort(b);`,
        `    _trapBound("Array.build callback must be strictly synchronous");`,
        `  }`,
        `  return _ArrayBuilder._finish(b);`,
        `}`,
      ].join("\n"));
    }

    if (has("tautEq")) {
      // B3 / Should-Fix #5: Iterative stack-based equality using `Object.getPrototypeOf` (handles 100k lists & frozen prototypes)!
      out.push([
        `function _tautEq(a, b) {`,
        `  const stk = [a, b];`,
        `  while (stk.length > 0) {`,
        `    const y = stk.pop(), x = stk.pop();`,
        `    if (x === y) continue;`,
        `    if (x === null || y === null || typeof x !== "object" || typeof y !== "object") return false;`,
        `    if (Array.isArray(x)) {`,
        `      if (!Array.isArray(y) || x.length !== y.length) return false;`,
        `      for (let i = 0; i < x.length; i++) stk.push(x[i], y[i]);`,
        `      continue;`,
        `    }`,
        `    if (Object.getPrototypeOf(x) !== Object.getPrototypeOf(y)) return false;`,
        `    const kx = Object.keys(x), ky = Object.keys(y);`,
        `    if (kx.length !== ky.length) return false;`,
        `    for (let i = 0; i < kx.length; i++) {`,
        `      const k = kx[i];`,
        `      if (!Object.hasOwn(y, k)) return false;`,
        `      stk.push(x[k], y[k]);`,
        `    }`,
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
        `Object.defineProperty(_BndFail.prototype, "_bf", { value: true, enumerable: false, writable: false, configurable: false });`,
        `Object.freeze(_BndFail.prototype);`,
        `class _BndDet {`,
        `  constructor(path, expected, redacted) {`,
        `    this.path = path;`,
        `    if (expected !== undefined) this.expected = expected;`,
        `    if (redacted) this.redacted = true;`,
        `  }`,
        `}`,
        ...freezeProtoLines("_BndDet"),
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
        `function _inBigInt(raw, min, max, label, b, secret) {`,
        `  let v;`,
        `  if (typeof raw === "bigint") v = raw;`,
        `  else if (typeof raw === "string") {`,
        `    if (raw.length > 1024) return _bfType(label, secret);`,
        `    if (b !== null) {`,
        `      b.bytes += raw.length * 2;`,
        `      if (b.bytes > 33554432) return _bfCap("Taut.Boundary.ByteLimitExceeded", "Payload exceeds 32 MiB byte limit", label, secret);`,
        `    }`,
        `    if (!/^-?(0|[1-9][0-9]*)$/.test(raw)) return _bfType(label, secret);`,
        `    v = BigInt(raw);`,
        `  } else return _bfType(label, secret);`,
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
    const mod = this.rootChecked.module;
    const modName = this.rootChecked.iface.moduleName;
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

    // M8: Reserve all declared type names FIRST so `<Name>Input` NEVER collides with another type (e.g. `Order` + `OrderInput`)!
    const usedTsNames = new Set<string>([
      "BoundaryErrorKind",
      "BoundaryError",
      "Outcome",
    ]);
    const tsOutNames = new Map<string, string>();
    const tsInNames = new Map<string, string>();

    const allocTsName = (base: string): string => {
      let cand = base;
      let i = 2;
      while (usedTsNames.has(cand)) {
        cand = `${base}_${i++}`;
      }
      usedTsNames.add(cand);
      return cand;
    };

    // Pass 1: Allocate output names for all root `pub` decls.
    for (const item of mod.decls) {
      if (
        (item.kind === "DomainDecl" ||
          item.kind === "OpaqueTypeDecl" ||
          item.kind === "StructDecl" ||
          item.kind === "AdtDecl" ||
          item.kind === "ErrorDecl") &&
        item.isPub
      ) {
        const key = `${modName}.${item.name.name}`;
        tsOutNames.set(key, allocTsName(item.name.name));
      }
    }

    // Pass 2: Collect all transitively referenced types (including private & imported types!) from public decls and export fns.
    const refDomains = new Map<string, DomainDef>();
    const refOpaques = new Map<string, OpaqueDef>();
    const refStructs = new Map<string, StructDef>();
    const refAdts = new Map<string, AdtDef>();
    const refErrors = new Map<string, ErrorDef>();
    const visitedRefKeys = new Set<string>();

    const recordTyRefs = (ty: Ty): void => {
      switch (ty.kind) {
        case "Domain": {
          const key = `${ty.moduleName}.${ty.name}`;
          if (visitedRefKeys.has(`D:${key}`)) return;
          visitedRefKeys.add(`D:${key}`);
          const def = this.resolveDomainDef(ty.moduleName, ty.name);
          if (def !== undefined) {
            refDomains.set(key, def);
            if (!tsOutNames.has(key)) {
              tsOutNames.set(key, allocTsName(this.typeSymbol(ty.moduleName, ty.name)));
            }
          }
          return;
        }
        case "Opaque": {
          const key = `${ty.moduleName}.${ty.name}`;
          if (!visitedRefKeys.has(`O:${key}`)) {
            visitedRefKeys.add(`O:${key}`);
            const def = this.resolveOpaqueDef(ty.moduleName, ty.name);
            if (def !== undefined && def.baseType !== null) {
              refOpaques.set(key, def);
              if (!tsOutNames.has(key)) {
                tsOutNames.set(key, allocTsName(this.typeSymbol(ty.moduleName, ty.name)));
              }
              recordTyRefs(def.baseType);
            }
          }
          for (const a of ty.args) recordTyRefs(a);
          return;
        }
        case "Struct": {
          const key = `${ty.moduleName}.${ty.name}`;
          if (!visitedRefKeys.has(`S:${key}`)) {
            visitedRefKeys.add(`S:${key}`);
            const def = this.resolveStructDef(ty.moduleName, ty.name);
            if (def !== undefined) {
              refStructs.set(key, def);
              if (!tsOutNames.has(key)) {
                tsOutNames.set(key, allocTsName(this.typeSymbol(ty.moduleName, ty.name)));
              }
              for (const fTy of def.fields.values()) recordTyRefs(fTy);
            }
          }
          for (const a of ty.args) recordTyRefs(a);
          return;
        }
        case "Adt": {
          const key = `${ty.moduleName}.${ty.name}`;
          if (!visitedRefKeys.has(`A:${key}`)) {
            visitedRefKeys.add(`A:${key}`);
            const def = this.resolveAdtDef(ty.moduleName, ty.name);
            if (def !== undefined) {
              refAdts.set(key, def);
              if (!tsOutNames.has(key)) {
                tsOutNames.set(key, allocTsName(this.typeSymbol(ty.moduleName, ty.name)));
              }
              for (const shape of def.variants.values()) {
                if (shape.kind === "Tuple") {
                  for (const t of shape.types) recordTyRefs(t);
                } else if (shape.kind === "Record") {
                  for (const t of shape.fields.values()) recordTyRefs(t);
                }
              }
            }
          }
          for (const a of ty.args) recordTyRefs(a);
          return;
        }
        case "Error": {
          const key = `${ty.moduleName}.${ty.name}`;
          if (visitedRefKeys.has(`E:${key}`)) return;
          visitedRefKeys.add(`E:${key}`);
          const def = this.resolveErrorDef(ty.moduleName, ty.name);
          if (def !== undefined) {
            refErrors.set(key, def);
            if (!tsOutNames.has(key)) {
              tsOutNames.set(key, allocTsName(this.typeSymbol(ty.moduleName, ty.name)));
            }
            for (const shape of def.variants.values()) {
              if (shape.kind === "Tuple") {
                for (const t of shape.types) recordTyRefs(t);
              } else if (shape.kind === "Record") {
                for (const t of shape.fields.values()) recordTyRefs(t);
              }
            }
          }
          return;
        }
        case "ErrorSet":
          for (const e of ty.errors) recordTyRefs(e);
          return;
        case "Array":
          recordTyRefs(ty.element);
          return;
        case "Tuple":
          for (const e of ty.elements) recordTyRefs(e);
          return;
        case "Record":
          for (const v of ty.fields.values()) recordTyRefs(v);
          return;
        case "Secret":
          recordTyRefs(ty.inner);
          return;
        case "Fn":
          for (const p of ty.params) recordTyRefs(p);
          recordTyRefs(ty.returnType);
          return;
        default:
          return;
      }
    };

    for (const item of mod.decls) {
      if (item.kind === "DomainDecl" && item.isPub) {
        const def = this.rootChecked.iface.domains.get(item.name.name);
        if (def !== undefined) refDomains.set(`${modName}.${def.name}`, def);
      } else if (item.kind === "OpaqueTypeDecl" && item.isPub) {
        const def = this.rootChecked.iface.opaques.get(item.name.name);
        if (def !== undefined && def.baseType !== null) {
          refOpaques.set(`${modName}.${def.name}`, def);
          recordTyRefs(def.baseType);
        }
      } else if (item.kind === "StructDecl" && item.isPub) {
        const def = this.rootChecked.iface.structs.get(item.name.name);
        if (def !== undefined) {
          refStructs.set(`${modName}.${def.name}`, def);
          for (const fTy of def.fields.values()) recordTyRefs(fTy);
        }
      } else if (item.kind === "AdtDecl" && item.isPub) {
        const def = this.rootChecked.iface.adts.get(item.name.name);
        if (def !== undefined) {
          refAdts.set(`${modName}.${def.name}`, def);
          for (const shape of def.variants.values()) {
            if (shape.kind === "Tuple") {
              for (const t of shape.types) recordTyRefs(t);
            } else if (shape.kind === "Record") {
              for (const t of shape.fields.values()) recordTyRefs(t);
            }
          }
        }
      } else if (item.kind === "ErrorDecl" && item.isPub) {
        const def = this.rootChecked.iface.errors.get(item.name.name);
        if (def !== undefined) {
          refErrors.set(`${modName}.${def.name}`, def);
          for (const shape of def.variants.values()) {
            if (shape.kind === "Tuple") {
              for (const t of shape.types) recordTyRefs(t);
            } else if (shape.kind === "Record") {
              for (const t of shape.fields.values()) recordTyRefs(t);
            }
          }
        }
      } else if (item.kind === "FnDecl" && item.isExport && item.body !== null) {
        const sig = this.rootChecked.fnSigs.get(item);
        if (sig !== undefined) {
          for (const p of sig.params) recordTyRefs(p.type);
          recordTyRefs(sig.returnType);
          for (const e of sig.fails) recordTyRefs(e);
        }
      }
    }

    // Pass 3: Allocate collision-free input alias names AFTER all output names are reserved!
    for (const [key, outName] of tsOutNames) {
      if (!refErrors.has(key)) {
        tsInNames.set(key, allocTsName(`${outName}Input`));
      }
    }

    const fmtPropKey = (name: string): string =>
      /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);

    const tyToTs = (ty: Ty, mode: "in" | "out"): string => {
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
        case "Domain": {
          const key = `${ty.moduleName}.${ty.name}`;
          return mode === "in" ? (tsInNames.get(key) ?? `${ty.name}Input`) : (tsOutNames.get(key) ?? ty.name);
        }
        case "Opaque": {
          const key = `${ty.moduleName}.${ty.name}`;
          const args = ty.args.length > 0 ? `<${ty.args.map((a) => tyToTs(a, mode)).join(", ")}>` : "";
          const base = mode === "in" ? (tsInNames.get(key) ?? `${ty.name}Input`) : (tsOutNames.get(key) ?? ty.name);
          return `${base}${args}`;
        }
        case "Struct": {
          const key = `${ty.moduleName}.${ty.name}`;
          const args = ty.args.length > 0 ? `<${ty.args.map((a) => tyToTs(a, mode)).join(", ")}>` : "";
          const base = mode === "in" ? (tsInNames.get(key) ?? `${ty.name}Input`) : (tsOutNames.get(key) ?? ty.name);
          return `${base}${args}`;
        }
        case "Adt": {
          const key = `${ty.moduleName}.${ty.name}`;
          const args = ty.args.length > 0 ? `<${ty.args.map((a) => tyToTs(a, mode)).join(", ")}>` : "";
          const base = mode === "in" ? (tsInNames.get(key) ?? `${ty.name}Input`) : (tsOutNames.get(key) ?? ty.name);
          return `${base}${args}`;
        }
        case "Error": {
          const key = `${ty.moduleName}.${ty.name}`;
          return tsOutNames.get(key) ?? ty.name;
        }
        case "ErrorSet":
          return ty.errors.map((e) => tsOutNames.get(`${e.moduleName}.${e.name}`) ?? e.name).join(" | ");
        case "Array":
          return `readonly (${tyToTs(ty.element, mode)})[]`;
        case "Tuple":
          return `readonly [${ty.elements.map((e) => tyToTs(e, mode)).join(", ")}]`;
        case "Record": {
          const fs = [...ty.fields.entries()]
            .map(([k, v]) => `readonly ${fmtPropKey(k)}: ${tyToTs(v, mode)}`)
            .join("; ");
          return `{ ${fs} }`;
        }
        case "Secret":
          return mode === "in" ? tyToTs(ty.inner, "in") : `"[REDACTED]"`;
        case "TypeVar":
          return ty.name;
        case "Fn":
          return `(${ty.params.map((p, i) => `a${i}: ${tyToTs(p, "in")}`).join(", ")}) => ${tyToTs(ty.returnType, "out")}`;
      }
    };

    // Emit Domains
    for (const [key, def] of refDomains) {
      const outName = tsOutNames.get(key)!;
      const inName = tsInNames.get(key)!;
      const brand = `${def.moduleName}.${def.name}`;
      const rawTs = this.domainBaseTs(def.base);
      // M8: Parenthesize union base types before `&`!
      const brandedBase = needsUnionParensInTs(rawTs) ? `(${rawTs})` : rawTs;
      lines.push(
        `export type ${outName} = ${brandedBase} & { readonly __taut_brand: ${JSON.stringify(brand)} };`,
        `export type ${inName} = ${outName} | ${rawTs};`,
        ``,
      );
    }

    // Emit Opaques
    for (const [key, def] of refOpaques) {
      if (def.baseType === null) continue;
      const outName = tsOutNames.get(key)!;
      const inName = tsInNames.get(key)!;
      const brand = `${def.moduleName}.${def.name}`;
      const tps = def.typeParams.length > 0 ? `<${def.typeParams.join(", ")}>` : "";
      const rawOut = tyToTs(def.baseType, "out");
      const rawIn = tyToTs(def.baseType, "in");
      const brandedBase = needsUnionParensInTs(rawOut) ? `(${rawOut})` : rawOut;
      lines.push(
        `export type ${outName}${tps} = ${brandedBase} & { readonly __taut_brand: ${JSON.stringify(brand)} };`,
        `export type ${inName}${tps} = ${outName}${tps} | ${rawIn};`,
        ``,
      );
    }

    // Emit Structs
    for (const [key, def] of refStructs) {
      const outName = tsOutNames.get(key)!;
      const inName = tsInNames.get(key)!;
      const tps = def.typeParams.length > 0 ? `<${def.typeParams.join(", ")}>` : "";
      lines.push(`export interface ${outName}${tps} {`);
      for (const fName of def.fieldOrder) {
        const fTy = def.fields.get(fName)!;
        lines.push(`  readonly ${fmtPropKey(fName)}: ${tyToTs(fTy, "out")};`);
      }
      lines.push(`}`, ``);
      lines.push(`export interface ${inName}${tps} {`);
      for (const fName of def.fieldOrder) {
        const fTy = def.fields.get(fName)!;
        lines.push(`  readonly ${fmtPropKey(fName)}: ${tyToTs(fTy, "in")};`);
      }
      lines.push(`}`, ``);
    }

    // Emit ADTs (with M6 `$tag` wire key for record variants having a field named `tag`!)
    for (const [key, def] of refAdts) {
      const outName = tsOutNames.get(key)!;
      const inName = tsInNames.get(key)!;
      const adtKey = `${def.moduleName}.${def.name}`;
      const tps = def.typeParams.length > 0 ? `<${def.typeParams.join(", ")}>` : "";
      if (this.nullaryAdts.has(adtKey)) {
        const union = [...def.variants.keys()].map((v) => JSON.stringify(v)).join(" | ");
        lines.push(`export type ${outName} = ${union};`, `export type ${inName} = ${outName};`, ``);
      } else {
        for (const mode of ["out", "in"] as const) {
          const typeName = mode === "in" ? inName : outName;
          const alts: string[] = [];
          for (const [vName, shape] of def.variants) {
            if (shape.kind === "Nullary") {
              alts.push(`  | { readonly tag: ${JSON.stringify(vName)} }`);
            } else if (shape.kind === "Tuple") {
              if (shape.types.length === 1) {
                alts.push(`  | { readonly tag: ${JSON.stringify(vName)}; readonly value: ${tyToTs(shape.types[0]!, mode)} }`);
              } else {
                const tsElems = shape.types.map((t) => tyToTs(t, mode)).join(", ");
                alts.push(`  | { readonly tag: ${JSON.stringify(vName)}; readonly values: readonly [${tsElems}] }`);
              }
            } else {
              const fs = [...shape.fields.entries()]
                .map(([k, t]) => `readonly ${fmtPropKey(adtVariantBoundaryKey(k))}: ${tyToTs(t, mode)}`)
                .join("; ");
              alts.push(`  | { readonly tag: ${JSON.stringify(vName)}; ${fs} }`);
            }
          }
          lines.push(`export type ${typeName}${tps} =\n${alts.join("\n")};`, ``);
        }
      }
    }

    // Emit Errors
    for (const [key, def] of refErrors) {
      const outName = tsOutNames.get(key)!;
      const qual = `${def.moduleName}.${def.name}`;
      const alts: string[] = [];
      for (const [vName, shape] of def.variants) {
        const kindStr = `${qual}.${vName}`;
        let detTs: string;
        if (shape.kind === "Nullary") {
          // Should-Fix #4: Never reference global `Readonly`/`Record` so user types named `Record`/`Readonly` cannot shadow!
          detTs = `{ readonly [x: string]: never }`;
        } else if (shape.kind === "Tuple") {
          detTs = `readonly [${shape.types.map((t) => tyToTs(t, "out")).join(", ")}]`;
        } else {
          const fs = [...shape.fields.entries()]
            .map(([k, t]) => `readonly ${fmtPropKey(k)}: ${tyToTs(t, "out")}`)
            .join("; ");
          detTs = `{ ${fs} }`;
        }
        alts.push(
          `  | {\n      readonly kind: ${JSON.stringify(kindStr)};\n      readonly message: string;\n      readonly details: ${detTs};\n    }`,
        );
      }
      lines.push(`export type ${outName} =\n${alts.join("\n")};`, ``);
    }

    // Emit Exported Functions (with M7 reserved export name support & M8 TS param escaping!)
    let dtsAliasIdx = 0;
    for (const item of mod.decls) {
      if (item.kind === "FnDecl" && item.isExport && item.body !== null) {
        const sig = this.rootChecked.fnSigs.get(item);
        if (sig === undefined) continue;
        const usedParams = new Set<string>();
        const params = sig.params
          .map((p, i) => {
            let name = tsParamIdent(p.name, i);
            while (usedParams.has(name)) name = `${name}_`;
            usedParams.add(name);
            return `  ${name}: ${tyToTs(p.type, "in")},`;
          })
          .join("\n");
        const retOk = tyToTs(sig.returnType, "out");
        const errUnion = [
          ...sig.fails.map((e) => tsOutNames.get(`${e.moduleName}.${e.name}`) ?? e.name),
          "BoundaryError",
        ].join(" | ");
        const needsAlias =
          JS_RESERVED.has(sig.name) ||
          sig.name.startsWith("_") ||
          !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(sig.name);
        if (needsAlias) {
          const aliasSym = `_ex$${dtsAliasIdx++}`;
          lines.push(
            `declare function ${aliasSym}(`,
            params,
            `): Outcome<${retOk}, ${errUnion}>;`,
            `export { ${aliasSym} as ${JSON.stringify(sig.name)} };`,
            ``,
          );
        } else {
          lines.push(`export function ${sig.name}(`, params, `): Outcome<${retOk}, ${errUnion}>;`, ``);
        }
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
        const def = this.resolveOpaqueDef(cur.moduleName, cur.name);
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

  /**
   * B1: Strictly injective, bracketed, length-prefixed, module-qualified canonical type key.
   * Mapped via `tyKeyId()` to short monotonic numeric IDs for emitted JS helper names.
   */
  private tyKey(ty: Ty): string {
    switch (ty.kind) {
      case "Decimal53":
        return `D53[${ty.scale}]`;
      case "DecimalBig":
        return `DBig[${ty.scale}]`;
      case "Domain":
        return `Dom[${ty.moduleName.length}:${ty.moduleName}.${ty.name.length}:${ty.name}]`;
      case "Opaque":
        return `Op[${ty.moduleName.length}:${ty.moduleName}.${ty.name.length}:${ty.name};${ty.args.length}:${ty.args.map((a) => this.tyKey(a)).join(",")}]`;
      case "Struct":
        return `S[${ty.moduleName.length}:${ty.moduleName}.${ty.name.length}:${ty.name};${ty.args.length}:${ty.args.map((a) => this.tyKey(a)).join(",")}]`;
      case "Adt":
        return `A[${ty.moduleName.length}:${ty.moduleName}.${ty.name.length}:${ty.name};${ty.args.length}:${ty.args.map((a) => this.tyKey(a)).join(",")}]`;
      case "Record": {
        const sorted = [...ty.fields.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
        return `Rec[${sorted.length}:${sorted.map(([k, v]) => `${k.length}:${k}=${this.tyKey(v)}`).join(",")}]`;
      }
      case "Array":
        return `Arr[${this.tyKey(ty.element)}]`;
      case "Tuple":
        return `Tup[${ty.elements.length}:${ty.elements.map((e) => this.tyKey(e)).join(",")}]`;
      case "Secret":
        return `Sec[${this.tyKey(ty.inner)}]`;
      case "Error":
        return `Err[${ty.moduleName.length}:${ty.moduleName}.${ty.name.length}:${ty.name}]`;
      case "ErrorSet":
        return `ErrS[${ty.errors.length}:${ty.errors.map((e) => `${e.moduleName.length}:${e.moduleName}.${e.name.length}:${e.name}`).join(",")}]`;
      case "TypeVar":
        return `TV[${ty.name.length}:${ty.name}]`;
      case "Fn":
        return `Fn[${ty.params.length}:${ty.params.map((p) => this.tyKey(p)).join(",")}->${this.tyKey(ty.returnType)}]`;
      default:
        return `K[${ty.kind}]`;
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
