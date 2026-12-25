/**
 * Taut Phase 0A — Executable Reference Interpreter & `MathInt`/`MathDecimal` Spec Evaluator.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §3 & §4.2.
 *
 * Authoritative operational semantics for Taut v3.3's core pure subset:
 * - Consumes `CheckedModule` / `CheckedProgram` from `typecheck.ts` and the shared typed
 *   `DecisionTree` from `patterns.ts` (zero duplicated pattern-matching logic).
 * - Strict left-to-right call-by-value evaluation using exact `numerics.ts` & `primitives.ts`.
 * - Nominal `domain` arithmetic (`D~` unnarrowed intermediates checked for base rep overflow;
 *   nominal `lo..=hi` + `DomainDecl.invariants` checked at narrowing obligations, `Domain.from_*`,
 *   and recursive container coercion), plus `struct` & `opaque type` invariants checked on every
 *   construction/update and validated recursively across containers & ADT/Error payloads.
 * - Guaranteed self-tail-call loop (`while (true)`, O(1) JS stack depth on 100k+ tail calls,
 *   zero-alloc scope reuse & fast-path 53-bit literals).
 * - Typed `fail` / `?` / `try ... catch` separate from `TautTrap` defects.
 * - Unbounded `MathInt` / `MathDecimal(s)` contract evaluator (`requires`, `ensures`,
 *   `invariant`, `Array.fold` hoisted inline `invariant`, `Array.sum_by`, `Array.prefix_sum_by`)
 *   with path-sensitive short-circuit evaluation, callee `requires`, and WD domain checks.
 */

import {
  type BinaryExpr,
  type BlockExpr,
  type CallArg,
  type CallExpr,
  type Expr,
  type FieldExpr,
  type FnDecl,
  type ForExpr,
  type IfExpr,
  type LambdaExpr,
  type LetDecl,
  type MatchArm,
  type MatchExpr,
  type Pattern,
  type PipeExpr,
  type RecordLitExpr,
  type StructLitExpr,
  type TryExpr,
  type TypeExpr,
  type UnaryExpr,
} from "./ast.ts";
import {
  ARRAY_MAX_LEN,
  MAX_INT32,
  MAX_INT32_BIG,
  MAX_SAFE_INT,
  MAX_SAFE_INT_BIG,
  MIN_INT32,
  MIN_INT32_BIG,
  MIN_SAFE_INT,
  MIN_SAFE_INT_BIG,
  TautTrap,
  safePreview,
  type RoundingMode,
} from "./errors.ts";
import {
  MathDecimal,
  MathInt,
  bigIntAdd,
  bigIntDiv,
  bigIntMul,
  bigIntNeg,
  bigIntRem,
  bigIntSub,
  checkDecimal53Coeff,
  checkInt32,
  checkInt53,
  checkNominalBounds,
  checkNominalBoundsBig,
  decimal53Add,
  decimal53Div,
  decimal53Mul,
  decimal53MulInt,
  decimal53Neg,
  decimal53Sub,
  decimalBigAdd,
  decimalBigDiv,
  decimalBigMul,
  decimalBigMulInt,
  decimalBigNeg,
  decimalBigSub,
  finiteFloat,
  finiteFloatAdd,
  finiteFloatCmp,
  finiteFloatDiv,
  finiteFloatEq,
  finiteFloatMul,
  finiteFloatNeg,
  finiteFloatSub,
  float64TotalCmp,
  int32Add,
  int32Div,
  int32Mul,
  int32Neg,
  int32Rem,
  int32Sub,
  intAdd,
  intDiv,
  intDivEuclid,
  intMul,
  intNeg,
  intRem,
  intRemEuclid,
  intSub,
  mathEq,
  parseDecimal53Literal,
  parseDecimalBigLiteral,
  wrapInt32,
  wrapInt32Add,
  wrapInt32Div,
  wrapInt32Mul,
  wrapInt32Neg,
  wrapInt32Rem,
  wrapInt32Sub,
} from "./numerics.ts";
import {
  ArrayBuilder,
  arrayBuild,
  arrayConcat,
  arrayCopyDense,
  arrayGet,
  arrayLen,
  arrayPush,
  arraySet,
  arraySlice,
  textAssertWellFormed,
  textCompareScalar,
  textCompareUtf16,
  textConcat,
  textEq,
  textIsEmpty,
  textScalarCount,
  textUtf16Len,
  textUtf8ByteLen,
} from "./primitives.ts";
import {
  type AccessPath,
  type CompiledMatch,
  type DecisionTree,
  type DomainTy,
  type SwitchTest,
  type Ty,
  type VariantShape,
} from "./patterns.ts";
import {
  type CheckedModule,
  type CheckedProgram,
  type DomainDef,
  type OpaqueDef,
  type StructDef,
} from "./typecheck.ts";

// ============================================================================
// Runtime Value Representation
// ============================================================================

export type DomainInnerVal =
  | { readonly kind: "Int"; readonly value: number }
  | { readonly kind: "Int32"; readonly value: number }
  | { readonly kind: "BigInt"; readonly value: bigint }
  | { readonly kind: "Decimal53"; readonly coeff: number; readonly scale: number }
  | { readonly kind: "DecimalBig"; readonly coeff: bigint; readonly scale: number };

export type VariantPayloadVal =
  | { readonly kind: "Nullary" }
  | { readonly kind: "Tuple"; readonly args: readonly TautValue[] }
  | { readonly kind: "Record"; readonly fields: ReadonlyMap<string, TautValue> };

export interface ClosureVal {
  readonly kind: "Closure";
  readonly moduleName: string;
  readonly fnDecl: FnDecl | null;
  readonly lambdaExpr: LambdaExpr | null;
  readonly params: readonly string[];
  readonly body: Expr;
  readonly env: RuntimeEnv;
  readonly builtinFn?: (args: readonly TautValue[], inContract: boolean) => TautValue;
}

export interface ArrayBuilderVal {
  readonly kind: "ArrayBuilder";
  readonly builder: ArrayBuilder<TautValue>;
}

export type TautValue =
  | { readonly kind: "Int"; readonly value: number }
  | { readonly kind: "Int32"; readonly value: number }
  | { readonly kind: "WrapInt32"; readonly value: number }
  | { readonly kind: "BigInt"; readonly value: bigint }
  | { readonly kind: "Decimal53"; readonly coeff: number; readonly scale: number }
  | { readonly kind: "DecimalBig"; readonly coeff: bigint; readonly scale: number }
  | { readonly kind: "Float64"; readonly value: number }
  | { readonly kind: "FiniteFloat"; readonly value: number }
  | { readonly kind: "Bool"; readonly value: boolean }
  | { readonly kind: "Text"; readonly value: string }
  | { readonly kind: "Unit" }
  | {
      readonly kind: "Domain";
      readonly moduleName: string;
      readonly name: string;
      readonly inner: DomainInnerVal;
    }
  | {
      readonly kind: "Opaque";
      readonly moduleName: string;
      readonly name: string;
      readonly inner: TautValue;
    }
  | {
      readonly kind: "Struct";
      readonly moduleName: string;
      readonly name: string;
      readonly fields: ReadonlyMap<string, TautValue>;
    }
  | { readonly kind: "Record"; readonly fields: ReadonlyMap<string, TautValue> }
  | { readonly kind: "Tuple"; readonly elements: readonly TautValue[] }
  | { readonly kind: "Array"; readonly elements: readonly TautValue[] }
  | {
      readonly kind: "Variant";
      readonly ownerModule: string;
      readonly ownerName: string;
      readonly variant: string;
      readonly payload: VariantPayloadVal;
    }
  | ClosureVal
  | ArrayBuilderVal
  | { readonly kind: "MathInt"; readonly value: MathInt }
  | { readonly kind: "MathDecimal"; readonly value: MathDecimal };

export type OutcomeValue =
  | { readonly ok: true; readonly value: TautValue }
  | { readonly ok: false; readonly error: TautValue };

export interface InterpreterOptions {
  /**
   * When true (default), evaluates `requires`, `ensures`, `Array.fold` inline `invariant`s,
   * and input nominal invariants/domain bounds in unbounded `MathInt`/`MathDecimal` mode.
   * Nominal struct/opaque/domain construction invariants are ALWAYS checked even when false.
   */
  readonly checkContracts?: boolean | undefined;
}

// ============================================================================
// Public Value Constructors & Cached Singletons
// ============================================================================

export const V_TRUE: TautValue = { kind: "Bool", value: true };
export const V_FALSE: TautValue = { kind: "Bool", value: false };
export const V_UNIT: TautValue = { kind: "Unit" };

export function vInt(n: number): TautValue {
  return { kind: "Int", value: checkInt53(n) };
}

export function vInt32(n: number): TautValue {
  return { kind: "Int32", value: checkInt32(n) };
}

export function vWrapInt32(n: number): TautValue {
  return { kind: "WrapInt32", value: wrapInt32(n) };
}

export function vBigInt(n: bigint): TautValue {
  return { kind: "BigInt", value: n };
}

export function vDecimal53(coeff: number, scale: number): TautValue {
  return { kind: "Decimal53", coeff: checkDecimal53Coeff(coeff), scale };
}

export function vDecimalBig(coeff: bigint, scale: number): TautValue {
  return { kind: "DecimalBig", coeff, scale };
}

export function vFloat64(n: number): TautValue {
  return { kind: "Float64", value: n };
}

export function vFiniteFloat(n: number): TautValue {
  return { kind: "FiniteFloat", value: finiteFloat(n) };
}

export function vBool(value: boolean): TautValue {
  return value ? V_TRUE : V_FALSE;
}

export function vText(value: string): TautValue {
  return { kind: "Text", value: textAssertWellFormed(value) };
}

export function vTuple(elements: readonly TautValue[]): TautValue {
  return { kind: "Tuple", elements };
}

export function vArray(elements: readonly TautValue[]): TautValue {
  return { kind: "Array", elements: arrayCopyDense<TautValue>(elements) };
}

export function vRecord(fields: Record<string, TautValue>): TautValue {
  return { kind: "Record", fields: new Map(Object.entries(fields)) };
}

export function vStruct(
  moduleName: string,
  name: string,
  fields: Record<string, TautValue>,
): TautValue {
  return { kind: "Struct", moduleName, name, fields: new Map(Object.entries(fields)) };
}

export function vDomain(moduleName: string, name: string, inner: DomainInnerVal): TautValue {
  return { kind: "Domain", moduleName, name, inner };
}

export function vOpaque(moduleName: string, name: string, inner: TautValue): TautValue {
  return { kind: "Opaque", moduleName, name, inner };
}

export function vVariant(
  ownerModule: string,
  ownerName: string,
  variant: string,
  payload: VariantPayloadVal = { kind: "Nullary" },
): TautValue {
  return { kind: "Variant", ownerModule, ownerName, variant, payload };
}

export function vRoundingMode(mode: RoundingMode): TautValue {
  return vVariant("Core", "RoundingMode", mode);
}

// ============================================================================
// Internal Signals, Type Helpers & Environments
// ============================================================================

class TautFailSignal {
  readonly error: TautValue;
  constructor(error: TautValue) {
    this.error = error;
  }
}

interface SelfTailCallSignal {
  readonly __selfTailCall: true;
  readonly args: readonly TautValue[];
}

function isSelfTailCall(v: TautValue | SelfTailCallSignal): v is SelfTailCallSignal {
  return typeof v === "object" && v !== null && "__selfTailCall" in v;
}

class RuntimeEnv {
  readonly parent: RuntimeEnv | null;
  readonly bindings = new Map<string, TautValue>();

  constructor(parent: RuntimeEnv | null = null) {
    this.parent = parent;
  }

  get(name: string): TautValue | undefined {
    let cur: RuntimeEnv | null = this;
    while (cur !== null) {
      const val = cur.bindings.get(name);
      if (val !== undefined) return val;
      cur = cur.parent;
    }
    return undefined;
  }

  set(name: string, value: TautValue): void {
    this.bindings.set(name, value);
  }
}

interface LoadedModule {
  readonly checked: CheckedModule;
  readonly fnsByName: ReadonlyMap<string, FnDecl>;
  readonly letsByName: ReadonlyMap<string, LetDecl>;
  readonly narrowingsByExpr: ReadonlyMap<Expr, readonly DomainTy[]>;
  readonly hasNarrowings: boolean;
  readonly importedByFullPath: ReadonlyMap<string, string>;
  readonly importedByLeaf: ReadonlyMap<string, string | null>;
  readonly topValues: Map<string, TautValue>;
}

interface EvalCtx {
  readonly mod: LoadedModule;
  readonly inContract: boolean;
  readonly selfFn: FnDecl | null;
  readonly tryDepth: number;
}

function domainKey(moduleName: string, name: string): string {
  return `${moduleName}.${name}`;
}

function substituteTy(ty: Ty, subst: ReadonlyMap<string, Ty>): Ty {
  if (subst.size === 0) return ty;
  switch (ty.kind) {
    case "TypeVar":
      return subst.get(ty.name) ?? ty;
    case "Array":
      return { kind: "Array", element: substituteTy(ty.element, subst) };
    case "Tuple":
      return { kind: "Tuple", elements: ty.elements.map((e) => substituteTy(e, subst)) };
    case "Record": {
      const m = new Map<string, Ty>();
      for (const [k, v] of ty.fields) m.set(k, substituteTy(v, subst));
      return { kind: "Record", fields: m };
    }
    case "Opaque":
      return { ...ty, args: ty.args.map((a) => substituteTy(a, subst)) };
    case "Struct":
      return { ...ty, args: ty.args.map((a) => substituteTy(a, subst)) };
    case "Adt":
      return { ...ty, args: ty.args.map((a) => substituteTy(a, subst)) };
    case "Fn":
      return {
        ...ty,
        params: ty.params.map((p) => substituteTy(p, subst)),
        returnType: substituteTy(ty.returnType, subst),
      };
    case "Secret":
      return { kind: "Secret", inner: substituteTy(ty.inner, subst) };
    default:
      return ty;
  }
}

function makeTypeSubst(typeParams: readonly string[], args: readonly Ty[]): Map<string, Ty> {
  const subst = new Map<string, Ty>();
  const len = Math.min(typeParams.length, args.length);
  for (let i = 0; i < len; i++) {
    subst.set(typeParams[i]!, args[i]!);
  }
  return subst;
}

function isScalarNumericVal(val: TautValue): boolean {
  switch (val.kind) {
    case "Int":
    case "Int32":
    case "BigInt":
    case "Decimal53":
    case "DecimalBig":
    case "Domain":
      return true;
    default:
      return false;
  }
}

function tyMayNeedCoercion(ty: Ty): boolean {
  switch (ty.kind) {
    case "Domain":
    case "Opaque":
    case "Tuple":
    case "Array":
    case "Record":
    case "Struct":
    case "Adt":
    case "Error":
    case "ErrorSet":
      return true;
    default:
      return false;
  }
}

// Memoized parsed decimal coefficients for DecisionTree SwitchTest nodes
const decimalSwitchCache = new WeakMap<SwitchTest, { readonly coeff: bigint; readonly scale: number }>();

// ============================================================================
// Reference Interpreter Engine
// ============================================================================

export class ReferenceInterpreter {
  private readonly modules = new Map<string, LoadedModule>();
  private readonly checkContracts: boolean;

  constructor(program: CheckedProgram, options: InterpreterOptions = {}) {
    this.checkContracts = options.checkContracts ?? true;

    for (const modName of program.order) {
      const checked = program.modules.get(modName)!;
      const loaded = this.buildLoadedModule(checked);
      this.modules.set(modName, loaded);
    }

    // Evaluate top-level `let` bindings in topological module order
    for (const modName of program.order) {
      const loaded = this.modules.get(modName)!;
      const topEnv = new RuntimeEnv(null);
      const ctx: EvalCtx = { mod: loaded, inContract: false, selfFn: null, tryDepth: 0 };
      for (const decl of loaded.checked.module.decls) {
        if (decl.kind === "LetDecl") {
          const val = this.evalExpr(ctx, decl.value, topEnv, false) as TautValue;
          const sig = loaded.checked.iface.values.get(decl.name.name);
          const coerced = sig ? this.coerceToType(loaded, val, sig.type, false) : val;
          loaded.topValues.set(decl.name.name, coerced);
          topEnv.set(decl.name.name, coerced);
        }
      }
    }
  }

  static fromModule(checked: CheckedModule, options: InterpreterOptions = {}): ReferenceInterpreter {
    const modName = checked.iface.moduleName;
    return new ReferenceInterpreter(
      { modules: new Map([[modName, checked]]), order: [modName] },
      options,
    );
  }

  private buildLoadedModule(checked: CheckedModule): LoadedModule {
    const fnsByName = new Map<string, FnDecl>();
    const letsByName = new Map<string, LetDecl>();
    for (const decl of checked.module.decls) {
      if (decl.kind === "FnDecl") fnsByName.set(decl.name.name, decl);
      if (decl.kind === "LetDecl") letsByName.set(decl.name.name, decl);
    }

    const narrowingsByExpr = new Map<Expr, DomainTy[]>();
    for (const n of checked.narrowings) {
      const existing = narrowingsByExpr.get(n.expr);
      if (existing === undefined) {
        narrowingsByExpr.set(n.expr, [n.targetDomain]);
      } else {
        existing.push(n.targetDomain);
      }
    }

    const importedByFullPath = new Map<string, string>();
    const importedByLeaf = new Map<string, string | null>();
    for (const imp of checked.module.imports) {
      const full = imp.path.segments.map((s) => s.name).join(".");
      const leaf = imp.path.segments[imp.path.segments.length - 1]!.name;
      importedByFullPath.set(full, full);
      if (importedByLeaf.has(leaf)) {
        importedByLeaf.set(leaf, null);
      } else {
        importedByLeaf.set(leaf, full);
      }
    }

    return {
      checked,
      fnsByName,
      letsByName,
      narrowingsByExpr,
      hasNarrowings: narrowingsByExpr.size > 0,
      importedByFullPath,
      importedByLeaf,
      topValues: new Map(),
    };
  }

  /**
   * Invokes a named function in `moduleName`, returning `OutcomeValue` (`{ ok: true, value }`
   * or `{ ok: false, error }`). Traps (`TautTrap`) propagate as defects.
   */
  invoke(moduleName: string, fnName: string, args: readonly TautValue[]): OutcomeValue {
    const mod = this.modules.get(moduleName);
    if (mod === undefined) {
      throw new TautTrap("UnknownModule", `Unknown module '${moduleName}'`);
    }
    const fnDecl = mod.fnsByName.get(fnName);
    if (fnDecl === undefined || fnDecl.body === null) {
      throw new TautTrap("UnknownFunction", `Module '${moduleName}' has no executable function '${fnName}'`);
    }
    const sig = mod.checked.fnSigs.get(fnDecl);
    if (sig === undefined) {
      throw new TautTrap("InternalError", `Missing FnSig for '${moduleName}.${fnName}'`);
    }
    if (args.length !== sig.params.length) {
      throw new TautTrap(
        "ArityMismatch",
        `Function '${moduleName}.${fnName}' expects ${sig.params.length} args, got ${args.length}`,
      );
    }

    // Validate nominal invariants & domain bounds recursively on every input argument
    const validatedArgs = args.map((arg, i) => {
      const expectedTy = sig.params[i]!.type;
      const coerced = this.coerceToType(mod, arg, expectedTy, false);
      if (this.checkContracts) {
        this.validateValueInvariants(mod, coerced, expectedTy);
      }
      return coerced;
    });

    try {
      const result = this.callUserFn(mod, fnDecl, validatedArgs, false);
      return { ok: true, value: result };
    } catch (err) {
      if (err instanceof TautFailSignal) {
        return { ok: false, error: err.error };
      }
      throw err;
    }
  }

  /** Reads a top-level `let` binding from a loaded module. */
  getTopValue(moduleName: string, name: string): TautValue {
    const mod = this.modules.get(moduleName);
    if (mod === undefined) throw new TautTrap("UnknownModule", `Unknown module '${moduleName}'`);
    const v = mod.topValues.get(name);
    if (v === undefined) {
      throw new TautTrap("UnknownIdentifier", `Module '${moduleName}' has no top-level value '${name}'`);
    }
    return v;
  }

  // ==========================================================================
  // Function Call & Guaranteed Self-Tail-Call Loop (Zero-Alloc Scope Reuse)
  // ==========================================================================

  private callUserFn(
    mod: LoadedModule,
    fnDecl: FnDecl,
    initialArgs: readonly TautValue[],
    inContract: boolean,
  ): TautValue {
    if (fnDecl.body === null) {
      throw new TautTrap("UnimplementedFunction", `Function '${fnDecl.name.name}' has no body`);
    }
    const sig = mod.checked.fnSigs.get(fnDecl)!;
    const paramCount = fnDecl.params.length;
    const needsParamCoercion = !inContract && sig.params.some((p) => tyMayNeedCoercion(p.type));
    const needsEnsures = !inContract && this.checkContracts && fnDecl.ensures.length > 0;
    const needsRequires = this.checkContracts && fnDecl.requires.length > 0;

    // Coerce args for internal calls (ensures Opaque wrapping/invariants & Domain narrowing)
    const coercedInitialArgs = needsParamCoercion
      ? initialArgs.map((arg, i) => this.coerceToType(mod, arg, sig.params[i]!.type, false))
      : initialArgs;

    // Bind initial args for outer `ensures` only when ensures are actually checked
    let outerParamBindings: Map<string, TautValue> | null = null;
    if (needsEnsures) {
      outerParamBindings = new Map<string, TautValue>();
      for (let i = 0; i < paramCount; i++) {
        outerParamBindings.set(fnDecl.params[i]!.name.name, coercedInitialArgs[i]!);
      }
    }

    // Hoist loop-invariant ctx and reuse scope across self-tail-call iterations
    const ctx: EvalCtx = {
      mod,
      inContract,
      selfFn: !inContract ? fnDecl : null,
      tryDepth: 0,
    };
    const scope = new RuntimeEnv(null);
    let currentArgs = coercedInitialArgs;

    try {
      while (true) {
        for (let i = 0; i < paramCount; i++) {
          scope.set(fnDecl.params[i]!.name.name, currentArgs[i]!);
        }

        // SPEC §4.2.1: check callee `requires` whenever checkContracts is enabled (including inside contracts!)
        if (needsRequires) {
          this.checkRequires(mod, fnDecl, scope);
        }

        const raw = this.evalExpr(ctx, fnDecl.body, scope, !inContract);
        if (isSelfTailCall(raw)) {
          currentArgs = needsParamCoercion
            ? raw.args.map((arg, i) => this.coerceToType(mod, arg, sig.params[i]!.type, false))
            : raw.args;
          continue;
        }

        const result = inContract
          ? raw
          : this.coerceToType(mod, raw, sig.returnType, false);

        if (needsEnsures && outerParamBindings !== null) {
          const okOutcome = vVariant("Core", "Outcome", "Ok", { kind: "Tuple", args: [result] });
          this.checkEnsures(mod, fnDecl, outerParamBindings, okOutcome);
        }

        return result;
      }
    } catch (err) {
      if (err instanceof TautFailSignal && needsEnsures && outerParamBindings !== null) {
        const failOutcome = vVariant("Core", "Outcome", "Fail", {
          kind: "Tuple",
          args: [err.error],
        });
        this.checkEnsures(mod, fnDecl, outerParamBindings, failOutcome);
      }
      throw err;
    }
  }

  private callClosure(
    closure: ClosureVal,
    args: readonly TautValue[],
    inContract: boolean,
  ): TautValue {
    if (closure.builtinFn !== undefined) {
      return closure.builtinFn(args, inContract);
    }
    const targetMod = this.modules.get(closure.moduleName)!;
    if (closure.fnDecl !== null) {
      return this.callUserFn(targetMod, closure.fnDecl, args, inContract);
    }
    const child = new RuntimeEnv(closure.env);
    for (let i = 0; i < closure.params.length; i++) {
      const pName = closure.params[i]!;
      if (pName !== "_") {
        child.set(pName, args[i]!);
      }
    }
    const ctx: EvalCtx = { mod: targetMod, inContract, selfFn: null, tryDepth: 0 };
    return this.evalExpr(ctx, closure.body, child, false) as TautValue;
  }

  // ==========================================================================
  // Contract Checking (`requires`, `ensures`, `invariant`, `Array.fold`)
  // ==========================================================================

  private checkRequires(mod: LoadedModule, fnDecl: FnDecl, runtimeScope: RuntimeEnv): void {
    const contractEnv = new RuntimeEnv(null);
    for (const [k, v] of runtimeScope.bindings) {
      contractEnv.set(k, this.toContractValue(v));
    }
    const ctx: EvalCtx = { mod, inContract: true, selfFn: null, tryDepth: 0 };
    for (let i = 0; i < fnDecl.requires.length; i++) {
      const reqExpr = fnDecl.requires[i]!;
      const res = this.evalExpr(ctx, reqExpr, contractEnv, false) as TautValue;
      if (res.kind !== "Bool" || !res.value) {
        throw new TautTrap(
          "PreconditionViolation",
          `Precondition #${i + 1} failed for '${mod.checked.iface.moduleName}.${fnDecl.name.name}'`,
        );
      }
    }
  }

  private checkEnsures(
    mod: LoadedModule,
    fnDecl: FnDecl,
    outerParams: ReadonlyMap<string, TautValue>,
    outcomeVal: TautValue,
  ): void {
    const contractEnv = new RuntimeEnv(null);
    for (const [k, v] of outerParams) {
      contractEnv.set(k, this.toContractValue(v));
    }
    contractEnv.set("outcome", this.toContractValue(outcomeVal));
    const ctx: EvalCtx = { mod, inContract: true, selfFn: null, tryDepth: 0 };
    for (let i = 0; i < fnDecl.ensures.length; i++) {
      const ensExpr = fnDecl.ensures[i]!;
      const res = this.evalExpr(ctx, ensExpr, contractEnv, false) as TautValue;
      if (res.kind !== "Bool" || !res.value) {
        throw new TautTrap(
          "PostconditionViolation",
          `Postcondition #${i + 1} failed for '${mod.checked.iface.moduleName}.${fnDecl.name.name}'`,
        );
      }
    }
  }

  private checkDomainInvariants(domDef: DomainDef, val: TautValue): void {
    if (domDef.decl.invariants.length === 0) return;
    const ownerMod = this.modules.get(domDef.moduleName);
    if (ownerMod === undefined) return;
    const contractEnv = new RuntimeEnv(null);
    contractEnv.set("self", this.toContractValue(val));
    const ctx: EvalCtx = { mod: ownerMod, inContract: true, selfFn: null, tryDepth: 0 };
    for (let i = 0; i < domDef.decl.invariants.length; i++) {
      const invExpr = domDef.decl.invariants[i]!;
      const res = this.evalExpr(ctx, invExpr, contractEnv, false) as TautValue;
      if (res.kind !== "Bool" || !res.value) {
        throw new TautTrap(
          "InvariantViolation",
          `Domain '${domDef.moduleName}.${domDef.name}' invariant #${i + 1} violated`,
        );
      }
    }
  }

  private checkStructInvariants(
    ownerMod: LoadedModule,
    structDef: StructDef,
    structVal: TautValue,
  ): void {
    if (structDef.decl.invariants.length === 0) return;
    const contractEnv = new RuntimeEnv(null);
    contractEnv.set("self", this.toContractValue(structVal));
    const ctx: EvalCtx = { mod: ownerMod, inContract: true, selfFn: null, tryDepth: 0 };
    for (let i = 0; i < structDef.decl.invariants.length; i++) {
      const invExpr = structDef.decl.invariants[i]!;
      const res = this.evalExpr(ctx, invExpr, contractEnv, false) as TautValue;
      if (res.kind !== "Bool" || !res.value) {
        throw new TautTrap(
          "InvariantViolation",
          `Struct '${structDef.moduleName}.${structDef.name}' invariant #${i + 1} violated`,
        );
      }
    }
  }

  private checkOpaqueInvariants(
    ownerMod: LoadedModule,
    opaqueDef: OpaqueDef,
    innerVal: TautValue,
  ): void {
    if (opaqueDef.decl.invariants.length === 0) return;
    const contractEnv = new RuntimeEnv(null);
    contractEnv.set("self", this.toContractValue(innerVal));
    const ctx: EvalCtx = { mod: ownerMod, inContract: true, selfFn: null, tryDepth: 0 };
    for (let i = 0; i < opaqueDef.decl.invariants.length; i++) {
      const invExpr = opaqueDef.decl.invariants[i]!;
      const res = this.evalExpr(ctx, invExpr, contractEnv, false) as TautValue;
      if (res.kind !== "Bool" || !res.value) {
        throw new TautTrap(
          "InvariantViolation",
          `Opaque type '${opaqueDef.moduleName}.${opaqueDef.name}' invariant #${i + 1} violated`,
        );
      }
    }
  }

  /** Recursively validates nominal domain bounds & invariants across structs, opaques, containers, ADTs, and errors. */
  private validateValueInvariants(mod: LoadedModule, val: TautValue, ty: Ty): void {
    switch (ty.kind) {
      case "Domain": {
        this.narrowToDomain(val, ty);
        return;
      }
      case "Opaque": {
        const ownerMod = this.modules.get(ty.moduleName);
        const def = ownerMod?.checked.iface.opaques.get(ty.name);
        if (ownerMod && def) {
          const inner = val.kind === "Opaque" ? val.inner : val;
          if (def.baseType !== null) {
            const subst = makeTypeSubst(def.typeParams, ty.args);
            this.validateValueInvariants(ownerMod, inner, substituteTy(def.baseType, subst));
          }
          this.checkOpaqueInvariants(ownerMod, def, inner);
        }
        return;
      }
      case "Struct": {
        if (val.kind !== "Struct") {
          throw new TautTrap("TypeMismatch", `Expected struct ${ty.name}, got ${val.kind}`);
        }
        const ownerMod = this.modules.get(ty.moduleName);
        const def = ownerMod?.checked.iface.structs.get(ty.name);
        if (ownerMod && def) {
          const subst = makeTypeSubst(def.typeParams, ty.args);
          for (const [fName, fTy] of def.fields) {
            const fVal = val.fields.get(fName);
            if (fVal === undefined) {
              throw new TautTrap("MissingField", `Struct '${ty.name}' missing field '${fName}'`);
            }
            this.validateValueInvariants(ownerMod, fVal, substituteTy(fTy, subst));
          }
          this.checkStructInvariants(ownerMod, def, val);
        }
        return;
      }
      case "Adt": {
        if (val.kind !== "Variant") return;
        const shape = this.lookupVariantShape(ty, val.ownerModule, val.ownerName, val.variant);
        if (shape !== null) {
          this.validateVariantPayload(mod, val.payload, shape);
        }
        return;
      }
      case "Error":
      case "ErrorSet": {
        if (val.kind !== "Variant") return;
        const shape = this.lookupVariantShape(ty, val.ownerModule, val.ownerName, val.variant);
        if (shape !== null) {
          this.validateVariantPayload(mod, val.payload, shape);
        }
        return;
      }
      case "Tuple": {
        if (val.kind === "Tuple") {
          for (let i = 0; i < ty.elements.length; i++) {
            this.validateValueInvariants(mod, val.elements[i]!, ty.elements[i]!);
          }
        }
        return;
      }
      case "Array": {
        if (val.kind === "Array") {
          const els = val.elements;
          for (let i = 0; i < els.length; i++) {
            this.validateValueInvariants(mod, els[i]!, ty.element);
          }
        }
        return;
      }
      case "Record": {
        if (val.kind === "Record") {
          for (const [k, fTy] of ty.fields) {
            const fVal = val.fields.get(k);
            if (fVal !== undefined) this.validateValueInvariants(mod, fVal, fTy);
          }
        }
        return;
      }
      default:
        return;
    }
  }

  private validateVariantPayload(
    mod: LoadedModule,
    payload: VariantPayloadVal,
    shape: VariantShape,
  ): void {
    if (shape.kind === "Tuple" && payload.kind === "Tuple") {
      for (let i = 0; i < shape.types.length; i++) {
        this.validateValueInvariants(mod, payload.args[i]!, shape.types[i]!);
      }
    } else if (shape.kind === "Record" && payload.kind === "Record") {
      for (const [fName, fTy] of shape.fields) {
        const fv = payload.fields.get(fName);
        if (fv !== undefined) this.validateValueInvariants(mod, fv, fTy);
      }
    }
  }

  private lookupVariantShape(
    ty: Ty,
    ownerModule: string,
    ownerName: string,
    variantName: string,
  ): VariantShape | null {
    if (ty.kind === "Adt") {
      // Built-in Core.Outcome(okTy, errTy)
      if (ty.moduleName === "Core" && ty.name === "Outcome") {
        if (variantName === "Ok" && ty.args[0] !== undefined) {
          return { kind: "Tuple", types: [ty.args[0]!] };
        }
        if (variantName === "Fail" && ty.args[1] !== undefined) {
          return { kind: "Tuple", types: [ty.args[1]!] };
        }
        return null;
      }
      const ownerMod = this.modules.get(ty.moduleName);
      const def = ownerMod?.checked.iface.adts.get(ty.name);
      const rawShape = def?.variants.get(variantName);
      if (def === undefined || rawShape === undefined) return null;
      const subst = makeTypeSubst(def.typeParams, ty.args);
      if (subst.size === 0 || rawShape.kind === "Nullary") return rawShape;
      if (rawShape.kind === "Tuple") {
        return { kind: "Tuple", types: rawShape.types.map((t) => substituteTy(t, subst)) };
      }
      const fields = new Map<string, Ty>();
      for (const [k, v] of rawShape.fields) fields.set(k, substituteTy(v, subst));
      return { kind: "Record", fields };
    }
    if (ty.kind === "Error" || ty.kind === "ErrorSet") {
      const ownerMod = this.modules.get(ownerModule);
      const errDef = ownerMod?.checked.iface.errors.get(ownerName);
      return errDef?.variants.get(variantName) ?? null;
    }
    return null;
  }

  /** Promotes any runtime value into unbounded `MathInt`/`MathDecimal` contract form. */
  private toContractValue(val: TautValue): TautValue {
    switch (val.kind) {
      case "MathInt":
      case "MathDecimal":
      case "Bool":
      case "Text":
      case "Unit":
      case "Float64":
      case "FiniteFloat":
      case "Closure":
      case "ArrayBuilder":
        return val;
      case "Int":
      case "Int32":
      case "WrapInt32":
        return { kind: "MathInt", value: MathInt.of(val.value) };
      case "BigInt":
        return { kind: "MathInt", value: MathInt.fromBigInt(val.value) };
      case "Decimal53":
        return { kind: "MathDecimal", value: MathDecimal.of(val.coeff, val.scale) };
      case "DecimalBig":
        return { kind: "MathDecimal", value: MathDecimal.of(val.coeff, val.scale) };
      case "Domain": {
        const domKey = domainKey(val.moduleName, val.name);
        switch (val.inner.kind) {
          case "Int":
          case "Int32":
            return { kind: "MathInt", value: MathInt.of(val.inner.value, domKey) };
          case "BigInt":
            return { kind: "MathInt", value: MathInt.fromBigInt(val.inner.value, domKey) };
          case "Decimal53":
            return {
              kind: "MathDecimal",
              value: MathDecimal.of(val.inner.coeff, val.inner.scale, domKey),
            };
          case "DecimalBig":
            return {
              kind: "MathDecimal",
              value: MathDecimal.of(val.inner.coeff, val.inner.scale, domKey),
            };
        }
      }
      case "Opaque":
        return {
          kind: "Opaque",
          moduleName: val.moduleName,
          name: val.name,
          inner: this.toContractValue(val.inner),
        };
      case "Struct": {
        const fields = new Map<string, TautValue>();
        for (const [k, v] of val.fields) fields.set(k, this.toContractValue(v));
        return { kind: "Struct", moduleName: val.moduleName, name: val.name, fields };
      }
      case "Record": {
        const fields = new Map<string, TautValue>();
        for (const [k, v] of val.fields) fields.set(k, this.toContractValue(v));
        return { kind: "Record", fields };
      }
      case "Tuple":
        return { kind: "Tuple", elements: val.elements.map((e) => this.toContractValue(e)) };
      case "Array":
        return { kind: "Array", elements: val.elements.map((e) => this.toContractValue(e)) };
      case "Variant": {
        if (val.payload.kind === "Nullary") return val;
        if (val.payload.kind === "Tuple") {
          return {
            ...val,
            payload: {
              kind: "Tuple",
              args: val.payload.args.map((a) => this.toContractValue(a)),
            },
          };
        }
        const fields = new Map<string, TautValue>();
        for (const [k, v] of val.payload.fields) fields.set(k, this.toContractValue(v));
        return { ...val, payload: { kind: "Record", fields } };
      }
    }
  }

  // ==========================================================================
  // Expression Evaluation (Strict Left-to-Right CBV)
  // ==========================================================================

  private evalExpr(
    ctx: EvalCtx,
    expr: Expr,
    env: RuntimeEnv,
    inTailPosition: boolean,
  ): TautValue | SelfTailCallSignal {
    const val = this.evalExprCore(ctx, expr, env, inTailPosition);
    if (isSelfTailCall(val)) return val;

    // Apply scalar narrowing obligations in executable mode; container narrowing is handled
    // recursively by `coerceToType` at return/arg/let/struct-field sites.
    if (!ctx.inContract && ctx.mod.hasNarrowings) {
      const obligations = ctx.mod.narrowingsByExpr.get(expr);
      if (obligations !== undefined && isScalarNumericVal(val)) {
        let cur = val;
        for (let i = 0; i < obligations.length; i++) {
          cur = this.narrowToDomain(cur, obligations[i]!);
        }
        return cur;
      }
    }
    return val;
  }

  private evalExprCore(
    ctx: EvalCtx,
    expr: Expr,
    env: RuntimeEnv,
    inTailPosition: boolean,
  ): TautValue | SelfTailCallSignal {
    switch (expr.kind) {
      case "UnitExpr":
        return V_UNIT;

      case "BoolLitExpr":
        return expr.value ? V_TRUE : V_FALSE;

      case "StringLitExpr":
      case "MultilineStringLitExpr":
        return vText(expr.value);

      case "IntLitExpr":
        return this.evalIntLit(ctx, expr.digits, ctx.mod.checked.exprTypes.get(expr));

      case "DecimalLitExpr":
        return this.evalDecimalLit(
          ctx,
          expr.raw,
          expr.intPart,
          expr.fracPart,
          expr.scale,
          ctx.mod.checked.exprTypes.get(expr),
        );

      case "FloatLitExpr": {
        const ty = ctx.mod.checked.exprTypes.get(expr);
        if (ty?.kind === "FiniteFloat") return vFiniteFloat(expr.value);
        return vFloat64(expr.value);
      }

      case "UnreachableExpr":
        throw new TautTrap("UnreachableExecuted", "Executed `unreachable` branch");

      case "VarExpr": {
        const local = env.get(expr.name);
        if (local !== undefined) return local;
        const top = ctx.mod.topValues.get(expr.name);
        if (top !== undefined) return ctx.inContract ? this.toContractValue(top) : top;
        const fnDecl = ctx.mod.fnsByName.get(expr.name);
        if (fnDecl !== undefined && fnDecl.body !== null) {
          return {
            kind: "Closure",
            moduleName: ctx.mod.checked.iface.moduleName,
            fnDecl,
            lambdaExpr: null,
            params: fnDecl.params.map((p) => p.name.name),
            body: fnDecl.body,
            env: new RuntimeEnv(null),
          };
        }
        throw new TautTrap("UnknownIdentifier", `Unbound identifier '${expr.name}'`);
      }

      case "PathExpr":
        return this.evalPathExpr(ctx, expr);

      case "ParenExpr":
        return this.evalExpr(ctx, expr.inner, env, inTailPosition);

      case "TupleExpr": {
        const elements: TautValue[] = [];
        for (let i = 0; i < expr.elements.length; i++) {
          elements.push(this.evalExpr(ctx, expr.elements[i]!, env, false) as TautValue);
        }
        return { kind: "Tuple", elements };
      }

      case "ArrayExpr": {
        const elements: TautValue[] = [];
        for (let i = 0; i < expr.elements.length; i++) {
          elements.push(this.evalExpr(ctx, expr.elements[i]!, env, false) as TautValue);
        }
        return { kind: "Array", elements };
      }

      case "RecordLitExpr":
        return this.evalRecordLit(ctx, expr, env);

      case "StructLitExpr":
        return this.evalStructLit(ctx, expr, env);

      case "BlockExpr":
        return this.evalBlock(ctx, expr, env, inTailPosition);

      case "UnaryExpr":
        return this.evalUnary(ctx, expr, env);

      case "BinaryExpr":
        return this.evalBinary(ctx, expr, env);

      case "PipeExpr":
        return this.evalPipe(ctx, expr, env);

      case "FieldExpr":
        return this.evalField(ctx, expr, env);

      case "TupleIndexExpr": {
        const target = this.evalExpr(ctx, expr.target, env, false) as TautValue;
        if (target.kind !== "Tuple") {
          throw new TautTrap("TypeMismatch", `Cannot tuple-index non-tuple ${target.kind}`);
        }
        const elem = target.elements[expr.index];
        if (elem === undefined) {
          throw new TautTrap("IndexOutOfBounds", `Tuple index .${expr.index} out of bounds`);
        }
        return elem;
      }

      case "IndexExpr": {
        const target = this.evalExpr(ctx, expr.target, env, false) as TautValue;
        const idxVal = this.evalExpr(ctx, expr.index, env, false) as TautValue;
        if (target.kind !== "Array") {
          throw new TautTrap("TypeMismatch", `Cannot index non-Array ${target.kind}`);
        }
        const idx = this.extractIndexInt(idxVal);
        return arrayGet(target.elements, idx);
      }

      case "CallExpr":
        return this.evalCall(ctx, expr, env, inTailPosition);

      case "TryPropagateExpr": {
        const tailEligible = inTailPosition && ctx.tryDepth === 0;
        return this.evalExpr(ctx, expr.target, env, tailEligible);
      }

      case "FailExpr": {
        const errVal = this.evalExpr(ctx, expr.error, env, false) as TautValue;
        throw new TautFailSignal(errVal);
      }

      case "IfExpr":
        return this.evalIf(ctx, expr, env, inTailPosition);

      case "MatchExpr":
        return this.evalMatch(ctx, expr, env, inTailPosition);

      case "ForExpr":
        return this.evalFor(ctx, expr, env);

      case "TryExpr":
        return this.evalTry(ctx, expr, env, inTailPosition);

      case "LambdaExpr":
        return {
          kind: "Closure",
          moduleName: ctx.mod.checked.iface.moduleName,
          fnDecl: null,
          lambdaExpr: expr,
          params: expr.params.map((p) => p.name.name),
          body: expr.body,
          env,
        };

      case "AwaitExpr":
        throw new TautTrap("AsyncNotSupportedInPhase0A", "`.await` requires Phase 3 Async runtime");
    }
  }

  // ==========================================================================
  // Literals & Paths (Fast 53-bit Number Path Avoiding Hot-Loop BigInt Allocs)
  // ==========================================================================

  private evalIntLit(ctx: EvalCtx, digits: string, ty: Ty | undefined): TautValue {
    // Fast path for non-contract safe integers <= 15 digits (zero BigInt allocation!)
    if (!ctx.inContract && digits.length <= 15) {
      const num = Number(digits);
      if (ty === undefined || ty.kind === "Int") return { kind: "Int", value: num };
      if (ty.kind === "Int32") return vInt32(num);
      if (ty.kind === "WrapInt32") return vWrapInt32(num);
      if (ty.kind === "Domain" && (ty.base.kind === "Int" || ty.base.kind === "Int32")) {
        return this.makeDomainFromSafeInt(ty, num);
      }
    }
    return this.evalSignedIntBig(ctx, BigInt(digits), ty);
  }

  private evalSignedIntBig(ctx: EvalCtx, big: bigint, ty: Ty | undefined): TautValue {
    if (ctx.inContract) {
      if (ty?.kind === "Domain") {
        return { kind: "MathInt", value: MathInt.fromBigInt(big, domainKey(ty.moduleName, ty.name)) };
      }
      return { kind: "MathInt", value: MathInt.fromBigInt(big) };
    }
    if (ty === undefined || ty.kind === "Int") {
      if (big < MIN_SAFE_INT_BIG || big > MAX_SAFE_INT_BIG) {
        throw new TautTrap("IntOverflow", `Int53 literal overflow: ${safePreview(big)}`);
      }
      return vInt(checkInt53(Number(big)));
    }
    if (ty.kind === "Int32") {
      if (big < MIN_INT32_BIG || big > MAX_INT32_BIG) {
        throw new TautTrap("Int32Overflow", `Int32 literal overflow: ${safePreview(big)}`);
      }
      return vInt32(checkInt32(Number(big)));
    }
    if (ty.kind === "WrapInt32") {
      return vWrapInt32(Number(BigInt.asIntN(32, big)));
    }
    if (ty.kind === "BigInt") {
      return vBigInt(big);
    }
    if (ty.kind === "Domain") {
      return this.makeDomainFromBigInt(ty, big);
    }
    if (big < MIN_SAFE_INT_BIG || big > MAX_SAFE_INT_BIG) {
      throw new TautTrap("IntOverflow", `Int53 literal overflow: ${safePreview(big)}`);
    }
    return vInt(checkInt53(Number(big)));
  }

  private evalDecimalLit(
    ctx: EvalCtx,
    raw: string,
    intPart: string,
    fracPart: string,
    scale: number,
    ty: Ty | undefined,
  ): TautValue {
    if (ctx.inContract || ty?.kind === "Domain") {
      return this.evalSignedDecimalBig(ctx, BigInt(intPart + fracPart), scale, ty);
    }
    if (ty?.kind === "DecimalBig") {
      const parsed = parseDecimalBigLiteral(raw, ty.scale);
      return vDecimalBig(parsed.coeff, parsed.scale);
    }
    const parsed = parseDecimal53Literal(raw, scale);
    return vDecimal53(parsed.coeff, parsed.scale);
  }

  private evalSignedDecimalBig(
    ctx: EvalCtx,
    coeffBig: bigint,
    scale: number,
    ty: Ty | undefined,
  ): TautValue {
    if (ctx.inContract) {
      if (ty?.kind === "Domain") {
        return {
          kind: "MathDecimal",
          value: MathDecimal.of(coeffBig, scale, domainKey(ty.moduleName, ty.name)),
        };
      }
      return { kind: "MathDecimal", value: MathDecimal.of(coeffBig, scale) };
    }
    if (ty?.kind === "DecimalBig") {
      return vDecimalBig(coeffBig, ty.scale);
    }
    if (ty?.kind === "Domain") {
      return this.makeDomainFromDecimalBigInt(ty, coeffBig, scale);
    }
    if (coeffBig < MIN_SAFE_INT_BIG || coeffBig > MAX_SAFE_INT_BIG) {
      throw new TautTrap("DecimalOverflow", `Decimal53 literal overflow: ${safePreview(coeffBig)}`);
    }
    return vDecimal53(checkDecimal53Coeff(Number(coeffBig)), scale);
  }

  private makeDomainFromSafeInt(ty: DomainTy, num: number): TautValue {
    const inner: DomainInnerVal =
      ty.base.kind === "Int32"
        ? { kind: "Int32", value: checkInt32(num) }
        : { kind: "Int", value: checkInt53(num) };
    const domVal = vDomain(ty.moduleName, ty.name, inner);
    if (!ty.unnarrowed) {
      checkNominalBounds(num, Number(ty.min), Number(ty.max), ty.name);
      const domDef = this.modules.get(ty.moduleName)?.checked.iface.domains.get(ty.name);
      if (domDef !== undefined && domDef.decl.invariants.length > 0) {
        this.checkDomainInvariants(domDef, domVal);
      }
    }
    return domVal;
  }

  private makeDomainFromBigInt(ty: DomainTy, big: bigint): TautValue {
    let inner: DomainInnerVal;
    switch (ty.base.kind) {
      case "Int":
        if (big < MIN_SAFE_INT_BIG || big > MAX_SAFE_INT_BIG) {
          throw new TautTrap("IntOverflow", `Int53 domain literal overflow: ${safePreview(big)}`);
        }
        inner = { kind: "Int", value: checkInt53(Number(big)) };
        break;
      case "Int32":
        if (big < MIN_INT32_BIG || big > MAX_INT32_BIG) {
          throw new TautTrap("Int32Overflow", `Int32 domain literal overflow: ${safePreview(big)}`);
        }
        inner = { kind: "Int32", value: checkInt32(Number(big)) };
        break;
      case "BigInt":
        inner = { kind: "BigInt", value: big };
        break;
      default:
        throw new TautTrap("TypeMismatch", `Integer literal cannot inhabit decimal domain ${ty.name}`);
    }
    const domVal = vDomain(ty.moduleName, ty.name, inner);
    if (!ty.unnarrowed) {
      checkNominalBoundsBig(big, ty.min, ty.max, ty.name);
      const domDef = this.modules.get(ty.moduleName)?.checked.iface.domains.get(ty.name);
      if (domDef !== undefined && domDef.decl.invariants.length > 0) {
        this.checkDomainInvariants(domDef, domVal);
      }
    }
    return domVal;
  }

  private makeDomainFromDecimalBigInt(ty: DomainTy, coeffBig: bigint, scale: number): TautValue {
    let inner: DomainInnerVal;
    switch (ty.base.kind) {
      case "Decimal53": {
        if (coeffBig < MIN_SAFE_INT_BIG || coeffBig > MAX_SAFE_INT_BIG) {
          throw new TautTrap("DecimalOverflow", `Decimal53 literal overflow: ${safePreview(coeffBig)}`);
        }
        inner = { kind: "Decimal53", coeff: checkDecimal53Coeff(Number(coeffBig)), scale };
        break;
      }
      case "DecimalBig":
        inner = { kind: "DecimalBig", coeff: coeffBig, scale };
        break;
      default:
        throw new TautTrap("TypeMismatch", `Decimal literal cannot inhabit integer domain ${ty.name}`);
    }
    const domVal = vDomain(ty.moduleName, ty.name, inner);
    if (!ty.unnarrowed) {
      checkNominalBoundsBig(coeffBig, ty.min, ty.max, ty.name);
      const domDef = this.modules.get(ty.moduleName)?.checked.iface.domains.get(ty.name);
      if (domDef !== undefined && domDef.decl.invariants.length > 0) {
        this.checkDomainInvariants(domDef, domVal);
      }
    }
    return domVal;
  }

  private evalPathExpr(
    ctx: EvalCtx,
    expr: { readonly path: { readonly segments: readonly { readonly name: string }[] } } & Expr,
  ): TautValue {
    const segNodes = expr.path.segments;
    const leaf = segNodes[segNodes.length - 1]!.name;
    const ty = ctx.mod.checked.exprTypes.get(expr);

    if (ty?.kind === "RoundingMode") {
      return vRoundingMode(leaf as RoundingMode);
    }
    if (ty?.kind === "Adt") {
      return vVariant(ty.moduleName, ty.name, leaf);
    }
    if (ty?.kind === "Error") {
      return vVariant(ty.moduleName, ty.name, leaf);
    }
    if (ty?.kind === "ErrorSet") {
      const segs = segNodes.length === 1 ? [leaf] : segNodes.map((s) => s.name);
      const owner = this.findVariantOwnerInErrorSet(ty.errors, segs);
      return vVariant(owner.moduleName, owner.name, leaf);
    }

    if (leaf === "HalfEven" || leaf === "Floor" || leaf === "Ceil" || leaf === "Trunc") {
      return vRoundingMode(leaf);
    }
    throw new TautTrap("UnknownConstructor", `Cannot resolve path '${segNodes.map((s) => s.name).join(".")}'`);
  }

  private findVariantOwnerInErrorSet(
    errors: readonly { readonly moduleName: string; readonly name: string }[],
    segs: readonly string[],
  ): { readonly moduleName: string; readonly name: string } {
    const variantName = segs[segs.length - 1]!;
    const ownerSeg = segs.length >= 2 ? segs[segs.length - 2]! : null;
    for (const e of errors) {
      if (ownerSeg !== null && e.name !== ownerSeg) continue;
      const ownerMod = this.modules.get(e.moduleName);
      const errDef = ownerMod?.checked.iface.errors.get(e.name);
      if (errDef?.variants.has(variantName)) {
        return e;
      }
    }
    return errors[0]!;
  }

  // ==========================================================================
  // Records, Structs, Blocks, Control Flow
  // ==========================================================================

  private evalRecordLit(ctx: EvalCtx, expr: RecordLitExpr, env: RuntimeEnv): TautValue {
    const fields = new Map<string, TautValue>();
    if (expr.spread !== null) {
      const base = this.evalExpr(ctx, expr.spread, env, false) as TautValue;
      if (base.kind !== "Record") {
        throw new TautTrap("TypeMismatch", `Cannot spread non-record ${base.kind}`);
      }
      for (const [k, v] of base.fields) fields.set(k, v);
    }
    for (const f of expr.fields) {
      fields.set(f.name.name, this.evalExpr(ctx, f.value, env, false) as TautValue);
    }
    return { kind: "Record", fields };
  }

  private evalStructLit(ctx: EvalCtx, expr: StructLitExpr, env: RuntimeEnv): TautValue {
    const ty = ctx.mod.checked.exprTypes.get(expr);
    const segNodes = expr.path.segments;
    const leaf = segNodes[segNodes.length - 1]!.name;

    // Record-payload ADT or Error variant (e.g., `AccountFrozen { id: from.id }`)
    if (ty?.kind === "Adt" || ty?.kind === "Error" || ty?.kind === "ErrorSet") {
      const fields = new Map<string, TautValue>();
      const owner =
        ty.kind === "ErrorSet"
          ? this.findVariantOwnerInErrorSet(
              ty.errors,
              segNodes.length === 1 ? [leaf] : segNodes.map((s) => s.name),
            )
          : { moduleName: ty.moduleName, name: ty.name };
      const shape = this.lookupVariantShape(ty, owner.moduleName, owner.name, leaf);
      for (const f of expr.fields) {
        const rawVal = this.evalExpr(ctx, f.value, env, false) as TautValue;
        const fTy = shape?.kind === "Record" ? shape.fields.get(f.name.name) : undefined;
        fields.set(
          f.name.name,
          fTy !== undefined ? this.coerceToType(ctx.mod, rawVal, fTy, ctx.inContract) : rawVal,
        );
      }
      return vVariant(owner.moduleName, owner.name, leaf, { kind: "Record", fields });
    }

    // Nominal Struct construction / update (`Account { ..from, balance: ... }`)
    if (ty?.kind !== "Struct") {
      throw new TautTrap("TypeMismatch", `Unexpected struct literal type: ${ty?.kind ?? "unknown"}`);
    }
    const ownerMod = this.modules.get(ty.moduleName)!;
    const structDef = ownerMod.checked.iface.structs.get(ty.name)!;
    const subst = makeTypeSubst(structDef.typeParams, ty.args);

    const fields = new Map<string, TautValue>();
    if (expr.spread !== null) {
      const base = this.evalExpr(ctx, expr.spread, env, false) as TautValue;
      if (base.kind !== "Struct") {
        throw new TautTrap("TypeMismatch", `Cannot spread non-struct ${base.kind}`);
      }
      for (const [k, v] of base.fields) fields.set(k, v);
    }

    // Evaluate field initializers strictly left-to-right (substituting generic args!)
    for (const f of expr.fields) {
      const val = this.evalExpr(ctx, f.value, env, false) as TautValue;
      const rawFieldTy = structDef.fields.get(f.name.name);
      if (rawFieldTy !== undefined) {
        const fieldTy = substituteTy(rawFieldTy, subst);
        fields.set(f.name.name, this.coerceToType(ownerMod, val, fieldTy, ctx.inContract));
      } else {
        fields.set(f.name.name, val);
      }
    }

    const structVal: TautValue = {
      kind: "Struct",
      moduleName: ty.moduleName,
      name: ty.name,
      fields,
    };

    // Enforce nominal domain bounds & invariants on contract-constructed structs (path-sensitive WD VC)
    if (ctx.inContract) {
      for (const [fName, rawFTy] of structDef.fields) {
        const fTy = substituteTy(rawFTy, subst);
        if (fTy.kind === "Domain") {
          const fv = fields.get(fName)!;
          this.checkContractDomainBounds(fv, fTy);
        }
      }
    }

    // Enforce nominal struct invariants on EVERY construction / update (SPEC §2.2.5)
    this.checkStructInvariants(ownerMod, structDef, structVal);
    return structVal;
  }

  private evalBlock(
    ctx: EvalCtx,
    block: BlockExpr,
    parentEnv: RuntimeEnv,
    inTailPosition: boolean,
  ): TautValue | SelfTailCallSignal {
    // Perf P1: skip allocating a child RuntimeEnv + Map when the block has no `let` statements
    if (block.stmts.length === 0) {
      return block.tail !== null
        ? this.evalExpr(ctx, block.tail, parentEnv, inTailPosition)
        : V_UNIT;
    }

    let hasLet = false;
    for (let i = 0; i < block.stmts.length; i++) {
      if (block.stmts[i]!.kind === "LetStmt") {
        hasLet = true;
        break;
      }
    }
    const scope = hasLet ? new RuntimeEnv(parentEnv) : parentEnv;

    for (let i = 0; i < block.stmts.length; i++) {
      const stmt = block.stmts[i]!;
      if (stmt.kind === "LetStmt") {
        const val = this.evalExpr(ctx, stmt.value, scope, false) as TautValue;
        let finalVal = val;
        if (!ctx.inContract) {
          if (stmt.type !== null) {
            const targetTy = this.resolveTypeExprRuntime(ctx.mod, stmt.type);
            if (targetTy !== null) {
              finalVal = this.coerceToType(ctx.mod, finalVal, targetTy, false);
            }
          } else {
            const valTy = ctx.mod.checked.exprTypes.get(stmt.value);
            if (valTy !== undefined && tyMayNeedCoercion(valTy)) {
              finalVal = this.coerceToType(ctx.mod, finalVal, valTy, false);
            }
          }
        }
        this.bindIrrefutablePattern(stmt.pattern, finalVal, scope);
      } else {
        this.evalExpr(ctx, stmt.expr, scope, false);
      }
    }
    if (block.tail !== null) {
      return this.evalExpr(ctx, block.tail, scope, inTailPosition);
    }
    return V_UNIT;
  }

  private resolveTypeExprRuntime(mod: LoadedModule, texpr: TypeExpr): Ty | null {
    switch (texpr.kind) {
      case "TypeVar":
        return { kind: "TypeVar", name: texpr.name.name };
      case "TupleType": {
        if (texpr.elements.length === 0) return { kind: "Unit" };
        const elements: Ty[] = [];
        for (const el of texpr.elements) {
          const t = this.resolveTypeExprRuntime(mod, el);
          if (t === null) return null;
          elements.push(t);
        }
        return { kind: "Tuple", elements };
      }
      case "RecordType": {
        const fields = new Map<string, Ty>();
        for (const f of texpr.fields) {
          const ft = this.resolveTypeExprRuntime(mod, f.type);
          if (ft === null) return null;
          fields.set(f.name.name, ft);
        }
        return { kind: "Record", fields };
      }
      case "NamedType": {
        const segs = texpr.path.segments.map((s) => s.name);
        if (segs.length === 1) {
          const name = segs[0]!;
          switch (name) {
            case "Int":
              return { kind: "Int" };
            case "Int32":
              return { kind: "Int32" };
            case "WrapInt32":
              return { kind: "WrapInt32" };
            case "BigInt":
              return { kind: "BigInt" };
            case "Float64":
              return { kind: "Float64" };
            case "FiniteFloat":
              return { kind: "FiniteFloat" };
            case "Bool":
              return { kind: "Bool" };
            case "Text":
              return { kind: "Text" };
            case "Unit":
              return { kind: "Unit" };
            case "Decimal53": {
              const a = texpr.args[0];
              if (a && a.kind === "IntTypeArg") return { kind: "Decimal53", scale: a.value };
              return null;
            }
            case "DecimalBig": {
              const a = texpr.args[0];
              if (a && a.kind === "IntTypeArg") return { kind: "DecimalBig", scale: a.value };
              return null;
            }
            case "Array": {
              const a = texpr.args[0];
              if (a && a.kind !== "IntTypeArg") {
                const elem = this.resolveTypeExprRuntime(mod, a);
                if (elem !== null) return { kind: "Array", element: elem };
              }
              return null;
            }
          }
        }
        const domDef = this.resolveDomainStatic(mod, segs);
        if (domDef !== null) {
          return {
            kind: "Domain",
            moduleName: domDef.moduleName,
            name: domDef.name,
            base: domDef.base,
            min: domDef.min,
            max: domDef.max,
            unnarrowed: false,
          };
        }
        const resolvedArgs: Ty[] = [];
        for (const arg of texpr.args) {
          if (arg.kind === "IntTypeArg") continue;
          const rt = this.resolveTypeExprRuntime(mod, arg);
          if (rt === null) return null;
          resolvedArgs.push(rt);
        }
        const opaqueDef = this.resolveOpaqueStatic(mod, segs);
        if (opaqueDef !== null) {
          return {
            kind: "Opaque",
            moduleName: opaqueDef.moduleName,
            name: opaqueDef.name,
            args: resolvedArgs,
          };
        }
        const structDef = this.resolveStructStatic(mod, segs);
        if (structDef !== null) {
          return {
            kind: "Struct",
            moduleName: structDef.moduleName,
            name: structDef.name,
            args: resolvedArgs,
          };
        }
        const adtDef = this.resolveAdtStatic(mod, segs);
        if (adtDef !== null) {
          return {
            kind: "Adt",
            moduleName: adtDef.moduleName,
            name: adtDef.name,
            args: resolvedArgs,
            isOpen: adtDef.isOpen,
          };
        }
        return null;
      }
      default:
        return null;
    }
  }

  private evalIf(
    ctx: EvalCtx,
    expr: IfExpr,
    env: RuntimeEnv,
    inTailPosition: boolean,
  ): TautValue | SelfTailCallSignal {
    const cond = this.evalExpr(ctx, expr.condition, env, false) as TautValue;
    if (cond.kind !== "Bool") {
      throw new TautTrap("TypeMismatch", `if condition must be Bool, got ${cond.kind}`);
    }
    if (cond.value) {
      return this.evalExpr(ctx, expr.thenBranch, env, inTailPosition);
    }
    if (expr.elseBranch !== null) {
      return this.evalExpr(ctx, expr.elseBranch, env, inTailPosition);
    }
    return V_UNIT;
  }

  private evalFor(ctx: EvalCtx, expr: ForExpr, env: RuntimeEnv): TautValue {
    const iter = this.evalExpr(ctx, expr.iterable, env, false) as TautValue;
    if (iter.kind !== "Array") {
      throw new TautTrap("TypeMismatch", `for loop expects Array, got ${iter.kind}`);
    }
    const elements = iter.elements;
    const len = elements.length;
    for (let i = 0; i < len; i++) {
      const iterEnv = new RuntimeEnv(env);
      this.bindIrrefutablePattern(expr.pattern, elements[i]!, iterEnv);
      this.evalExpr(ctx, expr.body, iterEnv, false);
    }
    return V_UNIT;
  }

  private evalTry(
    ctx: EvalCtx,
    expr: TryExpr,
    env: RuntimeEnv,
    inTailPosition: boolean,
  ): TautValue | SelfTailCallSignal {
    const innerCtx: EvalCtx = { ...ctx, tryDepth: ctx.tryDepth + 1 };
    try {
      return this.evalExpr(innerCtx, expr.body, env, false) as TautValue;
    } catch (err) {
      if (err instanceof TautFailSignal) {
        const compiled = ctx.mod.checked.compiledMatches.get(expr);
        if (compiled === undefined) {
          throw new TautTrap("InternalError", "Missing compiled DecisionTree for try/catch");
        }
        return this.executeDecisionTree(ctx, compiled, expr.arms, err.error, env, inTailPosition);
      }
      throw err;
    }
  }

  // ==========================================================================
  // Shared Typed DecisionTree Execution (patterns.ts)
  // ==========================================================================

  private evalMatch(
    ctx: EvalCtx,
    expr: MatchExpr,
    env: RuntimeEnv,
    inTailPosition: boolean,
  ): TautValue | SelfTailCallSignal {
    const scrutinee = this.evalExpr(ctx, expr.scrutinee, env, false) as TautValue;
    const compiled = ctx.mod.checked.compiledMatches.get(expr);
    if (compiled === undefined) {
      throw new TautTrap("InternalError", "Missing compiled DecisionTree for match");
    }
    return this.executeDecisionTree(ctx, compiled, expr.arms, scrutinee, env, inTailPosition);
  }

  private executeDecisionTree(
    ctx: EvalCtx,
    compiled: CompiledMatch,
    arms: readonly MatchArm[],
    scrutinee: TautValue,
    env: RuntimeEnv,
    inTailPosition: boolean,
  ): TautValue | SelfTailCallSignal {
    let node: DecisionTree = compiled.tree;
    while (true) {
      if (node.kind === "Fail") {
        throw new TautTrap("NonExhaustiveMatch", `Non-exhaustive match: ${node.missingWitness}`);
      }
      if (node.kind === "Leaf") {
        if (node.isUnreachable) {
          throw new TautTrap("UnreachableExecuted", "Executed `unreachable` match arm");
        }
        const armScope = node.bindings.length > 0 ? new RuntimeEnv(env) : env;
        for (let i = 0; i < node.bindings.length; i++) {
          const binding = node.bindings[i]!;
          armScope.set(binding.name, this.evalAccessPath(scrutinee, binding.path));
        }
        const arm = arms[node.armIndex]!;
        return this.evalExpr(ctx, arm.body, armScope, inTailPosition);
      }

      // DecisionSwitch
      const val = this.evalAccessPath(scrutinee, node.path);
      let next: DecisionTree | null = null;
      const branches = node.branches;
      for (let i = 0; i < branches.length; i++) {
        const branch = branches[i]!;
        if (this.matchesSwitchTest(val, branch.test)) {
          next = branch.subtree;
          break;
        }
      }
      if (next === null) {
        if (node.defaultBranch === null) {
          throw new TautTrap("NonExhaustiveMatch", "Non-exhaustive match at runtime");
        }
        next = node.defaultBranch;
      }
      node = next;
    }
  }

  private evalAccessPath(root: TautValue, path: AccessPath): TautValue {
    switch (path.kind) {
      case "Root":
        return root;
      case "TupleElem": {
        const parent = this.evalAccessPath(root, path.parent);
        if (parent.kind !== "Tuple") {
          throw new TautTrap("TypeMismatch", `DecisionTree TupleElem on ${parent.kind}`);
        }
        return parent.elements[path.index]!;
      }
      case "CtorArg": {
        const parent = this.evalAccessPath(root, path.parent);
        if (parent.kind !== "Variant" || parent.payload.kind !== "Tuple") {
          throw new TautTrap("TypeMismatch", `DecisionTree CtorArg on ${parent.kind}`);
        }
        return parent.payload.args[path.index]!;
      }
      case "CtorField": {
        const parent = this.evalAccessPath(root, path.parent);
        if (parent.kind !== "Variant" || parent.payload.kind !== "Record") {
          throw new TautTrap("TypeMismatch", `DecisionTree CtorField on ${parent.kind}`);
        }
        return parent.payload.fields.get(path.field)!;
      }
      case "RecordField": {
        const parent = this.evalAccessPath(root, path.parent);
        if (parent.kind !== "Struct" && parent.kind !== "Record") {
          throw new TautTrap("TypeMismatch", `DecisionTree RecordField on ${parent.kind}`);
        }
        return parent.fields.get(path.field)!;
      }
    }
  }

  private matchesSwitchTest(val: TautValue, test: SwitchTest): boolean {
    switch (test.kind) {
      case "Ctor":
        return (
          val.kind === "Variant" &&
          val.ownerModule === test.ownerModule &&
          val.ownerName === test.ownerName &&
          val.variant === test.variant
        );
      case "Bool":
        return val.kind === "Bool" && val.value === test.value;
      case "String":
        return val.kind === "Text" && val.value === test.value;
      case "Int": {
        const n = this.tryExtractBigInt(val);
        return n !== null && n === test.value;
      }
      case "Decimal": {
        let cached = decimalSwitchCache.get(test);
        if (cached === undefined) {
          const litStr = `${test.negative ? "-" : ""}${test.raw}`;
          cached = parseDecimalBigLiteral(litStr, test.scale);
          decimalSwitchCache.set(test, cached);
        }
        const dec = this.tryExtractDecimalBigInt(val);
        return dec !== null && dec.scale === cached.scale && dec.coeff === cached.coeff;
      }
    }
  }

  private bindIrrefutablePattern(pat: Pattern, val: TautValue, env: RuntimeEnv): void {
    switch (pat.kind) {
      case "WildcardPat":
        return;
      case "VarPat":
        env.set(pat.name.name, val);
        return;
      case "TuplePat": {
        if (pat.elements.length === 0) return;
        if (val.kind !== "Tuple") {
          throw new TautTrap("TypeMismatch", `Tuple pattern cannot bind ${val.kind}`);
        }
        for (let i = 0; i < pat.elements.length; i++) {
          this.bindIrrefutablePattern(pat.elements[i]!, val.elements[i]!, env);
        }
        return;
      }
      case "RecordPat": {
        if (val.kind !== "Record") {
          throw new TautTrap("TypeMismatch", `Record pattern cannot bind ${val.kind}`);
        }
        for (const f of pat.fields) {
          this.bindIrrefutablePattern(f.pattern, val.fields.get(f.name.name)!, env);
        }
        return;
      }
      case "ConstructorPat": {
        if (val.kind === "Struct" && pat.payload?.kind === "Record") {
          for (const f of pat.payload.fields) {
            this.bindIrrefutablePattern(f.pattern, val.fields.get(f.name.name)!, env);
          }
          return;
        }
        throw new TautTrap("TypeMismatch", `Unsupported irrefutable pattern on ${val.kind}`);
      }
      default:
        throw new TautTrap("TypeMismatch", `Refutable pattern '${pat.kind}' in irrefutable position`);
    }
  }

  // ==========================================================================
  // Unary & Binary Operators
  // ==========================================================================

  private evalUnary(ctx: EvalCtx, expr: UnaryExpr, env: RuntimeEnv): TautValue {
    // Handle signed integer & decimal literals directly so Int32.MIN (-2147483648)
    // and negative-only domains (e.g. -100..=-1) never falsely trap on the positive magnitude.
    if (expr.op === "-" && expr.operand.kind === "IntLitExpr") {
      const ty = ctx.mod.checked.exprTypes.get(expr) ?? ctx.mod.checked.exprTypes.get(expr.operand);
      if (!ctx.inContract && expr.operand.digits.length <= 15) {
        const neg = -Number(expr.operand.digits);
        const canon = neg === 0 ? 0 : neg;
        if (ty === undefined || ty.kind === "Int") return { kind: "Int", value: canon };
        if (ty.kind === "Int32") return vInt32(canon);
        if (ty.kind === "WrapInt32") return vWrapInt32(canon);
        if (ty.kind === "Domain" && (ty.base.kind === "Int" || ty.base.kind === "Int32")) {
          return this.makeDomainFromSafeInt(ty, canon);
        }
      }
      return this.evalSignedIntBig(ctx, -BigInt(expr.operand.digits), ty);
    }
    if (expr.op === "-" && expr.operand.kind === "DecimalLitExpr") {
      const ty = ctx.mod.checked.exprTypes.get(expr) ?? ctx.mod.checked.exprTypes.get(expr.operand);
      const negCoeff = -BigInt(expr.operand.intPart + expr.operand.fracPart);
      return this.evalSignedDecimalBig(ctx, negCoeff, expr.operand.scale, ty);
    }

    const v = this.evalExpr(ctx, expr.operand, env, false) as TautValue;
    if (expr.op === "!") {
      if (v.kind !== "Bool") throw new TautTrap("TypeMismatch", `! requires Bool, got ${v.kind}`);
      return v.value ? V_FALSE : V_TRUE;
    }

    const unwrapped = v.kind === "Opaque" ? v.inner : v;
    switch (unwrapped.kind) {
      case "MathInt":
        return { kind: "MathInt", value: MathInt.neg(unwrapped.value) };
      case "MathDecimal":
        return { kind: "MathDecimal", value: MathDecimal.neg(unwrapped.value) };
      case "Int":
        return vInt(intNeg(unwrapped.value));
      case "Int32":
        return vInt32(int32Neg(unwrapped.value));
      case "WrapInt32":
        return vWrapInt32(wrapInt32Neg(unwrapped.value));
      case "BigInt":
        return vBigInt(bigIntNeg(unwrapped.value));
      case "Decimal53":
        return vDecimal53(decimal53Neg(unwrapped.coeff), unwrapped.scale);
      case "DecimalBig":
        return vDecimalBig(decimalBigNeg(unwrapped.coeff), unwrapped.scale);
      case "Float64":
        return vFloat64(-unwrapped.value);
      case "FiniteFloat":
        return vFiniteFloat(finiteFloatNeg(unwrapped.value));
      case "Domain": {
        const negInner = this.negDomainInner(unwrapped.inner);
        return vDomain(unwrapped.moduleName, unwrapped.name, negInner);
      }
      default:
        throw new TautTrap("TypeMismatch", `Unary '-' not supported on ${unwrapped.kind}`);
    }
  }

  private negDomainInner(inner: DomainInnerVal): DomainInnerVal {
    switch (inner.kind) {
      case "Int":
        return { kind: "Int", value: intNeg(inner.value) };
      case "Int32":
        return { kind: "Int32", value: int32Neg(inner.value) };
      case "BigInt":
        return { kind: "BigInt", value: bigIntNeg(inner.value) };
      case "Decimal53":
        return { kind: "Decimal53", coeff: decimal53Neg(inner.coeff), scale: inner.scale };
      case "DecimalBig":
        return { kind: "DecimalBig", coeff: decimalBigNeg(inner.coeff), scale: inner.scale };
    }
  }

  private evalBinary(ctx: EvalCtx, expr: BinaryExpr, env: RuntimeEnv): TautValue {
    // Short-circuit boolean operators (critical for path-sensitive contract guards!)
    if (expr.op === "&&") {
      const lhs = this.evalExpr(ctx, expr.left, env, false) as TautValue;
      if (lhs.kind !== "Bool") throw new TautTrap("TypeMismatch", `&& requires Bool, got ${lhs.kind}`);
      if (!lhs.value) return V_FALSE;
      const rhs = this.evalExpr(ctx, expr.right, env, false) as TautValue;
      if (rhs.kind !== "Bool") throw new TautTrap("TypeMismatch", `&& requires Bool, got ${rhs.kind}`);
      return rhs;
    }
    if (expr.op === "||") {
      const lhs = this.evalExpr(ctx, expr.left, env, false) as TautValue;
      if (lhs.kind !== "Bool") throw new TautTrap("TypeMismatch", `|| requires Bool, got ${lhs.kind}`);
      if (lhs.value) return V_TRUE;
      const rhs = this.evalExpr(ctx, expr.right, env, false) as TautValue;
      if (rhs.kind !== "Bool") throw new TautTrap("TypeMismatch", `|| requires Bool, got ${rhs.kind}`);
      return rhs;
    }

    const lhs = this.evalExpr(ctx, expr.left, env, false) as TautValue;
    const rhs = this.evalExpr(ctx, expr.right, env, false) as TautValue;

    if (expr.op === "++") {
      const a = lhs.kind === "Opaque" ? lhs.inner : lhs;
      const b = rhs.kind === "Opaque" ? rhs.inner : rhs;
      if (a.kind !== "Text" || b.kind !== "Text") {
        throw new TautTrap("TypeMismatch", `++ requires Text operands`);
      }
      return vText(textConcat(a.value, b.value));
    }

    if (expr.op === "==" || expr.op === "!=") {
      const eq = this.valuesEqual(lhs, rhs, ctx.inContract);
      return (expr.op === "==" ? eq : !eq) ? V_TRUE : V_FALSE;
    }

    if (expr.op === "<" || expr.op === "<=" || expr.op === ">" || expr.op === ">=") {
      const c = this.compareValues(lhs, rhs);
      switch (expr.op) {
        case "<":
          return c < 0 ? V_TRUE : V_FALSE;
        case "<=":
          return c <= 0 ? V_TRUE : V_FALSE;
        case ">":
          return c > 0 ? V_TRUE : V_FALSE;
        case ">=":
          return c >= 0 ? V_TRUE : V_FALSE;
      }
    }

    return this.evalArithmetic(expr.op, lhs, rhs);
  }

  private evalArithmetic(op: "+" | "-" | "*" | "/" | "%", lhs: TautValue, rhs: TautValue): TautValue {
    const a = lhs.kind === "Opaque" ? lhs.inner : lhs;
    const b = rhs.kind === "Opaque" ? rhs.inner : rhs;

    if (a.kind === "MathInt" || b.kind === "MathInt") {
      if (a.kind !== "MathInt" || b.kind !== "MathInt") {
        throw new TautTrap("ContractTypeMismatch", `Cannot mix ${a.kind} and ${b.kind}`);
      }
      switch (op) {
        case "+":
          return { kind: "MathInt", value: MathInt.add(a.value, b.value) };
        case "-":
          return { kind: "MathInt", value: MathInt.sub(a.value, b.value) };
        case "*":
          return { kind: "MathInt", value: MathInt.mul(a.value, b.value) };
        case "/":
          return { kind: "MathInt", value: MathInt.div(a.value, b.value) };
        case "%":
          return { kind: "MathInt", value: MathInt.rem(a.value, b.value) };
      }
    }

    if (a.kind === "MathDecimal" || b.kind === "MathDecimal") {
      if (a.kind !== "MathDecimal" || b.kind !== "MathDecimal") {
        throw new TautTrap("ContractTypeMismatch", `Cannot mix ${a.kind} and ${b.kind}`);
      }
      if (op === "+") return { kind: "MathDecimal", value: MathDecimal.add(a.value, b.value) };
      if (op === "-") return { kind: "MathDecimal", value: MathDecimal.sub(a.value, b.value) };
      throw new TautTrap("DecimalOperatorForbidden", `Use Decimal.mul/div instead of '${op}' on MathDecimal`);
    }

    if (a.kind === "Domain" || b.kind === "Domain") {
      if (a.kind !== "Domain" || b.kind !== "Domain") {
        throw new TautTrap("DomainMismatch", `Cannot mix domain and raw numeric values in '${op}'`);
      }
      if (a.moduleName !== b.moduleName || a.name !== b.name) {
        throw new TautTrap("DomainMismatch", `Domain mismatch: ${a.name} vs ${b.name}`);
      }
      const resInner = this.evalArithmetic(op, a.inner, b.inner) as DomainInnerVal;
      return vDomain(a.moduleName, a.name, resInner);
    }

    if (a.kind !== b.kind) {
      throw new TautTrap("TypeMismatch", `Arithmetic type mismatch: ${a.kind} ${op} ${b.kind}`);
    }

    switch (a.kind) {
      case "Int": {
        const bv = (b as typeof a).value;
        switch (op) {
          case "+":
            return vInt(intAdd(a.value, bv));
          case "-":
            return vInt(intSub(a.value, bv));
          case "*":
            return vInt(intMul(a.value, bv));
          case "/":
            return vInt(intDiv(a.value, bv));
          case "%":
            return vInt(intRem(a.value, bv));
        }
      }
      case "Int32": {
        const bv = (b as typeof a).value;
        switch (op) {
          case "+":
            return vInt32(int32Add(a.value, bv));
          case "-":
            return vInt32(int32Sub(a.value, bv));
          case "*":
            return vInt32(int32Mul(a.value, bv));
          case "/":
            return vInt32(int32Div(a.value, bv));
          case "%":
            return vInt32(int32Rem(a.value, bv));
        }
      }
      case "WrapInt32": {
        const bv = (b as typeof a).value;
        switch (op) {
          case "+":
            return vWrapInt32(wrapInt32Add(a.value, bv));
          case "-":
            return vWrapInt32(wrapInt32Sub(a.value, bv));
          case "*":
            return vWrapInt32(wrapInt32Mul(a.value, bv));
          case "/":
            return vWrapInt32(wrapInt32Div(a.value, bv));
          case "%":
            return vWrapInt32(wrapInt32Rem(a.value, bv));
        }
      }
      case "BigInt": {
        const bv = (b as typeof a).value;
        switch (op) {
          case "+":
            return vBigInt(bigIntAdd(a.value, bv));
          case "-":
            return vBigInt(bigIntSub(a.value, bv));
          case "*":
            return vBigInt(bigIntMul(a.value, bv));
          case "/":
            return vBigInt(bigIntDiv(a.value, bv));
          case "%":
            return vBigInt(bigIntRem(a.value, bv));
        }
      }
      case "Decimal53": {
        const bd = b as typeof a;
        if (op === "+") return vDecimal53(decimal53Add(a.coeff, bd.coeff, a.scale, bd.scale), a.scale);
        if (op === "-") return vDecimal53(decimal53Sub(a.coeff, bd.coeff, a.scale, bd.scale), a.scale);
        throw new TautTrap("DecimalOperatorForbidden", `Use Decimal.mul/div instead of '${op}' on Decimal53`);
      }
      case "DecimalBig": {
        const bd = b as typeof a;
        if (op === "+") return vDecimalBig(decimalBigAdd(a.coeff, bd.coeff, a.scale, bd.scale), a.scale);
        if (op === "-") return vDecimalBig(decimalBigSub(a.coeff, bd.coeff, a.scale, bd.scale), a.scale);
        throw new TautTrap("DecimalOperatorForbidden", `Use Decimal.mul/div instead of '${op}' on DecimalBig`);
      }
      case "Float64": {
        const bv = (b as typeof a).value;
        switch (op) {
          case "+":
            return vFloat64(a.value + bv);
          case "-":
            return vFloat64(a.value - bv);
          case "*":
            return vFloat64(a.value * bv);
          case "/":
            return vFloat64(a.value / bv);
          case "%":
            return vFloat64(a.value % bv);
        }
      }
      case "FiniteFloat": {
        const bv = (b as typeof a).value;
        switch (op) {
          case "+":
            return vFiniteFloat(finiteFloatAdd(a.value, bv));
          case "-":
            return vFiniteFloat(finiteFloatSub(a.value, bv));
          case "*":
            return vFiniteFloat(finiteFloatMul(a.value, bv));
          case "/":
            return vFiniteFloat(finiteFloatDiv(a.value, bv));
          case "%":
            if (bv === 0) {
              throw new TautTrap("DivByZero", "FiniteFloat remainder by zero");
            }
            return vFiniteFloat(finiteFloat(a.value % bv));
        }
      }
      default:
        throw new TautTrap("TypeMismatch", `Arithmetic '${op}' not supported on ${a.kind}`);
    }
  }

  // ==========================================================================
  // Equality & Ordering (Contract-Aware & Spec-Faithful)
  // ==========================================================================

  valuesEqual(lhs: TautValue, rhs: TautValue, inContract = false): boolean {
    if (inContract) {
      const a = this.toContractValue(lhs);
      const b = this.toContractValue(rhs);
      return this.valuesEqualCore(a, b, true);
    }
    return this.valuesEqualCore(lhs, rhs, false);
  }

  private valuesEqualCore(a: TautValue, b: TautValue, inContract: boolean): boolean {
    if (a.kind === "MathInt" || a.kind === "MathDecimal" || b.kind === "MathInt" || b.kind === "MathDecimal") {
      if (
        (a.kind !== "MathInt" && a.kind !== "MathDecimal") ||
        (b.kind !== "MathInt" && b.kind !== "MathDecimal")
      ) {
        throw new TautTrap("ContractTypeMismatch", `Cannot compare ${a.kind} and ${b.kind}`);
      }
      return mathEq(a.value, b.value);
    }

    if (a.kind !== b.kind) return false;
    switch (a.kind) {
      case "Unit":
        return true;
      case "Bool":
        return a.value === (b as typeof a).value;
      case "Text":
        return textEq(a.value, (b as typeof a).value);
      case "Int":
      case "Int32":
      case "WrapInt32":
        return a.value === (b as typeof a).value;
      case "BigInt":
        return a.value === (b as typeof a).value;
      case "Decimal53": {
        const bd = b as typeof a;
        if (a.scale !== bd.scale) {
          throw new TautTrap("ScaleMismatch", `Decimal53 scale mismatch: ${a.scale} vs ${bd.scale}`);
        }
        return a.coeff === bd.coeff;
      }
      case "DecimalBig": {
        const bd = b as typeof a;
        if (a.scale !== bd.scale) {
          throw new TautTrap("ScaleMismatch", `DecimalBig scale mismatch: ${a.scale} vs ${bd.scale}`);
        }
        return a.coeff === bd.coeff;
      }
      case "FiniteFloat":
        return finiteFloatEq(a.value, (b as typeof a).value);
      case "Float64":
        throw new TautTrap("NonEqType", "Float64 does not support Eq (use Float64.total_cmp or FiniteFloat)");
      case "Domain": {
        const bd = b as typeof a;
        if (a.moduleName !== bd.moduleName || a.name !== bd.name) {
          throw new TautTrap("DomainMismatch", `Cannot compare domains ${a.name} and ${bd.name}`);
        }
        return this.valuesEqualCore(a.inner, bd.inner, inContract);
      }
      case "Opaque": {
        const bo = b as typeof a;
        if (a.moduleName !== bo.moduleName || a.name !== bo.name) return false;
        return this.valuesEqualCore(a.inner, bo.inner, inContract);
      }
      case "Struct": {
        const bs = b as typeof a;
        if (a.moduleName !== bs.moduleName || a.name !== bs.name) return false;
        if (a.fields.size !== bs.fields.size) return false;
        for (const [k, v] of a.fields) {
          const bv = bs.fields.get(k);
          if (bv === undefined || !this.valuesEqualCore(v, bv, inContract)) return false;
        }
        return true;
      }
      case "Record": {
        const br = b as typeof a;
        if (a.fields.size !== br.fields.size) return false;
        for (const [k, v] of a.fields) {
          const bv = br.fields.get(k);
          if (bv === undefined || !this.valuesEqualCore(v, bv, inContract)) return false;
        }
        return true;
      }
      case "Tuple": {
        const bt = b as typeof a;
        return (
          a.elements.length === bt.elements.length &&
          a.elements.every((e, i) => this.valuesEqualCore(e, bt.elements[i]!, inContract))
        );
      }
      case "Array": {
        const ba = b as typeof a;
        return (
          a.elements.length === ba.elements.length &&
          a.elements.every((e, i) => this.valuesEqualCore(e, ba.elements[i]!, inContract))
        );
      }
      case "Variant": {
        const bv = b as typeof a;
        if (
          a.ownerModule !== bv.ownerModule ||
          a.ownerName !== bv.ownerName ||
          a.variant !== bv.variant ||
          a.payload.kind !== bv.payload.kind
        ) {
          return false;
        }
        if (a.payload.kind === "Nullary") return true;
        if (a.payload.kind === "Tuple") {
          const bp = bv.payload as typeof a.payload;
          return (
            a.payload.args.length === bp.args.length &&
            a.payload.args.every((e, i) => this.valuesEqualCore(e, bp.args[i]!, inContract))
          );
        }
        const bp = bv.payload as typeof a.payload;
        if (a.payload.fields.size !== bp.fields.size) return false;
        for (const [k, v] of a.payload.fields) {
          const other = bp.fields.get(k);
          if (other === undefined || !this.valuesEqualCore(v, other, inContract)) return false;
        }
        return true;
      }
      default:
        throw new TautTrap("NonEqType", `Type ${a.kind} does not support equality`);
    }
  }

  private compareValues(lhs: TautValue, rhs: TautValue): -1 | 0 | 1 {
    const a = lhs.kind === "Opaque" ? lhs.inner : lhs;
    const b = rhs.kind === "Opaque" ? rhs.inner : rhs;

    if (a.kind === "MathInt" && b.kind === "MathInt") return MathInt.cmp(a.value, b.value);
    if (a.kind === "MathDecimal" && b.kind === "MathDecimal") return MathDecimal.cmp(a.value, b.value);

    if (a.kind === "Domain" && b.kind === "Domain") {
      if (a.moduleName !== b.moduleName || a.name !== b.name) {
        throw new TautTrap("DomainMismatch", `Cannot order domains ${a.name} and ${b.name}`);
      }
      return this.compareValues(a.inner, b.inner);
    }

    if (a.kind !== b.kind) {
      throw new TautTrap("TypeMismatch", `Cannot order incompatible types ${a.kind} and ${b.kind}`);
    }

    switch (a.kind) {
      case "Int":
      case "Int32":
      case "WrapInt32": {
        const bv = (b as typeof a).value;
        return a.value < bv ? -1 : a.value > bv ? 1 : 0;
      }
      case "BigInt": {
        const bv = (b as typeof a).value;
        return a.value < bv ? -1 : a.value > bv ? 1 : 0;
      }
      case "Decimal53": {
        const bd = b as typeof a;
        if (a.scale !== bd.scale) {
          throw new TautTrap("ScaleMismatch", `Decimal53 scale mismatch: ${a.scale} vs ${bd.scale}`);
        }
        return a.coeff < bd.coeff ? -1 : a.coeff > bd.coeff ? 1 : 0;
      }
      case "DecimalBig": {
        const bd = b as typeof a;
        if (a.scale !== bd.scale) {
          throw new TautTrap("ScaleMismatch", `DecimalBig scale mismatch: ${a.scale} vs ${bd.scale}`);
        }
        return a.coeff < bd.coeff ? -1 : a.coeff > bd.coeff ? 1 : 0;
      }
      case "FiniteFloat":
        return finiteFloatCmp(a.value, (b as typeof a).value);
      case "Text":
        return textCompareScalar(a.value, (b as typeof a).value);
      case "Bool": {
        const bv = (b as typeof a).value;
        return a.value === bv ? 0 : a.value ? 1 : -1;
      }
      default:
        throw new TautTrap("NonOrdType", `Type ${a.kind} does not support ordering`);
    }
  }

  // ==========================================================================
  // Field Access, Domain Statics, Qualified Built-ins & Calls
  // ==========================================================================

  private resolveDomainStatic(mod: LoadedModule, segs: readonly string[]): DomainDef | null {
    if (segs.length === 1) {
      return mod.checked.iface.domains.get(segs[0]!) ?? null;
    }
    const targetMod = this.resolveModulePrefix(mod, segs.slice(0, -1));
    return targetMod?.checked.iface.domains.get(segs[segs.length - 1]!) ?? null;
  }

  private resolveOpaqueStatic(mod: LoadedModule, segs: readonly string[]): OpaqueDef | null {
    if (segs.length === 1) {
      return mod.checked.iface.opaques.get(segs[0]!) ?? null;
    }
    const targetMod = this.resolveModulePrefix(mod, segs.slice(0, -1));
    return targetMod?.checked.iface.opaques.get(segs[segs.length - 1]!) ?? null;
  }

  private resolveStructStatic(mod: LoadedModule, segs: readonly string[]): StructDef | null {
    if (segs.length === 1) {
      return mod.checked.iface.structs.get(segs[0]!) ?? null;
    }
    const targetMod = this.resolveModulePrefix(mod, segs.slice(0, -1));
    return targetMod?.checked.iface.structs.get(segs[segs.length - 1]!) ?? null;
  }

  private resolveAdtStatic(mod: LoadedModule, segs: readonly string[]) {
    if (segs.length === 1) {
      return mod.checked.iface.adts.get(segs[0]!) ?? null;
    }
    const targetMod = this.resolveModulePrefix(mod, segs.slice(0, -1));
    return targetMod?.checked.iface.adts.get(segs[segs.length - 1]!) ?? null;
  }

  private resolveModulePrefix(mod: LoadedModule, segs: readonly string[]): LoadedModule | null {
    const key = segs.length === 1 ? segs[0]! : segs.join(".");
    if (key === mod.checked.iface.moduleName) return mod;
    const byFull = mod.importedByFullPath.get(key);
    if (byFull !== undefined) return this.modules.get(byFull) ?? null;
    if (segs.length === 1) {
      const byLeaf = mod.importedByLeaf.get(key);
      if (byLeaf !== undefined && byLeaf !== null) return this.modules.get(byLeaf) ?? null;
    }
    return null;
  }

  private resolveStdlibModuleName(mod: LoadedModule, segs: readonly string[]): string | null {
    const key = segs.length === 1 ? segs[0]! : segs.join(".");
    if (
      key === "Core.Text" ||
      key === "Core.Array" ||
      key === "Core.ArrayBuilder" ||
      key === "Core.Decimal" ||
      key === "Core.Int" ||
      key === "Core.Int32" ||
      key === "Core.Float64"
    ) {
      return key;
    }
    const byFull = mod.importedByFullPath.get(key);
    if (byFull !== undefined) return byFull.startsWith("Core.") ? byFull : null;
    if (segs.length === 1) {
      const byLeaf = mod.importedByLeaf.get(key);
      if (byLeaf !== undefined) {
        return byLeaf !== null && byLeaf.startsWith("Core.") ? byLeaf : null;
      }
      if (key === "Int") return "Core.Int";
      if (key === "Int32") return "Core.Int32";
      if (key === "Float64") return "Core.Float64";
      if (key === "Array") return "Core.Array";
      if (key === "ArrayBuilder") return "Core.ArrayBuilder";
      if (key === "Text") return "Core.Text";
      if (key === "Decimal") return "Core.Decimal";
    }
    return null;
  }

  private evalField(ctx: EvalCtx, expr: FieldExpr, env: RuntimeEnv): TautValue {
    const fieldName = expr.field.name;

    if (expr.target.kind === "PathExpr") {
      const segNodes = expr.target.path.segments;
      const segs = segNodes.length === 1 ? [segNodes[0]!.name] : segNodes.map((s) => s.name);

      // 1. Domain static member (`Usd.min`, `Usd.max`, `Usd.zero`, `Usd.from_decimal`, `Usd.from_int`)
      const domDef = this.resolveDomainStatic(ctx.mod, segs);
      if (domDef !== null) {
        if (fieldName === "min" || fieldName === "max" || fieldName === "zero") {
          const bigVal = fieldName === "min" ? domDef.min : fieldName === "max" ? domDef.max : 0n;
          return this.makeDomainConstant(domDef, bigVal, ctx.inContract);
        }
        if (fieldName === "from_decimal" || fieldName === "from_int") {
          return {
            kind: "Closure",
            moduleName: domDef.moduleName,
            fnDecl: null,
            lambdaExpr: null,
            params: ["x"],
            body: expr,
            env: new RuntimeEnv(null),
            builtinFn: (args, inC) => this.applyDomainConversion(domDef, args[0]!, inC),
          };
        }
      }

      // 2. Stdlib module constant or first-class built-in function
      const stdName = this.resolveStdlibModuleName(ctx.mod, segs);
      if (stdName !== null) {
        if (stdName === "Core.Array" && fieldName === "MAX_LEN") {
          return ctx.inContract ? { kind: "MathInt", value: MathInt.of(ARRAY_MAX_LEN) } : vInt(ARRAY_MAX_LEN);
        }
        if (stdName === "Core.Int" && fieldName === "MIN") {
          return ctx.inContract ? { kind: "MathInt", value: MathInt.of(MIN_SAFE_INT) } : vInt(MIN_SAFE_INT);
        }
        if (stdName === "Core.Int" && fieldName === "MAX") {
          return ctx.inContract ? { kind: "MathInt", value: MathInt.of(MAX_SAFE_INT) } : vInt(MAX_SAFE_INT);
        }
        if (stdName === "Core.Int32" && fieldName === "MIN") {
          return ctx.inContract ? { kind: "MathInt", value: MathInt.of(MIN_INT32) } : vInt32(MIN_INT32);
        }
        if (stdName === "Core.Int32" && fieldName === "MAX") {
          return ctx.inContract ? { kind: "MathInt", value: MathInt.of(MAX_INT32) } : vInt32(MAX_INT32);
        }
        return {
          kind: "Closure",
          moduleName: stdName,
          fnDecl: null,
          lambdaExpr: null,
          params: [],
          body: expr,
          env: new RuntimeEnv(null),
          builtinFn: (args, inC) => this.evalStdlibDirect(stdName, fieldName, args, inC),
        };
      }

      // 3. Imported user module value or function reference (`Ledger.transfer`)
      const targetMod = this.resolveModulePrefix(ctx.mod, segs);
      if (targetMod !== null) {
        const top = targetMod.topValues.get(fieldName);
        if (top !== undefined) return ctx.inContract ? this.toContractValue(top) : top;
        const fnDecl = targetMod.fnsByName.get(fieldName);
        if (fnDecl !== undefined && fnDecl.body !== null) {
          return {
            kind: "Closure",
            moduleName: targetMod.checked.iface.moduleName,
            fnDecl,
            lambdaExpr: null,
            params: fnDecl.params.map((p) => p.name.name),
            body: fnDecl.body,
            env: new RuntimeEnv(null),
          };
        }
      }
    }

    // 4. Runtime Struct / Record / ArrayBuilder field or method access
    const targetVal = this.evalExpr(ctx, expr.target, env, false) as TautValue;
    const unwrapped = targetVal.kind === "Opaque" ? targetVal.inner : targetVal;
    if (unwrapped.kind === "ArrayBuilder") {
      if (fieldName === "len") {
        return ctx.inContract
          ? { kind: "MathInt", value: MathInt.of(unwrapped.builder.len) }
          : vInt(unwrapped.builder.len);
      }
      if (fieldName === "push") {
        return {
          kind: "Closure",
          moduleName: "Core.ArrayBuilder",
          fnDecl: null,
          lambdaExpr: null,
          params: ["item"],
          body: expr,
          env: new RuntimeEnv(null),
          builtinFn: (args) => {
            unwrapped.builder.push(args[0]!);
            return V_UNIT;
          },
        };
      }
      throw new TautTrap("UnknownField", `ArrayBuilder has no member '${fieldName}'`);
    }
    if (unwrapped.kind === "Struct" || unwrapped.kind === "Record") {
      const fv = unwrapped.fields.get(fieldName);
      if (fv === undefined) {
        throw new TautTrap("UnknownField", `Field '${fieldName}' not found on ${unwrapped.kind}`);
      }
      return fv;
    }
    throw new TautTrap("TypeMismatch", `Cannot access field '.${fieldName}' on ${unwrapped.kind}`);
  }

  private makeDomainConstant(domDef: DomainDef, bigVal: bigint, inContract: boolean): TautValue {
    const domKey = domainKey(domDef.moduleName, domDef.name);
    if (inContract) {
      if (domDef.base.kind === "Decimal53" || domDef.base.kind === "DecimalBig") {
        return { kind: "MathDecimal", value: MathDecimal.of(bigVal, domDef.base.scale, domKey) };
      }
      return { kind: "MathInt", value: MathInt.fromBigInt(bigVal, domKey) };
    }
    switch (domDef.base.kind) {
      case "Int":
        return vDomain(domDef.moduleName, domDef.name, { kind: "Int", value: checkInt53(Number(bigVal)) });
      case "Int32":
        return vDomain(domDef.moduleName, domDef.name, { kind: "Int32", value: checkInt32(Number(bigVal)) });
      case "BigInt":
        return vDomain(domDef.moduleName, domDef.name, { kind: "BigInt", value: bigVal });
      case "Decimal53":
        return vDomain(domDef.moduleName, domDef.name, {
          kind: "Decimal53",
          coeff: checkDecimal53Coeff(Number(bigVal)),
          scale: domDef.base.scale,
        });
      case "DecimalBig":
        return vDomain(domDef.moduleName, domDef.name, {
          kind: "DecimalBig",
          coeff: bigVal,
          scale: domDef.base.scale,
        });
    }
  }

  private evalPipe(ctx: EvalCtx, expr: PipeExpr, env: RuntimeEnv): TautValue {
    const leftVal = this.evalExpr(ctx, expr.left, env, false) as TautValue;

    if (expr.right.kind === "CallExpr") {
      return this.evalCallWithPreEvaluatedFirst(ctx, expr.right, leftVal, env);
    }

    const fnVal = this.evalExpr(ctx, expr.right, env, false) as TautValue;
    if (fnVal.kind !== "Closure") {
      throw new TautTrap("TypeMismatch", `Pipe target must be callable, got ${fnVal.kind}`);
    }
    return this.callClosure(fnVal, [leftVal], ctx.inContract);
  }

  private evalCall(
    ctx: EvalCtx,
    expr: CallExpr,
    env: RuntimeEnv,
    inTailPosition: boolean,
  ): TautValue | SelfTailCallSignal {
    return this.evalCallInner(ctx, expr, null, env, inTailPosition);
  }

  private evalCallWithPreEvaluatedFirst(
    ctx: EvalCtx,
    expr: CallExpr,
    firstVal: TautValue,
    env: RuntimeEnv,
  ): TautValue {
    return this.evalCallInner(ctx, expr, firstVal, env, false) as TautValue;
  }

  private evalCallInner(
    ctx: EvalCtx,
    expr: CallExpr,
    pipedFirst: TautValue | null,
    env: RuntimeEnv,
    inTailPosition: boolean,
  ): TautValue | SelfTailCallSignal {
    // 1. Tuple-payload variant constructor call (`Ok(x)`, `Fail(e)`, `Some(v)`, `Mod.Type.Var(x)`)
    if (expr.callee.kind === "PathExpr") {
      const segNodes = expr.callee.path.segments;
      const leaf = segNodes[segNodes.length - 1]!.name;
      const resTy = ctx.mod.checked.exprTypes.get(expr);
      const args = this.evalNormalArgs(ctx, expr.args, pipedFirst, env);

      if (resTy?.kind === "Adt" || resTy?.kind === "Error" || resTy?.kind === "ErrorSet") {
        const owner =
          resTy.kind === "ErrorSet"
            ? this.findVariantOwnerInErrorSet(
                resTy.errors,
                segNodes.length === 1 ? [leaf] : segNodes.map((s) => s.name),
              )
            : { moduleName: resTy.moduleName, name: resTy.name };
        const shape = this.lookupVariantShape(resTy, owner.moduleName, owner.name, leaf);
        const coercedArgs =
          !ctx.inContract && shape?.kind === "Tuple"
            ? args.map((a, i) => this.coerceToType(ctx.mod, a, shape.types[i]!, false))
            : args;
        return vVariant(owner.moduleName, owner.name, leaf, { kind: "Tuple", args: coercedArgs });
      }
      throw new TautTrap("UnknownConstructor", `Cannot invoke path '${segNodes.map((s) => s.name).join(".")}'`);
    }

    // 2. Qualified static call (`Domain.from_decimal`, `Decimal.*`, `Array.*`, `Text.*`, `Module.fn`)
    if (expr.callee.kind === "FieldExpr" && expr.callee.target.kind === "PathExpr") {
      const segNodes = expr.callee.target.path.segments;
      const segs = segNodes.length === 1 ? [segNodes[0]!.name] : segNodes.map((s) => s.name);
      const member = expr.callee.field.name;

      // 2a. Domain.from_decimal / Domain.from_int
      const domDef = this.resolveDomainStatic(ctx.mod, segs);
      if (domDef !== null && (member === "from_decimal" || member === "from_int")) {
        const args = this.evalNormalArgs(ctx, expr.args, pipedFirst, env);
        return this.applyDomainConversion(domDef, args[0]!, ctx.inContract);
      }

      // 2b. Core stdlib built-ins
      const stdName = this.resolveStdlibModuleName(ctx.mod, segs);
      if (stdName !== null) {
        if (stdName === "Core.Array" && member === "fold") {
          return this.evalArrayFold(ctx, expr, pipedFirst, env);
        }
        if (stdName === "Core.Array" && member === "sum_by") {
          return this.evalArraySumBy(ctx, expr, pipedFirst, env);
        }
        if (stdName === "Core.Array" && member === "prefix_sum_by") {
          return this.evalArrayPrefixSumBy(ctx, expr, pipedFirst, env);
        }
        if (stdName === "Core.Array" && member === "build") {
          return this.evalArrayBuildCall(ctx, expr, pipedFirst, env);
        }
        if (stdName === "Core.Decimal") {
          return this.evalDecimalBuiltin(ctx, member, expr.args, pipedFirst, env);
        }
        const args = this.evalNormalArgs(ctx, expr.args, pipedFirst, env);
        return this.evalStdlibDirect(stdName, member, args, ctx.inContract);
      }

      // 2c. Cross-module user function call (`Ledger.transfer(...)`)
      const targetMod = this.resolveModulePrefix(ctx.mod, segs);
      if (targetMod !== null) {
        const fnDecl = targetMod.fnsByName.get(member);
        if (fnDecl !== undefined && fnDecl.body !== null) {
          const args = this.evalNormalArgs(ctx, expr.args, pipedFirst, env);
          if (
            inTailPosition &&
            !ctx.inContract &&
            targetMod === ctx.mod &&
            fnDecl === ctx.selfFn &&
            ctx.tryDepth === 0
          ) {
            return { __selfTailCall: true, args };
          }
          return this.callUserFn(targetMod, fnDecl, args, ctx.inContract);
        }
      }
    }

    // 3. Direct local self-tail-call check (`f(...)` where `f` is current function)
    if (expr.callee.kind === "VarExpr" && env.get(expr.callee.name) === undefined) {
      const fnDecl = ctx.mod.fnsByName.get(expr.callee.name);
      if (fnDecl !== undefined && fnDecl.body !== null) {
        const args = this.evalNormalArgs(ctx, expr.args, pipedFirst, env);
        if (inTailPosition && !ctx.inContract && fnDecl === ctx.selfFn && ctx.tryDepth === 0) {
          return { __selfTailCall: true, args };
        }
        return this.callUserFn(ctx.mod, fnDecl, args, ctx.inContract);
      }
    }

    // 4. General closure / method call
    const calleeVal = this.evalExpr(ctx, expr.callee, env, false) as TautValue;
    const args = this.evalNormalArgs(ctx, expr.args, pipedFirst, env);
    if (calleeVal.kind !== "Closure") {
      throw new TautTrap("TypeMismatch", `Cannot call non-callable value of kind ${calleeVal.kind}`);
    }
    return this.callClosure(calleeVal, args, ctx.inContract);
  }

  private evalNormalArgs(
    ctx: EvalCtx,
    callArgs: readonly CallArg[],
    pipedFirst: TautValue | null,
    env: RuntimeEnv,
  ): TautValue[] {
    const out: TautValue[] = [];
    if (pipedFirst !== null) out.push(pipedFirst);
    for (let i = 0; i < callArgs.length; i++) {
      const arg = callArgs[i]!;
      if (arg.kind === "FoldInvariantArg") {
        throw new TautTrap("MisplacedFoldInvariant", "Inline `invariant` is only valid in `Array.fold`");
      }
      out.push(this.evalExpr(ctx, arg.value, env, false) as TautValue);
    }
    return out;
  }

  // ==========================================================================
  // Specialized Built-ins: Array.fold / sum_by / prefix_sum_by / build & Decimal.*
  // ==========================================================================

  private evalArrayFold(
    ctx: EvalCtx,
    expr: CallExpr,
    pipedFirst: TautValue | null,
    env: RuntimeEnv,
  ): TautValue {
    const allArgs = expr.args;
    const offset = pipedFirst !== null ? -1 : 0;
    const itemsVal =
      pipedFirst !== null
        ? pipedFirst
        : (this.evalExpr(ctx, (allArgs[0] as Exclude<CallArg, { kind: "FoldInvariantArg" }>).value, env, false) as TautValue);

    const initArg = allArgs[1 + offset]!;
    if (initArg.kind === "FoldInvariantArg") {
      throw new TautTrap("TypeMismatch", "Expected `init:` argument to Array.fold");
    }
    let acc = this.evalExpr(ctx, initArg.value, env, false) as TautValue;

    let invArg: Extract<CallArg, { kind: "FoldInvariantArg" }> | null = null;
    let stepArg: CallArg;
    if (allArgs.length + (pipedFirst !== null ? 1 : 0) === 4) {
      const third = allArgs[2 + offset]!;
      if (third.kind !== "FoldInvariantArg") {
        throw new TautTrap("TypeMismatch", "Expected `invariant (i, acc) => ...` in Array.fold");
      }
      invArg = third;
      stepArg = allArgs[3 + offset]!;
    } else {
      stepArg = allArgs[2 + offset]!;
    }
    if (stepArg.kind === "FoldInvariantArg") {
      throw new TautTrap("TypeMismatch", "Expected `step:` argument to Array.fold");
    }
    const stepFn = this.evalExpr(ctx, stepArg.value, env, false) as TautValue;
    if (itemsVal.kind !== "Array") {
      throw new TautTrap("TypeMismatch", `Array.fold expects Array, got ${itemsVal.kind}`);
    }
    if (stepFn.kind !== "Closure") {
      throw new TautTrap("TypeMismatch", `Array.fold step must be a function`);
    }

    // Perf P1: hoist immutable contract-promoted enclosing scope ONCE before the loop!
    let invStepEnv: RuntimeEnv | null = null;
    let invCtx: EvalCtx | null = null;
    let idxParam = "_";
    let accParam = "_";
    if (invArg !== null && this.checkContracts) {
      const baseInvEnv = new RuntimeEnv(null);
      this.copyScopeToContract(env, baseInvEnv);
      invStepEnv = new RuntimeEnv(baseInvEnv);
      invCtx = { mod: ctx.mod, inContract: true, selfFn: null, tryDepth: 0 };
      idxParam = invArg.params[0]!.name;
      accParam = invArg.params[1]!.name;
    }

    const checkLoopInv = (index: number, currentAcc: TautValue): void => {
      if (invArg === null || invStepEnv === null || invCtx === null) return;
      if (idxParam !== "_") invStepEnv.set(idxParam, { kind: "MathInt", value: MathInt.of(index) });
      if (accParam !== "_") invStepEnv.set(accParam, this.toContractValue(currentAcc));
      const ok = this.evalExpr(invCtx, invArg.body, invStepEnv, false) as TautValue;
      if (ok.kind !== "Bool" || !ok.value) {
        throw new TautTrap(
          "LoopInvariantViolation",
          `Array.fold invariant failed at iteration i = ${index}`,
        );
      }
    };

    const elements = itemsVal.elements;
    const len = elements.length;
    checkLoopInv(0, acc);
    for (let i = 0; i < len; i++) {
      acc = this.callClosure(stepFn, [acc, elements[i]!], ctx.inContract);
      checkLoopInv(i + 1, acc);
    }
    return acc;
  }

  private copyScopeToContract(src: RuntimeEnv, dst: RuntimeEnv): void {
    const chain: RuntimeEnv[] = [];
    let cur: RuntimeEnv | null = src;
    while (cur !== null) {
      chain.push(cur);
      cur = cur.parent;
    }
    for (let i = chain.length - 1; i >= 0; i--) {
      for (const [k, v] of chain[i]!.bindings) {
        dst.set(k, this.toContractValue(v));
      }
    }
  }

  private evalArraySumBy(
    ctx: EvalCtx,
    expr: CallExpr,
    pipedFirst: TautValue | null,
    env: RuntimeEnv,
  ): TautValue {
    const args = this.evalNormalArgs(ctx, expr.args, pipedFirst, env);
    const items = args[0]!;
    const fn = args[1]!;
    if (items.kind !== "Array" || fn.kind !== "Closure") {
      throw new TautTrap("TypeMismatch", "Array.sum_by expects (Array, fn)");
    }
    const elements = items.elements;
    const len = elements.length;
    const resTy = ctx.mod.checked.exprTypes.get(expr);
    let acc = this.typedZero(resTy, ctx.inContract);
    for (let i = 0; i < len; i++) {
      const term = this.callClosure(fn, [elements[i]!], ctx.inContract);
      acc = this.evalArithmetic("+", acc, term);
    }
    return acc;
  }

  private evalArrayPrefixSumBy(
    ctx: EvalCtx,
    expr: CallExpr,
    pipedFirst: TautValue | null,
    env: RuntimeEnv,
  ): TautValue {
    const args = this.evalNormalArgs(ctx, expr.args, pipedFirst, env);
    const items = args[0]!;
    const countVal = args[1]!;
    const fn = args[2]!;
    if (items.kind !== "Array" || fn.kind !== "Closure") {
      throw new TautTrap("TypeMismatch", "Array.prefix_sum_by expects (Array, Int, fn)");
    }
    const elements = items.elements;
    const len = elements.length;
    const n = this.extractIndexInt(countVal);
    if (n < 0 || n > len) {
      throw new TautTrap("IndexOutOfBounds", `Array.prefix_sum_by count ${n} out of range [0, ${len}]`);
    }
    const resTy = ctx.mod.checked.exprTypes.get(expr);
    let acc = this.typedZero(resTy, ctx.inContract);
    for (let i = 0; i < n; i++) {
      const term = this.callClosure(fn, [elements[i]!], ctx.inContract);
      acc = this.evalArithmetic("+", acc, term);
    }
    return acc;
  }

  private evalArrayBuildCall(
    ctx: EvalCtx,
    expr: CallExpr,
    pipedFirst: TautValue | null,
    env: RuntimeEnv,
  ): TautValue {
    const args = this.evalNormalArgs(ctx, expr.args, pipedFirst, env);
    const fn = args[0]!;
    if (fn.kind !== "Closure") {
      throw new TautTrap("TypeMismatch", "Array.build expects a callback function");
    }
    const built = arrayBuild<TautValue>((builder) => {
      const bVal: ArrayBuilderVal = { kind: "ArrayBuilder", builder };
      this.callClosure(fn, [bVal], ctx.inContract);
    });
    return { kind: "Array", elements: built };
  }

  private typedZero(ty: Ty | undefined, inContract: boolean): TautValue {
    if (inContract) {
      if (ty?.kind === "Domain") {
        const dk = domainKey(ty.moduleName, ty.name);
        if (ty.base.kind === "Decimal53" || ty.base.kind === "DecimalBig") {
          return { kind: "MathDecimal", value: MathDecimal.of(0n, ty.base.scale, dk) };
        }
        return { kind: "MathInt", value: MathInt.of(0n, dk) };
      }
      if (ty?.kind === "Decimal53" || ty?.kind === "DecimalBig") {
        return { kind: "MathDecimal", value: MathDecimal.of(0n, ty.scale) };
      }
      return { kind: "MathInt", value: MathInt.of(0n) };
    }
    if (ty?.kind === "Domain") {
      switch (ty.base.kind) {
        case "Int":
          return vDomain(ty.moduleName, ty.name, { kind: "Int", value: 0 });
        case "Int32":
          return vDomain(ty.moduleName, ty.name, { kind: "Int32", value: 0 });
        case "BigInt":
          return vDomain(ty.moduleName, ty.name, { kind: "BigInt", value: 0n });
        case "Decimal53":
          return vDomain(ty.moduleName, ty.name, { kind: "Decimal53", coeff: 0, scale: ty.base.scale });
        case "DecimalBig":
          return vDomain(ty.moduleName, ty.name, { kind: "DecimalBig", coeff: 0n, scale: ty.base.scale });
      }
    }
    if (ty?.kind === "Decimal53") return vDecimal53(0, ty.scale);
    if (ty?.kind === "DecimalBig") return vDecimalBig(0n, ty.scale);
    if (ty?.kind === "BigInt") return vBigInt(0n);
    if (ty?.kind === "Int32") return vInt32(0);
    return vInt(0);
  }

  private evalDecimalBuiltin(
    ctx: EvalCtx,
    member: string,
    callArgs: readonly CallArg[],
    pipedFirst: TautValue | null,
    env: RuntimeEnv,
  ): TautValue {
    const args = this.evalNormalArgs(ctx, callArgs, pipedFirst, env);

    if (member === "mul_int") {
      const a = args[0]!;
      const n = args[1]!;
      if (ctx.inContract) {
        const dec = this.toContractValue(a);
        const int = this.toContractValue(n);
        if (dec.kind !== "MathDecimal" || int.kind !== "MathInt") {
          throw new TautTrap("ContractTypeMismatch", "Decimal.mul_int expects (Decimal, Int)");
        }
        return { kind: "MathDecimal", value: MathDecimal.mulInt(dec.value, int.value) };
      }
      const rawA = a.kind === "Domain" ? a.inner : a;
      const rawN = n.kind === "Domain" ? n.inner : n;
      if (rawA.kind === "Decimal53" && rawN.kind === "Int") {
        return vDecimal53(decimal53MulInt(rawA.coeff, rawN.value), rawA.scale);
      }
      if (rawA.kind === "DecimalBig" && rawN.kind === "BigInt") {
        return vDecimalBig(decimalBigMulInt(rawA.coeff, rawN.value), rawA.scale);
      }
      throw new TautTrap("TypeMismatch", `Decimal.mul_int invalid operands ${rawA.kind}, ${rawN.kind}`);
    }

    if (member === "mul" || member === "div") {
      const a = args[0]!;
      const b = args[1]!;
      const toVal = args[2]!;
      const roundVal = args[3]!;
      const toScale = this.extractIndexInt(toVal);
      const mode = this.extractRoundingMode(roundVal);

      if (ctx.inContract) {
        const da = this.toContractValue(a);
        const db = this.toContractValue(b);
        if (da.kind !== "MathDecimal" || db.kind !== "MathDecimal") {
          throw new TautTrap("ContractTypeMismatch", `Decimal.${member} expects decimal operands`);
        }
        const res =
          member === "mul"
            ? MathDecimal.mul(da.value, db.value, toScale, mode)
            : MathDecimal.div(da.value, db.value, toScale, mode);
        return { kind: "MathDecimal", value: res };
      }

      const rawA = a.kind === "Domain" ? a.inner : a;
      const rawB = b.kind === "Domain" ? b.inner : b;
      if (rawA.kind === "Decimal53" && rawB.kind === "Decimal53") {
        const coeff =
          member === "mul"
            ? decimal53Mul(rawA.coeff, rawA.scale, rawB.coeff, rawB.scale, toScale, mode)
            : decimal53Div(rawA.coeff, rawA.scale, rawB.coeff, rawB.scale, toScale, mode);
        return vDecimal53(coeff, toScale);
      }
      if (rawA.kind === "DecimalBig" && rawB.kind === "DecimalBig") {
        const coeff =
          member === "mul"
            ? decimalBigMul(rawA.coeff, rawA.scale, rawB.coeff, rawB.scale, toScale, mode)
            : decimalBigDiv(rawA.coeff, rawA.scale, rawB.coeff, rawB.scale, toScale, mode);
        return vDecimalBig(coeff, toScale);
      }
      throw new TautTrap("TypeMismatch", `Decimal.${member} invalid operands ${rawA.kind}, ${rawB.kind}`);
    }

    throw new TautTrap("UnknownFunction", `Unknown Core.Decimal.${member}`);
  }

  private evalStdlibDirect(
    stdName: string,
    member: string,
    args: readonly TautValue[],
    inContract: boolean,
  ): TautValue {
    const unwrapText = (v: TautValue): string => {
      const inner = v.kind === "Opaque" ? v.inner : v;
      if (inner.kind !== "Text") throw new TautTrap("TypeMismatch", `Expected Text, got ${inner.kind}`);
      return inner.value;
    };
    const wrapInt = (n: number): TautValue =>
      inContract ? { kind: "MathInt", value: MathInt.of(n) } : vInt(n);

    if (stdName === "Core.ArrayBuilder") {
      const bVal = args[0];
      if (bVal === undefined || bVal.kind !== "ArrayBuilder") {
        throw new TautTrap("TypeMismatch", `ArrayBuilder.${member} expects ArrayBuilder`);
      }
      if (member === "push") {
        bVal.builder.push(args[1]!);
        return V_UNIT;
      }
      if (member === "len") {
        return wrapInt(bVal.builder.len);
      }
      throw new TautTrap("UnknownFunction", `Unknown Core.ArrayBuilder.${member}`);
    }

    if (stdName === "Core.Text") {
      switch (member) {
        case "is_empty":
          return textIsEmpty(unwrapText(args[0]!)) ? V_TRUE : V_FALSE;
        case "utf16_len":
          return wrapInt(textUtf16Len(unwrapText(args[0]!)));
        case "utf8_byte_len":
          return wrapInt(textUtf8ByteLen(unwrapText(args[0]!)));
        case "scalar_count":
          return wrapInt(textScalarCount(unwrapText(args[0]!)));
        case "compare_scalar":
          return wrapInt(textCompareScalar(unwrapText(args[0]!), unwrapText(args[1]!)));
        case "compare_utf16":
          return wrapInt(textCompareUtf16(unwrapText(args[0]!), unwrapText(args[1]!)));
      }
    }

    if (stdName === "Core.Array") {
      const xs = args[0]!;
      if (xs.kind !== "Array") throw new TautTrap("TypeMismatch", `Array.${member} expects Array`);
      const elements = xs.elements;
      switch (member) {
        case "len":
          return wrapInt(arrayLen(elements));
        case "get":
          return arrayGet(elements, this.extractIndexInt(args[1]!));
        case "set":
          return {
            kind: "Array",
            elements: arraySet(elements, this.extractIndexInt(args[1]!), args[2]!),
          };
        case "push":
          return { kind: "Array", elements: arrayPush(elements, args[1]!) };
        case "concat": {
          const ys = args[1]!;
          if (ys.kind !== "Array") throw new TautTrap("TypeMismatch", "Array.concat expects Array");
          return { kind: "Array", elements: arrayConcat(elements, ys.elements) };
        }
        case "slice":
          return {
            kind: "Array",
            elements: arraySlice(
              elements,
              this.extractIndexInt(args[1]!),
              this.extractIndexInt(args[2]!),
            ),
          };
        case "map": {
          const fn = args[1]!;
          if (fn.kind !== "Closure") throw new TautTrap("TypeMismatch", "Array.map expects function");
          const out: TautValue[] = [];
          for (let i = 0; i < elements.length; i++) {
            out.push(this.callClosure(fn, [elements[i]!], inContract));
          }
          return { kind: "Array", elements: out };
        }
        case "count_by": {
          const fn = args[1]!;
          if (fn.kind !== "Closure") throw new TautTrap("TypeMismatch", "Array.count_by expects function");
          let count = 0;
          for (let i = 0; i < elements.length; i++) {
            const res = this.callClosure(fn, [elements[i]!], inContract);
            if (res.kind === "Bool" && res.value) count++;
          }
          return wrapInt(count);
        }
        case "all": {
          const fn = args[1]!;
          if (fn.kind !== "Closure") throw new TautTrap("TypeMismatch", "Array.all expects function");
          for (let i = 0; i < elements.length; i++) {
            const res = this.callClosure(fn, [elements[i]!], inContract);
            if (res.kind !== "Bool" || !res.value) return V_FALSE;
          }
          return V_TRUE;
        }
        case "contains": {
          const needle = args[1]!;
          for (let i = 0; i < elements.length; i++) {
            if (this.valuesEqual(elements[i]!, needle, inContract)) return V_TRUE;
          }
          return V_FALSE;
        }
      }
    }

    if (stdName === "Core.Int") {
      if (inContract) {
        const a = this.toContractValue(args[0]!);
        const b = this.toContractValue(args[1]!);
        if (a.kind !== "MathInt" || b.kind !== "MathInt") {
          throw new TautTrap("ContractTypeMismatch", `Core.Int.${member} expects MathInt`);
        }
        if (member === "div_euclid") return { kind: "MathInt", value: MathInt.divEuclid(a.value, b.value) };
        if (member === "rem_euclid") return { kind: "MathInt", value: MathInt.remEuclid(a.value, b.value) };
      } else {
        const a = args[0]!;
        const b = args[1]!;
        if (a.kind !== "Int" || b.kind !== "Int") {
          throw new TautTrap("TypeMismatch", `Core.Int.${member} expects Int`);
        }
        if (member === "div_euclid") return vInt(intDivEuclid(a.value, b.value));
        if (member === "rem_euclid") return vInt(intRemEuclid(a.value, b.value));
      }
    }

    if (stdName === "Core.Float64" && member === "total_cmp") {
      const a = args[0]!;
      const b = args[1]!;
      if (a.kind !== "Float64" || b.kind !== "Float64") {
        throw new TautTrap("TypeMismatch", "Float64.total_cmp expects Float64");
      }
      return wrapInt(float64TotalCmp(a.value, b.value));
    }

    throw new TautTrap("UnknownFunction", `Unknown stdlib function '${stdName}.${member}'`);
  }

  // ==========================================================================
  // Domain Narrowing, Conversions, & Recursive Type Coercion Helpers
  // ==========================================================================

  private applyDomainConversion(domDef: DomainDef, val: TautValue, inContract: boolean): TautValue {
    const domKey = domainKey(domDef.moduleName, domDef.name);
    if (inContract) {
      const promoted = this.toContractValue(val);
      if (domDef.base.kind === "Decimal53" || domDef.base.kind === "DecimalBig") {
        if (promoted.kind !== "MathDecimal") {
          throw new TautTrap("ContractTypeMismatch", `${domDef.name}.from_decimal expects MathDecimal`);
        }
        const tagged = MathDecimal.fromDecimal(promoted.value, domDef.base.scale, domKey);
        // SPEC §4.2.1: path-sensitive well-definedness checks nominal bounds & domain invariants
        checkNominalBoundsBig(tagged.coeff, domDef.min, domDef.max, domDef.name);
        const res: TautValue = { kind: "MathDecimal", value: tagged };
        this.checkDomainInvariants(domDef, res);
        return res;
      }
      if (promoted.kind !== "MathInt") {
        throw new TautTrap("ContractTypeMismatch", `${domDef.name}.from_int expects MathInt`);
      }
      const tagged = MathInt.fromInt(promoted.value, domKey);
      checkNominalBoundsBig(tagged.value, domDef.min, domDef.max, domDef.name);
      const res: TautValue = { kind: "MathInt", value: tagged };
      this.checkDomainInvariants(domDef, res);
      return res;
    }

    const domTy: DomainTy = {
      kind: "Domain",
      moduleName: domDef.moduleName,
      name: domDef.name,
      base: domDef.base,
      min: domDef.min,
      max: domDef.max,
      unnarrowed: false,
    };
    return this.narrowToDomain(val, domTy);
  }

  private narrowToDomain(val: TautValue, target: DomainTy): TautValue {
    const raw = val.kind === "Domain" ? val.inner : val;
    let res: TautValue;
    switch (target.base.kind) {
      case "Int": {
        if (raw.kind !== "Int") {
          throw new TautTrap("TypeMismatch", `Cannot narrow ${raw.kind} to Int domain ${target.name}`);
        }
        const checked = checkNominalBounds(raw.value, Number(target.min), Number(target.max), target.name);
        res = vDomain(target.moduleName, target.name, { kind: "Int", value: checked });
        break;
      }
      case "Int32": {
        if (raw.kind !== "Int32") {
          throw new TautTrap("TypeMismatch", `Cannot narrow ${raw.kind} to Int32 domain ${target.name}`);
        }
        const checked = checkNominalBounds(raw.value, Number(target.min), Number(target.max), target.name);
        res = vDomain(target.moduleName, target.name, { kind: "Int32", value: checked });
        break;
      }
      case "BigInt": {
        if (raw.kind !== "BigInt") {
          throw new TautTrap("TypeMismatch", `Cannot narrow ${raw.kind} to BigInt domain ${target.name}`);
        }
        const checked = checkNominalBoundsBig(raw.value, target.min, target.max, target.name);
        res = vDomain(target.moduleName, target.name, { kind: "BigInt", value: checked });
        break;
      }
      case "Decimal53": {
        if (raw.kind !== "Decimal53") {
          throw new TautTrap(
            "TypeMismatch",
            `Cannot narrow ${raw.kind} to Decimal53 domain ${target.name}`,
          );
        }
        if (raw.scale !== target.base.scale) {
          throw new TautTrap(
            "ScaleMismatch",
            `${target.name} requires scale ${target.base.scale}, got ${raw.scale}`,
          );
        }
        const checked = checkNominalBounds(raw.coeff, Number(target.min), Number(target.max), target.name);
        res = vDomain(target.moduleName, target.name, {
          kind: "Decimal53",
          coeff: checked,
          scale: raw.scale,
        });
        break;
      }
      case "DecimalBig": {
        if (raw.kind !== "DecimalBig") {
          throw new TautTrap(
            "TypeMismatch",
            `Cannot narrow ${raw.kind} to DecimalBig domain ${target.name}`,
          );
        }
        if (raw.scale !== target.base.scale) {
          throw new TautTrap(
            "ScaleMismatch",
            `${target.name} requires scale ${target.base.scale}, got ${raw.scale}`,
          );
        }
        const checked = checkNominalBoundsBig(raw.coeff, target.min, target.max, target.name);
        res = vDomain(target.moduleName, target.name, {
          kind: "DecimalBig",
          coeff: checked,
          scale: raw.scale,
        });
        break;
      }
    }

    const domDef = this.modules.get(target.moduleName)?.checked.iface.domains.get(target.name);
    if (domDef !== undefined && domDef.decl.invariants.length > 0) {
      this.checkDomainInvariants(domDef, res);
    }
    return res;
  }

  private checkContractDomainBounds(val: TautValue, domTy: DomainTy): void {
    if (val.kind === "MathInt") {
      checkNominalBoundsBig(val.value.value, domTy.min, domTy.max, domTy.name);
    } else if (val.kind === "MathDecimal") {
      checkNominalBoundsBig(val.value.coeff, domTy.min, domTy.max, domTy.name);
    }
    const domDef = this.modules.get(domTy.moduleName)?.checked.iface.domains.get(domTy.name);
    if (domDef !== undefined && domDef.decl.invariants.length > 0) {
      this.checkDomainInvariants(domDef, val);
    }
  }

  /** Recursively coerces runtime values to expected types (narrowing domains, wrapping/unwrapping opaques across containers). */
  private coerceToType(
    mod: LoadedModule,
    val: TautValue,
    expected: Ty,
    inContract: boolean,
  ): TautValue {
    if (inContract) return val;

    if (expected.kind === "Domain") {
      return expected.unnarrowed ? val : this.narrowToDomain(val, expected);
    }

    if (expected.kind === "Opaque") {
      if (val.kind === "Opaque" && val.moduleName === expected.moduleName && val.name === expected.name) {
        return val;
      }
      const ownerMod = this.modules.get(expected.moduleName);
      const def = ownerMod?.checked.iface.opaques.get(expected.name);
      let coercedInner = val;
      if (ownerMod && def) {
        if (def.baseType !== null) {
          const subst = makeTypeSubst(def.typeParams, expected.args);
          coercedInner = this.coerceToType(ownerMod, val, substituteTy(def.baseType, subst), false);
        }
        this.checkOpaqueInvariants(ownerMod, def, coercedInner);
      }
      return vOpaque(expected.moduleName, expected.name, coercedInner);
    }

    // Unwrap opaque when targeting underlying base type (e.g. `let raw: Text = id`)
    if (val.kind === "Opaque" && expected.kind !== "TypeVar") {
      return this.coerceToType(mod, val.inner, expected, false);
    }

    if (expected.kind === "Tuple" && val.kind === "Tuple") {
      let changed = false;
      const out: TautValue[] = new Array(val.elements.length);
      for (let i = 0; i < val.elements.length; i++) {
        const el = val.elements[i]!;
        const c = this.coerceToType(mod, el, expected.elements[i]!, false);
        if (c !== el) changed = true;
        out[i] = c;
      }
      return changed ? { kind: "Tuple", elements: out } : val;
    }

    if (expected.kind === "Array" && val.kind === "Array") {
      if (!tyMayNeedCoercion(expected.element)) return val;
      let changed = false;
      const out: TautValue[] = new Array(val.elements.length);
      for (let i = 0; i < val.elements.length; i++) {
        const el = val.elements[i]!;
        const c = this.coerceToType(mod, el, expected.element, false);
        if (c !== el) changed = true;
        out[i] = c;
      }
      return changed ? { kind: "Array", elements: out } : val;
    }

    if (expected.kind === "Record" && val.kind === "Record") {
      let changed = false;
      const out = new Map<string, TautValue>();
      for (const [k, v] of val.fields) {
        const fTy = expected.fields.get(k);
        const c = fTy !== undefined ? this.coerceToType(mod, v, fTy, false) : v;
        if (c !== v) changed = true;
        out.set(k, c);
      }
      return changed ? { kind: "Record", fields: out } : val;
    }

    if (expected.kind === "Struct" && val.kind === "Struct") {
      const ownerMod = this.modules.get(expected.moduleName);
      const def = ownerMod?.checked.iface.structs.get(expected.name);
      if (ownerMod && def) {
        const subst = makeTypeSubst(def.typeParams, expected.args);
        let changed = false;
        const out = new Map<string, TautValue>();
        for (const [k, v] of val.fields) {
          const rawFTy = def.fields.get(k);
          const c =
            rawFTy !== undefined
              ? this.coerceToType(ownerMod, v, substituteTy(rawFTy, subst), false)
              : v;
          if (c !== v) changed = true;
          out.set(k, c);
        }
        return changed
          ? { kind: "Struct", moduleName: val.moduleName, name: val.name, fields: out }
          : val;
      }
      return val;
    }

    if ((expected.kind === "Adt" || expected.kind === "Error" || expected.kind === "ErrorSet") && val.kind === "Variant") {
      const shape = this.lookupVariantShape(expected, val.ownerModule, val.ownerName, val.variant);
      if (shape === null || shape.kind === "Nullary") return val;
      if (shape.kind === "Tuple" && val.payload.kind === "Tuple") {
        let changed = false;
        const out: TautValue[] = new Array(val.payload.args.length);
        for (let i = 0; i < val.payload.args.length; i++) {
          const a = val.payload.args[i]!;
          const c = this.coerceToType(mod, a, shape.types[i]!, false);
          if (c !== a) changed = true;
          out[i] = c;
        }
        return changed ? { ...val, payload: { kind: "Tuple", args: out } } : val;
      }
      if (shape.kind === "Record" && val.payload.kind === "Record") {
        let changed = false;
        const out = new Map<string, TautValue>();
        for (const [k, v] of val.payload.fields) {
          const fTy = shape.fields.get(k);
          const c = fTy !== undefined ? this.coerceToType(mod, v, fTy, false) : v;
          if (c !== v) changed = true;
          out.set(k, c);
        }
        return changed ? { ...val, payload: { kind: "Record", fields: out } } : val;
      }
      return val;
    }

    return val;
  }

  private extractIndexInt(v: TautValue): number {
    const inner = v.kind === "Opaque" ? v.inner : v;
    if (inner.kind === "Int") return inner.value;
    if (inner.kind === "Domain" && inner.inner.kind === "Int") return inner.inner.value;
    if (inner.kind === "MathInt") {
      const n = Number(inner.value.value);
      if (!Number.isSafeInteger(n)) {
        throw new TautTrap("IntOverflow", `Index out of safe integer range: ${safePreview(inner.value.value)}`);
      }
      return n;
    }
    throw new TautTrap("TypeMismatch", `Expected Int index, got ${inner.kind}`);
  }

  private extractRoundingMode(v: TautValue): RoundingMode {
    if (v.kind === "Variant" && v.ownerName === "RoundingMode") {
      return v.variant as RoundingMode;
    }
    throw new TautTrap("InvalidRoundingMode", `Expected RoundingMode, got ${safePreview(v.kind)}`);
  }

  private tryExtractBigInt(v: TautValue): bigint | null {
    const inner = v.kind === "Opaque" ? v.inner : v;
    switch (inner.kind) {
      case "Int":
      case "Int32":
      case "WrapInt32":
        return BigInt(inner.value);
      case "BigInt":
        return inner.value;
      case "MathInt":
        return inner.value.value;
      case "Domain":
        return this.tryExtractBigInt(inner.inner);
      default:
        return null;
    }
  }

  private tryExtractDecimalBigInt(v: TautValue): { coeff: bigint; scale: number } | null {
    const inner = v.kind === "Opaque" ? v.inner : v;
    switch (inner.kind) {
      case "Decimal53":
        return { coeff: BigInt(inner.coeff), scale: inner.scale };
      case "DecimalBig":
        return { coeff: inner.coeff, scale: inner.scale };
      case "MathDecimal":
        return { coeff: inner.value.coeff, scale: inner.value.scale };
      case "Domain":
        return this.tryExtractDecimalBigInt(inner.inner);
      default:
        return null;
    }
  }
}

// ============================================================================
// Convenience Entrypoints
// ============================================================================

export function runModuleFn(
  checked: CheckedModule,
  fnName: string,
  args: readonly TautValue[],
  options: InterpreterOptions = {},
): OutcomeValue {
  const interp = ReferenceInterpreter.fromModule(checked, options);
  return interp.invoke(checked.iface.moduleName, fnName, args);
}

export function runProgramFn(
  program: CheckedProgram,
  moduleName: string,
  fnName: string,
  args: readonly TautValue[],
  options: InterpreterOptions = {},
): OutcomeValue {
  const interp = new ReferenceInterpreter(program, options);
  return interp.invoke(moduleName, fnName, args);
}
