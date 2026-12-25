/**
 * Taut Phase 0A — Bidirectional Typechecker, Effect/Failure Checker & Realm DAG Verifier.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §2.2, §3.2, §3.3, §4.2, §5.1.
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
  type FailsClause,
  type FieldExpr,
  type FnDecl,
  type FnParam,
  type ForExpr,
  type IfExpr,
  type LambdaExpr,
  type LetDecl,
  type LetStmt,
  type MatchExpr,
  type Module,
  type OpaqueTypeDecl,
  type PathExpr,
  type PathNode,
  type Pattern,
  type PipeExpr,
  type Realm,
  type RecordLitExpr,
  type Span,
  type StructDecl,
  type StructLitExpr,
  type TryExpr,
  type TypeArg,
  type TypeExpr,
  type UnaryExpr,
  mergeSpan,
} from "./ast.ts";
import {
  DECIMAL53_MAX_SCALE,
  DECIMAL53_MIN_SCALE,
  MAX_INT32_BIG,
  MAX_SAFE_INT_BIG,
  MIN_INT32_BIG,
  MIN_SAFE_INT_BIG,
} from "./numerics.ts";
import {
  type AdtTy,
  type CompiledMatch,
  type DomainBaseTy,
  type DomainTy,
  type ErrorSetTy,
  type ErrorTy,
  type NominalClosedSumInfo,
  type OpaqueTy,
  type PatternTypeLookup,
  type ResolvedVariantInfo,
  type StructTy,
  type Ty,
  type VariantShape,
  PatternCompileError,
  compileMatch,
  typeEqualsStrict,
} from "./patterns.ts";

export {
  type AdtTy,
  type CompiledMatch,
  type DomainBaseTy,
  type DomainTy,
  type ErrorSetTy,
  type ErrorTy,
  type NominalClosedSumInfo,
  type OpaqueTy,
  type ResolvedVariantInfo,
  type StructTy,
  type Ty,
  type VariantShape,
  PatternCompileError,
  typeEqualsStrict,
};

// ============================================================================
// Typechecker Diagnostics
// ============================================================================

export type TypeErrorCode =
  | "ImportCycle"
  | "UnknownModule"
  | "AmbiguousModule"
  | "RealmImportViolation"
  | "DuplicateDecl"
  | "DuplicateParamName"
  | "DuplicateVariantName"
  | "UnknownType"
  | "TypeArityMismatch"
  | "InvalidDecimalScale"
  | "InvalidDomainRange"
  | "DomainHasNoZero"
  | "DomainMismatch"
  | "ScaleMismatch"
  | "DecimalOperatorForbidden"
  | "OpaqueTypeEncapsulated"
  | "SameTypePositionalRequiresCommutative"
  | "MissingArgumentLabel"
  | "ArgumentOrderOrLabelMismatch"
  | "ArityMismatch"
  | "MisplacedFoldInvariant"
  | "UnhandledFailure"
  | "UnhandledAsync"
  | "InvalidAwait"
  | "MissingCapability"
  | "UnknownCapability"
  | "CapabilityRealmViolation"
  | "ImpureContractExpr"
  | "InvalidFailError"
  | "UnknownIdentifier"
  | "VariableShadowingForbidden"
  | "UnknownField"
  | "MissingField"
  | "DuplicateField"
  | "TypeMismatch"
  | "NonEqType"
  | "NonOrdType"
  | "NonHashType"
  | "UnknownTrait"
  | "AmbiguousConstructor"
  | "UnknownConstructor"
  | "InvalidTupleIndex"
  | "NonIndexableType"
  | "NonCallableType"
  | "InvalidPipeTarget"
  | "InvalidLiteralBounds"
  | "PrivateSymbolAccess"
  | "ContractOnlyBuiltin"
  | "FirstClassConversionForbidden"
  | "RequiresFunctionAsValueForbidden"
  | "UnsupportedDeclaration"
  | "CyclicTopLevelValue"
  | "InvalidDecreasesType";

export class TautTypeError extends Error {
  readonly code: TypeErrorCode;
  readonly span: Span;
  readonly hint: string | null;

  constructor(code: TypeErrorCode, message: string, span: Span, hint: string | null = null) {
    const loc = `${span.start.line}:${span.start.col}`;
    const suffix = hint ? `\n  hint: ${hint}` : "";
    super(`[${code}] ${loc}: ${message}${suffix}`);
    this.name = "TautTypeError";
    this.code = code;
    this.span = span;
    this.hint = hint;
  }
}

// ============================================================================
// Checked Semantic IR & Module Interface Definitions
// ============================================================================

export interface DomainDef {
  readonly kind: "DomainDef";
  readonly moduleName: string;
  readonly name: string;
  readonly isPub: boolean;
  readonly base: DomainBaseTy;
  readonly min: bigint;
  readonly max: bigint;
  readonly hasZero: boolean;
  readonly decl: DomainDecl;
}

export interface OpaqueDef {
  readonly kind: "OpaqueDef";
  readonly moduleName: string;
  readonly name: string;
  readonly isPub: boolean;
  readonly typeParams: readonly string[];
  readonly baseType: Ty | null;
  readonly decl: OpaqueTypeDecl;
}

export interface StructDef {
  readonly kind: "StructDef";
  readonly moduleName: string;
  readonly name: string;
  readonly isPub: boolean;
  readonly typeParams: readonly string[];
  readonly fields: ReadonlyMap<string, Ty>;
  readonly fieldOrder: readonly string[];
  readonly decl: StructDecl;
}

export interface AdtDef {
  readonly kind: "AdtDef";
  readonly moduleName: string;
  readonly name: string;
  readonly isPub: boolean;
  readonly isOpen: boolean;
  readonly typeParams: readonly string[];
  readonly variants: ReadonlyMap<string, VariantShape>;
  readonly decl: AdtDecl | null;
}

export interface ErrorDef {
  readonly kind: "ErrorDef";
  readonly moduleName: string;
  readonly name: string;
  readonly isPub: boolean;
  readonly variants: ReadonlyMap<string, VariantShape>;
  readonly decl: ErrorDecl;
}

export interface FnParamSig {
  readonly name: string;
  readonly positional: boolean;
  readonly type: Ty;
}

export interface FnSig {
  readonly moduleName: string;
  readonly name: string;
  readonly isPub: boolean;
  readonly isExport: boolean;
  readonly isCommutative: boolean;
  readonly isContractOnly: boolean;
  readonly hasRequires: boolean;
  readonly typeParams: readonly string[];
  readonly whereBounds: ReadonlyMap<string, readonly string[]>;
  readonly params: readonly FnParamSig[];
  readonly returnType: Ty;
  readonly fails: readonly ErrorTy[];
  readonly uses: readonly string[];
}

export interface NarrowingObligation {
  readonly expr: Expr;
  readonly targetDomain: DomainTy;
  /** Full root target `Ty` passed to `assertAssignable` (R1/S1). */
  readonly targetExprTy?: Ty;
  readonly path?: string;
  readonly role?: "param" | "return" | "value";
  readonly span: Span;
}

export interface OpaqueObligation {
  readonly expr: Expr;
  readonly targetOpaque: OpaqueTy;
  /** Full root target `Ty` passed to `assertAssignable` (R1/S1). */
  readonly targetExprTy?: Ty;
  readonly path?: string;
  readonly span: Span;
}

export interface ModuleInterface {
  readonly moduleName: string;
  readonly realm: Realm | null;
  readonly effectiveRealm: Realm;
  readonly domains: ReadonlyMap<string, DomainDef>;
  readonly opaques: ReadonlyMap<string, OpaqueDef>;
  readonly structs: ReadonlyMap<string, StructDef>;
  readonly adts: ReadonlyMap<string, AdtDef>;
  readonly errors: ReadonlyMap<string, ErrorDef>;
  readonly fns: ReadonlyMap<string, FnSig>;
  readonly values: ReadonlyMap<string, { readonly isPub: boolean; readonly type: Ty }>;
  /** Optional nominal capabilities exported by this module (capName -> allowed realms). */
  readonly capabilities?: ReadonlyMap<string, readonly Realm[]>;
}

export interface CheckedModule {
  readonly module: Module;
  readonly iface: ModuleInterface;
  readonly exprTypes: ReadonlyMap<Expr, Ty>;
  readonly compiledMatches: ReadonlyMap<MatchExpr | TryExpr, CompiledMatch>;
  readonly narrowings: readonly NarrowingObligation[];
  readonly opaqueObligations: readonly OpaqueObligation[];
  readonly fnSigs: ReadonlyMap<FnDecl, FnSig>;
  readonly topLevelLetOrder?: readonly string[];
  readonly letTypes?: ReadonlyMap<LetStmt, Ty>;
}

export interface CheckedProgram {
  readonly modules: ReadonlyMap<string, CheckedModule>;
  readonly order: readonly string[];
}

// ============================================================================
// Primitive Type Constants & Formatting
// ============================================================================

export const TY_INT: Ty = { kind: "Int" };
export const TY_INT32: Ty = { kind: "Int32" };
export const TY_WRAP_INT32: Ty = { kind: "WrapInt32" };
export const TY_BIGINT: Ty = { kind: "BigInt" };
export const TY_FLOAT64: Ty = { kind: "Float64" };
export const TY_FINITE_FLOAT: Ty = { kind: "FiniteFloat" };
export const TY_BOOL: Ty = { kind: "Bool" };
export const TY_TEXT: Ty = { kind: "Text" };
export const TY_UNIT: Ty = { kind: "Unit" };
export const TY_NEVER: Ty = { kind: "Never" };
export const TY_ROUNDING_MODE: Ty = { kind: "RoundingMode" };

export function makeOutcomeTy(okTy: Ty, errTy: Ty): AdtTy {
  return {
    kind: "Adt",
    moduleName: "Core",
    name: "Outcome",
    args: [okTy, errTy],
    isOpen: false,
  };
}

export function makeArrayBuilderTy(elemTy: Ty): OpaqueTy {
  return {
    kind: "Opaque",
    moduleName: "Core.ArrayBuilder",
    name: "ArrayBuilder",
    args: [elemTy],
  };
}

function isArrayBuilderTy(ty: Ty): ty is OpaqueTy & { readonly moduleName: "Core.ArrayBuilder"; readonly name: "ArrayBuilder" } {
  return ty.kind === "Opaque" && ty.moduleName === "Core.ArrayBuilder" && ty.name === "ArrayBuilder" && ty.args.length === 1;
}

function isInferVar(ty: Ty): ty is { readonly kind: "TypeVar"; readonly name: string; readonly inference: true } {
  return ty.kind === "TypeVar" && ty.inference === true;
}

function containsInferVar(ty: Ty, visited?: Set<Ty>): boolean {
  switch (ty.kind) {
    case "TypeVar":
      return ty.inference === true;
    case "Array":
      return containsInferVar(ty.element, visited);
    case "Tuple": {
      const seen = visited ?? new Set<Ty>();
      if (seen.has(ty)) return false;
      seen.add(ty);
      return ty.elements.some((e) => containsInferVar(e, seen));
    }
    case "Record": {
      const seen = visited ?? new Set<Ty>();
      if (seen.has(ty)) return false;
      seen.add(ty);
      for (const v of ty.fields.values()) {
        if (containsInferVar(v, seen)) return true;
      }
      return false;
    }
    case "Opaque":
    case "Struct":
    case "Adt": {
      if (ty.args.length === 0) return false;
      const seen = visited ?? new Set<Ty>();
      if (seen.has(ty)) return false;
      seen.add(ty);
      return ty.args.some((a) => containsInferVar(a, seen));
    }
    case "Fn": {
      const seen = visited ?? new Set<Ty>();
      if (seen.has(ty)) return false;
      seen.add(ty);
      return ty.params.some((p) => containsInferVar(p, seen)) || containsInferVar(ty.returnType, seen);
    }
    case "Secret":
      return containsInferVar(ty.inner, visited);
    default:
      return false;
  }
}

export function formatType(ty: Ty): string {
  switch (ty.kind) {
    case "Int":
    case "Int32":
    case "WrapInt32":
    case "BigInt":
    case "Float64":
    case "FiniteFloat":
    case "Bool":
    case "Text":
    case "Never":
    case "RoundingMode":
      return ty.kind;
    case "Unit":
      return "()";
    case "Decimal53":
      return `Decimal53(${ty.scale})`;
    case "DecimalBig":
      return `DecimalBig(${ty.scale})`;
    case "Domain":
      return ty.unnarrowed ? `${ty.name}~` : ty.name;
    case "Opaque":
    case "Struct":
    case "Adt":
      return ty.args.length === 0
        ? ty.name
        : `${ty.name}(${ty.args.map(formatType).join(", ")})`;
    case "Error":
      return ty.name;
    case "ErrorSet":
      return `{ ${ty.errors.map((e) => e.name).join(", ")} }`;
    case "Array":
      return `Array(${formatType(ty.element)})`;
    case "Tuple":
      return `(${ty.elements.map(formatType).join(", ")})`;
    case "Record":
      return `{ ${[...ty.fields.entries()].map(([k, v]) => `${k}: ${formatType(v)}`).join(", ")} }`;
    case "Fn":
      return `fn(${ty.params.map(formatType).join(", ")}) -> ${formatType(ty.returnType)}`;
    case "TypeVar":
      return ty.name;
    case "Secret":
      return `Secret(${formatType(ty.inner)})`;
  }
}

function errorKey(err: ErrorTy): string {
  return `${err.moduleName}.${err.name}`;
}

function canonicalizeFails(errors: readonly ErrorTy[]): ErrorTy[] {
  const unique = new Map<string, ErrorTy>();
  for (const e of errors) {
    unique.set(errorKey(e), e);
  }
  return [...unique.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, v]) => v);
}

function canonicalizeUses(uses: readonly string[]): string[] {
  return [...new Set(uses)].sort();
}

function normalizeErrorSet(errors: readonly ErrorTy[]): Ty {
  const sorted = canonicalizeFails(errors);
  if (sorted.length === 0) return TY_NEVER;
  if (sorted.length === 1) return sorted[0]!;
  return { kind: "ErrorSet", errors: sorted };
}

function domainBaseToTy(base: DomainBaseTy): Ty {
  switch (base.kind) {
    case "Int":
      return TY_INT;
    case "Int32":
      return TY_INT32;
    case "BigInt":
      return TY_BIGINT;
    case "Decimal53":
      return { kind: "Decimal53", scale: base.scale };
    case "DecimalBig":
      return { kind: "DecimalBig", scale: base.scale };
  }
}

function isIntegerBase(
  base: DomainBaseTy,
): base is Extract<DomainBaseTy, { readonly kind: "Int" | "Int32" | "BigInt" }> {
  return base.kind === "Int" || base.kind === "Int32" || base.kind === "BigInt";
}

function isDecimalBase(
  base: DomainBaseTy,
): base is Extract<DomainBaseTy, { readonly kind: "Decimal53" | "DecimalBig" }> {
  return base.kind === "Decimal53" || base.kind === "DecimalBig";
}

function substituteTy(
  ty: Ty,
  subst: ReadonlyMap<string, Ty>,
  memo: Map<Ty, Ty> = new Map(),
): Ty {
  if (subst.size === 0) return ty;
  const cached = memo.get(ty);
  if (cached !== undefined) return cached;
  let result: Ty = ty;
  switch (ty.kind) {
    case "TypeVar":
      result = subst.get(ty.name) ?? ty;
      break;
    case "Array": {
      const el = substituteTy(ty.element, subst, memo);
      result = el === ty.element ? ty : { kind: "Array", element: el };
      break;
    }
    case "Tuple": {
      let changed = false;
      const elems = ty.elements.map((e) => {
        const ne = substituteTy(e, subst, memo);
        if (ne !== e) changed = true;
        return ne;
      });
      result = changed ? { kind: "Tuple", elements: elems } : ty;
      break;
    }
    case "Record": {
      let changed = false;
      const m = new Map<string, Ty>();
      for (const [k, v] of ty.fields) {
        const nv = substituteTy(v, subst, memo);
        if (nv !== v) changed = true;
        m.set(k, nv);
      }
      result = changed ? { kind: "Record", fields: m } : ty;
      break;
    }
    case "Opaque":
    case "Struct":
    case "Adt": {
      if (ty.args.length === 0) {
        result = ty;
        break;
      }
      let changed = false;
      const args = ty.args.map((a) => {
        const na = substituteTy(a, subst, memo);
        if (na !== a) changed = true;
        return na;
      });
      result = changed ? { ...ty, args } : ty;
      break;
    }
    case "Fn": {
      let changed = false;
      const params = ty.params.map((p) => {
        const np = substituteTy(p, subst, memo);
        if (np !== p) changed = true;
        return np;
      });
      const ret = substituteTy(ty.returnType, subst, memo);
      if (ret !== ty.returnType) changed = true;
      result = changed ? { ...ty, params, returnType: ret } : ty;
      break;
    }
    case "Secret": {
      const inner = substituteTy(ty.inner, subst, memo);
      result = inner === ty.inner ? ty : { kind: "Secret", inner };
      break;
    }
    default:
      result = ty;
      break;
  }
  memo.set(ty, result);
  return result;
}

function collectTypeVars(ty: Ty, out: Set<string>): void {
  switch (ty.kind) {
    case "TypeVar":
      if (!ty.inference) out.add(ty.name);
      return;
    case "Array":
      collectTypeVars(ty.element, out);
      return;
    case "Tuple":
      for (const e of ty.elements) collectTypeVars(e, out);
      return;
    case "Record":
      for (const v of ty.fields.values()) collectTypeVars(v, out);
      return;
    case "Opaque":
    case "Struct":
    case "Adt":
      for (const a of ty.args) collectTypeVars(a, out);
      return;
    case "Fn":
      for (const p of ty.params) collectTypeVars(p, out);
      collectTypeVars(ty.returnType, out);
      return;
    case "Secret":
      collectTypeVars(ty.inner, out);
      return;
    default:
      return;
  }
}

function joinGenericDomains(a: Ty, b: Ty, memo: WeakMap<Ty, WeakMap<Ty, Ty>> = new WeakMap()): Ty {
  if (a === b) return a;
  if (a.kind === "Domain" && b.kind === "Domain" && a.moduleName === b.moduleName && a.name === b.name) {
    // S5 (consistent with H3/S1 committed tests): Symmetrically prefer narrowed `D` over `D~`
    // so `tri(x: a - b, y: a, z: a)` == `tri(x: a, y: a - b, z: a)` AND `snd(W([a]), W([a - b]))` ==
    // `snd(W([a - b]), W([a]))` AND `Array.concat(xs, ys: [a - b])` ALL narrow & trap symmetrically!
    return a.unnarrowed && !b.unnarrowed ? b : a;
  }
  if (a.kind !== b.kind) return a;
  let mb = memo.get(a);
  if (mb !== undefined) {
    const c = mb.get(b);
    if (c !== undefined) return c;
  } else {
    mb = new WeakMap();
    memo.set(a, mb);
  }
  let res: Ty = a;
  if (a.kind === "Array" && b.kind === "Array") {
    const el = joinGenericDomains(a.element, b.element, memo);
    res = el === a.element ? a : { kind: "Array", element: el };
  } else if (a.kind === "Tuple" && b.kind === "Tuple" && a.elements.length === b.elements.length) {
    let changed = false;
    const elems = a.elements.map((e, i) => {
      const j = joinGenericDomains(e, b.elements[i]!, memo);
      if (j !== e) changed = true;
      return j;
    });
    res = changed ? { kind: "Tuple", elements: elems } : a;
  } else if (a.kind === "Record" && b.kind === "Record" && a.fields.size === b.fields.size) {
    let changed = false;
    const fields = new Map<string, Ty>();
    for (const [k, v] of a.fields) {
      const bv = b.fields.get(k);
      if (bv === undefined) {
        fields.set(k, v);
        continue;
      }
      const j = joinGenericDomains(v, bv, memo);
      if (j !== v) changed = true;
      fields.set(k, j);
    }
    res = changed ? { kind: "Record", fields } : a;
  } else if (
    (a.kind === "Adt" || a.kind === "Struct" || a.kind === "Opaque") &&
    a.moduleName === (b as typeof a).moduleName &&
    a.name === (b as typeof a).name &&
    a.args.length === (b as typeof a).args.length
  ) {
    let changed = false;
    const args = a.args.map((t, i) => {
      const j = joinGenericDomains(t, (b as typeof a).args[i]!, memo);
      if (j !== t) changed = true;
      return j;
    });
    res = changed ? { ...a, args } : a;
  }
  mb.set(b, res);
  return res;
}

function unifyGeneric(
  pattern: Ty,
  actual: Ty,
  subst: Map<string, Ty>,
  seen: WeakMap<Ty, WeakSet<Ty>> = new WeakMap(),
  joinDomains = false,
): boolean {
  // Never bind an inference var to another outer inference var
  if (isInferVar(actual)) return true;

  if (pattern.kind === "TypeVar") {
    // N1: ONLY inference variables may be unified; rigid TypeVars match ONLY themselves!
    if (!pattern.inference) {
      return actual.kind === "TypeVar" && !actual.inference && pattern.name === actual.name;
    }
    const existing = subst.get(pattern.name);
    if (existing === undefined || existing.kind === "Never") {
      subst.set(pattern.name, actual);
      return true;
    }
    if (actual.kind === "Never") return true;
    // L1: Resolve chains of inference variables symmetrically (e.g. `pair(x: None, y: Some(1))`)!
    if (isInferVar(existing)) {
      subst.set(pattern.name, actual);
      subst.set(existing.name, actual);
      return true;
    }
    if (
      existing.kind === "Domain" &&
      actual.kind === "Domain" &&
      existing.moduleName === actual.moduleName &&
      existing.name === actual.name
    ) {
      // S5: Symmetrically join narrowed `D` over `D~` across generic arguments!
      if (joinDomains && existing.unnarrowed && !actual.unnarrowed) {
        subst.set(pattern.name, actual);
      }
      return true;
    }
    if (joinDomains && existing.kind === "Fn" && actual.kind === "Fn") {
      // Merge type-level captured regions when unifying `Fn` inference bindings (S3)
      if (
        (existing.capturedRegions?.size ?? 0) > 0 ||
        (actual.capturedRegions?.size ?? 0) > 0
      ) {
        const merged = new Set<number>(existing.capturedRegions);
        if (actual.capturedRegions !== undefined) {
          for (const r of actual.capturedRegions) merged.add(r);
        }
        if (typeEqualsStrict(existing, actual)) {
          subst.set(pattern.name, { ...existing, capturedRegions: merged });
          return true;
        }
      }
    }
    if (typeEqualsStrict(existing, actual)) {
      if (joinDomains) {
        const joined = joinGenericDomains(existing, actual);
        if (joined !== existing) subst.set(pattern.name, joined);
      }
      return true;
    }
    // B2: Allow structural unification of existing compound bindings (e.g. `Opt(?none_0)` + `Opt(Int)`)
    // when joining generic arguments across calls like `pair(x: None, y: Some(1))`, and rebind with the
    // substituted result so unresolved inner inference vars never leak out!
    if (
      joinDomains &&
      existing.kind === actual.kind &&
      (containsInferVar(existing) || containsInferVar(actual)) &&
      unifyGeneric(existing, actual, subst, seen, true)
    ) {
      subst.set(pattern.name, joinGenericDomains(substituteTy(existing, subst), actual));
      return true;
    }
    // S5: Check equality ignoring Domain.unnarrowed when joining generic args
    if (joinDomains) {
      const ja = joinGenericDomains(existing, actual);
      const jb = joinGenericDomains(actual, existing);
      if (typeEqualsStrict(ja, jb)) {
        subst.set(pattern.name, ja);
        return true;
      }
    }
    return false;
  }
  if (pattern === actual) return true;
  if (actual.kind === "Never") return true;
  if (pattern.kind !== actual.kind) return false;
  // R5: Memoize compound `(pattern, actual)` pairs so 22-level shared tuple DAGs unify in O(V+E)!
  let seenB = seen.get(pattern);
  if (seenB !== undefined && seenB.has(actual)) return true;
  if (seenB === undefined) {
    seenB = new WeakSet();
    seen.set(pattern, seenB);
  }
  seenB.add(actual);
  switch (pattern.kind) {
    case "Domain": {
      const ad = actual as DomainTy;
      return pattern.moduleName === ad.moduleName && pattern.name === ad.name;
    }
    case "Array":
      return unifyGeneric(pattern.element, (actual as typeof pattern).element, subst, seen, joinDomains);
    case "Tuple": {
      const at = actual as typeof pattern;
      return (
        pattern.elements.length === at.elements.length &&
        pattern.elements.every((e, i) => unifyGeneric(e, at.elements[i]!, subst, seen, joinDomains))
      );
    }
    case "Record": {
      // N3: Record unification so `{ x: a }` binds `a` and checks `where` bounds!
      const ar = actual as typeof pattern;
      if (pattern.fields.size !== ar.fields.size) return false;
      for (const [k, pv] of pattern.fields) {
        const av = ar.fields.get(k);
        if (av === undefined || !unifyGeneric(pv, av, subst, seen, joinDomains)) return false;
      }
      return true;
    }
    case "Adt":
    case "Struct":
    case "Opaque": {
      const aa = actual as typeof pattern;
      return (
        pattern.moduleName === aa.moduleName &&
        pattern.name === aa.name &&
        pattern.args.length === aa.args.length &&
        pattern.args.every((a, i) => unifyGeneric(a, aa.args[i]!, subst, seen, joinDomains))
      );
    }
    case "Fn": {
      const af = actual as typeof pattern;
      return (
        pattern.params.length === af.params.length &&
        pattern.params.every((p, i) => unifyGeneric(p, af.params[i]!, subst, seen, joinDomains)) &&
        unifyGeneric(pattern.returnType, af.returnType, subst, seen, joinDomains)
      );
    }
    case "Secret":
      return unifyGeneric(pattern.inner, (actual as typeof pattern).inner, subst, seen, joinDomains);
    default:
      return typeEqualsStrict(pattern, actual);
  }
}

// ============================================================================
// Built-in Core Standard Library Interfaces
// ============================================================================

function makeBuiltinFn(
  moduleName: string,
  name: string,
  params: readonly FnParamSig[],
  returnType: Ty,
  opts: {
    isCommutative?: boolean;
    isContractOnly?: boolean;
    typeParams?: readonly string[];
    whereBounds?: ReadonlyMap<string, readonly string[]>;
  } = {},
): FnSig {
  const tvars = new Set<string>(opts.typeParams ?? []);
  for (const p of params) collectTypeVars(p.type, tvars);
  collectTypeVars(returnType, tvars);
  return {
    moduleName,
    name,
    isPub: true,
    isExport: false,
    isCommutative: opts.isCommutative ?? false,
    isContractOnly: opts.isContractOnly ?? false,
    hasRequires: false,
    typeParams: [...tvars],
    whereBounds: opts.whereBounds ?? new Map(),
    params,
    returnType,
    fails: [],
    uses: [],
  };
}

function createCoreStdlibRegistry(): Map<string, ModuleInterface> {
  const reg = new Map<string, ModuleInterface>();
  const tvA: Ty = { kind: "TypeVar", name: "a" };
  const tvB: Ty = { kind: "TypeVar", name: "b" };
  const arrA: Ty = { kind: "Array", element: tvA };
  const arrB: Ty = { kind: "Array", element: tvB };

  // Core.Text
  reg.set("Core.Text", {
    moduleName: "Core.Text",
    realm: "shared",
    effectiveRealm: "shared",
    domains: new Map(),
    opaques: new Map(),
    structs: new Map(),
    adts: new Map(),
    errors: new Map(),
    fns: new Map([
      ["is_empty", makeBuiltinFn("Core.Text", "is_empty", [{ name: "s", positional: true, type: TY_TEXT }], TY_BOOL)],
      ["utf16_len", makeBuiltinFn("Core.Text", "utf16_len", [{ name: "s", positional: true, type: TY_TEXT }], TY_INT)],
      ["utf8_byte_len", makeBuiltinFn("Core.Text", "utf8_byte_len", [{ name: "s", positional: true, type: TY_TEXT }], TY_INT)],
      ["scalar_count", makeBuiltinFn("Core.Text", "scalar_count", [{ name: "s", positional: true, type: TY_TEXT }], TY_INT)],
      [
        "compare_scalar",
        makeBuiltinFn(
          "Core.Text",
          "compare_scalar",
          [
            { name: "lhs", positional: false, type: TY_TEXT },
            { name: "rhs", positional: false, type: TY_TEXT },
          ],
          TY_INT,
        ),
      ],
      [
        "compare_utf16",
        makeBuiltinFn(
          "Core.Text",
          "compare_utf16",
          [
            { name: "lhs", positional: false, type: TY_TEXT },
            { name: "rhs", positional: false, type: TY_TEXT },
          ],
          TY_INT,
        ),
      ],
    ]),
    values: new Map(),
  });

  // Core.Array (fold / sum_by / prefix_sum_by also have specialized bidirectional handlers)
  reg.set("Core.Array", {
    moduleName: "Core.Array",
    realm: "shared",
    effectiveRealm: "shared",
    domains: new Map(),
    opaques: new Map(),
    structs: new Map(),
    adts: new Map(),
    errors: new Map(),
    fns: new Map([
      ["len", makeBuiltinFn("Core.Array", "len", [{ name: "xs", positional: true, type: arrA }], TY_INT)],
      [
        "get",
        makeBuiltinFn(
          "Core.Array",
          "get",
          [
            { name: "xs", positional: true, type: arrA },
            { name: "i", positional: true, type: TY_INT },
          ],
          tvA,
        ),
      ],
      [
        "set",
        makeBuiltinFn(
          "Core.Array",
          "set",
          [
            { name: "xs", positional: true, type: arrA },
            { name: "i", positional: true, type: TY_INT },
            { name: "value", positional: false, type: tvA },
          ],
          arrA,
        ),
      ],
      [
        "push",
        makeBuiltinFn(
          "Core.Array",
          "push",
          [
            { name: "xs", positional: true, type: arrA },
            { name: "value", positional: false, type: tvA },
          ],
          arrA,
        ),
      ],
      [
        "concat",
        makeBuiltinFn(
          "Core.Array",
          "concat",
          [
            { name: "xs", positional: true, type: arrA },
            { name: "ys", positional: false, type: arrA },
          ],
          arrA,
        ),
      ],
      [
        "slice",
        makeBuiltinFn(
          "Core.Array",
          "slice",
          [
            { name: "xs", positional: true, type: arrA },
            { name: "start", positional: false, type: TY_INT },
            { name: "end", positional: false, type: TY_INT },
          ],
          arrA,
        ),
      ],
      [
        "map",
        makeBuiltinFn(
          "Core.Array",
          "map",
          [
            { name: "xs", positional: true, type: arrA },
            {
              name: "f",
              positional: true,
              type: { kind: "Fn", params: [tvA], returnType: tvB, fails: [], uses: [] },
            },
          ],
          arrB,
        ),
      ],
      [
        "count_by",
        makeBuiltinFn(
          "Core.Array",
          "count_by",
          [
            { name: "xs", positional: true, type: arrA },
            {
              name: "f",
              positional: true,
              type: { kind: "Fn", params: [tvA], returnType: TY_BOOL, fails: [], uses: [] },
            },
          ],
          TY_INT,
        ),
      ],
      [
        "all",
        makeBuiltinFn(
          "Core.Array",
          "all",
          [
            { name: "xs", positional: true, type: arrA },
            {
              name: "f",
              positional: true,
              type: { kind: "Fn", params: [tvA], returnType: TY_BOOL, fails: [], uses: [] },
            },
          ],
          TY_BOOL,
        ),
      ],
      [
        "contains",
        makeBuiltinFn(
          "Core.Array",
          "contains",
          [
            { name: "xs", positional: true, type: arrA },
            { name: "x", positional: true, type: tvA },
          ],
          TY_BOOL,
          { whereBounds: new Map([["a", ["Eq"]]]) },
        ),
      ],
    ]),
    values: new Map([["MAX_LEN", { isPub: true, type: TY_INT }]]),
  });

  // Core.ArrayBuilder (scoped builder for `Array.build`)
  const builderA: Ty = makeArrayBuilderTy(tvA);
  reg.set("Core.ArrayBuilder", {
    moduleName: "Core.ArrayBuilder",
    realm: "shared",
    effectiveRealm: "shared",
    domains: new Map(),
    opaques: new Map(),
    structs: new Map(),
    adts: new Map(),
    errors: new Map(),
    fns: new Map([
      [
        "push",
        makeBuiltinFn(
          "Core.ArrayBuilder",
          "push",
          [
            { name: "b", positional: true, type: builderA },
            { name: "item", positional: true, type: tvA },
          ],
          TY_UNIT,
        ),
      ],
      [
        "len",
        makeBuiltinFn(
          "Core.ArrayBuilder",
          "len",
          [{ name: "b", positional: true, type: builderA }],
          TY_INT,
        ),
      ],
    ]),
    values: new Map(),
  });

  // Core.Decimal (mul_int / mul / div have specialized polymorphic scale-checking handlers)
  reg.set("Core.Decimal", {
    moduleName: "Core.Decimal",
    realm: "shared",
    effectiveRealm: "shared",
    domains: new Map(),
    opaques: new Map(),
    structs: new Map(),
    adts: new Map(),
    errors: new Map(),
    fns: new Map(),
    values: new Map(),
  });

  // Core.Int & Core.Int32 & Core.Float64
  reg.set("Core.Int", {
    moduleName: "Core.Int",
    realm: "shared",
    effectiveRealm: "shared",
    domains: new Map(),
    opaques: new Map(),
    structs: new Map(),
    adts: new Map(),
    errors: new Map(),
    fns: new Map([
      [
        "div_euclid",
        makeBuiltinFn(
          "Core.Int",
          "div_euclid",
          [
            { name: "lhs", positional: false, type: TY_INT },
            { name: "rhs", positional: false, type: TY_INT },
          ],
          TY_INT,
        ),
      ],
      [
        "rem_euclid",
        makeBuiltinFn(
          "Core.Int",
          "rem_euclid",
          [
            { name: "lhs", positional: false, type: TY_INT },
            { name: "rhs", positional: false, type: TY_INT },
          ],
          TY_INT,
        ),
      ],
    ]),
    values: new Map([
      ["MIN", { isPub: true, type: TY_INT }],
      ["MAX", { isPub: true, type: TY_INT }],
    ]),
  });

  reg.set("Core.Int32", {
    moduleName: "Core.Int32",
    realm: "shared",
    effectiveRealm: "shared",
    domains: new Map(),
    opaques: new Map(),
    structs: new Map(),
    adts: new Map(),
    errors: new Map(),
    fns: new Map(),
    values: new Map([
      ["MIN", { isPub: true, type: TY_INT32 }],
      ["MAX", { isPub: true, type: TY_INT32 }],
    ]),
  });

  reg.set("Core.Float64", {
    moduleName: "Core.Float64",
    realm: "shared",
    effectiveRealm: "shared",
    domains: new Map(),
    opaques: new Map(),
    structs: new Map(),
    adts: new Map(),
    errors: new Map(),
    fns: new Map([
      [
        "total_cmp",
        makeBuiltinFn(
          "Core.Float64",
          "total_cmp",
          [
            { name: "lhs", positional: false, type: TY_FLOAT64 },
            { name: "rhs", positional: false, type: TY_FLOAT64 },
          ],
          TY_INT,
        ),
      ],
    ]),
    values: new Map(),
  });

  return reg;
}

const BUILTIN_TYPE_NAMES: ReadonlySet<string> = new Set([
  "Int",
  "Int32",
  "WrapInt32",
  "BigInt",
  "Decimal53",
  "DecimalBig",
  "Float64",
  "FiniteFloat",
  "Bool",
  "Text",
  "Never",
  "RoundingMode",
  "Array",
  "ArrayBuilder",
  "Secret",
  "Outcome",
]);

const VALID_TRAITS: ReadonlySet<string> = new Set(["Eq", "Ord", "Hash", "Debug"]);

const BUILTIN_CAPABILITIES: ReadonlyMap<string, readonly Realm[]> = new Map<string, readonly Realm[]>([
  ["Async", ["shared", "server", "client"]],
  ["Clock", ["shared", "server", "client"]],
  ["Random", ["shared", "server", "client"]],
  ["Write", ["shared", "server", "client"]],
  ["NonIdempotent", ["shared", "server", "client"]],
  ["HostIntl", ["client", "server"]],
  ["Http", ["server", "client"]],
  ["Console", ["server", "client"]],
  ["Db", ["server"]],
  ["Fs", ["server"]],
  ["Env", ["server"]],
  ["Dom", ["client"]],
]);

// ============================================================================
// Realm Compatibility (SPEC §5.1 — Fail-Closed)
// ============================================================================

export function effectiveRealm(realm: Realm | null): Realm {
  // Omitted realm fails closed as non-client-importable (`server`).
  return realm ?? "server";
}

export function isRealmImportAllowed(importer: Realm | null, imported: Realm | null): boolean {
  const from = effectiveRealm(importer);
  const to = effectiveRealm(imported);
  if (from === "shared") return to === "shared";
  if (from === "client") return to === "shared" || to === "client";
  // from === "server"
  return to === "shared" || to === "server";
}

// ============================================================================
// Typechecker Implementation
// ============================================================================

type Variance = "Bivariant" | "Covariant" | "Contravariant" | "Invariant";

function combineVariance(a: Variance, b: Variance): Variance {
  if (a === "Bivariant") return b;
  if (b === "Bivariant") return a;
  if (a === b) return a;
  return "Invariant";
}

function flipVariance(v: Variance): Variance {
  if (v === "Covariant") return "Contravariant";
  if (v === "Contravariant") return "Covariant";
  return v;
}

function composeVariance(outer: Variance, inner: Variance): Variance {
  if (outer === "Bivariant" || inner === "Bivariant") return "Bivariant";
  if (outer === "Invariant" || inner === "Invariant") return "Invariant";
  if (outer === "Covariant") return inner;
  return flipVariance(inner);
}

function isArithOp(op: string): boolean {
  return op === "+" || op === "-" || op === "*" || op === "/" || op === "%";
}

interface LocalScope {
  readonly parent: LocalScope | null;
  readonly bindings: Map<string, Ty>;
}

interface FnContext {
  readonly returnType: Ty;
  readonly fails: readonly ErrorTy[];
  readonly failsKeys: ReadonlySet<string>;
  readonly uses: ReadonlySet<string>;
}

export class ModuleTypechecker implements PatternTypeLookup {
  private readonly mod: Module;
  private readonly moduleName: string;
  private readonly registry: ReadonlyMap<string, ModuleInterface>;

  /** Imported modules keyed by full path (`Billing.Ledger`). */
  private readonly importedByFullPath = new Map<string, ModuleInterface>();
  /** Imported modules keyed by leaf name (`Ledger`), or `null` when ambiguous across 2+ imports. */
  private readonly importedByLeaf = new Map<string, ModuleInterface | null>();

  private readonly domains = new Map<string, DomainDef>();
  private readonly opaques = new Map<string, OpaqueDef>();
  private readonly structs = new Map<string, StructDef>();
  private readonly adts = new Map<string, AdtDef>();
  private readonly errors = new Map<string, ErrorDef>();
  private readonly fns = new Map<string, FnSig>();
  private readonly values = new Map<string, { readonly isPub: boolean; readonly type: Ty }>();

  /** Side tables emitted in CheckedModule. */
  private readonly exprTypes = new Map<Expr, Ty>();
  private readonly compiledMatches = new Map<MatchExpr | TryExpr, CompiledMatch>();
  private readonly narrowings: NarrowingObligation[] = [];
  private readonly opaqueObligations: OpaqueObligation[] = [];
  private readonly fnSigs = new Map<FnDecl, FnSig>();
  private readonly letTypes = new Map<LetStmt, Ty>();
  private topLevelLetOrder: readonly string[] = [];

  /** Performance caches & inference/obligation tracking. */
  private declsResolved = false;
  private inferCounter = 0;
  private nextBuilderRegion = 0;
  private readonly builderInferMap = new Map<string, Ty>();
  private readonly builderInferSeed = new Map<string, Ty>();
  private readonly builderRegionIds = new WeakMap<Ty, ReadonlySet<number>>();
  private readonly exprCapturedRegions = new WeakMap<Expr, Set<number>>();
  private readonly lambdaRegionStack: Set<number>[] = [];
  private readonly varCapturedRegions = new WeakMap<LocalScope, Map<string, Set<number>>>();
  private readonly variantsCache = new WeakMap<Ty, readonly ResolvedVariantInfo[] | null>();
  private readonly structFieldsCache = new WeakMap<StructTy, ReadonlyMap<string, Ty> | null>();
  private readonly varianceCache = new Map<string, { readonly variances: readonly Variance[]; readonly underFn: readonly boolean[] }>();
  private readonly closedSumCache = new Map<string, NominalClosedSumInfo>();
  /** B3: Region provenance attached to nominal `Struct`/`Adt`/`Opaque` values carrying capturing closures. */
  private readonly nominalCapturedRegions = new WeakMap<Ty, ReadonlySet<number>>();
  private readonly recordedNarrowingKeys = new WeakMap<Expr, Set<string>>();
  private readonly recordedOpaqueKeys = new WeakMap<Expr, Set<string>>();

  private inContract = false;
  private currentFn: FnContext | null = null;
  private currentTypeParams: ReadonlySet<string> = new Set();
  private currentWhereBounds: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  private activeTryErrors: ErrorTy[] | null = null;
  private propagatedFailsSeen = false;
  private awaitedAsyncSeen = false;

  constructor(mod: Module, registry: ReadonlyMap<string, ModuleInterface>) {
    this.mod = mod;
    this.moduleName = mod.header.name.segments.map((s) => s.name).join(".");
    this.registry = registry;
  }

  private freshInferVar(baseName: string): Extract<Ty, { kind: "TypeVar" }> {
    return { kind: "TypeVar", name: `?${baseName}#${++this.inferCounter}`, inference: true };
  }

  private instantiateTypeParams(typeParams: readonly string[]): {
    readonly paramToInfer: Map<string, Extract<Ty, { kind: "TypeVar" }>>;
    readonly subst: Map<string, Ty>;
  } {
    const paramToInfer = new Map<string, Extract<Ty, { kind: "TypeVar" }>>();
    const subst = new Map<string, Ty>();
    for (const tp of typeParams) {
      const iv = this.freshInferVar(tp);
      paramToInfer.set(tp, iv);
      subst.set(tp, iv);
    }
    return { paramToInfer, subst };
  }

  private resolveBuilderInfer(ty: Ty): Ty {
    if (isInferVar(ty)) {
      return this.builderInferMap.get(ty.name) ?? ty;
    }
    return ty;
  }

  private lookupVarCapturedRegions(scope: LocalScope, name: string): Set<number> | undefined {
    let cur: LocalScope | null = scope;
    while (cur !== null) {
      if (cur.bindings.has(name)) {
        return this.varCapturedRegions.get(cur)?.get(name);
      }
      cur = cur.parent;
    }
    return undefined;
  }

  /** R2/S3: Type-level region collector (recursing through `ArrayBuilder`, `FnTy.capturedRegions`, and containers). */
  private collectTyRegions(ty: Ty, out: Set<number>, visited = new Set<Ty>()): void {
    if (visited.has(ty)) return;
    visited.add(ty);
    if (isArrayBuilderTy(ty)) {
      for (const r of this.builderRegionIds.get(ty) ?? [0]) out.add(r);
    }
    switch (ty.kind) {
      case "Array":
        this.collectTyRegions(ty.element, out, visited);
        return;
      case "Tuple":
        for (const e of ty.elements) this.collectTyRegions(e, out, visited);
        return;
      case "Record":
        for (const v of ty.fields.values()) this.collectTyRegions(v, out, visited);
        return;
      case "Struct":
      case "Adt":
      case "Opaque": {
        const nom = this.nominalCapturedRegions.get(ty);
        if (nom !== undefined) {
          for (const r of nom) out.add(r);
        }
        for (const a of ty.args) this.collectTyRegions(a, out, visited);
        return;
      }
      case "Error": {
        const nom = this.nominalCapturedRegions.get(ty);
        if (nom !== undefined) {
          for (const r of nom) out.add(r);
        }
        return;
      }
      case "Secret":
        this.collectTyRegions(ty.inner, out, visited);
        return;
      case "Fn":
        if (ty.capturedRegions !== undefined) {
          for (const r of ty.capturedRegions) out.add(r);
        }
        for (const p of ty.params) this.collectTyRegions(p, out, visited);
        this.collectTyRegions(ty.returnType, out, visited);
        return;
      default:
        return;
    }
  }

  private containsAnyArrayBuilder(ty: Ty, visited = new Set<Ty>()): boolean {
    if (isArrayBuilderTy(ty)) return true;
    if (visited.has(ty)) return false;
    visited.add(ty);
    switch (ty.kind) {
      case "Array":
        return this.containsAnyArrayBuilder(ty.element, visited);
      case "Tuple":
        return ty.elements.some((e) => this.containsAnyArrayBuilder(e, visited));
      case "Record":
        for (const v of ty.fields.values()) {
          if (this.containsAnyArrayBuilder(v, visited)) return true;
        }
        return false;
      case "Struct":
      case "Adt":
      case "Opaque": {
        const nom = this.nominalCapturedRegions.get(ty);
        if (nom !== undefined && nom.size > 0) return true;
        return ty.args.some((a) => this.containsAnyArrayBuilder(a, visited));
      }
      case "Error": {
        const nom = this.nominalCapturedRegions.get(ty);
        return nom !== undefined && nom.size > 0;
      }
      case "Secret":
        return this.containsAnyArrayBuilder(ty.inner, visited);
      case "Fn":
        return (
          (ty.capturedRegions !== undefined && ty.capturedRegions.size > 0) ||
          ty.params.some((p) => this.containsAnyArrayBuilder(p, visited)) ||
          this.containsAnyArrayBuilder(ty.returnType, visited)
        );
      default:
        return false;
    }
  }

  private collectExprCapturedRegions(expr: Expr, scope: LocalScope): Set<number> {
    const out = new Set<number>();
    const direct = this.exprCapturedRegions.get(expr);
    if (direct !== undefined) {
      for (const r of direct) out.add(r);
    }
    switch (expr.kind) {
      case "ParenExpr":
        for (const r of this.collectExprCapturedRegions(expr.inner, scope)) out.add(r);
        break;
      case "VarExpr": {
        const vr = this.lookupVarCapturedRegions(scope, expr.name);
        if (vr !== undefined) for (const r of vr) out.add(r);
        break;
      }
      case "TupleExpr":
      case "ArrayExpr":
        for (const e of expr.elements) {
          for (const r of this.collectExprCapturedRegions(e, scope)) out.add(r);
        }
        break;
      case "RecordLitExpr":
      case "StructLitExpr":
        if (expr.spread !== null) {
          for (const r of this.collectExprCapturedRegions(expr.spread, scope)) out.add(r);
        }
        for (const f of expr.fields) {
          for (const r of this.collectExprCapturedRegions(f.value, scope)) out.add(r);
        }
        break;
      case "IfExpr":
        for (const r of this.collectExprCapturedRegions(expr.thenBranch, scope)) out.add(r);
        if (expr.elseBranch !== null) {
          for (const r of this.collectExprCapturedRegions(expr.elseBranch, scope)) out.add(r);
        }
        break;
      case "BlockExpr":
        if (expr.tail !== null) {
          for (const r of this.collectExprCapturedRegions(expr.tail, scope)) out.add(r);
        }
        break;
      case "MatchExpr":
      case "TryExpr":
        for (const arm of expr.arms) {
          for (const r of this.collectExprCapturedRegions(arm.body, scope)) out.add(r);
        }
        break;
      case "CallExpr":
        for (const a of expr.args) {
          if (a.kind !== "FoldInvariantArg") {
            for (const r of this.collectExprCapturedRegions(a.value, scope)) out.add(r);
          }
        }
        break;
      default:
        break;
    }
    return out;
  }

  /** B3: Attaches captured builder regions onto a nominal type (cloning so shared defs stay clean). */
  private attachNominalRegions<T extends Ty>(ty: T, regions: ReadonlySet<number>): T {
    if (regions.size === 0) return ty;
    if (ty.kind === "Struct" || ty.kind === "Adt" || ty.kind === "Opaque" || ty.kind === "Error") {
      const existing = this.nominalCapturedRegions.get(ty);
      const merged = new Set<number>(existing);
      let added = false;
      for (const r of regions) {
        if (!merged.has(r)) {
          merged.add(r);
          added = true;
        }
      }
      if (!added && existing !== undefined) return ty;
      const cloned = { ...ty } as T;
      this.nominalCapturedRegions.set(cloned, merged);
      return cloned;
    }
    return ty;
  }

  /** B3: Collects `nominalCapturedRegions` anywhere inside `ty` without tainting unrelated sibling `Fn`s. */
  private collectNominalCapturedRegions(ty: Ty, out: Set<number>, visited = new Set<Ty>()): void {
    if (visited.has(ty)) return;
    visited.add(ty);
    switch (ty.kind) {
      case "Array":
        this.collectNominalCapturedRegions(ty.element, out, visited);
        return;
      case "Tuple":
        for (const e of ty.elements) this.collectNominalCapturedRegions(e, out, visited);
        return;
      case "Record":
        for (const v of ty.fields.values()) this.collectNominalCapturedRegions(v, out, visited);
        return;
      case "Struct":
      case "Adt":
      case "Opaque": {
        const nom = this.nominalCapturedRegions.get(ty);
        if (nom !== undefined) {
          for (const r of nom) out.add(r);
        }
        for (const a of ty.args) this.collectNominalCapturedRegions(a, out, visited);
        return;
      }
      case "Error": {
        const nom = this.nominalCapturedRegions.get(ty);
        if (nom !== undefined) {
          for (const r of nom) out.add(r);
        }
        return;
      }
      case "Secret":
        this.collectNominalCapturedRegions(ty.inner, out, visited);
        return;
      case "Fn":
        for (const p of ty.params) this.collectNominalCapturedRegions(p, out, visited);
        this.collectNominalCapturedRegions(ty.returnType, out, visited);
        return;
      default:
        return;
    }
  }

  private unionBuilderRegions<T extends Ty>(base: T, other: Ty, defaultBaseToZero = false): T {
    const rawA = this.builderRegionIds.get(base);
    const a = rawA ?? (defaultBaseToZero ? new Set<number>([0]) : undefined);
    const b = this.builderRegionIds.get(other) ?? new Set<number>([0]);
    if (a !== undefined && [...b].every((r) => a.has(r))) {
      if (rawA === undefined) {
        const cloned = { ...base };
        this.builderRegionIds.set(cloned, a);
        return cloned;
      }
      return base;
    }
    const cloned = { ...base };
    this.builderRegionIds.set(cloned, new Set([...(a ?? []), ...b]));
    return cloned;
  }

  /** B3: Structurally merges captured regions from `actual` onto `expected` whenever returning `expected`. */
  private mergeRegionsIntoExpected(
    expected: Ty,
    actual: Ty,
    memo: WeakMap<Ty, WeakMap<Ty, Ty>> = new WeakMap(),
  ): Ty {
    if (expected === actual) {
      const own = new Set<number>();
      this.collectTyRegions(expected, own);
      if (own.size === 0) return expected;
    }

    let mb = memo.get(expected);
    if (mb !== undefined) {
      const cached = mb.get(actual);
      if (cached !== undefined) return cached;
    }

    const actAll = new Set<number>();
    this.collectTyRegions(actual, actAll);
    if (actAll.size === 0) {
      if (mb === undefined) {
        mb = new WeakMap();
        memo.set(expected, mb);
      }
      mb.set(actual, expected);
      return expected;
    }
    if (mb === undefined) {
      mb = new WeakMap();
      memo.set(expected, mb);
    }

    let res: Ty = expected;
    if (isArrayBuilderTy(expected) && isArrayBuilderTy(actual)) {
      res = this.unionBuilderRegions(expected, actual);
    } else if (expected.kind === "Fn" && actual.kind === "Fn") {
      const merged = new Set<number>(expected.capturedRegions);
      if (actual.capturedRegions !== undefined) {
        for (const r of actual.capturedRegions) merged.add(r);
      }
      const newRet = this.mergeRegionsIntoExpected(expected.returnType, actual.returnType, memo);
      if (merged.size > (expected.capturedRegions?.size ?? 0) || newRet !== expected.returnType) {
        res = {
          ...expected,
          returnType: newRet,
          ...(merged.size > 0 ? { capturedRegions: merged } : {}),
        };
      }
    } else if (expected.kind === "Tuple" && actual.kind === "Tuple" && expected.elements.length === actual.elements.length) {
      let changed = false;
      const elems = expected.elements.map((e, i) => {
        const ne = this.mergeRegionsIntoExpected(e, actual.elements[i]!, memo);
        if (ne !== e) changed = true;
        return ne;
      });
      if (changed) res = { kind: "Tuple", elements: elems };
    } else if (expected.kind === "Array" && actual.kind === "Array") {
      const ne = this.mergeRegionsIntoExpected(expected.element, actual.element, memo);
      if (ne !== expected.element) res = { kind: "Array", element: ne };
    } else if (expected.kind === "Record" && actual.kind === "Record") {
      let changed = false;
      const fields = new Map<string, Ty>();
      for (const [k, v] of expected.fields) {
        const av = actual.fields.get(k);
        const nv = av !== undefined ? this.mergeRegionsIntoExpected(v, av, memo) : v;
        if (nv !== v) changed = true;
        fields.set(k, nv);
      }
      if (changed) res = { kind: "Record", fields };
    } else if (
      (expected.kind === "Struct" || expected.kind === "Adt" || expected.kind === "Opaque") &&
      expected.kind === actual.kind &&
      expected.args.length === actual.args.length
    ) {
      let changed = false;
      const args = expected.args.map((e, i) => {
        const ne = this.mergeRegionsIntoExpected(e, actual.args[i]!, memo);
        if (ne !== e) changed = true;
        return ne;
      });
      let base: Ty = changed ? { ...expected, args } : expected;
      const actNom = this.nominalCapturedRegions.get(actual);
      if (actNom !== undefined && actNom.size > 0) {
        base = this.attachNominalRegions(base, actNom);
      }
      res = base;
    } else if (expected.kind === "Struct" || expected.kind === "Adt" || expected.kind === "Opaque") {
      res = this.attachNominalRegions(expected, actAll);
    } else {
      res = this.propagateRegionsIntoTy(expected, actAll);
    }

    mb.set(actual, res);
    return res;
  }

  private readonly tyCanCarryPayloadMemo = new WeakMap<Ty, boolean>();
  private readonly tyCanCarrySinkMemo = new WeakMap<Ty, boolean>();

  private tyCanCarrySink(ty: Ty, visited: Set<string> = new Set(), cycle = { hit: false }): boolean {
    const cached = this.tyCanCarrySinkMemo.get(ty);
    if (cached !== undefined) return cached;
    const prevCycle = cycle.hit;
    cycle.hit = false;
    let res = false;
    if (isArrayBuilderTy(ty)) {
      res = this.tyCanCarryRegionPayload(ty.args[0]!, new Set());
    } else {
      switch (ty.kind) {
        case "Fn":
          res =
            ty.params.some((p) => this.tyCanCarryRegionPayload(p, new Set())) ||
            this.tyCanCarrySink(ty.returnType, visited, cycle);
          break;
        case "TypeVar":
          res = true;
          break;
        case "Array":
          res = this.tyCanCarrySink(ty.element, visited, cycle);
          break;
        case "Tuple":
          res = ty.elements.some((e) => this.tyCanCarrySink(e, visited, cycle));
          break;
        case "Record":
          for (const v of ty.fields.values()) {
            if (this.tyCanCarrySink(v, visited, cycle)) {
              res = true;
              break;
            }
          }
          break;
        case "Secret":
          res = this.tyCanCarrySink(ty.inner, visited, cycle);
          break;
        case "Struct": {
          if (ty.args.some((a) => this.tyCanCarrySink(a, visited, cycle))) {
            res = true;
          } else {
            const sKey = `SS:${ty.moduleName}.${ty.name}`;
            if (visited.has(sKey)) {
              cycle.hit = true;
            } else {
              visited.add(sKey);
              const fields = this.getStructFields(ty);
              if (fields !== null) {
                for (const ft of fields.values()) {
                  if (this.tyCanCarrySink(ft, visited, cycle)) {
                    res = true;
                    break;
                  }
                }
              }
            }
          }
          break;
        }
        case "Adt":
        case "Error": {
          if ("args" in ty && ty.args.some((a) => this.tyCanCarrySink(a, visited, cycle))) {
            res = true;
          } else {
            const aKey = `SA:${ty.moduleName}.${ty.name}`;
            if (visited.has(aKey)) {
              cycle.hit = true;
            } else {
              visited.add(aKey);
              const variants = this.getVariants(ty);
              if (variants !== null) {
                outer: for (const v of variants) {
                  if (v.shape.kind === "Tuple") {
                    for (const t of v.shape.types) {
                      if (this.tyCanCarrySink(t, visited, cycle)) {
                        res = true;
                        break outer;
                      }
                    }
                  } else if (v.shape.kind === "Record") {
                    for (const t of v.shape.fields.values()) {
                      if (this.tyCanCarrySink(t, visited, cycle)) {
                        res = true;
                        break outer;
                      }
                    }
                  }
                }
              }
            }
          }
          break;
        }
        case "Opaque": {
          if (ty.args.some((a) => this.tyCanCarrySink(a, visited, cycle))) {
            res = true;
          } else {
            const oKey = `SO:${ty.moduleName}.${ty.name}`;
            if (visited.has(oKey)) {
              cycle.hit = true;
            } else {
              visited.add(oKey);
              const base = this.resolveOpaqueBase(ty);
              if (base !== null) res = this.tyCanCarrySink(base, visited, cycle);
            }
          }
          break;
        }
        default:
          res = false;
      }
    }
    const localCycle = cycle.hit;
    cycle.hit = prevCycle || localCycle;
    if (res || !localCycle) {
      this.tyCanCarrySinkMemo.set(ty, res);
    }
    return res;
  }

  private collectRegionLeaves(
    ty: Ty,
    ownerId: number,
    nextOwner: { value: number },
    sinkLeaves: { readonly owner: number; readonly regions: ReadonlySet<number> }[],
    valueLeaves: { readonly owner: number; readonly regions: ReadonlySet<number> }[],
    visited: Set<Ty>,
  ): void {
    if (visited.has(ty)) return;
    visited.add(ty);
    if (isArrayBuilderTy(ty)) {
      const rs = this.builderRegionIds.get(ty) ?? new Set<number>([0]);
      valueLeaves.push({ owner: ownerId, regions: rs });
      if (this.tyCanCarryRegionPayload(ty.args[0]!, new Set())) {
        sinkLeaves.push({ owner: ownerId, regions: rs });
      }
      return;
    }
    switch (ty.kind) {
      case "Fn": {
        if (ty.capturedRegions !== undefined && ty.capturedRegions.size > 0) {
          valueLeaves.push({ owner: ownerId, regions: ty.capturedRegions });
          if (ty.params.some((p) => this.tyCanCarryRegionPayload(p, new Set()))) {
            sinkLeaves.push({ owner: ownerId, regions: ty.capturedRegions });
          }
        }
        // R2: Recurse into `returnType` under the same owner so `fn() => o` and `fn() => fn(g) => o.push(g)` expose sink regions!
        this.collectRegionLeaves(ty.returnType, ownerId, nextOwner, sinkLeaves, valueLeaves, visited);
        return;
      }
      case "Array":
        this.collectRegionLeaves(ty.element, nextOwner.value++, nextOwner, sinkLeaves, valueLeaves, visited);
        return;
      case "Tuple":
        for (const e of ty.elements) {
          this.collectRegionLeaves(e, nextOwner.value++, nextOwner, sinkLeaves, valueLeaves, visited);
        }
        return;
      case "Record":
        for (const v of ty.fields.values()) {
          this.collectRegionLeaves(v, nextOwner.value++, nextOwner, sinkLeaves, valueLeaves, visited);
        }
        return;
      case "Struct":
      case "Adt":
      case "Opaque":
      case "Error": {
        const nom = this.nominalCapturedRegions.get(ty);
        if (nom !== undefined && nom.size > 0) {
          valueLeaves.push({ owner: ownerId, regions: nom });
          if (this.tyCanCarrySink(ty)) {
            sinkLeaves.push({ owner: ownerId, regions: nom });
          }
        }
        if (ty.kind === "Opaque") {
          const base = this.resolveOpaqueBase(ty);
          if (base !== null) {
            this.collectRegionLeaves(base, ownerId, nextOwner, sinkLeaves, valueLeaves, visited);
          }
        }
        if ("args" in ty) {
          for (const a of ty.args) {
            this.collectRegionLeaves(a, nextOwner.value++, nextOwner, sinkLeaves, valueLeaves, visited);
          }
        }
        return;
      }
      case "Secret":
        this.collectRegionLeaves(ty.inner, ownerId, nextOwner, sinkLeaves, valueLeaves, visited);
        return;
      default:
        return;
    }
  }

  private assertNoInnerOuterRegionArgs(argTys: readonly Ty[], span: Span): void {
    const nextOwner = { value: 0 };
    const sinkLeaves: { readonly owner: number; readonly regions: ReadonlySet<number> }[] = [];
    const valueLeaves: { readonly owner: number; readonly regions: ReadonlySet<number> }[] = [];
    for (const ty of argTys) {
      // Fresh `visited` per top-level arg so shared sub-types (e.g. `[stepTy, stepTy.returnType]`)
      // still get distinct owners while intra-arg DAGs stay O(V+E)!
      this.collectRegionLeaves(ty, nextOwner.value++, nextOwner, sinkLeaves, valueLeaves, new Set<Ty>());
    }
    if (sinkLeaves.length === 0) return;
    for (const sink of sinkLeaves) {
      let lo = Infinity;
      for (const r of sink.regions) {
        if (r < lo) lo = r;
      }
      for (const val of valueLeaves) {
        if (val.owner === sink.owner) continue;
        for (const r of val.regions) {
          if (r > lo) {
            throw new TautTypeError(
              "TypeMismatch",
              "Inner-region value cannot be passed alongside an outer-region sink",
              span,
            );
          }
        }
      }
    }
  }

  private assertNoBuilderEscape(_expr: Expr, ty: Ty, _scope: LocalScope, span: Span): void {
    // R2/S3: Escape check is purely type-driven via `ArrayBuilder` region IDs and `FnTy.capturedRegions`!
    // Calling `cnt(fn() => b.len)` returns `Int` (no regions) -> ALLOWED!
    // Returning/pushing tuples, records, arrays, blocks, match bindings, `|> id`, or `mk()` carrying a
    // capturing closure ALL retain `capturedRegions` in their resolved `Ty` -> REJECTED!
    const regions = new Set<number>();
    this.collectTyRegions(ty, regions);
    if (regions.size > 0) {
      throw new TautTypeError(
        "TypeMismatch",
        "Scoped `ArrayBuilder` or closure capturing it cannot escape its `Array.build` region",
        span,
      );
    }
  }

  private joinBuilderElemTypes(a: Ty, b: Ty, span: Span): Ty {
    if (a.kind === "Domain" && b.kind === "Domain" && a.moduleName === b.moduleName && a.name === b.name) {
      return a.unnarrowed || b.unnarrowed ? (a.unnarrowed ? a : b) : a;
    }
    return this.joinBranchTypes(a, b, span);
  }

  private recordNarrowing(
    expr: Expr,
    targetDomain: DomainTy,
    span: Span,
    path: string | null = null,
    role: "param" | "return" | "value" = "value",
    targetExprTy: Ty | null = null,
  ): void {
    if (this.inContract) return;
    let seen = this.recordedNarrowingKeys.get(expr);
    const key = `${targetDomain.moduleName}.${targetDomain.name}|${path ?? ""}|${role}`;
    if (seen !== undefined && seen.has(key)) return;
    if (seen === undefined) {
      seen = new Set();
      this.recordedNarrowingKeys.set(expr, seen);
    }
    seen.add(key);
    this.narrowings.push({
      expr,
      targetDomain,
      ...(targetExprTy !== null ? { targetExprTy } : {}),
      ...(path !== null ? { path } : {}),
      role,
      span,
    });
  }

  private recordOpaqueObligation(
    expr: Expr,
    targetOpaque: OpaqueTy,
    span: Span,
    path: string | null = null,
    targetExprTy: Ty | null = null,
  ): void {
    if (this.inContract) return;
    let seen = this.recordedOpaqueKeys.get(expr);
    const key = `${targetOpaque.moduleName}.${targetOpaque.name}|${path ?? ""}`;
    if (seen !== undefined && seen.has(key)) return;
    if (seen === undefined) {
      seen = new Set();
      this.recordedOpaqueKeys.set(expr, seen);
    }
    seen.add(key);
    this.opaqueObligations.push({
      expr,
      targetOpaque,
      ...(targetExprTy !== null ? { targetExprTy } : {}),
      ...(path !== null ? { path } : {}),
      span,
    });
  }

  check(): CheckedModule {
    // N10: User modules cannot declare `module Core` or `module Core.*` (reserved stdlib namespace)
    if (this.moduleName === "Core" || this.moduleName.startsWith("Core.")) {
      throw new TautTypeError(
        "DuplicateDecl",
        `Module '${this.moduleName}' cannot use the reserved 'Core.*' standard library namespace`,
        this.mod.header.name.span,
      );
    }

    this.resolveImports();
    this.collectDeclarations();
    this.declsResolved = true;
    this.checkDeclarationBodies();

    const iface: ModuleInterface = {
      moduleName: this.moduleName,
      realm: this.mod.header.realm,
      effectiveRealm: effectiveRealm(this.mod.header.realm),
      domains: this.domains,
      opaques: this.opaques,
      structs: this.structs,
      adts: this.adts,
      errors: this.errors,
      fns: this.fns,
      values: this.values,
    };

    return {
      module: this.mod,
      iface,
      exprTypes: this.exprTypes,
      compiledMatches: this.compiledMatches,
      narrowings: this.narrowings,
      opaqueObligations: this.opaqueObligations,
      fnSigs: this.fnSigs,
      topLevelLetOrder: this.topLevelLetOrder,
      letTypes: this.letTypes,
    };
  }

  // ==========================================================================
  // Imports & Fail-Closed Realm Check
  // ==========================================================================

  private resolveImports(): void {
    const myRealm = this.mod.header.realm;
    for (const imp of this.mod.imports) {
      const fullPath = imp.path.segments.map((s) => s.name).join(".");
      const target = this.registry.get(fullPath);
      if (target === undefined) {
        throw new TautTypeError(
          "UnknownModule",
          `Unknown imported module '${fullPath}'`,
          imp.span,
        );
      }

      if (!isRealmImportAllowed(myRealm, target.realm)) {
        const fromDesc = myRealm ?? "omitted (server/non-client)";
        const toDesc = target.realm ?? "omitted (server/non-client)";
        throw new TautTypeError(
          "RealmImportViolation",
          `Module '${this.moduleName}' (realm ${fromDesc}) cannot import '${fullPath}' (realm ${toDesc})`,
          imp.span,
          "Legal realm imports: shared -> shared; client -> shared|client; server -> shared|server (omitted realm fails closed as non-client-importable).",
        );
      }

      this.importedByFullPath.set(fullPath, target);
      const leaf = imp.path.segments[imp.path.segments.length - 1]!.name;
      if (this.importedByLeaf.has(leaf)) {
        const existing = this.importedByLeaf.get(leaf);
        if (existing !== target) {
          this.importedByLeaf.set(leaf, null); // ambiguous leaf
        }
      } else {
        this.importedByLeaf.set(leaf, target);
      }
    }
  }

  private lookupModulePrefix(segments: readonly string[], span: Span): ModuleInterface | null {
    if (segments.length === 0) return null;
    const full = segments.join(".");
    const byFull = this.importedByFullPath.get(full);
    if (byFull !== undefined) return byFull;

    if (segments.length === 1) {
      const leaf = segments[0]!;
      if (this.importedByLeaf.has(leaf)) {
        const m = this.importedByLeaf.get(leaf);
        if (m === null) {
          throw new TautTypeError(
            "AmbiguousModule",
            `Ambiguous module qualifier '${leaf}'; disambiguate with the full module path`,
            span,
          );
        }
        return m!;
      }
    }
    return null;
  }

  // ==========================================================================
  // Pass 1: Collect Type & Function Signatures
  // ==========================================================================

  private ensureUniqueTypeName(name: string, span: Span): void {
    if (BUILTIN_TYPE_NAMES.has(name)) {
      throw new TautTypeError(
        "DuplicateDecl",
        `Cannot redeclare built-in type '${name}'`,
        span,
      );
    }
    if (
      this.domains.has(name) ||
      this.opaques.has(name) ||
      this.structs.has(name) ||
      this.adts.has(name) ||
      this.errors.has(name)
    ) {
      throw new TautTypeError("DuplicateDecl", `Duplicate type declaration '${name}'`, span);
    }
  }

  private ensureUniqueValueName(name: string, span: Span): void {
    if (this.fns.has(name) || this.values.has(name)) {
      throw new TautTypeError("DuplicateDecl", `Duplicate value/function declaration '${name}'`, span);
    }
  }

  private collectDeclarations(): void {
    // Sub-pass 1A: register type names & domains first (enabling forward references between types)
    for (const decl of this.mod.decls) {
      switch (decl.kind) {
        case "DomainDecl": {
          this.ensureUniqueTypeName(decl.name.name, decl.name.span);
          const base = this.resolveDomainBase(decl.baseType);
          const { min, max } = this.resolveDomainRange(decl, base);
          const hasZero = min <= 0n && 0n <= max;
          this.domains.set(decl.name.name, {
            kind: "DomainDef",
            moduleName: this.moduleName,
            name: decl.name.name,
            isPub: decl.isPub,
            base,
            min,
            max,
            hasZero,
            decl,
          });
          break;
        }
        case "OpaqueTypeDecl": {
          this.ensureUniqueTypeName(decl.name.name, decl.name.span);
          this.opaques.set(decl.name.name, {
            kind: "OpaqueDef",
            moduleName: this.moduleName,
            name: decl.name.name,
            isPub: decl.isPub,
            typeParams: decl.typeParams.map((p) => p.name),
            baseType: null,
            decl,
          });
          break;
        }
        case "StructDecl": {
          this.ensureUniqueTypeName(decl.name.name, decl.name.span);
          this.structs.set(decl.name.name, {
            kind: "StructDef",
            moduleName: this.moduleName,
            name: decl.name.name,
            isPub: decl.isPub,
            typeParams: decl.typeParams.map((p) => p.name),
            fields: new Map(),
            fieldOrder: [],
            decl,
          });
          break;
        }
        case "AdtDecl": {
          this.ensureUniqueTypeName(decl.name.name, decl.name.span);
          this.adts.set(decl.name.name, {
            kind: "AdtDef",
            moduleName: this.moduleName,
            name: decl.name.name,
            isPub: decl.isPub,
            isOpen: decl.isOpen,
            typeParams: decl.typeParams.map((p) => p.name),
            variants: new Map(),
            decl,
          });
          break;
        }
        case "ErrorDecl": {
          this.ensureUniqueTypeName(decl.name.name, decl.name.span);
          this.errors.set(decl.name.name, {
            kind: "ErrorDef",
            moduleName: this.moduleName,
            name: decl.name.name,
            isPub: decl.isPub,
            variants: new Map(),
            decl,
          });
          break;
        }
        case "FnDecl":
          // N6: Fail closed on `remote fn` in Phase 0A (matching `view` and `foreign`)
          if (decl.modifier === "remote") {
            throw new TautTypeError(
              "UnsupportedDeclaration",
              `Declaration 'remote fn ${decl.name.name}' is not supported in Phase 0A`,
              decl.span,
            );
          }
          break;
        case "LetDecl":
          break;
        case "ViewDecl":
        case "ForeignNpmDecl":
        case "ForeignFnDecl":
        case "ForeignComponentDecl":
          throw new TautTypeError(
            "UnsupportedDeclaration",
            `Declaration '${decl.kind}' is not supported in Phase 0A`,
            decl.span,
          );
      }
    }

    // Sub-pass 1B: resolve fields, opaque bases, and ADT/error variants
    for (const decl of this.mod.decls) {
      if (decl.kind === "OpaqueTypeDecl") {
        const def = this.opaques.get(decl.name.name)!;
        const tparams = new Set(def.typeParams);
        const baseType = decl.baseType ? this.resolveTypeExpr(decl.baseType, tparams) : null;
        this.opaques.set(decl.name.name, { ...def, baseType });
      } else if (decl.kind === "StructDecl") {
        const def = this.structs.get(decl.name.name)!;
        const tparams = new Set(def.typeParams);
        const fields = new Map<string, Ty>();
        const fieldOrder: string[] = [];
        for (const f of decl.fields) {
          if (fields.has(f.name.name)) {
            throw new TautTypeError("DuplicateField", `Duplicate field '${f.name.name}' in struct '${decl.name.name}'`, f.span);
          }
          fields.set(f.name.name, this.resolveTypeExpr(f.type, tparams));
          fieldOrder.push(f.name.name);
        }
        this.structs.set(decl.name.name, { ...def, fields, fieldOrder });
      } else if (decl.kind === "AdtDecl") {
        const def = this.adts.get(decl.name.name)!;
        const tparams = new Set(def.typeParams);
        const variants = this.resolveVariantDecls(decl.variants, tparams);
        this.adts.set(decl.name.name, { ...def, variants });
      } else if (decl.kind === "ErrorDecl") {
        const def = this.errors.get(decl.name.name)!;
        const variants = this.resolveVariantDecls(decl.variants, new Set());
        this.errors.set(decl.name.name, { ...def, variants });
      }
    }

    // Sub-pass 1C: collect function signatures and top-level let signatures
    for (const decl of this.mod.decls) {
      if (decl.kind === "FnDecl") {
        this.ensureUniqueValueName(decl.name.name, decl.name.span);
        const sig = this.resolveFnSig(decl);
        this.fns.set(decl.name.name, sig);
        this.fnSigs.set(decl, sig);
      } else if (decl.kind === "LetDecl") {
        this.ensureUniqueValueName(decl.name.name, decl.name.span);
        if (decl.type !== null) {
          const ty = this.resolveTypeExpr(decl.type, new Set());
          this.values.set(decl.name.name, { isPub: decl.isPub, type: ty });
        }
      }
    }
  }

  private resolveDomainBase(typeExpr: TypeExpr): DomainBaseTy {
    if (typeExpr.kind !== "NamedType" || typeExpr.path.segments.length !== 1) {
      throw new TautTypeError(
        "InvalidDomainRange",
        "Domain base type must be one of `Int`, `Int32`, `BigInt`, `Decimal53(s)`, or `DecimalBig(s)`",
        typeExpr.span,
      );
    }
    const name = typeExpr.path.segments[0]!.name;
    if (name === "Int" || name === "Int32" || name === "BigInt") {
      if (typeExpr.args.length !== 0) {
        throw new TautTypeError("TypeArityMismatch", `'${name}' takes 0 type arguments`, typeExpr.span);
      }
      return { kind: name };
    }
    if (name === "Decimal53" || name === "DecimalBig") {
      const scale = this.extractDecimalScaleArg(name, typeExpr.args, typeExpr.span);
      return { kind: name, scale };
    }
    throw new TautTypeError(
      "InvalidDomainRange",
      `Unsupported domain base type '${name}'`,
      typeExpr.span,
    );
  }

  private extractDecimalScaleArg(
    name: "Decimal53" | "DecimalBig",
    args: readonly TypeArg[],
    span: Span,
  ): number {
    if (args.length !== 1 || args[0]!.kind !== "IntTypeArg") {
      throw new TautTypeError(
        "InvalidDecimalScale",
        `'${name}' requires exactly one integer scale argument (e.g., \`${name}(2)\`)`,
        span,
      );
    }
    const arg = args[0]!;
    if (!Number.isSafeInteger(arg.value)) {
      throw new TautTypeError("InvalidDecimalScale", `Scale '${arg.raw}' is out of range`, arg.span);
    }
    if (name === "Decimal53") {
      if (arg.value < DECIMAL53_MIN_SCALE || arg.value > DECIMAL53_MAX_SCALE) {
        throw new TautTypeError(
          "InvalidDecimalScale",
          `Decimal53 scale must be in ${DECIMAL53_MIN_SCALE}..=${DECIMAL53_MAX_SCALE}, got ${arg.value}`,
          arg.span,
        );
      }
    } else if (arg.value < 1) {
      throw new TautTypeError(
        "InvalidDecimalScale",
        `DecimalBig scale must be >= 1, got ${arg.value}`,
        arg.span,
      );
    }
    return arg.value;
  }

  private resolveDomainRange(
    decl: DomainDecl,
    base: DomainBaseTy,
  ): { min: bigint; max: bigint } {
    if (decl.range === null) {
      switch (base.kind) {
        case "Int":
          return { min: MIN_SAFE_INT_BIG, max: MAX_SAFE_INT_BIG };
        case "Int32":
          return { min: MIN_INT32_BIG, max: MAX_INT32_BIG };
        case "Decimal53":
          return { min: MIN_SAFE_INT_BIG, max: MAX_SAFE_INT_BIG };
        case "BigInt":
        case "DecimalBig":
          throw new TautTypeError(
            "InvalidDomainRange",
            `Unbounded base type '${base.kind}' requires an explicit \`in lo..=hi\` range`,
            decl.span,
          );
      }
    }

    const min = this.evalDomainBound(decl.range.min, base);
    const max = this.evalDomainBound(decl.range.max, base);
    if (min > max) {
      throw new TautTypeError(
        "InvalidDomainRange",
        `Domain '${decl.name.name}' lower bound exceeds upper bound`,
        decl.range.span,
      );
    }
    return { min, max };
  }

  private evalDomainBound(expr: Expr, base: DomainBaseTy): bigint {
    let negative = false;
    let atom = expr;
    if (expr.kind === "UnaryExpr" && expr.op === "-") {
      negative = true;
      atom = expr.operand;
    }

    if (isIntegerBase(base)) {
      if (atom.kind !== "IntLitExpr") {
        throw new TautTypeError(
          "InvalidDomainRange",
          `Expected integer literal bound for ${base.kind} domain`,
          expr.span,
        );
      }
      let v = BigInt(atom.digits);
      if (negative) v = -v;
      if (base.kind === "Int" && (v < MIN_SAFE_INT_BIG || v > MAX_SAFE_INT_BIG)) {
        throw new TautTypeError("InvalidDomainRange", `Int domain bound ${v} exceeds 53-bit range`, expr.span);
      }
      if (base.kind === "Int32" && (v < MIN_INT32_BIG || v > MAX_INT32_BIG)) {
        throw new TautTypeError("InvalidDomainRange", `Int32 domain bound ${v} exceeds 32-bit range`, expr.span);
      }
      return v;
    }

    // Decimal base
    if (atom.kind !== "DecimalLitExpr") {
      throw new TautTypeError(
        "InvalidDomainRange",
        `Expected decimal literal bound (with \`d\` suffix) for ${base.kind}(${base.scale}) domain`,
        expr.span,
      );
    }
    if (atom.scale !== base.scale) {
      throw new TautTypeError(
        "ScaleMismatch",
        `Decimal bound '${atom.raw}' has scale ${atom.scale}, expected scale ${base.scale}`,
        expr.span,
      );
    }
    let scaled = BigInt(`${atom.intPart}${atom.fracPart}`);
    if (negative) scaled = -scaled;
    if (base.kind === "Decimal53" && (scaled < MIN_SAFE_INT_BIG || scaled > MAX_SAFE_INT_BIG)) {
      throw new TautTypeError(
        "InvalidDomainRange",
        `Decimal53 bound '${atom.raw}' exceeds 53-bit scaled coefficient range`,
        expr.span,
      );
    }
    return scaled;
  }

  private resolveVariantDecls(
    variants: readonly { readonly name: { readonly name: string; readonly span: Span }; readonly payload: import("./ast.ts").VariantPayload | null; readonly span: Span }[],
    tparams: ReadonlySet<string>,
  ): Map<string, VariantShape> {
    const out = new Map<string, VariantShape>();
    for (const v of variants) {
      if (out.has(v.name.name)) {
        throw new TautTypeError("DuplicateVariantName", `Duplicate variant '${v.name.name}'`, v.name.span);
      }
      if (v.payload === null) {
        out.set(v.name.name, { kind: "Nullary" });
      } else if (v.payload.kind === "Tuple") {
        out.set(v.name.name, {
          kind: "Tuple",
          types: v.payload.types.map((t) => this.resolveTypeExpr(t, tparams)),
        });
      } else {
        const fields = new Map<string, Ty>();
        for (const f of v.payload.fields) {
          if (fields.has(f.name.name)) {
            throw new TautTypeError("DuplicateField", `Duplicate field '${f.name.name}' in variant '${v.name.name}'`, f.span);
          }
          fields.set(f.name.name, this.resolveTypeExpr(f.type, tparams));
        }
        out.set(v.name.name, { kind: "Record", fields });
      }
    }
    return out;
  }

  private resolveFnSig(decl: FnDecl): FnSig {
    const isCommutative = decl.attrs.some((a) => a.name.name === "commutative");
    const seenParams = new Set<string>();
    const params: FnParamSig[] = [];

    // Allow lowercase type variables in function signatures (e.g., `Array(a) -> a`)
    const allowFreeTypeVars = true;

    for (const p of decl.params) {
      if (seenParams.has(p.name.name)) {
        throw new TautTypeError(
          "DuplicateParamName",
          `Duplicate parameter '${p.name.name}' in function '${decl.name.name}'`,
          p.name.span,
        );
      }
      seenParams.add(p.name.name);
      if (p.type === null) {
        throw new TautTypeError(
          "TypeMismatch",
          `Parameter '${p.name.name}' requires a type annotation`,
          p.span,
        );
      }
      const pTy = this.resolveTypeExpr(p.type, new Set(), allowFreeTypeVars);
      params.push({ name: p.name.name, positional: p.positional, type: pTy });
    }

    // SPEC §2.2.3: Reject two positional `_` parameters of the same type unless `@commutative`!
    if (!isCommutative) {
      const positionalParams: { param: FnParam; sig: FnParamSig }[] = [];
      for (let i = 0; i < params.length; i++) {
        if (params[i]!.positional) {
          positionalParams.push({ param: decl.params[i]!, sig: params[i]! });
        }
      }
      for (let i = 0; i < positionalParams.length; i++) {
        for (let j = i + 1; j < positionalParams.length; j++) {
          if (typeEqualsStrict(positionalParams[i]!.sig.type, positionalParams[j]!.sig.type)) {
            throw new TautTypeError(
              "SameTypePositionalRequiresCommutative",
              `Function '${decl.name.name}' has two positional \`_\` parameters ('${positionalParams[i]!.sig.name}' and '${positionalParams[j]!.sig.name}') of identical type \`${formatType(positionalParams[i]!.sig.type)}\` without \`@commutative\``,
              positionalParams[j]!.param.span,
              "Either make one parameter named (drop `_`) or annotate the function with `@commutative` (SPEC §2.2.3).",
            );
          }
        }
      }
    }

    const returnType = decl.returnType
      ? this.resolveTypeExpr(decl.returnType, new Set(), allowFreeTypeVars)
      : TY_UNIT;

    const fails = decl.fails ? canonicalizeFails(this.resolveFailsClause(decl.fails)) : [];
    const uses = decl.uses ? canonicalizeUses(this.resolveUsesClause(decl.uses)) : [];

    // M6: `spec fn` and `proof fn` MUST be pure (`uses {}`) and infallible (`fails {}`) (SPEC §4.2)
    if ((decl.modifier === "spec" || decl.modifier === "proof") && (fails.length > 0 || uses.length > 0)) {
      throw new TautTypeError(
        "ImpureContractExpr",
        `\`${decl.modifier} fn ${decl.name.name}\` must be pure (\`uses {}\`) and infallible (\`fails {}\`)`,
        decl.span,
      );
    }

    const whereBounds = new Map<string, string[]>();
    for (const wb of decl.whereBounds) {
      const existing = whereBounds.get(wb.typeVar.name) ?? [];
      for (const tr of wb.traits) {
        if (!VALID_TRAITS.has(tr.name)) {
          throw new TautTypeError(
            "UnknownTrait",
            `Unknown trait '${tr.name}' in \`where\` clause (valid traits: Eq, Ord, Hash, Debug)`,
            tr.span,
          );
        }
        if (!existing.includes(tr.name)) existing.push(tr.name);
      }
      whereBounds.set(wb.typeVar.name, existing);
    }

    const tvars = new Set<string>();
    for (const p of params) collectTypeVars(p.type, tvars);
    collectTypeVars(returnType, tvars);

    return {
      moduleName: this.moduleName,
      name: decl.name.name,
      isPub: decl.isPub,
      isExport: decl.isExport,
      isCommutative,
      isContractOnly: decl.modifier === "spec" || decl.modifier === "proof",
      hasRequires: decl.requires.length > 0,
      typeParams: [...tvars],
      whereBounds,
      params,
      returnType,
      fails,
      uses,
    };
  }

  private resolveUsesClause(clause: import("./ast.ts").UsesClause): string[] {
    const myRealm = effectiveRealm(this.mod.header.realm);
    const out: string[] = [];
    for (const path of clause.capabilities) {
      const segs = path.segments.map((s) => s.name);
      if (segs.length === 1) {
        const capName = segs[0]!;
        const allowedRealms = BUILTIN_CAPABILITIES.get(capName);
        if (allowedRealms === undefined) {
          throw new TautTypeError(
            "UnknownCapability",
            `Unknown capability '${capName}' in \`uses\` clause`,
            path.span,
          );
        }
        if (!allowedRealms.includes(myRealm)) {
          throw new TautTypeError(
            "CapabilityRealmViolation",
            `Capability '${capName}' (allowed in ${allowedRealms.join(" | ")}) cannot be used in module '${this.moduleName}' (realm ${this.mod.header.realm ?? "omitted/server"})`,
            path.span,
          );
        }
        out.push(capName);
      } else {
        const modPrefix = segs.slice(0, -1);
        const capName = segs[segs.length - 1]!;
        const iface = this.lookupModulePrefix(modPrefix, path.span);
        if (iface === null) {
          throw new TautTypeError(
            "UnknownCapability",
            `Unknown capability '${segs.join(".")}' (module '${modPrefix.join(".")}' not imported)`,
            path.span,
          );
        }
        const allowedRealms = iface.capabilities?.get(capName);
        if (allowedRealms === undefined) {
          throw new TautTypeError(
            "UnknownCapability",
            `Module '${iface.moduleName}' exports no capability '${capName}'`,
            path.span,
          );
        }
        if (!allowedRealms.includes(myRealm)) {
          throw new TautTypeError(
            "CapabilityRealmViolation",
            `Capability '${iface.moduleName}.${capName}' (allowed in ${allowedRealms.join(" | ")}) cannot be used in module '${this.moduleName}' (realm ${this.mod.header.realm ?? "omitted/server"})`,
            path.span,
          );
        }
        out.push(`${iface.moduleName}.${capName}`);
      }
    }
    return out;
  }

  private resolveFailsClause(clause: FailsClause): ErrorTy[] {
    const seen = new Set<string>();
    const out: ErrorTy[] = [];
    for (const path of clause.errors) {
      const errTy = this.resolveErrorPath(path);
      const key = errorKey(errTy);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(errTy);
      }
    }
    return out;
  }

  private resolveErrorPath(path: PathNode): ErrorTy {
    const segs = path.segments.map((s) => s.name);
    if (segs.length === 1) {
      const local = this.errors.get(segs[0]!);
      if (local !== undefined) {
        return { kind: "Error", moduleName: this.moduleName, name: local.name };
      }
      throw new TautTypeError(
        "UnknownType",
        `Unknown nominal error type '${segs[0]}' in \`fails\` clause`,
        path.span,
      );
    }
    const modPrefix = segs.slice(0, -1);
    const errName = segs[segs.length - 1]!;
    const iface = this.lookupModulePrefix(modPrefix, path.span);
    if (iface === null) {
      throw new TautTypeError("UnknownModule", `Unknown module '${modPrefix.join(".")}'`, path.span);
    }
    const errDef = iface.errors.get(errName);
    if (errDef === undefined) {
      throw new TautTypeError("UnknownType", `Module '${iface.moduleName}' has no error type '${errName}'`, path.span);
    }
    if (!errDef.isPub) {
      throw new TautTypeError("PrivateSymbolAccess", `Error type '${errName}' is private to '${iface.moduleName}'`, path.span);
    }
    return { kind: "Error", moduleName: iface.moduleName, name: errDef.name };
  }

  private resolveTypeExpr(
    expr: TypeExpr,
    boundTypeParams: ReadonlySet<string>,
    allowFreeTypeVars = false,
  ): Ty {
    switch (expr.kind) {
      case "TypeVar": {
        if (!allowFreeTypeVars && !boundTypeParams.has(expr.name.name)) {
          throw new TautTypeError(
            "UnknownType",
            `Unbound type variable '${expr.name.name}'`,
            expr.span,
          );
        }
        return { kind: "TypeVar", name: expr.name.name };
      }
      case "TupleType": {
        if (expr.elements.length === 0) return TY_UNIT;
        return {
          kind: "Tuple",
          elements: expr.elements.map((e) => this.resolveTypeExpr(e, boundTypeParams, allowFreeTypeVars)),
        };
      }
      case "RecordType": {
        const fields = new Map<string, Ty>();
        for (const f of expr.fields) {
          if (fields.has(f.name.name)) {
            throw new TautTypeError("DuplicateField", `Duplicate field '${f.name.name}' in record type`, f.span);
          }
          fields.set(f.name.name, this.resolveTypeExpr(f.type, boundTypeParams, allowFreeTypeVars));
        }
        return { kind: "Record", fields };
      }
      case "FnType": {
        return {
          kind: "Fn",
          params: expr.params.map((p) => this.resolveTypeExpr(p, boundTypeParams, allowFreeTypeVars)),
          returnType: this.resolveTypeExpr(expr.returnType, boundTypeParams, allowFreeTypeVars),
          fails: expr.fails ? canonicalizeFails(this.resolveFailsClause(expr.fails)) : [],
          uses: expr.uses ? canonicalizeUses(this.resolveUsesClause(expr.uses)) : [],
        };
      }
      case "NamedType":
        return this.resolveNamedType(expr.path, expr.args, expr.span, boundTypeParams, allowFreeTypeVars);
    }
  }

  private resolveNamedType(
    path: PathNode,
    args: readonly TypeArg[],
    span: Span,
    boundTypeParams: ReadonlySet<string>,
    allowFreeTypeVars: boolean,
  ): Ty {
    const segs = path.segments.map((s) => s.name);

    // Unqualified built-ins & local types
    if (segs.length === 1) {
      const name = segs[0]!;
      // Built-in primitives
      switch (name) {
        case "Int":
        case "Int32":
        case "WrapInt32":
        case "BigInt":
        case "Float64":
        case "FiniteFloat":
        case "Bool":
        case "Text":
        case "Never":
        case "RoundingMode": {
          if (args.length !== 0) {
            throw new TautTypeError("TypeArityMismatch", `Built-in type '${name}' takes 0 arguments`, span);
          }
          return { kind: name };
        }
        case "Decimal53":
        case "DecimalBig": {
          const scale = this.extractDecimalScaleArg(name, args, span);
          return { kind: name, scale };
        }
        case "Array": {
          const typeArgs = this.expectTypeOnlyArgs(name, 1, args, span, boundTypeParams, allowFreeTypeVars);
          return { kind: "Array", element: typeArgs[0]! };
        }
        case "ArrayBuilder": {
          const typeArgs = this.expectTypeOnlyArgs(name, 1, args, span, boundTypeParams, allowFreeTypeVars);
          return makeArrayBuilderTy(typeArgs[0]!);
        }
        case "Secret": {
          const typeArgs = this.expectTypeOnlyArgs(name, 1, args, span, boundTypeParams, allowFreeTypeVars);
          return { kind: "Secret", inner: typeArgs[0]! };
        }
        case "Outcome": {
          const typeArgs = this.expectTypeOnlyArgs(name, 2, args, span, boundTypeParams, allowFreeTypeVars);
          return makeOutcomeTy(typeArgs[0]!, typeArgs[1]!);
        }
        default:
          break;
      }

      // Local declarations
      const dom = this.domains.get(name);
      if (dom !== undefined) {
        if (args.length !== 0) {
          throw new TautTypeError("TypeArityMismatch", `Domain '${name}' takes 0 type arguments`, span);
        }
        return {
          kind: "Domain",
          moduleName: dom.moduleName,
          name: dom.name,
          base: dom.base,
          min: dom.min,
          max: dom.max,
          unnarrowed: false,
        };
      }
      const opq = this.opaques.get(name);
      if (opq !== undefined) {
        const typeArgs = this.expectTypeOnlyArgs(name, opq.typeParams.length, args, span, boundTypeParams, allowFreeTypeVars);
        return { kind: "Opaque", moduleName: opq.moduleName, name: opq.name, args: typeArgs };
      }
      const st = this.structs.get(name);
      if (st !== undefined) {
        const typeArgs = this.expectTypeOnlyArgs(name, st.typeParams.length, args, span, boundTypeParams, allowFreeTypeVars);
        return { kind: "Struct", moduleName: st.moduleName, name: st.name, args: typeArgs };
      }
      const adt = this.adts.get(name);
      if (adt !== undefined) {
        const typeArgs = this.expectTypeOnlyArgs(name, adt.typeParams.length, args, span, boundTypeParams, allowFreeTypeVars);
        return { kind: "Adt", moduleName: adt.moduleName, name: adt.name, args: typeArgs, isOpen: adt.isOpen };
      }
      const err = this.errors.get(name);
      if (err !== undefined) {
        if (args.length !== 0) {
          throw new TautTypeError("TypeArityMismatch", `Error type '${name}' takes 0 type arguments`, span);
        }
        return { kind: "Error", moduleName: err.moduleName, name: err.name };
      }

      throw new TautTypeError("UnknownType", `Unknown type '${name}'`, span);
    }

    // Qualified imported type: `Mod.Type` or `A.B.Type`
    const modPrefix = segs.slice(0, -1);
    const typeName = segs[segs.length - 1]!;
    const iface = this.lookupModulePrefix(modPrefix, span);
    if (iface === null) {
      throw new TautTypeError("UnknownModule", `Unknown module '${modPrefix.join(".")}'`, span);
    }

    const dom = iface.domains.get(typeName);
    if (dom !== undefined) {
      if (!dom.isPub) throw new TautTypeError("PrivateSymbolAccess", `Domain '${typeName}' is private to '${iface.moduleName}'`, span);
      if (args.length !== 0) throw new TautTypeError("TypeArityMismatch", `Domain '${typeName}' takes 0 type arguments`, span);
      return {
        kind: "Domain",
        moduleName: dom.moduleName,
        name: dom.name,
        base: dom.base,
        min: dom.min,
        max: dom.max,
        unnarrowed: false,
      };
    }
    const opq = iface.opaques.get(typeName);
    if (opq !== undefined) {
      if (!opq.isPub) throw new TautTypeError("PrivateSymbolAccess", `Opaque type '${typeName}' is private to '${iface.moduleName}'`, span);
      const typeArgs = this.expectTypeOnlyArgs(typeName, opq.typeParams.length, args, span, boundTypeParams, allowFreeTypeVars);
      return { kind: "Opaque", moduleName: opq.moduleName, name: opq.name, args: typeArgs };
    }
    const st = iface.structs.get(typeName);
    if (st !== undefined) {
      if (!st.isPub) throw new TautTypeError("PrivateSymbolAccess", `Struct '${typeName}' is private to '${iface.moduleName}'`, span);
      const typeArgs = this.expectTypeOnlyArgs(typeName, st.typeParams.length, args, span, boundTypeParams, allowFreeTypeVars);
      return { kind: "Struct", moduleName: st.moduleName, name: st.name, args: typeArgs };
    }
    const adt = iface.adts.get(typeName);
    if (adt !== undefined) {
      if (!adt.isPub) throw new TautTypeError("PrivateSymbolAccess", `ADT '${typeName}' is private to '${iface.moduleName}'`, span);
      const typeArgs = this.expectTypeOnlyArgs(typeName, adt.typeParams.length, args, span, boundTypeParams, allowFreeTypeVars);
      return { kind: "Adt", moduleName: adt.moduleName, name: adt.name, args: typeArgs, isOpen: adt.isOpen };
    }
    const err = iface.errors.get(typeName);
    if (err !== undefined) {
      if (!err.isPub) throw new TautTypeError("PrivateSymbolAccess", `Error type '${typeName}' is private to '${iface.moduleName}'`, span);
      if (args.length !== 0) throw new TautTypeError("TypeArityMismatch", `Error type '${typeName}' takes 0 type arguments`, span);
      return { kind: "Error", moduleName: err.moduleName, name: err.name };
    }

    throw new TautTypeError("UnknownType", `Module '${iface.moduleName}' exports no type '${typeName}'`, span);
  }

  private expectTypeOnlyArgs(
    name: string,
    expectedCount: number,
    args: readonly TypeArg[],
    span: Span,
    boundTypeParams: ReadonlySet<string>,
    allowFreeTypeVars: boolean,
  ): Ty[] {
    if (args.length !== expectedCount) {
      throw new TautTypeError(
        "TypeArityMismatch",
        `Type '${name}' expects ${expectedCount} type argument(s), got ${args.length}`,
        span,
      );
    }
    return args.map((arg) => {
      if (arg.kind === "IntTypeArg") {
        throw new TautTypeError(
          "TypeMismatch",
          `Type '${name}' expects type arguments, not integer argument '${arg.raw}'`,
          arg.span,
        );
      }
      return this.resolveTypeExpr(arg, boundTypeParams, allowFreeTypeVars);
    });
  }

  // ==========================================================================
  // Pass 2: Typecheck Invariants, Contracts & Function/Let Bodies
  // ==========================================================================

  private checkDeclarationBodies(): void {
    // M5 / N7 / N8: Reject direct and indirect cyclic non-function top-level `let` definitions
    // (including cycles through local `fn`s and lambdas) and record topological init order!
    const topLets = new Map<string, LetDecl>();
    const topFns = new Map<string, FnDecl>();
    for (const decl of this.mod.decls) {
      if (decl.kind === "LetDecl") topLets.set(decl.name.name, decl);
      else if (decl.kind === "FnDecl") topFns.set(decl.name.name, decl);
    }
    const letOrder = this.sortTopLevelLets(topLets, topFns);
    this.topLevelLetOrder = letOrder;

    // Check top-level `let` values in dependency order BEFORE type invariants and function bodies
    // so invariants referencing unannotated top-level `let` bindings resolve cleanly!
    for (const letName of letOrder) {
      const decl = topLets.get(letName)!;
      const expected = this.values.get(decl.name.name)?.type ?? null;
      const actual = this.checkExpr(decl.value, this.makeScope([]), expected);
      if (expected !== null) {
        this.assertAssignable(decl.value, actual, expected, decl.value.span);
      } else {
        this.values.set(decl.name.name, { isPub: decl.isPub, type: actual });
      }
    }

    const hasTopSelf = this.fns.has("self") || this.values.has("self");
    for (const decl of this.mod.decls) {
      if (decl.kind === "DomainDecl") {
        if (decl.invariants.length > 0 && hasTopSelf) {
          throw new TautTypeError(
            "VariableShadowingForbidden",
            "Top-level declaration 'self' conflicts with `self` binding inside `invariant` clause",
            decl.invariants[0]!.span,
          );
        }
        const def = this.domains.get(decl.name.name)!;
        const selfTy: DomainTy = {
          kind: "Domain",
          moduleName: def.moduleName,
          name: def.name,
          base: def.base,
          min: def.min,
          max: def.max,
          unnarrowed: false,
        };
        for (const inv of decl.invariants) {
          this.checkContractBool(inv, this.makeScope([["self", selfTy]]));
        }
      } else if (decl.kind === "OpaqueTypeDecl") {
        if (decl.invariants.length > 0 && hasTopSelf) {
          throw new TautTypeError(
            "VariableShadowingForbidden",
            "Top-level declaration 'self' conflicts with `self` binding inside `invariant` clause",
            decl.invariants[0]!.span,
          );
        }
        const def = this.opaques.get(decl.name.name)!;
        const selfTy: Ty = def.baseType ?? {
          kind: "Opaque",
          moduleName: def.moduleName,
          name: def.name,
          args: def.typeParams.map((n) => ({ kind: "TypeVar", name: n })),
        };
        for (const inv of decl.invariants) {
          this.checkContractBool(inv, this.makeScope([["self", selfTy]]));
        }
      } else if (decl.kind === "StructDecl") {
        if (decl.invariants.length > 0 && hasTopSelf) {
          throw new TautTypeError(
            "VariableShadowingForbidden",
            "Top-level declaration 'self' conflicts with `self` binding inside `invariant` clause",
            decl.invariants[0]!.span,
          );
        }
        const def = this.structs.get(decl.name.name)!;
        const selfTy: StructTy = {
          kind: "Struct",
          moduleName: def.moduleName,
          name: def.name,
          args: def.typeParams.map((n) => ({ kind: "TypeVar", name: n })),
        };
        for (const inv of decl.invariants) {
          this.checkContractBool(inv, this.makeScope([["self", selfTy]]));
        }
      }
    }

    for (const decl of this.mod.decls) {
      if (decl.kind === "FnDecl") {
        this.checkFnDecl(decl);
      }
    }
  }

  private sortTopLevelLets(
    topLets: ReadonlyMap<string, LetDecl>,
    topFns: ReadonlyMap<string, FnDecl>,
  ): string[] {
    const collectPatNames = (pat: Pattern, out: Set<string>): void => {
      switch (pat.kind) {
        case "VarPat":
          out.add(pat.name.name);
          return;
        case "OrPat":
          for (const a of pat.alternatives) collectPatNames(a, out);
          return;
        case "TuplePat":
          for (const e of pat.elements) collectPatNames(e, out);
          return;
        case "RecordPat":
          for (const f of pat.fields) collectPatNames(f.pattern, out);
          return;
        case "ConstructorPat":
          if (pat.payload === null) return;
          if (pat.payload.kind === "Tuple") {
            for (const a of pat.payload.args) collectPatNames(a, out);
          } else {
            for (const f of pat.payload.fields) collectPatNames(f.pattern, out);
          }
          return;
        default:
          return;
      }
    };

    // Helper: collect nominal type names referenced inside a TypeExpr (for H7 invariant deps)
    const collectTypeExprNames = (te: TypeExpr, out: Set<string>): void => {
      switch (te.kind) {
        case "NamedType": {
          const segs = te.path.segments;
          if (segs.length === 1) out.add(segs[0]!.name);
          for (const a of te.args) {
            if (a.kind !== "IntTypeArg") collectTypeExprNames(a, out);
          }
          return;
        }
        case "TupleType":
          for (const e of te.elements) collectTypeExprNames(e, out);
          return;
        case "RecordType":
          for (const f of te.fields) collectTypeExprNames(f.type, out);
          return;
        case "FnType":
          for (const p of te.params) collectTypeExprNames(p, out);
          collectTypeExprNames(te.returnType, out);
          return;
        default:
          return;
      }
    };

    const topTypeInvs = new Map<string, readonly Expr[]>();
    const topTypeFieldExprs = new Map<string, readonly TypeExpr[]>();
    // M1: Map variant constructor names (`Ci`) to their owning `AdtDecl`/`ErrorDecl` name so
    // constructor expressions in function bodies or matches trace payload domain invariants!
    const topCtors = new Map<string, string>();
    for (const decl of this.mod.decls) {
      if (decl.kind === "DomainDecl") {
        if (decl.invariants.length > 0) topTypeInvs.set(decl.name.name, decl.invariants);
      } else if (decl.kind === "StructDecl") {
        if (decl.invariants.length > 0) topTypeInvs.set(decl.name.name, decl.invariants);
        topTypeFieldExprs.set(decl.name.name, decl.fields.map((f) => f.type));
      } else if (decl.kind === "OpaqueTypeDecl") {
        if (decl.invariants.length > 0) topTypeInvs.set(decl.name.name, decl.invariants);
        if (decl.baseType !== null) topTypeFieldExprs.set(decl.name.name, [decl.baseType]);
      } else if (decl.kind === "AdtDecl") {
        // S2 + M1: Trace ADT variant payload types & constructor names!
        const tes: TypeExpr[] = [];
        for (const v of decl.variants) {
          topCtors.set(v.name.name, decl.name.name);
          if (v.payload?.kind === "Tuple") {
            for (const te of v.payload.types) tes.push(te);
          } else if (v.payload?.kind === "Record") {
            for (const f of v.payload.fields) tes.push(f.type);
          }
        }
        if (tes.length > 0) topTypeFieldExprs.set(decl.name.name, tes);
      } else if (decl.kind === "ErrorDecl") {
        // S2 + M1: Trace Error variant payload types & constructor names!
        const tes: TypeExpr[] = [];
        for (const v of decl.variants) {
          topCtors.set(v.name.name, decl.name.name);
          if (v.payload?.kind === "Tuple") {
            for (const te of v.payload.types) tes.push(te);
          } else if (v.payload?.kind === "Record") {
            for (const f of v.payload.fields) tes.push(f.type);
          }
        }
        if (tes.length > 0) topTypeFieldExprs.set(decl.name.name, tes);
      }
    }

    // Iterative worklist collector (safe on 3,000+ chained binary ops) that traces references
    // to top-level `let`s, local `fn`s, AND nominal types with invariants (H7), INCLUDING inside lambdas.
    const collectFreeTopRefs = (
      root: Expr,
      initialBound: ReadonlySet<string>,
    ): { readonly lets: Set<string>; readonly fns: Set<string>; readonly types: Set<string> } => {
      const lets = new Set<string>();
      const fns = new Set<string>();
      const types = new Set<string>();
      const stack: { readonly expr: Expr; readonly bound: ReadonlySet<string> }[] = [
        { expr: root, bound: initialBound },
      ];

      while (stack.length > 0) {
        const { expr, bound } = stack.pop()!;
        switch (expr.kind) {
          case "VarExpr":
            if (!bound.has(expr.name)) {
              if (topLets.has(expr.name)) lets.add(expr.name);
              else if (topFns.has(expr.name)) fns.add(expr.name);
              else if (topTypeInvs.has(expr.name) || topTypeFieldExprs.has(expr.name)) types.add(expr.name);
              const ctorOwner = topCtors.get(expr.name);
              if (ctorOwner !== undefined) types.add(ctorOwner);
            }
            break;
          case "PathExpr": {
            const segs = expr.path.segments;
            if (segs.length === 1) {
              const nm = segs[0]!.name;
              if (!bound.has(nm)) {
                if (topLets.has(nm)) lets.add(nm);
                else if (topFns.has(nm)) fns.add(nm);
                else if (topTypeInvs.has(nm) || topTypeFieldExprs.has(nm)) types.add(nm);
                const ctorOwner = topCtors.get(nm);
                if (ctorOwner !== undefined) types.add(ctorOwner);
              }
            } else if (segs.length >= 2) {
              // M1: Qualified variant constructor `Sh.Ci(3)` / `Type.Ctor`
              const ownerSeg = segs[segs.length - 2]!.name;
              const leafSeg = segs[segs.length - 1]!.name;
              if (topTypeInvs.has(ownerSeg) || topTypeFieldExprs.has(ownerSeg)) types.add(ownerSeg);
              const ctorOwner = topCtors.get(leafSeg);
              if (ctorOwner !== undefined) types.add(ctorOwner);
            }
            break;
          }
          case "LambdaExpr": {
            // S2: Trace lambda parameter & return type annotations for invariant dependencies!
            const innerBound = new Set(bound);
            for (const p of expr.params) {
              if (p.type !== null) collectTypeExprNames(p.type, types);
              innerBound.add(p.name.name);
            }
            if (expr.returnType !== null) collectTypeExprNames(expr.returnType, types);
            stack.push({ expr: expr.body, bound: innerBound });
            break;
          }
          case "ParenExpr":
            stack.push({ expr: expr.inner, bound });
            break;
          case "UnaryExpr":
            stack.push({ expr: expr.operand, bound });
            break;
          case "BinaryExpr":
          case "PipeExpr":
            stack.push({ expr: expr.right, bound });
            stack.push({ expr: expr.left, bound });
            break;
          case "FieldExpr":
          case "TupleIndexExpr":
          case "AwaitExpr":
          case "TryPropagateExpr":
            stack.push({ expr: expr.target, bound });
            break;
          case "IndexExpr":
            stack.push({ expr: expr.index, bound });
            stack.push({ expr: expr.target, bound });
            break;
          case "CallExpr":
            stack.push({ expr: expr.callee, bound });
            for (const a of expr.args) {
              if (a.kind === "FoldInvariantArg") {
                const invBound = new Set(bound);
                for (const p of a.params) invBound.add(p.name);
                stack.push({ expr: a.body, bound: invBound });
              } else {
                stack.push({ expr: a.value, bound });
              }
            }
            break;
          case "TupleExpr":
          case "ArrayExpr":
            for (const e of expr.elements) stack.push({ expr: e, bound });
            break;
          case "RecordLitExpr":
            if (expr.spread !== null) stack.push({ expr: expr.spread, bound });
            for (const f of expr.fields) stack.push({ expr: f.value, bound });
            break;
          case "StructLitExpr":
            if (expr.path.segments.length === 1) {
              const nm = expr.path.segments[0]!.name;
              if (topTypeInvs.has(nm) || topTypeFieldExprs.has(nm)) types.add(nm);
            }
            if (expr.spread !== null) stack.push({ expr: expr.spread, bound });
            for (const f of expr.fields) stack.push({ expr: f.value, bound });
            break;
          case "BlockExpr": {
            const blockBound = new Set(bound);
            for (const s of expr.stmts) {
              if (s.kind === "LetStmt") {
                if (s.type !== null) collectTypeExprNames(s.type, types);
                stack.push({ expr: s.value, bound: new Set(blockBound) });
                collectPatNames(s.pattern, blockBound);
              } else {
                stack.push({ expr: s.expr, bound: new Set(blockBound) });
              }
            }
            if (expr.tail !== null) stack.push({ expr: expr.tail, bound: blockBound });
            break;
          }
          case "IfExpr":
            stack.push({ expr: expr.condition, bound });
            stack.push({ expr: expr.thenBranch, bound });
            if (expr.elseBranch !== null) stack.push({ expr: expr.elseBranch, bound });
            break;
          case "MatchExpr":
            stack.push({ expr: expr.scrutinee, bound });
            for (const arm of expr.arms) {
              const armBound = new Set(bound);
              collectPatNames(arm.pattern, armBound);
              stack.push({ expr: arm.body, bound: armBound });
            }
            break;
          case "TryExpr":
            stack.push({ expr: expr.body, bound });
            for (const arm of expr.arms) {
              const armBound = new Set(bound);
              collectPatNames(arm.pattern, armBound);
              stack.push({ expr: arm.body, bound: armBound });
            }
            break;
          case "ForExpr": {
            stack.push({ expr: expr.iterable, bound });
            const loopBound = new Set(bound);
            collectPatNames(expr.pattern, loopBound);
            if (expr.key !== null) stack.push({ expr: expr.key, bound: loopBound });
            stack.push({ expr: expr.body, bound: loopBound });
            break;
          }
          case "FailExpr":
            stack.push({ expr: expr.error, bound });
            break;
          default:
            break;
        }
      }
      return { lets, fns, types };
    };

    // H7: Memoize direct refs of each local function (body + requires + ensures + decreases)
    const fnDirectRefs = new Map<string, { readonly lets: Set<string>; readonly fns: Set<string>; readonly types: Set<string> }>();
    const getFnRefs = (fnName: string): { readonly lets: Set<string>; readonly fns: Set<string>; readonly types: Set<string> } => {
      let cached = fnDirectRefs.get(fnName);
      if (cached !== undefined) return cached;
      const decl = topFns.get(fnName);
      const lets = new Set<string>();
      const fns = new Set<string>();
      const types = new Set<string>();
      if (decl !== undefined) {
        // S2: Trace `fn.params` & `fn.returnType` nominal type annotations!
        for (const p of decl.params) {
          if (p.type !== null) collectTypeExprNames(p.type, types);
        }
        if (decl.returnType !== null) collectTypeExprNames(decl.returnType, types);
        const paramBound = new Set(decl.params.map((p) => p.name.name));
        const merge = (r: { readonly lets: Set<string>; readonly fns: Set<string>; readonly types: Set<string> }) => {
          for (const l of r.lets) lets.add(l);
          for (const f of r.fns) fns.add(f);
          for (const t of r.types) types.add(t);
        };
        if (decl.body !== null) merge(collectFreeTopRefs(decl.body, paramBound));
        for (const req of decl.requires) merge(collectFreeTopRefs(req, paramBound));
        const ensBound = new Set(paramBound);
        ensBound.add("outcome");
        for (const ens of decl.ensures) merge(collectFreeTopRefs(ens, ensBound));
        if (decl.decreases !== null) merge(collectFreeTopRefs(decl.decreases, paramBound));
      }
      cached = { lets, fns, types };
      fnDirectRefs.set(fnName, cached);
      return cached;
    };

    // H7: Expand every top-level `let`'s direct + indirect (through local `fn`s, contracts, AND type invariants) deps.
    const letDeps = new Map<string, Set<string>>();
    for (const [letName, decl] of topLets) {
      const direct = collectFreeTopRefs(decl.value, new Set());
      const deps = new Set<string>(direct.lets);
      const visitedFns = new Set<string>();
      const visitedTypes = new Set<string>();
      const fnQueue: string[] = [...direct.fns];
      const typeQueue: string[] = [...direct.types];
      if (decl.type !== null) {
        const annTypes = new Set<string>();
        collectTypeExprNames(decl.type, annTypes);
        for (const t of annTypes) typeQueue.push(t);
      }
      while (fnQueue.length > 0 || typeQueue.length > 0) {
        while (fnQueue.length > 0) {
          const fnName = fnQueue.pop()!;
          if (visitedFns.has(fnName)) continue;
          visitedFns.add(fnName);
          const refs = getFnRefs(fnName);
          for (const l of refs.lets) deps.add(l);
          for (const f of refs.fns) if (!visitedFns.has(f)) fnQueue.push(f);
          for (const t of refs.types) if (!visitedTypes.has(t)) typeQueue.push(t);
        }
        while (typeQueue.length > 0) {
          const tName = typeQueue.pop()!;
          if (visitedTypes.has(tName)) continue;
          visitedTypes.add(tName);
          const invs = topTypeInvs.get(tName);
          if (invs !== undefined) {
            const selfBound = new Set<string>(["self"]);
            for (const inv of invs) {
              const r = collectFreeTopRefs(inv, selfBound);
              for (const l of r.lets) deps.add(l);
              for (const f of r.fns) if (!visitedFns.has(f)) fnQueue.push(f);
              for (const t of r.types) if (!visitedTypes.has(t)) typeQueue.push(t);
            }
          }
          const fieldTes = topTypeFieldExprs.get(tName);
          if (fieldTes !== undefined) {
            const subTypes = new Set<string>();
            for (const te of fieldTes) collectTypeExprNames(te, subTypes);
            for (const t of subTypes) if (!visitedTypes.has(t)) typeQueue.push(t);
          }
        }
      }
      letDeps.set(letName, deps);
    }

    const state = new Map<string, "visiting" | "visited">();
    const order: string[] = [];

    const visit = (name: string): void => {
      const st = state.get(name);
      if (st === "visited") return;
      const decl = topLets.get(name)!;
      if (st === "visiting") {
        throw new TautTypeError(
          "CyclicTopLevelValue",
          `Cyclic non-function top-level value definition involving '${name}'`,
          decl.span,
        );
      }
      state.set(name, "visiting");
      const deps = letDeps.get(name)!;
      for (const dep of deps) {
        visit(dep);
      }
      state.set(name, "visited");
      order.push(name);
    };

    for (const name of topLets.keys()) {
      visit(name);
    }
    return order;
  }

  private checkFnDecl(decl: FnDecl): void {
    const sig = this.fnSigs.get(decl)!;

    // M2: Top-level `let`/`fn` named `outcome` cannot coexist with `ensures`
    if (decl.ensures.length > 0 && (this.fns.has("outcome") || this.values.has("outcome"))) {
      throw new TautTypeError(
        "VariableShadowingForbidden",
        "Top-level declaration 'outcome' conflicts with `outcome` binding inside `ensures` clause",
        decl.ensures[0]!.span,
      );
    }

    // M2: Parameters cannot shadow top-level functions/values, nor `outcome` when `ensures` is present
    for (let i = 0; i < sig.params.length; i++) {
      const p = sig.params[i]!;
      const pNode = decl.params[i]!;
      if (this.fns.has(p.name) || this.values.has(p.name)) {
        throw new TautTypeError(
          "VariableShadowingForbidden",
          `Parameter '${p.name}' shadows top-level declaration '${p.name}'`,
          pNode.name.span,
        );
      }
      if (decl.ensures.length > 0 && p.name === "outcome") {
        throw new TautTypeError(
          "VariableShadowingForbidden",
          "Parameter cannot be named 'outcome' on a function with `ensures` contracts",
          pNode.name.span,
        );
      }
    }

    const savedBounds = this.currentWhereBounds;
    const savedTypeParams = this.currentTypeParams;
    const boundsMap = new Map<string, ReadonlySet<string>>();
    for (const [tv, traits] of sig.whereBounds) {
      boundsMap.set(tv, new Set(traits));
    }
    this.currentWhereBounds = boundsMap;
    this.currentTypeParams = new Set(sig.typeParams);

    try {
      const baseEntries: [string, Ty][] = sig.params.map((p) => [p.name, p.type]);

      // Check `requires`
      for (const req of decl.requires) {
        this.checkContractBool(req, this.makeScope(baseEntries));
      }

      // Check `decreases`
      if (decl.decreases !== null) {
        const savedContract = this.inContract;
        this.inContract = true;
        try {
          const decTy = this.checkExpr(decl.decreases, this.makeScope(baseEntries), null);
          if (!this.isWellFoundedMeasureType(decTy)) {
            throw new TautTypeError(
              "InvalidDecreasesType",
              `\`decreases\` measure must be an integer, numeric domain, ADT, or tuple of measures, got \`${formatType(decTy)}\``,
              decl.decreases.span,
            );
          }
        } finally {
          this.inContract = savedContract;
        }
      }

      // Check `ensures` (with `outcome: Outcome(returnType, failsErrorTy)`)
      const failsErrorTy = normalizeErrorSet(sig.fails);
      const outcomeTy = makeOutcomeTy(sig.returnType, failsErrorTy);
      for (const ens of decl.ensures) {
        this.checkContractBool(ens, this.makeScope([...baseEntries, ["outcome", outcomeTy]]));
      }

      // Check body (if present; `remote fn` stubs may omit body)
      if (decl.body !== null) {
        const savedFn = this.currentFn;
        const savedContract = this.inContract;
        this.currentFn = {
          returnType: sig.returnType,
          fails: sig.fails,
          failsKeys: new Set(sig.fails.map(errorKey)),
          uses: new Set(sig.uses),
        };
        this.inContract = sig.isContractOnly;
        try {
          const bodyScope = this.makeScope(baseEntries);
          const bodyTy = this.checkExpr(decl.body, bodyScope, sig.returnType);
          this.assertAssignable(decl.body, bodyTy, sig.returnType, decl.body.span);
        } finally {
          this.currentFn = savedFn;
          this.inContract = savedContract;
        }
      }
    } finally {
      this.currentWhereBounds = savedBounds;
      this.currentTypeParams = savedTypeParams;
    }
  }

  private isWellFoundedMeasureType(ty: Ty): boolean {
    if (
      ty.kind === "Int" ||
      ty.kind === "Int32" ||
      ty.kind === "BigInt" ||
      ty.kind === "DecimalBig" ||
      ty.kind === "Adt" ||
      ty.kind === "Domain"
    ) {
      return true;
    }
    if (ty.kind === "Tuple") {
      return ty.elements.every((e) => this.isWellFoundedMeasureType(e));
    }
    return false;
  }

  private checkContractBool(expr: Expr, scope: LocalScope): void {
    const savedContract = this.inContract;
    const savedFn = this.currentFn;
    this.inContract = true;
    this.currentFn = null;
    try {
      const ty = this.checkExpr(expr, scope, TY_BOOL);
      this.assertAssignable(expr, ty, TY_BOOL, expr.span);
    } finally {
      this.inContract = savedContract;
      this.currentFn = savedFn;
    }
  }

  // ==========================================================================
  // Lexical Scopes (Zero Variable Shadowing — SPEC §2.2.1)
  // ==========================================================================

  private makeScope(entries: readonly [string, Ty][], parent: LocalScope | null = null): LocalScope {
    const bindings = new Map<string, Ty>();
    for (const [k, v] of entries) {
      bindings.set(k, v);
    }
    return { parent, bindings };
  }

  private lookupLocal(scope: LocalScope, name: string): Ty | null {
    let cur: LocalScope | null = scope;
    while (cur !== null) {
      const found = cur.bindings.get(name);
      if (found !== undefined) return found;
      cur = cur.parent;
    }
    return null;
  }

  private bindLocal(scope: LocalScope, name: string, ty: Ty, span: Span): void {
    if (name === "_") return;
    if (this.lookupLocal(scope, name) !== null || this.fns.has(name) || this.values.has(name)) {
      throw new TautTypeError(
        "VariableShadowingForbidden",
        `Variable '${name}' shadows an existing binding or top-level declaration in scope (variable shadowing is forbidden in Taut)`,
        span,
      );
    }
    scope.bindings.set(name, ty);
  }

  // ==========================================================================
  // Expressions (Bidirectional Typechecking)
  // ==========================================================================

  private record(expr: Expr, ty: Ty): Ty {
    this.exprTypes.set(expr, ty);
    return ty;
  }

  private checkExpr(expr: Expr, scope: LocalScope, expected: Ty | null, hintOnly = false): Ty {
    // Unwrap raw inference variables so expressions infer cleanly from context
    let effectiveExpected: Ty | null = expected !== null && isInferVar(expected) ? null : expected;
    // Inside defining module, unwrap opaque expected type for literal inference
    if (
      effectiveExpected !== null &&
      effectiveExpected.kind === "Opaque" &&
      effectiveExpected.moduleName === this.moduleName &&
      (expr.kind === "IntLitExpr" ||
        expr.kind === "DecimalLitExpr" ||
        expr.kind === "FloatLitExpr" ||
        expr.kind === "StringLitExpr" ||
        expr.kind === "MultilineStringLitExpr" ||
        expr.kind === "BoolLitExpr" ||
        (expr.kind === "UnaryExpr" && expr.op === "-"))
    ) {
      effectiveExpected = this.resolveOpaqueBase(effectiveExpected) ?? effectiveExpected;
    }
    const ty = this.checkExprInner(expr, scope, effectiveExpected, hintOnly);
    // R2/S3: Record scoped `ArrayBuilder` region captures from referenced variables' TYPES inside lambdas!
    if (this.lambdaRegionStack.length > 0 && expr.kind === "VarExpr") {
      const top = this.lambdaRegionStack[this.lambdaRegionStack.length - 1]!;
      this.collectTyRegions(ty, top);
    }
    return this.record(expr, ty);
  }

  private checkExprInner(expr: Expr, scope: LocalScope, expected: Ty | null, hintOnly: boolean): Ty {
    switch (expr.kind) {
      case "IntLitExpr":
        return this.checkIntLiteral(expr, false, expected, hintOnly, expr);

      case "DecimalLitExpr":
        return this.checkDecimalLiteral(expr, false, expected, hintOnly, expr);

      case "FloatLitExpr": {
        if (expected !== null && expected.kind === "FiniteFloat") return TY_FINITE_FLOAT;
        return TY_FLOAT64;
      }

      case "StringLitExpr":
      case "MultilineStringLitExpr":
        return TY_TEXT;

      case "BoolLitExpr":
        return TY_BOOL;

      case "UnitExpr":
        return TY_UNIT;

      case "UnreachableExpr":
        return TY_NEVER;

      case "VarExpr": {
        const local = this.lookupLocal(scope, expr.name);
        if (local !== null) return local;
        const topVal = this.values.get(expr.name);
        if (topVal !== undefined) return topVal.type;
        const fnSig = this.fns.get(expr.name);
        if (fnSig !== undefined) {
          return this.instantiateFnValue(fnSig, expected, expr.span);
        }
        throw new TautTypeError("UnknownIdentifier", `Unknown identifier '${expr.name}'`, expr.span);
      }

      case "PathExpr":
        return this.checkPathExpr(expr, expected, hintOnly);

      case "ParenExpr":
        return this.checkExpr(expr.inner, scope, expected, hintOnly);

      case "TupleExpr": {
        const expElems =
          expected !== null && expected.kind === "Tuple" && expected.elements.length === expr.elements.length
            ? expected.elements
            : null;
        const elemTypes = expr.elements.map((e, i) => {
          const expI = expElems ? expElems[i]! : null;
          if (expI !== null && !hintOnly && !isInferVar(expI)) {
            const actualI = this.checkExpr(e, scope, expI, false);
            // B1: `e` is the tuple element itself, so its obligation path is relative to `e` (null), NOT the outer tuple!
            this.assertAssignable(e, actualI, expI, e.span, true, null);
            return this.mergeRegionsIntoExpected(expI, actualI);
          }
          const hintI = expI !== null && !isInferVar(expI) ? this.unnarrowedHint(expI) : null;
          return this.checkExpr(e, scope, hintI, true);
        });
        return { kind: "Tuple", elements: elemTypes };
      }

      case "ArrayExpr": {
        const rawExpElem = expected !== null && expected.kind === "Array" ? expected.element : null;
        const concreteExpElem = rawExpElem !== null && !isInferVar(rawExpElem) ? rawExpElem : null;
        if (expr.elements.length === 0) {
          if (concreteExpElem !== null) return { kind: "Array", element: concreteExpElem };
          throw new TautTypeError(
            "TypeMismatch",
            "Cannot infer element type of empty array literal `[]` without a type annotation",
            expr.span,
          );
        }
        if (concreteExpElem !== null && !hintOnly) {
          // Required concrete element type: check every element uniformly against `concreteExpElem` (order-independent!)
          let elemTy = concreteExpElem;
          for (const el of expr.elements) {
            const t = this.checkExpr(el, scope, concreteExpElem, false);
            this.assertAssignable(el, t, concreteExpElem, el.span);
            elemTy = this.mergeRegionsIntoExpected(elemTy, t);
          }
          return { kind: "Array", element: elemTy };
        }
        // N4: Unannotated or hint-only array literal: never force earlier element's narrowed type onto later elements!
        const baseHint = concreteExpElem !== null ? this.unnarrowedHint(concreteExpElem) : null;
        let elemTy: Ty | null = null;
        for (const el of expr.elements) {
          const elHint = elemTy !== null ? this.unnarrowedHint(elemTy) : baseHint;
          const t = this.checkExpr(el, scope, elHint, true);
          elemTy = elemTy === null ? t : this.joinBranchTypes(elemTy, t, el.span);
        }
        return { kind: "Array", element: elemTy! };
      }

      case "RecordLitExpr":
        return this.checkRecordLitExpr(expr, scope, expected, hintOnly);

      case "StructLitExpr":
        return this.checkStructLitExpr(expr, scope, expected, hintOnly);

      case "BlockExpr":
        return this.checkBlockExpr(expr, scope, expected, hintOnly);

      case "UnaryExpr":
        return this.checkUnaryExpr(expr, scope, expected, hintOnly);

      case "BinaryExpr":
        return this.checkBinaryExpr(expr, scope, expected);

      case "PipeExpr":
        return this.checkPipeExpr(expr, scope, expected);

      case "FieldExpr":
        return this.checkFieldExpr(expr, scope, expected);

      case "TupleIndexExpr": {
        const targetTy = this.checkExpr(expr.target, scope, null);
        if (targetTy.kind !== "Tuple") {
          throw new TautTypeError(
            "InvalidTupleIndex",
            `Cannot apply tuple index '.${expr.index}' to non-tuple type \`${formatType(targetTy)}\``,
            expr.span,
          );
        }
        if (expr.index < 0 || expr.index >= targetTy.elements.length) {
          throw new TautTypeError(
            "InvalidTupleIndex",
            `Tuple index ${expr.index} out of bounds for tuple of length ${targetTy.elements.length}`,
            expr.indexSpan,
          );
        }
        return targetTy.elements[expr.index]!;
      }

      case "IndexExpr": {
        const targetTy = this.checkExpr(expr.target, scope, null);
        if (targetTy.kind !== "Array") {
          throw new TautTypeError(
            "NonIndexableType",
            `Cannot index into non-Array type \`${formatType(targetTy)}\``,
            expr.span,
          );
        }
        const idxTy = this.checkExpr(expr.index, scope, TY_INT);
        this.assertAssignable(expr.index, idxTy, TY_INT, expr.index.span);
        return targetTy.element;
      }

      case "CallExpr":
        return this.checkCallExpr(expr, scope, expected, false, false, hintOnly);

      case "TryPropagateExpr": {
        if (this.inContract) {
          throw new TautTypeError(
            "ImpureContractExpr",
            "Postfix `?` error propagation is not allowed inside contracts",
            expr.span,
          );
        }
        const savedSeen = this.propagatedFailsSeen;
        this.propagatedFailsSeen = false;
        let ty: Ty;
        try {
          ty = this.checkPropagatableTarget(expr.target, scope, expected, false);
          if (!this.propagatedFailsSeen) {
            throw new TautTypeError(
              "TypeMismatch",
              "Postfix `?` applied to an infallible expression",
              expr.span,
            );
          }
        } finally {
          this.propagatedFailsSeen = savedSeen;
        }
        return ty;
      }

      case "AwaitExpr": {
        if (this.inContract) {
          throw new TautTypeError("ImpureContractExpr", "`.await` is not allowed inside contracts", expr.span);
        }
        if (this.currentFn === null || !this.currentFn.uses.has("Async")) {
          throw new TautTypeError(
            "MissingCapability",
            "`.await` requires `Async` in the enclosing function's `uses` set",
            expr.span,
          );
        }
        const savedAwaited = this.awaitedAsyncSeen;
        this.awaitedAsyncSeen = false;
        let ty: Ty;
        try {
          ty = this.checkAwaitableTarget(expr.target, scope, expected, false);
          if (!this.awaitedAsyncSeen) {
            throw new TautTypeError(
              "InvalidAwait",
              "`.await` applied to a non-async expression",
              expr.span,
            );
          }
        } finally {
          this.awaitedAsyncSeen = savedAwaited;
        }
        return ty;
      }

      case "FailExpr":
        return this.checkFailExpr(expr, scope);

      case "IfExpr":
        return this.checkIfExpr(expr, scope, expected, hintOnly);

      case "MatchExpr":
        return this.checkMatchExpr(expr, scope, expected, hintOnly);

      case "ForExpr":
        return this.checkForExpr(expr, scope);

      case "TryExpr":
        return this.checkTryExpr(expr, scope, expected, hintOnly);

      case "LambdaExpr":
        return this.checkLambdaExpr(expr, scope, expected);
    }
  }

  // ==========================================================================
  // Literals & Bidirectional Domain Literal Coercion
  // ==========================================================================

  private lookupDomainDef(dom: DomainTy): DomainDef | null {
    if (dom.moduleName === this.moduleName) {
      return this.domains.get(dom.name) ?? null;
    }
    return this.registry.get(dom.moduleName)?.domains.get(dom.name) ?? null;
  }

  private domainHasInvariants(dom: DomainTy): boolean {
    const def = this.lookupDomainDef(dom);
    return def !== null && def.decl.invariants.length > 0;
  }

  private checkIntLiteral(
    expr: Extract<Expr, { kind: "IntLitExpr" }>,
    negative: boolean,
    expected: Ty | null,
    hintOnly: boolean,
    outerExpr: Expr,
  ): Ty {
    const rawVal = BigInt(expr.digits);
    const val = negative ? -rawVal : rawVal;

    if (expected !== null) {
      if (expected.kind === "Int") {
        if (val < MIN_SAFE_INT_BIG || val > MAX_SAFE_INT_BIG) {
          throw new TautTypeError("InvalidLiteralBounds", `Int literal ${val} overflows 53-bit Int`, expr.span);
        }
        return TY_INT;
      }
      if (expected.kind === "Int32") {
        if (val < MIN_INT32_BIG || val > MAX_INT32_BIG) {
          throw new TautTypeError("InvalidLiteralBounds", `Int32 literal ${val} overflows Int32`, expr.span);
        }
        return TY_INT32;
      }
      if (expected.kind === "WrapInt32") {
        if (val < MIN_INT32_BIG || val > 4_294_967_295n) {
          throw new TautTypeError("InvalidLiteralBounds", `WrapInt32 literal ${val} exceeds 32-bit range`, expr.span);
        }
        return TY_WRAP_INT32;
      }
      if (expected.kind === "BigInt") return TY_BIGINT;
      if (expected.kind === "Domain" && isIntegerBase(expected.base)) {
        // In executable code, ALWAYS enforce base 53-bit/32-bit representation bounds (even if unnarrowed)
        if (!this.inContract) {
          if (expected.base.kind === "Int" && (val < MIN_SAFE_INT_BIG || val > MAX_SAFE_INT_BIG)) {
            throw new TautTypeError(
              "InvalidLiteralBounds",
              `Integer literal ${val} overflows 53-bit Int representation for domain \`${expected.name}\``,
              expr.span,
            );
          }
          if (expected.base.kind === "Int32" && (val < MIN_INT32_BIG || val > MAX_INT32_BIG)) {
            throw new TautTypeError(
              "InvalidLiteralBounds",
              `Integer literal ${val} overflows 32-bit Int32 representation for domain \`${expected.name}\``,
              expr.span,
            );
          }
        }
        if (!hintOnly && !expected.unnarrowed) {
          if (val < expected.min || val > expected.max) {
            throw new TautTypeError(
              "InvalidLiteralBounds",
              `Literal ${val} is outside nominal bounds ${expected.min}..=${expected.max} of domain \`${expected.name}\``,
              expr.span,
            );
          }
          // N9: Domains with `invariant` clauses require a narrowing obligation even on in-range literals!
          if (this.domainHasInvariants(expected)) {
            this.recordNarrowing(outerExpr, expected, outerExpr.span);
          }
          return expected;
        }
        return expected.unnarrowed ? expected : { ...expected, unnarrowed: true };
      }
    }

    if (val < MIN_SAFE_INT_BIG || val > MAX_SAFE_INT_BIG) {
      throw new TautTypeError(
        "InvalidLiteralBounds",
        `Integer literal ${val} exceeds 53-bit Int range (annotate as BigInt if intended)`,
        expr.span,
      );
    }
    return TY_INT;
  }

  private checkDecimalLiteral(
    expr: Extract<Expr, { kind: "DecimalLitExpr" }>,
    negative: boolean,
    expected: Ty | null,
    hintOnly: boolean,
    outerExpr: Expr,
  ): Ty {
    const rawScaled = BigInt(`${expr.intPart}${expr.fracPart}`);
    const scaled = negative ? -rawScaled : rawScaled;

    if (expected !== null) {
      if (expected.kind === "Decimal53") {
        if (expr.scale !== expected.scale) {
          throw new TautTypeError(
            "ScaleMismatch",
            `Decimal literal '${expr.raw}' has scale ${expr.scale}, expected Decimal53(${expected.scale})`,
            expr.span,
          );
        }
        if (scaled < MIN_SAFE_INT_BIG || scaled > MAX_SAFE_INT_BIG) {
          throw new TautTypeError("InvalidLiteralBounds", `Decimal53 literal '${expr.raw}' overflows 53-bit range`, expr.span);
        }
        return expected;
      }
      if (expected.kind === "DecimalBig") {
        if (expr.scale !== expected.scale) {
          throw new TautTypeError(
            "ScaleMismatch",
            `Decimal literal '${expr.raw}' has scale ${expr.scale}, expected DecimalBig(${expected.scale})`,
            expr.span,
          );
        }
        return expected;
      }
      if (expected.kind === "Domain" && isDecimalBase(expected.base)) {
        if (expr.scale !== expected.base.scale) {
          throw new TautTypeError(
            "ScaleMismatch",
            `Decimal literal '${expr.raw}' has scale ${expr.scale}, expected scale ${expected.base.scale} for domain \`${expected.name}\``,
            expr.span,
          );
        }
        // In executable code, ALWAYS enforce base 53-bit rep bounds for Decimal53 domains (even if unnarrowed)
        if (
          !this.inContract &&
          expected.base.kind === "Decimal53" &&
          (scaled < MIN_SAFE_INT_BIG || scaled > MAX_SAFE_INT_BIG)
        ) {
          throw new TautTypeError(
            "InvalidLiteralBounds",
            `Decimal53 literal '${expr.raw}' overflows 53-bit representation for domain \`${expected.name}\``,
            expr.span,
          );
        }
        if (!hintOnly && !expected.unnarrowed) {
          if (scaled < expected.min || scaled > expected.max) {
            throw new TautTypeError(
              "InvalidLiteralBounds",
              `Decimal literal '${expr.raw}' is outside nominal bounds of domain \`${expected.name}\``,
              expr.span,
            );
          }
          // N9: Domains with `invariant` clauses require a narrowing obligation even on in-range literals!
          if (this.domainHasInvariants(expected)) {
            this.recordNarrowing(outerExpr, expected, outerExpr.span);
          }
          return expected;
        }
        return expected.unnarrowed ? expected : { ...expected, unnarrowed: true };
      }
    }

    if (expr.scale >= DECIMAL53_MIN_SCALE && expr.scale <= DECIMAL53_MAX_SCALE && scaled >= MIN_SAFE_INT_BIG && scaled <= MAX_SAFE_INT_BIG) {
      return { kind: "Decimal53", scale: expr.scale };
    }
    return { kind: "DecimalBig", scale: expr.scale };
  }

  private isNumericLiteralExpr(expr: Expr): boolean {
    if (expr.kind === "ParenExpr") return this.isNumericLiteralExpr(expr.inner);
    if (expr.kind === "IntLitExpr" || expr.kind === "DecimalLitExpr") return true;
    if (expr.kind === "UnaryExpr" && expr.op === "-") {
      return this.isNumericLiteralExpr(expr.operand);
    }
    return false;
  }

  // N4: Recursive `unnarrowedHint` through Domain, Array, Tuple, Record, Adt (covariant), Struct (covariant)
  // Memoized by `Ty` object identity so shared Tuple DAGs (`x20 = (x19, x19)`) stay O(N) instead of O(2^N)!
  private unnarrowedHint(ty: Ty, memo?: Map<Ty, Ty>): Ty {
    switch (ty.kind) {
      case "Domain":
        return ty.unnarrowed ? ty : { ...ty, unnarrowed: true };
      case "Array": {
        const el = this.unnarrowedHint(ty.element, memo);
        return el === ty.element ? ty : { kind: "Array", element: el };
      }
      case "Tuple": {
        const cache = memo ?? new Map<Ty, Ty>();
        const hit = cache.get(ty);
        if (hit !== undefined) return hit;
        let changed = false;
        const elems = ty.elements.map((e) => {
          const ne = this.unnarrowedHint(e, cache);
          if (ne !== e) changed = true;
          return ne;
        });
        const res: Ty = changed ? { kind: "Tuple", elements: elems } : ty;
        cache.set(ty, res);
        return res;
      }
      case "Record": {
        const cache = memo ?? new Map<Ty, Ty>();
        const hit = cache.get(ty);
        if (hit !== undefined) return hit;
        let changed = false;
        const fields = new Map<string, Ty>();
        for (const [k, v] of ty.fields) {
          const nv = this.unnarrowedHint(v, cache);
          if (nv !== v) changed = true;
          fields.set(k, nv);
        }
        const res: Ty = changed ? { kind: "Record", fields } : ty;
        cache.set(ty, res);
        return res;
      }
      case "Adt":
      case "Struct": {
        if (ty.args.length === 0) return ty;
        const cache = memo ?? new Map<Ty, Ty>();
        const hit = cache.get(ty);
        if (hit !== undefined) return hit;
        const { variances } = this.getNominalVariance(ty.kind, ty.moduleName, ty.name, ty.args.length);
        let changed = false;
        const args = ty.args.map((a, i) => {
          if (variances[i] !== "Covariant") return a;
          const na = this.unnarrowedHint(a, cache);
          if (na !== a) changed = true;
          return na;
        });
        const res: Ty = changed ? { ...ty, args } : ty;
        cache.set(ty, res);
        return res;
      }
      default:
        return ty;
    }
  }

  private literalExpectedForDomain(ty: Ty): Ty | null {
    return this.unnarrowedHint(ty);
  }

  private assertFnUsableAsFirstClassValue(sig: FnSig, span: Span): void {
    if (sig.isContractOnly && !this.inContract) {
      throw new TautTypeError(
        "ContractOnlyBuiltin",
        `Specification/proof function '${sig.name}' cannot be referenced as a first-class value in executable code`,
        span,
      );
    }
    if (sig.hasRequires) {
      throw new TautTypeError(
        "RequiresFunctionAsValueForbidden",
        `Function '${sig.name}' declares \`requires\` preconditions and cannot be coerced to a first-class \`fn(...)\` value (SPEC §4.2)`,
        span,
      );
    }
  }

  /**
   * N3: Instantiate a first-class function reference (e.g., `same`, `Array.contains`),
   * checking any `where` trait bounds against the concrete instantiated types and rejecting
   * uninstantiated `where`-bounded polymorphic function values!
   */
  private instantiateFnValue(sig: FnSig, expected: Ty | null, span: Span): Ty {
    this.assertFnUsableAsFirstClassValue(sig, span);
    if (sig.typeParams.length === 0) {
      return {
        kind: "Fn",
        params: sig.params.map((p) => p.type),
        returnType: sig.returnType,
        fails: sig.fails,
        uses: sig.uses,
      };
    }

    const { paramToInfer, subst: tpSubst } = this.instantiateTypeParams(sig.typeParams);
    const instFn: Extract<Ty, { kind: "Fn" }> = {
      kind: "Fn",
      params: sig.params.map((p) => substituteTy(p.type, tpSubst)),
      returnType: substituteTy(sig.returnType, tpSubst),
      fails: sig.fails,
      uses: sig.uses,
    };

    const inferBindings = new Map<string, Ty>();
    if (expected !== null && expected.kind === "Fn" && expected.params.length === instFn.params.length) {
      for (let i = 0; i < instFn.params.length; i++) {
        unifyGeneric(instFn.params[i]!, expected.params[i]!, inferBindings);
      }
      unifyGeneric(instFn.returnType, expected.returnType, inferBindings);
    }

    // N3: Verify EVERY `where` bound is concretely instantiated and satisfied!
    if (sig.whereBounds.size > 0) {
      for (const [tv, traits] of sig.whereBounds) {
        const iv = paramToInfer.get(tv);
        const concrete = iv !== undefined ? inferBindings.get(iv.name) : undefined;
        if (concrete === undefined || containsInferVar(concrete)) {
          throw new TautTypeError(
            "TypeMismatch",
            `Cannot reference generic function '${sig.name}' with \`where ${tv}: ${traits.join(" + ")}\` as an uninstantiated first-class value`,
            span,
            "Annotate its concrete function type, call it directly, or wrap it in a typed lambda.",
          );
        }
        this.checkWhereTraits(concrete, traits, span);
      }
    }

    return substituteTy(instFn, inferBindings);
  }

  // ==========================================================================
  // Unary & Binary Operators (Strict Domain Isolation & Bidirectional Literals)
  // ==========================================================================

  private checkPropagatableTarget(
    expr: Expr,
    scope: LocalScope,
    expected: Ty | null,
    awaited: boolean,
  ): Ty {
    if (expr.kind === "ParenExpr") {
      const innerTy = this.checkPropagatableTarget(expr.inner, scope, expected, awaited);
      return this.record(expr, innerTy);
    }
    if (expr.kind === "AwaitExpr") {
      if (this.currentFn === null || !this.currentFn.uses.has("Async")) {
        throw new TautTypeError(
          "MissingCapability",
          "`.await` requires `Async` in the enclosing function's `uses` set",
          expr.span,
        );
      }
      const savedAwaited = this.awaitedAsyncSeen;
      this.awaitedAsyncSeen = false;
      let innerTy: Ty;
      try {
        innerTy = this.checkAwaitableTarget(expr.target, scope, expected, true);
        if (!this.awaitedAsyncSeen) {
          throw new TautTypeError(
            "InvalidAwait",
            "`.await` applied to a non-async expression",
            expr.span,
          );
        }
      } finally {
        this.awaitedAsyncSeen = savedAwaited;
      }
      return this.record(expr, innerTy);
    }
    if (expr.kind === "CallExpr") {
      const ty = this.checkCallExpr(expr, scope, expected, true, awaited);
      return this.record(expr, ty);
    }
    if (expr.kind === "PipeExpr") {
      const ty = this.checkPipeExpr(expr, scope, expected, true, awaited);
      return this.record(expr, ty);
    }
    return this.checkExpr(expr, scope, expected);
  }

  private checkAwaitableTarget(
    expr: Expr,
    scope: LocalScope,
    expected: Ty | null,
    propagatedWithQ: boolean,
  ): Ty {
    if (expr.kind === "ParenExpr") {
      const innerTy = this.checkAwaitableTarget(expr.inner, scope, expected, propagatedWithQ);
      return this.record(expr, innerTy);
    }
    if (expr.kind === "TryPropagateExpr") {
      const savedSeen = this.propagatedFailsSeen;
      this.propagatedFailsSeen = false;
      let innerTy: Ty;
      try {
        innerTy = this.checkPropagatableTarget(expr.target, scope, expected, true);
        if (!this.propagatedFailsSeen) {
          throw new TautTypeError(
            "TypeMismatch",
            "Postfix `?` applied to an infallible expression",
            expr.span,
          );
        }
      } finally {
        this.propagatedFailsSeen = savedSeen;
      }
      return this.record(expr, innerTy);
    }
    if (expr.kind === "CallExpr") {
      const ty = this.checkCallExpr(expr, scope, expected, propagatedWithQ, true);
      return this.record(expr, ty);
    }
    if (expr.kind === "PipeExpr") {
      const ty = this.checkPipeExpr(expr, scope, expected, propagatedWithQ, true);
      return this.record(expr, ty);
    }
    return this.checkExpr(expr, scope, expected);
  }

  private checkUnaryExpr(expr: UnaryExpr, scope: LocalScope, expected: Ty | null, hintOnly: boolean): Ty {
    if (expr.op === "!") {
      const inner = this.checkExpr(expr.operand, scope, TY_BOOL);
      this.assertAssignable(expr.operand, inner, TY_BOOL, expr.operand.span);
      return TY_BOOL;
    }

    // Unary `-`: handle negated literals directly for exact MIN_INT32 / domain literal bounds
    if (expr.operand.kind === "IntLitExpr") {
      const ty = this.checkIntLiteral(expr.operand, true, expected, hintOnly, expr);
      this.record(expr.operand, ty);
      return ty;
    }
    if (expr.operand.kind === "DecimalLitExpr") {
      const ty = this.checkDecimalLiteral(expr.operand, true, expected, hintOnly, expr);
      this.record(expr.operand, ty);
      return ty;
    }

    // N4: Unary `-` on compound expression (e.g. `-(if c { a - b } else { a })`) passes an
    // unnarrowed hint only — never prematurely narrowing the inner operand!
    const operandHint = expected !== null ? this.unnarrowedHint(expected) : null;
    const opTy = this.checkExpr(expr.operand, scope, operandHint, true);
    if (opTy.kind === "Domain") {
      return opTy.unnarrowed ? opTy : { ...opTy, unnarrowed: true };
    }
    if (
      opTy.kind === "Int" ||
      opTy.kind === "Int32" ||
      opTy.kind === "WrapInt32" ||
      opTy.kind === "BigInt" ||
      opTy.kind === "Decimal53" ||
      opTy.kind === "DecimalBig" ||
      opTy.kind === "Float64" ||
      opTy.kind === "FiniteFloat"
    ) {
      return opTy;
    }
    throw new TautTypeError("TypeMismatch", `Cannot negate non-numeric type \`${formatType(opTy)}\``, expr.span);
  }

  private arithResultType(leftTy: Ty, op: string, span: Span): Ty {
    if (leftTy.kind === "Domain") {
      if (isDecimalBase(leftTy.base) && (op === "*" || op === "/" || op === "%")) {
        throw new TautTypeError(
          "DecimalOperatorForbidden",
          `Operator '${op}' is forbidden on decimal domain \`${leftTy.name}\`; use \`Decimal.mul\`, \`Decimal.mul_int\`, or \`Decimal.div\` with explicit scale and rounding mode`,
          span,
        );
      }
      // SPEC §3.2: Arithmetic on nominal domain D produces a D-tagged unnarrowed intermediate!
      return leftTy.unnarrowed ? leftTy : { ...leftTy, unnarrowed: true };
    }

    if (leftTy.kind === "Decimal53" || leftTy.kind === "DecimalBig") {
      if (op === "*" || op === "/" || op === "%") {
        throw new TautTypeError(
          "DecimalOperatorForbidden",
          `Operator '${op}' is forbidden on \`${formatType(leftTy)}\`; use \`Decimal.mul\`, \`Decimal.mul_int\`, or \`Decimal.div\``,
          span,
        );
      }
      return leftTy;
    }

    if (
      leftTy.kind === "Int" ||
      leftTy.kind === "Int32" ||
      leftTy.kind === "WrapInt32" ||
      leftTy.kind === "BigInt" ||
      leftTy.kind === "Float64" ||
      leftTy.kind === "FiniteFloat"
    ) {
      return leftTy;
    }

    throw new TautTypeError(
      "TypeMismatch",
      `Arithmetic operator '${op}' is not valid for type \`${formatType(leftTy)}\``,
      span,
    );
  }

  private checkBinaryExpr(expr: BinaryExpr, scope: LocalScope, expected: Ty | null): Ty {
    const op = expr.op;

    // P2: Iterate left spines of deep logical chains (`&&` / `||`) to avoid RangeError at 3,000+ chained ops
    if (op === "&&" || op === "||") {
      const spine: BinaryExpr[] = [expr];
      let cur: Expr = expr.left;
      while (cur.kind === "BinaryExpr" && (cur.op === "&&" || cur.op === "||")) {
        spine.push(cur);
        cur = cur.left;
      }
      const firstTy = this.checkExpr(cur, scope, TY_BOOL);
      this.assertAssignable(cur, firstTy, TY_BOOL, cur.span);
      for (let i = spine.length - 1; i >= 0; i--) {
        const node = spine[i]!;
        const r = this.checkExpr(node.right, scope, TY_BOOL);
        this.assertAssignable(node.right, r, TY_BOOL, node.right.span);
        if (i > 0) this.record(node, TY_BOOL);
      }
      return TY_BOOL;
    }

    // P2: Iterate left spines of deep string concatenation chains (`++`)
    if (op === "++") {
      const spine: BinaryExpr[] = [expr];
      let cur: Expr = expr.left;
      while (cur.kind === "BinaryExpr" && cur.op === "++") {
        spine.push(cur);
        cur = cur.left;
      }
      const firstTy = this.checkExpr(cur, scope, TY_TEXT);
      this.assertAssignable(cur, firstTy, TY_TEXT, cur.span);
      for (let i = spine.length - 1; i >= 0; i--) {
        const node = spine[i]!;
        const r = this.checkExpr(node.right, scope, TY_TEXT);
        this.assertAssignable(node.right, r, TY_TEXT, node.right.span);
        if (i > 0) this.record(node, TY_TEXT);
      }
      return TY_TEXT;
    }

    // Equality (`==`, `!=`) & Ordering (`<`, `<=`, `>`, `>=`) — bidirectional literal typing (LHS->RHS AND RHS->LHS!)
    if (op === "==" || op === "!=" || op === "<" || op === "<=" || op === ">" || op === ">=") {
      const { leftTy, rightTy } = this.checkBidirectionalPair(expr.left, expr.right, scope, null);
      this.ensureSameOperandFamily(leftTy, rightTy, expr.span, op);

      if (op === "==" || op === "!=") {
        // B5: Check BOTH sides so `Fail(E.Bad) == o` (where `o: Outcome(Float64, E)`) cannot bypass Eq!
        this.assertSupportsEq(leftTy, expr.span);
        this.assertSupportsEq(rightTy, expr.span);
      } else {
        this.assertSupportsOrd(leftTy, expr.span);
        this.assertSupportsOrd(rightTy, expr.span);
      }
      return TY_BOOL;
    }

    // Arithmetic (`+`, `-`, `*`, `/`, `%`):
    // P2: Unroll left spine iteratively so 3,000+ chained `+` uses O(1) JS call stack!
    const arithHint = expected !== null ? this.unnarrowedHint(expected) : null;
    const spine: BinaryExpr[] = [expr];
    let cur: Expr = expr.left;
    while (cur.kind === "BinaryExpr" && isArithOp(cur.op)) {
      spine.push(cur);
      cur = cur.left;
    }

    const innermost = spine[spine.length - 1]!;
    const { leftTy: initLeft, rightTy: initRight } = this.checkBidirectionalPair(
      innermost.left,
      innermost.right,
      scope,
      arithHint,
    );
    this.ensureSameOperandFamily(initLeft, initRight, innermost.span, innermost.op);
    let accTy = this.arithResultType(initLeft, innermost.op, innermost.span);
    if (spine.length > 1) this.record(innermost, accTy);

    for (let i = spine.length - 2; i >= 0; i--) {
      const node = spine[i]!;
      const rightTy = this.checkExpr(node.right, scope, this.unnarrowedHint(accTy), true);
      this.ensureSameOperandFamily(accTy, rightTy, node.span, node.op);
      accTy = this.arithResultType(accTy, node.op, node.span);
      if (i > 0) this.record(node, accTy);
    }
    return accTy;
  }

  private checkBidirectionalPair(
    left: Expr,
    right: Expr,
    scope: LocalScope,
    outerExpected: Ty | null,
  ): { leftTy: Ty; rightTy: Ty } {
    const leftIsLit = this.isNumericLiteralExpr(left);
    const rightIsLit = this.isNumericLiteralExpr(right);
    const outerHint = outerExpected !== null ? this.unnarrowedHint(outerExpected) : null;

    // RHS -> LHS propagation when LHS is a numeric literal and RHS is not (e.g. `0.00d <= acc`, `(0.00d) <= acc`)!
    if (leftIsLit && !rightIsLit) {
      const rightTy = this.checkExpr(right, scope, outerHint, true);
      const litExp = this.literalExpectedForDomain(rightTy);
      const leftTy = this.checkExpr(left, scope, litExp, true);
      return { leftTy, rightTy };
    }

    // N4: ALWAYS pass unnarrowed hint with `hintOnly = true` on BOTH sides of binary ops so
    // `a - if c { a - b } else { b }`, `(a, b) == (a - b, b)`, etc. are 100% order-independent!
    const leftTy = this.checkExpr(left, scope, outerHint, true);
    const rightExp = this.unnarrowedHint(leftTy);
    const rightTy = this.checkExpr(right, scope, rightExp, true);
    return { leftTy, rightTy };
  }

  private ensureSameOperandFamily(a: Ty, b: Ty, span: Span, op: string): void {
    if (a.kind === "Never" || b.kind === "Never") return;

    if (a.kind === "Domain" && b.kind === "Domain") {
      if (a.moduleName !== b.moduleName || a.name !== b.name) {
        throw new TautTypeError(
          "DomainMismatch",
          `Cannot apply '${op}' across distinct nominal domains \`${a.name}\` and \`${b.name}\` without an explicit conversion`,
          span,
        );
      }
      return;
    }

    if (a.kind === "Domain" || b.kind === "Domain") {
      throw new TautTypeError(
        "DomainMismatch",
        `Cannot mix nominal domain \`${formatType(a.kind === "Domain" ? a : b)}\` with \`${formatType(a.kind === "Domain" ? b : a)}\` in '${op}' without an explicit conversion`,
        span,
      );
    }

    if ((a.kind === "Decimal53" && b.kind === "Decimal53") || (a.kind === "DecimalBig" && b.kind === "DecimalBig")) {
      if (a.scale !== b.scale) {
        throw new TautTypeError(
          "ScaleMismatch",
          `Cannot apply '${op}' across mismatched decimal scales \`${formatType(a)}\` and \`${formatType(b)}\``,
          span,
        );
      }
      return;
    }

    if (!this.typesCompatibleIgnoringNarrowing(a, b)) {
      throw new TautTypeError(
        "TypeMismatch",
        `Operand type mismatch in '${op}': left is \`${formatType(a)}\`, right is \`${formatType(b)}\``,
        span,
      );
    }
  }

  private typesCompatibleIgnoringNarrowing(a: Ty, b: Ty): boolean {
    if (a === b) return true;
    if (a.kind === "Never" || b.kind === "Never") return true;
    if (isInferVar(a) || isInferVar(b)) return true;
    if (a.kind === "Domain" && b.kind === "Domain") {
      return a.moduleName === b.moduleName && a.name === b.name;
    }
    if (a.kind !== b.kind) return false;
    switch (a.kind) {
      case "Array":
        return this.typesCompatibleIgnoringNarrowing(a.element, (b as typeof a).element);
      case "Tuple": {
        const bt = b as typeof a;
        return (
          a.elements.length === bt.elements.length &&
          a.elements.every((e, i) => this.typesCompatibleIgnoringNarrowing(e, bt.elements[i]!))
        );
      }
      case "Record": {
        const br = b as typeof a;
        if (a.fields.size !== br.fields.size) return false;
        for (const [k, v] of a.fields) {
          const bv = br.fields.get(k);
          if (bv === undefined || !this.typesCompatibleIgnoringNarrowing(v, bv)) return false;
        }
        return true;
      }
      case "Struct": {
        const bs = b as StructTy;
        return (
          a.moduleName === bs.moduleName &&
          a.name === bs.name &&
          a.args.length === bs.args.length &&
          a.args.every((t, i) => this.typesCompatibleIgnoringNarrowing(t, bs.args[i]!))
        );
      }
      case "Adt": {
        const ba = b as AdtTy;
        return (
          a.moduleName === ba.moduleName &&
          a.name === ba.name &&
          a.args.length === ba.args.length &&
          a.args.every((t, i) => this.typesCompatibleIgnoringNarrowing(t, ba.args[i]!))
        );
      }
      default:
        return typeEqualsStrict(a, b);
    }
  }

  private checkWhereTraits(concrete: Ty, traits: readonly string[], span: Span): void {
    for (const tr of traits) {
      if (tr === "Eq") this.assertSupportsEq(concrete, span);
      else if (tr === "Ord") this.assertSupportsOrd(concrete, span);
      else if (tr === "Hash") this.assertSupportsHash(concrete, span);
      else if (tr === "Debug") this.assertSupportsDebug(concrete, span);
    }
  }

  // P1: Check `ty.args` BEFORE `visitedCtors` and do NOT delete `ctorKey` on exit -> O(N) linear on DAGs,
  // while sibling `(Box(Int), Box(Float64))` is still rejected because `ty.args` is always checked first!
  // Also memoize visited `Ty` object references (`visitedTys`) so shared Tuple/Record DAGs stay O(N)!
  private assertSupportsEq(ty: Ty, span: Span, visitedCtors = new Set<string>(), visitedTys = new Set<Ty>()): void {
    if (ty.kind === "Never") return;
    if (visitedTys.has(ty)) return;
    if (ty.kind === "Float64") {
      throw new TautTypeError(
        "NonEqType",
        "`Float64` does not implement `Eq` (use `Float64.total_cmp` or `FiniteFloat`)",
        span,
      );
    }
    if (ty.kind === "Secret") {
      throw new TautTypeError("NonEqType", "`Secret(a)` does not implement `Eq`", span);
    }
    if (ty.kind === "Fn") {
      throw new TautTypeError("NonEqType", "Function types do not implement `Eq`", span);
    }
    if (isArrayBuilderTy(ty)) {
      throw new TautTypeError("NonEqType", "`ArrayBuilder(a)` does not implement `Eq`", span);
    }
    if (ty.kind === "TypeVar") {
      const bounds = this.currentWhereBounds.get(ty.name);
      if (!ty.inference && bounds !== undefined && (bounds.has("Eq") || bounds.has("Ord"))) {
        return;
      }
      throw new TautTypeError(
        "NonEqType",
        `Type variable '${ty.name}' does not satisfy \`Eq\` (add \`where ${ty.name}: Eq\`)`,
        span,
      );
    }
    visitedTys.add(ty);
    if (ty.kind === "Tuple") {
      for (const e of ty.elements) this.assertSupportsEq(e, span, visitedCtors, visitedTys);
      return;
    }
    if (ty.kind === "Array") {
      this.assertSupportsEq(ty.element, span, visitedCtors, visitedTys);
      return;
    }
    if (ty.kind === "Record") {
      for (const v of ty.fields.values()) this.assertSupportsEq(v, span, visitedCtors, visitedTys);
      return;
    }
    if (ty.kind === "Error") {
      const ctorKey = `E:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      const variants = this.getVariants(ty);
      if (variants !== null) {
        for (const v of variants) {
          if (v.shape.kind === "Tuple") {
            for (const t of v.shape.types) this.assertSupportsEq(t, span, visitedCtors, visitedTys);
          } else if (v.shape.kind === "Record") {
            for (const t of v.shape.fields.values()) this.assertSupportsEq(t, span, visitedCtors, visitedTys);
          }
        }
      }
      return;
    }
    if (ty.kind === "ErrorSet") {
      for (const e of ty.errors) this.assertSupportsEq(e, span, visitedCtors, visitedTys);
      return;
    }
    if (ty.kind === "Struct") {
      for (const a of ty.args) this.assertSupportsEq(a, span, visitedCtors, visitedTys);
      const ctorKey = `S:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      const fields = this.getStructFields(ty);
      if (fields !== null) {
        for (const v of fields.values()) this.assertSupportsEq(v, span, visitedCtors, visitedTys);
      }
      return;
    }
    if (ty.kind === "Adt") {
      for (const a of ty.args) this.assertSupportsEq(a, span, visitedCtors, visitedTys);
      const ctorKey = `A:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      const variants = this.getVariants(ty);
      if (variants !== null) {
        for (const v of variants) {
          if (v.shape.kind === "Tuple") {
            for (const t of v.shape.types) this.assertSupportsEq(t, span, visitedCtors, visitedTys);
          } else if (v.shape.kind === "Record") {
            for (const t of v.shape.fields.values()) this.assertSupportsEq(t, span, visitedCtors, visitedTys);
          }
        }
      }
      return;
    }
    if (ty.kind === "Opaque") {
      for (const a of ty.args) this.assertSupportsEq(a, span, visitedCtors, visitedTys);
      const ctorKey = `O:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      const base = this.resolveOpaqueBase(ty);
      if (base !== null) {
        this.assertSupportsEq(base, span, visitedCtors, visitedTys);
      }
    }
  }

  private assertSupportsHash(ty: Ty, span: Span, visitedCtors = new Set<string>(), visitedTys = new Set<Ty>()): void {
    if (ty.kind === "Never") return;
    if (visitedTys.has(ty)) return;
    if (ty.kind === "Float64") {
      throw new TautTypeError("NonHashType", "`Float64` does not implement `Hash`", span);
    }
    if (ty.kind === "Secret") {
      throw new TautTypeError("NonHashType", "`Secret(a)` does not implement `Hash`", span);
    }
    if (ty.kind === "Fn") {
      throw new TautTypeError("NonHashType", "Function types do not implement `Hash`", span);
    }
    if (isArrayBuilderTy(ty)) {
      throw new TautTypeError("NonHashType", "`ArrayBuilder(a)` does not implement `Hash`", span);
    }
    if (ty.kind === "TypeVar") {
      const bounds = this.currentWhereBounds.get(ty.name);
      if (!ty.inference && bounds !== undefined && bounds.has("Hash")) {
        return;
      }
      throw new TautTypeError(
        "NonHashType",
        `Type variable '${ty.name}' does not satisfy \`Hash\` (add \`where ${ty.name}: Hash\`)`,
        span,
      );
    }
    visitedTys.add(ty);
    if (ty.kind === "Tuple") {
      for (const e of ty.elements) this.assertSupportsHash(e, span, visitedCtors, visitedTys);
      return;
    }
    if (ty.kind === "Array") {
      this.assertSupportsHash(ty.element, span, visitedCtors, visitedTys);
      return;
    }
    if (ty.kind === "Record") {
      for (const v of ty.fields.values()) this.assertSupportsHash(v, span, visitedCtors, visitedTys);
      return;
    }
    if (ty.kind === "Error") {
      const ctorKey = `E:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      const variants = this.getVariants(ty);
      if (variants !== null) {
        for (const v of variants) {
          if (v.shape.kind === "Tuple") {
            for (const t of v.shape.types) this.assertSupportsHash(t, span, visitedCtors, visitedTys);
          } else if (v.shape.kind === "Record") {
            for (const t of v.shape.fields.values()) this.assertSupportsHash(t, span, visitedCtors, visitedTys);
          }
        }
      }
      return;
    }
    if (ty.kind === "ErrorSet") {
      for (const e of ty.errors) this.assertSupportsHash(e, span, visitedCtors, visitedTys);
      return;
    }
    if (ty.kind === "Struct") {
      for (const a of ty.args) this.assertSupportsHash(a, span, visitedCtors, visitedTys);
      const ctorKey = `S:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      const fields = this.getStructFields(ty);
      if (fields !== null) {
        for (const v of fields.values()) this.assertSupportsHash(v, span, visitedCtors, visitedTys);
      }
      return;
    }
    if (ty.kind === "Adt") {
      for (const a of ty.args) this.assertSupportsHash(a, span, visitedCtors, visitedTys);
      const ctorKey = `A:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      const variants = this.getVariants(ty);
      if (variants !== null) {
        for (const v of variants) {
          if (v.shape.kind === "Tuple") {
            for (const t of v.shape.types) this.assertSupportsHash(t, span, visitedCtors, visitedTys);
          } else if (v.shape.kind === "Record") {
            for (const t of v.shape.fields.values()) this.assertSupportsHash(t, span, visitedCtors, visitedTys);
          }
        }
      }
      return;
    }
    if (ty.kind === "Opaque") {
      for (const a of ty.args) this.assertSupportsHash(a, span, visitedCtors, visitedTys);
      const ctorKey = `O:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      const base = this.resolveOpaqueBase(ty);
      if (base !== null) {
        this.assertSupportsHash(base, span, visitedCtors, visitedTys);
      }
    }
  }

  private assertSupportsDebug(ty: Ty, span: Span, visitedCtors = new Set<string>(), visitedTys = new Set<Ty>()): void {
    if (ty.kind === "Never") return;
    if (visitedTys.has(ty)) return;
    if (ty.kind === "Secret") {
      throw new TautTypeError("TypeMismatch", "`Secret(a)` does not implement `Debug` (SPEC §5.1)", span);
    }
    if (isArrayBuilderTy(ty)) {
      throw new TautTypeError("TypeMismatch", "`ArrayBuilder(a)` does not implement `Debug`", span);
    }
    if (ty.kind === "TypeVar") {
      const bounds = this.currentWhereBounds.get(ty.name);
      if (!ty.inference && bounds !== undefined && bounds.has("Debug")) {
        return;
      }
      throw new TautTypeError(
        "TypeMismatch",
        `Type variable '${ty.name}' does not satisfy \`Debug\` (add \`where ${ty.name}: Debug\`)`,
        span,
      );
    }
    visitedTys.add(ty);
    if (ty.kind === "Tuple") {
      for (const e of ty.elements) this.assertSupportsDebug(e, span, visitedCtors, visitedTys);
      return;
    }
    if (ty.kind === "Array") {
      this.assertSupportsDebug(ty.element, span, visitedCtors, visitedTys);
      return;
    }
    if (ty.kind === "Record") {
      for (const v of ty.fields.values()) this.assertSupportsDebug(v, span, visitedCtors, visitedTys);
      return;
    }
    if (ty.kind === "Error") {
      const ctorKey = `E:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      const variants = this.getVariants(ty);
      if (variants !== null) {
        for (const v of variants) {
          if (v.shape.kind === "Tuple") {
            for (const t of v.shape.types) this.assertSupportsDebug(t, span, visitedCtors, visitedTys);
          } else if (v.shape.kind === "Record") {
            for (const t of v.shape.fields.values()) this.assertSupportsDebug(t, span, visitedCtors, visitedTys);
          }
        }
      }
      return;
    }
    if (ty.kind === "ErrorSet") {
      for (const e of ty.errors) this.assertSupportsDebug(e, span, visitedCtors, visitedTys);
      return;
    }
    if (ty.kind === "Struct") {
      for (const a of ty.args) this.assertSupportsDebug(a, span, visitedCtors, visitedTys);
      const ctorKey = `S:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      const fields = this.getStructFields(ty);
      if (fields !== null) {
        for (const v of fields.values()) this.assertSupportsDebug(v, span, visitedCtors, visitedTys);
      }
      return;
    }
    if (ty.kind === "Adt") {
      for (const a of ty.args) this.assertSupportsDebug(a, span, visitedCtors, visitedTys);
      const ctorKey = `A:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      const variants = this.getVariants(ty);
      if (variants !== null) {
        for (const v of variants) {
          if (v.shape.kind === "Tuple") {
            for (const t of v.shape.types) this.assertSupportsDebug(t, span, visitedCtors, visitedTys);
          } else if (v.shape.kind === "Record") {
            for (const t of v.shape.fields.values()) this.assertSupportsDebug(t, span, visitedCtors, visitedTys);
          }
        }
      }
      return;
    }
    if (ty.kind === "Opaque") {
      for (const a of ty.args) this.assertSupportsDebug(a, span, visitedCtors, visitedTys);
      const ctorKey = `O:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      const base = this.resolveOpaqueBase(ty);
      if (base !== null) {
        this.assertSupportsDebug(base, span, visitedCtors, visitedTys);
      }
    }
  }

  private assertSupportsOrd(ty: Ty, span: Span, visitedCtors = new Set<string>()): void {
    if (ty.kind === "Never") return;
    if (ty.kind === "Float64") {
      throw new TautTypeError(
        "NonOrdType",
        "`Float64` does not implement `Ord` (use `Float64.total_cmp` or `FiniteFloat`)",
        span,
      );
    }
    if (ty.kind === "Secret") {
      throw new TautTypeError("NonOrdType", "`Secret(a)` does not implement `Ord`", span);
    }
    if (isArrayBuilderTy(ty)) {
      throw new TautTypeError("NonOrdType", "`ArrayBuilder(a)` does not implement `Ord`", span);
    }
    if (ty.kind === "TypeVar") {
      const bounds = this.currentWhereBounds.get(ty.name);
      if (!ty.inference && bounds !== undefined && bounds.has("Ord")) {
        return;
      }
      throw new TautTypeError(
        "NonOrdType",
        `Type variable '${ty.name}' does not satisfy \`Ord\` (add \`where ${ty.name}: Ord\`)`,
        span,
      );
    }
    if (ty.kind === "Opaque") {
      // SPEC §2.2.5: Outside defining module, external callers cannot use `<` on opaque types!
      if (ty.moduleName !== this.moduleName) {
        throw new TautTypeError(
          "OpaqueTypeEncapsulated",
          `Cannot apply ordering operator to opaque type \`${ty.name}\` outside its defining module '${ty.moduleName}'`,
          span,
        );
      }
      for (const a of ty.args) this.assertSupportsOrd(a, span, visitedCtors);
      const ctorKey = `O:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      const base = this.resolveOpaqueBase(ty);
      if (base !== null) {
        this.assertSupportsOrd(base, span, visitedCtors);
        return;
      }
      throw new TautTypeError("NonOrdType", `Foreign opaque type \`${formatType(ty)}\` does not support ordering`, span);
    }
    const ok =
      ty.kind === "Int" ||
      ty.kind === "Int32" ||
      ty.kind === "WrapInt32" ||
      ty.kind === "BigInt" ||
      ty.kind === "Decimal53" ||
      ty.kind === "DecimalBig" ||
      ty.kind === "FiniteFloat" ||
      ty.kind === "Domain" ||
      ty.kind === "Text";
    if (!ok) {
      throw new TautTypeError("NonOrdType", `Type \`${formatType(ty)}\` does not support ordering comparisons`, span);
    }
  }

  // ==========================================================================
  // N2: Variance Analysis for Nominal ADTs & Structs (Fixed-Point Lattice)
  // ==========================================================================

  private lookupAdtDef(moduleName: string, name: string): AdtDef | null {
    if (moduleName === this.moduleName) return this.adts.get(name) ?? null;
    return this.registry.get(moduleName)?.adts.get(name) ?? null;
  }

  private lookupStructDef(moduleName: string, name: string): StructDef | null {
    if (moduleName === this.moduleName) return this.structs.get(name) ?? null;
    return this.registry.get(moduleName)?.structs.get(name) ?? null;
  }

  private getNominalVariance(
    kind: "Adt" | "Struct",
    moduleName: string,
    name: string,
    arity: number,
  ): { readonly variances: readonly Variance[]; readonly underFn: readonly boolean[] } {
    if (arity === 0) return { variances: [], underFn: [] };
    if (kind === "Adt" && moduleName === "Core" && name === "Outcome" && arity === 2) {
      return { variances: ["Covariant", "Covariant"], underFn: [false, false] };
    }
    const rootKey = `${kind}:${moduleName}.${name}`;
    const cached = this.varianceCache.get(rootKey);
    if (cached !== undefined) return cached;

    // Collect reachable nominal ADT/Struct defs from `rootKey`
    interface NomEntry {
      readonly key: string;
      readonly kind: "Adt" | "Struct";
      readonly typeParams: readonly string[];
      readonly bodyTypes: readonly Ty[];
      variances: Variance[];
      underFn: boolean[];
    }

    const entries = new Map<string, NomEntry>();
    const enqueue = (k: "Adt" | "Struct", mod: string, nm: string): void => {
      const key = `${k}:${mod}.${nm}`;
      if (entries.has(key) || this.varianceCache.has(key)) return;
      if (k === "Adt" && mod === "Core" && nm === "Outcome") return;
      const bodyTypes: Ty[] = [];
      let typeParams: readonly string[] = [];
      if (k === "Adt") {
        const def = this.lookupAdtDef(mod, nm);
        if (def === null) return;
        typeParams = def.typeParams;
        for (const shape of def.variants.values()) {
          if (shape.kind === "Tuple") bodyTypes.push(...shape.types);
          else if (shape.kind === "Record") bodyTypes.push(...shape.fields.values());
        }
      } else {
        const def = this.lookupStructDef(mod, nm);
        if (def === null) return;
        typeParams = def.typeParams;
        bodyTypes.push(...def.fields.values());
      }
      entries.set(key, {
        key,
        kind: k,
        typeParams,
        bodyTypes,
        variances: typeParams.map(() => "Bivariant" as Variance),
        underFn: typeParams.map(() => false),
      });

      const discover = (t: Ty): void => {
        switch (t.kind) {
          case "Array":
            discover(t.element);
            return;
          case "Tuple":
            for (const e of t.elements) discover(e);
            return;
          case "Record":
            for (const v of t.fields.values()) discover(v);
            return;
          case "Fn":
            for (const p of t.params) discover(p);
            discover(t.returnType);
            return;
          case "Secret":
            discover(t.inner);
            return;
          case "Opaque":
            for (const a of t.args) discover(a);
            return;
          case "Adt":
            enqueue("Adt", t.moduleName, t.name);
            for (const a of t.args) discover(a);
            return;
          case "Struct":
            enqueue("Struct", t.moduleName, t.name);
            for (const a of t.args) discover(a);
            return;
          default:
            return;
        }
      };
      for (const bt of bodyTypes) discover(bt);
    };

    enqueue(kind, moduleName, name);

    const lookupCur = (k: "Adt" | "Struct", mod: string, nm: string, len: number): { variances: readonly Variance[]; underFn: readonly boolean[] } => {
      if (k === "Adt" && mod === "Core" && nm === "Outcome" && len === 2) {
        return { variances: ["Covariant", "Covariant"], underFn: [false, false] };
      }
      const key = `${k}:${mod}.${nm}`;
      const c = this.varianceCache.get(key);
      if (c !== undefined) return c;
      const e = entries.get(key);
      if (e !== undefined) return { variances: e.variances, underFn: e.underFn };
      return { variances: Array(len).fill("Invariant") as Variance[], underFn: Array(len).fill(true) as boolean[] };
    };

    // Fixed-point iteration (monotone on finite 4-element lattice -> converges quickly!)
    let changed = true;
    while (changed) {
      changed = false;
      for (const entry of entries.values()) {
        if (entry.typeParams.length === 0) continue;
        const paramIdx = new Map<string, number>();
        for (let i = 0; i < entry.typeParams.length; i++) paramIdx.set(entry.typeParams[i]!, i);

        const walk = (t: Ty, polarity: Variance, inFn: boolean): void => {
          switch (t.kind) {
            case "TypeVar": {
              const idx = paramIdx.get(t.name);
              if (idx !== undefined) {
                const nextV = combineVariance(entry.variances[idx]!, polarity);
                if (nextV !== entry.variances[idx]) {
                  entry.variances[idx] = nextV;
                  changed = true;
                }
                if (inFn && !entry.underFn[idx]) {
                  entry.underFn[idx] = true;
                  changed = true;
                }
              }
              return;
            }
            case "Array":
              walk(t.element, polarity, inFn);
              return;
            case "Secret":
              walk(t.inner, polarity, inFn);
              return;
            case "Tuple":
              for (const e of t.elements) walk(e, polarity, inFn);
              return;
            case "Record":
              for (const v of t.fields.values()) walk(v, polarity, inFn);
              return;
            case "Fn":
              for (const p of t.params) walk(p, flipVariance(polarity), true);
              walk(t.returnType, polarity, true);
              return;
            case "Opaque":
              // Opaque types encapsulate representation -> invariant in all type args!
              for (const a of t.args) walk(a, "Invariant", true);
              return;
            case "Adt":
            case "Struct": {
              if (t.args.length === 0) return;
              const target = lookupCur(t.kind, t.moduleName, t.name, t.args.length);
              for (let i = 0; i < t.args.length; i++) {
                const tv = target.variances[i] ?? "Invariant";
                if (tv === "Bivariant") continue;
                walk(t.args[i]!, composeVariance(polarity, tv), inFn || (target.underFn[i] ?? false));
              }
              return;
            }
            default:
              return;
          }
        };

        for (const bt of entry.bodyTypes) {
          walk(bt, "Covariant", false);
        }
      }
    }

    for (const entry of entries.values()) {
      this.varianceCache.set(entry.key, {
        variances: entry.variances,
        underFn: entry.underFn,
      });
    }

    return (
      this.varianceCache.get(rootKey) ?? {
        variances: Array(arity).fill("Invariant") as Variance[],
        underFn: Array(arity).fill(true) as boolean[],
      }
    );
  }

  // ==========================================================================
  // Assignability, Domain Narrowing & Opaque Construction Obligations
  // ==========================================================================

  private assertAssignable(
    expr: Expr,
    actual: Ty,
    expected: Ty,
    span: Span,
    allowOpaqueCoercion = true,
    path: string | null = null,
    role: "param" | "return" | "value" = "value",
    allowDomainNarrowing = true,
    rootExpected: Ty = expected,
    seenNarrow: WeakMap<Ty, WeakSet<Ty>> = new WeakMap(),
    seenNoNarrow: WeakMap<Ty, WeakSet<Ty>> = new WeakMap(),
  ): void {
    // P2: Identity fast path (O(1) on shared DAG types such as 20 nested tuple `let`s!)
    if (actual === expected) return;
    if (actual.kind === "Never") return;
    // Uninstantiated polymorphic constructor value (e.g. `None` -> `Opt(Int)`)
    if (isInferVar(actual)) return;

    // B1 + R5: Key memoization by `allowDomainNarrowing`, and ONLY cache pairs that recorded
    // ZERO new narrowing/opaque obligations (prevents skipping `.1.0` paths or reopening H1!).
    const activeSeen = allowDomainNarrowing ? seenNarrow : seenNoNarrow;
    const canMemo = !allowOpaqueCoercion && path === null;
    if (canMemo) {
      const seenB = activeSeen.get(actual);
      if (seenB !== undefined && seenB.has(expected)) return;
    }
    const nBefore = this.narrowings.length;
    const oBefore = this.opaqueObligations.length;

    // Inside defining module, direct (non-container-lifted) opaque <-> base conversion is allowed (B4),
    // and every opaque construction records an `OpaqueObligation` so runtime/VC checks its invariant!
    if (
      allowOpaqueCoercion &&
      actual.kind === "Opaque" &&
      actual.moduleName === this.moduleName &&
      expected.kind !== "Opaque"
    ) {
      const base = this.resolveOpaqueBase(actual);
      if (base !== null && typeEqualsStrict(base, expected)) {
        return;
      }
    }
    if (
      allowOpaqueCoercion &&
      expected.kind === "Opaque" &&
      expected.moduleName === this.moduleName &&
      actual.kind !== "Opaque"
    ) {
      const base = this.resolveOpaqueBase(expected);
      if (base !== null) {
        this.assertAssignable(expr, actual, base, span, false, path, role, allowDomainNarrowing, rootExpected, seenNarrow, seenNoNarrow);
        this.recordOpaqueObligation(expr, expected, span, path, rootExpected);
        return;
      }
    }

    // Outside defining module, passing/constructing an opaque type as its underlying base type is FORBIDDEN!
    if (actual.kind === "Opaque" && actual.moduleName !== this.moduleName) {
      const base = this.resolveOpaqueBase(actual);
      if (base !== null && typeEqualsStrict(base, expected)) {
        throw new TautTypeError(
          "OpaqueTypeEncapsulated",
          `Opaque type \`${actual.name}\` is encapsulated outside module '${actual.moduleName}' and cannot be used as \`${formatType(expected)}\``,
          span,
        );
      }
    }
    if (expected.kind === "Opaque" && expected.moduleName !== this.moduleName) {
      const base = this.resolveOpaqueBase(expected);
      if (base !== null && typeEqualsStrict(actual, base)) {
        throw new TautTypeError(
          "OpaqueTypeEncapsulated",
          `Cannot construct opaque type \`${expected.name}\` from raw \`${formatType(actual)}\` outside its defining module '${expected.moduleName}'`,
          span,
        );
      }
    }

    // Domain narrowing: `D~` -> `D` records a narrowing obligation in executable code (never inside contracts: B6).
    if (actual.kind === "Domain" && expected.kind === "Domain") {
      if (actual.moduleName !== expected.moduleName || actual.name !== expected.name) {
        throw new TautTypeError(
          "DomainMismatch",
          `Cannot assign domain \`${actual.name}\` to distinct domain \`${expected.name}\` without an explicit conversion`,
          span,
        );
      }
      if (actual.unnarrowed && !expected.unnarrowed) {
        if (!allowDomainNarrowing) {
          throw new TautTypeError(
            "TypeMismatch",
            `Cannot implicitly narrow \`${formatType(actual)}\` to \`${formatType(expected)}\` inside a deferred function position`,
            span,
          );
        }
        this.recordNarrowing(expr, expected, span, path, role, rootExpected);
      }
      return;
    }

    if (actual.kind === "Domain" || expected.kind === "Domain") {
      throw new TautTypeError(
        "DomainMismatch",
        `Cannot implicitly convert between \`${formatType(actual)}\` and \`${formatType(expected)}\` (use explicit conversion such as \`from_decimal\` / \`from_int\`)`,
        span,
      );
    }

    // Single error assignable to ErrorSet containing it
    if (actual.kind === "Error" && expected.kind === "ErrorSet") {
      const ak = errorKey(actual);
      if (expected.errors.some((e) => errorKey(e) === ak)) return;
    }

    // Function subtyping: contravariant in params, covariant in return, subset in fails/uses (B2)
    if (actual.kind === "Fn" && expected.kind === "Fn") {
      if (actual.params.length !== expected.params.length) {
        throw new TautTypeError(
          "TypeMismatch",
          `Function arity mismatch: expected ${expected.params.length} param(s), got ${actual.params.length}`,
          span,
        );
      }
      // H1: Reject implicit narrowing on non-literal `Fn` values (`fn(..) -> D~` -> `fn(..) -> D`)
      // and on contravariant `Fn` params (`fn(D) -> R` -> `fn(D~) -> R`).
      // Direct lambda literals still push `expected.returnType` into their body!
      const isDirectLambda = allowOpaqueCoercion && this.unwrapParens(expr).kind === "LambdaExpr";
      for (let i = 0; i < actual.params.length; i++) {
        this.assertAssignable(
          expr,
          expected.params[i]!,
          actual.params[i]!,
          span,
          isDirectLambda,
          path,
          "param",
          isDirectLambda && allowDomainNarrowing,
          rootExpected,
          seenNarrow,
          seenNoNarrow,
        );
      }
      this.assertAssignable(
        expr,
        actual.returnType,
        expected.returnType,
        span,
        isDirectLambda,
        path,
        "return",
        isDirectLambda && allowDomainNarrowing,
        rootExpected,
        seenNarrow,
        seenNoNarrow,
      );
      const expFails = new Set(expected.fails.map(errorKey));
      for (const e of actual.fails) {
        if (!expFails.has(errorKey(e))) {
          throw new TautTypeError(
            "TypeMismatch",
            `Function fails with \`${e.name}\` which is not permitted by expected function type \`${formatType(expected)}\``,
            span,
          );
        }
      }
      const expUses = new Set(expected.uses);
      for (const u of actual.uses) {
        if (!expUses.has(u)) {
          throw new TautTypeError(
            "TypeMismatch",
            `Function uses \`${u}\` which is not permitted by expected function type \`${formatType(expected)}\``,
            span,
          );
        }
      }
      return;
    }

    // Containers: invariant wrt opaque coercion (B4), tracking element `path` for narrowings (M7) + rootExpected (R1/S1)
    if (actual.kind === "Tuple" && expected.kind === "Tuple" && actual.elements.length === expected.elements.length) {
      const seenB = activeSeen.get(actual);
      if (seenB !== undefined && seenB.has(expected)) return;
      const tNBefore = this.narrowings.length;
      const tOBefore = this.opaqueObligations.length;
      for (let i = 0; i < actual.elements.length; i++) {
        const subPath = path !== null ? `${path}.${i}` : `.${i}`;
        this.assertAssignable(expr, actual.elements[i]!, expected.elements[i]!, span, false, subPath, role, allowDomainNarrowing, rootExpected, seenNarrow, seenNoNarrow);
      }
      // B1: Only memoize when ZERO obligations were emitted!
      if (this.narrowings.length === tNBefore && this.opaqueObligations.length === tOBefore) {
        let sb = activeSeen.get(actual);
        if (sb === undefined) {
          sb = new WeakSet();
          activeSeen.set(actual, sb);
        }
        sb.add(expected);
      }
      return;
    }
    if (actual.kind === "Array" && expected.kind === "Array") {
      const subPath = path !== null ? `${path}[]` : "[]";
      this.assertAssignable(expr, actual.element, expected.element, span, false, subPath, role, allowDomainNarrowing, rootExpected, seenNarrow, seenNoNarrow);
      return;
    }
    if (actual.kind === "Record" && expected.kind === "Record" && actual.fields.size === expected.fields.size) {
      const seenB = activeSeen.get(actual);
      if (seenB !== undefined && seenB.has(expected)) return;
      const rNBefore = this.narrowings.length;
      const rOBefore = this.opaqueObligations.length;
      let allMatch = true;
      for (const [k, expV] of expected.fields) {
        const actV = actual.fields.get(k);
        if (actV === undefined) {
          allMatch = false;
          break;
        }
        const subPath = path !== null ? `${path}.${k}` : `.${k}`;
        this.assertAssignable(expr, actV, expV, span, false, subPath, role, allowDomainNarrowing, rootExpected, seenNarrow, seenNoNarrow);
      }
      if (allMatch) {
        if (this.narrowings.length === rNBefore && this.opaqueObligations.length === rOBefore) {
          let sb = activeSeen.get(actual);
          if (sb === undefined) {
            sb = new WeakSet();
            activeSeen.set(actual, sb);
          }
          sb.add(expected);
        }
        return;
      }
    }

    // N2 & M7: Variance-sound nominal ADT & Struct assignability (covariant / contravariant / invariant)
    if (
      (actual.kind === "Adt" || actual.kind === "Struct") &&
      actual.kind === expected.kind &&
      actual.moduleName === expected.moduleName &&
      actual.name === expected.name &&
      actual.args.length === expected.args.length
    ) {
      const { variances, underFn } = this.getNominalVariance(actual.kind, actual.moduleName, actual.name, actual.args.length);
      for (let i = 0; i < actual.args.length; i++) {
        const actArg = actual.args[i]!;
        const expArg = expected.args[i]!;
        if (actArg === expArg || isInferVar(actArg)) continue;
        const v = variances[i]!;
        const subPath = path !== null ? `${path}<${i}>` : `<${i}>`;
        if (v === "Covariant") {
          this.assertAssignable(
            expr,
            actArg,
            expArg,
            span,
            false,
            subPath,
            role,
            allowDomainNarrowing && !(underFn[i] ?? false),
            rootExpected,
            seenNarrow,
            seenNoNarrow,
          );
        } else if (v === "Contravariant") {
          this.assertAssignable(expr, expArg, actArg, span, false, subPath, role, false, rootExpected, seenNarrow, seenNoNarrow);
        } else if (!typeEqualsStrict(actArg, expArg)) {
          throw new TautTypeError(
            "TypeMismatch",
            `Type mismatch: expected \`${formatType(expected)}\`, got \`${formatType(actual)}\` (type parameter #${i + 1} of \`${actual.name}\` is invariant)`,
            span,
          );
        }
      }
      if (canMemo && this.narrowings.length === nBefore && this.opaqueObligations.length === oBefore) {
        let sb = activeSeen.get(actual);
        if (sb === undefined) {
          sb = new WeakSet();
          activeSeen.set(actual, sb);
        }
        sb.add(expected);
      }
      return;
    }

    if (!typeEqualsStrict(actual, expected)) {
      throw new TautTypeError(
        "TypeMismatch",
        `Type mismatch: expected \`${formatType(expected)}\`, got \`${formatType(actual)}\``,
        span,
      );
    }
    if (canMemo && this.narrowings.length === nBefore && this.opaqueObligations.length === oBefore) {
      let sb = activeSeen.get(actual);
      if (sb === undefined) {
        sb = new WeakSet();
        activeSeen.set(actual, sb);
      }
      sb.add(expected);
    }
  }

  // ==========================================================================
  // Paths, Constructors, Fields, Structs & Records
  // ==========================================================================

  private resolveBuiltinConstant(segs: readonly string[], leaf: string): Ty | null {
    const modKey = segs.length === 1 ? segs[0]! : segs.join(".");
    if (modKey === "Int32" || modKey === "Core.Int32") {
      if (leaf === "MIN" || leaf === "MAX") return TY_INT32;
    }
    if (modKey === "Int" || modKey === "Core.Int") {
      if (leaf === "MIN" || leaf === "MAX") return TY_INT;
    }
    if (modKey === "Array" || modKey === "Core.Array") {
      if (leaf === "MAX_LEN") return TY_INT;
    }
    return null;
  }

  private lookupModuleOrBuiltin(segs: readonly string[], span: Span): ModuleInterface | null {
    const imported = this.lookupModulePrefix(segs, span);
    if (imported !== null) return imported;
    // Allow `ArrayBuilder.*` whenever `Core.Array` is imported (or as built-in `Core.ArrayBuilder`),
    // and allow `Core.Int32`/`Core.Int`/`Core.Array` constants cleanly.
    const key = segs.length === 1 ? segs[0]! : segs.join(".");
    if (key === "ArrayBuilder" || key === "Core.ArrayBuilder") {
      return this.registry.get("Core.ArrayBuilder") ?? null;
    }
    return null;
  }

  private checkPathExpr(expr: PathExpr, expected: Ty | null, hintOnly = false): Ty {
    const segs = expr.path.segments.map((s) => s.name);

    // 1. Bare constructor resolution against expected type FIRST (SPEC §2.2.6)
    if (segs.length === 1) {
      const name = segs[0]!;
      if (expected !== null) {
        const resolved = this.resolveNullaryVariantOnExpected(name, expected, expr.span, hintOnly);
        if (resolved !== null) return resolved;
      }

      // Unique nullary variant in current module
      const found = this.findUniqueLocalVariant(name, expr.span);
      if (found !== null) {
        if (found.shape.kind !== "Nullary") {
          throw new TautTypeError(
            "TypeMismatch",
            `Constructor '${name}' requires a payload`,
            expr.span,
          );
        }
        return found.ownerTy;
      }

      // Built-in RoundingMode constructors (fallback after expected & local declarations)
      if (name === "HalfEven" || name === "Floor" || name === "Ceil" || name === "Trunc") {
        return TY_ROUNDING_MODE;
      }

      throw new TautTypeError("UnknownConstructor", `Unknown constructor or path '${name}'`, expr.span);
    }

    // 2. Qualified module constants parsed as PathExpr because leaf is uppercase (`Int32.MIN`, `Int32.MAX`, `Array.MAX_LEN`, `Int.MIN`, `Int.MAX`)
    const leaf = segs[segs.length - 1]!;
    const prefixSegs = segs.slice(0, -1);
    const modIface = this.lookupModulePrefix(prefixSegs, expr.span);
    if (modIface !== null) {
      const val = modIface.values.get(leaf);
      if (val !== undefined) {
        if (!val.isPub) {
          throw new TautTypeError("PrivateSymbolAccess", `Value '${leaf}' is private to '${modIface.moduleName}'`, expr.span);
        }
        return val.type;
      }
    }
    const builtinConst = this.resolveBuiltinConstant(prefixSegs, leaf);
    if (builtinConst !== null) return builtinConst;

    // 3. Qualified variant: `Type.Variant` or `Mod.Type.Variant`
    const ownerTy = this.resolveOwnerTypePath(prefixSegs, hintOnly ? null : expected, expr.span);
    if (ownerTy !== null) {
      const matches = this.lookupSingleVariant(ownerTy, leaf);
      if (matches === null || matches.length === 0) {
        throw new TautTypeError(
          "UnknownConstructor",
          `Type \`${formatType(ownerTy)}\` has no variant '${leaf}'`,
          expr.span,
        );
      }
      const match = matches[0]!;
      if (match.shape.kind !== "Nullary") {
        throw new TautTypeError("TypeMismatch", `Variant '${leaf}' requires a payload`, expr.span);
      }
      return ownerTy;
    }

    throw new TautTypeError("UnknownConstructor", `Unknown qualified path '${segs.join(".")}'`, expr.span);
  }

  private concreteVariantOwnerTy(expected: Ty, v: ResolvedVariantInfo): Ty {
    if (expected.kind === "ErrorSet") {
      return { kind: "Error", moduleName: v.ownerModule, name: v.ownerName };
    }
    return expected;
  }

  private resolveNullaryVariantOnExpected(name: string, expected: Ty, span: Span, hintOnly = false): Ty | null {
    const matches = this.lookupSingleVariant(expected, name);
    if (matches === null || matches.length === 0) return null;
    if (matches.length > 1) {
      throw new TautTypeError(
        "AmbiguousConstructor",
        `Ambiguous bare constructor '${name}' in \`${formatType(expected)}\`; qualify with the owner type name`,
        span,
      );
    }
    const v = matches[0]!;
    if (v.shape.kind !== "Nullary") {
      throw new TautTypeError("TypeMismatch", `Constructor '${name}' requires a payload`, span);
    }
    if (hintOnly && expected.kind === "Adt" && expected.args.length > 0) {
      // In hint-only mode (e.g., `if c { Some(a) } else { None }`), instantiate fresh infer vars so
      // `None` joins cleanly without prematurely locking to a narrowed domain!
      const def = this.lookupAdtDef(expected.moduleName, expected.name);
      if (def !== null && def.typeParams.length > 0) {
        return {
          kind: "Adt",
          moduleName: def.moduleName,
          name: def.name,
          args: def.typeParams.map((tp) => this.freshInferVar(tp)),
          isOpen: def.isOpen,
        };
      }
    }
    return this.concreteVariantOwnerTy(expected, v);
  }

  private findUniqueLocalVariant(
    name: string,
    span: Span,
  ): { ownerTy: Ty; shape: VariantShape; typeParams: readonly string[]; inferSubst: Map<string, Ty> } | null {
    const candidates: { ownerTy: Ty; shape: VariantShape; typeParams: readonly string[]; inferSubst: Map<string, Ty> }[] = [];

    for (const err of this.errors.values()) {
      const shape = err.variants.get(name);
      if (shape !== undefined) {
        candidates.push({
          ownerTy: { kind: "Error", moduleName: err.moduleName, name: err.name },
          shape,
          typeParams: [],
          inferSubst: new Map(),
        });
      }
    }
    for (const adt of this.adts.values()) {
      const shape = adt.variants.get(name);
      if (shape !== undefined) {
        const { subst } = this.instantiateTypeParams(adt.typeParams);
        candidates.push({
          ownerTy: {
            kind: "Adt",
            moduleName: adt.moduleName,
            name: adt.name,
            args: adt.typeParams.map((n) => subst.get(n)!),
            isOpen: adt.isOpen,
          },
          shape: this.substVariantShape(shape, subst),
          typeParams: adt.typeParams,
          inferSubst: subst,
        });
      }
    }

    if (candidates.length === 0) return null;
    if (candidates.length > 1) {
      throw new TautTypeError(
        "AmbiguousConstructor",
        `Ambiguous bare constructor '${name}'; qualify with its declaring type name`,
        span,
      );
    }
    return candidates[0]!;
  }

  private resolveOwnerTypePath(ownerSegs: readonly string[], expected: Ty | null, span: Span): Ty | null {
    if (ownerSegs.length === 1) {
      const name = ownerSegs[0]!;
      const err = this.errors.get(name);
      if (err !== undefined) return { kind: "Error", moduleName: err.moduleName, name: err.name };
      const adt = this.adts.get(name);
      if (adt !== undefined) {
        if (expected?.kind === "Adt" && expected.moduleName === adt.moduleName && expected.name === adt.name) {
          return expected;
        }
        return {
          kind: "Adt",
          moduleName: adt.moduleName,
          name: adt.name,
          args: adt.typeParams.map((n) => this.freshInferVar(n)),
          isOpen: adt.isOpen,
        };
      }
      return null;
    }

    const modPrefix = ownerSegs.slice(0, -1);
    const typeName = ownerSegs[ownerSegs.length - 1]!;
    const iface = this.lookupModulePrefix(modPrefix, span);
    if (iface === null) return null;
    const err = iface.errors.get(typeName);
    if (err !== undefined) {
      if (!err.isPub) throw new TautTypeError("PrivateSymbolAccess", `Error '${typeName}' is private to '${iface.moduleName}'`, span);
      return { kind: "Error", moduleName: err.moduleName, name: err.name };
    }
    const adt = iface.adts.get(typeName);
    if (adt !== undefined) {
      if (!adt.isPub) throw new TautTypeError("PrivateSymbolAccess", `ADT '${typeName}' is private to '${iface.moduleName}'`, span);
      if (expected?.kind === "Adt" && expected.moduleName === adt.moduleName && expected.name === adt.name) {
        return expected;
      }
      return {
        kind: "Adt",
        moduleName: adt.moduleName,
        name: adt.name,
        args: adt.typeParams.map((n) => this.freshInferVar(n)),
        isOpen: adt.isOpen,
      };
    }
    return null;
  }

  private checkFieldExpr(
    expr: FieldExpr,
    scope: LocalScope,
    expected: Ty | null = null,
    precheckedTargetTy: Ty | null = null,
  ): Ty {
    // 1. Domain static members (`Usd.min`, `Usd.max`, `Usd.zero`, `Usd.from_decimal`, `Usd.from_int`)
    if (expr.target.kind === "PathExpr") {
      const segs = expr.target.path.segments.map((s) => s.name);
      const domDef = this.resolveDomainDefPath(segs, expr.target.span);
      if (domDef !== null) {
        const domTy: DomainTy = {
          kind: "Domain",
          moduleName: domDef.moduleName,
          name: domDef.name,
          base: domDef.base,
          min: domDef.min,
          max: domDef.max,
          unnarrowed: false,
        };
        const field = expr.field.name;
        if (field === "min" || field === "max") {
          // N9: Domain with `invariant` clauses requires narrowing obligation on `.min`/`.max`!
          if (domDef.decl.invariants.length > 0) {
            this.recordNarrowing(expr, domTy, expr.span);
          }
          return domTy;
        }
        if (field === "zero") {
          if (!domDef.hasZero) {
            throw new TautTypeError(
              "DomainHasNoZero",
              `Domain \`${domDef.name}\` (${domDef.min}..=${domDef.max}) does not contain 0, so \`${domDef.name}.zero\` is undefined`,
              expr.field.span,
              "SPEC §2.2.5: `.zero` is exposed ONLY when `0 ∈ lo..=hi`.",
            );
          }
          if (domDef.decl.invariants.length > 0) {
            this.recordNarrowing(expr, domTy, expr.span);
          }
          return domTy;
        }
        if (
          (field === "from_decimal" && isDecimalBase(domDef.base)) ||
          (field === "from_int" && isIntegerBase(domDef.base))
        ) {
          // B3: Forbid Domain.from_decimal / from_int as first-class values (must be called directly or via |> so narrowings are recorded)
          throw new TautTypeError(
            "FirstClassConversionForbidden",
            `\`${domDef.name}.${field}\` cannot be used as a first-class function value`,
            expr.span,
            `Call \`${domDef.name}.${field}(x)\` directly (or via \`x |> ${domDef.name}.${field}\`) so nominal narrowing obligations are tracked.`,
          );
        }
        throw new TautTypeError(
          "UnknownField",
          `Domain \`${domDef.name}\` has no member '${field}'`,
          expr.field.span,
        );
      }

      // 2. Module-qualified value/function reference (`Text.is_empty`, `Array.MAX_LEN`, `Ledger.transfer`)
      const modIface = this.lookupModuleOrBuiltin(segs, expr.target.span);
      if (modIface !== null) {
        const member = expr.field.name;
        const val = modIface.values.get(member);
        if (val !== undefined) {
          if (!val.isPub) {
            throw new TautTypeError("PrivateSymbolAccess", `Value '${member}' is private to '${modIface.moduleName}'`, expr.field.span);
          }
          return val.type;
        }
        const fn = modIface.fns.get(member);
        if (fn !== undefined) {
          if (!fn.isPub) {
            throw new TautTypeError("PrivateSymbolAccess", `Function '${member}' is private to '${modIface.moduleName}'`, expr.field.span);
          }
          return this.instantiateFnValue(fn, expected, expr.span);
        }
        throw new TautTypeError(
          "UnknownField",
          `Module '${modIface.moduleName}' exports no member '${member}'`,
          expr.field.span,
        );
      }
    }

    // 3. Struct, Anonymous Record, or ArrayBuilder field/method access (Perf #5: reuse prechecked targetTy!)
    const targetTy = precheckedTargetTy ?? this.checkExpr(expr.target, scope, null);
    if (isArrayBuilderTy(targetTy)) {
      const elemTy = this.resolveBuilderInfer(targetTy.args[0]!);
      if (expr.field.name === "len") {
        return TY_INT;
      }
      if (expr.field.name === "push") {
        return { kind: "Fn", params: [elemTy], returnType: TY_UNIT, fails: [], uses: [] };
      }
      throw new TautTypeError(
        "UnknownField",
        `\`ArrayBuilder\` has no member '${expr.field.name}' (valid members: \`push\`, \`len\`)`,
        expr.field.span,
      );
    }
    if (targetTy.kind === "Struct") {
      const fields = this.getStructFields(targetTy);
      const fieldTy = fields?.get(expr.field.name);
      if (fieldTy === undefined) {
        throw new TautTypeError(
          "UnknownField",
          `Struct \`${targetTy.name}\` has no field '${expr.field.name}'`,
          expr.field.span,
        );
      }
      // B3: Propagate nominal captured regions onto the accessed field type (e.g., `h.g`, `ap.f`).
      const nomRegions = this.nominalCapturedRegions.get(targetTy);
      return nomRegions !== undefined && nomRegions.size > 0
        ? this.propagateRegionsIntoTy(fieldTy, nomRegions)
        : fieldTy;
    }
    if (targetTy.kind === "Record") {
      const fieldTy = targetTy.fields.get(expr.field.name);
      if (fieldTy === undefined) {
        throw new TautTypeError(
          "UnknownField",
          `Record \`${formatType(targetTy)}\` has no field '${expr.field.name}'`,
          expr.field.span,
        );
      }
      return fieldTy;
    }

    throw new TautTypeError(
      "UnknownField",
      `Type \`${formatType(targetTy)}\` has no field '${expr.field.name}'`,
      expr.field.span,
    );
  }

  private resolveDomainDefPath(segs: readonly string[], span: Span): DomainDef | null {
    if (segs.length === 1) {
      return this.domains.get(segs[0]!) ?? null;
    }
    const modPrefix = segs.slice(0, -1);
    const name = segs[segs.length - 1]!;
    const iface = this.lookupModulePrefix(modPrefix, span);
    if (iface === null) return null;
    const dom = iface.domains.get(name);
    if (dom === undefined) return null;
    if (!dom.isPub) {
      throw new TautTypeError("PrivateSymbolAccess", `Domain '${name}' is private to '${iface.moduleName}'`, span);
    }
    return dom;
  }

  private checkRecordLitExpr(expr: RecordLitExpr, scope: LocalScope, expected: Ty | null, hintOnly: boolean): Ty {
    const fields = new Map<string, Ty>();
    if (expr.spread !== null) {
      const baseTy = this.checkExpr(expr.spread, scope, expected, hintOnly);
      if (baseTy.kind !== "Record") {
        throw new TautTypeError(
          "TypeMismatch",
          `Anonymous record update spread \`..base\` expects a record, got \`${formatType(baseTy)}\``,
          expr.spread.span,
        );
      }
      for (const [k, v] of baseTy.fields) fields.set(k, v);
    }

    const expFields = expected?.kind === "Record" ? expected.fields : null;
    const seen = new Set<string>();
    for (const f of expr.fields) {
      if (seen.has(f.name.name)) {
        throw new TautTypeError("DuplicateField", `Duplicate field '${f.name.name}' in record literal`, f.span);
      }
      seen.add(f.name.name);
      const rawExpF = expFields?.get(f.name.name) ?? fields.get(f.name.name) ?? null;
      if (rawExpF !== null && !hintOnly && !isInferVar(rawExpF)) {
        const valTy = this.checkExpr(f.value, scope, rawExpF, false);
        this.assertAssignable(f.value, valTy, rawExpF, f.value.span);
        fields.set(f.name.name, this.mergeRegionsIntoExpected(rawExpF, valTy));
      } else {
        const hintF = rawExpF !== null && !isInferVar(rawExpF) ? this.unnarrowedHint(rawExpF) : null;
        const valTy = this.checkExpr(f.value, scope, hintF, true);
        fields.set(f.name.name, valTy);
      }
    }
    return { kind: "Record", fields };
  }

  private checkStructLitExpr(expr: StructLitExpr, scope: LocalScope, expected: Ty | null, hintOnly: boolean): Ty {
    const segs = expr.path.segments.map((s) => s.name);

    // 1. Check if this is a nominal Struct literal / record update (`Account { ..from, balance: ... }`)
    const structDef = this.resolveStructDefPath(segs, expr.path.span);
    if (structDef !== null) {
      const { subst: tpToInfer } = this.instantiateTypeParams(structDef.typeParams);
      const inferBindings = new Map<string, Ty>();
      const useExpectedArgs =
        !hintOnly &&
        expected?.kind === "Struct" &&
        expected.moduleName === structDef.moduleName &&
        expected.name === structDef.name &&
        expected.args.length === structDef.typeParams.length;
      const hintArgs =
        expected?.kind === "Struct" &&
        expected.moduleName === structDef.moduleName &&
        expected.name === structDef.name &&
        expected.args.length === structDef.typeParams.length
          ? expected.args
          : null;

      let structTy: StructTy;
      if (useExpectedArgs) {
        for (let i = 0; i < structDef.typeParams.length; i++) {
          const iv = tpToInfer.get(structDef.typeParams[i]!)!;
          if (!isInferVar(expected!.args[i]!)) {
            inferBindings.set((iv as Extract<Ty, { kind: "TypeVar" }>).name, expected!.args[i]!);
          }
        }
        structTy = expected!;
      } else {
        structTy = {
          kind: "Struct",
          moduleName: structDef.moduleName,
          name: structDef.name,
          args: structDef.typeParams.map((n) => tpToInfer.get(n)!),
        };
      }

      const fieldRegions = new Set<number>();
      if (expr.spread !== null) {
        const spreadTy = this.checkExpr(expr.spread, scope, structTy, hintOnly);
        if (
          spreadTy.kind !== "Struct" ||
          spreadTy.moduleName !== structDef.moduleName ||
          spreadTy.name !== structDef.name
        ) {
          throw new TautTypeError(
            "TypeMismatch",
            `Record update \`${structDef.name} { ..base, ... }\` requires base of type \`${structDef.name}\`, got \`${formatType(spreadTy)}\``,
            expr.spread.span,
          );
        }
        for (let i = 0; i < structDef.typeParams.length; i++) {
          const iv = tpToInfer.get(structDef.typeParams[i]!) as Extract<Ty, { kind: "TypeVar" }>;
          inferBindings.set(iv.name, spreadTy.args[i]!);
        }
        // B3: Preserve captured regions from the spread base struct (`H { ..h0, x: 1 }`).
        this.collectTyRegions(spreadTy, fieldRegions);
        structTy = spreadTy;
      }

      const seen = new Set<string>();
      for (const f of expr.fields) {
        if (seen.has(f.name.name)) {
          throw new TautTypeError("DuplicateField", `Duplicate field '${f.name.name}' in \`${structDef.name}\``, f.span);
        }
        const declFieldTy = structDef.fields.get(f.name.name);
        if (declFieldTy === undefined) {
          throw new TautTypeError("UnknownField", `Struct \`${structDef.name}\` has no field '${f.name.name}'`, f.name.span);
        }
        seen.add(f.name.name);
        const instFieldTy = substituteTy(declFieldTy, tpToInfer);
        const expFieldTy = substituteTy(instFieldTy, inferBindings);
        const fieldHint =
          hintOnly && hintArgs !== null
            ? this.unnarrowedHint(
                substituteTy(
                  declFieldTy,
                  new Map(structDef.typeParams.map((tp, idx) => [tp, hintArgs[idx]!])),
                ),
              )
            : expFieldTy;
        const actualTy = this.checkExpr(
          f.value,
          scope,
          isInferVar(fieldHint) ? null : fieldHint,
          hintOnly && structDef.typeParams.length > 0 && containsInferVar(expFieldTy),
        );
        if (structDef.typeParams.length > 0) {
          unifyGeneric(expFieldTy, actualTy, inferBindings);
        }
        const finalFieldTy = substituteTy(instFieldTy, inferBindings);
        this.assertAssignable(f.value, actualTy, finalFieldTy, f.value.span);
        this.collectTyRegions(actualTy, fieldRegions);
      }

      if (expr.spread === null) {
        for (const reqField of structDef.fieldOrder) {
          if (!seen.has(reqField)) {
            throw new TautTypeError(
              "MissingField",
              `Missing required field '${reqField}' in \`${structDef.name}\` literal`,
              expr.span,
            );
          }
        }
      }

      const builtStruct: StructTy = {
        kind: "Struct",
        moduleName: structDef.moduleName,
        name: structDef.name,
        args: structDef.typeParams.map((p) => {
          const iv = tpToInfer.get(p) as Extract<Ty, { kind: "TypeVar" }>;
          return inferBindings.get(iv.name) ?? iv;
        }),
      };
      return fieldRegions.size > 0 ? this.attachNominalRegions(builtStruct, fieldRegions) : builtStruct;
    }

    // 2. Record-payload variant constructor (`AccountFrozen { id: from.id }`, `InsufficientFunds { ... }`)
    if (expr.spread !== null) {
      throw new TautTypeError(
        "TypeMismatch",
        "Record update `..base` is only allowed on structs and records, not variant constructors",
        expr.spread.span,
      );
    }

    const variantResolved = this.resolveRecordVariantConstructor(segs, expected, expr.path.span, hintOnly);
    if (variantResolved !== null) {
      const { ownerTy, fields: declFields, inferBindings, hasInferVars, hintFields } = variantResolved;
      const recVarRegions = new Set<number>();
      const seen = new Set<string>();
      for (const f of expr.fields) {
        if (seen.has(f.name.name)) {
          throw new TautTypeError("DuplicateField", `Duplicate field '${f.name.name}'`, f.span);
        }
        const rawTy = declFields.get(f.name.name);
        if (rawTy === undefined) {
          throw new TautTypeError(
            "UnknownField",
            `Variant '${segs.join(".")}' has no field '${f.name.name}'`,
            f.name.span,
          );
        }
        seen.add(f.name.name);
        const expTy = substituteTy(rawTy, inferBindings);
        const fHint = hintOnly && hintFields !== null ? (hintFields.get(f.name.name) ?? expTy) : expTy;
        const actTy = this.checkExpr(
          f.value,
          scope,
          isInferVar(fHint) ? null : fHint,
          hintOnly && hasInferVars && containsInferVar(expTy),
        );
        if (hasInferVars) unifyGeneric(expTy, actTy, inferBindings);
        this.assertAssignable(f.value, actTy, substituteTy(rawTy, inferBindings), f.value.span);
        this.collectTyRegions(actTy, recVarRegions);
      }
      for (const req of declFields.keys()) {
        if (!seen.has(req)) {
          throw new TautTypeError(
            "MissingField",
            `Missing required field '${req}' in variant '${segs.join(".")}'`,
            expr.span,
          );
        }
      }
      const builtVar = substituteTy(ownerTy, inferBindings);
      return recVarRegions.size > 0 ? this.attachNominalRegions(builtVar, recVarRegions) : builtVar;
    }

    throw new TautTypeError(
      "UnknownConstructor",
      `Unknown struct or record variant '${segs.join(".")}'`,
      expr.path.span,
    );
  }

  private resolveStructDefPath(segs: readonly string[], span: Span): StructDef | null {
    if (segs.length === 1) {
      return this.structs.get(segs[0]!) ?? null;
    }
    const modPrefix = segs.slice(0, -1);
    const name = segs[segs.length - 1]!;
    const iface = this.lookupModulePrefix(modPrefix, span);
    if (iface === null) return null;
    const st = iface.structs.get(name);
    if (st === undefined) return null;
    if (!st.isPub) {
      throw new TautTypeError("PrivateSymbolAccess", `Struct '${name}' is private to '${iface.moduleName}'`, span);
    }
    return st;
  }

  private resolveRecordVariantConstructor(
    segs: readonly string[],
    expected: Ty | null,
    span: Span,
    hintOnly = false,
  ): {
    ownerTy: Ty;
    fields: ReadonlyMap<string, Ty>;
    inferBindings: Map<string, Ty>;
    hasInferVars: boolean;
    hintFields: ReadonlyMap<string, Ty> | null;
  } | null {
    if (segs.length === 1) {
      const name = segs[0]!;
      if (expected !== null) {
        const matches = this.lookupSingleVariant(expected, name);
        if (matches !== null && matches.length > 1) {
          throw new TautTypeError(
            "AmbiguousConstructor",
            `Ambiguous bare record constructor '${name}' in \`${formatType(expected)}\`; qualify with the owner type name`,
            span,
          );
        }
        if (matches !== null && matches.length === 1 && matches[0]!.shape.kind === "Record") {
          const v = matches[0]!;
          const vShape = v.shape as Extract<VariantShape, { kind: "Record" }>;
          if (hintOnly && expected.kind === "Adt" && expected.args.length > 0) {
            const def = this.lookupAdtDef(expected.moduleName, expected.name);
            const rawShape = def?.variants.get(name);
            if (def !== null && rawShape?.kind === "Record") {
              const { subst } = this.instantiateTypeParams(def.typeParams);
              const instShape = this.substVariantShape(rawShape, subst) as Extract<VariantShape, { kind: "Record" }>;
              return {
                ownerTy: {
                  kind: "Adt",
                  moduleName: def.moduleName,
                  name: def.name,
                  args: def.typeParams.map((tp) => subst.get(tp)!),
                  isOpen: def.isOpen,
                },
                fields: instShape.fields,
                inferBindings: new Map(),
                hasInferVars: true,
                hintFields: vShape.fields,
              };
            }
          }
          return {
            ownerTy: this.concreteVariantOwnerTy(expected, v),
            fields: vShape.fields,
            inferBindings: new Map(),
            hasInferVars: containsInferVar(expected),
            hintFields: null,
          };
        }
      }
      const local = this.findUniqueLocalVariant(name, span);
      if (local !== null) {
        if (local.shape.kind !== "Record") {
          throw new TautTypeError("TypeMismatch", `Variant '${name}' does not take record fields`, span);
        }
        return {
          ownerTy: local.ownerTy,
          fields: local.shape.fields,
          inferBindings: new Map(),
          hasInferVars: local.typeParams.length > 0,
          hintFields: null,
        };
      }
      return null;
    }

    const variantName = segs[segs.length - 1]!;
    const ownerTy = this.resolveOwnerTypePath(segs.slice(0, -1), hintOnly ? null : expected, span);
    if (ownerTy === null) return null;
    const matches = this.lookupSingleVariant(ownerTy, variantName);
    if (matches === null || matches.length === 0 || matches[0]!.shape.kind !== "Record") return null;
    return {
      ownerTy,
      fields: matches[0]!.shape.fields,
      inferBindings: new Map(),
      hasInferVars: containsInferVar(ownerTy),
      hintFields: null,
    };
  }

  // ==========================================================================
  // Calls, Named Arguments, Declaration Order, Special Built-ins & Pipe
  // ==========================================================================

  private assertNoFoldInvariantArgs(args: readonly CallArg[]): void {
    for (const arg of args) {
      if (arg.kind === "FoldInvariantArg") {
        throw new TautTypeError(
          "MisplacedFoldInvariant",
          "Inline `invariant (...) => ...` clause is only allowed inside `Array.fold(...)`",
          arg.span,
        );
      }
    }
  }

  private checkCallExpr(
    expr: CallExpr,
    scope: LocalScope,
    expected: Ty | null,
    propagatedWithQ: boolean,
    awaited = false,
    hintOnly = false,
  ): Ty {
    // 1. Built-in `Ok(v)` / `Fail(e)` Outcome constructors (contracts / Outcome-returning expressions)
    if (expr.callee.kind === "PathExpr" && expr.callee.path.segments.length === 1) {
      const cname = expr.callee.path.segments[0]!.name;
      if (cname === "Ok" || cname === "Fail") {
        this.assertNoFoldInvariantArgs(expr.args);
        return this.checkOutcomeConstructorCall(cname, expr.args, scope, expected, expr.span, hintOnly);
      }

      // Tuple-payload ADT/error constructor call (`Some(x)`, `Point(1, 2)`)
      const ctorResult = this.tryCheckTupleVariantCall(
        expr.callee.path.segments.map((s) => s.name),
        expr.args,
        scope,
        expected,
        expr.span,
        hintOnly,
      );
      if (ctorResult !== null) return ctorResult;
    } else if (expr.callee.kind === "PathExpr" && expr.callee.path.segments.length > 1) {
      const ctorResult = this.tryCheckTupleVariantCall(
        expr.callee.path.segments.map((s) => s.name),
        expr.args,
        scope,
        expected,
        expr.span,
        hintOnly,
      );
      if (ctorResult !== null) return ctorResult;
    }

    // 2. Special built-ins & Domain conversion calls (`Domain.from_decimal`, `Domain.from_int`, `Decimal.*`, `Array.fold/sum_by/prefix_sum_by/build`, `ArrayBuilder.*`)
    if (expr.callee.kind === "FieldExpr" && expr.callee.target.kind === "PathExpr") {
      const segs = expr.callee.target.path.segments.map((s) => s.name);
      const member = expr.callee.field.name;

      // Domain narrowing conversion: `InvoiceUsd.from_decimal(x)` / `Units.from_int(x)`
      const domDef = this.resolveDomainDefPath(segs, expr.callee.target.span);
      if (domDef !== null) {
        this.assertNoFoldInvariantArgs(expr.args);
        return this.checkDomainConversionCall(domDef, member, expr.args, scope, expr.span);
      }

      const modIface = this.lookupModuleOrBuiltin(segs, expr.callee.target.span);
      if (modIface !== null) {
        if (modIface.moduleName === "Core.Decimal") {
          this.assertNoFoldInvariantArgs(expr.args);
          return this.checkDecimalBuiltinCall(member, expr.args, scope, expr.span);
        }
        if (modIface.moduleName === "Core.Array") {
          if (member === "fold") {
            return this.checkArrayFoldCall(expr.args, scope, expected, expr.span, hintOnly);
          }
          if (member === "sum_by") {
            this.assertNoFoldInvariantArgs(expr.args);
            return this.checkArraySumByCall(expr.args, scope, expected, expr.span);
          }
          if (member === "prefix_sum_by") {
            this.assertNoFoldInvariantArgs(expr.args);
            return this.checkArrayPrefixSumByCall(expr.args, scope, expected, expr.span);
          }
          if (member === "build") {
            this.assertNoFoldInvariantArgs(expr.args);
            return this.checkArrayBuildCall(expr.args, scope, expected, expr.span);
          }
        }
        if (modIface.moduleName === "Core.ArrayBuilder") {
          this.assertNoFoldInvariantArgs(expr.args);
          return this.checkArrayBuilderBuiltinCall(member, expr.args, scope, expr.span);
        }

        // Standard qualified function call (`Text.is_empty`, `Array.len`, `Ledger.transfer`)
        this.assertNoFoldInvariantArgs(expr.args);
        const fnSig = modIface.fns.get(member);
        if (fnSig === undefined) {
          throw new TautTypeError(
            "UnknownField",
            `Module '${modIface.moduleName}' exports no function '${member}'`,
            expr.callee.field.span,
          );
        }
        if (!fnSig.isPub) {
          throw new TautTypeError("PrivateSymbolAccess", `Function '${member}' is private to '${modIface.moduleName}'`, expr.callee.field.span);
        }
        return this.checkNamedFnCall(fnSig, expr.args, scope, expected, expr.span, propagatedWithQ, awaited);
      }
    }

    // 2b. `b.push(item)` method call on `ArrayBuilder(elem)` (supports bidirectional inference when `Array.build` is unannotated!)
    // Perf #5: cache `targetTy` so non-builder `.push(...)` chains NEVER re-typecheck `expr.callee.target` (O(n) instead of O(2^n))!
    let precheckedPushTargetTy: Ty | null = null;
    if (expr.callee.kind === "FieldExpr" && expr.callee.field.name === "push") {
      const targetTy = this.checkExpr(expr.callee.target, scope, null);
      if (isArrayBuilderTy(targetTy)) {
        this.assertNoFoldInvariantArgs(expr.args);
        if (expr.args.length !== 1 || expr.args[0]!.kind !== "PositionalArg") {
          throw new TautTypeError("ArityMismatch", "`ArrayBuilder.push` expects 1 positional argument", expr.span);
        }
        const rawElem = targetTy.args[0]!;
        const resolvedElem = this.resolveBuilderInfer(rawElem);
        const itemArg = expr.args[0]!;
        const itemHint = isInferVar(resolvedElem) ? null : this.unnarrowedHint(resolvedElem);
        const itemTy = this.checkExpr(itemArg.value, scope, itemHint, isInferVar(resolvedElem));
        this.assertNoBuilderEscape(itemArg.value, itemTy, scope, itemArg.span);
        if (isInferVar(resolvedElem)) {
          // M1: Track unannotated builder element type symmetrically across pushes (`a` then `a - b` == `a - b` then `a`).
          const prev = this.builderInferSeed.get(resolvedElem.name);
          const next = prev === undefined ? itemTy : this.joinBuilderElemTypes(prev, itemTy, itemArg.span);
          this.builderInferSeed.set(resolvedElem.name, next);
        } else {
          this.assertAssignable(itemArg.value, itemTy, resolvedElem, itemArg.span);
        }
        this.record(expr.callee, {
          kind: "Fn",
          params: [this.resolveBuilderInfer(rawElem)],
          returnType: TY_UNIT,
          fails: [],
          uses: [],
        });
        return TY_UNIT;
      }
      precheckedPushTargetTy = targetTy;
    }

    // 3. Direct local function call (`transfer(...)`) with named-arg enforcement
    this.assertNoFoldInvariantArgs(expr.args);
    if (expr.callee.kind === "VarExpr") {
      const localVar = this.lookupLocal(scope, expr.callee.name);
      if (localVar === null) {
        const localFn = this.fns.get(expr.callee.name);
        if (localFn !== undefined) {
          return this.checkNamedFnCall(localFn, expr.args, scope, expected, expr.span, propagatedWithQ, awaited);
        }
      }
    }

    // 3b. N3: Parenthesized polymorphic function call `(same)(x)` or `(Array.contains)(xs, x)`:
    // enforce first-class rules (`requires`/spec/`Domain.from_*`) AND instantiate `where` bounds against args!
    if (expr.callee.kind === "ParenExpr") {
      const unwrappedCallee = this.unwrapParens(expr.callee);
      const polySig = this.resolveNamedCalleeSig(unwrappedCallee, scope);
      if (polySig !== null && polySig.typeParams.length > 0) {
        this.assertFnUsableAsFirstClassValue(polySig, expr.callee.span);
        if (expr.args.length !== polySig.params.length) {
          throw new TautTypeError(
            "ArityMismatch",
            `Expected ${polySig.params.length} argument(s), got ${expr.args.length}`,
            expr.span,
          );
        }
        const { paramToInfer, subst: tpSubst } = this.instantiateTypeParams(polySig.typeParams);
        const inferBindings = new Map<string, Ty>();
        const instParams = polySig.params.map((p) => substituteTy(p.type, tpSubst));
        const instRet = substituteTy(polySig.returnType, tpSubst);
        if (expected !== null && !hintOnly) {
          unifyGeneric(instRet, expected, inferBindings);
        }
        for (let i = 0; i < expr.args.length; i++) {
          const arg = expr.args[i]!;
          if (arg.kind !== "PositionalArg") {
            throw new TautTypeError(
              "ArgumentOrderOrLabelMismatch",
              "First-class function values erase parameter labels; pass positional arguments",
              arg.span,
            );
          }
          const expP = substituteTy(instParams[i]!, inferBindings);
          const actTy = this.checkExpr(arg.value, scope, isInferVar(expP) ? null : expP);
          unifyGeneric(expP, actTy, inferBindings);
          const finalP = substituteTy(instParams[i]!, inferBindings);
          this.assertAssignable(arg.value, actTy, finalP, arg.span);
        }
        for (const [tv, traits] of polySig.whereBounds) {
          const iv = paramToInfer.get(tv);
          const concrete = iv !== undefined ? inferBindings.get(iv.name) : undefined;
          if (concrete === undefined || containsInferVar(concrete)) {
            throw new TautTypeError(
              "TypeMismatch",
              `Cannot resolve type parameter '${tv}' for \`where ${tv}: ${traits.join(" + ")}\` in call to '${polySig.name}'`,
              expr.span,
            );
          }
          this.checkWhereTraits(concrete, traits, expr.span);
        }
        const finalFnTy: Ty = {
          kind: "Fn",
          params: instParams.map((p) => substituteTy(p, inferBindings)),
          returnType: substituteTy(instRet, inferBindings),
          fails: polySig.fails,
          uses: polySig.uses,
        };
        this.record(unwrappedCallee, finalFnTy);
        this.record(expr.callee, finalFnTy);
        this.checkCallEffects(polySig.fails, polySig.uses, expr.span, propagatedWithQ, awaited);
        return finalFnTy.returnType;
      }
    }

    // 4. First-class `fn(A, B) -> C` value call (parameter labels erased per SPEC §2.2.3)
    const calleeTy =
      precheckedPushTargetTy !== null && expr.callee.kind === "FieldExpr"
        ? this.record(expr.callee, this.checkFieldExpr(expr.callee, scope, null, precheckedPushTargetTy))
        : this.checkExpr(expr.callee, scope, null);
    if (calleeTy.kind !== "Fn") {
      throw new TautTypeError(
        "NonCallableType",
        `Cannot call value of non-function type \`${formatType(calleeTy)}\``,
        expr.callee.span,
      );
    }
    if (expr.args.length !== calleeTy.params.length) {
      throw new TautTypeError(
        "ArityMismatch",
        `Expected ${calleeTy.params.length} argument(s), got ${expr.args.length}`,
        expr.span,
      );
    }
    const calleeRegions = new Set<number>();
    this.collectTyRegions(calleeTy, calleeRegions);
    let maxOuterCalleeRegion = -1;
    for (const r of calleeRegions) {
      if (r > maxOuterCalleeRegion) maxOuterCalleeRegion = r;
    }
    const callArgRegions = new Set<number>();
    const callArgTys: Ty[] = [];
    for (let i = 0; i < expr.args.length; i++) {
      const arg = expr.args[i]!;
      if (arg.kind !== "PositionalArg") {
        throw new TautTypeError(
          "ArgumentOrderOrLabelMismatch",
          "First-class function values erase parameter labels; pass positional arguments",
          arg.span,
        );
      }
      const pTy = calleeTy.params[i]!;
      const aTy = this.checkExpr(arg.value, scope, pTy);
      this.assertAssignable(arg.value, aTy, pTy, arg.span);
      callArgTys.push(aTy);
      // B3: Reject passing an inner builder/closure into a closure that captured an outer builder!
      const argR = new Set<number>();
      this.collectTyRegions(aTy, argR);
      if (maxOuterCalleeRegion > 0) {
        for (const r of argR) {
          if (r > maxOuterCalleeRegion) {
            throw new TautTypeError(
              "TypeMismatch",
              "Scoped `ArrayBuilder` or closure capturing it cannot escape into an outer-region closure",
              arg.span,
            );
          }
        }
      }
      for (const r of argR) callArgRegions.add(r);
    }
    this.assertNoInnerOuterRegionArgs(callArgTys, expr.span);
    this.checkCallEffects(calleeTy.fails, calleeTy.uses, expr.span, propagatedWithQ, awaited);
    this.assertNoRegionEscapeViaFails(calleeTy.fails, callArgRegions, expr.span);
    return callArgRegions.size > 0
      ? this.propagateRegionsIntoTy(calleeTy.returnType, callArgRegions)
      : calleeTy.returnType;
  }

  private checkArrayBuildCall(
    args: readonly CallArg[],
    scope: LocalScope,
    expected: Ty | null,
    span: Span,
  ): Ty {
    if (this.inContract) {
      throw new TautTypeError("ImpureContractExpr", "`Array.build` is not allowed inside contracts", span);
    }
    if (args.length !== 1 || args[0]!.kind !== "PositionalArg") {
      throw new TautTypeError("ArityMismatch", "`Array.build` expects 1 positional callback argument `fn(b) => ...`", span);
    }
    const cbArg = args[0]!;
    const hasExpectedElem = expected !== null && expected.kind === "Array" && !isInferVar(expected.element);
    const elemTy: Ty = hasExpectedElem ? expected.element : this.freshInferVar("build_elem");
    const regionId = ++this.nextBuilderRegion;
    const builderTy = makeArrayBuilderTy(elemTy);
    this.builderRegionIds.set(builderTy, new Set([regionId]));
    const cbExpected: Ty = {
      kind: "Fn",
      params: [builderTy],
      returnType: TY_UNIT,
      fails: [],
      uses: [],
    };
    const cbTy = this.checkExpr(cbArg.value, scope, cbExpected);
    // Finalize unannotated `Array.build` element type from joined `push` seed (M1).
    if (isInferVar(elemTy) && !this.builderInferMap.has(elemTy.name)) {
      const seeded = this.builderInferSeed.get(elemTy.name);
      if (seeded !== undefined) this.builderInferMap.set(elemTy.name, seeded);
    }
    const resolvedElem = this.resolveBuilderInfer(elemTy);
    if (isInferVar(resolvedElem)) {
      throw new TautTypeError(
        "TypeMismatch",
        "Cannot infer element type of `Array.build` without an expected `Array(T)` type or `push` call",
        span,
      );
    }
    // H8: `ArrayBuilder` region cannot escape via the returned array element type!
    if (this.containsAnyArrayBuilder(resolvedElem)) {
      throw new TautTypeError(
        "TypeMismatch",
        "Scoped `ArrayBuilder` region cannot escape `Array.build`",
        span,
      );
    }
    const finalCbExpected: Ty = {
      kind: "Fn",
      params: [makeArrayBuilderTy(resolvedElem)],
      returnType: TY_UNIT,
      fails: [],
      uses: [],
    };
    // Replace inference variable in `cbTy` params (if inline lambda was given unannotated `b`)
    // before asserting against `finalCbExpected` so `ArrayBuilder(?build_elem)` matches `ArrayBuilder(Int)`.
    let resolvedCbTy = cbTy;
    if (cbTy.kind === "Fn" && cbTy.params.length === 1 && isArrayBuilderTy(cbTy.params[0]!)) {
      const paramElem = this.resolveBuilderInfer(cbTy.params[0]!.args[0]!);
      if (paramElem !== cbTy.params[0]!.args[0]!) {
        resolvedCbTy = {
          ...cbTy,
          params: [makeArrayBuilderTy(paramElem)],
        };
      }
    }
    this.assertAssignable(cbArg.value, resolvedCbTy, finalCbExpected, cbArg.span);
    if (cbTy.kind === "Fn") {
      this.checkCallEffects(cbTy.fails, cbTy.uses, cbArg.span, false, false);
    }
    return { kind: "Array", element: resolvedElem };
  }

  private checkArrayBuilderBuiltinCall(
    member: string,
    args: readonly CallArg[],
    scope: LocalScope,
    span: Span,
  ): Ty {
    if (member === "push") {
      if (args.length !== 2 || args[0]!.kind !== "PositionalArg" || args[1]!.kind !== "PositionalArg") {
        throw new TautTypeError("ArityMismatch", "`ArrayBuilder.push` expects 2 positional arguments `(builder, item)`", span);
      }
      const bTy = this.checkExpr(args[0]!.value, scope, null);
      if (!isArrayBuilderTy(bTy)) {
        throw new TautTypeError(
          "TypeMismatch",
          `\`ArrayBuilder.push\` first argument must be an \`ArrayBuilder(a)\`, got \`${formatType(bTy)}\``,
          args[0]!.span,
        );
      }
      const resolvedElem = this.resolveBuilderInfer(bTy.args[0]!);
      const itemHint = isInferVar(resolvedElem) ? null : this.unnarrowedHint(resolvedElem);
      const itemTy = this.checkExpr(args[1]!.value, scope, itemHint, isInferVar(resolvedElem));
      this.assertNoBuilderEscape(args[1]!.value, itemTy, scope, args[1]!.span);
      if (isInferVar(resolvedElem)) {
        const prev = this.builderInferSeed.get(resolvedElem.name);
        const next = prev === undefined ? itemTy : this.joinBuilderElemTypes(prev, itemTy, args[1]!.span);
        this.builderInferSeed.set(resolvedElem.name, next);
      } else {
        this.assertAssignable(args[1]!.value, itemTy, resolvedElem, args[1]!.span);
      }
      return TY_UNIT;
    }
    if (member === "len") {
      if (args.length !== 1 || args[0]!.kind !== "PositionalArg") {
        throw new TautTypeError("ArityMismatch", "`ArrayBuilder.len` expects 1 positional argument `(builder)`", span);
      }
      const bTy = this.checkExpr(args[0]!.value, scope, null);
      if (!isArrayBuilderTy(bTy)) {
        throw new TautTypeError(
          "TypeMismatch",
          `\`ArrayBuilder.len\` expects an \`ArrayBuilder(a)\`, got \`${formatType(bTy)}\``,
          args[0]!.span,
        );
      }
      return TY_INT;
    }
    throw new TautTypeError("UnknownField", `Module 'Core.ArrayBuilder' exports no function '${member}'`, span);
  }

  private checkOutcomeConstructorCall(
    cname: "Ok" | "Fail",
    args: readonly CallArg[],
    scope: LocalScope,
    expected: Ty | null,
    span: Span,
    hintOnly = false,
  ): Ty {
    if (args.length !== 1 || args[0]!.kind !== "PositionalArg") {
      throw new TautTypeError("ArityMismatch", `'${cname}' expects exactly 1 positional argument`, span);
    }
    const arg = args[0]!;
    const isExpOutcome = expected?.kind === "Adt" && expected.moduleName === "Core" && expected.name === "Outcome" && expected.args.length === 2;
    const expOk = isExpOutcome && !isInferVar(expected.args[0]!) ? expected.args[0]! : null;
    const expErr = isExpOutcome && !isInferVar(expected.args[1]!) ? expected.args[1]! : null;

    if (cname === "Ok") {
      if (expOk !== null && !hintOnly) {
        const valTy = this.checkExpr(arg.value, scope, expOk, false);
        this.assertAssignable(arg.value, valTy, expOk, arg.span);
        return makeOutcomeTy(expOk, expErr ?? TY_NEVER);
      }
      const valTy = this.checkExpr(arg.value, scope, expOk !== null ? this.unnarrowedHint(expOk) : null, true);
      return makeOutcomeTy(valTy, expErr ?? TY_NEVER);
    } else {
      if (expErr !== null && !hintOnly) {
        const errTy = this.checkExpr(arg.value, scope, expErr, false);
        this.assertAssignable(arg.value, errTy, expErr, arg.span);
        return makeOutcomeTy(expOk ?? TY_NEVER, expErr);
      }
      const errTy = this.checkExpr(arg.value, scope, expErr !== null ? this.unnarrowedHint(expErr) : null, true);
      return makeOutcomeTy(expOk ?? TY_NEVER, errTy);
    }
  }

  private tryCheckTupleVariantCall(
    segs: readonly string[],
    args: readonly CallArg[],
    scope: LocalScope,
    expected: Ty | null,
    span: Span,
    hintOnly = false,
  ): Ty | null {
    let ownerTy: Ty | null = null;
    let tupleTypes: readonly Ty[] | null = null;
    let hintTupleTypes: readonly Ty[] | null = null;
    let hasInferVars = false;

    if (segs.length === 1) {
      const name = segs[0]!;
      if (expected !== null) {
        const matches = this.lookupSingleVariant(expected, name);
        if (matches !== null && matches.length > 1) {
          throw new TautTypeError(
            "AmbiguousConstructor",
            `Ambiguous bare tuple constructor '${name}' in \`${formatType(expected)}\`; qualify with the owner type name`,
            span,
          );
        }
        if (matches !== null && matches.length === 1) {
          const v = matches[0]!;
          if (v.shape.kind !== "Tuple") {
            throw new TautTypeError("TypeMismatch", `Variant '${name}' does not take positional tuple arguments`, span);
          }
          if (hintOnly && expected.kind === "Adt" && expected.args.length > 0) {
            const def = this.lookupAdtDef(expected.moduleName, expected.name);
            const rawShape = def?.variants.get(name);
            if (def !== null && rawShape?.kind === "Tuple") {
              const { subst } = this.instantiateTypeParams(def.typeParams);
              const instShape = this.substVariantShape(rawShape, subst) as Extract<VariantShape, { kind: "Tuple" }>;
              ownerTy = {
                kind: "Adt",
                moduleName: def.moduleName,
                name: def.name,
                args: def.typeParams.map((tp) => subst.get(tp)!),
                isOpen: def.isOpen,
              };
              tupleTypes = instShape.types;
              hintTupleTypes = v.shape.types;
              hasInferVars = true;
            }
          }
          if (ownerTy === null) {
            ownerTy = this.concreteVariantOwnerTy(expected, v);
            tupleTypes = v.shape.types;
            hasInferVars = containsInferVar(ownerTy);
          }
        }
      }
      if (ownerTy === null) {
        const local = this.findUniqueLocalVariant(name, span);
        if (local === null) return null;
        if (local.shape.kind !== "Tuple") {
          throw new TautTypeError("TypeMismatch", `Variant '${name}' does not take positional tuple arguments`, span);
        }
        ownerTy = local.ownerTy;
        tupleTypes = local.shape.types;
        hasInferVars = local.typeParams.length > 0;
      }
    } else {
      const variantName = segs[segs.length - 1]!;
      const resolvedOwner = this.resolveOwnerTypePath(segs.slice(0, -1), hintOnly ? null : expected, span);
      if (resolvedOwner === null) return null;
      const matches = this.lookupSingleVariant(resolvedOwner, variantName);
      if (matches === null || matches.length === 0) return null;
      const found = matches[0]!;
      if (found.shape.kind !== "Tuple") {
        throw new TautTypeError("TypeMismatch", `Variant '${variantName}' does not take positional tuple arguments`, span);
      }
      ownerTy = resolvedOwner;
      tupleTypes = found.shape.types;
      hasInferVars = containsInferVar(resolvedOwner);
    }

    this.assertNoFoldInvariantArgs(args);
    if (args.length !== tupleTypes!.length) {
      throw new TautTypeError(
        "ArityMismatch",
        `Variant '${segs.join(".")}' expects ${tupleTypes!.length} argument(s), got ${args.length}`,
        span,
      );
    }

    const inferBindings = new Map<string, Ty>();
    const ctorRegions = new Set<number>();
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (arg.kind !== "PositionalArg") {
        throw new TautTypeError("ArgumentOrderOrLabelMismatch", "Tuple variant arguments must be positional", arg.span);
      }
      const rawParamTy = tupleTypes![i]!;
      const expParamTy = substituteTy(rawParamTy, inferBindings);
      const argHint =
        hintOnly && hintTupleTypes !== null ? this.unnarrowedHint(hintTupleTypes[i]!) : expParamTy;
      const actTy = this.checkExpr(
        arg.value,
        scope,
        isInferVar(argHint) ? null : argHint,
        hintOnly && hasInferVars && containsInferVar(expParamTy),
      );
      if (hasInferVars) unifyGeneric(expParamTy, actTy, inferBindings);
      this.assertAssignable(arg.value, actTy, substituteTy(rawParamTy, inferBindings), arg.span);
      this.collectTyRegions(actTy, ctorRegions);
    }
    const builtCtor = substituteTy(ownerTy, inferBindings);
    return ctorRegions.size > 0 ? this.attachNominalRegions(builtCtor, ctorRegions) : builtCtor;
  }

  private checkDomainConversionCall(
    domDef: DomainDef,
    member: string,
    args: readonly CallArg[],
    scope: LocalScope,
    span: Span,
  ): Ty {
    const targetDomain: DomainTy = {
      kind: "Domain",
      moduleName: domDef.moduleName,
      name: domDef.name,
      base: domDef.base,
      min: domDef.min,
      max: domDef.max,
      unnarrowed: false,
    };

    if (member === "from_decimal") {
      if (!isDecimalBase(domDef.base)) {
        throw new TautTypeError(
          "UnknownField",
          `\`${domDef.name}.from_decimal\` is only valid on decimal domains`,
          span,
        );
      }
      if (args.length !== 1 || args[0]!.kind !== "PositionalArg") {
        throw new TautTypeError("ArityMismatch", `\`${domDef.name}.from_decimal\` expects 1 positional argument`, span);
      }
      const arg = args[0]!;
      const expectedBase = domainBaseToTy(domDef.base);
      const actTy = this.checkExpr(arg.value, scope, expectedBase);
      const actScale =
        actTy.kind === "Decimal53" && domDef.base.kind === "Decimal53"
          ? actTy.scale
          : actTy.kind === "DecimalBig" && domDef.base.kind === "DecimalBig"
            ? actTy.scale
            : actTy.kind === "Domain" && actTy.base.kind === domDef.base.kind
              ? (actTy.base as { scale: number }).scale
              : null;
      if (actScale === null) {
        throw new TautTypeError(
          "TypeMismatch",
          `\`${domDef.name}.from_decimal\` expects \`${formatType(expectedBase)}\` (or matching decimal domain), got \`${formatType(actTy)}\``,
          arg.span,
        );
      }
      if (actScale !== domDef.base.scale) {
        throw new TautTypeError(
          "ScaleMismatch",
          `\`${domDef.name}.from_decimal\` requires scale ${domDef.base.scale}, got scale ${actScale}`,
          arg.span,
        );
      }
      if (!this.inContract) {
        this.narrowings.push({ expr: arg.value, targetDomain, span });
      }
      return targetDomain;
    }

    if (member === "from_int") {
      if (!isIntegerBase(domDef.base)) {
        throw new TautTypeError("UnknownField", `\`${domDef.name}.from_int\` is only valid on integer domains`, span);
      }
      if (args.length !== 1 || args[0]!.kind !== "PositionalArg") {
        throw new TautTypeError("ArityMismatch", `\`${domDef.name}.from_int\` expects 1 positional argument`, span);
      }
      const arg = args[0]!;
      const expectedBase = domainBaseToTy(domDef.base);
      const actTy = this.checkExpr(arg.value, scope, expectedBase);
      const matchesFamily =
        actTy.kind === domDef.base.kind ||
        (actTy.kind === "Domain" && actTy.base.kind === domDef.base.kind);
      if (!matchesFamily) {
        throw new TautTypeError(
          "TypeMismatch",
          `\`${domDef.name}.from_int\` expects \`${formatType(expectedBase)}\`, got \`${formatType(actTy)}\``,
          arg.span,
        );
      }
      if (!this.inContract) {
        this.narrowings.push({ expr: arg.value, targetDomain, span });
      }
      return targetDomain;
    }

    throw new TautTypeError("UnknownField", `Domain \`${domDef.name}\` has no function '${member}'`, span);
  }

  /**
   * Per #8 clarification: `Decimal.mul_int`, `Decimal.mul`, `Decimal.div` accept base OR domain
   * operands and return raw `Decimal53(s_out)` (53-bit checked; `to:` static const `1..=6`),
   * narrowed explicitly via `Domain.from_decimal(...)`.
   */
  private checkDecimalBuiltinCall(
    member: string,
    args: readonly CallArg[],
    scope: LocalScope,
    span: Span,
  ): Ty {
    const extractDecimalFamily = (ty: Ty): { family: "Decimal53" | "DecimalBig"; scale: number } | null => {
      if (ty.kind === "Decimal53" || ty.kind === "DecimalBig") {
        return { family: ty.kind, scale: ty.scale };
      }
      if (ty.kind === "Domain" && (ty.base.kind === "Decimal53" || ty.base.kind === "DecimalBig")) {
        return { family: ty.base.kind, scale: ty.base.scale };
      }
      return null;
    };

    if (member === "mul_int") {
      if (args.length !== 2) {
        throw new TautTypeError("ArityMismatch", "`Decimal.mul_int` expects 2 positional arguments `(a, n)`", span);
      }
      const [aArg, nArg] = args as [CallArg, CallArg];
      if (aArg.kind !== "PositionalArg" || nArg.kind !== "PositionalArg") {
        throw new TautTypeError("ArgumentOrderOrLabelMismatch", "`Decimal.mul_int` takes positional arguments `(a, n)`", span);
      }
      const aTy = this.checkExpr(aArg.value, scope, null);
      const decInfo = extractDecimalFamily(aTy);
      if (decInfo === null) {
        throw new TautTypeError("TypeMismatch", `\`Decimal.mul_int\` first arg must be a decimal or decimal domain, got \`${formatType(aTy)}\``, aArg.span);
      }
      const nExpected = decInfo.family === "Decimal53" ? TY_INT : TY_BIGINT;
      const nTy = this.checkExpr(nArg.value, scope, nExpected);
      const validInt =
        decInfo.family === "Decimal53"
          ? nTy.kind === "Int" || (nTy.kind === "Domain" && nTy.base.kind === "Int")
          : nTy.kind === "BigInt" || (nTy.kind === "Domain" && nTy.base.kind === "BigInt");
      if (!validInt) {
        throw new TautTypeError("TypeMismatch", `\`Decimal.mul_int\` second arg must be \`${formatType(nExpected)}\` (or matching domain), got \`${formatType(nTy)}\``, nArg.span);
      }
      return { kind: decInfo.family, scale: decInfo.scale };
    }

    if (member === "mul" || member === "div") {
      if (args.length !== 4) {
        const sigHint =
          member === "mul"
            ? "`Decimal.mul(a, b, to: s, round: mode)`"
            : "`Decimal.div(a, divisor: b, to: s, round: mode)`";
        throw new TautTypeError("ArityMismatch", `${sigHint} expects 4 arguments, got ${args.length}`, span);
      }
      const [aArg, bArg, toArg, roundArg] = args as [CallArg, CallArg, CallArg, CallArg];

      if (aArg.kind !== "PositionalArg") {
        throw new TautTypeError("ArgumentOrderOrLabelMismatch", `First argument to \`Decimal.${member}\` must be positional`, aArg.span);
      }
      if (member === "mul") {
        if (bArg.kind !== "PositionalArg") {
          throw new TautTypeError("ArgumentOrderOrLabelMismatch", "Second argument to `@commutative` `Decimal.mul` must be positional", bArg.span);
        }
      } else {
        if (bArg.kind !== "NamedArg" || bArg.label.name !== "divisor") {
          throw new TautTypeError("ArgumentOrderOrLabelMismatch", "Second argument to `Decimal.div` must be named `divisor:`", bArg.span);
        }
      }
      if (toArg.kind !== "NamedArg" || toArg.label.name !== "to") {
        throw new TautTypeError("ArgumentOrderOrLabelMismatch", `Third argument to \`Decimal.${member}\` must be named \`to:\``, toArg.span);
      }
      if (roundArg.kind !== "NamedArg" || roundArg.label.name !== "round") {
        throw new TautTypeError("ArgumentOrderOrLabelMismatch", `Fourth argument to \`Decimal.${member}\` must be named \`round:\``, roundArg.span);
      }

      const aTy = this.checkExpr(aArg.value, scope, null);
      const bTy = this.checkExpr(bArg.value, scope, null);
      const aInfo = extractDecimalFamily(aTy);
      const bInfo = extractDecimalFamily(bTy);
      if (aInfo === null) {
        throw new TautTypeError("TypeMismatch", `\`Decimal.${member}\` first operand must be decimal/decimal domain, got \`${formatType(aTy)}\``, aArg.span);
      }
      if (bInfo === null) {
        throw new TautTypeError("TypeMismatch", `\`Decimal.${member}\` second operand must be decimal/decimal domain, got \`${formatType(bTy)}\``, bArg.span);
      }
      if (aInfo.family !== bInfo.family) {
        throw new TautTypeError("TypeMismatch", `Cannot mix ${aInfo.family} and ${bInfo.family} in \`Decimal.${member}\``, span);
      }

      // `to:` MUST be a static integer literal (`1..=6` for Decimal53, `>= 1` for DecimalBig)
      if (toArg.value.kind !== "IntLitExpr") {
        throw new TautTypeError("InvalidDecimalScale", `\`Decimal.${member}\` \`to:\` scale must be a static integer literal`, toArg.value.span);
      }
      const toScale = Number(toArg.value.digits);
      this.record(toArg.value, TY_INT);
      if (aInfo.family === "Decimal53") {
        if (!Number.isSafeInteger(toScale) || toScale < DECIMAL53_MIN_SCALE || toScale > DECIMAL53_MAX_SCALE) {
          throw new TautTypeError(
            "InvalidDecimalScale",
            `\`Decimal.${member}\` \`to:\` scale for Decimal53 must be in ${DECIMAL53_MIN_SCALE}..=${DECIMAL53_MAX_SCALE}, got ${toArg.value.raw}`,
            toArg.value.span,
          );
        }
      } else if (!Number.isSafeInteger(toScale) || toScale < 1) {
        throw new TautTypeError("InvalidDecimalScale", `\`Decimal.${member}\` \`to:\` scale must be >= 1`, toArg.value.span);
      }

      const roundTy = this.checkExpr(roundArg.value, scope, TY_ROUNDING_MODE);
      this.assertAssignable(roundArg.value, roundTy, TY_ROUNDING_MODE, roundArg.value.span);

      return { kind: aInfo.family, scale: toScale };
    }

    throw new TautTypeError("UnknownField", `Module 'Core.Decimal' has no function '${member}'`, span);
  }

  /**
   * `Array.fold(items, init: acc0, [invariant (i, acc) => Bool], step: fn(acc, item) => nextAcc)`
   */
  private unwrapParens(expr: Expr): Expr {
    let cur = expr;
    while (cur.kind === "ParenExpr") cur = cur.inner;
    return cur;
  }

  private checkArrayFoldCall(
    args: readonly CallArg[],
    scope: LocalScope,
    expected: Ty | null,
    span: Span,
    hintOnly = false,
  ): Ty {
    if (args.length !== 3 && args.length !== 4) {
      throw new TautTypeError(
        "ArityMismatch",
        "`Array.fold` expects `(items, init: ..., [invariant (i, acc) => ...], step: fn(acc, item) => ...)`",
        span,
      );
    }

    const itemsArg = args[0]!;
    const initArg = args[1]!;
    let invArg: Extract<CallArg, { kind: "FoldInvariantArg" }> | null = null;
    let stepArg: CallArg;

    if (args.length === 4) {
      if (args[2]!.kind !== "FoldInvariantArg") {
        throw new TautTypeError(
          "ArgumentOrderOrLabelMismatch",
          "Third argument of 4-argument `Array.fold` must be `invariant (i, acc) => ...`",
          args[2]!.span,
        );
      }
      invArg = args[2]!;
      stepArg = args[3]!;
    } else {
      stepArg = args[2]!;
    }

    if (itemsArg.kind !== "PositionalArg") {
      throw new TautTypeError("ArgumentOrderOrLabelMismatch", "First argument to `Array.fold` must be positional", itemsArg.span);
    }
    if (initArg.kind !== "NamedArg" || initArg.label.name !== "init") {
      throw new TautTypeError("ArgumentOrderOrLabelMismatch", "Second argument to `Array.fold` must be named `init:`", initArg.span);
    }
    if (stepArg.kind !== "NamedArg" || stepArg.label.name !== "step") {
      throw new TautTypeError("ArgumentOrderOrLabelMismatch", "Last argument to `Array.fold` must be named `step:`", stepArg.span);
    }

    const itemsTy = this.checkExpr(itemsArg.value, scope, null);
    if (itemsTy.kind !== "Array") {
      throw new TautTypeError("TypeMismatch", `\`Array.fold\` expects an Array, got \`${formatType(itemsTy)}\``, itemsArg.span);
    }
    const elemTy = itemsTy.element;

    // M1: When outer context is only a hint (e.g. `b - Array.fold(...)`), keep `init` & `accTy` unnarrowed
    // so intermediate fold steps aren't spuriously narrowed by outer arithmetic!
    const initExp = expected !== null ? (hintOnly ? this.unnarrowedHint(expected) : expected) : null;
    const initTy = this.checkExpr(initArg.value, scope, initExp, hintOnly);
    const accTy = expected !== null && !hintOnly ? expected : initTy;
    if (expected !== null && !hintOnly) {
      this.assertAssignable(initArg.value, initTy, expected, initArg.value.span);
    }

    // Check optional ghost invariant `invariant (i, acc) => Bool` in contract mode
    if (invArg !== null) {
      if (invArg.params.length !== 2) {
        throw new TautTypeError(
          "ArityMismatch",
          "`Array.fold` `invariant` expects 2 parameters `(index, accumulator)`",
          invArg.span,
        );
      }
      const invScope = this.makeScope([], scope);
      this.bindLocal(invScope, invArg.params[0]!.name, TY_INT, invArg.params[0]!.span);
      this.bindLocal(invScope, invArg.params[1]!.name, accTy, invArg.params[1]!.span);
      this.checkContractBool(invArg.body, invScope);
    }

    // Check `step: fn(acc, item) => acc`
    const stepExpected: Ty = {
      kind: "Fn",
      params: [accTy, elemTy],
      returnType: accTy,
      fails: [],
      uses: [],
    };
    const stepTy = this.checkExpr(stepArg.value, scope, stepExpected);
    if (stepTy.kind !== "Fn" || stepTy.params.length !== 2) {
      throw new TautTypeError("TypeMismatch", `\`Array.fold\` \`step:\` must be \`fn(${formatType(accTy)}, ${formatType(elemTy)}) -> ${formatType(accTy)}\``, stepArg.span);
    }
    // N1 / B1: ALWAYS verify callback against its final instantiated `Fn` type (obligations deduplicated by expr+role)!
    this.assertAssignable(stepArg.value, stepTy, stepExpected, stepArg.span);
    this.checkCallEffects(stepTy.fails, stepTy.uses, stepArg.span, false, false);
    // R1: Check items/init/step AND step's return regions against step's own sink regions (accumulator feedback)!
    this.assertNoInnerOuterRegionArgs([itemsTy, initTy, stepTy], span);
    this.assertNoInnerOuterRegionArgs([stepTy, stepTy.returnType], span);

    // Blocker 5 + R1: Preserve captured regions from `items`, `init`, and `step`'s return type on the fold result!
    const itemRegions = new Set<number>();
    this.collectTyRegions(itemsTy, itemRegions);
    const mergedAcc = this.mergeRegionsIntoExpected(
      this.mergeRegionsIntoExpected(accTy, initTy),
      stepTy.returnType,
    );
    return itemRegions.size > 0 ? this.propagateRegionsIntoTy(mergedAcc, itemRegions) : mergedAcc;
  }

  private isNumericSummableTy(ty: Ty): boolean {
    return (
      ty.kind === "Int" ||
      ty.kind === "Int32" ||
      ty.kind === "BigInt" ||
      ty.kind === "Decimal53" ||
      ty.kind === "DecimalBig" ||
      ty.kind === "Domain"
    );
  }

  private checkArraySumByCall(
    args: readonly CallArg[],
    scope: LocalScope,
    expected: Ty | null,
    span: Span,
  ): Ty {
    if (!this.inContract) {
      throw new TautTypeError("ContractOnlyBuiltin", "`Array.sum_by` is a specification measure valid only inside contracts", span);
    }
    if (args.length !== 2 || args[0]!.kind !== "PositionalArg" || args[1]!.kind !== "PositionalArg") {
      throw new TautTypeError("ArityMismatch", "`Array.sum_by` expects 2 positional arguments `(items, fn(x) => ...)`", span);
    }
    const itemsTy = this.checkExpr(args[0]!.value, scope, null);
    if (itemsTy.kind !== "Array") {
      throw new TautTypeError("TypeMismatch", `\`Array.sum_by\` expects an Array, got \`${formatType(itemsTy)}\``, args[0]!.span);
    }
    const fnExpected: Ty = {
      kind: "Fn",
      params: [itemsTy.element],
      returnType: expected ?? this.freshInferVar("sum"),
      fails: [],
      uses: [],
    };
    const fnTy = this.checkExpr(args[1]!.value, scope, fnExpected);
    if (fnTy.kind !== "Fn" || fnTy.params.length !== 1) {
      throw new TautTypeError("TypeMismatch", "`Array.sum_by` second argument must be a 1-arg function", args[1]!.span);
    }
    // N1 / B1: ALWAYS verify callback parameter contravariantly against `itemsTy.element` (never skipping lambdas!)
    this.assertAssignable(args[1]!.value, itemsTy.element, fnTy.params[0]!, args[1]!.span, false, null, "param");
    this.checkCallEffects(fnTy.fails, fnTy.uses, args[1]!.span, false, false);
    if (!this.isNumericSummableTy(fnTy.returnType)) {
      throw new TautTypeError(
        "TypeMismatch",
        `\`Array.sum_by\` callback must return an integer, decimal, or numeric domain, got \`${formatType(fnTy.returnType)}\``,
        args[1]!.span,
      );
    }
    return fnTy.returnType;
  }

  private checkArrayPrefixSumByCall(
    args: readonly CallArg[],
    scope: LocalScope,
    expected: Ty | null,
    span: Span,
  ): Ty {
    if (!this.inContract) {
      throw new TautTypeError("ContractOnlyBuiltin", "`Array.prefix_sum_by` is a specification measure valid only inside contracts", span);
    }
    if (
      args.length !== 3 ||
      args[0]!.kind !== "PositionalArg" ||
      args[1]!.kind !== "PositionalArg" ||
      args[2]!.kind !== "PositionalArg"
    ) {
      throw new TautTypeError("ArityMismatch", "`Array.prefix_sum_by` expects 3 positional arguments `(items, n, fn(x) => ...)`", span);
    }
    const itemsTy = this.checkExpr(args[0]!.value, scope, null);
    if (itemsTy.kind !== "Array") {
      throw new TautTypeError("TypeMismatch", `\`Array.prefix_sum_by\` expects an Array, got \`${formatType(itemsTy)}\``, args[0]!.span);
    }
    const nTy = this.checkExpr(args[1]!.value, scope, TY_INT);
    this.assertAssignable(args[1]!.value, nTy, TY_INT, args[1]!.span);

    const fnExpected: Ty = {
      kind: "Fn",
      params: [itemsTy.element],
      returnType: expected ?? this.freshInferVar("sum"),
      fails: [],
      uses: [],
    };
    const fnTy = this.checkExpr(args[2]!.value, scope, fnExpected);
    if (fnTy.kind !== "Fn" || fnTy.params.length !== 1) {
      throw new TautTypeError("TypeMismatch", "`Array.prefix_sum_by` third argument must be a 1-arg function", args[2]!.span);
    }
    // N1 / B1: ALWAYS verify callback parameter contravariantly against `itemsTy.element` (never skipping lambdas!)
    this.assertAssignable(args[2]!.value, itemsTy.element, fnTy.params[0]!, args[2]!.span, false, null, "param");
    this.checkCallEffects(fnTy.fails, fnTy.uses, args[2]!.span, false, false);
    if (!this.isNumericSummableTy(fnTy.returnType)) {
      throw new TautTypeError(
        "TypeMismatch",
        `\`Array.prefix_sum_by\` callback must return an integer, decimal, or numeric domain, got \`${formatType(fnTy.returnType)}\``,
        args[2]!.span,
      );
    }
    return fnTy.returnType;
  }

  private checkNamedFnCall(
    sig: FnSig,
    args: readonly CallArg[],
    scope: LocalScope,
    expected: Ty | null,
    span: Span,
    propagatedWithQ: boolean,
    awaited = false,
    pipedFirst: { readonly expr: Expr; readonly ty: Ty } | null = null,
  ): Ty {
    if (sig.isContractOnly && !this.inContract) {
      throw new TautTypeError(
        "ContractOnlyBuiltin",
        `Specification/proof function '${sig.name}' can only be called inside contracts`,
        span,
      );
    }

    const totalArgs = args.length + (pipedFirst ? 1 : 0);
    if (totalArgs !== sig.params.length) {
      throw new TautTypeError(
        "ArityMismatch",
        `Function '${sig.name}' expects ${sig.params.length} argument(s), got ${totalArgs}`,
        span,
      );
    }

    // N1: Instantiate callee typeParams with FRESH inference variables (strictly separate from rigid TypeVars!)
    const hasGenerics = sig.typeParams.length > 0;
    const { paramToInfer, subst: tpSubst } = hasGenerics
      ? this.instantiateTypeParams(sig.typeParams)
      : { paramToInfer: new Map<string, Extract<Ty, { kind: "TypeVar" }>>(), subst: new Map<string, Ty>() };
    const inferBindings = new Map<string, Ty>();
    const instReturnType = hasGenerics ? substituteTy(sig.returnType, tpSubst) : sig.returnType;
    if (expected !== null && hasGenerics) {
      unifyGeneric(instReturnType, expected, inferBindings);
    }

    const pendingGenericChecks: {
      readonly expr: Expr;
      readonly actTy: Ty;
      readonly instParamTy: Ty;
      readonly span: Span;
    }[] = [];

    let paramIdx = 0;
    if (pipedFirst !== null) {
      const p0 = sig.params[0]!;
      const instP0 = hasGenerics ? substituteTy(p0.type, tpSubst) : p0.type;
      const expP0 = hasGenerics ? substituteTy(instP0, inferBindings) : instP0;
      if (hasGenerics) {
        unifyGeneric(instP0, pipedFirst.ty, inferBindings, undefined, true);
        pendingGenericChecks.push({ expr: pipedFirst.expr, actTy: pipedFirst.ty, instParamTy: instP0, span: pipedFirst.expr.span });
      } else {
        this.assertAssignable(pipedFirst.expr, pipedFirst.ty, instP0, pipedFirst.expr.span);
      }
      paramIdx = 1;
    }

    for (const arg of args) {
      const param = sig.params[paramIdx]!;
      paramIdx += 1;

      if (arg.kind === "FoldInvariantArg") {
        throw new TautTypeError("MisplacedFoldInvariant", "Inline `invariant` is only allowed in `Array.fold`", arg.span);
      }

      if (param.positional) {
        if (arg.kind === "NamedArg") {
          throw new TautTypeError(
            "ArgumentOrderOrLabelMismatch",
            `Parameter '${param.name}' of '${sig.name}' is positional (\`_\`) and must not be passed with label '${arg.label.name}:'`,
            arg.span,
          );
        }
      } else {
        if (arg.kind === "PositionalArg") {
          throw new TautTypeError(
            "MissingArgumentLabel",
            `Parameter '${param.name}' of '${sig.name}' requires named argument label \`${param.name}:\``,
            arg.span,
          );
        }
        if (arg.label.name !== param.name) {
          throw new TautTypeError(
            "ArgumentOrderOrLabelMismatch",
            `Expected named argument \`${param.name}:\` in declaration order, found \`${arg.label.name}:\``,
            arg.label.span,
            "Arguments must be passed in declaration order (SPEC §2.2.3).",
          );
        }
      }

      const instParamTy = hasGenerics ? substituteTy(param.type, tpSubst) : param.type;
      const expParamTy = hasGenerics ? substituteTy(instParamTy, inferBindings) : instParamTy;
      // S5: Pass unnarrowed hint (hintOnly = true) for generic calls so arg order never forces spurious narrowings!
      const argExpected = hasGenerics
        ? isInferVar(expParamTy)
          ? null
          : this.unnarrowedHint(expParamTy)
        : expParamTy;
      const actTy = this.checkExpr(arg.value, scope, argExpected, hasGenerics && argExpected !== null);
      if (hasGenerics) {
        // L1 / S5: Unify against `instParamTy` (NOT substituted `expParamTy`) so ALL arguments
        // hit the TypeVar join and symmetrically preserve `Domain.unnarrowed` regardless of order!
        unifyGeneric(instParamTy, actTy, inferBindings, undefined, true);
        pendingGenericChecks.push({ expr: arg.value, actTy, instParamTy, span: arg.value.span });
      } else {
        this.assertAssignable(arg.value, actTy, instParamTy, arg.value.span);
      }
    }

    if (hasGenerics) {
      // R5: Memoized transitive inference-var resolution so 22-level shared tuple DAGs finish in O(V+E)!
      const resolveMemo = new Map<Ty, Ty>();
      const resolveDeep = (t: Ty): Ty => {
        const hit = resolveMemo.get(t);
        if (hit !== undefined) return hit;
        let cur = substituteTy(t, inferBindings);
        for (let step = 0; step < 8; step++) {
          const next = substituteTy(cur, inferBindings);
          if (next === cur) break;
          cur = next;
        }
        resolveMemo.set(t, cur);
        return cur;
      };
      for (const chk of pendingGenericChecks) {
        this.assertAssignable(chk.expr, resolveDeep(chk.actTy), resolveDeep(chk.instParamTy), chk.span);
      }
    }

    // N3 / B5: Verify ALL polymorphic `where` trait bounds (`Eq`, `Ord`, `Hash`, `Debug`) at the call site!
    for (const [tv, traits] of sig.whereBounds) {
      const iv = paramToInfer.get(tv);
      const concrete = iv !== undefined ? inferBindings.get(iv.name) : undefined;
      if (concrete === undefined || containsInferVar(concrete)) {
        throw new TautTypeError(
          "TypeMismatch",
          `Cannot resolve type parameter '${tv}' for \`where ${tv}: ${traits.join(" + ")}\` in call to '${sig.name}'`,
          span,
        );
      }
      this.checkWhereTraits(concrete, traits, span);
    }

    this.checkCallEffects(sig.fails, sig.uses, span, propagatedWithQ, awaited);
    const rawRet = hasGenerics ? substituteTy(instReturnType, inferBindings) : instReturnType;
    // R2/S3: Conservatively propagate captured builder regions from arguments ONLY into returned
    // function/container types (`cnt(fn() => b.len) -> Int` stays region-free -> ALLOWED;
    // `id(fn() => b.push(9)) -> fn() -> ()` retains `{r}` -> REJECTED!).
    const argRegions = new Set<number>();
    if (pipedFirst !== null) this.collectTyRegions(pipedFirst.ty, argRegions);
    for (const chk of pendingGenericChecks) this.collectTyRegions(chk.actTy, argRegions);
    if (!hasGenerics || sig.fails.length > 0) {
      // Also check monomorphic call arguments (and non-generic params on failing generic calls)
      for (const a of args) {
        if (a.kind !== "FoldInvariantArg") {
          const aTy = this.exprTypes.get(a.value);
          if (aTy !== undefined) this.collectTyRegions(aTy, argRegions);
        }
      }
    }
    const perArg: Ty[] = pipedFirst !== null ? [pipedFirst.ty] : [];
    for (const a of args) {
      const t = a.kind !== "FoldInvariantArg" ? this.exprTypes.get(a.value) : undefined;
      if (t !== undefined) perArg.push(t);
    }
    this.assertNoInnerOuterRegionArgs(perArg, span);
    this.assertNoRegionEscapeViaFails(sig.fails, argRegions, span);
    return argRegions.size > 0 ? this.propagateRegionsIntoTy(rawRet, argRegions) : rawRet;
  }

  /** SPEC §3.3: Reject passing builder-region values to a call whose `fails` error can carry a `Fn`/`ArrayBuilder`. */
  private assertNoRegionEscapeViaFails(
    fails: readonly ErrorTy[],
    argRegions: ReadonlySet<number>,
    span: Span,
  ): void {
    if (argRegions.size === 0 || fails.length === 0) return;
    for (const errTy of fails) {
      if (this.errorCanCarryRegionPayload(errTy)) {
        throw new TautTypeError(
          "TypeMismatch",
          `Scoped \`ArrayBuilder\` or closure capturing it cannot be passed to a call whose \`fails\` error \`${errTy.name}\` can carry a function or builder payload`,
          span,
        );
      }
    }
  }

  private errorCanCarryRegionPayload(
    errTy: ErrorTy,
    visited = new Set<string>(),
    cycle = { hit: false },
  ): boolean {
    const key = errorKey(errTy);
    if (visited.has(key)) {
      cycle.hit = true;
      return false;
    }
    visited.add(key);
    const variants = this.getVariants(errTy);
    if (variants === null) return false;
    for (const v of variants) {
      if (v.shape.kind === "Tuple") {
        for (const t of v.shape.types) {
          if (this.tyCanCarryRegionPayload(t, visited, cycle)) return true;
        }
      } else if (v.shape.kind === "Record") {
        for (const t of v.shape.fields.values()) {
          if (this.tyCanCarryRegionPayload(t, visited, cycle)) return true;
        }
      }
    }
    return false;
  }

  private tyCanCarryRegionPayload(
    ty: Ty,
    visited: Set<string>,
    cycle = { hit: false },
  ): boolean {
    const cached = this.tyCanCarryPayloadMemo.get(ty);
    if (cached !== undefined) return cached;
    const prevCycle = cycle.hit;
    cycle.hit = false;
    let res = false;
    if (isArrayBuilderTy(ty)) {
      res = true;
    } else {
      switch (ty.kind) {
        case "Fn":
        case "TypeVar":
          res = true;
          break;
        case "Error":
          res = this.errorCanCarryRegionPayload(ty, visited, cycle);
          break;
        case "Array":
          res = this.tyCanCarryRegionPayload(ty.element, visited, cycle);
          break;
        case "Tuple":
          res = ty.elements.some((e) => this.tyCanCarryRegionPayload(e, visited, cycle));
          break;
        case "Record":
          for (const v of ty.fields.values()) {
            if (this.tyCanCarryRegionPayload(v, visited, cycle)) {
              res = true;
              break;
            }
          }
          break;
        case "Secret":
          res = this.tyCanCarryRegionPayload(ty.inner, visited, cycle);
          break;
        case "Struct": {
          if (ty.args.some((a) => this.tyCanCarryRegionPayload(a, visited, cycle))) {
            res = true;
          } else {
            const sKey = `S:${ty.moduleName}.${ty.name}`;
            if (visited.has(sKey)) {
              cycle.hit = true;
            } else {
              visited.add(sKey);
              const fields = this.getStructFields(ty);
              if (fields !== null) {
                for (const ft of fields.values()) {
                  if (this.tyCanCarryRegionPayload(ft, visited, cycle)) {
                    res = true;
                    break;
                  }
                }
              }
            }
          }
          break;
        }
        case "Adt": {
          if (ty.args.some((a) => this.tyCanCarryRegionPayload(a, visited, cycle))) {
            res = true;
          } else {
            const aKey = `A:${ty.moduleName}.${ty.name}`;
            if (visited.has(aKey)) {
              cycle.hit = true;
            } else {
              visited.add(aKey);
              const variants = this.getVariants(ty);
              if (variants !== null) {
                outer: for (const v of variants) {
                  if (v.shape.kind === "Tuple") {
                    for (const t of v.shape.types) {
                      if (this.tyCanCarryRegionPayload(t, visited, cycle)) {
                        res = true;
                        break outer;
                      }
                    }
                  } else if (v.shape.kind === "Record") {
                    for (const t of v.shape.fields.values()) {
                      if (this.tyCanCarryRegionPayload(t, visited, cycle)) {
                        res = true;
                        break outer;
                      }
                    }
                  }
                }
              }
            }
          }
          break;
        }
        case "Opaque": {
          if (ty.args.some((a) => this.tyCanCarryRegionPayload(a, visited, cycle))) {
            res = true;
          } else {
            const oKey = `O:${ty.moduleName}.${ty.name}`;
            if (visited.has(oKey)) {
              cycle.hit = true;
            } else {
              visited.add(oKey);
              // R2: Look through Opaque's underlying `baseType` (`opaque type H = fn() -> ()`)!
              const base = this.resolveOpaqueBase(ty);
              if (base !== null) res = this.tyCanCarryRegionPayload(base, visited, cycle);
            }
          }
          break;
        }
        default:
          res = false;
      }
    }
    const localCycle = cycle.hit;
    cycle.hit = prevCycle || localCycle;
    if (res || !localCycle) {
      this.tyCanCarryPayloadMemo.set(ty, res);
    }
    return res;
  }

  /** S3 / M3: Memoized propagation of captured builder regions into returned `Fn`/container/nominal types. */
  private propagateRegionsIntoTy(
    ty: Ty,
    regions: ReadonlySet<number>,
    memo: Map<Ty, Ty> = new Map(),
  ): Ty {
    if (regions.size === 0) return ty;
    const cached = memo.get(ty);
    if (cached !== undefined) return cached;
    let res: Ty = ty;
    switch (ty.kind) {
      case "Fn": {
        const merged = new Set<number>(ty.capturedRegions);
        for (const r of regions) merged.add(r);
        res = { ...ty, capturedRegions: merged };
        break;
      }
      case "Tuple": {
        let changed = false;
        const elems = ty.elements.map((e) => {
          const ne = this.propagateRegionsIntoTy(e, regions, memo);
          if (ne !== e) changed = true;
          return ne;
        });
        res = changed ? { kind: "Tuple", elements: elems } : ty;
        break;
      }
      case "Array": {
        const el = this.propagateRegionsIntoTy(ty.element, regions, memo);
        res = el === ty.element ? ty : { kind: "Array", element: el };
        break;
      }
      case "Record": {
        let changed = false;
        const fields = new Map<string, Ty>();
        for (const [k, v] of ty.fields) {
          const nv = this.propagateRegionsIntoTy(v, regions, memo);
          if (nv !== v) changed = true;
          fields.set(k, nv);
        }
        res = changed ? { kind: "Record", fields } : ty;
        break;
      }
      case "Struct":
      case "Adt":
      case "Opaque": {
        let changed = false;
        const args = ty.args.map((a) => {
          const na = this.propagateRegionsIntoTy(a, regions, memo);
          if (na !== a) changed = true;
          return na;
        });
        const base: Ty = changed ? { ...ty, args } : ty;
        res = this.attachNominalRegions(base, regions);
        break;
      }
      case "Error":
        res = this.attachNominalRegions(ty, regions);
        break;
      default:
        res = ty;
        break;
    }
    memo.set(ty, res);
    return res;
  }

  private checkCallEffects(
    fails: readonly ErrorTy[],
    uses: readonly string[],
    span: Span,
    propagatedWithQ: boolean,
    awaited = false,
  ): void {
    if (this.inContract) {
      if (fails.length > 0 || uses.length > 0) {
        throw new TautTypeError(
          "ImpureContractExpr",
          "Contracts must be pure (`uses {}`) and infallible (`fails {}`)",
          span,
        );
      }
      return;
    }

    if (fails.length > 0) {
      if (this.activeTryErrors !== null) {
        if (propagatedWithQ) this.propagatedFailsSeen = true;
        // Inside `try expr catch { ... }`: record caught errors
        for (const e of fails) this.activeTryErrors.push(e);
      } else if (!propagatedWithQ) {
        throw new TautTypeError(
          "UnhandledFailure",
          `Call may fail with \`${fails.map((e) => e.name).join(" | ")}\`; handle with \`?\` or \`try ... catch\``,
          span,
        );
      } else if (this.currentFn === null) {
        throw new TautTypeError(
          "UnhandledFailure",
          `Cannot propagate failure \`${fails.map((e) => e.name).join(" | ")}\` outside a function declaring \`fails\``,
          span,
        );
      } else {
        this.propagatedFailsSeen = true;
        for (const e of fails) {
          if (!this.currentFn.failsKeys.has(errorKey(e))) {
            throw new TautTypeError(
              "UnhandledFailure",
              `Propagated failure \`${e.name}\` is not declared in the enclosing function's \`fails\` clause`,
              span,
            );
          }
        }
      }
    }

    if (uses.length > 0) {
      if (this.currentFn === null) {
        throw new TautTypeError(
          "MissingCapability",
          `Top-level initializer cannot invoke capability-requiring function (requires \`uses { ${uses.join(", ")} }\`)`,
          span,
        );
      }
      for (const cap of uses) {
        if (!this.currentFn.uses.has(cap)) {
          throw new TautTypeError(
            "MissingCapability",
            `Call requires capability \`${cap}\`, which is missing from the enclosing function's \`uses\` clause`,
            span,
          );
        }
      }
      if (uses.includes("Async")) {
        if (!awaited) {
          throw new TautTypeError(
            "UnhandledAsync",
            "Call to `Async` function must be awaited with `.await`",
            span,
          );
        }
        this.awaitedAsyncSeen = true;
      }
    }
  }

  private tryCheckSpecialQualifiedCall(
    callee: Expr,
    args: readonly CallArg[],
    scope: LocalScope,
    expected: Ty | null,
    span: Span,
  ): Ty | null {
    if (callee.kind !== "FieldExpr" || callee.target.kind !== "PathExpr") return null;
    const segs = callee.target.path.segments.map((s) => s.name);
    const member = callee.field.name;

    const domDef = this.resolveDomainDefPath(segs, callee.target.span);
    if (domDef !== null) {
      this.assertNoFoldInvariantArgs(args);
      return this.checkDomainConversionCall(domDef, member, args, scope, span);
    }

    const modIface = this.lookupModuleOrBuiltin(segs, callee.target.span);
    if (modIface !== null) {
      if (modIface.moduleName === "Core.Decimal") {
        this.assertNoFoldInvariantArgs(args);
        return this.checkDecimalBuiltinCall(member, args, scope, span);
      }
      if (modIface.moduleName === "Core.Array") {
        if (member === "fold") {
          return this.checkArrayFoldCall(args, scope, expected, span);
        }
        if (member === "sum_by") {
          this.assertNoFoldInvariantArgs(args);
          return this.checkArraySumByCall(args, scope, expected, span);
        }
        if (member === "prefix_sum_by") {
          this.assertNoFoldInvariantArgs(args);
          return this.checkArrayPrefixSumByCall(args, scope, expected, span);
        }
        if (member === "build") {
          this.assertNoFoldInvariantArgs(args);
          return this.checkArrayBuildCall(args, scope, expected, span);
        }
      }
      if (modIface.moduleName === "Core.ArrayBuilder") {
        this.assertNoFoldInvariantArgs(args);
        return this.checkArrayBuilderBuiltinCall(member, args, scope, span);
      }
    }
    return null;
  }

  private checkPipeExpr(
    expr: PipeExpr,
    scope: LocalScope,
    expected: Ty | null,
    propagatedWithQ = false,
    awaited = false,
  ): Ty {
    // Support `1 |> r()?` and `1 |> async_r().await?` (postfix `?`/`.await` bind tighter than `|>`)
    let rhs = expr.right;
    let localPropQ = propagatedWithQ;
    let localAwait = awaited;
    let unwrappedQ = false;
    let unwrappedAwait = false;

    while (rhs.kind === "TryPropagateExpr" || rhs.kind === "AwaitExpr") {
      if (rhs.kind === "TryPropagateExpr") {
        if (this.inContract) {
          throw new TautTypeError("ImpureContractExpr", "Postfix `?` is not allowed inside contracts", rhs.span);
        }
        localPropQ = true;
        unwrappedQ = true;
        rhs = rhs.target;
      } else {
        if (this.inContract) {
          throw new TautTypeError("ImpureContractExpr", "`.await` is not allowed inside contracts", rhs.span);
        }
        if (this.currentFn === null || !this.currentFn.uses.has("Async")) {
          throw new TautTypeError("MissingCapability", "`.await` requires `Async` in `uses`", rhs.span);
        }
        localAwait = true;
        unwrappedAwait = true;
        rhs = rhs.target;
      }
    }

    const savedProp = this.propagatedFailsSeen;
    const savedAwait = this.awaitedAsyncSeen;
    if (unwrappedQ) this.propagatedFailsSeen = false;
    if (unwrappedAwait) this.awaitedAsyncSeen = false;

    try {
      const ty = this.checkPipeTarget(expr.left, rhs, scope, expected, expr.span, localPropQ, localAwait);
      if (unwrappedQ && !this.propagatedFailsSeen) {
        throw new TautTypeError("TypeMismatch", "Postfix `?` applied to an infallible pipe target", expr.right.span);
      }
      if (unwrappedAwait && !this.awaitedAsyncSeen) {
        throw new TautTypeError("InvalidAwait", "`.await` applied to a non-async pipe target", expr.right.span);
      }
      return ty;
    } finally {
      if (unwrappedQ) this.propagatedFailsSeen = savedProp;
      if (unwrappedAwait) this.awaitedAsyncSeen = savedAwait;
    }
  }

  private checkPipeTarget(
    left: Expr,
    rhs: Expr,
    scope: LocalScope,
    expected: Ty | null,
    span: Span,
    propagatedWithQ: boolean,
    awaited: boolean,
  ): Ty {
    const firstArg: CallArg = { kind: "PositionalArg", value: left, span: left.span };

    // Handle special built-ins & Domain.from_* on pipe targets (`xs |> Array.fold(...)`, `a |> Decimal.mul(...)`, `raw |> Usd.from_decimal`)
    if (rhs.kind === "CallExpr") {
      const special = this.tryCheckSpecialQualifiedCall(
        rhs.callee,
        [firstArg, ...rhs.args],
        scope,
        expected,
        span,
      );
      if (special !== null) return special;
    } else {
      const special = this.tryCheckSpecialQualifiedCall(
        rhs,
        [firstArg],
        scope,
        expected,
        span,
      );
      if (special !== null) return special;
    }

    const lhsTy = this.checkExpr(left, scope, null);
    const piped = { expr: left, ty: lhsTy };

    // `x |> f(b: 2)` or `x |> Mod.f(b: 2)`
    if (rhs.kind === "CallExpr") {
      const call = rhs;
      const resolvedSig = this.resolveNamedCalleeSig(call.callee, scope);
      if (resolvedSig !== null) {
        return this.checkNamedFnCall(resolvedSig, call.args, scope, expected, span, propagatedWithQ, awaited, piped);
      }
      // First-class fn call
      const calleeTy = this.checkExpr(call.callee, scope, null);
      if (calleeTy.kind !== "Fn") {
        throw new TautTypeError("InvalidPipeTarget", `Pipe target is not callable: \`${formatType(calleeTy)}\``, call.callee.span);
      }
      const total = call.args.length + 1;
      if (total !== calleeTy.params.length) {
        throw new TautTypeError("ArityMismatch", `Pipe target expects ${calleeTy.params.length} argument(s), got ${total}`, span);
      }
      this.assertAssignable(left, lhsTy, calleeTy.params[0]!, left.span);
      for (let i = 0; i < call.args.length; i++) {
        const arg = call.args[i]!;
        if (arg.kind !== "PositionalArg") {
          throw new TautTypeError("ArgumentOrderOrLabelMismatch", "First-class function values erase parameter labels", arg.span);
        }
        const pTy = calleeTy.params[i + 1]!;
        const aTy = this.checkExpr(arg.value, scope, pTy);
        this.assertAssignable(arg.value, aTy, pTy, arg.span);
      }
      this.checkCallEffects(calleeTy.fails, calleeTy.uses, span, propagatedWithQ, awaited);
      return calleeTy.returnType;
    }

    // `x |> f` or `x |> Mod.f` (1-argument function)
    const directSig = this.resolveNamedCalleeSig(rhs, scope);
    if (directSig !== null) {
      return this.checkNamedFnCall(directSig, [], scope, expected, span, propagatedWithQ, awaited, piped);
    }

    const rhsTy = this.checkExpr(rhs, scope, null);
    if (rhsTy.kind === "Fn" && rhsTy.params.length === 1) {
      this.assertAssignable(left, lhsTy, rhsTy.params[0]!, left.span);
      this.checkCallEffects(rhsTy.fails, rhsTy.uses, span, propagatedWithQ, awaited);
      return rhsTy.returnType;
    }

    throw new TautTypeError("InvalidPipeTarget", "Right-hand side of `|>` must be a function or call", rhs.span);
  }

  private resolveNamedCalleeSig(callee: Expr, scope: LocalScope): FnSig | null {
    if (callee.kind === "VarExpr") {
      if (this.lookupLocal(scope, callee.name) !== null) return null;
      return this.fns.get(callee.name) ?? null;
    }
    if (callee.kind === "FieldExpr" && callee.target.kind === "PathExpr") {
      const segs = callee.target.path.segments.map((s) => s.name);
      const iface = this.lookupModuleOrBuiltin(segs, callee.target.span);
      if (iface === null) return null;
      const fn = iface.fns.get(callee.field.name);
      if (fn !== undefined && !fn.isPub) {
        throw new TautTypeError("PrivateSymbolAccess", `Function '${callee.field.name}' is private to '${iface.moduleName}'`, callee.field.span);
      }
      return fn ?? null;
    }
    return null;
  }

  // ==========================================================================
  // Control Flow, Blocks, Let, Match, Try, For & Lambdas
  // ==========================================================================

  private checkBlockExpr(expr: BlockExpr, parentScope: LocalScope, expected: Ty | null, hintOnly = false): Ty {
    const scope = this.makeScope([], parentScope);
    for (const stmt of expr.stmts) {
      if (stmt.kind === "LetStmt") {
        let annotTy: Ty | null = null;
        if (stmt.type !== null) {
          annotTy = this.resolveTypeExpr(stmt.type, this.currentTypeParams);
        }
        const valTy = this.checkExpr(stmt.value, scope, annotTy);
        let finalTy = annotTy ?? valTy;
        if (annotTy !== null) {
          this.assertAssignable(stmt.value, valTy, annotTy, stmt.value.span);
          // B3: Structurally preserve type-level `capturedRegions` across annotated `let`s!
          finalTy = this.mergeRegionsIntoExpected(annotTy, valTy);
        }
        // H2 support: record resolved `Ty` of every `LetStmt` on `CheckedModule.letTypes`.
        this.letTypes.set(stmt, finalTy);
        this.bindLetPattern(stmt.pattern, finalTy, scope);
      } else {
        this.checkExpr(stmt.expr, scope, null);
      }
    }
    if (expr.tail === null) {
      return TY_UNIT;
    }
    const tailTy = this.checkExpr(expr.tail, scope, expected, hintOnly);
    if (expected !== null && !hintOnly) {
      this.assertAssignable(expr.tail, tailTy, expected, expr.tail.span);
      // B3: Structurally preserve type-level `capturedRegions` when returning `expected` from a block!
      return this.mergeRegionsIntoExpected(expected, tailTy);
    }
    return tailTy;
  }

  private bindLetPattern(pat: Pattern, ty: Ty, scope: LocalScope): void {
    switch (pat.kind) {
      case "WildcardPat":
        return;
      case "VarPat":
        this.bindLocal(scope, pat.name.name, ty, pat.span);
        return;
      case "TuplePat": {
        if (ty.kind !== "Tuple" || ty.elements.length !== pat.elements.length) {
          throw new TautTypeError(
            "TypeMismatch",
            `Cannot destructure \`${formatType(ty)}\` with tuple pattern of length ${pat.elements.length}`,
            pat.span,
          );
        }
        for (let i = 0; i < pat.elements.length; i++) {
          this.bindLetPattern(pat.elements[i]!, ty.elements[i]!, scope);
        }
        return;
      }
      case "RecordPat": {
        if (ty.kind !== "Record") {
          throw new TautTypeError("TypeMismatch", `Cannot destructure \`${formatType(ty)}\` as record`, pat.span);
        }
        const seen = new Set<string>();
        for (const f of pat.fields) {
          if (seen.has(f.name.name)) {
            throw new TautTypeError("DuplicateField", `Duplicate field '${f.name.name}' in \`let\` record pattern`, f.span);
          }
          const ft = ty.fields.get(f.name.name);
          if (ft === undefined) {
            throw new TautTypeError("UnknownField", `Record has no field '${f.name.name}'`, f.name.span);
          }
          seen.add(f.name.name);
          this.bindLetPattern(f.pattern, ft, scope);
        }
        if (!pat.hasRest) {
          for (const reqField of ty.fields.keys()) {
            if (!seen.has(reqField)) {
              throw new TautTypeError(
                "MissingField",
                `Missing field '${reqField}' in \`let\` record destructuring (add '${reqField}' or end with \`..\`)`,
                pat.span,
              );
            }
          }
        }
        return;
      }
      case "ConstructorPat": {
        if (ty.kind === "Struct" && pat.payload?.kind === "Record") {
          const segs = pat.path.segments.map((s) => s.name);
          const patName = segs[segs.length - 1]!;
          if (patName !== ty.name) {
            throw new TautTypeError(
              "TypeMismatch",
              `Struct destructuring pattern '${segs.join(".")}' does not match value of struct \`${ty.name}\``,
              pat.path.span,
            );
          }
          if (segs.length >= 2) {
            const modIface = this.lookupModulePrefix(segs.slice(0, -1), pat.path.span);
            if (modIface === null || modIface.moduleName !== ty.moduleName) {
              throw new TautTypeError(
                "TypeMismatch",
                `Struct destructuring pattern '${segs.join(".")}' does not match struct \`${ty.moduleName}.${ty.name}\``,
                pat.path.span,
              );
            }
          }
          const structFields = this.getStructFields(ty);
          if (structFields === null) {
            throw new TautTypeError("UnknownType", `Unknown struct '${ty.name}'`, pat.span);
          }
          const nomRegions = this.nominalCapturedRegions.get(ty);
          const seen = new Set<string>();
          for (const f of pat.payload.fields) {
            if (seen.has(f.name.name)) {
              throw new TautTypeError("DuplicateField", `Duplicate field '${f.name.name}' in \`let\` struct pattern`, f.span);
            }
            const ft = structFields.get(f.name.name);
            if (ft === undefined) {
              throw new TautTypeError("UnknownField", `Struct \`${ty.name}\` has no field '${f.name.name}'`, f.name.span);
            }
            seen.add(f.name.name);
            // B3: Propagate nominal captured regions onto destructured struct fields (`let H { g } = h`).
            const propFt = nomRegions !== undefined && nomRegions.size > 0
              ? this.propagateRegionsIntoTy(ft, nomRegions)
              : ft;
            this.bindLetPattern(f.pattern, propFt, scope);
          }
          if (!pat.payload.hasRest) {
            for (const reqField of structFields.keys()) {
              if (!seen.has(reqField)) {
                throw new TautTypeError(
                  "MissingField",
                  `Missing field '${reqField}' in \`let ${ty.name} { ... }\` destructuring (add '${reqField}' or end with \`..\`)`,
                  pat.span,
                );
              }
            }
          }
          return;
        }
        throw new TautTypeError(
          "TypeMismatch",
          "Refutable constructor patterns cannot be used in `let`; use `match` instead",
          pat.span,
        );
      }
      default:
        throw new TautTypeError(
          "TypeMismatch",
          "Refutable pattern cannot be used in `let`; use `match` instead",
          pat.span,
        );
    }
  }

  private checkFailExpr(expr: Extract<Expr, { kind: "FailExpr" }>, scope: LocalScope): Ty {
    if (this.inContract) {
      throw new TautTypeError("ImpureContractExpr", "`fail` is not allowed inside contracts (use `Fail(...)`)", expr.span);
    }
    const ambientErrors =
      this.activeTryErrors !== null
        ? null
        : this.currentFn !== null
          ? this.currentFn.fails
          : [];

    if (ambientErrors !== null && ambientErrors.length === 0) {
      throw new TautTypeError(
        "InvalidFailError",
        "`fail` used inside a function with no declared `fails` clause",
        expr.span,
      );
    }

    const expectedErr = ambientErrors !== null ? normalizeErrorSet(ambientErrors) : null;
    const errTy = this.checkExpr(expr.error, scope, expectedErr);
    if (errTy.kind !== "Error") {
      throw new TautTypeError(
        "InvalidFailError",
        `\`fail\` operand must be a nominal \`error\` type, got \`${formatType(errTy)}\``,
        expr.error.span,
      );
    }
    // SPEC §3.3: Scoped ArrayBuilder or closure capturing it cannot escape via `fail` error payload.
    const errRegions = new Set<number>();
    this.collectTyRegions(errTy, errRegions);
    if (errRegions.size > 0) {
      throw new TautTypeError(
        "TypeMismatch",
        "Scoped `ArrayBuilder` or closure capturing it cannot escape via `fail` error payload",
        expr.error.span,
      );
    }
    if (this.activeTryErrors !== null) {
      this.activeTryErrors.push(errTy);
    } else if (this.currentFn !== null && !this.currentFn.failsKeys.has(errorKey(errTy))) {
      throw new TautTypeError(
        "InvalidFailError",
        `Error \`${errTy.name}\` is not declared in the enclosing function's \`fails\` clause`,
        expr.error.span,
      );
    }
    return TY_NEVER;
  }

  private checkIfExpr(expr: IfExpr, scope: LocalScope, expected: Ty | null, hintOnly = false): Ty {
    const condTy = this.checkExpr(expr.condition, scope, TY_BOOL);
    this.assertAssignable(expr.condition, condTy, TY_BOOL, expr.condition.span);

    if (expr.elseBranch === null) {
      // Guard-form `if cond { ... }` without `else`
      this.checkExpr(expr.thenBranch, scope, null);
      return TY_UNIT;
    }

    if (expected !== null && !hintOnly) {
      const thenTy = this.checkExpr(expr.thenBranch, scope, expected, false);
      const elseTy = this.checkExpr(expr.elseBranch, scope, expected, false);
      this.assertAssignable(expr.thenBranch, thenTy, expected, expr.thenBranch.span);
      this.assertAssignable(expr.elseBranch, elseTy, expected, expr.elseBranch.span);
      // B3: Structurally merge captured regions from BOTH branches into `expected`!
      return this.mergeRegionsIntoExpected(this.mergeRegionsIntoExpected(expected, thenTy), elseTy);
    }

    // N4 / B6: Unannotated or hint-only `if`: pass non-binding unnarrowed hints (`hintOnly = true`)
    // so branch order NEVER forces spurious narrowings or asymmetric opaque coercions!
    const initHint = expected !== null ? this.unnarrowedHint(expected) : null;
    const thenTy = this.checkExpr(expr.thenBranch, scope, initHint, true);
    const elseHint = thenTy.kind === "Never" ? initHint : this.unnarrowedHint(thenTy);
    const elseTy = this.checkExpr(expr.elseBranch, scope, elseHint, true);
    return this.joinBranchTypes(thenTy, elseTy, expr.span);
  }

  private joinBranchTypes(
    a: Ty,
    b: Ty,
    span: Span,
    memo: WeakMap<Ty, WeakMap<Ty, Ty>> = new WeakMap(),
  ): Ty {
    if (a === b) return a;
    if (a.kind === "Never") return b;
    if (b.kind === "Never") return a;
    if (isInferVar(a)) return b;
    if (isInferVar(b)) return a;
    // R5: Memoize `(a, b)` pairs so 22-level shared tuple DAGs join in O(V+E)!
    let mb = memo.get(a);
    if (mb !== undefined) {
      const cached = mb.get(b);
      if (cached !== undefined) return cached;
    } else {
      mb = new WeakMap();
      memo.set(a, mb);
    }
    if (a.kind === "Domain" && b.kind === "Domain" && a.moduleName === b.moduleName && a.name === b.name) {
      const unnarrowed = a.unnarrowed || b.unnarrowed;
      const res = a.unnarrowed === unnarrowed ? a : { ...a, unnarrowed };
      mb.set(b, res);
      return res;
    }
    if (a.kind === "Array" && b.kind === "Array") {
      const el = this.joinBranchTypes(a.element, b.element, span, memo);
      const res = el === a.element ? a : { kind: "Array" as const, element: el };
      mb.set(b, res);
      return res;
    }
    if (a.kind === "Tuple" && b.kind === "Tuple" && a.elements.length === b.elements.length) {
      let changed = false;
      const elems = a.elements.map((ta, i) => {
        const j = this.joinBranchTypes(ta, b.elements[i]!, span, memo);
        if (j !== ta) changed = true;
        return j;
      });
      const res = changed ? { kind: "Tuple" as const, elements: elems } : a;
      mb.set(b, res);
      return res;
    }
    if (a.kind === "Record" && b.kind === "Record" && a.fields.size === b.fields.size) {
      let allPresent = true;
      let changed = false;
      const fields = new Map<string, Ty>();
      for (const [k, va] of a.fields) {
        const vb = b.fields.get(k);
        if (vb === undefined) {
          allPresent = false;
          break;
        }
        const j = this.joinBranchTypes(va, vb, span, memo);
        if (j !== va) changed = true;
        fields.set(k, j);
      }
      if (allPresent) {
        const res = changed ? { kind: "Record" as const, fields } : a;
        mb.set(b, res);
        return res;
      }
    }
    // N2: Variance-sound nominal ADT & Struct branch joins (only covariant args join covariantly;
    // non-covariant args require strict equality unless one side is an uninstantiated inference var!)
    if (
      (a.kind === "Adt" || a.kind === "Struct") &&
      a.kind === b.kind &&
      a.moduleName === b.moduleName &&
      a.name === b.name &&
      a.args.length === b.args.length
    ) {
      const { variances } = this.getNominalVariance(a.kind, a.moduleName, a.name, a.args.length);
      let changed = false;
      const args = a.args.map((ta, i) => {
        const tb = b.args[i]!;
        if (ta === tb) return ta;
        if (isInferVar(ta)) {
          changed = true;
          return tb;
        }
        if (isInferVar(tb)) return ta;
        if (variances[i] === "Covariant") {
          const j = this.joinBranchTypes(ta, tb, span, memo);
          if (j !== ta) changed = true;
          return j;
        }
        if (typeEqualsStrict(ta, tb)) return ta;
        throw new TautTypeError(
          "TypeMismatch",
          `Branch types disagree on non-covariant type parameter #${i + 1} of \`${a.name}\`: \`${formatType(a)}\` vs \`${formatType(b)}\``,
          span,
        );
      });
      const nom = new Set<number>([
        ...(this.nominalCapturedRegions.get(a) ?? []),
        ...(this.nominalCapturedRegions.get(b) ?? []),
      ]);
      const res = this.attachNominalRegions(changed ? { ...a, args } : a, nom);
      mb.set(b, res);
      return res;
    }
    if (typeEqualsStrict(a, b)) {
      // S3: Merge `capturedRegions` AND recursively join `returnType` when joining identical `Fn` branch types!
      if (a.kind === "Fn" && b.kind === "Fn") {
        const joinedRet = this.joinBranchTypes(a.returnType, b.returnType, span, memo);
        if ((a.capturedRegions?.size ?? 0) > 0 || (b.capturedRegions?.size ?? 0) > 0 || joinedRet !== a.returnType) {
          const merged = new Set<number>(a.capturedRegions);
          if (b.capturedRegions !== undefined) {
            for (const r of b.capturedRegions) merged.add(r);
          }
          const res: Ty = {
            ...a,
            returnType: joinedRet,
            ...(merged.size > 0 ? { capturedRegions: merged } : {}),
          };
          mb.set(b, res);
          return res;
        }
      }
      if (isArrayBuilderTy(a) && isArrayBuilderTy(b)) {
        const res = this.unionBuilderRegions(a, b, true);
        mb.set(b, res);
        return res;
      }
      // Blocker 3: Merge `nominalCapturedRegions` on equal Opaque/Error/Struct/Adt branch types too!
      if (a.kind === "Struct" || a.kind === "Adt" || a.kind === "Opaque" || a.kind === "Error") {
        const nomA = this.nominalCapturedRegions.get(a);
        const nomB = this.nominalCapturedRegions.get(b);
        if ((nomA?.size ?? 0) > 0 || (nomB?.size ?? 0) > 0) {
          const merged = new Set<number>([...(nomA ?? []), ...(nomB ?? [])]);
          const res = this.attachNominalRegions(a, merged);
          mb.set(b, res);
          return res;
        }
      }
      mb.set(b, a);
      return a;
    }
    throw new TautTypeError(
      "TypeMismatch",
      `Branch types disagree: \`${formatType(a)}\` vs \`${formatType(b)}\``,
      span,
    );
  }

  private checkMatchExpr(expr: MatchExpr, scope: LocalScope, expected: Ty | null, hintOnly = false): Ty {
    const scrutTy = this.checkExpr(expr.scrutinee, scope, null);
    const compiled = compileMatch(scrutTy, expr.arms, expr.span, this, this.inContract);
    this.compiledMatches.set(expr, compiled);

    // B3: Propagate nominal captured regions from the scrutinee onto pattern-bound variables.
    const scrutNomRegions = new Set<number>();
    this.collectNominalCapturedRegions(scrutTy, scrutNomRegions);

    const required = expected !== null && !hintOnly;
    const baseHint = expected !== null ? this.unnarrowedHint(expected) : null;
    let resultTy: Ty | null = required ? expected : null;
    for (let i = 0; i < expr.arms.length; i++) {
      const arm = expr.arms[i]!;
      const armScope = this.makeScope([], scope);
      for (const [name, bTy] of compiled.armBindings[i]!.bindings) {
        const boundTy = scrutNomRegions.size > 0 ? this.propagateRegionsIntoTy(bTy, scrutNomRegions) : bTy;
        this.bindLocal(armScope, name, boundTy, arm.pattern.span);
      }
      const armExpected = required ? expected : resultTy !== null ? this.unnarrowedHint(resultTy) : baseHint;
      const armTy = this.checkExpr(arm.body, armScope, armExpected, !required);
      if (required) {
        this.assertAssignable(arm.body, armTy, expected!, arm.body.span);
        // B3: Merge captured regions from every match arm into `resultTy`!
        resultTy = this.mergeRegionsIntoExpected(resultTy!, armTy);
      } else if (resultTy === null) {
        if (armTy.kind !== "Never") resultTy = armTy;
      } else {
        resultTy = this.joinBranchTypes(resultTy, armTy, arm.body.span);
      }
    }
    return resultTy ?? TY_NEVER;
  }

  private checkTryExpr(expr: TryExpr, scope: LocalScope, expected: Ty | null, hintOnly = false): Ty {
    if (this.inContract) {
      throw new TautTypeError("ImpureContractExpr", "`try ... catch` is not allowed inside contracts", expr.span);
    }
    const required = expected !== null && !hintOnly;
    const baseHint = expected !== null ? this.unnarrowedHint(expected) : null;
    const caughtErrors: ErrorTy[] = [];
    const savedTry = this.activeTryErrors;
    this.activeTryErrors = caughtErrors;
    let bodyTy: Ty;
    try {
      bodyTy = this.checkExpr(expr.body, scope, required ? expected : baseHint, !required);
    } finally {
      this.activeTryErrors = savedTry;
    }

    const errTy = normalizeErrorSet(caughtErrors);
    const compiled = compileMatch(errTy, expr.arms, expr.span, this, false);
    this.compiledMatches.set(expr, compiled);

    const errNomRegions = new Set<number>();
    this.collectNominalCapturedRegions(errTy, errNomRegions);

    let resultTy: Ty | null = required ? expected : bodyTy.kind === "Never" ? null : bodyTy;
    if (required) {
      this.assertAssignable(expr.body, bodyTy, expected!, expr.body.span);
    }

    for (let i = 0; i < expr.arms.length; i++) {
      const arm = expr.arms[i]!;
      const armScope = this.makeScope([], scope);
      for (const [name, bTy] of compiled.armBindings[i]!.bindings) {
        const boundTy = errNomRegions.size > 0 ? this.propagateRegionsIntoTy(bTy, errNomRegions) : bTy;
        this.bindLocal(armScope, name, boundTy, arm.pattern.span);
      }
      const armExpected = required ? expected : resultTy !== null ? this.unnarrowedHint(resultTy) : baseHint;
      const armTy = this.checkExpr(arm.body, armScope, armExpected, !required);
      if (required) {
        this.assertAssignable(arm.body, armTy, expected!, arm.body.span);
        // B3: Merge captured regions from every match arm into `resultTy`!
        resultTy = this.mergeRegionsIntoExpected(resultTy!, armTy);
      } else if (resultTy === null) {
        if (armTy.kind !== "Never") resultTy = armTy;
      } else {
        resultTy = this.joinBranchTypes(resultTy, armTy, arm.body.span);
      }
    }

    return resultTy ?? TY_NEVER;
  }

  private checkForExpr(expr: ForExpr, scope: LocalScope): Ty {
    const iterTy = this.checkExpr(expr.iterable, scope, null);
    if (iterTy.kind !== "Array") {
      throw new TautTypeError(
        "TypeMismatch",
        `\`for\` loop expects an Array iterable, got \`${formatType(iterTy)}\``,
        expr.iterable.span,
      );
    }
    const loopScope = this.makeScope([], scope);
    this.bindLetPattern(expr.pattern, iterTy.element, loopScope);
    if (expr.key !== null) {
      this.checkExpr(expr.key, loopScope, null);
    }
    this.checkExpr(expr.body, loopScope, null);
    return TY_UNIT;
  }

  private checkLambdaExpr(expr: LambdaExpr, scope: LocalScope, expected: Ty | null): Ty {
    const expFn = expected?.kind === "Fn" ? expected : null;
    if (expFn !== null && expFn.params.length !== expr.params.length) {
      throw new TautTypeError(
        "ArityMismatch",
        `Lambda expects ${expFn.params.length} parameter(s) from context, got ${expr.params.length}`,
        expr.span,
      );
    }

    const lamScope = this.makeScope([], scope);
    const paramTypes: Ty[] = [];
    for (let i = 0; i < expr.params.length; i++) {
      const p = expr.params[i]!;
      let pTy: Ty;
      if (p.type !== null) {
        pTy = this.resolveTypeExpr(p.type, this.currentTypeParams);
        // N1 / B2: Lambda parameter annotations are CONTRAVARIANT: supplied `expFn.params[i]` must be assignable to `pTy`!
        // NEVER skip rigid TypeVars (`!containsInferVar` is true for rigid `a`, false only for inference vars)!
        if (expFn !== null && !containsInferVar(expFn.params[i]!)) {
          this.assertAssignable(expr, expFn.params[i]!, pTy, p.span, true, null, "param");
        }
      } else if (expFn !== null && !isInferVar(expFn.params[i]!)) {
        pTy = expFn.params[i]!;
      } else {
        throw new TautTypeError(
          "TypeMismatch",
          `Cannot infer type of lambda parameter '${p.name.name}' without annotation or expected function type`,
          p.span,
        );
      }
      paramTypes.push(pTy);
      this.bindLocal(lamScope, p.name.name, pTy, p.name.span);
    }

    let expRet: Ty | null = null;
    if (expr.returnType !== null) {
      expRet = this.resolveTypeExpr(expr.returnType, this.currentTypeParams);
    } else if (expFn !== null && !containsInferVar(expFn.returnType)) {
      expRet = expFn.returnType;
    }

    const lambdaFails = canonicalizeFails(expFn?.fails ?? []);
    const lambdaUses = canonicalizeUses(expFn?.uses ?? []);

    // Check lambda body in its own isolated failure/effect boundary (outer `try` does NOT catch deferred lambda calls)
    const savedTry = this.activeTryErrors;
    const savedFn = this.currentFn;
    this.activeTryErrors = null;
    this.currentFn = {
      returnType: expRet ?? TY_UNIT,
      fails: lambdaFails,
      failsKeys: new Set(lambdaFails.map(errorKey)),
      uses: new Set(lambdaUses),
    };
    let bodyTy: Ty;
    const capturedSet = new Set<number>();
    this.lambdaRegionStack.push(capturedSet);
    try {
      bodyTy = this.checkExpr(expr.body, lamScope, expRet);
    } finally {
      this.lambdaRegionStack.pop();
      this.activeTryErrors = savedTry;
      this.currentFn = savedFn;
    }
    // Propagate any captured outer `ArrayBuilder` regions (excluding regions owned by this lambda's own params).
    const ownRegions = new Set<number>();
    for (const pt of paramTypes) {
      for (const r of this.builderRegionIds.get(pt) ?? []) ownRegions.add(r);
    }
    const leaked = new Set<number>();
    for (const r of capturedSet) {
      if (!ownRegions.has(r)) leaked.add(r);
    }
    if (leaked.size > 0) {
      this.exprCapturedRegions.set(expr, leaked);
      const outer = this.lambdaRegionStack[this.lambdaRegionStack.length - 1];
      if (outer !== undefined) {
        for (const r of leaked) outer.add(r);
      }
    }
    if (expRet !== null) {
      this.assertAssignable(expr.body, bodyTy, expRet, expr.body.span, true, null, "return");
    }

    const retTy = expRet !== null ? this.mergeRegionsIntoExpected(expRet, bodyTy) : bodyTy;
    return {
      kind: "Fn",
      params: paramTypes,
      returnType: retTy,
      fails: lambdaFails,
      uses: lambdaUses,
      // R2/S3: Attach captured builder regions directly onto the `FnTy`!
      ...(leaked.size > 0 ? { capturedRegions: leaked } : {}),
    };
  }

  /** R4/S4: Per-nominal-definition fixed-point analysis for direct closed-sum containment. */
  getNominalClosedSumInfo(
    kind: "Struct" | "Adt" | "Opaque",
    moduleName: string,
    name: string,
    arity: number,
  ): NominalClosedSumInfo | null {
    const rootKey = `${kind}:${moduleName}.${name}`;
    const cached = this.closedSumCache.get(rootKey);
    if (cached !== undefined) return cached;
    if (kind !== "Struct") {
      const info: NominalClosedSumInfo = {
        hasClosedDirect: kind === "Adt" && !this.isOpenAdt(moduleName, name),
        closedParamIndices: new Set(),
      };
      this.closedSumCache.set(rootKey, info);
      return info;
    }

    interface Entry {
      readonly key: string;
      readonly typeParams: readonly string[];
      readonly fieldTypes: readonly Ty[];
      hasClosedDirect: boolean;
      readonly closedParamIndices: Set<number>;
    }

    const entries = new Map<string, Entry>();
    const enqueue = (mod: string, nm: string): void => {
      const k = `Struct:${mod}.${nm}`;
      if (entries.has(k) || this.closedSumCache.has(k)) return;
      const def = mod === this.moduleName ? this.structs.get(nm) : this.registry.get(mod)?.structs.get(nm);
      if (def === undefined) return;
      const fts = [...def.fields.values()];
      entries.set(k, {
        key: k,
        typeParams: def.typeParams,
        fieldTypes: fts,
        hasClosedDirect: false,
        closedParamIndices: new Set(),
      });
      const discover = (t: Ty): void => {
        if (t.kind === "Tuple") {
          for (const e of t.elements) discover(e);
        } else if (t.kind === "Record") {
          for (const v of t.fields.values()) discover(v);
        } else if (t.kind === "Struct") {
          enqueue(t.moduleName, t.name);
          for (const a of t.args) discover(a);
        }
      };
      for (const ft of fts) discover(ft);
    };

    enqueue(moduleName, name);

    const lookupCur = (mod: string, nm: string): NominalClosedSumInfo | null => {
      const k = `Struct:${mod}.${nm}`;
      const c = this.closedSumCache.get(k);
      if (c !== undefined) return c;
      const e = entries.get(k);
      return e !== undefined ? e : null;
    };

    const isClosedSum = (t: Ty): boolean => {
      if (t.kind === "Error" || t.kind === "ErrorSet" || t.kind === "RoundingMode") return true;
      if (t.kind === "Adt") return !t.isOpen;
      return false;
    };

    let changed = true;
    while (changed) {
      changed = false;
      for (const entry of entries.values()) {
        const paramIdx = new Map<string, number>();
        for (let i = 0; i < entry.typeParams.length; i++) {
          paramIdx.set(entry.typeParams[i]!, i);
        }
        const walk = (t: Ty): void => {
          if (isClosedSum(t)) {
            if (!entry.hasClosedDirect) {
              entry.hasClosedDirect = true;
              changed = true;
            }
            return;
          }
          if (t.kind === "TypeVar") {
            const idx = paramIdx.get(t.name);
            if (idx !== undefined && !entry.closedParamIndices.has(idx)) {
              entry.closedParamIndices.add(idx);
              changed = true;
            }
            return;
          }
          if (t.kind === "Tuple") {
            for (const e of t.elements) walk(e);
            return;
          }
          if (t.kind === "Record") {
            for (const v of t.fields.values()) walk(v);
            return;
          }
          if (t.kind === "Struct") {
            const target = lookupCur(t.moduleName, t.name);
            if (target === null) return;
            if (target.hasClosedDirect && !entry.hasClosedDirect) {
              entry.hasClosedDirect = true;
              changed = true;
            }
            for (const idx of target.closedParamIndices) {
              const arg = t.args[idx];
              if (arg !== undefined) walk(arg);
            }
          }
        };
        for (const ft of entry.fieldTypes) walk(ft);
      }
    }

    for (const entry of entries.values()) {
      this.closedSumCache.set(entry.key, {
        hasClosedDirect: entry.hasClosedDirect,
        closedParamIndices: entry.closedParamIndices,
      });
    }
    return this.closedSumCache.get(rootKey) ?? { hasClosedDirect: false, closedParamIndices: new Set<number>() };
  }

  private isOpenAdt(moduleName: string, name: string): boolean {
    const def = moduleName === this.moduleName ? this.adts.get(name) : this.registry.get(moduleName)?.adts.get(name);
    return def?.isOpen ?? false;
  }

  // ==========================================================================
  // PatternTypeLookup Implementation (for shared `patterns.ts` compiler)
  // ==========================================================================

  private lookupOpaqueDef(ty: OpaqueTy): OpaqueDef | null {
    if (ty.moduleName === this.moduleName) {
      return this.opaques.get(ty.name) ?? null;
    }
    return this.registry.get(ty.moduleName)?.opaques.get(ty.name) ?? null;
  }

  private resolveOpaqueBase(ty: OpaqueTy): Ty | null {
    const def = this.lookupOpaqueDef(ty);
    if (def === null || def.baseType === null) return null;
    if (def.typeParams.length === 0) return def.baseType;
    const subst = new Map<string, Ty>();
    for (let i = 0; i < def.typeParams.length; i++) {
      const arg = ty.args[i];
      if (arg !== undefined) subst.set(def.typeParams[i]!, arg);
    }
    return substituteTy(def.baseType, subst);
  }

  getStructFields(ty: StructTy): ReadonlyMap<string, Ty> | null {
    if (this.declsResolved) {
      const cached = this.structFieldsCache.get(ty);
      if (cached !== undefined) return cached;
    }
    const def =
      ty.moduleName === this.moduleName
        ? this.structs.get(ty.name)
        : this.registry.get(ty.moduleName)?.structs.get(ty.name);
    if (def === undefined) {
      if (this.declsResolved) this.structFieldsCache.set(ty, null);
      return null;
    }
    if (def.typeParams.length === 0) {
      if (this.declsResolved) this.structFieldsCache.set(ty, def.fields);
      return def.fields;
    }
    const subst = new Map<string, Ty>();
    for (let i = 0; i < def.typeParams.length; i++) {
      subst.set(def.typeParams[i]!, ty.args[i]!);
    }
    const out = new Map<string, Ty>();
    for (const [k, v] of def.fields) {
      out.set(k, substituteTy(v, subst));
    }
    if (this.declsResolved) this.structFieldsCache.set(ty, out);
    return out;
  }

  /**
   * P2: O(1) single-variant lookup for constructor expressions without instantiating all V variants.
   */
  private lookupSingleVariant(ty: Ty, variantName: string): ResolvedVariantInfo[] | null {
    if (ty.kind === "RoundingMode") {
      if (
        variantName === "HalfEven" ||
        variantName === "Floor" ||
        variantName === "Ceil" ||
        variantName === "Trunc"
      ) {
        return [{ ownerModule: "Core", ownerName: "RoundingMode", variantName, shape: { kind: "Nullary" } }];
      }
      return [];
    }

    if (ty.kind === "Adt") {
      if (ty.moduleName === "Core" && ty.name === "Outcome" && ty.args.length === 2) {
        if (variantName === "Ok") {
          return [{ ownerModule: "Core", ownerName: "Outcome", variantName: "Ok", shape: { kind: "Tuple", types: [ty.args[0]!] } }];
        }
        if (variantName === "Fail") {
          return [{ ownerModule: "Core", ownerName: "Outcome", variantName: "Fail", shape: { kind: "Tuple", types: [ty.args[1]!] } }];
        }
        return [];
      }
      const def = this.lookupAdtDef(ty.moduleName, ty.name);
      if (def === null) return null;
      const shape = def.variants.get(variantName);
      if (shape === undefined) return [];
      if (def.typeParams.length === 0) {
        return [{ ownerModule: def.moduleName, ownerName: def.name, variantName, shape }];
      }
      const subst = new Map<string, Ty>();
      for (let i = 0; i < def.typeParams.length; i++) {
        subst.set(def.typeParams[i]!, ty.args[i]!);
      }
      return [{ ownerModule: def.moduleName, ownerName: def.name, variantName, shape: this.substVariantShape(shape, subst) }];
    }

    if (ty.kind === "Error") {
      const def =
        ty.moduleName === this.moduleName
          ? this.errors.get(ty.name)
          : this.registry.get(ty.moduleName)?.errors.get(ty.name);
      if (def === undefined) return null;
      const shape = def.variants.get(variantName);
      if (shape === undefined) return [];
      return [{ ownerModule: def.moduleName, ownerName: def.name, variantName, shape }];
    }

    if (ty.kind === "ErrorSet") {
      const out: ResolvedVariantInfo[] = [];
      for (const e of ty.errors) {
        const m = this.lookupSingleVariant(e, variantName);
        if (m !== null && m.length > 0) out.push(...m);
      }
      return out;
    }

    return null;
  }

  getVariants(ty: Ty): readonly ResolvedVariantInfo[] | null {
    if (this.declsResolved) {
      const cached = this.variantsCache.get(ty);
      if (cached !== undefined) return cached;
    }

    let result: readonly ResolvedVariantInfo[] | null = null;
    if (ty.kind === "RoundingMode") {
      result = [
        { ownerModule: "Core", ownerName: "RoundingMode", variantName: "HalfEven", shape: { kind: "Nullary" } },
        { ownerModule: "Core", ownerName: "RoundingMode", variantName: "Floor", shape: { kind: "Nullary" } },
        { ownerModule: "Core", ownerName: "RoundingMode", variantName: "Ceil", shape: { kind: "Nullary" } },
        { ownerModule: "Core", ownerName: "RoundingMode", variantName: "Trunc", shape: { kind: "Nullary" } },
      ];
    } else if (ty.kind === "Adt") {
      // Built-in `Outcome(ok, err)`
      if (ty.moduleName === "Core" && ty.name === "Outcome" && ty.args.length === 2) {
        result = [
          { ownerModule: "Core", ownerName: "Outcome", variantName: "Ok", shape: { kind: "Tuple", types: [ty.args[0]!] } },
          { ownerModule: "Core", ownerName: "Outcome", variantName: "Fail", shape: { kind: "Tuple", types: [ty.args[1]!] } },
        ];
      } else {
        const def =
          ty.moduleName === this.moduleName
            ? this.adts.get(ty.name)
            : this.registry.get(ty.moduleName)?.adts.get(ty.name);
        if (def !== undefined) {
          const subst = new Map<string, Ty>();
          for (let i = 0; i < def.typeParams.length; i++) {
            subst.set(def.typeParams[i]!, ty.args[i]!);
          }
          const out: ResolvedVariantInfo[] = [];
          for (const [vName, shape] of def.variants) {
            out.push({
              ownerModule: def.moduleName,
              ownerName: def.name,
              variantName: vName,
              shape: this.substVariantShape(shape, subst),
            });
          }
          result = out;
        }
      }
    } else if (ty.kind === "Error") {
      const def =
        ty.moduleName === this.moduleName
          ? this.errors.get(ty.name)
          : this.registry.get(ty.moduleName)?.errors.get(ty.name);
      if (def !== undefined) {
        result = [...def.variants.entries()].map(([variantName, shape]) => ({
          ownerModule: def.moduleName,
          ownerName: def.name,
          variantName,
          shape,
        }));
      }
    } else if (ty.kind === "ErrorSet") {
      const out: ResolvedVariantInfo[] = [];
      for (const e of ty.errors) {
        const vs = this.getVariants(e);
        if (vs !== null) out.push(...vs);
      }
      result = out;
    }

    if (this.declsResolved) this.variantsCache.set(ty, result);
    return result;
  }

  private substVariantShape(shape: VariantShape, subst: ReadonlyMap<string, Ty>): VariantShape {
    if (subst.size === 0 || shape.kind === "Nullary") return shape;
    if (shape.kind === "Tuple") {
      return { kind: "Tuple", types: shape.types.map((t) => substituteTy(t, subst)) };
    }
    const fields = new Map<string, Ty>();
    for (const [k, v] of shape.fields) {
      fields.set(k, substituteTy(v, subst));
    }
    return { kind: "Record", fields };
  }

  resolveModulePrefix(segments: readonly string[], span: Span): string | null {
    return this.lookupModulePrefix(segments, span)?.moduleName ?? null;
  }

  formatType(ty: Ty): string {
    return formatType(ty);
  }
}

// ============================================================================
// Public Entrypoints
// ============================================================================

export function createStdlibRegistry(): Map<string, ModuleInterface> {
  return createCoreStdlibRegistry();
}

export function typecheckModule(
  mod: Module,
  extraModules: ReadonlyMap<string, ModuleInterface> = new Map(),
): CheckedModule {
  const registry = createCoreStdlibRegistry();
  for (const [k, v] of extraModules) {
    registry.set(k, v);
  }
  return new ModuleTypechecker(mod, registry).check();
}

/**
 * Typechecks a multi-module Taut program in topological dependency order,
 * rejecting import cycles (`ImportCycle`) and fail-closed `realm` DAG violations (`RealmImportViolation`).
 */
export function typecheckProgram(modules: readonly Module[]): CheckedProgram {
  const byName = new Map<string, Module>();
  for (const m of modules) {
    const name = m.header.name.segments.map((s) => s.name).join(".");
    if (byName.has(name)) {
      throw new TautTypeError("DuplicateDecl", `Duplicate module '${name}'`, m.header.name.span);
    }
    byName.set(name, m);
  }

  // Topological sort with cycle detection (DFS 3-color)
  const state = new Map<string, "visiting" | "visited">();
  const order: string[] = [];

  const visit = (name: string, span: Span): void => {
    const st = state.get(name);
    if (st === "visited") return;
    if (st === "visiting") {
      throw new TautTypeError("ImportCycle", `Cyclic module import involving '${name}'`, span);
    }
    const mod = byName.get(name);
    if (mod === undefined) return; // stdlib or checked later as UnknownModule
    state.set(name, "visiting");
    for (const imp of mod.imports) {
      const targetName = imp.path.segments.map((s) => s.name).join(".");
      visit(targetName, imp.span);
    }
    state.set(name, "visited");
    order.push(name);
  };

  for (const [name, mod] of byName) {
    visit(name, mod.header.name.span);
  }

  const registry = createCoreStdlibRegistry();
  const checkedModules = new Map<string, CheckedModule>();

  for (const name of order) {
    const mod = byName.get(name)!;
    const checked = new ModuleTypechecker(mod, registry).check();
    checkedModules.set(name, checked);
    registry.set(name, checked.iface);
  }

  return { modules: checkedModules, order };
}
