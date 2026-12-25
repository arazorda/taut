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
  readonly path?: string;
  readonly span: Span;
}

export interface OpaqueObligation {
  readonly expr: Expr;
  readonly targetOpaque: OpaqueTy;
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

function collectTypeVars(ty: Ty, out: Set<string>): void {
  switch (ty.kind) {
    case "TypeVar":
      out.add(ty.name);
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

function unifyGeneric(pattern: Ty, actual: Ty, subst: Map<string, Ty>): boolean {
  if (pattern.kind === "TypeVar") {
    const existing = subst.get(pattern.name);
    if (existing === undefined) {
      subst.set(pattern.name, actual);
      return true;
    }
    return typeEqualsStrict(existing, actual);
  }
  if (actual.kind === "Never") return true;
  if (pattern.kind !== actual.kind) return false;
  switch (pattern.kind) {
    case "Array":
      return unifyGeneric(pattern.element, (actual as typeof pattern).element, subst);
    case "Tuple": {
      const at = actual as typeof pattern;
      return (
        pattern.elements.length === at.elements.length &&
        pattern.elements.every((e, i) => unifyGeneric(e, at.elements[i]!, subst))
      );
    }
    case "Adt":
    case "Struct":
    case "Opaque": {
      const aa = actual as typeof pattern;
      return (
        pattern.moduleName === aa.moduleName &&
        pattern.name === aa.name &&
        pattern.args.length === aa.args.length &&
        pattern.args.every((a, i) => unifyGeneric(a, aa.args[i]!, subst))
      );
    }
    case "Fn": {
      const af = actual as typeof pattern;
      return (
        pattern.params.length === af.params.length &&
        pattern.params.every((p, i) => unifyGeneric(p, af.params[i]!, subst)) &&
        unifyGeneric(pattern.returnType, af.returnType, subst)
      );
    }
    case "Secret":
      return unifyGeneric(pattern.inner, (actual as typeof pattern).inner, subst);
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
  "Secret",
  "Outcome",
]);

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

  private inContract = false;
  private currentFn: FnContext | null = null;
  private currentWhereBounds: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  private activeTryErrors: ErrorTy[] | null = null;
  private propagatedFailsSeen = false;
  private awaitedAsyncSeen = false;

  constructor(mod: Module, registry: ReadonlyMap<string, ModuleInterface>) {
    this.mod = mod;
    this.moduleName = mod.header.name.segments.map((s) => s.name).join(".");
    this.registry = registry;
  }

  check(): CheckedModule {
    this.resolveImports();
    this.collectDeclarations();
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
    // M5: Reject cyclic non-function top-level `let` definitions (SPEC §3.1) and sort in dep order
    const topLets = new Map<string, LetDecl>();
    for (const decl of this.mod.decls) {
      if (decl.kind === "LetDecl") topLets.set(decl.name.name, decl);
    }
    const letOrder = this.sortTopLevelLets(topLets);

    for (const decl of this.mod.decls) {
      if (decl.kind === "DomainDecl") {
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

    // Check top-level `let` values in dependency order before checking function bodies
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

    for (const decl of this.mod.decls) {
      if (decl.kind === "FnDecl") {
        this.checkFnDecl(decl);
      }
    }
  }

  private sortTopLevelLets(topLets: ReadonlyMap<string, LetDecl>): string[] {
    const state = new Map<string, "visiting" | "visited">();
    const order: string[] = [];

    const collectDirectLetRefs = (expr: Expr, out: Set<string>): void => {
      switch (expr.kind) {
        case "VarExpr":
          if (topLets.has(expr.name)) out.add(expr.name);
          return;
        case "LambdaExpr":
          // Lambdas defer evaluation; only non-function value cycles are rejected
          return;
        case "ParenExpr":
          collectDirectLetRefs(expr.inner, out);
          return;
        case "UnaryExpr":
          collectDirectLetRefs(expr.operand, out);
          return;
        case "BinaryExpr":
        case "PipeExpr":
          collectDirectLetRefs(expr.left, out);
          collectDirectLetRefs(expr.right, out);
          return;
        case "FieldExpr":
        case "TupleIndexExpr":
        case "AwaitExpr":
        case "TryPropagateExpr":
          collectDirectLetRefs(expr.target, out);
          return;
        case "IndexExpr":
          collectDirectLetRefs(expr.target, out);
          collectDirectLetRefs(expr.index, out);
          return;
        case "CallExpr":
          collectDirectLetRefs(expr.callee, out);
          for (const a of expr.args) {
            if (a.kind === "FoldInvariantArg") collectDirectLetRefs(a.body, out);
            else collectDirectLetRefs(a.value, out);
          }
          return;
        case "TupleExpr":
        case "ArrayExpr":
          for (const e of expr.elements) collectDirectLetRefs(e, out);
          return;
        case "RecordLitExpr":
        case "StructLitExpr":
          if (expr.spread !== null) collectDirectLetRefs(expr.spread, out);
          for (const f of expr.fields) collectDirectLetRefs(f.value, out);
          return;
        case "BlockExpr":
          for (const s of expr.stmts) {
            collectDirectLetRefs(s.kind === "LetStmt" ? s.value : s.expr, out);
          }
          if (expr.tail !== null) collectDirectLetRefs(expr.tail, out);
          return;
        case "IfExpr":
          collectDirectLetRefs(expr.condition, out);
          collectDirectLetRefs(expr.thenBranch, out);
          if (expr.elseBranch !== null) collectDirectLetRefs(expr.elseBranch, out);
          return;
        case "MatchExpr":
          collectDirectLetRefs(expr.scrutinee, out);
          for (const arm of expr.arms) collectDirectLetRefs(arm.body, out);
          return;
        case "TryExpr":
          collectDirectLetRefs(expr.body, out);
          for (const arm of expr.arms) collectDirectLetRefs(arm.body, out);
          return;
        case "ForExpr":
          collectDirectLetRefs(expr.iterable, out);
          if (expr.key !== null) collectDirectLetRefs(expr.key, out);
          collectDirectLetRefs(expr.body, out);
          return;
        case "FailExpr":
          collectDirectLetRefs(expr.error, out);
          return;
        default:
          return;
      }
    };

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
      const deps = new Set<string>();
      collectDirectLetRefs(decl.value, deps);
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
    const boundsMap = new Map<string, ReadonlySet<string>>();
    for (const [tv, traits] of sig.whereBounds) {
      boundsMap.set(tv, new Set(traits));
    }
    this.currentWhereBounds = boundsMap;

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

  private checkExpr(expr: Expr, scope: LocalScope, expected: Ty | null): Ty {
    // Inside defining module, unwrap opaque expected type for literal inference
    let effectiveExpected = expected;
    if (
      expected !== null &&
      expected.kind === "Opaque" &&
      expected.moduleName === this.moduleName &&
      (expr.kind === "IntLitExpr" ||
        expr.kind === "DecimalLitExpr" ||
        expr.kind === "FloatLitExpr" ||
        expr.kind === "StringLitExpr" ||
        expr.kind === "MultilineStringLitExpr" ||
        expr.kind === "BoolLitExpr" ||
        (expr.kind === "UnaryExpr" && expr.op === "-"))
    ) {
      effectiveExpected = this.resolveOpaqueBase(expected) ?? expected;
    }
    const ty = this.checkExprInner(expr, scope, effectiveExpected);
    return this.record(expr, ty);
  }

  private checkExprInner(expr: Expr, scope: LocalScope, expected: Ty | null): Ty {
    switch (expr.kind) {
      case "IntLitExpr":
        return this.checkIntLiteral(expr, false, expected);

      case "DecimalLitExpr":
        return this.checkDecimalLiteral(expr, false, expected);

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
          this.assertFnUsableAsFirstClassValue(fnSig, expr.span);
          return {
            kind: "Fn",
            params: fnSig.params.map((p) => p.type),
            returnType: fnSig.returnType,
            fails: fnSig.fails,
            uses: fnSig.uses,
          };
        }
        throw new TautTypeError("UnknownIdentifier", `Unknown identifier '${expr.name}'`, expr.span);
      }

      case "PathExpr":
        return this.checkPathExpr(expr, expected);

      case "ParenExpr":
        return this.checkExpr(expr.inner, scope, expected);

      case "TupleExpr": {
        const expElems = expected !== null && expected.kind === "Tuple" && expected.elements.length === expr.elements.length
          ? expected.elements
          : null;
        const elemTypes = expr.elements.map((e, i) => {
          const expI = expElems ? expElems[i]! : null;
          const actualI = this.checkExpr(e, scope, expI);
          if (expI !== null) {
            this.assertAssignable(e, actualI, expI, e.span, true, `.${i}`);
            return expI;
          }
          return actualI;
        });
        return { kind: "Tuple", elements: elemTypes };
      }

      case "ArrayExpr": {
        const expElem = expected !== null && expected.kind === "Array" ? expected.element : null;
        if (expr.elements.length === 0) {
          if (expElem !== null) return { kind: "Array", element: expElem };
          throw new TautTypeError(
            "TypeMismatch",
            "Cannot infer element type of empty array literal `[]` without a type annotation",
            expr.span,
          );
        }
        let elemTy: Ty | null = expElem;
        for (const el of expr.elements) {
          const t = this.checkExpr(el, scope, elemTy);
          if (elemTy === null) {
            elemTy = t;
          } else {
            this.assertAssignable(el, t, elemTy, el.span);
          }
        }
        return { kind: "Array", element: elemTy! };
      }

      case "RecordLitExpr":
        return this.checkRecordLitExpr(expr, scope, expected);

      case "StructLitExpr":
        return this.checkStructLitExpr(expr, scope, expected);

      case "BlockExpr":
        return this.checkBlockExpr(expr, scope, expected);

      case "UnaryExpr":
        return this.checkUnaryExpr(expr, scope, expected);

      case "BinaryExpr":
        return this.checkBinaryExpr(expr, scope, expected);

      case "PipeExpr":
        return this.checkPipeExpr(expr, scope, expected);

      case "FieldExpr":
        return this.checkFieldExpr(expr, scope);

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
        return this.checkCallExpr(expr, scope, expected, false, false);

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
        return this.checkIfExpr(expr, scope, expected);

      case "MatchExpr":
        return this.checkMatchExpr(expr, scope, expected);

      case "ForExpr":
        return this.checkForExpr(expr, scope);

      case "TryExpr":
        return this.checkTryExpr(expr, scope, expected);

      case "LambdaExpr":
        return this.checkLambdaExpr(expr, scope, expected);
    }
  }

  // ==========================================================================
  // Literals & Bidirectional Domain Literal Coercion
  // ==========================================================================

  private checkIntLiteral(
    expr: Extract<Expr, { kind: "IntLitExpr" }>,
    negative: boolean,
    expected: Ty | null,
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
        if (!expected.unnarrowed && (val < expected.min || val > expected.max)) {
          throw new TautTypeError(
            "InvalidLiteralBounds",
            `Literal ${val} is outside nominal bounds ${expected.min}..=${expected.max} of domain \`${expected.name}\``,
            expr.span,
          );
        }
        return expected;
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
        if (!expected.unnarrowed && (scaled < expected.min || scaled > expected.max)) {
          throw new TautTypeError(
            "InvalidLiteralBounds",
            `Decimal literal '${expr.raw}' is outside nominal bounds of domain \`${expected.name}\``,
            expr.span,
          );
        }
        return expected;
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

  private unnarrowedHint(ty: Ty): Ty {
    if (ty.kind === "Domain") {
      return { ...ty, unnarrowed: true };
    }
    return ty;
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

  private checkUnaryExpr(expr: UnaryExpr, scope: LocalScope, expected: Ty | null): Ty {
    if (expr.op === "!") {
      const inner = this.checkExpr(expr.operand, scope, TY_BOOL);
      this.assertAssignable(expr.operand, inner, TY_BOOL, expr.operand.span);
      return TY_BOOL;
    }

    // Unary `-`: handle negated literals directly for exact MIN_INT32 / domain literal bounds
    if (expr.operand.kind === "IntLitExpr") {
      const ty = this.checkIntLiteral(expr.operand, true, expected);
      this.record(expr.operand, ty);
      return ty;
    }
    if (expr.operand.kind === "DecimalLitExpr") {
      const ty = this.checkDecimalLiteral(expr.operand, true, expected);
      this.record(expr.operand, ty);
      return ty;
    }

    const opTy = this.checkExpr(expr.operand, scope, expected);
    if (opTy.kind === "Domain") {
      return { ...opTy, unnarrowed: true };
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

  private checkBinaryExpr(expr: BinaryExpr, scope: LocalScope, expected: Ty | null): Ty {
    const op = expr.op;

    if (op === "&&" || op === "||") {
      const l = this.checkExpr(expr.left, scope, TY_BOOL);
      this.assertAssignable(expr.left, l, TY_BOOL, expr.left.span);
      const r = this.checkExpr(expr.right, scope, TY_BOOL);
      this.assertAssignable(expr.right, r, TY_BOOL, expr.right.span);
      return TY_BOOL;
    }

    if (op === "++") {
      const l = this.checkExpr(expr.left, scope, TY_TEXT);
      this.assertAssignable(expr.left, l, TY_TEXT, expr.left.span);
      const r = this.checkExpr(expr.right, scope, TY_TEXT);
      this.assertAssignable(expr.right, r, TY_TEXT, expr.right.span);
      return TY_TEXT;
    }

    // Equality (`==`, `!=`) & Ordering (`<`, `<=`, `>`, `>=`) — bidirectional literal typing (LHS->RHS AND RHS->LHS!)
    if (op === "==" || op === "!=" || op === "<" || op === "<=" || op === ">" || op === ">=") {
      const { leftTy, rightTy } = this.checkBidirectionalPair(expr.left, expr.right, scope, null, true);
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

    // Arithmetic (`+`, `-`, `*`, `/`, `%`)
    const arithHint = expected !== null && expected.kind === "Domain" ? { ...expected, unnarrowed: true } : expected;
    const { leftTy, rightTy } = this.checkBidirectionalPair(expr.left, expr.right, scope, arithHint, false);
    this.ensureSameOperandFamily(leftTy, rightTy, expr.span, op);

    if (leftTy.kind === "Domain") {
      if (isDecimalBase(leftTy.base) && (op === "*" || op === "/" || op === "%")) {
        throw new TautTypeError(
          "DecimalOperatorForbidden",
          `Operator '${op}' is forbidden on decimal domain \`${leftTy.name}\`; use \`Decimal.mul\`, \`Decimal.mul_int\`, or \`Decimal.div\` with explicit scale and rounding mode`,
          expr.span,
        );
      }
      // SPEC §3.2: Arithmetic on nominal domain D produces a D-tagged unnarrowed intermediate!
      return { ...leftTy, unnarrowed: true };
    }

    if (leftTy.kind === "Decimal53" || leftTy.kind === "DecimalBig") {
      if (op === "*" || op === "/" || op === "%") {
        throw new TautTypeError(
          "DecimalOperatorForbidden",
          `Operator '${op}' is forbidden on \`${formatType(leftTy)}\`; use \`Decimal.mul\`, \`Decimal.mul_int\`, or \`Decimal.div\``,
          expr.span,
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
      expr.span,
    );
  }

  private checkBidirectionalPair(
    left: Expr,
    right: Expr,
    scope: LocalScope,
    outerExpected: Ty | null,
    isComparison: boolean,
  ): { leftTy: Ty; rightTy: Ty } {
    const leftIsLit = this.isNumericLiteralExpr(left);
    const rightIsLit = this.isNumericLiteralExpr(right);

    // RHS -> LHS propagation when LHS is a numeric literal and RHS is not (e.g. `0.00d <= acc`, `(0.00d) <= acc`)!
    if (leftIsLit && !rightIsLit) {
      const rightTy = this.checkExpr(right, scope, outerExpected);
      const litExp = this.literalExpectedForDomain(rightTy);
      const leftTy = this.checkExpr(left, scope, litExp);
      return { leftTy, rightTy };
    }

    // LHS -> RHS propagation (B6: comparisons pass unnarrowed domain hint so `a == if c { a - b } else { a }`
    // never forces a spurious narrowing obligation on `a - b`!)
    const leftTy = this.checkExpr(left, scope, outerExpected);
    const rightExp = rightIsLit || isComparison ? this.unnarrowedHint(leftTy) : leftTy;
    const rightTy = this.checkExpr(right, scope, rightExp);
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
    if (a.kind === "Never" || b.kind === "Never") return true;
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

  private assertSupportsEq(ty: Ty, span: Span, visitedCtors = new Set<string>()): void {
    if (ty.kind === "Never") return;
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
    if (ty.kind === "TypeVar") {
      const bounds = this.currentWhereBounds.get(ty.name);
      if (bounds !== undefined && (bounds.has("Eq") || bounds.has("Ord"))) {
        return;
      }
      throw new TautTypeError(
        "NonEqType",
        `Type variable '${ty.name}' does not satisfy \`Eq\` (add \`where ${ty.name}: Eq\`)`,
        span,
      );
    }
    if (ty.kind === "Tuple") {
      for (const e of ty.elements) this.assertSupportsEq(e, span, visitedCtors);
      return;
    }
    if (ty.kind === "Array") {
      this.assertSupportsEq(ty.element, span, visitedCtors);
      return;
    }
    if (ty.kind === "Record") {
      for (const v of ty.fields.values()) this.assertSupportsEq(v, span, visitedCtors);
      return;
    }
    if (ty.kind === "Error") {
      const ctorKey = `E:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      try {
        const variants = this.getVariants(ty);
        if (variants !== null) {
          for (const v of variants) {
            if (v.shape.kind === "Tuple") {
              for (const t of v.shape.types) this.assertSupportsEq(t, span, visitedCtors);
            } else if (v.shape.kind === "Record") {
              for (const t of v.shape.fields.values()) this.assertSupportsEq(t, span, visitedCtors);
            }
          }
        }
      } finally {
        visitedCtors.delete(ctorKey);
      }
      return;
    }
    if (ty.kind === "ErrorSet") {
      for (const e of ty.errors) this.assertSupportsEq(e, span, visitedCtors);
      return;
    }
    if (ty.kind === "Struct") {
      // Check type arguments first, then scope recursion guard to active call stack
      for (const a of ty.args) this.assertSupportsEq(a, span, visitedCtors);
      const ctorKey = `S:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      try {
        const fields = this.getStructFields(ty);
        if (fields !== null) {
          for (const v of fields.values()) this.assertSupportsEq(v, span, visitedCtors);
        }
      } finally {
        visitedCtors.delete(ctorKey);
      }
      return;
    }
    if (ty.kind === "Adt") {
      for (const a of ty.args) this.assertSupportsEq(a, span, visitedCtors);
      const ctorKey = `A:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      try {
        const variants = this.getVariants(ty);
        if (variants !== null) {
          for (const v of variants) {
            if (v.shape.kind === "Tuple") {
              for (const t of v.shape.types) this.assertSupportsEq(t, span, visitedCtors);
            } else if (v.shape.kind === "Record") {
              for (const t of v.shape.fields.values()) this.assertSupportsEq(t, span, visitedCtors);
            }
          }
        }
      } finally {
        visitedCtors.delete(ctorKey);
      }
      return;
    }
    if (ty.kind === "Opaque") {
      for (const a of ty.args) this.assertSupportsEq(a, span, visitedCtors);
      const ctorKey = `O:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      try {
        const base = this.resolveOpaqueBase(ty);
        if (base !== null) {
          this.assertSupportsEq(base, span, visitedCtors);
        }
      } finally {
        visitedCtors.delete(ctorKey);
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
    if (ty.kind === "TypeVar") {
      const bounds = this.currentWhereBounds.get(ty.name);
      if (bounds !== undefined && bounds.has("Ord")) {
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
      const ctorKey = `O:${ty.moduleName}.${ty.name}`;
      if (visitedCtors.has(ctorKey)) return;
      visitedCtors.add(ctorKey);
      try {
        const base = this.resolveOpaqueBase(ty);
        if (base !== null) {
          this.assertSupportsOrd(base, span, visitedCtors);
          return;
        }
      } finally {
        visitedCtors.delete(ctorKey);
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
  // Assignability, Domain Narrowing & Opaque Construction Obligations
  // ==========================================================================

  private assertAssignable(
    expr: Expr,
    actual: Ty,
    expected: Ty,
    span: Span,
    allowOpaqueCoercion = true,
    path: string | null = null,
  ): void {
    if (actual.kind === "Never") return;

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
        this.assertAssignable(expr, actual, base, span, false, path);
        if (!this.inContract) {
          this.opaqueObligations.push(
            path !== null
              ? { expr, targetOpaque: expected, path, span }
              : { expr, targetOpaque: expected, span },
          );
        }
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
      if (actual.unnarrowed && !expected.unnarrowed && !this.inContract) {
        this.narrowings.push(
          path !== null
            ? { expr, targetDomain: expected, path, span }
            : { expr, targetDomain: expected, span },
        );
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
      for (let i = 0; i < actual.params.length; i++) {
        this.assertAssignable(expr, expected.params[i]!, actual.params[i]!, span, false, path);
      }
      this.assertAssignable(expr, actual.returnType, expected.returnType, span, false, path);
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

    // Containers: invariant wrt opaque coercion (B4), tracking element `path` for narrowings (M7)
    if (actual.kind === "Tuple" && expected.kind === "Tuple" && actual.elements.length === expected.elements.length) {
      for (let i = 0; i < actual.elements.length; i++) {
        const subPath = path !== null ? `${path}.${i}` : `.${i}`;
        this.assertAssignable(expr, actual.elements[i]!, expected.elements[i]!, span, false, subPath);
      }
      return;
    }
    if (actual.kind === "Array" && expected.kind === "Array") {
      const subPath = path !== null ? `${path}[]` : "[]";
      this.assertAssignable(expr, actual.element, expected.element, span, false, subPath);
      return;
    }
    if (actual.kind === "Record" && expected.kind === "Record" && actual.fields.size === expected.fields.size) {
      let allMatch = true;
      for (const [k, expV] of expected.fields) {
        const actV = actual.fields.get(k);
        if (actV === undefined) {
          allMatch = false;
          break;
        }
        const subPath = path !== null ? `${path}.${k}` : `.${k}`;
        this.assertAssignable(expr, actV, expV, span, false, subPath);
      }
      if (allMatch) return;
    }
    if (
      actual.kind === "Adt" &&
      expected.kind === "Adt" &&
      actual.moduleName === expected.moduleName &&
      actual.name === expected.name &&
      actual.args.length === expected.args.length
    ) {
      for (let i = 0; i < actual.args.length; i++) {
        this.assertAssignable(expr, actual.args[i]!, expected.args[i]!, span, false, path);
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
  }

  // ==========================================================================
  // Paths, Constructors, Fields, Structs & Records
  // ==========================================================================

  private checkPathExpr(expr: PathExpr, expected: Ty | null): Ty {
    const segs = expr.path.segments.map((s) => s.name);

    // 1. Bare constructor resolution against expected type FIRST (SPEC §2.2.6)
    if (segs.length === 1) {
      const name = segs[0]!;
      if (expected !== null) {
        const resolved = this.resolveNullaryVariantOnExpected(name, expected, expr.span);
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

    // 2. Qualified variant: `Type.Variant` or `Mod.Type.Variant`
    const variantName = segs[segs.length - 1]!;
    const ownerSegs = segs.slice(0, -1);
    const ownerTy = this.resolveOwnerTypePath(ownerSegs, expected, expr.span);
    if (ownerTy !== null) {
      const variants = this.getVariants(ownerTy);
      const match = variants?.find((v) => v.variantName === variantName);
      if (match === undefined) {
        throw new TautTypeError(
          "UnknownConstructor",
          `Type \`${formatType(ownerTy)}\` has no variant '${variantName}'`,
          expr.span,
        );
      }
      if (match.shape.kind !== "Nullary") {
        throw new TautTypeError("TypeMismatch", `Variant '${variantName}' requires a payload`, expr.span);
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

  private resolveNullaryVariantOnExpected(name: string, expected: Ty, span: Span): Ty | null {
    const variants = this.getVariants(expected);
    if (variants === null) return null;
    const matches = variants.filter((v) => v.variantName === name);
    if (matches.length === 0) return null;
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
    return this.concreteVariantOwnerTy(expected, v);
  }

  private findUniqueLocalVariant(
    name: string,
    span: Span,
  ): { ownerTy: Ty; shape: VariantShape; typeParams: readonly string[] } | null {
    const candidates: { ownerTy: Ty; shape: VariantShape; typeParams: readonly string[] }[] = [];

    for (const err of this.errors.values()) {
      const shape = err.variants.get(name);
      if (shape !== undefined) {
        candidates.push({
          ownerTy: { kind: "Error", moduleName: err.moduleName, name: err.name },
          shape,
          typeParams: [],
        });
      }
    }
    for (const adt of this.adts.values()) {
      const shape = adt.variants.get(name);
      if (shape !== undefined) {
        candidates.push({
          ownerTy: {
            kind: "Adt",
            moduleName: adt.moduleName,
            name: adt.name,
            args: adt.typeParams.map((n) => ({ kind: "TypeVar", name: n })),
            isOpen: adt.isOpen,
          },
          shape,
          typeParams: adt.typeParams,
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
          args: adt.typeParams.map((n) => ({ kind: "TypeVar", name: n })),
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
        args: adt.typeParams.map((n) => ({ kind: "TypeVar", name: n })),
        isOpen: adt.isOpen,
      };
    }
    return null;
  }

  private checkFieldExpr(expr: FieldExpr, scope: LocalScope): Ty {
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
      const modIface = this.lookupModulePrefix(segs, expr.target.span);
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
          this.assertFnUsableAsFirstClassValue(fn, expr.span);
          return {
            kind: "Fn",
            params: fn.params.map((p) => p.type),
            returnType: fn.returnType,
            fails: fn.fails,
            uses: fn.uses,
          };
        }
        throw new TautTypeError(
          "UnknownField",
          `Module '${modIface.moduleName}' exports no member '${member}'`,
          expr.field.span,
        );
      }
    }

    // 3. Struct or Anonymous Record field access
    const targetTy = this.checkExpr(expr.target, scope, null);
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
      return fieldTy;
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

  private checkRecordLitExpr(expr: RecordLitExpr, scope: LocalScope, expected: Ty | null): Ty {
    const fields = new Map<string, Ty>();
    if (expr.spread !== null) {
      const baseTy = this.checkExpr(expr.spread, scope, expected);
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
      const expF = expFields?.get(f.name.name) ?? fields.get(f.name.name) ?? null;
      const valTy = this.checkExpr(f.value, scope, expF);
      if (expF !== null) {
        this.assertAssignable(f.value, valTy, expF, f.value.span);
        fields.set(f.name.name, expF);
      } else {
        fields.set(f.name.name, valTy);
      }
    }
    return { kind: "Record", fields };
  }

  private checkStructLitExpr(expr: StructLitExpr, scope: LocalScope, expected: Ty | null): Ty {
    const segs = expr.path.segments.map((s) => s.name);

    // 1. Check if this is a nominal Struct literal / record update (`Account { ..from, balance: ... }`)
    const structDef = this.resolveStructDefPath(segs, expr.path.span);
    if (structDef !== null) {
      const subst = new Map<string, Ty>();
      let structTy: StructTy;
      if (
        expected?.kind === "Struct" &&
        expected.moduleName === structDef.moduleName &&
        expected.name === structDef.name &&
        expected.args.length === structDef.typeParams.length
      ) {
        for (let i = 0; i < structDef.typeParams.length; i++) {
          subst.set(structDef.typeParams[i]!, expected.args[i]!);
        }
        structTy = expected;
      } else {
        structTy = {
          kind: "Struct",
          moduleName: structDef.moduleName,
          name: structDef.name,
          args: structDef.typeParams.map((n) => ({ kind: "TypeVar", name: n })),
        };
      }

      if (expr.spread !== null) {
        const spreadTy = this.checkExpr(expr.spread, scope, structTy);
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
          subst.set(structDef.typeParams[i]!, spreadTy.args[i]!);
        }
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
        const expFieldTy = substituteTy(declFieldTy, subst);
        const actualTy = this.checkExpr(f.value, scope, expFieldTy);
        if (structDef.typeParams.length > 0) {
          unifyGeneric(expFieldTy, actualTy, subst);
        }
        const finalFieldTy = substituteTy(declFieldTy, subst);
        this.assertAssignable(f.value, actualTy, finalFieldTy, f.value.span);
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

      return {
        kind: "Struct",
        moduleName: structDef.moduleName,
        name: structDef.name,
        args: structDef.typeParams.map((p) => subst.get(p) ?? { kind: "TypeVar", name: p }),
      };
    }

    // 2. Record-payload variant constructor (`AccountFrozen { id: from.id }`, `InsufficientFunds { ... }`)
    if (expr.spread !== null) {
      throw new TautTypeError(
        "TypeMismatch",
        "Record update `..base` is only allowed on structs and records, not variant constructors",
        expr.spread.span,
      );
    }

    const variantResolved = this.resolveRecordVariantConstructor(segs, expected, expr.path.span);
    if (variantResolved !== null) {
      const { ownerTy, fields: declFields, subst, typeParams } = variantResolved;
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
        const expTy = substituteTy(rawTy, subst);
        const actTy = this.checkExpr(f.value, scope, expTy);
        if (typeParams.length > 0) unifyGeneric(expTy, actTy, subst);
        this.assertAssignable(f.value, actTy, substituteTy(rawTy, subst), f.value.span);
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
      return substituteTy(ownerTy, subst);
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
  ): { ownerTy: Ty; fields: ReadonlyMap<string, Ty>; subst: Map<string, Ty>; typeParams: readonly string[] } | null {
    if (segs.length === 1) {
      const name = segs[0]!;
      if (expected !== null) {
        const variants = this.getVariants(expected);
        const matches = variants?.filter((v) => v.variantName === name) ?? [];
        if (matches.length > 1) {
          throw new TautTypeError(
            "AmbiguousConstructor",
            `Ambiguous bare record constructor '${name}' in \`${formatType(expected)}\`; qualify with the owner type name`,
            span,
          );
        }
        if (matches.length === 1 && matches[0]!.shape.kind === "Record") {
          return {
            ownerTy: this.concreteVariantOwnerTy(expected, matches[0]!),
            fields: matches[0]!.shape.fields,
            subst: new Map(),
            typeParams: [],
          };
        }
      }
      const local = this.findUniqueLocalVariant(name, span);
      if (local !== null) {
        if (local.shape.kind !== "Record") {
          throw new TautTypeError("TypeMismatch", `Variant '${name}' does not take record fields`, span);
        }
        return { ownerTy: local.ownerTy, fields: local.shape.fields, subst: new Map(), typeParams: local.typeParams };
      }
      return null;
    }

    const variantName = segs[segs.length - 1]!;
    const ownerTy = this.resolveOwnerTypePath(segs.slice(0, -1), expected, span);
    if (ownerTy === null) return null;
    const variants = this.getVariants(ownerTy);
    const found = variants?.find((v) => v.variantName === variantName);
    if (found === undefined || found.shape.kind !== "Record") return null;
    return { ownerTy, fields: found.shape.fields, subst: new Map(), typeParams: [] };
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
  ): Ty {
    // 1. Built-in `Ok(v)` / `Fail(e)` Outcome constructors (contracts / Outcome-returning expressions)
    if (expr.callee.kind === "PathExpr" && expr.callee.path.segments.length === 1) {
      const cname = expr.callee.path.segments[0]!.name;
      if (cname === "Ok" || cname === "Fail") {
        this.assertNoFoldInvariantArgs(expr.args);
        return this.checkOutcomeConstructorCall(cname, expr.args, scope, expected, expr.span);
      }

      // Tuple-payload ADT/error constructor call (`Some(x)`, `Point(1, 2)`)
      const ctorResult = this.tryCheckTupleVariantCall(expr.callee.path.segments.map((s) => s.name), expr.args, scope, expected, expr.span);
      if (ctorResult !== null) return ctorResult;
    } else if (expr.callee.kind === "PathExpr" && expr.callee.path.segments.length > 1) {
      const ctorResult = this.tryCheckTupleVariantCall(expr.callee.path.segments.map((s) => s.name), expr.args, scope, expected, expr.span);
      if (ctorResult !== null) return ctorResult;
    }

    // 2. Special built-ins & Domain conversion calls (`Domain.from_decimal`, `Domain.from_int`, `Decimal.*`, `Array.fold/sum_by/prefix_sum_by`)
    if (expr.callee.kind === "FieldExpr" && expr.callee.target.kind === "PathExpr") {
      const segs = expr.callee.target.path.segments.map((s) => s.name);
      const member = expr.callee.field.name;

      // Domain narrowing conversion: `InvoiceUsd.from_decimal(x)` / `Units.from_int(x)`
      const domDef = this.resolveDomainDefPath(segs, expr.callee.target.span);
      if (domDef !== null) {
        this.assertNoFoldInvariantArgs(expr.args);
        return this.checkDomainConversionCall(domDef, member, expr.args, scope, expr.span);
      }

      const modIface = this.lookupModulePrefix(segs, expr.callee.target.span);
      if (modIface !== null) {
        if (modIface.moduleName === "Core.Decimal") {
          this.assertNoFoldInvariantArgs(expr.args);
          return this.checkDecimalBuiltinCall(member, expr.args, scope, expr.span);
        }
        if (modIface.moduleName === "Core.Array") {
          if (member === "fold") {
            return this.checkArrayFoldCall(expr.args, scope, expected, expr.span);
          }
          if (member === "sum_by") {
            this.assertNoFoldInvariantArgs(expr.args);
            return this.checkArraySumByCall(expr.args, scope, expected, expr.span);
          }
          if (member === "prefix_sum_by") {
            this.assertNoFoldInvariantArgs(expr.args);
            return this.checkArrayPrefixSumByCall(expr.args, scope, expected, expr.span);
          }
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

    // 4. First-class `fn(A, B) -> C` value call (parameter labels erased per SPEC §2.2.3)
    const calleeTy = this.checkExpr(expr.callee, scope, null);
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
    }
    this.checkCallEffects(calleeTy.fails, calleeTy.uses, expr.span, propagatedWithQ, awaited);
    return calleeTy.returnType;
  }

  private checkOutcomeConstructorCall(
    cname: "Ok" | "Fail",
    args: readonly CallArg[],
    scope: LocalScope,
    expected: Ty | null,
    span: Span,
  ): Ty {
    if (args.length !== 1 || args[0]!.kind !== "PositionalArg") {
      throw new TautTypeError("ArityMismatch", `'${cname}' expects exactly 1 positional argument`, span);
    }
    const arg = args[0]!;
    const isExpOutcome = expected?.kind === "Adt" && expected.moduleName === "Core" && expected.name === "Outcome" && expected.args.length === 2;
    const expOk = isExpOutcome ? expected.args[0]! : null;
    const expErr = isExpOutcome ? expected.args[1]! : null;

    if (cname === "Ok") {
      const valTy = this.checkExpr(arg.value, scope, expOk);
      if (expOk !== null) this.assertAssignable(arg.value, valTy, expOk, arg.span);
      return makeOutcomeTy(expOk ?? valTy, expErr ?? TY_NEVER);
    } else {
      const errTy = this.checkExpr(arg.value, scope, expErr);
      if (expErr !== null) this.assertAssignable(arg.value, errTy, expErr, arg.span);
      return makeOutcomeTy(expOk ?? TY_NEVER, expErr ?? errTy);
    }
  }

  private tryCheckTupleVariantCall(
    segs: readonly string[],
    args: readonly CallArg[],
    scope: LocalScope,
    expected: Ty | null,
    span: Span,
  ): Ty | null {
    let ownerTy: Ty | null = null;
    let tupleTypes: readonly Ty[] | null = null;
    let typeParams: readonly string[] = [];

    if (segs.length === 1) {
      const name = segs[0]!;
      if (expected !== null) {
        const variants = this.getVariants(expected);
        const matches = variants?.filter((v) => v.variantName === name) ?? [];
        if (matches.length > 1) {
          throw new TautTypeError(
            "AmbiguousConstructor",
            `Ambiguous bare tuple constructor '${name}' in \`${formatType(expected)}\`; qualify with the owner type name`,
            span,
          );
        }
        if (matches.length === 1) {
          const v = matches[0]!;
          if (v.shape.kind !== "Tuple") {
            throw new TautTypeError("TypeMismatch", `Variant '${name}' does not take positional tuple arguments`, span);
          }
          ownerTy = this.concreteVariantOwnerTy(expected, v);
          tupleTypes = v.shape.types;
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
        typeParams = local.typeParams;
      }
    } else {
      const variantName = segs[segs.length - 1]!;
      const resolvedOwner = this.resolveOwnerTypePath(segs.slice(0, -1), expected, span);
      if (resolvedOwner === null) return null;
      const variants = this.getVariants(resolvedOwner);
      const found = variants?.find((v) => v.variantName === variantName);
      if (found === undefined) return null;
      if (found.shape.kind !== "Tuple") {
        throw new TautTypeError("TypeMismatch", `Variant '${variantName}' does not take positional tuple arguments`, span);
      }
      ownerTy = resolvedOwner;
      tupleTypes = found.shape.types;
    }

    this.assertNoFoldInvariantArgs(args);
    if (args.length !== tupleTypes!.length) {
      throw new TautTypeError(
        "ArityMismatch",
        `Variant '${segs.join(".")}' expects ${tupleTypes!.length} argument(s), got ${args.length}`,
        span,
      );
    }

    const subst = new Map<string, Ty>();
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (arg.kind !== "PositionalArg") {
        throw new TautTypeError("ArgumentOrderOrLabelMismatch", "Tuple variant arguments must be positional", arg.span);
      }
      const rawParamTy = tupleTypes![i]!;
      const expParamTy = substituteTy(rawParamTy, subst);
      const actTy = this.checkExpr(arg.value, scope, expParamTy);
      if (typeParams.length > 0) unifyGeneric(expParamTy, actTy, subst);
      this.assertAssignable(arg.value, actTy, substituteTy(rawParamTy, subst), arg.span);
    }
    return substituteTy(ownerTy, subst);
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

    const initTy = this.checkExpr(initArg.value, scope, expected);
    const accTy = expected ?? initTy;
    if (expected !== null) {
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
    // B1: Verify callback parameter types contravariantly for non-lambda callbacks
    // (inline LambdaExprs already check annotated params contravariantly in checkLambdaExpr without duplicating obligations)
    if (this.unwrapParens(stepArg.value).kind !== "LambdaExpr") {
      this.assertAssignable(stepArg.value, accTy, stepTy.params[0]!, stepArg.span);
      this.assertAssignable(stepArg.value, elemTy, stepTy.params[1]!, stepArg.span);
    }
    this.assertAssignable(stepArg.value, stepTy.returnType, accTy, stepArg.value.span);
    this.checkCallEffects(stepTy.fails, stepTy.uses, stepArg.span, false, false);

    return accTy;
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
      returnType: expected ?? { kind: "TypeVar", name: "__sum" },
      fails: [],
      uses: [],
    };
    const fnTy = this.checkExpr(args[1]!.value, scope, fnExpected);
    if (fnTy.kind !== "Fn" || fnTy.params.length !== 1) {
      throw new TautTypeError("TypeMismatch", "`Array.sum_by` second argument must be a 1-arg function", args[1]!.span);
    }
    // B1: Verify callback parameter accepts array element type (for non-lambda callbacks)
    if (this.unwrapParens(args[1]!.value).kind !== "LambdaExpr") {
      this.assertAssignable(args[1]!.value, itemsTy.element, fnTy.params[0]!, args[1]!.span);
    }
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
      returnType: expected ?? { kind: "TypeVar", name: "__sum" },
      fails: [],
      uses: [],
    };
    const fnTy = this.checkExpr(args[2]!.value, scope, fnExpected);
    if (fnTy.kind !== "Fn" || fnTy.params.length !== 1) {
      throw new TautTypeError("TypeMismatch", "`Array.prefix_sum_by` third argument must be a 1-arg function", args[2]!.span);
    }
    // B1: Verify callback parameter accepts array element type (for non-lambda callbacks)
    if (this.unwrapParens(args[2]!.value).kind !== "LambdaExpr") {
      this.assertAssignable(args[2]!.value, itemsTy.element, fnTy.params[0]!, args[2]!.span);
    }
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

    const subst = new Map<string, Ty>();
    if (expected !== null && sig.typeParams.length > 0) {
      unifyGeneric(sig.returnType, expected, subst);
    }

    let paramIdx = 0;
    if (pipedFirst !== null) {
      const p0 = sig.params[0]!;
      const expP0 = substituteTy(p0.type, subst);
      if (sig.typeParams.length > 0) unifyGeneric(expP0, pipedFirst.ty, subst);
      this.assertAssignable(pipedFirst.expr, pipedFirst.ty, substituteTy(p0.type, subst), pipedFirst.expr.span);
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

      const expParamTy = substituteTy(param.type, subst);
      const actTy = this.checkExpr(arg.value, scope, expParamTy.kind === "TypeVar" ? null : expParamTy);
      if (sig.typeParams.length > 0) {
        unifyGeneric(expParamTy, actTy, subst);
      }
      const finalParamTy = substituteTy(param.type, subst);
      this.assertAssignable(arg.value, actTy, finalParamTy, arg.value.span);
    }

    // B5: Verify polymorphic `where` trait bounds (`Eq`, `Ord`) at the call site!
    for (const [tv, traits] of sig.whereBounds) {
      const concrete = subst.get(tv);
      if (concrete !== undefined) {
        for (const tr of traits) {
          if (tr === "Eq") this.assertSupportsEq(concrete, span);
          else if (tr === "Ord") this.assertSupportsOrd(concrete, span);
        }
      }
    }

    this.checkCallEffects(sig.fails, sig.uses, span, propagatedWithQ, awaited);
    return substituteTy(sig.returnType, subst);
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

    const modIface = this.lookupModulePrefix(segs, callee.target.span);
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
      const iface = this.lookupModulePrefix(segs, callee.target.span);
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

  private checkBlockExpr(expr: BlockExpr, parentScope: LocalScope, expected: Ty | null): Ty {
    const scope = this.makeScope([], parentScope);
    for (const stmt of expr.stmts) {
      if (stmt.kind === "LetStmt") {
        let annotTy: Ty | null = null;
        if (stmt.type !== null) {
          annotTy = this.resolveTypeExpr(stmt.type, new Set());
        }
        const valTy = this.checkExpr(stmt.value, scope, annotTy);
        const finalTy = annotTy ?? valTy;
        if (annotTy !== null) {
          this.assertAssignable(stmt.value, valTy, annotTy, stmt.value.span);
        }
        this.bindLetPattern(stmt.pattern, finalTy, scope);
      } else {
        this.checkExpr(stmt.expr, scope, null);
      }
    }
    if (expr.tail === null) {
      return TY_UNIT;
    }
    const tailTy = this.checkExpr(expr.tail, scope, expected);
    if (expected !== null) {
      this.assertAssignable(expr.tail, tailTy, expected, expr.tail.span);
      return expected;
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
            this.bindLetPattern(f.pattern, ft, scope);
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

  private checkIfExpr(expr: IfExpr, scope: LocalScope, expected: Ty | null): Ty {
    const condTy = this.checkExpr(expr.condition, scope, TY_BOOL);
    this.assertAssignable(expr.condition, condTy, TY_BOOL, expr.condition.span);

    if (expr.elseBranch === null) {
      // Guard-form `if cond { ... }` without `else`
      this.checkExpr(expr.thenBranch, scope, null);
      return TY_UNIT;
    }

    if (expected !== null) {
      const thenTy = this.checkExpr(expr.thenBranch, scope, expected);
      const elseTy = this.checkExpr(expr.elseBranch, scope, expected);
      this.assertAssignable(expr.thenBranch, thenTy, expected, expr.thenBranch.span);
      this.assertAssignable(expr.elseBranch, elseTy, expected, expr.elseBranch.span);
      return expected;
    }

    // B6: Unannotated `if`: never pass narrowed branch type as expected type to later branches!
    // Pass unnarrowed hint only so bare literals/constructors infer cleanly without order-dependent narrowings.
    const thenTy = this.checkExpr(expr.thenBranch, scope, null);
    const elseHint = thenTy.kind === "Never" ? null : this.unnarrowedHint(thenTy);
    const elseTy = this.checkExpr(expr.elseBranch, scope, elseHint);
    return this.joinBranchTypes(thenTy, elseTy, expr.span);
  }

  private joinBranchTypes(a: Ty, b: Ty, span: Span): Ty {
    if (a.kind === "Never") return b;
    if (b.kind === "Never") return a;
    if (a.kind === "Domain" && b.kind === "Domain" && a.moduleName === b.moduleName && a.name === b.name) {
      return { ...a, unnarrowed: a.unnarrowed || b.unnarrowed };
    }
    if (
      a.kind === "Adt" &&
      b.kind === "Adt" &&
      a.moduleName === b.moduleName &&
      a.name === b.name &&
      a.args.length === b.args.length
    ) {
      return {
        ...a,
        args: a.args.map((ta, i) => this.joinBranchTypes(ta, b.args[i]!, span)),
      };
    }
    if (typeEqualsStrict(a, b)) return a;
    throw new TautTypeError(
      "TypeMismatch",
      `Branch types disagree: \`${formatType(a)}\` vs \`${formatType(b)}\``,
      span,
    );
  }

  private checkMatchExpr(expr: MatchExpr, scope: LocalScope, expected: Ty | null): Ty {
    const scrutTy = this.checkExpr(expr.scrutinee, scope, null);
    const compiled = compileMatch(scrutTy, expr.arms, expr.span, this, this.inContract);
    this.compiledMatches.set(expr, compiled);

    let resultTy: Ty | null = expected;
    for (let i = 0; i < expr.arms.length; i++) {
      const arm = expr.arms[i]!;
      const armScope = this.makeScope([], scope);
      for (const [name, bTy] of compiled.armBindings[i]!.bindings) {
        this.bindLocal(armScope, name, bTy, arm.pattern.span);
      }
      // B6: When unannotated (`expected === null`), pass unnarrowed hint only so arm order never forces narrowings
      const armExpected = expected !== null ? expected : resultTy !== null ? this.unnarrowedHint(resultTy) : null;
      const armTy = this.checkExpr(arm.body, armScope, armExpected);
      if (expected !== null) {
        this.assertAssignable(arm.body, armTy, expected, arm.body.span);
      } else if (resultTy === null) {
        if (armTy.kind !== "Never") resultTy = armTy;
      } else {
        resultTy = this.joinBranchTypes(resultTy, armTy, arm.body.span);
      }
    }
    return resultTy ?? TY_NEVER;
  }

  private checkTryExpr(expr: TryExpr, scope: LocalScope, expected: Ty | null): Ty {
    if (this.inContract) {
      throw new TautTypeError("ImpureContractExpr", "`try ... catch` is not allowed inside contracts", expr.span);
    }
    const caughtErrors: ErrorTy[] = [];
    const savedTry = this.activeTryErrors;
    this.activeTryErrors = caughtErrors;
    let bodyTy: Ty;
    try {
      bodyTy = this.checkExpr(expr.body, scope, expected);
    } finally {
      this.activeTryErrors = savedTry;
    }

    const errTy = normalizeErrorSet(caughtErrors);
    const compiled = compileMatch(errTy, expr.arms, expr.span, this, false);
    this.compiledMatches.set(expr, compiled);

    let resultTy: Ty | null = expected ?? (bodyTy.kind === "Never" ? null : bodyTy);
    if (expected !== null) {
      this.assertAssignable(expr.body, bodyTy, expected, expr.body.span);
    }

    for (let i = 0; i < expr.arms.length; i++) {
      const arm = expr.arms[i]!;
      const armScope = this.makeScope([], scope);
      for (const [name, bTy] of compiled.armBindings[i]!.bindings) {
        this.bindLocal(armScope, name, bTy, arm.pattern.span);
      }
      const armExpected = expected !== null ? expected : resultTy !== null ? this.unnarrowedHint(resultTy) : null;
      const armTy = this.checkExpr(arm.body, armScope, armExpected);
      if (expected !== null) {
        this.assertAssignable(arm.body, armTy, expected, arm.body.span);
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
        pTy = this.resolveTypeExpr(p.type, new Set());
        // B2: Lambda parameter annotations are CONTRAVARIANT: supplied `expFn.params[i]` must be assignable to `pTy`!
        if (expFn !== null && expFn.params[i]!.kind !== "TypeVar") {
          this.assertAssignable(expr, expFn.params[i]!, pTy, p.span);
        }
      } else if (expFn !== null) {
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
      expRet = this.resolveTypeExpr(expr.returnType, new Set());
    } else if (expFn !== null && expFn.returnType.kind !== "TypeVar") {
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
    try {
      bodyTy = this.checkExpr(expr.body, lamScope, expRet);
    } finally {
      this.activeTryErrors = savedTry;
      this.currentFn = savedFn;
    }
    if (expRet !== null) {
      this.assertAssignable(expr.body, bodyTy, expRet, expr.body.span);
    }

    return {
      kind: "Fn",
      params: paramTypes,
      returnType: expRet ?? bodyTy,
      fails: lambdaFails,
      uses: lambdaUses,
    };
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
    const def =
      ty.moduleName === this.moduleName
        ? this.structs.get(ty.name)
        : this.registry.get(ty.moduleName)?.structs.get(ty.name);
    if (def === undefined) return null;
    if (def.typeParams.length === 0) return def.fields;
    const subst = new Map<string, Ty>();
    for (let i = 0; i < def.typeParams.length; i++) {
      subst.set(def.typeParams[i]!, ty.args[i]!);
    }
    const out = new Map<string, Ty>();
    for (const [k, v] of def.fields) {
      out.set(k, substituteTy(v, subst));
    }
    return out;
  }

  getVariants(ty: Ty): readonly ResolvedVariantInfo[] | null {
    if (ty.kind === "RoundingMode") {
      return [
        { ownerModule: "Core", ownerName: "RoundingMode", variantName: "HalfEven", shape: { kind: "Nullary" } },
        { ownerModule: "Core", ownerName: "RoundingMode", variantName: "Floor", shape: { kind: "Nullary" } },
        { ownerModule: "Core", ownerName: "RoundingMode", variantName: "Ceil", shape: { kind: "Nullary" } },
        { ownerModule: "Core", ownerName: "RoundingMode", variantName: "Trunc", shape: { kind: "Nullary" } },
      ];
    }

    if (ty.kind === "Adt") {
      // Built-in `Outcome(ok, err)`
      if (ty.moduleName === "Core" && ty.name === "Outcome" && ty.args.length === 2) {
        return [
          { ownerModule: "Core", ownerName: "Outcome", variantName: "Ok", shape: { kind: "Tuple", types: [ty.args[0]!] } },
          { ownerModule: "Core", ownerName: "Outcome", variantName: "Fail", shape: { kind: "Tuple", types: [ty.args[1]!] } },
        ];
      }
      const def =
        ty.moduleName === this.moduleName
          ? this.adts.get(ty.name)
          : this.registry.get(ty.moduleName)?.adts.get(ty.name);
      if (def === undefined) return null;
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
      return out;
    }

    if (ty.kind === "Error") {
      const def =
        ty.moduleName === this.moduleName
          ? this.errors.get(ty.name)
          : this.registry.get(ty.moduleName)?.errors.get(ty.name);
      if (def === undefined) return null;
      return [...def.variants.entries()].map(([variantName, shape]) => ({
        ownerModule: def.moduleName,
        ownerName: def.name,
        variantName,
        shape,
      }));
    }

    if (ty.kind === "ErrorSet") {
      const out: ResolvedVariantInfo[] = [];
      for (const e of ty.errors) {
        const vs = this.getVariants(e);
        if (vs !== null) out.push(...vs);
      }
      return out;
    }

    return null;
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
