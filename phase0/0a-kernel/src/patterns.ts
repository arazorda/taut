/**
 * Taut Phase 0A — Shared Typed Pattern Decision Tree Compiler.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §2.2.6, §4.2, §4.5.
 *
 * Consumed by:
 * - Typechecker (exhaustiveness, or-pattern binding/type/overlap checks, closed-ADT `_` ban)
 * - Reference Interpreter (Commit 6 runtime execution)
 * - Phase 0B Z3 VC Generator (per-alternative VCs & reachability without merging disjuncts)
 */

import {
  type FieldPat,
  type MatchArm,
  type Pattern,
  type Span,
  mergeSpan,
} from "./ast.ts";
import {
  MAX_INT32_BIG,
  MAX_SAFE_INT_BIG,
  MIN_INT32_BIG,
  MIN_SAFE_INT_BIG,
} from "./numerics.ts";

// ============================================================================
// Core Semantic Type Representation (Shared across patterns.ts & typecheck.ts)
// ============================================================================

export type DomainBaseTy =
  | { readonly kind: "Int" }
  | { readonly kind: "Int32" }
  | { readonly kind: "BigInt" }
  | { readonly kind: "Decimal53"; readonly scale: number }
  | { readonly kind: "DecimalBig"; readonly scale: number };

export interface DomainTy {
  readonly kind: "Domain";
  readonly moduleName: string;
  readonly name: string;
  readonly base: DomainBaseTy;
  readonly min: bigint;
  readonly max: bigint;
  /** True for arithmetic intermediates (`D~`) before narrowing back to `D` (SPEC §3.2). */
  readonly unnarrowed: boolean;
}

export interface OpaqueTy {
  readonly kind: "Opaque";
  readonly moduleName: string;
  readonly name: string;
  readonly args: readonly Ty[];
}

export interface StructTy {
  readonly kind: "Struct";
  readonly moduleName: string;
  readonly name: string;
  readonly args: readonly Ty[];
}

export interface AdtTy {
  readonly kind: "Adt";
  readonly moduleName: string;
  readonly name: string;
  readonly args: readonly Ty[];
  readonly isOpen: boolean;
}

export interface ErrorTy {
  readonly kind: "Error";
  readonly moduleName: string;
  readonly name: string;
}

export interface ErrorSetTy {
  readonly kind: "ErrorSet";
  readonly errors: readonly ErrorTy[];
}

export type Ty =
  | { readonly kind: "Int" }
  | { readonly kind: "Int32" }
  | { readonly kind: "WrapInt32" }
  | { readonly kind: "BigInt" }
  | { readonly kind: "Decimal53"; readonly scale: number }
  | { readonly kind: "DecimalBig"; readonly scale: number }
  | { readonly kind: "Float64" }
  | { readonly kind: "FiniteFloat" }
  | { readonly kind: "Bool" }
  | { readonly kind: "Text" }
  | { readonly kind: "Unit" }
  | { readonly kind: "Never" }
  | { readonly kind: "RoundingMode" }
  | DomainTy
  | OpaqueTy
  | StructTy
  | AdtTy
  | ErrorTy
  | ErrorSetTy
  | { readonly kind: "Array"; readonly element: Ty }
  | { readonly kind: "Tuple"; readonly elements: readonly Ty[] }
  | { readonly kind: "Record"; readonly fields: ReadonlyMap<string, Ty> }
  | {
      readonly kind: "Fn";
      readonly params: readonly Ty[];
      readonly returnType: Ty;
      readonly fails: readonly ErrorTy[];
      readonly uses: readonly string[];
    }
  | { readonly kind: "TypeVar"; readonly name: string }
  | { readonly kind: "Secret"; readonly inner: Ty };

export type VariantShape =
  | { readonly kind: "Nullary" }
  | { readonly kind: "Tuple"; readonly types: readonly Ty[] }
  | { readonly kind: "Record"; readonly fields: ReadonlyMap<string, Ty> };

export interface ResolvedVariantInfo {
  readonly ownerModule: string;
  readonly ownerName: string;
  readonly variantName: string;
  readonly shape: VariantShape;
}

export interface PatternTypeLookup {
  /** Returns all variants for a closed/open ADT, Error, ErrorSet, or RoundingMode, or null for non-sum types. */
  getVariants(ty: Ty): readonly ResolvedVariantInfo[] | null;
  /** Returns fields for a nominal StructTy, or null if not a struct. */
  getStructFields(ty: StructTy): ReadonlyMap<string, Ty> | null;
  /** Resolves an imported module prefix (e.g. `["Billing", "Ledger"]` or `["Ledger"]`) to canonical moduleName, or null. */
  resolveModulePrefix?(segments: readonly string[], span: Span): string | null;
  /** Formats a type for human-readable diagnostics. */
  formatType(ty: Ty): string;
}

export type PatternErrorCode =
  | "WildcardOnAdtForbidden"
  | "NonExhaustiveMatch"
  | "UnreachablePattern"
  | "OverlappingOrPattern"
  | "OrPatternBindingMismatch"
  | "OrPatternTypeMismatch"
  | "DuplicatePatternBinding"
  | "UnknownPatternConstructor"
  | "UnknownPatternField"
  | "DuplicatePatternField"
  | "MissingPatternField"
  | "PatternPayloadMismatch"
  | "PatternTypeMismatch";

export class PatternCompileError extends Error {
  readonly code: PatternErrorCode;
  readonly span: Span;
  readonly hint: string | null;

  constructor(code: PatternErrorCode, message: string, span: Span, hint: string | null = null) {
    const loc = `${span.start.line}:${span.start.col}`;
    const suffix = hint ? `\n  hint: ${hint}` : "";
    super(`[${code}] ${loc}: ${message}${suffix}`);
    this.name = "PatternCompileError";
    this.code = code;
    this.span = span;
    this.hint = hint;
  }
}

// ============================================================================
// Type Equality (Strict: distinguishes narrowed `D` vs unnarrowed `D~`)
// ============================================================================

export function typeEqualsStrict(a: Ty, b: Ty): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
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
    case "RoundingMode":
      return true;
    case "Decimal53":
    case "DecimalBig":
      return a.scale === (b as typeof a).scale;
    case "Domain": {
      const bd = b as DomainTy;
      return (
        a.moduleName === bd.moduleName &&
        a.name === bd.name &&
        a.unnarrowed === bd.unnarrowed
      );
    }
    case "Opaque": {
      const bo = b as OpaqueTy;
      return (
        a.moduleName === bo.moduleName &&
        a.name === bo.name &&
        a.args.length === bo.args.length &&
        a.args.every((t, i) => typeEqualsStrict(t, bo.args[i]!))
      );
    }
    case "Struct": {
      const bs = b as StructTy;
      return (
        a.moduleName === bs.moduleName &&
        a.name === bs.name &&
        a.args.length === bs.args.length &&
        a.args.every((t, i) => typeEqualsStrict(t, bs.args[i]!))
      );
    }
    case "Adt": {
      const ba = b as AdtTy;
      return (
        a.moduleName === ba.moduleName &&
        a.name === ba.name &&
        a.args.length === ba.args.length &&
        a.args.every((t, i) => typeEqualsStrict(t, ba.args[i]!))
      );
    }
    case "Error": {
      const be = b as ErrorTy;
      return a.moduleName === be.moduleName && a.name === be.name;
    }
    case "ErrorSet": {
      const bes = b as ErrorSetTy;
      return (
        a.errors.length === bes.errors.length &&
        a.errors.every((e, i) => typeEqualsStrict(e, bes.errors[i]!))
      );
    }
    case "Array":
      return typeEqualsStrict(a.element, (b as typeof a).element);
    case "Tuple": {
      const bt = b as typeof a;
      return (
        a.elements.length === bt.elements.length &&
        a.elements.every((e, i) => typeEqualsStrict(e, bt.elements[i]!))
      );
    }
    case "Record": {
      const br = b as typeof a;
      if (a.fields.size !== br.fields.size) return false;
      for (const [k, v] of a.fields) {
        const bv = br.fields.get(k);
        if (bv === undefined || !typeEqualsStrict(v, bv)) return false;
      }
      return true;
    }
    case "Fn": {
      const bf = b as typeof a;
      if (
        a.params.length !== bf.params.length ||
        !a.params.every((p, i) => typeEqualsStrict(p, bf.params[i]!)) ||
        !typeEqualsStrict(a.returnType, bf.returnType)
      ) {
        return false;
      }
      // SPEC §5.1: `fails` and `uses` are unordered sets.
      // Fast zero-alloc linear check for already-canonicalized sorted arrays; Set fallback only if unsorted.
      if (!fnFailsEqual(a.fails, bf.fails)) return false;
      if (!fnUsesEqual(a.uses, bf.uses)) return false;
      return true;
    }
    case "TypeVar":
      return a.name === (b as typeof a).name;
    case "Secret":
      return typeEqualsStrict(a.inner, (b as typeof a).inner);
  }
}

function fnFailsEqual(a: readonly ErrorTy[], b: readonly ErrorTy[]): boolean {
  if (a.length === b.length) {
    let allEq = true;
    for (let i = 0; i < a.length; i++) {
      if (a[i]!.moduleName !== b[i]!.moduleName || a[i]!.name !== b[i]!.name) {
        allEq = false;
        break;
      }
    }
    if (allEq) return true;
  }
  const aSet = new Set(a.map((e) => `${e.moduleName}.${e.name}`));
  const bSet = new Set(b.map((e) => `${e.moduleName}.${e.name}`));
  if (aSet.size !== bSet.size) return false;
  for (const k of aSet) {
    if (!bSet.has(k)) return false;
  }
  return true;
}

function fnUsesEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === b.length) {
    let allEq = true;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        allEq = false;
        break;
      }
    }
    if (allEq) return true;
  }
  const aSet = new Set(a);
  const bSet = new Set(b);
  if (aSet.size !== bSet.size) return false;
  for (const u of aSet) {
    if (!bSet.has(u)) return false;
  }
  return true;
}

export function isClosedSumType(ty: Ty): boolean {
  if (ty.kind === "Error" || ty.kind === "ErrorSet" || ty.kind === "RoundingMode") {
    return true;
  }
  if (ty.kind === "Adt") {
    return !ty.isOpen;
  }
  return false;
}

/**
 * M1: Returns true if `ty` IS a closed sum type or is a product container (Tuple / Record / Struct)
 * directly containing a closed sum type (without crossing into ADT variant payloads, so `Some(x)`
 * remains bindable while `match (color, n) { _ => ... }` / `(v, _)` / `p => ...` cannot bypass
 * the closed-ADT wildcard prohibition).
 */
export function directlyContainsClosedSum(
  ty: Ty,
  lookup: PatternTypeLookup,
  visited = new Set<string>(),
): boolean {
  if (isClosedSumType(ty)) return true;
  if (ty.kind === "Tuple") {
    return ty.elements.some((e) => directlyContainsClosedSum(e, lookup, visited));
  }
  if (ty.kind === "Record") {
    for (const v of ty.fields.values()) {
      if (directlyContainsClosedSum(v, lookup, visited)) return true;
    }
    return false;
  }
  if (ty.kind === "Struct") {
    const key = `${ty.moduleName}.${ty.name}`;
    if (visited.has(key)) return false;
    visited.add(key);
    const fields = lookup.getStructFields(ty);
    if (fields !== null) {
      for (const v of fields.values()) {
        if (directlyContainsClosedSum(v, lookup, visited)) return true;
      }
    }
    return false;
  }
  return false;
}

// ============================================================================
// Decision Tree IR (Shared by Interpreter & Z3 VC Generator)
// ============================================================================

export type AccessPath =
  | { readonly kind: "Root" }
  | { readonly kind: "TupleElem"; readonly parent: AccessPath; readonly index: number }
  | { readonly kind: "CtorArg"; readonly parent: AccessPath; readonly variant: string; readonly index: number }
  | { readonly kind: "CtorField"; readonly parent: AccessPath; readonly variant: string; readonly field: string }
  | { readonly kind: "RecordField"; readonly parent: AccessPath; readonly field: string };

export interface PatBinding {
  readonly name: string;
  readonly type: Ty;
  readonly path: AccessPath;
  readonly span: Span;
}

export type SwitchTest =
  | { readonly kind: "Ctor"; readonly ownerModule: string; readonly ownerName: string; readonly variant: string }
  | { readonly kind: "Bool"; readonly value: boolean }
  | { readonly kind: "Int"; readonly value: bigint }
  | { readonly kind: "Decimal"; readonly raw: string; readonly scale: number; readonly negative: boolean }
  | { readonly kind: "String"; readonly value: string };

export interface DecisionBranch {
  readonly test: SwitchTest;
  readonly subtree: DecisionTree;
}

export interface DecisionLeaf {
  readonly kind: "Leaf";
  readonly armIndex: number;
  readonly altIndex: number;
  readonly bindings: readonly PatBinding[];
  readonly isUnreachable: boolean;
  readonly armSpan: Span;
  readonly altSpan: Span;
}

export interface DecisionSwitch {
  readonly kind: "Switch";
  readonly path: AccessPath;
  readonly scrutineeType: Ty;
  readonly branches: readonly DecisionBranch[];
  readonly defaultBranch: DecisionTree | null;
}

export interface DecisionFail {
  readonly kind: "Fail";
  readonly missingWitness: string;
}

export type DecisionTree = DecisionLeaf | DecisionSwitch | DecisionFail;

export interface ArmBindingsInfo {
  readonly armIndex: number;
  /** Canonical bound variable names and declared types (identical across all or-alternatives). */
  readonly bindings: ReadonlyMap<string, Ty>;
  readonly altCount: number;
}

export interface CompiledMatch {
  readonly scrutineeType: Ty;
  readonly tree: DecisionTree;
  readonly armBindings: readonly ArmBindingsInfo[];
  readonly inContract: boolean;
}

// ============================================================================
// Internal Normalized (Or-Free) Typed Patterns
// ============================================================================

type NormPat =
  | { readonly kind: "Wild"; readonly type: Ty; readonly binding: { readonly name: string; readonly span: Span } | null; readonly span: Span }
  | { readonly kind: "Lit"; readonly test: SwitchTest; readonly type: Ty; readonly span: Span }
  | { readonly kind: "Tuple"; readonly elems: readonly NormPat[]; readonly type: Ty; readonly span: Span }
  | { readonly kind: "Record"; readonly fields: ReadonlyMap<string, NormPat>; readonly type: Ty; readonly span: Span }
  | {
      readonly kind: "Ctor";
      readonly ownerModule: string;
      readonly ownerName: string;
      readonly variant: string;
      readonly shapeKind: "Nullary" | "Tuple" | "Record";
      readonly tupleArgs: readonly NormPat[];
      readonly recordFields: ReadonlyMap<string, NormPat>;
      readonly type: Ty;
      readonly span: Span;
    };

function expandPatternOr(pat: Pattern): readonly Pattern[] {
  switch (pat.kind) {
    case "OrPat": {
      const out: Pattern[] = [];
      for (const alt of pat.alternatives) {
        out.push(...expandPatternOr(alt));
      }
      return out;
    }
    case "WildcardPat":
    case "VarPat":
    case "LiteralPat":
      return [pat];
    case "TuplePat": {
      const expandedElems = pat.elements.map((e) => expandPatternOr(e));
      return cartesian(expandedElems).map((elems) => ({
        kind: "TuplePat" as const,
        elements: elems,
        span: pat.span,
      }));
    }
    case "RecordPat": {
      const fieldLists = pat.fields.map((f) =>
        expandPatternOr(f.pattern).map((p): FieldPat => ({ ...f, pattern: p })),
      );
      return cartesian(fieldLists).map((fields) => ({
        kind: "RecordPat" as const,
        fields,
        hasRest: pat.hasRest,
        restSpan: pat.restSpan,
        span: pat.span,
      }));
    }
    case "ConstructorPat": {
      if (pat.payload === null) return [pat];
      if (pat.payload.kind === "Tuple") {
        const argLists = pat.payload.args.map((a) => expandPatternOr(a));
        const payloadSpan = pat.payload.span;
        return cartesian(argLists).map((args) => ({
          kind: "ConstructorPat" as const,
          path: pat.path,
          payload: { kind: "Tuple" as const, args, span: payloadSpan },
          span: pat.span,
        }));
      }
      const fieldLists = pat.payload.fields.map((f) =>
        expandPatternOr(f.pattern).map((p): FieldPat => ({ ...f, pattern: p })),
      );
      const { hasRest, restSpan, span: payloadSpan } = pat.payload;
      return cartesian(fieldLists).map((fields) => ({
        kind: "ConstructorPat" as const,
        path: pat.path,
        payload: { kind: "Record" as const, fields, hasRest, restSpan, span: payloadSpan },
        span: pat.span,
      }));
    }
  }
}

function cartesian<T>(lists: readonly (readonly T[])[]): T[][] {
  if (lists.length === 0) return [[]];
  let acc: T[][] = [[]];
  for (const list of lists) {
    const next: T[][] = [];
    for (const prefix of acc) {
      for (const item of list) {
        next.push([...prefix, item]);
      }
    }
    acc = next;
  }
  return acc;
}

function normalizeAndCheckPattern(
  pat: Pattern,
  ty: Ty,
  path: AccessPath,
  lookup: PatternTypeLookup,
  inContract: boolean,
  insideAdtPayload: boolean,
  bindingsOut: Map<string, PatBinding>,
): NormPat {
  switch (pat.kind) {
    case "OrPat":
      throw new Error("Internal error: OrPat must be expanded before normalization");

    case "WildcardPat": {
      if (
        !inContract &&
        (isClosedSumType(ty) || (!insideAdtPayload && directlyContainsClosedSum(ty, lookup)))
      ) {
        throw new PatternCompileError(
          "WildcardOnAdtForbidden",
          `Wildcard \`_\` is forbidden on closed ADT/error type (or product containing one) \`${lookup.formatType(ty)}\` in executable code`,
          pat.span,
          "Match every variant explicitly (or use `Variant { .. }` to ignore fields of a specific variant).",
        );
      }
      return { kind: "Wild", type: ty, binding: null, span: pat.span };
    }

    case "VarPat": {
      // Outside ADT payloads (root, tuple elements, struct/record fields), an unrestricted variable
      // matching a closed ADT or product containing a closed ADT cannot bypass exhaustiveness (M1).
      // Inside an ADT payload (e.g., `Some(x)`, `Fail(e)`), binding the payload variable stays allowed
      // unless sibling arms split that column on constructors (caught in `compileMatrix`).
      if (!inContract && !insideAdtPayload && directlyContainsClosedSum(ty, lookup)) {
        throw new PatternCompileError(
          "WildcardOnAdtForbidden",
          `Unrestricted catch-all pattern '${pat.name.name}' is forbidden on closed ADT/error type (or product containing one) \`${lookup.formatType(ty)}\` in executable code`,
          pat.span,
          "Match every variant explicitly instead of using a catch-all variable.",
        );
      }
      if (bindingsOut.has(pat.name.name)) {
        throw new PatternCompileError(
          "DuplicatePatternBinding",
          `Duplicate pattern variable '${pat.name.name}' in the same pattern`,
          pat.span,
        );
      }
      bindingsOut.set(pat.name.name, {
        name: pat.name.name,
        type: ty,
        path,
        span: pat.span,
      });
      return {
        kind: "Wild",
        type: ty,
        binding: { name: pat.name.name, span: pat.span },
        span: pat.span,
      };
    }

    case "LiteralPat": {
      const lit = pat.literal;
      if (lit.kind === "Bool") {
        if (ty.kind !== "Bool") {
          throw new PatternCompileError(
            "PatternTypeMismatch",
            `Boolean pattern cannot match type \`${lookup.formatType(ty)}\``,
            pat.span,
          );
        }
        return { kind: "Lit", test: { kind: "Bool", value: lit.value }, type: ty, span: pat.span };
      }
      if (lit.kind === "String") {
        if (ty.kind !== "Text") {
          throw new PatternCompileError(
            "PatternTypeMismatch",
            `Text literal pattern cannot match type \`${lookup.formatType(ty)}\``,
            pat.span,
          );
        }
        return { kind: "Lit", test: { kind: "String", value: lit.value }, type: ty, span: pat.span };
      }
      if (lit.kind === "Int") {
        const isIntCompatible =
          ty.kind === "Int" ||
          ty.kind === "Int32" ||
          ty.kind === "WrapInt32" ||
          ty.kind === "BigInt" ||
          (ty.kind === "Domain" &&
            (ty.base.kind === "Int" || ty.base.kind === "Int32" || ty.base.kind === "BigInt"));
        if (!isIntCompatible) {
          throw new PatternCompileError(
            "PatternTypeMismatch",
            `Integer literal pattern cannot match type \`${lookup.formatType(ty)}\``,
            pat.span,
          );
        }
        const rawVal = BigInt(lit.raw.replaceAll("_", ""));
        const value = lit.negative ? -rawVal : rawVal;
        // Enforce representation & nominal bounds on integer literal patterns
        if (ty.kind === "Int" && (value < MIN_SAFE_INT_BIG || value > MAX_SAFE_INT_BIG)) {
          throw new PatternCompileError(
            "PatternTypeMismatch",
            `Integer literal pattern ${value} exceeds 53-bit Int bounds`,
            pat.span,
          );
        }
        if (ty.kind === "Int32" && (value < MIN_INT32_BIG || value > MAX_INT32_BIG)) {
          throw new PatternCompileError(
            "PatternTypeMismatch",
            `Integer literal pattern ${value} exceeds 32-bit Int32 bounds`,
            pat.span,
          );
        }
        if (ty.kind === "WrapInt32" && (value < MIN_INT32_BIG || value > 4_294_967_295n)) {
          throw new PatternCompileError(
            "PatternTypeMismatch",
            `Integer literal pattern ${value} exceeds 32-bit WrapInt32 range`,
            pat.span,
          );
        }
        if (ty.kind === "Domain") {
          if (ty.base.kind === "Int" && (value < MIN_SAFE_INT_BIG || value > MAX_SAFE_INT_BIG)) {
            throw new PatternCompileError(
              "PatternTypeMismatch",
              `Integer literal pattern ${value} exceeds 53-bit Int bounds for \`${ty.name}\``,
              pat.span,
            );
          }
          if (ty.base.kind === "Int32" && (value < MIN_INT32_BIG || value > MAX_INT32_BIG)) {
            throw new PatternCompileError(
              "PatternTypeMismatch",
              `Integer literal pattern ${value} exceeds 32-bit Int32 bounds for \`${ty.name}\``,
              pat.span,
            );
          }
          if (!ty.unnarrowed && (value < ty.min || value > ty.max)) {
            throw new PatternCompileError(
              "PatternTypeMismatch",
              `Integer literal pattern ${value} is outside nominal bounds ${ty.min}..=${ty.max} of domain \`${ty.name}\``,
              pat.span,
            );
          }
        }
        return { kind: "Lit", test: { kind: "Int", value }, type: ty, span: pat.span };
      }
      // Decimal literal
      const decScale =
        ty.kind === "Decimal53" || ty.kind === "DecimalBig"
          ? ty.scale
          : ty.kind === "Domain" && (ty.base.kind === "Decimal53" || ty.base.kind === "DecimalBig")
            ? ty.base.scale
            : null;
      if (decScale === null || decScale !== lit.scale) {
        throw new PatternCompileError(
          "PatternTypeMismatch",
          `Decimal literal pattern (scale ${lit.scale}) cannot match type \`${lookup.formatType(ty)}\``,
          pat.span,
        );
      }
      const withoutD = lit.raw.slice(0, -1).replaceAll("_", "");
      const [intPart, fracPart] = withoutD.split(".");
      const rawScaled = BigInt(`${intPart ?? "0"}${fracPart ?? ""}`);
      const scaled = lit.negative ? -rawScaled : rawScaled;
      if (
        (ty.kind === "Decimal53" || (ty.kind === "Domain" && ty.base.kind === "Decimal53")) &&
        (scaled < MIN_SAFE_INT_BIG || scaled > MAX_SAFE_INT_BIG)
      ) {
        throw new PatternCompileError(
          "PatternTypeMismatch",
          `Decimal literal pattern '${lit.raw}' exceeds 53-bit Decimal53 range`,
          pat.span,
        );
      }
      if (ty.kind === "Domain" && !ty.unnarrowed && (scaled < ty.min || scaled > ty.max)) {
        throw new PatternCompileError(
          "PatternTypeMismatch",
          `Decimal literal pattern '${lit.raw}' is outside nominal bounds of domain \`${ty.name}\``,
          pat.span,
        );
      }
      return {
        kind: "Lit",
        test: { kind: "Decimal", raw: lit.raw, scale: lit.scale, negative: lit.negative },
        type: ty,
        span: pat.span,
      };
    }

    case "TuplePat": {
      if (pat.elements.length === 0) {
        if (ty.kind !== "Unit") {
          throw new PatternCompileError(
            "PatternTypeMismatch",
            `Unit pattern \`()\` cannot match type \`${lookup.formatType(ty)}\``,
            pat.span,
          );
        }
        return { kind: "Tuple", elems: [], type: ty, span: pat.span };
      }
      if (ty.kind !== "Tuple" || ty.elements.length !== pat.elements.length) {
        throw new PatternCompileError(
          "PatternTypeMismatch",
          `Tuple pattern of length ${pat.elements.length} cannot match type \`${lookup.formatType(ty)}\``,
          pat.span,
        );
      }
      const elems = pat.elements.map((elem, i) =>
        normalizeAndCheckPattern(
          elem,
          ty.elements[i]!,
          { kind: "TupleElem", parent: path, index: i },
          lookup,
          inContract,
          insideAdtPayload,
          bindingsOut,
        ),
      );
      return { kind: "Tuple", elems, type: ty, span: pat.span };
    }

    case "RecordPat": {
      if (ty.kind !== "Record") {
        throw new PatternCompileError(
          "PatternTypeMismatch",
          `Anonymous record pattern cannot match type \`${lookup.formatType(ty)}\``,
          pat.span,
        );
      }
      const fields = normalizeRecordFieldPatterns(
        pat.fields,
        pat.hasRest,
        ty.fields,
        (field) => ({ kind: "RecordField", parent: path, field }),
        lookup,
        inContract,
        insideAdtPayload,
        bindingsOut,
        pat.span,
      );
      return { kind: "Record", fields, type: ty, span: pat.span };
    }

    case "ConstructorPat": {
      // Nominal Struct destructuring pattern: `Account { id, balance, .. }`
      if (ty.kind === "Struct") {
        const segNames = pat.path.segments.map((s) => s.name);
        const leaf = segNames[segNames.length - 1]!;
        if (leaf !== ty.name) {
          throw new PatternCompileError(
            "UnknownPatternConstructor",
            `Struct pattern '${segNames.join(".")}' does not match expected struct \`${ty.name}\``,
            pat.span,
          );
        }
        // Validate module qualifier on qualified struct patterns (reject `Nope.Zed.T { v }` for `A.X.T`)
        if (segNames.length >= 2) {
          const modSegs = segNames.slice(0, -1);
          const resolvedMod = lookup.resolveModulePrefix
            ? lookup.resolveModulePrefix(modSegs, pat.path.span)
            : modSegs.join(".");
          if (resolvedMod !== ty.moduleName) {
            throw new PatternCompileError(
              "UnknownPatternConstructor",
              `Struct pattern '${segNames.join(".")}' module qualifier does not match \`${ty.moduleName}.${ty.name}\``,
              pat.path.span,
            );
          }
        }
        const structFields = lookup.getStructFields(ty);
        if (structFields === null) {
          throw new PatternCompileError(
            "UnknownPatternConstructor",
            `Unknown struct type \`${ty.name}\``,
            pat.span,
          );
        }
        if (pat.payload === null || pat.payload.kind !== "Record") {
          throw new PatternCompileError(
            "PatternPayloadMismatch",
            `Struct '${ty.name}' must be destructured with record braces \`${ty.name} { ... }\``,
            pat.span,
          );
        }
        const fields = normalizeRecordFieldPatterns(
          pat.payload.fields,
          pat.payload.hasRest,
          structFields,
          (field) => ({ kind: "RecordField", parent: path, field }),
          lookup,
          inContract,
          insideAdtPayload,
          bindingsOut,
          pat.span,
        );
        return { kind: "Record", fields, type: ty, span: pat.span };
      }

      const variants = lookup.getVariants(ty);
      if (variants === null) {
        throw new PatternCompileError(
          "PatternTypeMismatch",
          `Constructor pattern '${pat.path.segments.map((s) => s.name).join(".")}' cannot match non-ADT type \`${lookup.formatType(ty)}\``,
          pat.span,
        );
      }

      const segNames = pat.path.segments.map((s) => s.name);
      const leaf = segNames[segNames.length - 1]!;
      const ownerSeg = segNames.length >= 2 ? segNames[segNames.length - 2]! : null;
      const modPrefix = segNames.length >= 3 ? segNames.slice(0, -2).join(".") : null;

      const matching = variants.filter((v) => {
        if (v.variantName !== leaf) return false;
        if (ownerSeg !== null && v.ownerName !== ownerSeg) return false;
        if (modPrefix !== null) {
          const modLeaf = v.ownerModule.split(".").pop() ?? v.ownerModule;
          if (v.ownerModule !== modPrefix && modLeaf !== modPrefix) return false;
        }
        return true;
      });
      if (matching.length === 0) {
        throw new PatternCompileError(
          "UnknownPatternConstructor",
          `Unknown variant '${segNames.join(".")}' for type \`${lookup.formatType(ty)}\``,
          pat.span,
        );
      }
      if (matching.length > 1) {
        throw new PatternCompileError(
          "UnknownPatternConstructor",
          `Ambiguous variant '${segNames.join(".")}' in error/sum type \`${lookup.formatType(ty)}\`; qualify with module and type name`,
          pat.span,
        );
      }

      const variantInfo = matching[0]!;
      const shape = variantInfo.shape;

      if (shape.kind === "Nullary") {
        if (pat.payload !== null) {
          throw new PatternCompileError(
            "PatternPayloadMismatch",
            `Variant '${variantInfo.variantName}' takes no payload`,
            pat.span,
          );
        }
        return {
          kind: "Ctor",
          ownerModule: variantInfo.ownerModule,
          ownerName: variantInfo.ownerName,
          variant: variantInfo.variantName,
          shapeKind: "Nullary",
          tupleArgs: [],
          recordFields: new Map(),
          type: ty,
          span: pat.span,
        };
      }

      if (shape.kind === "Tuple") {
        if (pat.payload === null || pat.payload.kind !== "Tuple") {
          throw new PatternCompileError(
            "PatternPayloadMismatch",
            `Variant '${variantInfo.variantName}' expects ${shape.types.length} positional payload pattern(s)`,
            pat.span,
          );
        }
        if (pat.payload.args.length !== shape.types.length) {
          throw new PatternCompileError(
            "PatternPayloadMismatch",
            `Variant '${variantInfo.variantName}' expects ${shape.types.length} argument(s), got ${pat.payload.args.length}`,
            pat.span,
          );
        }
        const tupleArgs = pat.payload.args.map((arg, i) =>
          normalizeAndCheckPattern(
            arg,
            shape.types[i]!,
            { kind: "CtorArg", parent: path, variant: variantInfo.variantName, index: i },
            lookup,
            inContract,
            true,
            bindingsOut,
          ),
        );
        return {
          kind: "Ctor",
          ownerModule: variantInfo.ownerModule,
          ownerName: variantInfo.ownerName,
          variant: variantInfo.variantName,
          shapeKind: "Tuple",
          tupleArgs,
          recordFields: new Map(),
          type: ty,
          span: pat.span,
        };
      }

      // Record variant
      if (pat.payload === null || pat.payload.kind !== "Record") {
        throw new PatternCompileError(
          "PatternPayloadMismatch",
          `Variant '${variantInfo.variantName}' expects record payload \`{ ... }\``,
          pat.span,
        );
      }
      const recordFields = normalizeRecordFieldPatterns(
        pat.payload.fields,
        pat.payload.hasRest,
        shape.fields,
        (field) => ({ kind: "CtorField", parent: path, variant: variantInfo.variantName, field }),
        lookup,
        inContract,
        true,
        bindingsOut,
        pat.span,
      );
      return {
        kind: "Ctor",
        ownerModule: variantInfo.ownerModule,
        ownerName: variantInfo.ownerName,
        variant: variantInfo.variantName,
        shapeKind: "Record",
        tupleArgs: [],
        recordFields,
        type: ty,
        span: pat.span,
      };
    }
  }
}

function normalizeRecordFieldPatterns(
  fieldPats: readonly FieldPat[],
  hasRest: boolean,
  declaredFields: ReadonlyMap<string, Ty>,
  makePath: (field: string) => AccessPath,
  lookup: PatternTypeLookup,
  inContract: boolean,
  insideAdtPayload: boolean,
  bindingsOut: Map<string, PatBinding>,
  wholeSpan: Span,
): Map<string, NormPat> {
  const seen = new Set<string>();
  const out = new Map<string, NormPat>();

  for (const fp of fieldPats) {
    if (seen.has(fp.name.name)) {
      throw new PatternCompileError(
        "DuplicatePatternField",
        `Duplicate field '${fp.name.name}' in pattern`,
        fp.span,
      );
    }
    const fieldTy = declaredFields.get(fp.name.name);
    if (fieldTy === undefined) {
      throw new PatternCompileError(
        "UnknownPatternField",
        `Unknown field '${fp.name.name}' in pattern`,
        fp.name.span,
      );
    }
    seen.add(fp.name.name);
    out.set(
      fp.name.name,
      normalizeAndCheckPattern(
        fp.pattern,
        fieldTy,
        makePath(fp.name.name),
        lookup,
        inContract,
        insideAdtPayload,
        bindingsOut,
      ),
    );
  }

  if (!hasRest) {
    for (const [name] of declaredFields) {
      if (!seen.has(name)) {
        throw new PatternCompileError(
          "MissingPatternField",
          `Missing field '${name}' in record pattern (add '${name}' or end with \`..\`)`,
          wholeSpan,
        );
      }
    }
  } else {
    // Note: `{ .. }` on a struct (NOT an ADT variant payload) ignores fields; if an ignored struct
    // field directly contains a closed sum, reject unless inside an ADT variant payload (`Variant { .. }`)!
    for (const [name, fieldTy] of declaredFields) {
      if (!seen.has(name)) {
        if (!inContract && !insideAdtPayload && directlyContainsClosedSum(fieldTy, lookup)) {
          throw new PatternCompileError(
            "WildcardOnAdtForbidden",
            `Struct rest pattern \`..\` cannot ignore field '${name}' of closed ADT/error type \`${lookup.formatType(fieldTy)}\` in executable code`,
            wholeSpan,
          );
        }
        out.set(name, { kind: "Wild", type: fieldTy, binding: null, span: wholeSpan });
      }
    }
  }

  return out;
}

// ============================================================================
// Pairwise Overlap Detection for Or-Pattern Alternatives
// ============================================================================

function switchTestEquals(a: SwitchTest, b: SwitchTest): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "Ctor": {
      const bc = b as typeof a;
      return a.ownerModule === bc.ownerModule && a.ownerName === bc.ownerName && a.variant === bc.variant;
    }
    case "Bool":
      return a.value === (b as typeof a).value;
    case "Int":
      return a.value === (b as typeof a).value;
    case "String":
      return a.value === (b as typeof a).value;
    case "Decimal": {
      const bd = b as typeof a;
      return a.scale === bd.scale && normalizeDecimalKey(a) === normalizeDecimalKey(bd);
    }
  }
}

function normalizeDecimalKey(d: { raw: string; scale: number; negative: boolean }): string {
  const withoutD = d.raw.slice(0, -1).replaceAll("_", "");
  const [intPart, fracPart] = withoutD.split(".");
  const scaled = BigInt(`${intPart ?? "0"}${fracPart ?? ""}`);
  const signed = d.negative && scaled !== 0n ? -scaled : scaled;
  return `${signed}e-${d.scale}`;
}

function switchTestKey(t: SwitchTest): string {
  switch (t.kind) {
    case "Ctor":
      return `Ctor:${t.ownerModule}.${t.ownerName}.${t.variant}`;
    case "Bool":
      return `Bool:${t.value}`;
    case "Int":
      return `Int:${t.value}`;
    case "String":
      return `Str:${t.value}`;
    case "Decimal":
      return `Dec:${normalizeDecimalKey(t)}`;
  }
}

function patternsOverlap(a: NormPat, b: NormPat): boolean {
  if (a.kind === "Wild" || b.kind === "Wild") return true;
  if (a.kind !== b.kind) return false;

  switch (a.kind) {
    case "Lit":
      return switchTestEquals(a.test, (b as typeof a).test);
    case "Tuple": {
      const bt = b as typeof a;
      return (
        a.elems.length === bt.elems.length &&
        a.elems.every((e, i) => patternsOverlap(e, bt.elems[i]!))
      );
    }
    case "Record": {
      const br = b as typeof a;
      for (const [k, v] of a.fields) {
        const bv = br.fields.get(k);
        if (bv !== undefined && !patternsOverlap(v, bv)) return false;
      }
      return true;
    }
    case "Ctor": {
      const bc = b as typeof a;
      if (a.ownerModule !== bc.ownerModule || a.ownerName !== bc.ownerName || a.variant !== bc.variant) return false;
      if (a.shapeKind === "Tuple") {
        return a.tupleArgs.every((arg, i) => patternsOverlap(arg, bc.tupleArgs[i]!));
      }
      if (a.shapeKind === "Record") {
        for (const [k, v] of a.recordFields) {
          const bv = bc.recordFields.get(k);
          if (bv !== undefined && !patternsOverlap(v, bv)) return false;
        }
      }
      return true;
    }
  }
}

// ============================================================================
// Pattern Matrix -> DecisionTree Compiler (Maranget Specialization)
// ============================================================================

interface MatrixColumn {
  readonly path: AccessPath;
  readonly type: Ty;
}

interface MatrixRow {
  readonly patterns: readonly NormPat[];
  readonly armIndex: number;
  readonly altIndex: number;
  readonly bindings: readonly PatBinding[];
  readonly isUnreachable: boolean;
  readonly armSpan: Span;
  readonly altSpan: Span;
}

function compileMatrix(
  cols: readonly MatrixColumn[],
  rows: readonly MatrixRow[],
  lookup: PatternTypeLookup,
  reachedAlts: Set<string>,
  inContract: boolean,
): DecisionTree {
  if (rows.length === 0) {
    return { kind: "Fail", missingWitness: cols.length === 0 ? "_" : defaultWitnessForType(cols[0]!.type, lookup) };
  }

  const firstRow = rows[0]!;
  // Find first column where the first row is non-wildcard
  let splitCol = firstRow.patterns.findIndex((p) => p.kind !== "Wild");
  if (splitCol === -1) {
    // First row matches unconditionally!
    reachedAlts.add(`${firstRow.armIndex}:${firstRow.altIndex}`);
    return {
      kind: "Leaf",
      armIndex: firstRow.armIndex,
      altIndex: firstRow.altIndex,
      bindings: firstRow.bindings,
      isUnreachable: firstRow.isUnreachable,
      armSpan: firstRow.armSpan,
      altSpan: firstRow.altSpan,
    };
  }

  // Better heuristic: pick the leftmost column that has ANY non-wild pattern across all rows,
  // preferring `splitCol` so earlier columns are tested left-to-right.
  const col = cols[splitCol]!;
  const colPats = rows.map((r) => r.patterns[splitCol]!);

  // Enforce closed-ADT var-bypass ban on sub-columns too: if a closed ADT/error column
  // is being split on constructors, no row in executable code may catch-all with VarPat!
  if (!inContract && isClosedSumType(col.type)) {
    for (const p of colPats) {
      if (p.kind === "Wild") {
        throw new PatternCompileError(
          "WildcardOnAdtForbidden",
          p.binding
            ? `Unrestricted catch-all pattern '${p.binding.name}' cannot bypass exhaustiveness on closed ADT/error \`${lookup.formatType(col.type)}\``
            : `Wildcard \`_\` is forbidden on closed ADT/error \`${lookup.formatType(col.type)}\` in executable code`,
          p.span,
        );
      }
    }
  }

  // 1. Tuple decomposition (single constructor, no runtime switch needed)
  if (col.type.kind === "Tuple" || col.type.kind === "Unit") {
    const elemTypes = col.type.kind === "Tuple" ? col.type.elements : [];
    const newCols: MatrixColumn[] = [
      ...cols.slice(0, splitCol),
      ...elemTypes.map((t, i) => ({
        path: { kind: "TupleElem" as const, parent: col.path, index: i },
        type: t,
      })),
      ...cols.slice(splitCol + 1),
    ];
    const newRows: MatrixRow[] = rows.map((r) => {
      const p = r.patterns[splitCol]!;
      const expanded: NormPat[] =
        p.kind === "Tuple"
          ? [...p.elems]
          : elemTypes.map((t) => ({ kind: "Wild" as const, type: t, binding: null, span: p.span }));
      return {
        ...r,
        patterns: [...r.patterns.slice(0, splitCol), ...expanded, ...r.patterns.slice(splitCol + 1)],
      };
    });
    return compileMatrix(newCols, newRows, lookup, reachedAlts, inContract);
  }

  // 2. Record / Struct decomposition (single constructor, no runtime switch needed)
  if (col.type.kind === "Record" || col.type.kind === "Struct") {
    const fieldMap =
      col.type.kind === "Record" ? col.type.fields : lookup.getStructFields(col.type);
    const fieldEntries = fieldMap ? [...fieldMap.entries()] : [];
    const newCols: MatrixColumn[] = [
      ...cols.slice(0, splitCol),
      ...fieldEntries.map(([name, t]) => ({
        path: { kind: "RecordField" as const, parent: col.path, field: name },
        type: t,
      })),
      ...cols.slice(splitCol + 1),
    ];
    const newRows: MatrixRow[] = rows.map((r) => {
      const p = r.patterns[splitCol]!;
      const expanded: NormPat[] =
        p.kind === "Record"
          ? fieldEntries.map(
              ([name, t]) =>
                p.fields.get(name) ?? { kind: "Wild" as const, type: t, binding: null, span: p.span },
            )
          : fieldEntries.map(([, t]) => ({
              kind: "Wild" as const,
              type: t,
              binding: null,
              span: p.span,
            }));
      return {
        ...r,
        patterns: [...r.patterns.slice(0, splitCol), ...expanded, ...r.patterns.slice(splitCol + 1)],
      };
    });
    return compileMatrix(newCols, newRows, lookup, reachedAlts, inContract);
  }

  // 3. Bool switch (complete signature: {true, false})
  if (col.type.kind === "Bool") {
    const branches: DecisionBranch[] = [];
    for (const val of [true, false]) {
      const test: SwitchTest = { kind: "Bool", value: val };
      const specRows = specializeLitRows(rows, splitCol, test);
      const specCols = [...cols.slice(0, splitCol), ...cols.slice(splitCol + 1)];
      const subtree =
        specRows.length === 0
          ? ({ kind: "Fail", missingWitness: String(val) } as const)
          : compileMatrix(specCols, specRows, lookup, reachedAlts, inContract);
      branches.push({ test, subtree });
    }
    return {
      kind: "Switch",
      path: col.path,
      scrutineeType: col.type,
      branches,
      defaultBranch: null,
    };
  }

  // 4. Sum type switch (Closed ADT / Error / ErrorSet / RoundingMode / Open ADT)
  // Pre-bucket rows once in O(R) so specializing across V variants runs in O(V + R) rather than O(V * R).
  const variants = lookup.getVariants(col.type);
  if (variants !== null) {
    const isClosed = isClosedSumType(col.type);
    const ctorBuckets = new Map<string, { readonly idx: number; readonly row: MatrixRow }[]>();
    const wildRows: { readonly idx: number; readonly row: MatrixRow }[] = [];

    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx]!;
      const p = r.patterns[splitCol]!;
      if (p.kind === "Wild") {
        wildRows.push({ idx, row: r });
      } else if (p.kind === "Ctor") {
        const key = `${p.ownerModule}\0${p.ownerName}\0${p.variant}`;
        let bucket = ctorBuckets.get(key);
        if (bucket === undefined) {
          bucket = [];
          ctorBuckets.set(key, bucket);
        }
        bucket.push({ idx, row: r });
      }
    }

    const branches: DecisionBranch[] = [];

    for (const v of variants) {
      const test: SwitchTest = {
        kind: "Ctor",
        ownerModule: v.ownerModule,
        ownerName: v.ownerName,
        variant: v.variantName,
      };
      const subCols: MatrixColumn[] =
        v.shape.kind === "Nullary"
          ? []
          : v.shape.kind === "Tuple"
            ? v.shape.types.map((t, i) => ({
                path: { kind: "CtorArg" as const, parent: col.path, variant: v.variantName, index: i },
                type: t,
              }))
            : [...v.shape.fields.entries()].map(([name, t]) => ({
                path: { kind: "CtorField" as const, parent: col.path, variant: v.variantName, field: name },
                type: t,
              }));

      const bucketKey = `${v.ownerModule}\0${v.ownerName}\0${v.variantName}`;
      const matchedCtor = ctorBuckets.get(bucketKey) ?? [];
      const specRows = specializeBucketedCtorRows(matchedCtor, wildRows, splitCol, v);
      const specCols = [...cols.slice(0, splitCol), ...subCols, ...cols.slice(splitCol + 1)];

      let subtree: DecisionTree;
      if (specRows.length === 0) {
        const witness =
          v.shape.kind === "Nullary"
            ? v.variantName
            : v.shape.kind === "Tuple"
              ? `${v.variantName}(${v.shape.types.map(() => "_").join(", ")})`
              : `${v.variantName} { .. }`;
        subtree = { kind: "Fail", missingWitness: witness };
      } else {
        subtree = compileMatrix(specCols, specRows, lookup, reachedAlts, inContract);
      }
      branches.push({ test, subtree });
    }

    if (isClosed) {
      return {
        kind: "Switch",
        path: col.path,
        scrutineeType: col.type,
        branches,
        defaultBranch: null,
      };
    }

    // `open type`: unknown future wire variants fall into defaultBranch
    const defaultRows = wildRows.map(({ row: r }) => ({
      ...r,
      patterns: [...r.patterns.slice(0, splitCol), ...r.patterns.slice(splitCol + 1)],
    }));
    const defaultCols = [...cols.slice(0, splitCol), ...cols.slice(splitCol + 1)];
    const defaultBranch: DecisionTree =
      defaultRows.length === 0
        ? { kind: "Fail", missingWitness: `_ (future variant of open type ${lookup.formatType(col.type)})` }
        : compileMatrix(defaultCols, defaultRows, lookup, reachedAlts, inContract);

    return {
      kind: "Switch",
      path: col.path,
      scrutineeType: col.type,
      branches,
      defaultBranch,
    };
  }

  // 5. Open primitive literal switch (Int, Decimal, Text, Domain over numeric)
  const seenTests = new Map<string, SwitchTest>();
  for (const r of rows) {
    const p = r.patterns[splitCol]!;
    if (p.kind === "Lit") {
      const key = switchTestKey(p.test);
      if (!seenTests.has(key)) {
        seenTests.set(key, p.test);
      }
    }
  }

  const nextCols = [...cols.slice(0, splitCol), ...cols.slice(splitCol + 1)];
  const branches: DecisionBranch[] = [];
  for (const test of seenTests.values()) {
    const specRows = specializeLitRows(rows, splitCol, test);
    const subtree = compileMatrix(nextCols, specRows, lookup, reachedAlts, inContract);
    branches.push({ test, subtree });
  }

  const defaultRows = rows
    .filter((r) => r.patterns[splitCol]!.kind === "Wild")
    .map((r) => ({
      ...r,
      patterns: [...r.patterns.slice(0, splitCol), ...r.patterns.slice(splitCol + 1)],
    }));

  const defaultBranch: DecisionTree =
    defaultRows.length === 0
      ? { kind: "Fail", missingWitness: defaultWitnessForType(col.type, lookup) }
      : compileMatrix(nextCols, defaultRows, lookup, reachedAlts, inContract);

  return {
    kind: "Switch",
    path: col.path,
    scrutineeType: col.type,
    branches,
    defaultBranch,
  };
}

function specializeLitRows(
  rows: readonly MatrixRow[],
  splitCol: number,
  test: SwitchTest,
): MatrixRow[] {
  const out: MatrixRow[] = [];
  for (const r of rows) {
    const p = r.patterns[splitCol]!;
    if (p.kind === "Wild" || (p.kind === "Lit" && switchTestEquals(p.test, test))) {
      out.push({
        ...r,
        patterns: [...r.patterns.slice(0, splitCol), ...r.patterns.slice(splitCol + 1)],
      });
    }
  }
  return out;
}

/**
 * Two-pointer merge of bucketed constructor rows and wildcard rows preserving exact row order
 * in O(|ctorBucket| + |wildRows|).
 */
function specializeBucketedCtorRows(
  ctorEntries: readonly { readonly idx: number; readonly row: MatrixRow }[],
  wildEntries: readonly { readonly idx: number; readonly row: MatrixRow }[],
  splitCol: number,
  v: ResolvedVariantInfo,
): MatrixRow[] {
  if (ctorEntries.length === 0 && wildEntries.length === 0) return [];
  const out: MatrixRow[] = [];
  const fieldEntries = v.shape.kind === "Record" ? [...v.shape.fields.entries()] : [];

  const emitCtor = (r: MatrixRow): void => {
    const p = r.patterns[splitCol]! as Extract<NormPat, { kind: "Ctor" }>;
    const subs: NormPat[] =
      v.shape.kind === "Nullary"
        ? []
        : v.shape.kind === "Tuple"
          ? [...p.tupleArgs]
          : fieldEntries.map(
              ([name, t]) =>
                p.recordFields.get(name) ?? { kind: "Wild" as const, type: t, binding: null, span: p.span },
            );
    out.push({
      ...r,
      patterns: [...r.patterns.slice(0, splitCol), ...subs, ...r.patterns.slice(splitCol + 1)],
    });
  };

  const emitWild = (r: MatrixRow): void => {
    const p = r.patterns[splitCol]!;
    const wilds: NormPat[] =
      v.shape.kind === "Nullary"
        ? []
        : v.shape.kind === "Tuple"
          ? v.shape.types.map((t) => ({ kind: "Wild" as const, type: t, binding: null, span: p.span }))
          : fieldEntries.map(([, t]) => ({ kind: "Wild" as const, type: t, binding: null, span: p.span }));
    out.push({
      ...r,
      patterns: [...r.patterns.slice(0, splitCol), ...wilds, ...r.patterns.slice(splitCol + 1)],
    });
  };

  let ci = 0;
  let wi = 0;
  while (ci < ctorEntries.length && wi < wildEntries.length) {
    if (ctorEntries[ci]!.idx < wildEntries[wi]!.idx) {
      emitCtor(ctorEntries[ci]!.row);
      ci += 1;
    } else {
      emitWild(wildEntries[wi]!.row);
      wi += 1;
    }
  }
  while (ci < ctorEntries.length) {
    emitCtor(ctorEntries[ci]!.row);
    ci += 1;
  }
  while (wi < wildEntries.length) {
    emitWild(wildEntries[wi]!.row);
    wi += 1;
  }
  return out;
}

function defaultWitnessForType(ty: Ty, lookup: PatternTypeLookup): string {
  if (ty.kind === "Bool") return "true | false";
  const variants = lookup.getVariants(ty);
  if (variants && variants.length > 0) {
    return variants.map((v) => v.variantName).join(" | ");
  }
  return `_ (${lookup.formatType(ty)})`;
}

function collectMissingWitnesses(tree: DecisionTree, out: string[]): void {
  switch (tree.kind) {
    case "Fail":
      out.push(tree.missingWitness);
      return;
    case "Leaf":
      return;
    case "Switch":
      for (const b of tree.branches) {
        collectMissingWitnesses(b.subtree, out);
      }
      if (tree.defaultBranch !== null) {
        collectMissingWitnesses(tree.defaultBranch, out);
      }
  }
}

// ============================================================================
// Public Entrypoint: Compile Match Arms to Shared Typed DecisionTree
// ============================================================================

export function compileMatch(
  scrutineeType: Ty,
  arms: readonly MatchArm[],
  matchSpan: Span,
  lookup: PatternTypeLookup,
  inContract: boolean,
): CompiledMatch {
  // Empty sum type `Never` is exhaustively matched by 0 arms.
  if (scrutineeType.kind === "Never" && arms.length === 0) {
    return {
      scrutineeType,
      tree: {
        kind: "Switch",
        path: { kind: "Root" },
        scrutineeType,
        branches: [],
        defaultBranch: null,
      },
      armBindings: [],
      inContract,
    };
  }

  const rows: MatrixRow[] = [];
  const armBindings: ArmBindingsInfo[] = [];
  const allAltSpans = new Map<string, Span>();

  for (let armIndex = 0; armIndex < arms.length; armIndex++) {
    const arm = arms[armIndex]!;
    const expanded = expandPatternOr(arm.pattern);
    const normalizedAlts: { pat: NormPat; bindings: Map<string, PatBinding>; span: Span }[] = [];

    for (let altIndex = 0; altIndex < expanded.length; altIndex++) {
      const altPat = expanded[altIndex]!;
      const bindingsMap = new Map<string, PatBinding>();
      const norm = normalizeAndCheckPattern(
        altPat,
        scrutineeType,
        { kind: "Root" },
        lookup,
        inContract,
        false,
        bindingsMap,
      );
      normalizedAlts.push({ pat: norm, bindings: bindingsMap, span: altPat.span });
    }

    // Validate or-pattern invariants across all alternatives of this arm (SPEC §2.2.6)
    const canonicalBindings = new Map<string, Ty>();
    const firstAlt = normalizedAlts[0]!;
    for (const [name, b] of firstAlt.bindings) {
      canonicalBindings.set(name, b.type);
    }

    if (normalizedAlts.length > 1) {
      for (let j = 1; j < normalizedAlts.length; j++) {
        const alt = normalizedAlts[j]!;
        // 1. Exact same set of bound variable names
        for (const [name, expectedTy] of canonicalBindings) {
          const actual = alt.bindings.get(name);
          if (actual === undefined) {
            throw new PatternCompileError(
              "OrPatternBindingMismatch",
              `Or-pattern alternative is missing variable binding '${name}' bound in another alternative`,
              alt.span,
              "Every alternative in an or-pattern (`A | B`) must bind identical variable names at identical declared types.",
            );
          }
          // 2. Exact identical declared types (NEVER joining narrowed vs unnarrowed domains!)
          if (!typeEqualsStrict(expectedTy, actual.type)) {
            throw new PatternCompileError(
              "OrPatternTypeMismatch",
              `Or-pattern variable '${name}' has type \`${lookup.formatType(actual.type)}\`, which differs from \`${lookup.formatType(expectedTy)}\` in another alternative`,
              actual.span,
              "All alternatives of an or-pattern must bind each variable at identical declared types (never mixing narrowed and unnarrowed domains).",
            );
          }
        }
        for (const [name, actual] of alt.bindings) {
          if (!canonicalBindings.has(name)) {
            throw new PatternCompileError(
              "OrPatternBindingMismatch",
              `Or-pattern alternative binds variable '${name}' which is not bound in all alternatives`,
              actual.span,
            );
          }
        }
      }

      // 3. Bucketed overlap check within the same arm: O(k) for disjoint Ctor/Lit or-patterns!
      const altBuckets = new Map<string, { readonly pat: NormPat; readonly span: Span }[]>();
      const unbucketed: { readonly pat: NormPat; readonly span: Span }[] = [];

      for (const alt of normalizedAlts) {
        if (alt.pat.kind === "Wild") {
          // A wildcard overlaps with every other alternative in this arm
          const other = normalizedAlts.find((o) => o !== alt)!;
          throw new PatternCompileError(
            "OverlappingOrPattern",
            "Overlapping alternatives within the same or-pattern arm are forbidden",
            mergeSpan(alt.span, other.span),
            "Make alternatives within `A | B` mutually disjoint.",
          );
        }
        if (alt.pat.kind === "Ctor") {
          const key = `C:${alt.pat.ownerModule}\0${alt.pat.ownerName}\0${alt.pat.variant}`;
          let bucket = altBuckets.get(key);
          if (bucket === undefined) {
            bucket = [];
            altBuckets.set(key, bucket);
          }
          bucket.push(alt);
        } else if (alt.pat.kind === "Lit") {
          const key = `L:${switchTestKey(alt.pat.test)}`;
          let bucket = altBuckets.get(key);
          if (bucket === undefined) {
            bucket = [];
            altBuckets.set(key, bucket);
          }
          bucket.push(alt);
        } else {
          unbucketed.push(alt);
        }
      }

      for (const bucket of altBuckets.values()) {
        for (let j = 0; j < bucket.length; j++) {
          for (let k = j + 1; k < bucket.length; k++) {
            if (patternsOverlap(bucket[j]!.pat, bucket[k]!.pat)) {
              throw new PatternCompileError(
                "OverlappingOrPattern",
                "Overlapping alternatives within the same or-pattern arm are forbidden",
                mergeSpan(bucket[j]!.span, bucket[k]!.span),
                "Make alternatives within `A | B` mutually disjoint.",
              );
            }
          }
        }
      }

      for (let j = 0; j < unbucketed.length; j++) {
        for (let k = j + 1; k < unbucketed.length; k++) {
          if (patternsOverlap(unbucketed[j]!.pat, unbucketed[k]!.pat)) {
            throw new PatternCompileError(
              "OverlappingOrPattern",
              "Overlapping alternatives within the same or-pattern arm are forbidden",
              mergeSpan(unbucketed[j]!.span, unbucketed[k]!.span),
              "Make alternatives within `A | B` mutually disjoint.",
            );
          }
        }
      }
    }

    armBindings.push({
      armIndex,
      bindings: canonicalBindings,
      altCount: normalizedAlts.length,
    });

    const isUnreachable = arm.body.kind === "UnreachableExpr";
    for (let altIndex = 0; altIndex < normalizedAlts.length; altIndex++) {
      const alt = normalizedAlts[altIndex]!;
      const key = `${armIndex}:${altIndex}`;
      allAltSpans.set(key, alt.span);
      rows.push({
        patterns: [alt.pat],
        armIndex,
        altIndex,
        bindings: [...alt.bindings.values()],
        isUnreachable,
        armSpan: arm.span,
        altSpan: alt.span,
      });
    }
  }

  const reachedAlts = new Set<string>();
  const tree = compileMatrix(
    [{ path: { kind: "Root" }, type: scrutineeType }],
    rows,
    lookup,
    reachedAlts,
    inContract,
  );

  // Exhaustiveness check
  const missing: string[] = [];
  collectMissingWitnesses(tree, missing);
  if (missing.length > 0) {
    const uniqueMissing = [...new Set(missing)];
    throw new PatternCompileError(
      "NonExhaustiveMatch",
      `Non-exhaustive match on \`${lookup.formatType(scrutineeType)}\`; missing pattern(s): ${uniqueMissing.join(", ")}`,
      matchSpan,
    );
  }

  // Per-alternative reachability check (SPEC §2.2.6)
  for (const [key, span] of allAltSpans) {
    if (!reachedAlts.has(key)) {
      throw new PatternCompileError(
        "UnreachablePattern",
        "Pattern (or or-pattern alternative) is unreachable because earlier patterns already cover it",
        span,
      );
    }
  }

  return {
    scrutineeType,
    tree,
    armBindings,
    inContract,
  };
}
