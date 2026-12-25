/**
 * Taut Phase 0A — Executable Reference Interpreter & `MathInt`/`MathDecimal` Spec Evaluator.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §3 & §4.2.
 *
 * Authoritative operational semantics for Taut v3.3's core pure subset:
 * - Consumes `CheckedModule` / `CheckedProgram` from `typecheck.ts` and the shared typed
 *   `DecisionTree` from `patterns.ts` (zero duplicated pattern-matching logic).
 * - Strict left-to-right CBV evaluation with immediate per-argument coercion before evaluating
 *   subsequent arguments, typed closure param/return coercion, and exact `numerics.ts`/`primitives.ts`.
 * - Nominal `domain` arithmetic (`D~` unnarrowed intermediates; nominal `lo..=hi` + `DomainDecl.invariants`
 *   at narrowing points), `struct` & `opaque` invariants checked at construction/update and validated
 *   iteratively with DAG memoization across nested containers & ADT/Error payloads.
 * - Guaranteed O(1)-stack self-tail-call loop across `if`/`match`/`?`/`|>`/`&&`/`||` AND inside
 *   contracts, with closure-safe frame allocation and explicit heap `ensures` stack discharge.
 * - Contract evaluator using unbounded `MathInt`/`MathDecimal(s)`, 32-bit wrapping `WrapInt32`,
 *   recursive nominal contract construction (`coerceToContractNominal`), path-sensitive guards,
 *   and incremental O(1)-amortized `Array.prefix_sum_by` caching inside `Array.fold` invariants.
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
  type DecisionBranch,
  type DecisionSwitch,
  type DecisionTree,
  type DomainTy,
  type OpaqueTy,
  type SwitchTest,
  type Ty,
  type VariantShape,
  typeEqualsStrict,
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
  readonly paramTypes: readonly Ty[] | null;
  readonly returnType: Ty | null;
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
// Internal Signals, Type Helpers, Caches & Environments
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

interface PrefixSumCacheEntry {
  readonly elements: readonly TautValue[];
  readonly prefixSums: TautValue[];
}

interface NarrowingObligationItem {
  readonly targetDomain: DomainTy;
  readonly path: string | undefined;
  readonly targetExprTy: Ty | undefined;
}

interface OpaqueObligationItem {
  readonly targetOpaque: OpaqueTy;
  readonly path: string | undefined;
  readonly targetExprTy: Ty | undefined;
}

interface LoadedModule {
  readonly checked: CheckedModule;
  readonly fnsByName: ReadonlyMap<string, FnDecl>;
  readonly letsByName: ReadonlyMap<string, LetDecl>;
  readonly narrowingsByExpr: ReadonlyMap<Expr, readonly NarrowingObligationItem[]>;
  readonly opaquesByExpr: ReadonlyMap<Expr, readonly OpaqueObligationItem[]>;
  readonly hasNarrowings: boolean;
  readonly hasOpaqueObligations: boolean;
  readonly importedByFullPath: ReadonlyMap<string, string>;
  readonly importedByLeaf: ReadonlyMap<string, string | null>;
  readonly topValues: Map<string, TautValue>;
  readonly topEvalState: Map<string, "visiting" | "done">;
}

interface EvalCtx {
  readonly mod: LoadedModule;
  readonly inContract: boolean;
  readonly selfFn: FnDecl | null;
  readonly tryDepth: number;
  readonly prefixCache: Map<string, PrefixSumCacheEntry> | null;
  readonly foldBaseEnv: RuntimeEnv | null;
}

function domainKey(moduleName: string, name: string): string {
  return `${moduleName}.${name}`;
}

// Perf #1: Numeric object-identity IDs for `Ty` graphs — eliminates O(2^n) recursive string keys!
let nextTyId = 1;
const tyIdMap = new WeakMap<Ty, number>();
function getTyId(ty: Ty): number {
  let id = tyIdMap.get(ty);
  if (id === undefined) {
    id = nextTyId++;
    tyIdMap.set(ty, id);
  }
  return id;
}

type PathStep =
  | { readonly kind: "TupleIndex"; readonly index: number }
  | { readonly kind: "Field"; readonly name: string }
  | { readonly kind: "ArrayElem" }
  | { readonly kind: "TypeArg"; readonly index: number };

const pathStepCache = new Map<string, readonly PathStep[]>();
function parseObligationPath(path: string): readonly PathStep[] {
  const cached = pathStepCache.get(path);
  if (cached !== undefined) return cached;
  const steps: PathStep[] = [];
  let i = 0;
  while (i < path.length) {
    if (path[i] === "[" && path[i + 1] === "]") {
      steps.push({ kind: "ArrayElem" });
      i += 2;
      continue;
    }
    if (path[i] === "<") {
      const close = path.indexOf(">", i + 1);
      if (close !== -1) {
        steps.push({ kind: "TypeArg", index: Number(path.slice(i + 1, close)) });
        i = close + 1;
        continue;
      }
    }
    if (path[i] === ".") {
      i += 1;
      let j = i;
      while (j < path.length && path[j] !== "." && path[j] !== "[" && path[j] !== "<") j++;
      const seg = path.slice(i, j);
      if (/^\d+$/.test(seg)) {
        steps.push({ kind: "TupleIndex", index: Number(seg) });
      } else if (seg.length > 0) {
        steps.push({ kind: "Field", name: seg });
      }
      i = j;
      continue;
    }
    i += 1;
  }
  pathStepCache.set(path, steps);
  return steps;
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

/** Checks whether an expression contains any `LambdaExpr` (used for capture-safe TCO frame reuse). */
const fnHasLambdaCache = new WeakMap<FnDecl, boolean>();

function exprContainsLambda(expr: Expr): boolean {
  const stack: Expr[] = [expr];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    switch (cur.kind) {
      case "LambdaExpr":
        return true;
      case "ParenExpr":
        stack.push(cur.inner);
        break;
      case "UnaryExpr":
        stack.push(cur.operand);
        break;
      case "BinaryExpr":
        stack.push(cur.left, cur.right);
        break;
      case "PipeExpr":
        stack.push(cur.left, cur.right);
        break;
      case "FieldExpr":
      case "TupleIndexExpr":
      case "AwaitExpr":
      case "TryPropagateExpr":
        stack.push(cur.target);
        break;
      case "IndexExpr":
        stack.push(cur.target, cur.index);
        break;
      case "FailExpr":
        stack.push(cur.error);
        break;
      case "TupleExpr":
      case "ArrayExpr":
        for (const el of cur.elements) stack.push(el);
        break;
      case "RecordLitExpr":
      case "StructLitExpr":
        if (cur.spread !== null) stack.push(cur.spread);
        for (const f of cur.fields) stack.push(f.value);
        break;
      case "BlockExpr":
        for (const st of cur.stmts) {
          stack.push(st.kind === "LetStmt" ? st.value : st.expr);
        }
        if (cur.tail !== null) stack.push(cur.tail);
        break;
      case "IfExpr":
        stack.push(cur.condition, cur.thenBranch);
        if (cur.elseBranch !== null) stack.push(cur.elseBranch);
        break;
      case "MatchExpr":
        stack.push(cur.scrutinee);
        for (const arm of cur.arms) stack.push(arm.body);
        break;
      case "TryExpr":
        stack.push(cur.body);
        for (const arm of cur.arms) stack.push(arm.body);
        break;
      case "ForExpr":
        stack.push(cur.iterable, cur.body);
        break;
      case "CallExpr":
        stack.push(cur.callee);
        for (const a of cur.args) {
          stack.push(a.kind === "FoldInvariantArg" ? a.body : a.value);
        }
        break;
      default:
        break;
    }
  }
  return false;
}

function fnBodyHasLambda(fnDecl: FnDecl): boolean {
  let cached = fnHasLambdaCache.get(fnDecl);
  if (cached === undefined) {
    cached = fnDecl.body !== null ? exprContainsLambda(fnDecl.body) : false;
    fnHasLambdaCache.set(fnDecl, cached);
  }
  return cached;
}

/** Checks if an expression references any variable name in `forbidden`. */
function exprReferencesAnyVar(expr: Expr, forbidden: ReadonlySet<string>): boolean {
  const stack: Expr[] = [expr];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    switch (cur.kind) {
      case "VarExpr":
        if (forbidden.has(cur.name)) return true;
        break;
      case "ParenExpr":
        stack.push(cur.inner);
        break;
      case "UnaryExpr":
        stack.push(cur.operand);
        break;
      case "BinaryExpr":
      case "PipeExpr":
        stack.push(cur.left, cur.right);
        break;
      case "FieldExpr":
      case "TupleIndexExpr":
      case "AwaitExpr":
      case "TryPropagateExpr":
        stack.push(cur.target);
        break;
      case "IndexExpr":
        stack.push(cur.target, cur.index);
        break;
      case "FailExpr":
        stack.push(cur.error);
        break;
      case "TupleExpr":
      case "ArrayExpr":
        for (const el of cur.elements) stack.push(el);
        break;
      case "RecordLitExpr":
      case "StructLitExpr":
        if (cur.spread !== null) stack.push(cur.spread);
        for (const f of cur.fields) stack.push(f.value);
        break;
      case "BlockExpr":
        for (const st of cur.stmts) stack.push(st.kind === "LetStmt" ? st.value : st.expr);
        if (cur.tail !== null) stack.push(cur.tail);
        break;
      case "IfExpr":
        stack.push(cur.condition, cur.thenBranch);
        if (cur.elseBranch !== null) stack.push(cur.elseBranch);
        break;
      case "MatchExpr":
        stack.push(cur.scrutinee);
        for (const arm of cur.arms) stack.push(arm.body);
        break;
      case "TryExpr":
        stack.push(cur.body);
        for (const arm of cur.arms) stack.push(arm.body);
        break;
      case "ForExpr":
        stack.push(cur.iterable, cur.body);
        break;
      case "CallExpr":
        stack.push(cur.callee);
        for (const a of cur.args) stack.push(a.kind === "FoldInvariantArg" ? a.body : a.value);
        break;
      case "LambdaExpr":
        stack.push(cur.body);
        break;
      default:
        break;
    }
  }
  return false;
}

// Stable identity IDs for arrays & lambda AST nodes for prefix_sum_by caching
let nextObjId = 1;
const objIdMap = new WeakMap<object, number>();
function getObjId(obj: object): number {
  let id = objIdMap.get(obj);
  if (id === undefined) {
    id = nextObjId++;
    objIdMap.set(obj, id);
  }
  return id;
}

// Memoized base closures for R3 non-stacking Fn coercion wrappers
const coercionBaseMap = new WeakMap<ClosureVal, ClosureVal>();

// Check whether a raw uninstantiated field/variant type references a generic TypeVar (R1 fallback safety)
function tyMentionsTypeVar(ty: Ty, varName: string): boolean {
  switch (ty.kind) {
    case "TypeVar":
      return ty.name === varName;
    case "Array":
      return tyMentionsTypeVar(ty.element, varName);
    case "Tuple":
      return ty.elements.some((e) => tyMentionsTypeVar(e, varName));
    case "Record":
      for (const v of ty.fields.values()) {
        if (tyMentionsTypeVar(v, varName)) return true;
      }
      return false;
    case "Struct":
    case "Adt":
    case "Opaque":
      return ty.args.some((a) => tyMentionsTypeVar(a, varName));
    case "Fn":
      return ty.params.some((p) => tyMentionsTypeVar(p, varName)) || tyMentionsTypeVar(ty.returnType, varName);
    case "Secret":
      return tyMentionsTypeVar(ty.inner, varName);
    default:
      return false;
  }
}

// Fast structural cache key for flat Array(T) types so Array.push inside Array.fold stays O(n) (R5)
function fastArrayElemCacheKey(elemTy: Ty): string | null {
  switch (elemTy.kind) {
    case "Domain":
      return elemTy.unnarrowed ? null : `D:${elemTy.moduleName}.${elemTy.name}`;
    case "Opaque":
      return elemTy.args.length === 0 ? `O:${elemTy.moduleName}.${elemTy.name}` : null;
    case "Struct":
      return elemTy.args.length === 0 ? `S:${elemTy.moduleName}.${elemTy.name}` : null;
    case "Int":
    case "Int32":
    case "WrapInt32":
    case "BigInt":
    case "Bool":
    case "Text":
    case "Unit":
    case "Float64":
    case "FiniteFloat":
      return elemTy.kind;
    case "Decimal53":
      return `D53:${elemTy.scale}`;
    case "DecimalBig":
      return `DB:${elemTy.scale}`;
    default:
      return null;
  }
}

// Memoized parsed decimal coefficients & wide-switch lookup maps for DecisionTree Switch nodes
const decimalSwitchCache = new WeakMap<SwitchTest, { readonly coeff: bigint; readonly scale: number }>();

type SwitchFastIndex =
  | { readonly kind: "Ctor" | "Int" | "String"; readonly map: ReadonlyMap<string, DecisionBranch> }
  | { readonly kind: "Decimal"; readonly scale: number; readonly bigMap: ReadonlyMap<bigint, DecisionBranch> };
const switchIndexCache = new WeakMap<DecisionSwitch, SwitchFastIndex | null>();

function getDecimalSwitchCoeff(test: Extract<SwitchTest, { kind: "Decimal" }>): { readonly coeff: bigint; readonly scale: number } {
  const scaled = (test as { readonly scaled?: bigint }).scaled;
  if (scaled !== undefined) {
    return { coeff: scaled, scale: test.scale };
  }
  let cached = decimalSwitchCache.get(test);
  if (cached === undefined) {
    const litStr = `${test.negative ? "-" : ""}${test.raw}`;
    cached = parseDecimalBigLiteral(litStr, test.scale);
    decimalSwitchCache.set(test, cached);
  }
  return cached;
}

function getSwitchFastIndex(node: DecisionSwitch): SwitchFastIndex | null {
  if (node.branches.length < 8) return null;
  const cached = switchIndexCache.get(node);
  if (cached !== undefined) return cached;

  const firstKind = node.branches[0]?.test.kind;
  if (firstKind !== "Ctor" && firstKind !== "Int" && firstKind !== "String" && firstKind !== "Decimal") {
    switchIndexCache.set(node, null);
    return null;
  }
  if (firstKind === "Decimal") {
    const firstScale = (node.branches[0]!.test as Extract<SwitchTest, { kind: "Decimal" }>).scale;
    const bigMap = new Map<bigint, DecisionBranch>();
    for (let i = 0; i < node.branches.length; i++) {
      const br = node.branches[i]!;
      if (br.test.kind !== "Decimal") {
        switchIndexCache.set(node, null);
        return null;
      }
      const parsed = getDecimalSwitchCoeff(br.test);
      if (parsed.scale !== firstScale) {
        switchIndexCache.set(node, null);
        return null;
      }
      if (!bigMap.has(parsed.coeff)) bigMap.set(parsed.coeff, br);
    }
    const idx: SwitchFastIndex = { kind: "Decimal", scale: firstScale, bigMap };
    switchIndexCache.set(node, idx);
    return idx;
  }
  const isWrapInt32 = node.scrutineeType.kind === "WrapInt32";
  const map = new Map<string, DecisionBranch>();
  for (let i = 0; i < node.branches.length; i++) {
    const br = node.branches[i]!;
    if (br.test.kind !== firstKind) {
      switchIndexCache.set(node, null);
      return null;
    }
    const key =
      br.test.kind === "Ctor"
        ? `${br.test.ownerModule}.${br.test.ownerName}.${br.test.variant}`
        : br.test.kind === "Int"
          ? (isWrapInt32 ? BigInt.asIntN(32, br.test.value) : br.test.value).toString()
          : br.test.value;
    if (!map.has(key)) map.set(key, br);
  }
  const idx: SwitchFastIndex = { kind: firstKind, map };
  switchIndexCache.set(node, idx);
  return idx;
}

// ============================================================================
// Reference Interpreter Engine
// ============================================================================

export class ReferenceInterpreter {
  private readonly modules = new Map<string, LoadedModule>();
  private readonly checkContracts: boolean;
  // Perf #3, #4, & R5: WeakMap caches over strictly immutable `TautValue`s for O(1) tail-loop & fold-push reuse!
  private readonly validatedExecCache = new WeakMap<TautValue, Set<number>>();
  private readonly validatedContractCache = new WeakMap<TautValue, Set<number>>();
  private readonly validatedArrayElemCache = new WeakMap<TautValue, Set<string>>();
  private readonly contractValCache = new WeakMap<TautValue, TautValue>();

  constructor(program: CheckedProgram, options: InterpreterOptions = {}) {
    this.checkContracts = options.checkContracts ?? true;

    for (const modName of program.order) {
      const checked = program.modules.get(modName)!;
      const loaded = this.buildLoadedModule(checked);
      this.modules.set(modName, loaded);
    }

    // Evaluate top-level `let` bindings in topological dependency order (supports forward refs!)
    for (const modName of program.order) {
      const loaded = this.modules.get(modName)!;
      for (const decl of loaded.checked.module.decls) {
        if (decl.kind === "LetDecl") {
          this.ensureTopValue(loaded, decl.name.name);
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

    // H3 / R1 / S1: retain ALL narrowings & opaque obligations (with optional full `targetExprTy`!)
    const narrowingsByExpr = new Map<Expr, NarrowingObligationItem[]>();
    for (const n of checked.narrowings) {
      const targetExprTy = (n as { readonly targetExprTy?: Ty }).targetExprTy;
      const item: NarrowingObligationItem = { targetDomain: n.targetDomain, path: n.path, targetExprTy };
      const existing = narrowingsByExpr.get(n.expr);
      if (existing === undefined) {
        narrowingsByExpr.set(n.expr, [item]);
      } else {
        existing.push(item);
      }
    }

    const opaquesByExpr = new Map<Expr, OpaqueObligationItem[]>();
    for (const o of checked.opaqueObligations) {
      const targetExprTy = (o as { readonly targetExprTy?: Ty }).targetExprTy;
      const item: OpaqueObligationItem = { targetOpaque: o.targetOpaque, path: o.path, targetExprTy };
      const existing = opaquesByExpr.get(o.expr);
      if (existing === undefined) {
        opaquesByExpr.set(o.expr, [item]);
      } else {
        existing.push(item);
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
      opaquesByExpr,
      hasNarrowings: narrowingsByExpr.size > 0,
      hasOpaqueObligations: opaquesByExpr.size > 0,
      importedByFullPath,
      importedByLeaf,
      topValues: new Map(),
      topEvalState: new Map(),
    };
  }

  /** Lazily evaluates a module's top-level `let` in topological dependency order (handles forward refs). */
  private ensureTopValue(mod: LoadedModule, name: string): TautValue | undefined {
    const existing = mod.topValues.get(name);
    if (existing !== undefined) return existing;

    const decl = mod.letsByName.get(name);
    if (decl === undefined) return undefined;

    const state = mod.topEvalState.get(name);
    if (state === "visiting") {
      throw new TautTrap("CyclicTopLevelValue", `Cyclic top-level value initialization for '${name}'`);
    }
    mod.topEvalState.set(name, "visiting");

    const topEnv = new RuntimeEnv(null);
    const ctx: EvalCtx = {
      mod,
      inContract: false,
      selfFn: null,
      tryDepth: 0,
      prefixCache: null,
      foldBaseEnv: null,
    };
    const val = this.evalExpr(ctx, decl.value, topEnv, false) as TautValue;
    const sig = mod.checked.iface.values.get(name);
    const coerced = sig ? this.coerceToType(mod, val, sig.type, false) : val;
    mod.topValues.set(name, coerced);
    mod.topEvalState.set(name, "done");
    return coerced;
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

    // Strict typed entry validation + recursive invariant/domain validation (iterative & DAG-memoized!)
    const valMemo = new Map<TautValue, Set<number>>();
    const validatedArgs = args.map((arg, i) => {
      const expectedTy = sig.params[i]!.type;
      this.validateValueInvariants(mod, arg, expectedTy, valMemo);
      return this.coerceToType(mod, arg, expectedTy, false);
    });

    try {
      const result = this.callUserFn(mod, fnDecl, validatedArgs, false, true);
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
    const v = this.ensureTopValue(mod, name);
    if (v === undefined) {
      throw new TautTrap("UnknownIdentifier", `Module '${moduleName}' has no top-level value '${name}'`);
    }
    return v;
  }

  // ==========================================================================
  // Function Call & Guaranteed O(1)-Stack Self-Tail-Call Loop (Exec + Contract)
  // ==========================================================================

  private callUserFn(
    mod: LoadedModule,
    fnDecl: FnDecl,
    initialArgs: readonly TautValue[],
    inContract: boolean,
    argsAlreadyCoerced = false,
  ): TautValue {
    if (fnDecl.body === null) {
      throw new TautTrap("UnimplementedFunction", `Function '${fnDecl.name.name}' has no body`);
    }
    const sig = mod.checked.fnSigs.get(fnDecl)!;
    const paramCount = fnDecl.params.length;
    const needsParamCoercion = sig.params.some((p) => tyMayNeedCoercion(p.type));
    const needsEnsures = !inContract && this.checkContracts && fnDecl.ensures.length > 0;
    // Check callee `requires` whenever checkContracts is enabled OR inside contract/invariant evaluation
    const needsRequires = (this.checkContracts || inContract) && fnDecl.requires.length > 0;
    const hasLambda = fnBodyHasLambda(fnDecl);

    const coerceArgs = (args: readonly TautValue[]): readonly TautValue[] => {
      if (!needsParamCoercion) return args;
      const out: TautValue[] = new Array(args.length);
      for (let i = 0; i < args.length; i++) {
        out[i] = inContract
          ? this.coerceToContractNominal(mod, args[i]!, sig.params[i]!.type)
          : this.coerceToType(mod, args[i]!, sig.params[i]!.type, false);
      }
      return out;
    };

    let currentArgs = argsAlreadyCoerced ? initialArgs : coerceArgs(initialArgs);

    // Explicit heap stack of pending logical `ensures` frames for TCO (B3.2)
    const pendingEnsures: Map<string, TautValue>[] | null = needsEnsures ? [] : null;

    // Hoist loop-invariant ctx; enable TCO in BOTH executable AND contract mode!
    const ctx: EvalCtx = {
      mod,
      inContract,
      selfFn: fnDecl,
      tryDepth: 0,
      prefixCache: null,
      foldBaseEnv: null,
    };

    // Only reuse RuntimeEnv when body has NO lambdas (B3.1 capture safety!)
    const reusableScope = hasLambda ? null : new RuntimeEnv(null);

    try {
      while (true) {
        const scope = reusableScope ?? new RuntimeEnv(null);
        for (let i = 0; i < paramCount; i++) {
          scope.set(fnDecl.params[i]!.name.name, currentArgs[i]!);
        }

        if (needsRequires) {
          this.checkRequires(mod, fnDecl, scope);
        }

        if (pendingEnsures !== null) {
          const snapshot = new Map<string, TautValue>();
          for (let i = 0; i < paramCount; i++) {
            snapshot.set(fnDecl.params[i]!.name.name, currentArgs[i]!);
          }
          pendingEnsures.push(snapshot);
        }

        const raw = this.evalExpr(ctx, fnDecl.body, scope, true);
        if (isSelfTailCall(raw)) {
          // Tail-call args were already evaluated & coerced left-to-right at the call site!
          currentArgs = raw.args;
          continue;
        }

        const result = inContract
          ? this.coerceToContractNominal(mod, raw, sig.returnType)
          : this.coerceToType(mod, raw, sig.returnType, false);

        if (pendingEnsures !== null) {
          const okOutcome = vVariant("Core", "Outcome", "Ok", { kind: "Tuple", args: [result] });
          for (let i = pendingEnsures.length - 1; i >= 0; i--) {
            this.checkEnsures(mod, fnDecl, pendingEnsures[i]!, okOutcome);
          }
        }

        return result;
      }
    } catch (err) {
      if (err instanceof TautFailSignal && pendingEnsures !== null) {
        const failOutcome = vVariant("Core", "Outcome", "Fail", {
          kind: "Tuple",
          args: [err.error],
        });
        for (let i = pendingEnsures.length - 1; i >= 0; i--) {
          this.checkEnsures(mod, fnDecl, pendingEnsures[i]!, failOutcome);
        }
      }
      throw err;
    }
  }

  private callClosure(
    closure: ClosureVal,
    args: readonly TautValue[],
    inContract: boolean,
    argsAlreadyCoerced = false,
  ): TautValue {
    if (closure.builtinFn !== undefined) {
      return closure.builtinFn(args, inContract);
    }
    const targetMod = this.modules.get(closure.moduleName)!;
    if (closure.fnDecl !== null) {
      return this.callUserFn(targetMod, closure.fnDecl, args, inContract, argsAlreadyCoerced);
    }
    // H5: when a closure capturing executable numeric values is invoked inside a contract,
    // promote its captured env chain to contract values (preserving Opaque & WrapInt32)!
    let parentEnv = closure.env;
    if (inContract && this.envNeedsContractPromotion(closure.env)) {
      const promotedEnv = new RuntimeEnv(null);
      this.copyScopeToContract(closure.env, promotedEnv);
      parentEnv = promotedEnv;
    }
    const child = new RuntimeEnv(parentEnv);
    for (let i = 0; i < closure.params.length; i++) {
      const pName = closure.params[i]!;
      let argVal = args[i]!;
      if (!argsAlreadyCoerced && closure.paramTypes !== null && closure.paramTypes[i] !== undefined) {
        argVal = inContract
          ? this.coerceToContractNominal(targetMod, argVal, closure.paramTypes[i]!)
          : this.coerceToType(targetMod, argVal, closure.paramTypes[i]!, false);
      }
      if (pName !== "_") {
        child.set(pName, argVal);
      }
    }
    const ctx: EvalCtx = {
      mod: targetMod,
      inContract,
      selfFn: null,
      tryDepth: 0,
      prefixCache: null,
      foldBaseEnv: null,
    };
    const raw = this.evalExpr(ctx, closure.body, child, false) as TautValue;
    if (closure.returnType !== null) {
      return inContract
        ? this.coerceToContractNominal(targetMod, raw, closure.returnType)
        : this.coerceToType(targetMod, raw, closure.returnType, false);
    }
    return raw;
  }

  private envNeedsContractPromotion(env: RuntimeEnv): boolean {
    let cur: RuntimeEnv | null = env;
    while (cur !== null) {
      for (const v of cur.bindings.values()) {
        if (this.needsContractValuePromotion(v)) return true;
      }
      cur = cur.parent;
    }
    return false;
  }

  private needsContractValuePromotion(v: TautValue): boolean {
    switch (v.kind) {
      case "Int":
      case "Int32":
      case "BigInt":
      case "Decimal53":
      case "DecimalBig":
      case "Domain":
      case "Opaque":
      case "Tuple":
      case "Array":
      case "Struct":
      case "Record":
      case "Variant":
        return true;
      default:
        return false;
    }
  }

  // ==========================================================================
  // Contract Checking (`requires`, `ensures`, `invariant`)
  // ==========================================================================

  private checkRequires(mod: LoadedModule, fnDecl: FnDecl, runtimeScope: RuntimeEnv): void {
    const contractEnv = new RuntimeEnv(null);
    const memo = new Map<TautValue, TautValue>();
    for (const [k, v] of runtimeScope.bindings) {
      contractEnv.set(k, this.toContractValue(v, memo));
    }
    const ctx: EvalCtx = {
      mod,
      inContract: true,
      selfFn: null,
      tryDepth: 0,
      prefixCache: null,
      foldBaseEnv: null,
    };
    for (let i = 0; i < fnDecl.requires.length; i++) {
      const reqExpr = fnDecl.requires[i]!;
      const res = this.evalExpr(ctx, reqExpr, contractEnv, false) as TautValue;
      const cond = res.kind === "Opaque" ? res.inner : res;
      if (cond.kind !== "Bool" || !cond.value) {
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
    const memo = new Map<TautValue, TautValue>();
    for (const [k, v] of outerParams) {
      contractEnv.set(k, this.toContractValue(v, memo));
    }
    contractEnv.set("outcome", this.toContractValue(outcomeVal, memo));
    const ctx: EvalCtx = {
      mod,
      inContract: true,
      selfFn: null,
      tryDepth: 0,
      prefixCache: null,
      foldBaseEnv: null,
    };
    for (let i = 0; i < fnDecl.ensures.length; i++) {
      const ensExpr = fnDecl.ensures[i]!;
      const res = this.evalExpr(ctx, ensExpr, contractEnv, false) as TautValue;
      const cond = res.kind === "Opaque" ? res.inner : res;
      if (cond.kind !== "Bool" || !cond.value) {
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
    const ctx: EvalCtx = {
      mod: ownerMod,
      inContract: true,
      selfFn: null,
      tryDepth: 0,
      prefixCache: null,
      foldBaseEnv: null,
    };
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
    const ctx: EvalCtx = {
      mod: ownerMod,
      inContract: true,
      selfFn: null,
      tryDepth: 0,
      prefixCache: null,
      foldBaseEnv: null,
    };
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
    const ctx: EvalCtx = {
      mod: ownerMod,
      inContract: true,
      selfFn: null,
      tryDepth: 0,
      prefixCache: null,
      foldBaseEnv: null,
    };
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

  // ==========================================================================
  // Iterative, DAG-Memoized Strict Entry Validation (P1: O(|V|) DAG & 20k List Safe)
  // ==========================================================================

  private validateValueInvariants(
    rootMod: LoadedModule,
    rootVal: TautValue,
    rootTy: Ty,
    visited: Map<TautValue, Set<number>> = new Map(),
  ): void {
    const stack: { readonly mod: LoadedModule; readonly val: TautValue; readonly ty: Ty }[] = [
      { mod: rootMod, val: rootVal, ty: rootTy },
    ];

    while (stack.length > 0) {
      const { mod, val, ty } = stack.pop()!;
      const tKey = getTyId(ty);
      let seenTys = visited.get(val);
      if (seenTys !== undefined) {
        if (seenTys.has(tKey)) continue;
        seenTys.add(tKey);
      } else {
        seenTys = new Set([tKey]);
        visited.set(val, seenTys);
      }

      switch (ty.kind) {
        case "TypeVar":
        case "Never":
          continue;
        case "Unit":
          if (val.kind !== "Unit") throw new TautTrap("TypeMismatch", `Expected Unit, got ${val.kind}`);
          continue;
        case "Bool":
          if (val.kind !== "Bool") throw new TautTrap("TypeMismatch", `Expected Bool, got ${val.kind}`);
          continue;
        case "Text":
          if (val.kind !== "Text") throw new TautTrap("TypeMismatch", `Expected Text, got ${val.kind}`);
          textAssertWellFormed(val.value);
          continue;
        case "Int":
          if (val.kind !== "Int") throw new TautTrap("TypeMismatch", `Expected Int, got ${val.kind}`);
          checkInt53(val.value);
          continue;
        case "Int32":
          if (val.kind !== "Int32") throw new TautTrap("TypeMismatch", `Expected Int32, got ${val.kind}`);
          checkInt32(val.value);
          continue;
        case "WrapInt32":
          if (val.kind !== "WrapInt32") throw new TautTrap("TypeMismatch", `Expected WrapInt32, got ${val.kind}`);
          continue;
        case "BigInt":
          if (val.kind !== "BigInt") throw new TautTrap("TypeMismatch", `Expected BigInt, got ${val.kind}`);
          continue;
        case "Float64":
          if (val.kind !== "Float64") throw new TautTrap("TypeMismatch", `Expected Float64, got ${val.kind}`);
          continue;
        case "FiniteFloat":
          if (val.kind !== "FiniteFloat") throw new TautTrap("TypeMismatch", `Expected FiniteFloat, got ${val.kind}`);
          finiteFloat(val.value);
          continue;
        case "Decimal53":
          if (val.kind !== "Decimal53") {
            throw new TautTrap("TypeMismatch", `Expected Decimal53(${ty.scale}), got ${val.kind}`);
          }
          if (val.scale !== ty.scale) {
            throw new TautTrap("ScaleMismatch", `Expected Decimal53(${ty.scale}), got scale ${val.scale}`);
          }
          checkDecimal53Coeff(val.coeff);
          continue;
        case "DecimalBig":
          if (val.kind !== "DecimalBig") {
            throw new TautTrap("TypeMismatch", `Expected DecimalBig(${ty.scale}), got ${val.kind}`);
          }
          if (val.scale !== ty.scale) {
            throw new TautTrap("ScaleMismatch", `Expected DecimalBig(${ty.scale}), got scale ${val.scale}`);
          }
          continue;
        case "RoundingMode":
          if (val.kind !== "Variant" || val.ownerName !== "RoundingMode") {
            throw new TautTrap("TypeMismatch", `Expected RoundingMode, got ${val.kind}`);
          }
          continue;
        case "Domain": {
          if (val.kind === "Domain") {
            if (val.moduleName !== ty.moduleName || val.name !== ty.name) {
              throw new TautTrap(
                "DomainMismatch",
                `Expected domain '${ty.moduleName}.${ty.name}', got '${val.moduleName}.${val.name}'`,
              );
            }
          }
          this.narrowToDomain(val, ty);
          continue;
        }
        case "Opaque": {
          const ownerMod = this.modules.get(ty.moduleName);
          const def = ownerMod?.checked.iface.opaques.get(ty.name);
          if (val.kind === "Opaque" && (val.moduleName !== ty.moduleName || val.name !== ty.name)) {
            throw new TautTrap(
              "TypeMismatch",
              `Expected opaque '${ty.moduleName}.${ty.name}', got '${val.moduleName}.${val.name}'`,
            );
          }
          if (ownerMod && def) {
            const inner = val.kind === "Opaque" ? val.inner : val;
            if (def.baseType !== null) {
              const subst = makeTypeSubst(def.typeParams, ty.args);
              stack.push({ mod: ownerMod, val: inner, ty: substituteTy(def.baseType, subst) });
            }
            this.checkOpaqueInvariants(ownerMod, def, inner);
          }
          continue;
        }
        case "Struct": {
          if (val.kind !== "Struct") {
            throw new TautTrap("TypeMismatch", `Expected struct ${ty.name}, got ${val.kind}`);
          }
          if (val.moduleName !== ty.moduleName || val.name !== ty.name) {
            throw new TautTrap(
              "TypeMismatch",
              `Expected struct '${ty.moduleName}.${ty.name}', got '${val.moduleName}.${val.name}'`,
            );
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
              stack.push({ mod: ownerMod, val: fVal, ty: substituteTy(fTy, subst) });
            }
            this.checkStructInvariants(ownerMod, def, val);
          }
          continue;
        }
        case "Adt":
        case "Error":
        case "ErrorSet": {
          if (val.kind !== "Variant") {
            throw new TautTrap("TypeMismatch", `Expected variant for ${ty.kind}, got ${val.kind}`);
          }
          if (ty.kind === "Adt" && (val.ownerModule !== ty.moduleName || val.ownerName !== ty.name)) {
            throw new TautTrap(
              "TypeMismatch",
              `Expected ADT '${ty.moduleName}.${ty.name}', got '${val.ownerModule}.${val.ownerName}'`,
            );
          }
          if (ty.kind === "Error" && (val.ownerModule !== ty.moduleName || val.ownerName !== ty.name)) {
            throw new TautTrap(
              "TypeMismatch",
              `Expected error '${ty.moduleName}.${ty.name}', got '${val.ownerModule}.${val.ownerName}'`,
            );
          }
          if (
            ty.kind === "ErrorSet" &&
            !ty.errors.some((e) => e.moduleName === val.ownerModule && e.name === val.ownerName)
          ) {
            throw new TautTrap(
              "TypeMismatch",
              `Error '${val.ownerModule}.${val.ownerName}' is not in ErrorSet`,
            );
          }
          const shape = this.lookupVariantShape(ty, val.ownerModule, val.ownerName, val.variant);
          if (shape === null) {
            throw new TautTrap(
              "UnknownConstructor",
              `Unknown variant '${val.variant}' on '${val.ownerModule}.${val.ownerName}'`,
            );
          }
          if (shape.kind === "Nullary") {
            if (val.payload.kind !== "Nullary") {
              throw new TautTrap("TypeMismatch", `Variant '${val.variant}' takes no payload`);
            }
          } else if (shape.kind === "Tuple") {
            if (val.payload.kind !== "Tuple" || val.payload.args.length !== shape.types.length) {
              throw new TautTrap(
                "TypeMismatch",
                `Variant '${val.variant}' expects ${shape.types.length} tuple arg(s)`,
              );
            }
            for (let i = shape.types.length - 1; i >= 0; i--) {
              stack.push({ mod, val: val.payload.args[i]!, ty: shape.types[i]! });
            }
          } else {
            if (val.payload.kind !== "Record") {
              throw new TautTrap("TypeMismatch", `Variant '${val.variant}' expects record payload`);
            }
            for (const [fName, fTy] of shape.fields) {
              const fv = val.payload.fields.get(fName);
              if (fv === undefined) {
                throw new TautTrap("MissingField", `Variant '${val.variant}' missing field '${fName}'`);
              }
              stack.push({ mod, val: fv, ty: fTy });
            }
          }
          continue;
        }
        case "Tuple": {
          if (val.kind !== "Tuple" || val.elements.length !== ty.elements.length) {
            throw new TautTrap("TypeMismatch", `Expected Tuple(${ty.elements.length}), got ${val.kind}`);
          }
          for (let i = ty.elements.length - 1; i >= 0; i--) {
            stack.push({ mod, val: val.elements[i]!, ty: ty.elements[i]! });
          }
          continue;
        }
        case "Array": {
          if (val.kind !== "Array") {
            throw new TautTrap("TypeMismatch", `Expected Array, got ${val.kind}`);
          }
          const els = val.elements;
          for (let i = els.length - 1; i >= 0; i--) {
            stack.push({ mod, val: els[i]!, ty: ty.element });
          }
          continue;
        }
        case "Record": {
          if (val.kind !== "Record") {
            throw new TautTrap("TypeMismatch", `Expected Record, got ${val.kind}`);
          }
          for (const [k, fTy] of ty.fields) {
            const fVal = val.fields.get(k);
            if (fVal === undefined) {
              throw new TautTrap("MissingField", `Record missing field '${k}'`);
            }
            stack.push({ mod, val: fVal, ty: fTy });
          }
          continue;
        }
        default:
          continue;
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

  // ==========================================================================
  // Iterative, DAG-Memoized Contract Promotion (`toContractValue`, B4 WrapInt32!)
  // ==========================================================================

  /**
   * Promotes any runtime value into contract form (`MathInt`, `MathDecimal(s)`,
   * preserving `WrapInt32` exact 32-bit wrapping bit-vector semantics per SPEC §3.2!).
   * Uses an explicit iterative work stack + DAG identity memoization (zero recursion).
   */
  private toContractValue(
    root: TautValue,
    memo: Map<TautValue, TautValue> = new Map(),
  ): TautValue {
    // Fast path for already-promoted & scalar values
    switch (root.kind) {
      case "MathInt":
      case "MathDecimal":
      case "WrapInt32":
      case "Bool":
      case "Text":
      case "Unit":
      case "Float64":
      case "FiniteFloat":
      case "Closure":
      case "ArrayBuilder":
        return root;
      case "Int":
      case "Int32":
        return { kind: "MathInt", value: MathInt.of(root.value) };
      case "BigInt":
        return { kind: "MathInt", value: MathInt.fromBigInt(root.value) };
      case "Decimal53":
        return { kind: "MathDecimal", value: MathDecimal.of(root.coeff, root.scale) };
      case "DecimalBig":
        return { kind: "MathDecimal", value: MathDecimal.of(root.coeff, root.scale) };
      case "Domain": {
        const domKey = domainKey(root.moduleName, root.name);
        switch (root.inner.kind) {
          case "Int":
          case "Int32":
            return { kind: "MathInt", value: MathInt.of(root.inner.value, domKey) };
          case "BigInt":
            return { kind: "MathInt", value: MathInt.fromBigInt(root.inner.value, domKey) };
          case "Decimal53":
            return {
              kind: "MathDecimal",
              value: MathDecimal.of(root.inner.coeff, root.inner.scale, domKey),
            };
          case "DecimalBig":
            return {
              kind: "MathDecimal",
              value: MathDecimal.of(root.inner.coeff, root.inner.scale, domKey),
            };
        }
      }
      default:
        break;
    }

    const cache = this.contractValCache;
    const already = memo.get(root) ?? cache.get(root);
    if (already !== undefined) return already;

    type WorkItem = { readonly val: TautValue; expanded: boolean };
    const stack: WorkItem[] = [{ val: root, expanded: false }];

    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const v = top.val;
      const hit = memo.get(v) ?? cache.get(v);
      if (hit !== undefined) {
        if (!memo.has(v)) memo.set(v, hit);
        stack.pop();
        continue;
      }

      // Leaf values
      if (
        v.kind === "MathInt" ||
        v.kind === "MathDecimal" ||
        v.kind === "WrapInt32" ||
        v.kind === "Bool" ||
        v.kind === "Text" ||
        v.kind === "Unit" ||
        v.kind === "Float64" ||
        v.kind === "FiniteFloat" ||
        v.kind === "Closure" ||
        v.kind === "ArrayBuilder"
      ) {
        memo.set(v, v);
        stack.pop();
        continue;
      }
      if (v.kind === "Int" || v.kind === "Int32") {
        memo.set(v, { kind: "MathInt", value: MathInt.of(v.value) });
        stack.pop();
        continue;
      }
      if (v.kind === "BigInt") {
        memo.set(v, { kind: "MathInt", value: MathInt.fromBigInt(v.value) });
        stack.pop();
        continue;
      }
      if (v.kind === "Decimal53" || v.kind === "DecimalBig") {
        memo.set(v, { kind: "MathDecimal", value: MathDecimal.of(v.coeff, v.scale) });
        stack.pop();
        continue;
      }
      if (v.kind === "Domain") {
        const dk = domainKey(v.moduleName, v.name);
        const promoted: TautValue =
          v.inner.kind === "Int" || v.inner.kind === "Int32"
            ? { kind: "MathInt", value: MathInt.of(v.inner.value, dk) }
            : v.inner.kind === "BigInt"
              ? { kind: "MathInt", value: MathInt.fromBigInt(v.inner.value, dk) }
              : { kind: "MathDecimal", value: MathDecimal.of(v.inner.coeff, v.inner.scale, dk) };
        memo.set(v, promoted);
        stack.pop();
        continue;
      }

      if (!top.expanded) {
        top.expanded = true;
        if (v.kind === "Opaque") {
          if (!memo.has(v.inner)) stack.push({ val: v.inner, expanded: false });
        } else if (v.kind === "Tuple" || v.kind === "Array") {
          for (let i = v.elements.length - 1; i >= 0; i--) {
            const el = v.elements[i]!;
            if (!memo.has(el)) stack.push({ val: el, expanded: false });
          }
        } else if (v.kind === "Struct" || v.kind === "Record") {
          for (const fv of v.fields.values()) {
            if (!memo.has(fv)) stack.push({ val: fv, expanded: false });
          }
        } else if (v.kind === "Variant") {
          if (v.payload.kind === "Tuple") {
            for (let i = v.payload.args.length - 1; i >= 0; i--) {
              const a = v.payload.args[i]!;
              if (!memo.has(a)) stack.push({ val: a, expanded: false });
            }
          } else if (v.payload.kind === "Record") {
            for (const fv of v.payload.fields.values()) {
              if (!memo.has(fv)) stack.push({ val: fv, expanded: false });
            }
          }
        }
        continue;
      }

      stack.pop();
      if (v.kind === "Opaque") {
        const inner = memo.get(v.inner)!;
        const out: TautValue = inner === v.inner ? v : { kind: "Opaque", moduleName: v.moduleName, name: v.name, inner };
        memo.set(v, out);
        cache.set(v, out);
      } else if (v.kind === "Tuple") {
        let changed = false;
        const els: TautValue[] = new Array(v.elements.length);
        for (let i = 0; i < v.elements.length; i++) {
          const orig = v.elements[i]!;
          const p = memo.get(orig)!;
          if (p !== orig) changed = true;
          els[i] = p;
        }
        const out: TautValue = changed ? { kind: "Tuple", elements: els } : v;
        memo.set(v, out);
        cache.set(v, out);
      } else if (v.kind === "Array") {
        let changed = false;
        const els: TautValue[] = new Array(v.elements.length);
        for (let i = 0; i < v.elements.length; i++) {
          const orig = v.elements[i]!;
          const p = memo.get(orig)!;
          if (p !== orig) changed = true;
          els[i] = p;
        }
        const out: TautValue = changed ? { kind: "Array", elements: els } : v;
        memo.set(v, out);
        cache.set(v, out);
      } else if (v.kind === "Struct") {
        let changed = false;
        const fields = new Map<string, TautValue>();
        for (const [k, orig] of v.fields) {
          const p = memo.get(orig)!;
          if (p !== orig) changed = true;
          fields.set(k, p);
        }
        const out: TautValue = changed ? { kind: "Struct", moduleName: v.moduleName, name: v.name, fields } : v;
        memo.set(v, out);
        cache.set(v, out);
      } else if (v.kind === "Record") {
        let changed = false;
        const fields = new Map<string, TautValue>();
        for (const [k, orig] of v.fields) {
          const p = memo.get(orig)!;
          if (p !== orig) changed = true;
          fields.set(k, p);
        }
        const out: TautValue = changed ? { kind: "Record", fields } : v;
        memo.set(v, out);
        cache.set(v, out);
      } else if (v.kind === "Variant") {
        if (v.payload.kind === "Nullary") {
          memo.set(v, v);
          cache.set(v, v);
        } else if (v.payload.kind === "Tuple") {
          let changed = false;
          const args: TautValue[] = new Array(v.payload.args.length);
          for (let i = 0; i < v.payload.args.length; i++) {
            const orig = v.payload.args[i]!;
            const p = memo.get(orig)!;
            if (p !== orig) changed = true;
            args[i] = p;
          }
          const out: TautValue = changed ? { ...v, payload: { kind: "Tuple", args } } : v;
          memo.set(v, out);
          cache.set(v, out);
        } else {
          let changed = false;
          const fields = new Map<string, TautValue>();
          for (const [k, orig] of v.payload.fields) {
            const p = memo.get(orig)!;
            if (p !== orig) changed = true;
            fields.set(k, p);
          }
          const out: TautValue = changed ? { ...v, payload: { kind: "Record", fields } } : v;
          memo.set(v, out);
          cache.set(v, out);
        }
      }
    }

    const finalVal = memo.get(root)!;
    cache.set(root, finalVal);
    return finalVal;
  }

  // ==========================================================================
  // Expression Evaluation (Strict Left-to-Right CBV)
  // ==========================================================================

  private applyExprObligations(ctx: EvalCtx, expr: Expr, val: TautValue): TautValue {
    if (ctx.inContract) return val;
    let cur = val;
    let coercedTargetIds: Set<number> | null = null;
    const applyRootTarget = (targetTy: Ty): void => {
      const tid = getTyId(targetTy);
      if (coercedTargetIds !== null && coercedTargetIds.has(tid)) return;
      if (coercedTargetIds === null) coercedTargetIds = new Set<number>();
      coercedTargetIds.add(tid);
      cur = this.coerceIterative(ctx.mod, cur, targetTy, false);
    };

    if (ctx.mod.hasNarrowings) {
      const obligations = ctx.mod.narrowingsByExpr.get(expr);
      if (obligations !== undefined) {
        let exprTy: Ty | undefined;
        for (let i = 0; i < obligations.length; i++) {
          const ob = obligations[i]!;
          // R1 & S1: prefer full root `targetExprTy` via `coerceIterative` (eliminates fragile string-path guessing!)
          if (ob.targetExprTy !== undefined) {
            applyRootTarget(ob.targetExprTy);
          } else if (ob.path === undefined) {
            if (isScalarNumericVal(cur)) cur = this.narrowToDomain(cur, ob.targetDomain);
          } else {
            if (exprTy === undefined) exprTy = ctx.mod.checked.exprTypes.get(expr);
            cur = this.applyPathDomainObligation(cur, exprTy, parseObligationPath(ob.path), 0, ob.targetDomain);
          }
        }
      }
    }
    if (ctx.mod.hasOpaqueObligations) {
      const opObs = ctx.mod.opaquesByExpr.get(expr);
      if (opObs !== undefined) {
        let exprTy: Ty | undefined;
        for (let i = 0; i < opObs.length; i++) {
          const ob = opObs[i]!;
          if (ob.targetExprTy !== undefined) {
            applyRootTarget(ob.targetExprTy);
          } else if (ob.path !== undefined) {
            if (exprTy === undefined) exprTy = ctx.mod.checked.exprTypes.get(expr);
            cur = this.applyPathOpaqueObligation(ctx.mod, cur, exprTy, parseObligationPath(ob.path), 0, ob.targetOpaque);
          }
        }
      }
    }
    return cur;
  }

  private applyPathDomainObligation(
    val: TautValue,
    valTy: Ty | undefined,
    steps: readonly PathStep[],
    idx: number,
    targetDomain: DomainTy,
  ): TautValue {
    if (isScalarNumericVal(val)) {
      return this.narrowToDomain(val, targetDomain);
    }
    if (idx >= steps.length) {
      // Descend through ADT payloads when landing directly on a closed sum
      if (val.kind === "Variant" && valTy !== undefined) {
        const shape = this.lookupVariantShape(valTy, val.ownerModule, val.ownerName, val.variant);
        if (shape?.kind === "Tuple" && val.payload.kind === "Tuple") {
          for (let i = 0; i < val.payload.args.length; i++) {
            this.applyPathDomainObligation(val.payload.args[i]!, shape.types[i], steps, idx, targetDomain);
          }
        } else if (shape?.kind === "Record" && val.payload.kind === "Record") {
          for (const [k, fv] of val.payload.fields) {
            this.applyPathDomainObligation(fv, shape.fields.get(k), steps, idx, targetDomain);
          }
        }
      }
      return val;
    }
    const step = steps[idx]!;
    if (step.kind === "TupleIndex" && val.kind === "Tuple") {
      const elTy = valTy?.kind === "Tuple" ? valTy.elements[step.index] : undefined;
      const el = val.elements[step.index];
      if (el !== undefined) this.applyPathDomainObligation(el, elTy, steps, idx + 1, targetDomain);
      return val;
    }
    if (step.kind === "Field" && (val.kind === "Struct" || val.kind === "Record")) {
      const fv = val.fields.get(step.name);
      let fTy: Ty | undefined;
      if (valTy?.kind === "Record") fTy = valTy.fields.get(step.name);
      else if (valTy?.kind === "Struct") {
        const def = this.modules.get(valTy.moduleName)?.checked.iface.structs.get(valTy.name);
        const raw = def?.fields.get(step.name);
        if (def && raw) fTy = substituteTy(raw, makeTypeSubst(def.typeParams, valTy.args));
      }
      if (fv !== undefined) this.applyPathDomainObligation(fv, fTy, steps, idx + 1, targetDomain);
      return val;
    }
    if (step.kind === "ArrayElem" && val.kind === "Array") {
      const elemTy = valTy?.kind === "Array" ? valTy.element : undefined;
      for (let i = 0; i < val.elements.length; i++) {
        this.applyPathDomainObligation(val.elements[i]!, elemTy, steps, idx + 1, targetDomain);
      }
      return val;
    }
    if (step.kind === "TypeArg" && valTy !== undefined) {
      // R1 fallback safety: only descend into fields/payload slots whose raw uninstantiated type mentions `def.typeParams[step.index]`!
      if (val.kind === "Variant" && (valTy.kind === "Adt" || valTy.kind === "Error" || valTy.kind === "ErrorSet")) {
        if (valTy.kind === "Adt") {
          const def = this.modules.get(valTy.moduleName)?.checked.iface.adts.get(valTy.name);
          const paramName = def?.typeParams[step.index];
          const rawShape = def?.variants.get(val.variant);
          if (def && paramName !== undefined && rawShape !== undefined) {
            const subst = makeTypeSubst(def.typeParams, valTy.args);
            if (rawShape.kind === "Tuple" && val.payload.kind === "Tuple") {
              for (let i = 0; i < rawShape.types.length && i < val.payload.args.length; i++) {
                const rawEl = rawShape.types[i]!;
                if (tyMentionsTypeVar(rawEl, paramName)) {
                  this.applyPathDomainObligation(val.payload.args[i]!, substituteTy(rawEl, subst), steps, idx + 1, targetDomain);
                }
              }
            } else if (rawShape.kind === "Record" && val.payload.kind === "Record") {
              for (const [k, rawF] of rawShape.fields) {
                const fv = val.payload.fields.get(k);
                if (fv !== undefined && tyMentionsTypeVar(rawF, paramName)) {
                  this.applyPathDomainObligation(fv, substituteTy(rawF, subst), steps, idx + 1, targetDomain);
                }
              }
            }
          }
        }
      } else if (val.kind === "Struct" && valTy.kind === "Struct") {
        const def = this.modules.get(valTy.moduleName)?.checked.iface.structs.get(valTy.name);
        const paramName = def?.typeParams[step.index];
        if (def && paramName !== undefined) {
          const subst = makeTypeSubst(def.typeParams, valTy.args);
          for (const [k, fv] of val.fields) {
            const raw = def.fields.get(k);
            if (raw && tyMentionsTypeVar(raw, paramName)) {
              this.applyPathDomainObligation(fv, substituteTy(raw, subst), steps, idx + 1, targetDomain);
            }
          }
        }
      }
      return val;
    }
    return val;
  }

  private applyPathOpaqueObligation(
    mod: LoadedModule,
    val: TautValue,
    valTy: Ty | undefined,
    steps: readonly PathStep[],
    idx: number,
    targetOpaque: OpaqueTy,
  ): TautValue {
    if (idx >= steps.length) {
      if (val.kind === "Opaque" && val.moduleName === targetOpaque.moduleName && val.name === targetOpaque.name) {
        return val;
      }
      const ownerMod = this.modules.get(targetOpaque.moduleName);
      const def = ownerMod?.checked.iface.opaques.get(targetOpaque.name);
      if (ownerMod && def) {
        this.checkOpaqueInvariants(ownerMod, def, val.kind === "Opaque" ? val.inner : val);
      }
      return val;
    }
    const step = steps[idx]!;
    if (step.kind === "TupleIndex" && val.kind === "Tuple") {
      const elTy = valTy?.kind === "Tuple" ? valTy.elements[step.index] : undefined;
      const el = val.elements[step.index];
      if (el !== undefined) this.applyPathOpaqueObligation(mod, el, elTy, steps, idx + 1, targetOpaque);
    } else if (step.kind === "Field" && (val.kind === "Struct" || val.kind === "Record")) {
      const fv = val.fields.get(step.name);
      if (fv !== undefined) this.applyPathOpaqueObligation(mod, fv, undefined, steps, idx + 1, targetOpaque);
    } else if (step.kind === "ArrayElem" && val.kind === "Array") {
      const elemTy = valTy?.kind === "Array" ? valTy.element : undefined;
      for (let i = 0; i < val.elements.length; i++) {
        this.applyPathOpaqueObligation(mod, val.elements[i]!, elemTy, steps, idx + 1, targetOpaque);
      }
    }
    return val;
  }

  private evalExpr(
    ctx: EvalCtx,
    expr: Expr,
    env: RuntimeEnv,
    inTailPosition: boolean,
  ): TautValue | SelfTailCallSignal {
    const val = this.evalExprCore(ctx, expr, env, inTailPosition);
    if (isSelfTailCall(val)) return val;
    if (!ctx.inContract && (ctx.mod.hasNarrowings || ctx.mod.hasOpaqueObligations)) {
      return this.applyExprObligations(ctx, expr, val);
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
        const top = this.ensureTopValue(ctx.mod, expr.name);
        if (top !== undefined) return ctx.inContract ? this.toContractValue(top) : top;
        const fnDecl = ctx.mod.fnsByName.get(expr.name);
        if (fnDecl !== undefined && fnDecl.body !== null) {
          const sig = ctx.mod.checked.fnSigs.get(fnDecl);
          return {
            kind: "Closure",
            moduleName: ctx.mod.checked.iface.moduleName,
            fnDecl,
            lambdaExpr: null,
            params: fnDecl.params.map((p) => p.name.name),
            paramTypes: sig ? sig.params.map((p) => p.type) : null,
            returnType: sig ? sig.returnType : null,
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
        const tupTy = ctx.mod.checked.exprTypes.get(expr);
        const elemTys = tupTy?.kind === "Tuple" ? tupTy.elements : null;
        const elements: TautValue[] = [];
        for (let i = 0; i < expr.elements.length; i++) {
          const rawEl = this.evalExpr(ctx, expr.elements[i]!, env, false) as TautValue;
          const et = elemTys?.[i];
          elements.push(
            et !== undefined
              ? ctx.inContract
                ? this.coerceToContractNominal(ctx.mod, rawEl, et)
                : this.coerceToType(ctx.mod, rawEl, et, false)
              : rawEl,
          );
        }
        return { kind: "Tuple", elements };
      }

      case "ArrayExpr": {
        const arrTy = ctx.mod.checked.exprTypes.get(expr);
        const elemTy = arrTy?.kind === "Array" ? arrTy.element : null;
        const elements: TautValue[] = [];
        for (let i = 0; i < expr.elements.length; i++) {
          const rawEl = this.evalExpr(ctx, expr.elements[i]!, env, false) as TautValue;
          elements.push(
            elemTy !== null
              ? ctx.inContract
                ? this.coerceToContractNominal(ctx.mod, rawEl, elemTy)
                : this.coerceToType(ctx.mod, rawEl, elemTy, false)
              : rawEl,
          );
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
        return this.evalBinary(ctx, expr, env, inTailPosition);

      case "PipeExpr":
        return this.evalPipe(ctx, expr, env, inTailPosition);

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

      case "LambdaExpr": {
        const fnTy = ctx.mod.checked.exprTypes.get(expr);
        return {
          kind: "Closure",
          moduleName: ctx.mod.checked.iface.moduleName,
          fnDecl: null,
          lambdaExpr: expr,
          params: expr.params.map((p) => p.name.name),
          paramTypes: fnTy?.kind === "Fn" ? fnTy.params : null,
          returnType: fnTy?.kind === "Fn" ? fnTy.returnType : null,
          body: expr.body,
          env,
        };
      }

      case "AwaitExpr":
        throw new TautTrap("AsyncNotSupportedInPhase0A", "`.await` requires Phase 3 Async runtime");
    }
  }

  // ==========================================================================
  // Literals & Paths (Fast 53-bit Number Path + Exact WrapInt32 in Contracts)
  // ==========================================================================

  private evalIntLit(ctx: EvalCtx, digits: string, ty: Ty | undefined): TautValue {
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
    // B4: WrapInt32 keeps 32-bit wrapping bit-vector semantics even in contract mode!
    if (ty?.kind === "WrapInt32") {
      return vWrapInt32(Number(BigInt.asIntN(32, big)));
    }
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

    // Support `Array.MAX_LEN`, `Int.MIN/MAX`, `Int32.MIN/MAX` if parsed as PathExpr
    if (segNodes.length >= 2) {
      const modPrefix = segNodes.slice(0, -1).map((s) => s.name);
      const stdName = this.resolveStdlibModuleName(ctx.mod, modPrefix);
      if (stdName === "Core.Array" && leaf === "MAX_LEN") {
        return ctx.inContract ? { kind: "MathInt", value: MathInt.of(ARRAY_MAX_LEN) } : vInt(ARRAY_MAX_LEN);
      }
      if (stdName === "Core.Int" && leaf === "MIN") {
        return ctx.inContract ? { kind: "MathInt", value: MathInt.of(MIN_SAFE_INT) } : vInt(MIN_SAFE_INT);
      }
      if (stdName === "Core.Int" && leaf === "MAX") {
        return ctx.inContract ? { kind: "MathInt", value: MathInt.of(MAX_SAFE_INT) } : vInt(MAX_SAFE_INT);
      }
      if (stdName === "Core.Int32" && leaf === "MIN") {
        return ctx.inContract ? { kind: "MathInt", value: MathInt.of(MIN_INT32) } : vInt32(MIN_INT32);
      }
      if (stdName === "Core.Int32" && leaf === "MAX") {
        return ctx.inContract ? { kind: "MathInt", value: MathInt.of(MAX_INT32) } : vInt32(MAX_INT32);
      }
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

    // Record-payload ADT or Error variant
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
          fTy !== undefined
            ? ctx.inContract
              ? this.coerceToContractNominal(ctx.mod, rawVal, fTy)
              : this.coerceToType(ctx.mod, rawVal, fTy, false)
            : rawVal,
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

    // Evaluate & immediately coerce field initializers left-to-right (B2 + B5!)
    for (const f of expr.fields) {
      const val = this.evalExpr(ctx, f.value, env, false) as TautValue;
      const rawFieldTy = structDef.fields.get(f.name.name);
      if (rawFieldTy !== undefined) {
        const fieldTy = substituteTy(rawFieldTy, subst);
        fields.set(
          f.name.name,
          ctx.inContract
            ? this.coerceToContractNominal(ownerMod, val, fieldTy)
            : this.coerceToType(ownerMod, val, fieldTy, false),
        );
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

    // Enforce nominal struct invariants on EVERY construction / update (exec AND contract!)
    this.checkStructInvariants(ownerMod, structDef, structVal);
    return structVal;
  }

  private evalBlock(
    ctx: EvalCtx,
    block: BlockExpr,
    parentEnv: RuntimeEnv,
    inTailPosition: boolean,
  ): TautValue | SelfTailCallSignal {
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
        // H2: prefer typechecker's resolved `letTypes` (handles FnType/RoundingMode/generics cleanly)
        const letTypes = (ctx.mod.checked as { readonly letTypes?: ReadonlyMap<typeof stmt, Ty> }).letTypes;
        const targetTy =
          letTypes?.get(stmt) ??
          (stmt.type !== null ? this.resolveTypeExprRuntime(ctx.mod, stmt.type) : null);
        if (targetTy !== null && (stmt.type !== null || !ctx.inContract)) {
          finalVal = ctx.inContract
            ? this.coerceToContractNominal(ctx.mod, finalVal, targetTy)
            : this.coerceToType(ctx.mod, finalVal, targetTy, false);
        } else if (!ctx.inContract) {
          const valTy = ctx.mod.checked.exprTypes.get(stmt.value);
          if (valTy !== undefined && tyMayNeedCoercion(valTy)) {
            finalVal = this.coerceToType(ctx.mod, finalVal, valTy, false);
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
      case "FnType": {
        const params: Ty[] = [];
        for (const p of texpr.params) {
          const pt = this.resolveTypeExprRuntime(mod, p);
          if (pt === null) return null;
          params.push(pt);
        }
        const ret = this.resolveTypeExprRuntime(mod, texpr.returnType);
        if (ret === null) return null;
        return { kind: "Fn", params, returnType: ret, fails: [], uses: [] };
      }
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
            case "RoundingMode":
              return { kind: "RoundingMode" };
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
    const rawCond = this.evalExpr(ctx, expr.condition, env, false) as TautValue;
    const cond = rawCond.kind === "Opaque" ? rawCond.inner : rawCond;
    if (cond.kind !== "Bool") {
      throw new TautTrap("TypeMismatch", `if condition must be Bool, got ${cond.kind}`);
    }
    if (expr.elseBranch === null) {
      // Major #7: guard-form `if` without `else` ALWAYS evaluates to Unit `()` (never leaks branch value!)
      if (cond.value) {
        this.evalExpr(ctx, expr.thenBranch, env, false);
      }
      return V_UNIT;
    }
    if (cond.value) {
      return this.evalExpr(ctx, expr.thenBranch, env, inTailPosition);
    }
    return this.evalExpr(ctx, expr.elseBranch, env, inTailPosition);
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
  // Shared Typed DecisionTree Execution (P2: Pre-extracted Scrutinee + Fast Map)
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

      const val = this.evalAccessPath(scrutinee, node.path);
      const unwrapped = val.kind === "Opaque" ? val.inner : val;
      let next: DecisionTree | null = null;

      // Fast O(1) map dispatch for wide switches (>= 8 branches)
      const fast = getSwitchFastIndex(node);
      if (fast !== null) {
        if (fast.kind === "Decimal") {
          const d = this.tryExtractDecimalBigInt(unwrapped);
          if (d !== null && d.scale === fast.scale) {
            const hit = fast.bigMap.get(d.coeff);
            if (hit !== undefined) next = hit.subtree;
          }
        } else {
          let lookupKey: string | null = null;
          if (fast.kind === "Ctor" && unwrapped.kind === "Variant") {
            lookupKey = `${unwrapped.ownerModule}.${unwrapped.ownerName}.${unwrapped.variant}`;
          } else if (fast.kind === "String" && unwrapped.kind === "Text") {
            lookupKey = unwrapped.value;
          } else if (fast.kind === "Int") {
            const n = this.tryExtractBigInt(unwrapped);
            if (n !== null) lookupKey = n.toString();
          }
          if (lookupKey !== null) {
            const hit = fast.map.get(lookupKey);
            if (hit !== undefined) next = hit.subtree;
          }
        }
      } else {
        // Extract scrutinee representation ONCE per switch node (P2)
        const intVal = this.tryExtractBigInt(unwrapped);
        const isWrap32 = unwrapped.kind === "WrapInt32";
        const decVal = intVal === null ? this.tryExtractDecimalBigInt(unwrapped) : null;
        const branches = node.branches;
        for (let i = 0; i < branches.length; i++) {
          const branch = branches[i]!;
          if (this.matchesSwitchTestPreextracted(unwrapped, intVal, isWrap32, decVal, branch.test)) {
            next = branch.subtree;
            break;
          }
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

  private matchesSwitchTestPreextracted(
    val: TautValue,
    intVal: bigint | null,
    isWrap32: boolean,
    decVal: { readonly coeff: bigint; readonly scale: number } | null,
    test: SwitchTest,
  ): boolean {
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
      case "Int":
        if (intVal === null) return false;
        return isWrap32 ? intVal === BigInt.asIntN(32, test.value) : intVal === test.value;
      case "Decimal": {
        if (decVal === null) return false;
        let cached = decimalSwitchCache.get(test);
        if (cached === undefined) {
          const litStr = `${test.negative ? "-" : ""}${test.raw}`;
          cached = parseDecimalBigLiteral(litStr, test.scale);
          decimalSwitchCache.set(test, cached);
        }
        return decVal.scale === cached.scale && decVal.coeff === cached.coeff;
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
  // Unary & Binary Operators (Short-Circuit Tail-Call Support on && / ||)
  // ==========================================================================

  private evalUnary(ctx: EvalCtx, expr: UnaryExpr, env: RuntimeEnv): TautValue {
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
    const unwrapped = v.kind === "Opaque" ? v.inner : v;
    if (expr.op === "!") {
      if (unwrapped.kind !== "Bool") throw new TautTrap("TypeMismatch", `! requires Bool, got ${unwrapped.kind}`);
      return unwrapped.value ? V_FALSE : V_TRUE;
    }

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

  private evalBinary(
    ctx: EvalCtx,
    expr: BinaryExpr,
    env: RuntimeEnv,
    inTailPosition: boolean,
  ): TautValue | SelfTailCallSignal {
    // Perf #2: iteratively flatten left-recursive binary spines (`+`, `-`, `*`, `++`, `&&`, `||`, etc.)
    // so 3,000+ chained operators run in O(1) JS stack depth with exact left-to-right CBV order!
    if (expr.op === "&&" || expr.op === "||") {
      const op = expr.op;
      const spine: BinaryExpr[] = [];
      let cur: Expr = expr;
      while (cur.kind === "BinaryExpr" && cur.op === op) {
        spine.push(cur);
        cur = cur.left;
      }
      const rawFirst = this.evalExpr(ctx, cur, env, false) as TautValue;
      const first = rawFirst.kind === "Opaque" ? rawFirst.inner : rawFirst;
      if (first.kind !== "Bool") throw new TautTrap("TypeMismatch", `${op} requires Bool, got ${first.kind}`);
      if (op === "&&" && !first.value) return V_FALSE;
      if (op === "||" && first.value) return V_TRUE;
      for (let i = spine.length - 1; i >= 0; i--) {
        const node = spine[i]!;
        const isLast = i === 0;
        const rhs = this.evalExpr(ctx, node.right, env, isLast && inTailPosition);
        if (isSelfTailCall(rhs)) return rhs;
        const unrRhs = rhs.kind === "Opaque" ? rhs.inner : rhs;
        if (unrRhs.kind !== "Bool") throw new TautTrap("TypeMismatch", `${op} requires Bool, got ${unrRhs.kind}`);
        if (isLast) return unrRhs;
        if (op === "&&" && !unrRhs.value) return V_FALSE;
        if (op === "||" && unrRhs.value) return V_TRUE;
      }
      return first;
    }

    if (
      expr.left.kind === "BinaryExpr" &&
      (expr.op === "+" || expr.op === "-" || expr.op === "*" || expr.op === "/" || expr.op === "%" || expr.op === "++")
    ) {
      const spine: BinaryExpr[] = [];
      let cur: Expr = expr;
      while (
        cur.kind === "BinaryExpr" &&
        (cur.op === "+" || cur.op === "-" || cur.op === "*" || cur.op === "/" || cur.op === "%" || cur.op === "++")
      ) {
        spine.push(cur);
        cur = cur.left;
      }
      let acc = this.evalExpr(ctx, cur, env, false) as TautValue;
      for (let i = spine.length - 1; i >= 0; i--) {
        const node = spine[i]!;
        const rhs = this.evalExpr(ctx, node.right, env, false) as TautValue;
        if (node.op === "++") {
          const a = acc.kind === "Opaque" ? acc.inner : acc;
          const b = rhs.kind === "Opaque" ? rhs.inner : rhs;
          if (a.kind !== "Text" || b.kind !== "Text") {
            throw new TautTrap("TypeMismatch", `++ requires Text operands`);
          }
          acc = vText(textConcat(a.value, b.value));
        } else {
          acc = this.evalArithmetic(node.op as "+" | "-" | "*" | "/" | "%", acc, rhs);
        }
        if (i > 0 && !ctx.inContract && (ctx.mod.hasNarrowings || ctx.mod.hasOpaqueObligations)) {
          acc = this.applyExprObligations(ctx, node, acc);
        }
      }
      return acc;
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
  // Equality & Ordering (P2: Avoid Redundant Re-Promotion; Iterative Equal)
  // ==========================================================================

  valuesEqual(lhs: TautValue, rhs: TautValue, inContract = false): boolean {
    return this.valuesEqualCore(lhs, rhs, inContract);
  }

  private promoteScalarIfContract(v: TautValue): TautValue {
    switch (v.kind) {
      case "Int":
      case "Int32":
        return { kind: "MathInt", value: MathInt.of(v.value) };
      case "BigInt":
        return { kind: "MathInt", value: MathInt.of(v.value) };
      case "Decimal53":
        return { kind: "MathDecimal", value: MathDecimal.of(BigInt(v.coeff), v.scale) };
      case "DecimalBig":
        return { kind: "MathDecimal", value: MathDecimal.of(v.coeff, v.scale) };
      case "Domain": {
        const dk = domainKey(v.moduleName, v.name);
        const inner = v.inner;
        if (inner.kind === "Decimal53") {
          return { kind: "MathDecimal", value: MathDecimal.of(BigInt(inner.coeff), inner.scale, dk) };
        }
        if (inner.kind === "DecimalBig") {
          return { kind: "MathDecimal", value: MathDecimal.of(inner.coeff, inner.scale, dk) };
        }
        if (inner.kind === "BigInt") {
          return { kind: "MathInt", value: MathInt.of(inner.value, dk) };
        }
        return { kind: "MathInt", value: MathInt.of(inner.value, dk) };
      }
      default:
        return v;
    }
  }

  private valuesEqualCore(rootA: TautValue, rootB: TautValue, inContract: boolean): boolean {
    // Fast scalar / identity path (zero allocations for common case!)
    if (rootA === rootB && rootA.kind !== "Float64") return true;

    const stackA: TautValue[] = [rootA];
    const stackB: TautValue[] = [rootB];
    let visited: WeakMap<TautValue, WeakSet<TautValue>> | null = null;
    let steps = 0;

    while (stackA.length > 0) {
      let a = stackA.pop()!;
      let b = stackB.pop()!;

      if (a === b && a.kind !== "Float64") continue;

      if (inContract) {
        a = this.promoteScalarIfContract(a);
        b = this.promoteScalarIfContract(b);
      }

      if (a.kind === "MathInt" || a.kind === "MathDecimal" || b.kind === "MathInt" || b.kind === "MathDecimal") {
        if (
          (a.kind !== "MathInt" && a.kind !== "MathDecimal") ||
          (b.kind !== "MathInt" && b.kind !== "MathDecimal")
        ) {
          throw new TautTrap("ContractTypeMismatch", `Cannot compare ${a.kind} and ${b.kind}`);
        }
        if (!mathEq(a.value, b.value)) return false;
        continue;
      }

      if (a.kind !== b.kind) return false;

      switch (a.kind) {
        case "Unit":
          continue;
        case "Bool":
          if (a.value !== (b as typeof a).value) return false;
          continue;
        case "Text":
          if (!textEq(a.value, (b as typeof a).value)) return false;
          continue;
        case "Int":
        case "Int32":
        case "WrapInt32":
          if (a.value !== (b as typeof a).value) return false;
          continue;
        case "BigInt":
          if (a.value !== (b as typeof a).value) return false;
          continue;
        case "Decimal53": {
          const bd = b as typeof a;
          if (a.scale !== bd.scale) {
            throw new TautTrap("ScaleMismatch", `Decimal53 scale mismatch: ${a.scale} vs ${bd.scale}`);
          }
          if (a.coeff !== bd.coeff) return false;
          continue;
        }
        case "DecimalBig": {
          const bd = b as typeof a;
          if (a.scale !== bd.scale) {
            throw new TautTrap("ScaleMismatch", `DecimalBig scale mismatch: ${a.scale} vs ${bd.scale}`);
          }
          if (a.coeff !== bd.coeff) return false;
          continue;
        }
        case "FiniteFloat":
          if (!finiteFloatEq(a.value, (b as typeof a).value)) return false;
          continue;
        case "Float64":
          throw new TautTrap("NonEqType", "Float64 does not support Eq (use Float64.total_cmp or FiniteFloat)");
        case "Domain": {
          const bd = b as typeof a;
          if (a.moduleName !== bd.moduleName || a.name !== bd.name) {
            throw new TautTrap("DomainMismatch", `Cannot compare domains ${a.name} and ${bd.name}`);
          }
          stackA.push(a.inner);
          stackB.push(bd.inner);
          continue;
        }
        case "Opaque": {
          const bo = b as typeof a;
          if (a.moduleName !== bo.moduleName || a.name !== bo.name) return false;
          stackA.push(a.inner);
          stackB.push(bo.inner);
          continue;
        }
        case "Struct":
        case "Record":
        case "Tuple":
        case "Array":
        case "Variant": {
          // Lazily enable DAG pair memoization after 32 compound comparisons so small values stay zero-overhead
          steps += 1;
          if (steps > 32) {
            if (visited === null) visited = new WeakMap<TautValue, WeakSet<TautValue>>();
            let seenForA = visited.get(a);
            if (seenForA !== undefined && seenForA.has(b)) continue;
            if (seenForA === undefined) {
              seenForA = new WeakSet<TautValue>();
              visited.set(a, seenForA);
            }
            seenForA.add(b);
          }

          if (a.kind === "Struct") {
            const bs = b as typeof a;
            if (a.moduleName !== bs.moduleName || a.name !== bs.name) return false;
            if (a.fields.size !== bs.fields.size) return false;
            for (const [k, v] of a.fields) {
              const bv = bs.fields.get(k);
              if (bv === undefined) return false;
              stackA.push(v);
              stackB.push(bv);
            }
          } else if (a.kind === "Record") {
            const br = b as typeof a;
            if (a.fields.size !== br.fields.size) return false;
            for (const [k, v] of a.fields) {
              const bv = br.fields.get(k);
              if (bv === undefined) return false;
              stackA.push(v);
              stackB.push(bv);
            }
          } else if (a.kind === "Tuple") {
            const bt = b as typeof a;
            if (a.elements.length !== bt.elements.length) return false;
            for (let i = a.elements.length - 1; i >= 0; i--) {
              stackA.push(a.elements[i]!);
              stackB.push(bt.elements[i]!);
            }
          } else if (a.kind === "Array") {
            const ba = b as typeof a;
            if (a.elements.length !== ba.elements.length) return false;
            for (let i = a.elements.length - 1; i >= 0; i--) {
              stackA.push(a.elements[i]!);
              stackB.push(ba.elements[i]!);
            }
          } else {
            const bv = b as typeof a;
            if (
              a.ownerModule !== bv.ownerModule ||
              a.ownerName !== bv.ownerName ||
              a.variant !== bv.variant ||
              a.payload.kind !== bv.payload.kind
            ) {
              return false;
            }
            if (a.payload.kind === "Nullary") continue;
            if (a.payload.kind === "Tuple") {
              const bp = bv.payload as typeof a.payload;
              if (a.payload.args.length !== bp.args.length) return false;
              for (let i = a.payload.args.length - 1; i >= 0; i--) {
                stackA.push(a.payload.args[i]!);
                stackB.push(bp.args[i]!);
              }
            } else {
              const bp = bv.payload as typeof a.payload;
              if (a.payload.fields.size !== bp.fields.size) return false;
              for (const [k, v] of a.payload.fields) {
                const other = bp.fields.get(k);
                if (other === undefined) return false;
                stackA.push(v);
                stackB.push(other);
              }
            }
          }
          continue;
        }
        default:
          throw new TautTrap("NonEqType", `Type ${a.kind} does not support equality`);
      }
    }
    return true;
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
            paramTypes: null,
            returnType: null,
            body: expr,
            env: new RuntimeEnv(null),
            builtinFn: (args, inC) => this.applyDomainConversion(domDef, args[0]!, inC),
          };
        }
      }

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
          paramTypes: null,
          returnType: null,
          body: expr,
          env: new RuntimeEnv(null),
          builtinFn: (args, inC) => this.evalStdlibDirect(stdName, fieldName, args, inC),
        };
      }

      const targetMod = this.resolveModulePrefix(ctx.mod, segs);
      if (targetMod !== null) {
        const top = this.ensureTopValue(targetMod, fieldName);
        if (top !== undefined) return ctx.inContract ? this.toContractValue(top) : top;
        const fnDecl = targetMod.fnsByName.get(fieldName);
        if (fnDecl !== undefined && fnDecl.body !== null) {
          const sig = targetMod.checked.fnSigs.get(fnDecl);
          return {
            kind: "Closure",
            moduleName: targetMod.checked.iface.moduleName,
            fnDecl,
            lambdaExpr: null,
            params: fnDecl.params.map((p) => p.name.name),
            paramTypes: sig ? sig.params.map((p) => p.type) : null,
            returnType: sig ? sig.returnType : null,
            body: fnDecl.body,
            env: new RuntimeEnv(null),
          };
        }
      }
    }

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
          paramTypes: null,
          returnType: null,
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

  /**
   * Evaluates `left |> right` with:
   * - Major #1: unwrapping `TryPropagateExpr` (`1 |> r()?`) and `ParenExpr` on RHS
   * - Major #2: self-tail-call support for `(n - 1) |> f` and `(n - 1) |> f()`
   * - Major #5: preserving `pipeExpr` for `Array.sum_by` / `prefix_sum_by` result typing
   */
  private evalPipe(
    ctx: EvalCtx,
    expr: PipeExpr,
    env: RuntimeEnv,
    inTailPosition: boolean,
  ): TautValue | SelfTailCallSignal {
    const leftVal = this.evalExpr(ctx, expr.left, env, false) as TautValue;

    let rhs: Expr = expr.right;
    let tailOk = inTailPosition;
    while (rhs.kind === "ParenExpr" || rhs.kind === "TryPropagateExpr") {
      if (rhs.kind === "TryPropagateExpr") {
        tailOk = tailOk && ctx.tryDepth === 0;
        rhs = rhs.target;
      } else {
        rhs = rhs.inner;
      }
    }

    if (rhs.kind === "CallExpr") {
      return this.evalCallInner(ctx, rhs, leftVal, env, tailOk, expr);
    }

    // Bare self-tail-call via pipe: `(n - 1) |> f`
    if (rhs.kind === "VarExpr" && env.get(rhs.name) === undefined) {
      const fnDecl = ctx.mod.fnsByName.get(rhs.name);
      if (fnDecl !== undefined && fnDecl.body !== null) {
        const sig = ctx.mod.checked.fnSigs.get(fnDecl)!;
        const coercedArg = ctx.inContract
          ? this.coerceToContractNominal(ctx.mod, leftVal, sig.params[0]!.type)
          : this.coerceToType(ctx.mod, leftVal, sig.params[0]!.type, false);
        if (tailOk && fnDecl === ctx.selfFn && ctx.tryDepth === 0) {
          return { __selfTailCall: true, args: [coercedArg] };
        }
        return this.callUserFn(ctx.mod, fnDecl, [coercedArg], ctx.inContract, true);
      }
    }

    const fnVal = this.evalExpr(ctx, rhs, env, false) as TautValue;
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
    return this.evalCallInner(ctx, expr, null, env, inTailPosition, expr);
  }

  private evalCallInner(
    ctx: EvalCtx,
    expr: CallExpr,
    pipedFirst: TautValue | null,
    env: RuntimeEnv,
    inTailPosition: boolean,
    outerExpr: Expr,
  ): TautValue | SelfTailCallSignal {
    // 1. Tuple-payload variant constructor call (`Ok(x)`, `Fail(e)`, `Some(v)`, `T.Box(x)`)
    if (expr.callee.kind === "PathExpr") {
      const segNodes = expr.callee.path.segments;
      const leaf = segNodes[segNodes.length - 1]!.name;
      const resTy = ctx.mod.checked.exprTypes.get(outerExpr) ?? ctx.mod.checked.exprTypes.get(expr);

      if (resTy?.kind === "Adt" || resTy?.kind === "Error" || resTy?.kind === "ErrorSet") {
        const owner =
          resTy.kind === "ErrorSet"
            ? this.findVariantOwnerInErrorSet(
                resTy.errors,
                segNodes.length === 1 ? [leaf] : segNodes.map((s) => s.name),
              )
            : { moduleName: resTy.moduleName, name: resTy.name };
        const shape = this.lookupVariantShape(resTy, owner.moduleName, owner.name, leaf);
        const paramTys = shape?.kind === "Tuple" ? shape.types : null;
        // B5 + B2: evaluate & coerce each arg left-to-right BEFORE evaluating subsequent args!
        const args = this.evalCoercedArgs(ctx, ctx.mod, expr.args, pipedFirst, paramTys, env);
        return vVariant(owner.moduleName, owner.name, leaf, { kind: "Tuple", args });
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
          return this.evalArrayFold(ctx, expr, pipedFirst, env, outerExpr);
        }
        if (stdName === "Core.Array" && member === "sum_by") {
          return this.evalArraySumBy(ctx, expr, pipedFirst, env, outerExpr);
        }
        if (stdName === "Core.Array" && member === "prefix_sum_by") {
          return this.evalArrayPrefixSumBy(ctx, expr, pipedFirst, env, outerExpr);
        }
        if (stdName === "Core.Array" && member === "build") {
          return this.evalArrayBuildCall(ctx, expr, pipedFirst, env);
        }
        if (stdName === "Core.Decimal") {
          return this.evalDecimalBuiltin(ctx, member, expr.args, pipedFirst, env);
        }
        const resTy = ctx.mod.checked.exprTypes.get(outerExpr) ?? ctx.mod.checked.exprTypes.get(expr);
        // For Array.push / Array.set, coerce element arg against array element type immediately (B1/B5)
        let paramTys: (Ty | undefined)[] | null = null;
        if (stdName === "Core.Array" && resTy?.kind === "Array") {
          if (member === "push") paramTys = [undefined, resTy.element];
          else if (member === "set") paramTys = [undefined, undefined, resTy.element];
        }
        const args =
          paramTys !== null
            ? this.evalCoercedArgs(ctx, ctx.mod, expr.args, pipedFirst, paramTys, env)
            : this.evalNormalArgs(ctx, expr.args, pipedFirst, env);
        const out = this.evalStdlibDirect(stdName, member, args, ctx.inContract);
        // R5: if `Array.push`/`Array.set` receives an already-validated array and we already coerced the
        // new element against `resTy.element`, propagate validation in O(1) so fold-push loops stay O(n)!
        if (!ctx.inContract && stdName === "Core.Array" && (member === "push" || member === "set") && resTy?.kind === "Array") {
          const srcArr = args[0]!;
          const resTyId = getTyId(resTy);
          const elemKey = fastArrayElemCacheKey(resTy.element);
          const srcValidated =
            (srcArr.kind === "Array" && srcArr.elements.length === 0) ||
            (this.validatedExecCache.get(srcArr)?.has(resTyId) ?? false) ||
            (elemKey !== null && (this.validatedArrayElemCache.get(srcArr)?.has(elemKey) ?? false));
          if (srcValidated) {
            let s = this.validatedExecCache.get(out);
            if (s === undefined) {
              s = new Set<number>();
              this.validatedExecCache.set(out, s);
            }
            s.add(resTyId);
            if (elemKey !== null) {
              let es = this.validatedArrayElemCache.get(out);
              if (es === undefined) {
                es = new Set<string>();
                this.validatedArrayElemCache.set(out, es);
              }
              es.add(elemKey);
            }
          }
        }
        return out;
      }

      // 2c. Cross-module user function call (`Ledger.transfer(...)`)
      const targetMod = this.resolveModulePrefix(ctx.mod, segs);
      if (targetMod !== null) {
        const fnDecl = targetMod.fnsByName.get(member);
        if (fnDecl !== undefined && fnDecl.body !== null) {
          const sig = targetMod.checked.fnSigs.get(fnDecl)!;
          const paramTys = sig.params.map((p) => p.type);
          const args = this.evalCoercedArgs(ctx, targetMod, expr.args, pipedFirst, paramTys, env);
          if (inTailPosition && targetMod === ctx.mod && fnDecl === ctx.selfFn && ctx.tryDepth === 0) {
            return { __selfTailCall: true, args };
          }
          return this.callUserFn(targetMod, fnDecl, args, ctx.inContract, true);
        }
      }
    }

    // 3. Direct local user function call (B5 left-to-right immediate arg coercion + TCO!)
    if (expr.callee.kind === "VarExpr" && env.get(expr.callee.name) === undefined) {
      const fnDecl = ctx.mod.fnsByName.get(expr.callee.name);
      if (fnDecl !== undefined && fnDecl.body !== null) {
        const sig = ctx.mod.checked.fnSigs.get(fnDecl)!;
        const paramTys = sig.params.map((p) => p.type);
        const args = this.evalCoercedArgs(ctx, ctx.mod, expr.args, pipedFirst, paramTys, env);
        if (inTailPosition && fnDecl === ctx.selfFn && ctx.tryDepth === 0) {
          return { __selfTailCall: true, args };
        }
        return this.callUserFn(ctx.mod, fnDecl, args, ctx.inContract, true);
      }
    }

    // 4. General closure / method call (B1 + B5: coerce each arg immediately against closure.paramTypes!)
    const calleeVal = this.evalExpr(ctx, expr.callee, env, false) as TautValue;
    if (calleeVal.kind !== "Closure") {
      throw new TautTrap("TypeMismatch", `Cannot call non-callable value of kind ${calleeVal.kind}`);
    }
    const targetMod = this.modules.get(calleeVal.moduleName) ?? ctx.mod;
    const args =
      calleeVal.paramTypes !== null
        ? this.evalCoercedArgs(ctx, targetMod, expr.args, pipedFirst, calleeVal.paramTypes, env)
        : this.evalNormalArgs(ctx, expr.args, pipedFirst, env);
    return this.callClosure(calleeVal, args, ctx.inContract, calleeVal.paramTypes !== null);
  }

  /** Evaluates arguments strictly left-to-right, applying coercion to each arg BEFORE evaluating the next (B5). */
  private evalCoercedArgs(
    ctx: EvalCtx,
    targetMod: LoadedModule,
    callArgs: readonly CallArg[],
    pipedFirst: TautValue | null,
    paramTypes: readonly (Ty | undefined)[] | null,
    env: RuntimeEnv,
  ): TautValue[] {
    const out: TautValue[] = [];
    let pIdx = 0;

    if (pipedFirst !== null) {
      const pt = paramTypes?.[pIdx];
      out.push(
        pt !== undefined
          ? ctx.inContract
            ? this.coerceToContractNominal(targetMod, pipedFirst, pt)
            : this.coerceToType(targetMod, pipedFirst, pt, false)
          : pipedFirst,
      );
      pIdx += 1;
    }

    for (let i = 0; i < callArgs.length; i++) {
      const arg = callArgs[i]!;
      if (arg.kind === "FoldInvariantArg") {
        throw new TautTrap("MisplacedFoldInvariant", "Inline `invariant` is only valid in `Array.fold`");
      }
      const rawVal = this.evalExpr(ctx, arg.value, env, false) as TautValue;
      const pt = paramTypes?.[pIdx];
      out.push(
        pt !== undefined
          ? ctx.inContract
            ? this.coerceToContractNominal(targetMod, rawVal, pt)
            : this.coerceToType(targetMod, rawVal, pt, false)
          : rawVal,
      );
      pIdx += 1;
    }
    return out;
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
  // Specialized Built-ins: Array.fold (with O(1) prefix_sum_by cache!), sum_by, build, Decimal.*
  // ==========================================================================

  private evalArrayFold(
    ctx: EvalCtx,
    expr: CallExpr,
    pipedFirst: TautValue | null,
    env: RuntimeEnv,
    outerExpr: Expr,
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

    // B1: coerce initial accumulator against stepFn's declared accumulator type (and fold result type)!
    const foldResTy = ctx.mod.checked.exprTypes.get(outerExpr) ?? ctx.mod.checked.exprTypes.get(expr);
    const accParamTy = stepFn.paramTypes?.[0] ?? foldResTy ?? null;
    if (accParamTy !== null) {
      acc = ctx.inContract
        ? this.coerceToContractNominal(ctx.mod, acc, accParamTy)
        : this.coerceToType(ctx.mod, acc, accParamTy, false);
    }

    // Perf P1: hoist contract-promoted scope AND create incremental `prefix_sum_by` cache ONCE!
    let invStepEnv: RuntimeEnv | null = null;
    let invCtx: EvalCtx | null = null;
    let idxParam = "_";
    let accParam = "_";
    if (invArg !== null && this.checkContracts) {
      const baseInvEnv = new RuntimeEnv(null);
      this.copyScopeToContract(env, baseInvEnv);
      invStepEnv = new RuntimeEnv(baseInvEnv);
      idxParam = invArg.params[0]!.name;
      accParam = invArg.params[1]!.name;
      invCtx = {
        mod: ctx.mod,
        inContract: true,
        selfFn: null,
        tryDepth: 0,
        prefixCache: new Map<string, PrefixSumCacheEntry>(),
        foldBaseEnv: baseInvEnv,
      };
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
      // B1: callClosure coerces both `acc` and `elements[i]` against stepFn.paramTypes & returnType!
      acc = this.callClosure(stepFn, [acc, elements[i]!], ctx.inContract, false);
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
    const memo = new Map<TautValue, TautValue>();
    for (let i = chain.length - 1; i >= 0; i--) {
      for (const [k, v] of chain[i]!.bindings) {
        dst.set(k, this.toContractValue(v, memo));
      }
    }
  }

  private evalArraySumBy(
    ctx: EvalCtx,
    expr: CallExpr,
    pipedFirst: TautValue | null,
    env: RuntimeEnv,
    outerExpr: Expr,
  ): TautValue {
    const args = this.evalNormalArgs(ctx, expr.args, pipedFirst, env);
    const items = args[0]!;
    const fn = args[1]!;
    if (items.kind !== "Array" || fn.kind !== "Closure") {
      throw new TautTrap("TypeMismatch", "Array.sum_by expects (Array, fn)");
    }
    const elements = items.elements;
    const len = elements.length;
    const resTy = ctx.mod.checked.exprTypes.get(outerExpr) ?? ctx.mod.checked.exprTypes.get(expr);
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
    outerExpr: Expr,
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
    const resTy = ctx.mod.checked.exprTypes.get(outerExpr) ?? ctx.mod.checked.exprTypes.get(expr);

    // Perf P1: incremental O(1)-amortized prefix sum cache inside Array.fold invariants!
    if (ctx.prefixCache !== null && ctx.foldBaseEnv !== null && fn.lambdaExpr !== null) {
      const cacheKey = `${getObjId(elements)}:${getObjId(fn.lambdaExpr)}`;
      let entry = ctx.prefixCache.get(cacheKey);
      let cacheable = entry !== undefined;
      if (!cacheable) {
        // Walk every env frame from `fn.env` up to `foldBaseEnv`, collecting ALL per-iteration bindings
        // (including `i`, `acc`, and any inner `let`-bound variables inside the invariant body!).
        const forbidden = new Set<string>();
        let cur: RuntimeEnv | null = fn.env;
        let reachedBase = false;
        while (cur !== null) {
          if (cur === ctx.foldBaseEnv) {
            reachedBase = true;
            break;
          }
          for (const k of cur.bindings.keys()) {
            forbidden.add(k);
          }
          cur = cur.parent;
        }
        cacheable =
          reachedBase &&
          (forbidden.size === 0 || !exprReferencesAnyVar(fn.lambdaExpr.body, forbidden));
        if (cacheable) {
          entry = { elements, prefixSums: [this.typedZero(resTy, ctx.inContract)] };
          ctx.prefixCache.set(cacheKey, entry);
        }
      }
      if (entry !== undefined) {
        // Extend lazily 1 step at a time (preserves exact trap order!)
        while (entry.prefixSums.length <= n) {
          const k = entry.prefixSums.length - 1;
          const term = this.callClosure(fn, [elements[k]!], ctx.inContract);
          const nextSum = this.evalArithmetic("+", entry.prefixSums[k]!, term);
          entry.prefixSums.push(nextSum);
        }
        return entry.prefixSums[n]!;
      }
    }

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
      // H4: unwrap Opaque(Core.ArrayBuilder) wrapper produced by typecheck.ts!
      const rawB = args[0];
      const bVal = rawB?.kind === "Opaque" ? rawB.inner : rawB;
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
  // Domain Narrowing, Conversions, & Iterative DAG-Memoized Coercion (Exec + Contract)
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
    const unwrapped = val.kind === "Opaque" ? val.inner : val;
    const raw = unwrapped.kind === "Domain" ? unwrapped.inner : unwrapped;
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

  /**
   * Iterative, DAG-memoized coercion for BOTH executable mode (`inContract=false`)
   * and contract nominal construction (`inContract=true`, B2).
   * Handles 20,000-deep linked lists with zero JS stack overflow and depth-17 shared DAGs in O(|V|).
   */
  private coerceToContractNominal(rootMod: LoadedModule, rootVal: TautValue, rootTy: Ty): TautValue {
    return this.coerceIterative(rootMod, rootVal, rootTy, true);
  }

  private coerceToType(
    rootMod: LoadedModule,
    rootVal: TautValue,
    rootTy: Ty,
    inContract: boolean,
  ): TautValue {
    return this.coerceIterative(rootMod, rootVal, rootTy, inContract);
  }

  private coerceIterative(
    rootMod: LoadedModule,
    rootVal: TautValue,
    rootTy: Ty,
    inContract: boolean,
  ): TautValue {
    // Fast scalar path (avoids allocating work stack & memo maps for 99% of calls!)
    if (
      !tyMayNeedCoercion(rootTy) &&
      rootTy.kind !== "Fn" &&
      rootVal.kind !== "Opaque"
    ) {
      return rootVal;
    }
    if (rootTy.kind === "Domain") {
      if (rootTy.unnarrowed) {
        return rootVal.kind === "Opaque" ? rootVal.inner : rootVal;
      }
      return inContract
        ? this.coerceContractDomainScalar(rootVal, rootTy)
        : this.narrowToDomain(rootVal, rootTy);
    }

    // Perf #3 & R5: O(1) cache for already-validated immutable values keyed by (val, tyId) or flat Array(T) elemKey!
    const rootTyId = getTyId(rootTy);
    const valCache = inContract ? this.validatedContractCache : this.validatedExecCache;
    if (valCache.get(rootVal)?.has(rootTyId)) {
      return rootVal;
    }
    const rootArrElemKey =
      !inContract && rootTy.kind === "Array" ? fastArrayElemCacheKey(rootTy.element) : null;
    if (
      rootArrElemKey !== null &&
      rootVal.kind === "Array" &&
      this.validatedArrayElemCache.get(rootVal)?.has(rootArrElemKey)
    ) {
      let s = valCache.get(rootVal);
      if (s === undefined) {
        s = new Set<number>();
        valCache.set(rootVal, s);
      }
      s.add(rootTyId);
      return rootVal;
    }
    const markValidated = (v: TautValue, id: number): void => {
      let s = valCache.get(v);
      if (s === undefined) {
        s = new Set<number>();
        valCache.set(v, s);
      }
      s.add(id);
    };
    const markArrayElemValidated = (v: TautValue, ty: Ty): void => {
      if (inContract || ty.kind !== "Array" || v.kind !== "Array") return;
      const ek = fastArrayElemCacheKey(ty.element);
      if (ek === null) return;
      let es = this.validatedArrayElemCache.get(v);
      if (es === undefined) {
        es = new Set<string>();
        this.validatedArrayElemCache.set(v, es);
      }
      es.add(ek);
    };

    // H1: defense-in-depth Fn coercion wrapper (contravariant params, covariant return)
    if (rootTy.kind === "Fn" && rootVal.kind === "Closure") {
      return this.coerceClosureToFnTy(rootMod, rootVal, rootTy, inContract);
    }

    const memo = new Map<TautValue, Map<number, TautValue>>();
    const getMemo = (v: TautValue, k: number): TautValue | undefined => memo.get(v)?.get(k);
    const setMemo = (v: TautValue, k: number, res: TautValue): void => {
      let m = memo.get(v);
      if (m === undefined) {
        m = new Map();
        memo.set(v, m);
      }
      m.set(k, res);
    };

    type Frame = {
      readonly mod: LoadedModule;
      readonly val: TautValue;
      readonly ty: Ty;
      readonly key: number;
      expanded: boolean;
      childTys?: readonly Ty[];
      childKeys?: readonly number[];
      childFieldNames?: readonly string[];
      ownerMod?: LoadedModule;
      structDef?: StructDef;
      opaqueDef?: OpaqueDef;
      unwrapTarget?: TautValue;
      unwrapKey?: number;
    };

    const stack: Frame[] = [
      { mod: rootMod, val: rootVal, ty: rootTy, key: rootTyId, expanded: false },
    ];

    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const { mod, val, ty, key } = top;

      if (getMemo(val, key) !== undefined) {
        stack.pop();
        continue;
      }

      if (valCache.get(val)?.has(key)) {
        setMemo(val, key, val);
        stack.pop();
        continue;
      }

      // 0. Fn coercion (H1)
      if (ty.kind === "Fn" && val.kind === "Closure") {
        const wrapped = this.coerceClosureToFnTy(mod, val, ty, inContract);
        setMemo(val, key, wrapped);
        markValidated(wrapped, key);
        stack.pop();
        continue;
      }

      // 1. Domain leaf
      if (ty.kind === "Domain") {
        const res = ty.unnarrowed
          ? val.kind === "Opaque"
            ? val.inner
            : val
          : inContract
            ? this.coerceContractDomainScalar(val, ty)
            : this.narrowToDomain(val, ty);
        setMemo(val, key, res);
        markValidated(res, key);
        stack.pop();
        continue;
      }

      // 2. Opaque target: wrap & enforce invariant (in BOTH exec & contract mode!)
      if (ty.kind === "Opaque") {
        // H4: leave internal Core.ArrayBuilder runtime handle unwrapped
        if (ty.moduleName === "Core" && ty.name === "ArrayBuilder" && val.kind === "ArrayBuilder") {
          setMemo(val, key, val);
          stack.pop();
          continue;
        }
        if (val.kind === "Opaque" && val.moduleName === ty.moduleName && val.name === ty.name) {
          setMemo(val, key, val);
          markValidated(val, key);
          stack.pop();
          continue;
        }
        const ownerMod = this.modules.get(ty.moduleName);
        const def = ownerMod?.checked.iface.opaques.get(ty.name);
        if (!top.expanded) {
          top.expanded = true;
          if (ownerMod && def && def.baseType !== null) {
            const subst = makeTypeSubst(def.typeParams, ty.args);
            const baseTy = substituteTy(def.baseType, subst);
            const bk = getTyId(baseTy);
            top.ownerMod = ownerMod;
            top.opaqueDef = def;
            top.childTys = [baseTy];
            top.childKeys = [bk];
            if (getMemo(val, bk) === undefined) {
              stack.push({ mod: ownerMod, val, ty: baseTy, key: bk, expanded: false });
              continue;
            }
          }
        }
        const coercedInner =
          top.childKeys !== undefined ? getMemo(val, top.childKeys[0]!) ?? val : val;
        if (ownerMod && def) {
          this.checkOpaqueInvariants(ownerMod, def, coercedInner);
        }
        const wrapped = vOpaque(ty.moduleName, ty.name, coercedInner);
        setMemo(val, key, wrapped);
        markValidated(wrapped, key);
        stack.pop();
        continue;
      }

      // 3. Opaque value coerced to a non-Opaque expected type (Major #4: unwrap cleanly!)
      if (val.kind === "Opaque" && ty.kind !== "TypeVar") {
        if (!top.expanded) {
          top.expanded = true;
          top.unwrapTarget = val.inner;
          top.unwrapKey = key;
          if (getMemo(val.inner, key) === undefined) {
            stack.push({ mod, val: val.inner, ty, key, expanded: false });
            continue;
          }
        }
        setMemo(val, key, getMemo(val.inner, key)!);
        stack.pop();
        continue;
      }

      // 4. Non-coercible leaves
      if (!tyMayNeedCoercion(ty)) {
        setMemo(val, key, val);
        stack.pop();
        continue;
      }

      // 5. Tuple container
      if (ty.kind === "Tuple" && val.kind === "Tuple") {
        if (!top.expanded) {
          top.expanded = true;
          const cKeys = ty.elements.map(getTyId);
          top.childKeys = cKeys;
          let pushed = false;
          for (let i = val.elements.length - 1; i >= 0; i--) {
            const el = val.elements[i]!;
            const ck = cKeys[i]!;
            if (getMemo(el, ck) === undefined) {
              stack.push({ mod, val: el, ty: ty.elements[i]!, key: ck, expanded: false });
              pushed = true;
            }
          }
          if (pushed) continue;
        }
        let changed = false;
        const out: TautValue[] = new Array(val.elements.length);
        for (let i = 0; i < val.elements.length; i++) {
          const orig = val.elements[i]!;
          const c = getMemo(orig, top.childKeys![i]!)!;
          if (c !== orig) changed = true;
          out[i] = c;
        }
        const resVal: TautValue = changed ? { kind: "Tuple", elements: out } : val;
        setMemo(val, key, resVal);
        markValidated(resVal, key);
        stack.pop();
        continue;
      }

      // 6. Array container
      if (ty.kind === "Array" && val.kind === "Array") {
        if (!tyMayNeedCoercion(ty.element) && ty.element.kind !== "Fn") {
          setMemo(val, key, val);
          markValidated(val, key);
          stack.pop();
          continue;
        }
        const elemKey = getTyId(ty.element);
        if (!top.expanded) {
          top.expanded = true;
          let pushed = false;
          for (let i = val.elements.length - 1; i >= 0; i--) {
            const el = val.elements[i]!;
            if (getMemo(el, elemKey) === undefined) {
              stack.push({ mod, val: el, ty: ty.element, key: elemKey, expanded: false });
              pushed = true;
            }
          }
          if (pushed) continue;
        }
        let changed = false;
        const out: TautValue[] = new Array(val.elements.length);
        for (let i = 0; i < val.elements.length; i++) {
          const orig = val.elements[i]!;
          const c = getMemo(orig, elemKey)!;
          if (c !== orig) changed = true;
          out[i] = c;
        }
        const resVal: TautValue = changed ? { kind: "Array", elements: out } : val;
        setMemo(val, key, resVal);
        markValidated(resVal, key);
        markArrayElemValidated(resVal, ty);
        stack.pop();
        continue;
      }

      // 7. Record container
      if (ty.kind === "Record" && val.kind === "Record") {
        if (!top.expanded) {
          top.expanded = true;
          const names: string[] = [];
          const cKeys: number[] = [];
          let pushed = false;
          for (const [fName, fVal] of val.fields) {
            const fTy = ty.fields.get(fName);
            if (fTy === undefined) continue;
            const fk = getTyId(fTy);
            names.push(fName);
            cKeys.push(fk);
            if (getMemo(fVal, fk) === undefined) {
              stack.push({ mod, val: fVal, ty: fTy, key: fk, expanded: false });
              pushed = true;
            }
          }
          top.childFieldNames = names;
          top.childKeys = cKeys;
          if (pushed) continue;
        }
        let changed = false;
        const out = new Map<string, TautValue>(val.fields);
        for (let i = 0; i < top.childFieldNames!.length; i++) {
          const fn = top.childFieldNames![i]!;
          const orig = val.fields.get(fn)!;
          const c = getMemo(orig, top.childKeys![i]!)!;
          if (c !== orig) changed = true;
          out.set(fn, c);
        }
        const resVal: TautValue = changed ? { kind: "Record", fields: out } : val;
        setMemo(val, key, resVal);
        markValidated(resVal, key);
        stack.pop();
        continue;
      }

      // 8. Struct container
      if (ty.kind === "Struct" && val.kind === "Struct") {
        const ownerMod = this.modules.get(ty.moduleName);
        const def = ownerMod?.checked.iface.structs.get(ty.name);
        if (!ownerMod || !def) {
          setMemo(val, key, val);
          stack.pop();
          continue;
        }
        if (!top.expanded) {
          top.expanded = true;
          const subst = makeTypeSubst(def.typeParams, ty.args);
          const names: string[] = [];
          const cKeys: number[] = [];
          let pushed = false;
          for (const [fName, fVal] of val.fields) {
            const rawFTy = def.fields.get(fName);
            if (rawFTy === undefined) continue;
            const fTy = substituteTy(rawFTy, subst);
            const fk = getTyId(fTy);
            names.push(fName);
            cKeys.push(fk);
            if (getMemo(fVal, fk) === undefined) {
              stack.push({ mod: ownerMod, val: fVal, ty: fTy, key: fk, expanded: false });
              pushed = true;
            }
          }
          top.ownerMod = ownerMod;
          top.structDef = def;
          top.childFieldNames = names;
          top.childKeys = cKeys;
          if (pushed) continue;
        }
        let changed = false;
        const out = new Map<string, TautValue>(val.fields);
        for (let i = 0; i < top.childFieldNames!.length; i++) {
          const fn = top.childFieldNames![i]!;
          const orig = val.fields.get(fn)!;
          const c = getMemo(orig, top.childKeys![i]!)!;
          if (c !== orig) changed = true;
          out.set(fn, c);
        }
        const resVal: TautValue = changed
          ? { kind: "Struct", moduleName: val.moduleName, name: val.name, fields: out }
          : val;
        if (changed) {
          this.checkStructInvariants(ownerMod, def, resVal);
        }
        setMemo(val, key, resVal);
        markValidated(resVal, key);
        stack.pop();
        continue;
      }

      // 9. ADT / Error / ErrorSet variant payload
      if ((ty.kind === "Adt" || ty.kind === "Error" || ty.kind === "ErrorSet") && val.kind === "Variant") {
        const shape = this.lookupVariantShape(ty, val.ownerModule, val.ownerName, val.variant);
        if (shape === null || shape.kind === "Nullary") {
          setMemo(val, key, val);
          markValidated(val, key);
          stack.pop();
          continue;
        }
        if (shape.kind === "Tuple" && val.payload.kind === "Tuple") {
          if (!top.expanded) {
            top.expanded = true;
            const cKeys = shape.types.map(getTyId);
            top.childKeys = cKeys;
            let pushed = false;
            for (let i = val.payload.args.length - 1; i >= 0; i--) {
              const a = val.payload.args[i]!;
              const ck = cKeys[i]!;
              if (getMemo(a, ck) === undefined) {
                stack.push({ mod, val: a, ty: shape.types[i]!, key: ck, expanded: false });
                pushed = true;
              }
            }
            if (pushed) continue;
          }
          let changed = false;
          const out: TautValue[] = new Array(val.payload.args.length);
          for (let i = 0; i < val.payload.args.length; i++) {
            const orig = val.payload.args[i]!;
            const c = getMemo(orig, top.childKeys![i]!)!;
            if (c !== orig) changed = true;
            out[i] = c;
          }
          const resVal: TautValue = changed ? { ...val, payload: { kind: "Tuple", args: out } } : val;
          setMemo(val, key, resVal);
          markValidated(resVal, key);
          stack.pop();
          continue;
        }
        if (shape.kind === "Record" && val.payload.kind === "Record") {
          if (!top.expanded) {
            top.expanded = true;
            const names: string[] = [];
            const cKeys: number[] = [];
            let pushed = false;
            for (const [fName, fVal] of val.payload.fields) {
              const fTy = shape.fields.get(fName);
              if (fTy === undefined) continue;
              const fk = getTyId(fTy);
              names.push(fName);
              cKeys.push(fk);
              if (getMemo(fVal, fk) === undefined) {
                stack.push({ mod, val: fVal, ty: fTy, key: fk, expanded: false });
                pushed = true;
              }
            }
            top.childFieldNames = names;
            top.childKeys = cKeys;
            if (pushed) continue;
          }
          let changed = false;
          const out = new Map<string, TautValue>(val.payload.fields);
          for (let i = 0; i < top.childFieldNames!.length; i++) {
            const fn = top.childFieldNames![i]!;
            const orig = val.payload.fields.get(fn)!;
            const c = getMemo(orig, top.childKeys![i]!)!;
            if (c !== orig) changed = true;
            out.set(fn, c);
          }
          const resVal: TautValue = changed ? { ...val, payload: { kind: "Record", fields: out } } : val;
          setMemo(val, key, resVal);
          markValidated(resVal, key);
          stack.pop();
          continue;
        }
      }

      setMemo(val, key, val);
      stack.pop();
    }

    const finalRes = getMemo(rootVal, rootTyId)!;
    markValidated(finalRes, rootTyId);
    markArrayElemValidated(finalRes, rootTy);
    return finalRes;
  }

  private coerceClosureToFnTy(
    mod: LoadedModule,
    closure: ClosureVal,
    expectedFn: Extract<Ty, { kind: "Fn" }>,
    inContract: boolean,
  ): ClosureVal {
    // R3: compare paramTypes & returnType structurally with `typeEqualsStrict`, NOT object identity!
    const needsParamWrap =
      closure.paramTypes === null ||
      expectedFn.params.some((pt, i) => {
        const cp = closure.paramTypes![i];
        return cp === undefined || !typeEqualsStrict(cp, pt);
      });
    const needsRetWrap =
      closure.returnType === null ||
      !typeEqualsStrict(closure.returnType, expectedFn.returnType);
    if (!needsParamWrap && !needsRetWrap) return closure;

    // Never stack coercion wrappers: unwrap to the underlying base closure!
    const baseClosure = coercionBaseMap.get(closure) ?? closure;
    const wrapped: ClosureVal = {
      ...baseClosure,
      paramTypes: expectedFn.params,
      returnType: expectedFn.returnType,
      builtinFn: (args, callInContract) => {
        const useContract = callInContract || inContract;
        const coercedArgs: TautValue[] = new Array(args.length);
        for (let i = 0; i < args.length; i++) {
          const pt = expectedFn.params[i];
          coercedArgs[i] =
            pt !== undefined
              ? useContract
                ? this.coerceToContractNominal(mod, args[i]!, pt)
                : this.coerceToType(mod, args[i]!, pt, false)
              : args[i]!;
        }
        const rawRes = this.callClosure(baseClosure, coercedArgs, useContract, false);
        return useContract
          ? this.coerceToContractNominal(mod, rawRes, expectedFn.returnType)
          : this.coerceToType(mod, rawRes, expectedFn.returnType, false);
      },
    };
    coercionBaseMap.set(wrapped, baseClosure);
    return wrapped;
  }

  private coerceContractDomainScalar(val: TautValue, domTy: DomainTy): TautValue {
    const unwrapped = val.kind === "Opaque" ? val.inner : val;
    const promoted = this.toContractValue(unwrapped);
    const dk = domainKey(domTy.moduleName, domTy.name);
    let res: TautValue;
    if (domTy.base.kind === "Decimal53" || domTy.base.kind === "DecimalBig") {
      if (promoted.kind !== "MathDecimal") {
        throw new TautTrap("ContractTypeMismatch", `Expected MathDecimal for domain ${domTy.name}`);
      }
      const tagged = MathDecimal.fromDecimal(promoted.value, domTy.base.scale, dk);
      checkNominalBoundsBig(tagged.coeff, domTy.min, domTy.max, domTy.name);
      res = { kind: "MathDecimal", value: tagged };
    } else {
      if (promoted.kind !== "MathInt") {
        throw new TautTrap("ContractTypeMismatch", `Expected MathInt for domain ${domTy.name}`);
      }
      const tagged = MathInt.fromInt(promoted.value, dk);
      checkNominalBoundsBig(tagged.value, domTy.min, domTy.max, domTy.name);
      res = { kind: "MathInt", value: tagged };
    }
    const domDef = this.modules.get(domTy.moduleName)?.checked.iface.domains.get(domTy.name);
    if (domDef !== undefined && domDef.decl.invariants.length > 0) {
      this.checkDomainInvariants(domDef, res);
    }
    return res;
  }

  private extractIndexInt(v: TautValue): number {
    const inner = v.kind === "Opaque" ? v.inner : v;
    if (inner.kind === "Int") return inner.value;
    if (inner.kind === "Domain" && inner.inner.kind === "Int") return inner.inner.value;
    if (inner.kind === "MathInt") {
      if (inner.value.value < MIN_SAFE_INT_BIG || inner.value.value > MAX_SAFE_INT_BIG) {
        throw new TautTrap("IndexOutOfBounds", `Index out of bounds: ${safePreview(inner.value.value)}`);
      }
      return Number(inner.value.value);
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
