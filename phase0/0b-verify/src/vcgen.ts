/**
 * Taut Phase 0B — Path-Sensitive Verification Condition Generator,
 * Full-Outcome Determinacy Checker, Vacuity Audit, & `SpecMirrorsBody` Lint.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §4.1–§4.5.
 *
 * Consumes `CheckedModule` / `CheckedProgram` and the shared typed `DecisionTree`
 * from `phase0/0a-kernel/`, emitting isolated SMT-LIB2 VCs discharged by Z3
 * (fresh `(reset)`, `random-seed=0`, deterministic `rlimit`).
 */

import {
  type BinaryExpr,
  type BlockExpr,
  type CallArg,
  type CallExpr,
  type Expr,
  type FieldExpr,
  type FnDecl,
  type FoldInvariantArg,
  type IfExpr,
  type LambdaExpr,
  type MatchArm,
  type MatchExpr,
  type Pattern,
  type Span,
  type StructLitExpr,
  type TryExpr,
  type UnaryExpr,
} from "../../0a-kernel/src/ast.ts";
import {
  ARRAY_MAX_LEN,
  MAX_INT32_BIG,
  MAX_SAFE_INT_BIG,
  MIN_INT32_BIG,
  MIN_SAFE_INT_BIG,
} from "../../0a-kernel/src/errors.ts";
import {
  type AccessPath,
  type CompiledMatch,
  type DecisionTree,
  type DomainTy,
  type ErrorTy,
  type OpaqueTy,
  type SwitchTest,
  type Ty,
  type VariantShape,
} from "../../0a-kernel/src/patterns.ts";
import {
  type CheckedModule,
  type CheckedProgram,
  type DomainDef,
  type FnSig,
  type StructDef,
  makeOutcomeTy,
} from "../../0a-kernel/src/typecheck.ts";
import {
  SMT_BOOL,
  SMT_BV32,
  SMT_FALSE,
  SMT_INT,
  SMT_TEXT,
  SMT_TRUE,
  SMT_UNIT,
  type SmtDatatypeCtor,
  type SmtDatatypeField,
  type SmtDecl,
  type SmtExpr,
  type SmtRoundingMode,
  type SmtSort,
  appendToSerializedPrefix,
  serializeExpr,
  serializeScriptBody,
  smtAdd,
  smtAnd,
  smtApp,
  smtArraySort,
  smtBool,
  smtBv32,
  smtBvAdd,
  smtBvAnd,
  smtBvAshr,
  smtBvLshr,
  smtBvMul,
  smtBvNeg,
  smtBvNot,
  smtBvOr,
  smtBvSdiv,
  smtBvSge,
  smtBvSgt,
  smtBvShl,
  smtBvSle,
  smtBvSlt,
  smtBvSrem,
  smtBvSub,
  smtBvXor,
  smtDistinct,
  smtDivRoundConst,
  smtDivRoundVar,
  smtEq,
  smtEuclidDiv,
  smtEuclidRem,
  smtGe,
  smtGt,
  smtImplies,
  smtInRange,
  smtInt,
  smtIsCtor,
  smtIte,
  smtLe,
  smtLet,
  smtLt,
  smtMul,
  smtNeg,
  smtNot,
  smtOr,
  smtPow10,
  smtSafeId,
  smtSelect,
  smtSort,
  smtStore,
  smtSub,
  smtSym,
  smtTruncDiv,
  smtTruncRem,
} from "./smt.ts";
import {
  type Z3Query,
  type Z3QueryResult,
  type Z3SatStatus,
  Z3Session,
  type Z3SessionOptions,
} from "./z3_runner.ts";

// ============================================================================
// Verification Report Types
// ============================================================================

export type VcKind =
  | "Overflow"
  | "DivByZero"
  | "DomainBound"
  | "StructInvariant"
  | "OpaqueInvariant"
  | "ArrayBounds"
  | "ArrayMaxLen"
  | "LoopInvariant"
  | "Unreachable"
  | "CalleeRequires"
  | "ContractWD"
  | "Postcondition"
  | "Vacuity"
  | "OkReachable"
  | "Determinacy";

export interface GeneratedVc {
  readonly id: string;
  readonly kind: VcKind;
  readonly description: string;
  readonly expectSat: boolean;
  readonly smtBody: string;
  readonly span: Span | null;
}

export interface VcCheckResult {
  readonly id: string;
  readonly kind: VcKind;
  readonly description: string;
  readonly passed: boolean;
  readonly z3Status: Z3SatStatus;
  readonly durationMs: number;
  readonly model: ReadonlyMap<string, string> | null;
  readonly rawModel: string | null;
  readonly errorMessage: string | null;
}

export interface DeterminacyReport {
  readonly status: "Complete" | "Underdetermined" | "Unknown" | "Skipped";
  readonly durationMs: number;
  readonly differences: readonly string[];
  readonly model: ReadonlyMap<string, string> | null;
  readonly rawModel: string | null;
}

export interface SpecMirrorsBodyReport {
  readonly mirrorsBody: boolean;
  readonly matchingEnsuresIndices: readonly number[];
  readonly hasIndependentEnsures: boolean;
  readonly message: string;
}

export type FnVerificationStatus =
  | "Proved"
  | "Refuted"
  | "Vacuous"
  | "Underdetermined"
  | "Unknown"
  | "Error";

export interface FnVerificationReport {
  readonly moduleName: string;
  readonly fnName: string;
  readonly isCompleteAnnotated: boolean;
  readonly status: FnVerificationStatus;
  readonly totalDurationMs: number;
  readonly vcs: readonly VcCheckResult[];
  readonly vacuity: VcCheckResult;
  readonly okReachable: VcCheckResult;
  readonly determinacy: DeterminacyReport;
  readonly specMirrorsBody: SpecMirrorsBodyReport;
}

export interface ModuleVerificationReport {
  readonly moduleName: string;
  readonly functions: readonly FnVerificationReport[];
  readonly allProved: boolean;
  readonly totalDurationMs: number;
}

export interface VerifyOptions extends Z3SessionOptions {
  readonly rlimit?: number | undefined;
  readonly checkDeterminacy?: boolean | undefined;
}

// ============================================================================
// Generic Type Parameter Substitution Helpers (B8)
// ============================================================================

function makeTypeSubst(
  typeParams: readonly string[],
  args: readonly Ty[],
): ReadonlyMap<string, Ty> {
  const subst = new Map<string, Ty>();
  const n = Math.min(typeParams.length, args.length);
  for (let i = 0; i < n; i++) {
    subst.set(typeParams[i]!, args[i]!);
  }
  return subst;
}

function substituteTy(ty: Ty, subst: ReadonlyMap<string, Ty>): Ty {
  if (subst.size === 0) return ty;
  switch (ty.kind) {
    case "TypeVar":
      return subst.get(ty.name) ?? ty;
    case "Tuple": {
      const elements = ty.elements.map((e) => substituteTy(e, subst));
      return { kind: "Tuple", elements };
    }
    case "Array":
      return { kind: "Array", element: substituteTy(ty.element, subst) };
    case "Record": {
      const fields = new Map<string, Ty>();
      for (const [k, v] of ty.fields) fields.set(k, substituteTy(v, subst));
      return { kind: "Record", fields };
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

function substituteVariantShape(
  shape: VariantShape,
  subst: ReadonlyMap<string, Ty>,
): VariantShape {
  if (subst.size === 0 || shape.kind === "Nullary") return shape;
  if (shape.kind === "Tuple") {
    return { kind: "Tuple", types: shape.types.map((t) => substituteTy(t, subst)) };
  }
  const fields = new Map<string, Ty>();
  for (const [k, v] of shape.fields) fields.set(k, substituteTy(v, subst));
  return { kind: "Record", fields };
}

function domainIdentity(d: DomainTy | DomainDef): string {
  return `${d.moduleName}.${d.name}`;
}

function isAtomicSmtExpr(e: SmtExpr): boolean {
  return e.kind === "Sym" || e.kind === "Int" || e.kind === "Bool" || e.kind === "BitVec";
}

type PathStep =
  | { readonly kind: "TupleIndex"; readonly index: number }
  | { readonly kind: "Field"; readonly name: string }
  | { readonly kind: "ArrayElem" };

/** Parses `NarrowingObligation.path` / `OpaqueObligation.path` (e.g. `.0`, `.x[].1`). */
function parseObligationPath(path: string | undefined): PathStep[] {
  if (path === undefined || path.length === 0) return [];
  const steps: PathStep[] = [];
  let i = 0;
  while (i < path.length) {
    if (path[i] === "[" && path[i + 1] === "]") {
      steps.push({ kind: "ArrayElem" });
      i += 2;
      continue;
    }
    if (path[i] === ".") {
      i += 1;
      let j = i;
      while (j < path.length && path[j] !== "." && path[j] !== "[") j++;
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
  return steps;
}

// ============================================================================
// SMT Type & Datatype Registry (Deterministic, Topological Order)
// ============================================================================

interface DatatypeInfo {
  readonly sortName: string;
  readonly ctors: ReadonlyMap<
    string,
    { readonly smtCtor: string; readonly fieldNames: readonly string[]; readonly fieldSorts: readonly SmtSort[] }
  >;
}

interface ArrayTypeInfo {
  readonly sortName: string;
  readonly mkCtor: string;
  readonly lenField: string;
  readonly dataField: string;
  readonly elemSort: SmtSort;
}

class SmtContext {
  private readonly programModules: ReadonlyMap<string, CheckedModule>;
  private readonly decls: SmtDecl[] = [];
  private readonly declaredNames = new Set<string>();
  private readonly datatypes = new Map<string, DatatypeInfo>();
  private readonly arrayTypes = new Map<string, ArrayTypeInfo>();
  private readonly stringLiterals = new Map<string, string>();
  private readonly pureFnDecls = new Map<string, string>();
  private readonly prefixSumFns = new Map<string, string>();
  private readonly constSorts = new Map<string, SmtSort>();
  private textDeclared = false;
  private textIsEmptyDeclared = false;
  private textLenFuncs = new Set<string>();
  private unitDeclared = false;
  private neverSortName: string | null = null;
  private tempCounter = 0;

  constructor(programModules: ReadonlyMap<string, CheckedModule>) {
    this.programModules = programModules;
  }

  freshName(prefix: string): string {
    this.tempCounter += 1;
    return `${prefix}_${this.tempCounter}`;
  }

  addDecl(decl: SmtDecl): void {
    const key = decl.kind === "Datatype" ? `DT:${decl.name}` : `${decl.kind}:${decl.name}`;
    if (this.declaredNames.has(key)) return;
    this.declaredNames.add(key);
    if (decl.kind === "DeclareConst") {
      this.constSorts.set(decl.name, decl.sort);
    }
    this.decls.push(decl);
  }

  inferExprSort(expr: SmtExpr): SmtSort {
    if (expr.kind === "Bool") return SMT_BOOL;
    if (expr.kind === "BitVec") return SMT_BV32;
    if (expr.kind === "Int") return SMT_INT;
    if (expr.kind === "Sym") {
      const s = this.constSorts.get(expr.name);
      if (s !== undefined) return s;
    }
    return SMT_INT;
  }

  getDecls(): readonly SmtDecl[] {
    return this.decls;
  }

  getStringLiteralAssertions(): SmtExpr[] {
    if (this.stringLiterals.size === 0) return [];
    const assertions: SmtExpr[] = [];
    const syms: SmtExpr[] = [];
    for (const [lit, symName] of this.stringLiterals) {
      const s = smtSym(symName);
      syms.push(s);
      if (this.textIsEmptyDeclared) {
        assertions.push(smtEq(smtApp("taut_text_is_empty", s), smtBool(lit.length === 0)));
      }
      if (this.textLenFuncs.has("taut_text_utf16_len")) {
        assertions.push(smtEq(smtApp("taut_text_utf16_len", s), smtInt(lit.length)));
      }
    }
    if (syms.length > 1) {
      assertions.push(smtDistinct(syms));
    }
    return assertions;
  }

  ensurePureContractFn(
    moduleName: string,
    fnName: string,
    paramSorts: readonly SmtSort[],
    returnSort: SmtSort,
  ): string {
    const key = `${moduleName}.${fnName}`;
    let smtName = this.pureFnDecls.get(key);
    if (smtName === undefined) {
      smtName = `uf_${smtSafeId(moduleName)}_${smtSafeId(fnName)}`;
      this.pureFnDecls.set(key, smtName);
      this.addDecl({
        kind: "DeclareFun",
        name: smtName,
        paramSorts,
        returnSort,
      });
    }
    return smtName;
  }

  /**
   * Declares (or reuses) a quantifier-free uninterpreted prefix-sum function:
   *   `taut_prefix_sum_<k>(arr: Array(T), count: Int, ...capturedFvs) -> Int`.
   */
  ensurePrefixSumFn(
    arrSort: SmtSort,
    capturedSorts: readonly SmtSort[],
    canonicalKey: string,
  ): string {
    let smtName = this.prefixSumFns.get(canonicalKey);
    if (smtName === undefined) {
      smtName = `taut_prefix_sum_${this.prefixSumFns.size + 1}`;
      this.prefixSumFns.set(canonicalKey, smtName);
      this.addDecl({
        kind: "DeclareFun",
        name: smtName,
        paramSorts: [arrSort, SMT_INT, ...capturedSorts],
        returnSort: SMT_INT,
      });
    }
    return smtName;
  }

  ensureTextSort(): SmtSort {
    if (!this.textDeclared) {
      this.textDeclared = true;
      this.addDecl({ kind: "DeclareSort", name: "Taut_Text", arity: 0 });
    }
    return SMT_TEXT;
  }

  ensureTextIsEmpty(): void {
    this.ensureTextSort();
    if (!this.textIsEmptyDeclared) {
      this.textIsEmptyDeclared = true;
      this.addDecl({
        kind: "DeclareFun",
        name: "taut_text_is_empty",
        paramSorts: [SMT_TEXT],
        returnSort: SMT_BOOL,
      });
    }
  }

  ensureTextLenFn(fnName: string): void {
    this.ensureTextSort();
    if (!this.textLenFuncs.has(fnName)) {
      this.textLenFuncs.add(fnName);
      this.addDecl({
        kind: "DeclareFun",
        name: fnName,
        paramSorts: [SMT_TEXT],
        returnSort: SMT_INT,
      });
    }
  }

  internStringLiteral(value: string): SmtExpr {
    this.ensureTextSort();
    let symName = this.stringLiterals.get(value);
    if (symName === undefined) {
      symName = `taut_str_${this.stringLiterals.size}`;
      this.stringLiterals.set(value, symName);
      this.addDecl({ kind: "DeclareConst", name: symName, sort: SMT_TEXT });
    }
    return smtSym(symName);
  }

  ensureUnitSort(): SmtSort {
    if (!this.unitDeclared) {
      this.unitDeclared = true;
      this.addDecl({
        kind: "Datatype",
        name: "Taut_Unit",
        ctors: [{ name: "C_Unit", fields: [] }],
      });
    }
    return SMT_UNIT;
  }

  ensureNeverSort(): SmtSort {
    if (this.neverSortName === null) {
      this.neverSortName = "Taut_Never";
      this.addDecl({
        kind: "Datatype",
        name: this.neverSortName,
        ctors: [{ name: "C_Never_absurd", fields: [] }],
      });
    }
    return smtSort(this.neverSortName);
  }

  resolveOpaqueBase(ty: OpaqueTy): Ty | null {
    const mod = this.programModules.get(ty.moduleName);
    const def = mod?.iface.opaques.get(ty.name);
    if (def === undefined || def.baseType === null) return null;
    const subst = makeTypeSubst(def.typeParams, ty.args);
    return substituteTy(def.baseType, subst);
  }

  tyKey(ty: Ty): string {
    switch (ty.kind) {
      case "Int":
      case "Int32":
      case "BigInt":
      case "Decimal53":
      case "DecimalBig":
      case "Domain":
        return "Int";
      case "WrapInt32":
        return "BV32";
      case "Bool":
        return "Bool";
      case "Text":
        return "Text";
      case "Unit":
        return "Unit";
      case "Never":
        return "Never";
      case "RoundingMode":
        return "RoundingMode";
      case "Opaque": {
        const base = this.resolveOpaqueBase(ty);
        if (base !== null) return this.tyKey(base);
        const baseName = `Opaque_${smtSafeId(ty.moduleName)}_${smtSafeId(ty.name)}`;
        return ty.args.length === 0 ? baseName : `${baseName}_${ty.args.map((a) => this.tyKey(a)).join("_")}`;
      }
      case "Struct": {
        const base = `Struct_${smtSafeId(ty.moduleName)}_${smtSafeId(ty.name)}`;
        return ty.args.length === 0 ? base : `${base}_${ty.args.map((a) => this.tyKey(a)).join("_")}`;
      }
      case "Adt": {
        const base = `Adt_${smtSafeId(ty.moduleName)}_${smtSafeId(ty.name)}`;
        return ty.args.length === 0 ? base : `${base}_${ty.args.map((a) => this.tyKey(a)).join("_")}`;
      }
      case "Error":
        return `Err_${smtSafeId(ty.moduleName)}_${smtSafeId(ty.name)}`;
      case "ErrorSet":
        return `ErrSet_${ty.errors.map((e) => `${smtSafeId(e.moduleName)}_${smtSafeId(e.name)}`).join("__")}`;
      case "Tuple":
        return `Tuple${ty.elements.length}_${ty.elements.map((e) => this.tyKey(e)).join("_")}`;
      case "Array":
        return `Arr_${this.tyKey(ty.element)}`;
      case "Record": {
        const keys = [...ty.fields.keys()].sort();
        return `Rec_${keys.map((k) => `${smtSafeId(k)}_${this.tyKey(ty.fields.get(k)!)}`).join("_")}`;
      }
      default:
        return `Sort_${smtSafeId(ty.kind)}`;
    }
  }

  ensureSort(ty: Ty): SmtSort {
    switch (ty.kind) {
      case "Int":
      case "Int32":
      case "BigInt":
      case "Decimal53":
      case "DecimalBig":
      case "Domain":
        return SMT_INT;
      case "WrapInt32":
        // B5: Exact 32-bit two's-complement bitvector (`QF_BV(32)`), never unbounded Int!
        return SMT_BV32;
      case "Float64":
      case "FiniteFloat":
        // B5: Fail closed rather than silently lowering floating-point types to Int!
        throw new Error(
          `VCGen: floating-point type '${ty.kind}' is unsupported in Phase 0B SMT verification (fail-closed)`,
        );
      case "Bool":
        return SMT_BOOL;
      case "Text":
        return this.ensureTextSort();
      case "Unit":
        return this.ensureUnitSort();
      case "Never":
        return this.ensureNeverSort();
      case "Opaque": {
        const base = this.resolveOpaqueBase(ty);
        if (base !== null) return this.ensureSort(base);
        const sName = `Taut_${this.tyKey(ty)}`;
        this.addDecl({ kind: "DeclareSort", name: sName, arity: 0 });
        return smtSort(sName);
      }
      case "RoundingMode": {
        const dt = this.ensureDatatype(
          "DT_RoundingMode",
          () => [
            { name: "C_DT_RoundingMode_HalfEven", fields: [] },
            { name: "C_DT_RoundingMode_Floor", fields: [] },
            { name: "C_DT_RoundingMode_Ceil", fields: [] },
            { name: "C_DT_RoundingMode_Trunc", fields: [] },
          ],
          ["HalfEven", "Floor", "Ceil", "Trunc"],
        );
        return smtSort(dt.sortName);
      }
      case "Tuple": {
        const sortName = `DT_${this.tyKey(ty)}`;
        const elemSorts = ty.elements.map((e) => this.ensureSort(e));
        this.ensureDatatype(
          sortName,
          () => [
            {
              name: `C_${sortName}`,
              fields: elemSorts.map((s, i) => ({ name: `F_${sortName}_${i}`, sort: s })),
            },
          ],
          ["Tuple"],
        );
        return smtSort(sortName);
      }
      case "Record": {
        const sortName = `DT_${this.tyKey(ty)}`;
        const sortedKeys = [...ty.fields.keys()].sort();
        const fieldSorts = sortedKeys.map((k) => this.ensureSort(ty.fields.get(k)!));
        this.ensureDatatype(
          sortName,
          () => [
            {
              name: `C_${sortName}`,
              fields: sortedKeys.map((k, i) => ({
                name: `F_${sortName}_${smtSafeId(k)}`,
                sort: fieldSorts[i]!,
              })),
            },
          ],
          ["Record"],
        );
        return smtSort(sortName);
      }
      case "Struct": {
        const sortName = `DT_${this.tyKey(ty)}`;
        const mod = this.programModules.get(ty.moduleName);
        const def = mod?.iface.structs.get(ty.name);
        if (def === undefined) {
          this.addDecl({ kind: "DeclareSort", name: sortName, arity: 0 });
          return smtSort(sortName);
        }
        // B8: substitute generic `def.typeParams -> ty.args`!
        const subst = makeTypeSubst(def.typeParams, ty.args);
        const fieldSorts = def.fieldOrder.map((fn) =>
          this.ensureSort(substituteTy(def.fields.get(fn)!, subst)),
        );
        this.ensureDatatype(
          sortName,
          () => [
            {
              name: `C_${sortName}`,
              fields: def.fieldOrder.map((fn, i) => ({
                name: `F_${sortName}_${smtSafeId(fn)}`,
                sort: fieldSorts[i]!,
              })),
            },
          ],
          [ty.name],
        );
        return smtSort(sortName);
      }
      case "Adt": {
        const sortName = `DT_${this.tyKey(ty)}`;
        if (ty.moduleName === "Core" && ty.name === "Outcome") {
          const okSort = this.ensureSort(ty.args[0]!);
          const errSort = this.ensureSort(ty.args[1]!);
          this.ensureDatatype(
            sortName,
            () => [
              {
                name: `C_${sortName}_Ok`,
                fields: [{ name: `F_${sortName}_Ok_0`, sort: okSort }],
              },
              {
                name: `C_${sortName}_Fail`,
                fields: [{ name: `F_${sortName}_Fail_0`, sort: errSort }],
              },
            ],
            ["Ok", "Fail"],
          );
          return smtSort(sortName);
        }
        const mod = this.programModules.get(ty.moduleName);
        const def = mod?.iface.adts.get(ty.name);
        if (def === undefined) {
          this.addDecl({ kind: "DeclareSort", name: sortName, arity: 0 });
          return smtSort(sortName);
        }
        // B8: substitute generic `def.typeParams -> ty.args`!
        const subst = makeTypeSubst(def.typeParams, ty.args);
        const keys: string[] = [];
        const ctorSpecs: SmtDatatypeCtor[] = [];
        for (const [vName, rawShape] of def.variants) {
          keys.push(vName);
          ctorSpecs.push(this.buildVariantCtor(sortName, vName, substituteVariantShape(rawShape, subst)));
        }
        this.ensureDatatype(sortName, () => ctorSpecs, keys);
        return smtSort(sortName);
      }
      case "Error": {
        const sortName = `DT_${this.tyKey(ty)}`;
        const mod = this.programModules.get(ty.moduleName);
        const def = mod?.iface.errors.get(ty.name);
        if (def === undefined) {
          this.addDecl({ kind: "DeclareSort", name: sortName, arity: 0 });
          return smtSort(sortName);
        }
        const keys: string[] = [];
        const ctorSpecs: SmtDatatypeCtor[] = [];
        for (const [vName, shape] of def.variants) {
          keys.push(`${ty.moduleName}.${ty.name}.${vName}`);
          ctorSpecs.push(this.buildVariantCtor(sortName, vName, shape));
        }
        this.ensureDatatype(sortName, () => ctorSpecs, keys);
        return smtSort(sortName);
      }
      case "ErrorSet": {
        const sortName = `DT_${this.tyKey(ty)}`;
        const keys: string[] = [];
        const ctorSpecs: SmtDatatypeCtor[] = [];
        for (const err of ty.errors) {
          const mod = this.programModules.get(err.moduleName);
          const def = mod?.iface.errors.get(err.name);
          if (def === undefined) continue;
          for (const [vName, shape] of def.variants) {
            const fullKey = `${err.moduleName}.${err.name}.${vName}`;
            keys.push(fullKey);
            const tagName = `${smtSafeId(err.name)}_${smtSafeId(vName)}`;
            ctorSpecs.push(this.buildVariantCtor(sortName, tagName, shape));
          }
        }
        this.ensureDatatype(sortName, () => ctorSpecs, keys);
        return smtSort(sortName);
      }
      case "Array": {
        const info = this.ensureArrayInfo(ty.element);
        return smtSort(info.sortName);
      }
      default: {
        const sName = `Taut_Uninterp_${smtSafeId(ty.kind)}`;
        this.addDecl({ kind: "DeclareSort", name: sName, arity: 0 });
        return smtSort(sName);
      }
    }
  }

  private buildVariantCtor(
    sortName: string,
    variantTag: string,
    shape: VariantShape,
  ): SmtDatatypeCtor {
    const ctorName = `C_${sortName}_${smtSafeId(variantTag)}`;
    if (shape.kind === "Nullary") {
      return { name: ctorName, fields: [] };
    }
    if (shape.kind === "Tuple") {
      const fields: SmtDatatypeField[] = shape.types.map((t, i) => ({
        name: `F_${sortName}_${smtSafeId(variantTag)}_${i}`,
        sort: this.ensureSort(t),
      }));
      return { name: ctorName, fields };
    }
    const fields: SmtDatatypeField[] = [];
    for (const [fName, fTy] of shape.fields) {
      fields.push({
        name: `F_${sortName}_${smtSafeId(variantTag)}_${smtSafeId(fName)}`,
        sort: this.ensureSort(fTy),
      });
    }
    return { name: ctorName, fields };
  }

  private ensureDatatype(
    sortName: string,
    buildCtors: () => SmtDatatypeCtor[],
    logicalKeys: readonly string[],
  ): DatatypeInfo {
    const existing = this.datatypes.get(sortName);
    if (existing !== undefined) return existing;
    const ctors = buildCtors();
    this.addDecl({ kind: "Datatype", name: sortName, ctors });
    const ctorMap = new Map<
      string,
      { readonly smtCtor: string; readonly fieldNames: readonly string[]; readonly fieldSorts: readonly SmtSort[] }
    >();
    for (let i = 0; i < ctors.length; i++) {
      const c = ctors[i]!;
      ctorMap.set(logicalKeys[i]!, {
        smtCtor: c.name,
        fieldNames: c.fields.map((f) => f.name),
        fieldSorts: c.fields.map((f) => f.sort),
      });
    }
    const info: DatatypeInfo = { sortName, ctors: ctorMap };
    this.datatypes.set(sortName, info);
    return info;
  }

  getDatatypeInfo(ty: Ty): DatatypeInfo {
    this.ensureSort(ty);
    const sortName = `DT_${this.tyKey(ty)}`;
    const info = this.datatypes.get(sortName);
    if (info === undefined) {
      throw new Error(`Internal VCGen error: missing DatatypeInfo for ${sortName}`);
    }
    return info;
  }

  ensureArrayInfo(elemTy: Ty): ArrayTypeInfo {
    const elemSort = this.ensureSort(elemTy);
    const sortName = `DT_Arr_${this.tyKey(elemTy)}`;
    const existing = this.arrayTypes.get(sortName);
    if (existing !== undefined) return existing;
    const mkCtor = `C_${sortName}`;
    const lenField = `F_${sortName}_len`;
    const dataField = `F_${sortName}_data`;
    this.addDecl({
      kind: "Datatype",
      name: sortName,
      ctors: [
        {
          name: mkCtor,
          fields: [
            { name: lenField, sort: SMT_INT },
            { name: dataField, sort: smtArraySort(SMT_INT, elemSort) },
          ],
        },
      ],
    });
    const info: ArrayTypeInfo = { sortName, mkCtor, lenField, dataField, elemSort };
    this.arrayTypes.set(sortName, info);
    return info;
  }

  /** Resolves the logical key for a variant constructor inside `getDatatypeInfo(ty).ctors`. */
  variantCtorKey(ty: Ty, ownerModule: string, ownerName: string, variantName: string): string {
    if (ty.kind === "Error" || ty.kind === "ErrorSet") {
      return `${ownerModule}.${ownerName}.${variantName}`;
    }
    return variantName;
  }
}

// ============================================================================
// Symbolic Lowering & VC Collector
// ============================================================================

interface PendingVc {
  readonly id: string;
  readonly kind: VcKind;
  readonly description: string;
  readonly pathCond: readonly SmtExpr[];
  readonly obligation: SmtExpr;
  readonly span: Span | null;
}

interface OutcomeStep {
  /** Symbolic value of the expression if it completes normally (or null if always fails/unreachable). */
  readonly normalVal: SmtExpr | null;
  /** Path guards under which control reaches normalVal. */
  readonly normalGuard: readonly SmtExpr[];
  /** Early-exit Fail branches encountered during evaluation: `(guard, failVal)`. */
  readonly failBranches: readonly { readonly guard: readonly SmtExpr[]; readonly errVal: SmtExpr }[];
}

interface NarrowingEntry {
  readonly targetDomain: DomainTy;
  readonly path: string | undefined;
  readonly span: Span;
}

interface OpaqueEntry {
  readonly targetOpaque: OpaqueTy;
  readonly path: string | undefined;
  readonly span: Span;
}

class FnVcGenerator {
  private readonly programModules: ReadonlyMap<string, CheckedModule>;
  private readonly mod: CheckedModule;
  private readonly fnDecl: FnDecl;
  private readonly fnSig: FnSig;
  private readonly smt: SmtContext;
  private readonly outcomeTy: Ty;
  private readonly narrowingsByExpr = new Map<Expr, NarrowingEntry[]>();
  private readonly opaquesByExpr = new Map<Expr, OpaqueEntry[]>();
  private readonly pendingVcs: PendingVc[] = [];
  /** SSA let-definitions, modular call assumptions, and ground Array element axioms. */
  private readonly extraAssumptions: SmtExpr[] = [];
  /** Tracks `(val, domainKey, pathCond)` triples already emitted to prevent duplicate `DomainBound` VCs (B2). */
  private readonly checkedNarrowings = new Set<string>();
  /** Tracks `(ufName, arrExpr, freeVars)` base axioms already emitted (`sum_by(xs, 0) == 0`). */
  private readonly prefixBaseEmitted = new Set<string>();
  /** Active collector for `Array.prefix_sum_by` uses during `Array.fold` invariant lowering. */
  private activePrefixUses:
    | {
        readonly ufName: string;
        readonly arrExpr: SmtExpr;
        readonly arrTy: Extract<Ty, { kind: "Array" }>;
        readonly lambda: LambdaExpr;
        readonly activeMod: CheckedModule;
        readonly freeVarNames: readonly string[];
        readonly freeVarExprs: readonly SmtExpr[];
      }[]
    | null = null;
  private vcSeq = 0;

  constructor(
    programModules: ReadonlyMap<string, CheckedModule>,
    mod: CheckedModule,
    fnDecl: FnDecl,
    fnSig: FnSig,
  ) {
    this.programModules = programModules;
    this.mod = mod;
    this.fnDecl = fnDecl;
    this.fnSig = fnSig;
    this.smt = new SmtContext(programModules);

    const errTy: Ty =
      fnSig.fails.length === 0
        ? { kind: "Never" }
        : fnSig.fails.length === 1
          ? fnSig.fails[0]!
          : { kind: "ErrorSet", errors: fnSig.fails };
    this.outcomeTy = makeOutcomeTy(fnSig.returnType, errTy);

    // B2: retain ALL narrowing & opaque obligations (both whole-expression AND container paths!)
    for (const n of mod.narrowings) {
      const entry: NarrowingEntry = { targetDomain: n.targetDomain, path: n.path, span: n.span };
      const list = this.narrowingsByExpr.get(n.expr);
      if (list === undefined) this.narrowingsByExpr.set(n.expr, [entry]);
      else list.push(entry);
    }

    for (const o of mod.opaqueObligations) {
      const entry: OpaqueEntry = { targetOpaque: o.targetOpaque, path: o.path, span: o.span };
      const list = this.opaquesByExpr.get(o.expr);
      if (list === undefined) this.opaquesByExpr.set(o.expr, [entry]);
      else list.push(entry);
    }
  }

  private emitVc(
    kind: VcKind,
    description: string,
    pathCond: readonly SmtExpr[],
    obligation: SmtExpr,
    span: Span | null,
  ): void {
    this.vcSeq += 1;
    this.pendingVcs.push({
      id: `${this.fnDecl.name.name}::${kind}#${this.vcSeq}`,
      kind,
      description,
      pathCond: [...pathCond],
      obligation,
      span,
    });
  }

  /** Binds a non-atomic expression to a fresh SSA constant to prevent O(2^n) term blowup (Perf P1). */
  private bindSsa(
    prefix: string,
    val: SmtExpr,
    ty: Ty,
    pathCond: readonly SmtExpr[] = [],
  ): SmtExpr {
    if (isAtomicSmtExpr(val)) return val;
    const sort = this.smt.ensureSort(ty);
    const name = this.smt.freshName(prefix);
    this.smt.addDecl({ kind: "DeclareConst", name, sort });
    const sym = smtSym(name);
    const eq = smtEq(sym, val);
    this.extraAssumptions.push(pathCond.length === 0 ? eq : smtImplies(smtAnd(pathCond), eq));
    return sym;
  }

  private domainCheckKey(val: SmtExpr, domKey: string, pathCond: readonly SmtExpr[]): string {
    return `${serializeExpr(val)}::${domKey}::${pathCond.map(serializeExpr).join("&")}`;
  }

  private markDomainChecked(val: SmtExpr, domKey: string, pathCond: readonly SmtExpr[]): boolean {
    const k = this.domainCheckKey(val, domKey, pathCond);
    if (this.checkedNarrowings.has(k)) return false;
    this.checkedNarrowings.add(k);
    return true;
  }

  private isDomainAlreadyChecked(val: SmtExpr, domKey: string, pathCond: readonly SmtExpr[]): boolean {
    return this.checkedNarrowings.has(this.domainCheckKey(val, domKey, pathCond));
  }

  generate(_rlimit: number, checkDeterminacy: boolean): {
    readonly vcs: readonly GeneratedVc[];
    readonly vacuityVc: GeneratedVc;
    readonly okReachableVc: GeneratedVc;
    readonly determinacyVc: GeneratedVc | null;
    readonly paramSmtNames: readonly string[];
    readonly outcomeSortName: string;
  } {
    // 1. Declare input parameter constants and build input assumptions (bounds + invariants + requires)
    const paramEnv = new Map<string, SmtExpr>();
    const paramSmtNames: string[] = [];
    const inputAssumptions: SmtExpr[] = [];

    const outcomeSort = this.smt.ensureSort(this.outcomeTy);
    const outcomeDt = this.smt.getDatatypeInfo(this.outcomeTy);

    for (let i = 0; i < this.fnSig.params.length; i++) {
      const p = this.fnSig.params[i]!;
      const pSym = `p_${smtSafeId(p.name)}`;
      const pSort = this.smt.ensureSort(p.type);
      this.smt.addDecl({ kind: "DeclareConst", name: pSym, sort: pSort });
      const pExpr = smtSym(pSym);
      paramEnv.set(p.name, pExpr);
      paramSmtNames.push(pSym);
      this.collectValueAssumptions(pExpr, p.type, inputAssumptions);
    }

    // Lower `requires` clauses (path-sensitive WD VCs emitted under prior requires!)
    const reqPath: SmtExpr[] = [];
    for (let i = 0; i < this.fnDecl.requires.length; i++) {
      const reqExpr = this.fnDecl.requires[i]!;
      const smtReq = this.lowerContractExpr(reqExpr, paramEnv, reqPath);
      inputAssumptions.push(smtReq);
      reqPath.push(smtReq);
    }

    // 2. Symbolically execute function body -> bind `bodyOutcome` to SSA `__outcome` (Perf P1!)
    if (this.fnDecl.body === null) {
      throw new Error(`Function '${this.fnDecl.name.name}' has no body to verify`);
    }
    const step = this.lowerExecExpr(this.fnDecl.body, paramEnv, []);
    const bodyOutcomeExpr = this.assembleOutcome(step, this.fnSig.returnType);

    // Bind `__outcome` ONCE via DeclareConst + equality so `ensures` & `okReachable` share it in O(1)!
    this.smt.addDecl({ kind: "DeclareConst", name: "__outcome", sort: outcomeSort });
    const outcomeSym = smtSym("__outcome");
    this.extraAssumptions.push(smtEq(outcomeSym, bodyOutcomeExpr));

    // 3. Lower `ensures` clauses against `__outcome` (collecting path-sensitive ContractWD VCs!)
    const ensuresBodyEnv = new Map(paramEnv);
    ensuresBodyEnv.set("outcome", outcomeSym);

    const ensuresExprsOnBody: SmtExpr[] = [];
    for (let i = 0; i < this.fnDecl.ensures.length; i++) {
      const ens = this.fnDecl.ensures[i]!;
      const ensSmt = this.lowerContractExpr(ens, ensuresBodyEnv, []);
      ensuresExprsOnBody.push(ensSmt);
    }

    // String literal distinctness & ground length/is_empty facts
    const strFacts = this.smt.getStringLiteralAssertions();
    const vacuityAssumptions = [...strFacts, ...inputAssumptions];
    const baseAssumptions = [...vacuityAssumptions, ...this.extraAssumptions];
    const decls = this.smt.getDecls();

    // Perf P1: pre-serialize shared `decls + baseAssumptions` ONCE (and omit duplicate set-options since Z3Session emits them!)
    const sharedPrefix = serializeScriptBody(decls, baseAssumptions, { omitOptions: true });

    // 4. Serialize safety / WD VCs + postcondition VCs using sharedPrefix
    const generatedVcs: GeneratedVc[] = [];

    for (const vc of this.pendingVcs) {
      const extraAssertions = [...vc.pathCond, smtNot(vc.obligation)];
      generatedVcs.push({
        id: vc.id,
        kind: vc.kind,
        description: vc.description,
        expectSat: false,
        smtBody: appendToSerializedPrefix(sharedPrefix, [], extraAssertions),
        span: vc.span,
      });
    }

    for (let i = 0; i < ensuresExprsOnBody.length; i++) {
      generatedVcs.push({
        id: `${this.fnDecl.name.name}::Postcondition#${i + 1}`,
        kind: "Postcondition",
        description: `ensures clause #${i + 1} holds for all valid inputs`,
        expectSat: false,
        smtBody: appendToSerializedPrefix(sharedPrefix, [], [smtNot(ensuresExprsOnBody[i]!)]),
        span: this.fnDecl.ensures[i]!.span,
      });
    }

    // 5. Vacuity check: `inputAssumptions` (without body/call SSA assumptions) must be SAT
    const vacuityVc: GeneratedVc = {
      id: `${this.fnDecl.name.name}::Vacuity`,
      kind: "Vacuity",
      description: "requires and input invariants are satisfiable (non-vacuous)",
      expectSat: true,
      smtBody: serializeScriptBody(decls, vacuityAssumptions, { omitOptions: true }),
      span: this.fnDecl.span,
    };

    // 6. Ok reachability check: `baseAssumptions ∧ is-Ok(__outcome)` is SAT
    const okCtor = outcomeDt.ctors.get("Ok")!.smtCtor;
    const okReachableVc: GeneratedVc = {
      id: `${this.fnDecl.name.name}::OkReachable`,
      kind: "OkReachable",
      description: "Ok outcome branch is reachable",
      expectSat: true,
      smtBody: appendToSerializedPrefix(sharedPrefix, [], [smtIsCtor(okCtor, outcomeSym)]),
      span: this.fnDecl.span,
    };

    // 7. Full-Outcome Determinacy check (SPEC §4.5.1, M2 Array-aware structural inequality)
    let determinacyVc: GeneratedVc | null = null;
    if (checkDeterminacy && this.fnDecl.ensures.length > 0) {
      const declCountBefore = this.smt.getDecls().length;
      const o1 = smtSym("outcome_1");
      const o2 = smtSym("outcome_2");
      const detExtraDecls: SmtDecl[] = [
        { kind: "DeclareConst", name: "outcome_1", sort: outcomeSort },
        { kind: "DeclareConst", name: "outcome_2", sort: outcomeSort },
      ];
      const detExtraAssertions: SmtExpr[] = [];

      this.collectOutcomeAssumptionsFor(o1, this.outcomeTy, this.fnSig, detExtraAssertions);
      this.collectOutcomeAssumptionsFor(o2, this.outcomeTy, this.fnSig, detExtraAssertions);

      const env1 = new Map(paramEnv);
      env1.set("outcome", o1);
      const env2 = new Map(paramEnv);
      env2.set("outcome", o2);

      for (const ens of this.fnDecl.ensures) {
        detExtraAssertions.push(this.lowerContractExprPure(ens, env1, undefined, detExtraAssertions));
        detExtraAssertions.push(this.lowerContractExprPure(ens, env2, undefined, detExtraAssertions));
      }

      // M2: quantifier-free structural inequality (Array inequality uses fresh Skolem `0 <= k < len`)
      const neqExpr = this.smtValuesNotEqual(o1, o2, this.outcomeTy, detExtraDecls);
      detExtraAssertions.push(neqExpr);

      // Include any new decls (e.g., string literals or Skolems) created during determinacy lowering
      const allDeclsNow = this.smt.getDecls();
      const addedDecls = allDeclsNow.slice(declCountBefore);
      const finalDetDecls: SmtDecl[] = [...addedDecls, ...detExtraDecls];

      determinacyVc = {
        id: `${this.fnDecl.name.name}::Determinacy`,
        kind: "Determinacy",
        description: "Full-outcome determinacy: ensures uniquely determines outcome (tag + all fields)",
        expectSat: false,
        smtBody: appendToSerializedPrefix(sharedPrefix, finalDetDecls, detExtraAssertions),
        span: this.fnDecl.span,
      };
    }

    return {
      vcs: generatedVcs,
      vacuityVc,
      okReachableVc,
      determinacyVc,
      paramSmtNames,
      outcomeSortName: outcomeDt.sortName,
    };
  }

  // ==========================================================================
  // M2: Quantifier-Free Structural Inequality (Handles Arrays Properly!)
  // ==========================================================================

  private tyContainsArray(ty: Ty, visited = new Set<string>()): boolean {
    if (ty.kind === "Array") return true;
    const key = this.smt.tyKey(ty);
    if (visited.has(key)) return false;
    visited.add(key);
    switch (ty.kind) {
      case "Tuple":
        return ty.elements.some((e) => this.tyContainsArray(e, visited));
      case "Record":
        for (const v of ty.fields.values()) {
          if (this.tyContainsArray(v, visited)) return true;
        }
        return false;
      case "Struct": {
        const def = this.programModules.get(ty.moduleName)?.iface.structs.get(ty.name);
        if (def === undefined) return false;
        const subst = makeTypeSubst(def.typeParams, ty.args);
        for (const fTy of def.fields.values()) {
          if (this.tyContainsArray(substituteTy(fTy, subst), visited)) return true;
        }
        return false;
      }
      case "Opaque": {
        const base = this.smt.resolveOpaqueBase(ty);
        return base !== null ? this.tyContainsArray(base, visited) : false;
      }
      case "Adt": {
        if (ty.moduleName === "Core" && ty.name === "Outcome") {
          return (
            this.tyContainsArray(ty.args[0]!, visited) ||
            this.tyContainsArray(ty.args[1]!, visited)
          );
        }
        const def = this.programModules.get(ty.moduleName)?.iface.adts.get(ty.name);
        if (def === undefined) return false;
        const subst = makeTypeSubst(def.typeParams, ty.args);
        for (const rawShape of def.variants.values()) {
          const shape = substituteVariantShape(rawShape, subst);
          if (shape.kind === "Tuple" && shape.types.some((t) => this.tyContainsArray(t, visited))) {
            return true;
          }
          if (shape.kind === "Record") {
            for (const fTy of shape.fields.values()) {
              if (this.tyContainsArray(fTy, visited)) return true;
            }
          }
        }
        return false;
      }
      case "Error": {
        const def = this.programModules.get(ty.moduleName)?.iface.errors.get(ty.name);
        if (def === undefined) return false;
        for (const shape of def.variants.values()) {
          if (shape.kind === "Tuple" && shape.types.some((t) => this.tyContainsArray(t, visited))) {
            return true;
          }
          if (shape.kind === "Record") {
            for (const fTy of shape.fields.values()) {
              if (this.tyContainsArray(fTy, visited)) return true;
            }
          }
        }
        return false;
      }
      case "ErrorSet":
        return ty.errors.some((e) => this.tyContainsArray(e, visited));
      default:
        return false;
    }
  }

  private smtValuesNotEqual(
    v1: SmtExpr,
    v2: SmtExpr,
    ty: Ty,
    extraDecls: SmtDecl[],
  ): SmtExpr {
    if (!this.tyContainsArray(ty)) {
      return smtNot(smtEq(v1, v2));
    }
    switch (ty.kind) {
      case "Array": {
        const info = this.smt.ensureArrayInfo(ty.element);
        const len1 = smtApp(info.lenField, v1);
        const len2 = smtApp(info.lenField, v2);
        const kName = this.smt.freshName("det_k");
        extraDecls.push({ kind: "DeclareConst", name: kName, sort: SMT_INT });
        const k = smtSym(kName);
        const e1 = smtSelect(smtApp(info.dataField, v1), k);
        const e2 = smtSelect(smtApp(info.dataField, v2), k);
        return smtOr([
          smtNot(smtEq(len1, len2)),
          smtAnd([
            smtGe(k, smtInt(0n)),
            smtLt(k, len1),
            this.smtValuesNotEqual(e1, e2, ty.element, extraDecls),
          ]),
        ]);
      }
      case "Opaque": {
        const base = this.smt.resolveOpaqueBase(ty);
        return base !== null
          ? this.smtValuesNotEqual(v1, v2, base, extraDecls)
          : smtNot(smtEq(v1, v2));
      }
      case "Tuple": {
        const dt = this.smt.getDatatypeInfo(ty);
        const fields = dt.ctors.get("Tuple")!.fieldNames;
        return smtOr(
          ty.elements.map((elTy, i) =>
            this.smtValuesNotEqual(smtApp(fields[i]!, v1), smtApp(fields[i]!, v2), elTy, extraDecls),
          ),
        );
      }
      case "Record": {
        const dt = this.smt.getDatatypeInfo(ty);
        const sortedKeys = [...ty.fields.keys()].sort();
        const fields = dt.ctors.get("Record")!.fieldNames;
        return smtOr(
          sortedKeys.map((k, i) =>
            this.smtValuesNotEqual(
              smtApp(fields[i]!, v1),
              smtApp(fields[i]!, v2),
              ty.fields.get(k)!,
              extraDecls,
            ),
          ),
        );
      }
      case "Struct": {
        const def = this.programModules.get(ty.moduleName)!.iface.structs.get(ty.name)!;
        const subst = makeTypeSubst(def.typeParams, ty.args);
        const dt = this.smt.getDatatypeInfo(ty);
        const fields = dt.ctors.get(ty.name)!.fieldNames;
        return smtOr(
          def.fieldOrder.map((fn, i) =>
            this.smtValuesNotEqual(
              smtApp(fields[i]!, v1),
              smtApp(fields[i]!, v2),
              substituteTy(def.fields.get(fn)!, subst),
              extraDecls,
            ),
          ),
        );
      }
      case "Adt":
      case "Error":
      case "ErrorSet": {
        const dt = this.smt.getDatatypeInfo(ty);
        const disjuncts: SmtExpr[] = [];
        const variants = this.enumerateVariants(ty);
        for (const v of variants) {
          const cInfo = dt.ctors.get(v.ctorKey);
          if (cInfo === undefined) continue;
          const is1 = smtIsCtor(cInfo.smtCtor, v1);
          const is2 = smtIsCtor(cInfo.smtCtor, v2);
          // Tag mismatch
          disjuncts.push(smtAnd([is1, smtNot(is2)]));
          // Same tag, field mismatch
          if (v.fieldTypes.length > 0) {
            const fieldNeqs = v.fieldTypes.map((fTy, i) =>
              this.smtValuesNotEqual(
                smtApp(cInfo.fieldNames[i]!, v1),
                smtApp(cInfo.fieldNames[i]!, v2),
                fTy,
                extraDecls,
              ),
            );
            disjuncts.push(smtAnd([is1, is2, smtOr(fieldNeqs)]));
          }
        }
        return disjuncts.length > 0 ? smtOr(disjuncts) : smtNot(smtEq(v1, v2));
      }
      default:
        return smtNot(smtEq(v1, v2));
    }
  }

  private enumerateVariants(
    ty: Extract<Ty, { kind: "Adt" | "Error" | "ErrorSet" }>,
  ): { readonly ctorKey: string; readonly fieldTypes: readonly Ty[] }[] {
    const out: { readonly ctorKey: string; readonly fieldTypes: readonly Ty[] }[] = [];
    if (ty.kind === "Adt") {
      if (ty.moduleName === "Core" && ty.name === "Outcome") {
        out.push({ ctorKey: "Ok", fieldTypes: [ty.args[0]!] });
        out.push({ ctorKey: "Fail", fieldTypes: [ty.args[1]!] });
        return out;
      }
      const def = this.programModules.get(ty.moduleName)?.iface.adts.get(ty.name);
      if (def === undefined) return out;
      const subst = makeTypeSubst(def.typeParams, ty.args);
      for (const [vName, rawShape] of def.variants) {
        const shape = substituteVariantShape(rawShape, subst);
        const fieldTypes =
          shape.kind === "Nullary"
            ? []
            : shape.kind === "Tuple"
              ? shape.types
              : [...shape.fields.values()];
        out.push({ ctorKey: vName, fieldTypes });
      }
      return out;
    }
    const errList: readonly ErrorTy[] = ty.kind === "Error" ? [ty] : ty.errors;
    for (const e of errList) {
      const eDef = this.programModules.get(e.moduleName)?.iface.errors.get(e.name);
      if (eDef === undefined) continue;
      for (const [vName, shape] of eDef.variants) {
        const ctorKey = this.smt.variantCtorKey(ty, e.moduleName, e.name, vName);
        const fieldTypes =
          shape.kind === "Nullary"
            ? []
            : shape.kind === "Tuple"
              ? shape.types
              : [...shape.fields.values()];
        out.push({ ctorKey, fieldTypes });
      }
    }
    return out;
  }

  // ==========================================================================
  // Value Well-Formedness Assumptions (Domain Bounds & Nominal Invariants: M1 + B8)
  // ==========================================================================

  private collectValueAssumptions(
    val: SmtExpr,
    ty: Ty,
    out: SmtExpr[],
    visited = new Set<string>(),
  ): void {
    switch (ty.kind) {
      case "Int":
        out.push(smtInRange(val, MIN_SAFE_INT_BIG, MAX_SAFE_INT_BIG));
        return;
      case "Int32":
        out.push(smtInRange(val, MIN_INT32_BIG, MAX_INT32_BIG));
        return;
      case "Decimal53":
        out.push(smtInRange(val, MIN_SAFE_INT_BIG, MAX_SAFE_INT_BIG));
        return;
      case "Domain": {
        out.push(smtInRange(val, ty.min, ty.max));
        const domDef = this.programModules.get(ty.moduleName)?.iface.domains.get(ty.name);
        if (domDef !== undefined) {
          for (const inv of domDef.decl.invariants) {
            out.push(this.lowerContractExprPure(inv, new Map([["self", val]]), ty.moduleName, out));
          }
        }
        return;
      }
      case "Opaque": {
        const ownerMod = this.programModules.get(ty.moduleName);
        const def = ownerMod?.iface.opaques.get(ty.name);
        if (def !== undefined) {
          const base = this.smt.resolveOpaqueBase(ty);
          if (base !== null) {
            this.collectValueAssumptions(val, base, out, visited);
          }
          for (const inv of def.decl.invariants) {
            out.push(this.lowerContractExprPure(inv, new Map([["self", val]]), ty.moduleName, out));
          }
        }
        return;
      }
      case "Struct": {
        const key = this.smt.tyKey(ty);
        if (visited.has(key)) return;
        const nextVisited = new Set(visited);
        nextVisited.add(key);
        const ownerMod = this.programModules.get(ty.moduleName);
        const def = ownerMod?.iface.structs.get(ty.name);
        if (def === undefined) return;
        const subst = makeTypeSubst(def.typeParams, ty.args);
        const dt = this.smt.getDatatypeInfo(ty);
        const ctorInfo = dt.ctors.get(ty.name)!;
        for (let i = 0; i < def.fieldOrder.length; i++) {
          const fName = def.fieldOrder[i]!;
          const fTy = substituteTy(def.fields.get(fName)!, subst);
          const fExpr = smtApp(ctorInfo.fieldNames[i]!, val);
          this.collectValueAssumptions(fExpr, fTy, out, nextVisited);
        }
        for (const inv of def.decl.invariants) {
          out.push(this.lowerContractExprPure(inv, new Map([["self", val]]), ty.moduleName, out));
        }
        return;
      }
      case "Record": {
        const dt = this.smt.getDatatypeInfo(ty);
        const sortedKeys = [...ty.fields.keys()].sort();
        const ctorInfo = dt.ctors.get("Record")!;
        for (let i = 0; i < sortedKeys.length; i++) {
          const k = sortedKeys[i]!;
          this.collectValueAssumptions(
            smtApp(ctorInfo.fieldNames[i]!, val),
            ty.fields.get(k)!,
            out,
            visited,
          );
        }
        return;
      }
      case "Tuple": {
        const dt = this.smt.getDatatypeInfo(ty);
        const ctorInfo = dt.ctors.get("Tuple")!;
        for (let i = 0; i < ty.elements.length; i++) {
          this.collectValueAssumptions(
            smtApp(ctorInfo.fieldNames[i]!, val),
            ty.elements[i]!,
            out,
            visited,
          );
        }
        return;
      }
      case "Adt":
      case "Error":
      case "ErrorSet": {
        const key = this.smt.tyKey(ty);
        if (visited.has(key)) return;
        const nextVisited = new Set(visited);
        nextVisited.add(key);
        const dt = this.smt.getDatatypeInfo(ty);
        const variants = this.enumerateVariants(ty);
        for (const v of variants) {
          const cInfo = dt.ctors.get(v.ctorKey);
          if (cInfo === undefined || v.fieldTypes.length === 0) continue;
          const vAssumptions: SmtExpr[] = [];
          for (let i = 0; i < v.fieldTypes.length; i++) {
            this.collectValueAssumptions(
              smtApp(cInfo.fieldNames[i]!, val),
              v.fieldTypes[i]!,
              vAssumptions,
              nextVisited,
            );
          }
          if (vAssumptions.length > 0) {
            out.push(smtImplies(smtIsCtor(cInfo.smtCtor, val), smtAnd(vAssumptions)));
          }
        }
        return;
      }
      case "Array": {
        const info = this.smt.ensureArrayInfo(ty.element);
        const lenExpr = smtApp(info.lenField, val);
        out.push(smtInRange(lenExpr, 0n, BigInt(ARRAY_MAX_LEN)));
        return;
      }
      default:
        return;
    }
  }

  private collectOutcomeAssumptionsFor(
    outcomeVal: SmtExpr,
    outcomeTy: Ty,
    sig: FnSig,
    out: SmtExpr[],
  ): void {
    const dt = this.smt.getDatatypeInfo(outcomeTy);
    const okInfo = dt.ctors.get("Ok")!;
    const failInfo = dt.ctors.get("Fail")!;

    if (sig.fails.length === 0) {
      out.push(smtIsCtor(okInfo.smtCtor, outcomeVal));
    }

    const okPayloadAssumptions: SmtExpr[] = [];
    this.collectValueAssumptions(
      smtApp(okInfo.fieldNames[0]!, outcomeVal),
      sig.returnType,
      okPayloadAssumptions,
    );
    if (okPayloadAssumptions.length > 0) {
      out.push(smtImplies(smtIsCtor(okInfo.smtCtor, outcomeVal), smtAnd(okPayloadAssumptions)));
    }

    if (sig.fails.length > 0) {
      const failVal = smtApp(failInfo.fieldNames[0]!, outcomeVal);
      const errTy = (outcomeTy as Extract<Ty, { kind: "Adt" }>).args[1]!;
      const failAssumptions: SmtExpr[] = [];
      this.collectValueAssumptions(failVal, errTy, failAssumptions);
      if (failAssumptions.length > 0) {
        out.push(smtImplies(smtIsCtor(failInfo.smtCtor, outcomeVal), smtAnd(failAssumptions)));
      }
    }
  }

  /** M1: Instantiates ground element well-formedness axioms at `xs[idx]` / `Array.get(xs, idx)`. */
  private instantiateArrayElementAxioms(
    arrExpr: SmtExpr,
    idxExpr: SmtExpr,
    elemExpr: SmtExpr,
    arrTy: Extract<Ty, { kind: "Array" }>,
    axiomSink: SmtExpr[] | null,
  ): void {
    if (axiomSink === null) return;
    const info = this.smt.ensureArrayInfo(arrTy.element);
    const lenExpr = smtApp(info.lenField, arrExpr);
    const elemAssumptions: SmtExpr[] = [];
    this.collectValueAssumptions(elemExpr, arrTy.element, elemAssumptions);
    if (elemAssumptions.length > 0) {
      axiomSink.push(
        smtImplies(
          smtAnd([smtGe(idxExpr, smtInt(0n)), smtLt(idxExpr, lenExpr)]),
          smtAnd(elemAssumptions),
        ),
      );
    }
  }

  private assembleOutcome(step: OutcomeStep, retTy: Ty): SmtExpr {
    const dt = this.smt.getDatatypeInfo(this.outcomeTy);
    const okCtor = dt.ctors.get("Ok")!.smtCtor;
    const failCtor = dt.ctors.get("Fail")!.smtCtor;

    // B2: only emit top-level DomainBound if not already checked on `step.normalVal`
    if (
      step.normalVal !== null &&
      retTy.kind === "Domain" &&
      !retTy.unnarrowed &&
      !this.isDomainAlreadyChecked(step.normalVal, domainIdentity(retTy), step.normalGuard)
    ) {
      this.emitDomainNarrowingVc(step.normalVal, retTy, step.normalGuard, this.fnDecl.span);
    }

    // M4: handle `unreachable`-only bodies where both normalVal === null and failBranches.length === 0
    if (step.normalVal === null && step.failBranches.length === 0) {
      const dummyName = this.smt.freshName("__unreach_outcome");
      this.smt.addDecl({ kind: "DeclareConst", name: dummyName, sort: smtSort(dt.sortName) });
      return smtSym(dummyName);
    }

    let result: SmtExpr =
      step.normalVal !== null
        ? smtApp(okCtor, step.normalVal)
        : smtApp(failCtor, step.failBranches[step.failBranches.length - 1]!.errVal);

    const startIdx = step.normalVal !== null ? step.failBranches.length - 1 : step.failBranches.length - 2;
    for (let i = startIdx; i >= 0; i--) {
      const fb = step.failBranches[i]!;
      const failOutcome = smtApp(failCtor, fb.errVal);
      if (fb.guard.length === 0) {
        result = failOutcome;
      } else {
        result = smtIte(smtAnd(fb.guard), failOutcome, result);
      }
    }
    return result;
  }

  // ==========================================================================
  // B2: Recursive Path-Aware Narrowing & Opaque Obligation Emitter
  // ==========================================================================

  private emitPathObligation(
    val: SmtExpr,
    valTy: Ty | undefined,
    steps: readonly PathStep[],
    stepIdx: number,
    target: { readonly kind: "Domain"; readonly ty: DomainTy } | { readonly kind: "Opaque"; readonly ty: OpaqueTy },
    pathCond: readonly SmtExpr[],
    span: Span,
  ): void {
    // Handle element-level obligations where `typecheck.ts` attaches the obligation directly to the
    // leaf scalar expression while still recording container provenance in `n.path` / `o.path`!
    if (
      target.kind === "Domain" &&
      valTy?.kind === "Domain" &&
      valTy.moduleName === target.ty.moduleName &&
      valTy.name === target.ty.name
    ) {
      this.emitDomainNarrowingVc(val, target.ty, pathCond, span);
      return;
    }
    if (
      target.kind === "Opaque" &&
      valTy !== undefined &&
      ((valTy.kind === "Opaque" &&
        valTy.moduleName === target.ty.moduleName &&
        valTy.name === target.ty.name) ||
        (stepIdx < steps.length &&
          valTy.kind !== "Tuple" &&
          valTy.kind !== "Record" &&
          valTy.kind !== "Struct" &&
          valTy.kind !== "Array" &&
          valTy.kind !== "Adt" &&
          valTy.kind !== "Error" &&
          valTy.kind !== "ErrorSet"))
    ) {
      this.emitOpaqueInvariantVcs(val, target.ty, pathCond, span);
      return;
    }

    if (stepIdx >= steps.length) {
      // If we landed on an ADT (e.g. `Opt(Score~)` -> `Opt(Score)` without a ctor path step),
      // recursively descend through every variant payload guarded by `is_Ctor(val)`!
      if (valTy !== undefined && (valTy.kind === "Adt" || valTy.kind === "Error" || valTy.kind === "ErrorSet")) {
        const dt = this.smt.getDatatypeInfo(valTy);
        const variants = this.enumerateVariants(valTy);
        for (const v of variants) {
          const cInfo = dt.ctors.get(v.ctorKey);
          if (cInfo === undefined || v.fieldTypes.length === 0) continue;
          const vCond = [...pathCond, smtIsCtor(cInfo.smtCtor, val)];
          for (let i = 0; i < v.fieldTypes.length; i++) {
            const fTy = v.fieldTypes[i]!;
            const fVal = smtApp(cInfo.fieldNames[i]!, val);
            if (target.kind === "Domain") {
              if (
                fTy.kind === "Domain" &&
                fTy.moduleName === target.ty.moduleName &&
                fTy.name === target.ty.name
              ) {
                this.emitDomainNarrowingVc(fVal, target.ty, vCond, span);
              } else {
                this.emitPathObligation(fVal, fTy, steps, stepIdx, target, vCond, span);
              }
            } else {
              const base = this.smt.resolveOpaqueBase(target.ty);
              if (
                (fTy.kind === "Opaque" && fTy.moduleName === target.ty.moduleName && fTy.name === target.ty.name) ||
                (base !== null && this.smt.tyKey(fTy) === this.smt.tyKey(base))
              ) {
                this.emitOpaqueInvariantVcs(fVal, target.ty, vCond, span);
              }
            }
          }
        }
        return;
      }

      if (target.kind === "Domain") {
        this.emitDomainNarrowingVc(val, target.ty, pathCond, span);
      } else {
        this.emitOpaqueInvariantVcs(val, target.ty, pathCond, span);
      }
      return;
    }

    const step = steps[stepIdx]!;
    if (step.kind === "TupleIndex" && valTy?.kind === "Tuple") {
      const dt = this.smt.getDatatypeInfo(valTy);
      const elemVal = smtApp(dt.ctors.get("Tuple")!.fieldNames[step.index]!, val);
      this.emitPathObligation(elemVal, valTy.elements[step.index], steps, stepIdx + 1, target, pathCond, span);
      return;
    }
    if (step.kind === "Field" && (valTy?.kind === "Record" || valTy?.kind === "Struct")) {
      const fVal = this.projectField(val, valTy, step.name);
      const fTy = this.getFieldType(valTy, step.name);
      this.emitPathObligation(fVal, fTy, steps, stepIdx + 1, target, pathCond, span);
      return;
    }
    if (step.kind === "ArrayElem" && valTy?.kind === "Array") {
      const info = this.smt.ensureArrayInfo(valTy.element);
      const kName = this.smt.freshName("narrow_k");
      this.smt.addDecl({ kind: "DeclareConst", name: kName, sort: SMT_INT });
      const k = smtSym(kName);
      const lenExpr = smtApp(info.lenField, val);
      const elemVal = smtSelect(smtApp(info.dataField, val), k);
      const elemCond = [...pathCond, smtGe(k, smtInt(0n)), smtLt(k, lenExpr)];
      this.emitPathObligation(elemVal, valTy.element, steps, stepIdx + 1, target, elemCond, span);
      return;
    }
  }

  private emitOpaqueInvariantVcs(
    val: SmtExpr,
    opTy: OpaqueTy,
    pathCond: readonly SmtExpr[],
    span: Span,
    kind: VcKind = "OpaqueInvariant",
  ): void {
    const def = this.programModules.get(opTy.moduleName)?.iface.opaques.get(opTy.name);
    if (def === undefined) return;
    for (let i = 0; i < def.decl.invariants.length; i++) {
      const invSmt = this.lowerContractExprPure(
        def.decl.invariants[i]!,
        new Map([["self", val]]),
        def.moduleName,
        this.extraAssumptions,
      );
      this.emitVc(
        kind,
        `opaque '${def.name}' invariant #${i + 1}`,
        pathCond,
        invSmt,
        span,
      );
    }
  }

  // ==========================================================================
  // Executable Body Symbolic Lowering (Path-Sensitive Safety VCs)
  // ==========================================================================

  private lowerExecExpr(
    expr: Expr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
  ): OutcomeStep {
    const step = this.lowerExecExprCore(expr, env, pathCond);
    if (step.normalVal !== null) {
      const exprTy = this.mod.exprTypes.get(expr);
      const narrowings = this.narrowingsByExpr.get(expr);
      if (narrowings !== undefined) {
        for (const n of narrowings) {
          const steps = parseObligationPath(n.path);
          if (steps.length === 0 && exprTy?.kind !== "Adt" && exprTy?.kind !== "Error" && exprTy?.kind !== "ErrorSet") {
            this.emitDomainNarrowingVc(step.normalVal, n.targetDomain, step.normalGuard, n.span);
          } else {
            this.emitPathObligation(
              step.normalVal,
              exprTy,
              steps,
              0,
              { kind: "Domain", ty: n.targetDomain },
              step.normalGuard,
              n.span,
            );
          }
        }
      }
      const opaques = this.opaquesByExpr.get(expr);
      if (opaques !== undefined) {
        for (const o of opaques) {
          const steps = parseObligationPath(o.path);
          if (steps.length === 0 && exprTy?.kind !== "Adt" && exprTy?.kind !== "Error" && exprTy?.kind !== "ErrorSet") {
            this.emitOpaqueInvariantVcs(step.normalVal, o.targetOpaque, step.normalGuard, o.span);
          } else {
            this.emitPathObligation(
              step.normalVal,
              exprTy,
              steps,
              0,
              { kind: "Opaque", ty: o.targetOpaque },
              step.normalGuard,
              o.span,
            );
          }
        }
      }
    }
    return step;
  }

  private lowerExecExprCore(
    expr: Expr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
  ): OutcomeStep {
    const ok = (
      val: SmtExpr,
      guard: readonly SmtExpr[] = pathCond,
      failBranches: OutcomeStep["failBranches"] = [],
    ): OutcomeStep => ({
      normalVal: val,
      normalGuard: guard,
      failBranches,
    });

    switch (expr.kind) {
      case "UnitExpr":
        this.smt.ensureUnitSort();
        return ok(smtSym("C_Unit"));

      case "BoolLitExpr":
        return ok(smtBool(expr.value));

      case "StringLitExpr":
      case "MultilineStringLitExpr":
        return ok(this.smt.internStringLiteral(expr.value));

      case "IntLitExpr": {
        const ty = this.mod.exprTypes.get(expr);
        const big = BigInt(expr.digits);
        return ok(ty?.kind === "WrapInt32" ? smtBv32(big) : smtInt(big));
      }

      case "DecimalLitExpr":
        return ok(smtInt(BigInt(expr.intPart + expr.fracPart)));

      case "VarExpr": {
        const v = env.get(expr.name);
        if (v === undefined) throw new Error(`VCGen: unbound variable '${expr.name}'`);
        return ok(v);
      }

      case "PathExpr": {
        const constVal = this.tryLowerConstantPath(expr);
        if (constVal !== null) return ok(constVal);
        return ok(this.lowerPathExpr(expr));
      }

      case "ParenExpr":
        return this.lowerExecExpr(expr.inner, env, pathCond);

      case "UnreachableExpr":
        this.emitVc("Unreachable", "unreachable branch must be impossible", pathCond, SMT_FALSE, expr.span);
        return { normalVal: null, normalGuard: pathCond, failBranches: [] };

      case "FailExpr": {
        const errStep = this.lowerExecExpr(expr.error, env, pathCond);
        const fails = [...errStep.failBranches];
        if (errStep.normalVal !== null) {
          const wrapped = this.liftErrorToOutcomeErrorSort(
            errStep.normalVal,
            this.mod.exprTypes.get(expr.error)!,
          );
          fails.push({ guard: errStep.normalGuard, errVal: wrapped });
        }
        return { normalVal: null, normalGuard: pathCond, failBranches: fails };
      }

      case "BlockExpr":
        return this.lowerExecBlock(expr, env, pathCond);

      case "IfExpr":
        return this.lowerExecIf(expr, env, pathCond);

      case "MatchExpr":
        return this.lowerExecMatch(expr, env, pathCond);

      case "TupleExpr": {
        const ty = this.mod.exprTypes.get(expr)!;
        const dt = this.smt.getDatatypeInfo(ty);
        const ctor = dt.ctors.get("Tuple")!.smtCtor;
        const elems: SmtExpr[] = [];
        const fails: { readonly guard: readonly SmtExpr[]; readonly errVal: SmtExpr }[] = [];
        let curGuard = pathCond;
        for (const el of expr.elements) {
          const s = this.lowerExecExpr(el, env, curGuard);
          fails.push(...s.failBranches);
          if (s.normalVal === null) return { normalVal: null, normalGuard: curGuard, failBranches: fails };
          elems.push(s.normalVal);
          curGuard = s.normalGuard;
        }
        return ok(smtApp(ctor, ...elems), curGuard, fails);
      }

      case "ArrayExpr": {
        const ty = this.mod.exprTypes.get(expr) as Extract<Ty, { kind: "Array" }>;
        const info = this.smt.ensureArrayInfo(ty.element);
        const baseName = this.smt.freshName("arr_lit_data");
        this.smt.addDecl({
          kind: "DeclareConst",
          name: baseName,
          sort: smtArraySort(SMT_INT, info.elemSort),
        });
        let dataExpr: SmtExpr = smtSym(baseName);
        const fails: { readonly guard: readonly SmtExpr[]; readonly errVal: SmtExpr }[] = [];
        let curGuard = pathCond;
        for (let i = 0; i < expr.elements.length; i++) {
          const s = this.lowerExecExpr(expr.elements[i]!, env, curGuard);
          fails.push(...s.failBranches);
          if (s.normalVal === null) return { normalVal: null, normalGuard: curGuard, failBranches: fails };
          dataExpr = smtStore(dataExpr, smtInt(i), s.normalVal);
          curGuard = s.normalGuard;
        }
        return ok(smtApp(info.mkCtor, smtInt(expr.elements.length), dataExpr), curGuard, fails);
      }

      case "RecordLitExpr": {
        const ty = this.mod.exprTypes.get(expr) as Extract<Ty, { kind: "Record" }>;
        const dt = this.smt.getDatatypeInfo(ty);
        const cInfo = dt.ctors.get("Record")!;
        const sortedKeys = [...ty.fields.keys()].sort();
        const fails: { readonly guard: readonly SmtExpr[]; readonly errVal: SmtExpr }[] = [];
        let curGuard = pathCond;
        let spreadVal: SmtExpr | null = null;
        if (expr.spread !== null) {
          const spS = this.lowerExecExpr(expr.spread, env, curGuard);
          fails.push(...spS.failBranches);
          if (spS.normalVal === null) return { normalVal: null, normalGuard: curGuard, failBranches: fails };
          spreadVal = spS.normalVal;
          curGuard = spS.normalGuard;
        }
        const overrides = new Map<string, SmtExpr>();
        for (const f of expr.fields) {
          const s = this.lowerExecExpr(f.value, env, curGuard);
          fails.push(...s.failBranches);
          if (s.normalVal === null) return { normalVal: null, normalGuard: curGuard, failBranches: fails };
          overrides.set(f.name.name, s.normalVal);
          curGuard = s.normalGuard;
        }
        const fieldVals = sortedKeys.map((k, i) => overrides.get(k) ?? smtApp(cInfo.fieldNames[i]!, spreadVal!));
        return ok(smtApp(cInfo.smtCtor, ...fieldVals), curGuard, fails);
      }

      case "StructLitExpr":
        return this.lowerExecStructLit(expr, env, pathCond);

      case "UnaryExpr":
        return this.lowerExecUnary(expr, env, pathCond);

      case "BinaryExpr":
        return this.lowerExecBinary(expr, env, pathCond);

      case "FieldExpr":
        return this.lowerExecField(expr, env, pathCond);

      case "TupleIndexExpr": {
        const ts = this.lowerExecExpr(expr.target, env, pathCond);
        if (ts.normalVal === null) return ts;
        const targetTy = this.mod.exprTypes.get(expr.target)!;
        const dt = this.smt.getDatatypeInfo(targetTy);
        const field = dt.ctors.get("Tuple")!.fieldNames[expr.index]!;
        return ok(smtApp(field, ts.normalVal), ts.normalGuard, ts.failBranches);
      }

      case "IndexExpr": {
        const arrS = this.lowerExecExpr(expr.target, env, pathCond);
        if (arrS.normalVal === null) return arrS;
        const idxS = this.lowerExecExpr(expr.index, env, arrS.normalGuard);
        const fails = [...arrS.failBranches, ...idxS.failBranches];
        if (idxS.normalVal === null) return { normalVal: null, normalGuard: idxS.normalGuard, failBranches: fails };
        const arrTy = this.mod.exprTypes.get(expr.target) as Extract<Ty, { kind: "Array" }>;
        const info = this.smt.ensureArrayInfo(arrTy.element);
        const lenExpr = smtApp(info.lenField, arrS.normalVal);
        this.emitVc(
          "ArrayBounds",
          "array index in bounds [0, len)",
          idxS.normalGuard,
          smtAnd([smtGe(idxS.normalVal, smtInt(0n)), smtLt(idxS.normalVal, lenExpr)]),
          expr.span,
        );
        const elemExpr = smtSelect(smtApp(info.dataField, arrS.normalVal), idxS.normalVal);
        // M1: instantiate ground element well-formedness axioms for `arr[idx]`!
        this.instantiateArrayElementAxioms(arrS.normalVal, idxS.normalVal, elemExpr, arrTy, this.extraAssumptions);
        return ok(elemExpr, idxS.normalGuard, fails);
      }

      case "CallExpr":
        return this.lowerExecCall(expr, null, env, pathCond);

      case "PipeExpr": {
        const leftS = this.lowerExecExpr(expr.left, env, pathCond);
        if (leftS.normalVal === null) return leftS;
        const leftTy = this.mod.exprTypes.get(expr.left)!;
        const rightTarget =
          expr.right.kind === "TryPropagateExpr"
            ? expr.right.target
            : expr.right.kind === "ParenExpr"
              ? expr.right.inner
              : expr.right;
        if (rightTarget.kind === "CallExpr") {
          const callS = this.lowerExecCall(
            rightTarget,
            { expr: leftS.normalVal, ty: leftTy },
            env,
            leftS.normalGuard,
          );
          return {
            normalVal: callS.normalVal,
            normalGuard: callS.normalGuard,
            failBranches: [...leftS.failBranches, ...callS.failBranches],
          };
        }
        throw new Error("VCGen: unsupported pipe target in Phase 0B");
      }

      case "TryPropagateExpr":
        return this.lowerExecExpr(expr.target, env, pathCond);

      case "TryExpr":
        return this.lowerExecTry(expr, env, pathCond);

      default:
        throw new Error(`VCGen: unsupported executable expression kind '${expr.kind}'`);
    }
  }

  private lowerExecBlock(
    block: BlockExpr,
    parentEnv: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
  ): OutcomeStep {
    const env = new Map(parentEnv);
    let curGuard = pathCond;
    const allFails: { readonly guard: readonly SmtExpr[]; readonly errVal: SmtExpr }[] = [];

    for (const stmt of block.stmts) {
      if (stmt.kind === "LetStmt") {
        const s = this.lowerExecExpr(stmt.value, env, curGuard);
        allFails.push(...s.failBranches);
        if (s.normalVal === null) {
          return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
        }
        const valTy = this.mod.exprTypes.get(stmt.value)!;
        // Perf P1: bind non-trivial `let` values to fresh SSA constant so let-chains stay strictly O(n)!
        const boundVal = this.bindSsa("let_v", s.normalVal, valTy, s.normalGuard);
        this.bindPatternSmt(stmt.pattern, boundVal, valTy, env);
        curGuard = s.normalGuard;
      } else {
        const s = this.lowerExecExpr(stmt.expr, env, curGuard);
        allFails.push(...s.failBranches);
        if (s.normalVal === null) {
          return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
        }
        curGuard = s.normalGuard;
      }
    }

    if (block.tail !== null) {
      const tailS = this.lowerExecExpr(block.tail, env, curGuard);
      return {
        normalVal: tailS.normalVal,
        normalGuard: tailS.normalGuard,
        failBranches: [...allFails, ...tailS.failBranches],
      };
    }

    this.smt.ensureUnitSort();
    return { normalVal: smtSym("C_Unit"), normalGuard: curGuard, failBranches: allFails };
  }

  private lowerExecIf(
    expr: IfExpr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
  ): OutcomeStep {
    const condS = this.lowerExecExpr(expr.condition, env, pathCond);
    if (condS.normalVal === null) return condS;

    const cond = condS.normalVal;
    const thenGuard = [...condS.normalGuard, cond];
    const elseGuard = [...condS.normalGuard, smtNot(cond)];

    const thenS = this.lowerExecExpr(expr.thenBranch, env, thenGuard);

    if (expr.elseBranch === null) {
      if (thenS.normalVal === null) {
        this.smt.ensureUnitSort();
        return {
          normalVal: smtSym("C_Unit"),
          normalGuard: elseGuard,
          failBranches: [...condS.failBranches, ...thenS.failBranches],
        };
      }
      this.smt.ensureUnitSort();
      return {
        normalVal: smtSym("C_Unit"),
        normalGuard: condS.normalGuard,
        failBranches: [...condS.failBranches, ...thenS.failBranches],
      };
    }

    const elseS = this.lowerExecExpr(expr.elseBranch, env, elseGuard);
    const allFails = [...condS.failBranches, ...thenS.failBranches, ...elseS.failBranches];

    if (thenS.normalVal === null && elseS.normalVal === null) {
      return { normalVal: null, normalGuard: condS.normalGuard, failBranches: allFails };
    }
    if (thenS.normalVal === null) {
      return { normalVal: elseS.normalVal, normalGuard: elseS.normalGuard, failBranches: allFails };
    }
    if (elseS.normalVal === null) {
      return { normalVal: thenS.normalVal, normalGuard: thenS.normalGuard, failBranches: allFails };
    }
    return {
      normalVal: smtIte(cond, thenS.normalVal, elseS.normalVal),
      normalGuard: condS.normalGuard,
      failBranches: allFails,
    };
  }

  private lowerExecMatch(
    expr: MatchExpr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
  ): OutcomeStep {
    const scrutS = this.lowerExecExpr(expr.scrutinee, env, pathCond);
    if (scrutS.normalVal === null) return scrutS;
    const compiled = this.mod.compiledMatches.get(expr)!;
    const treeStep = this.lowerDecisionTreeExec(
      compiled,
      expr.arms,
      scrutS.normalVal,
      env,
      scrutS.normalGuard,
    );
    return {
      normalVal: treeStep.normalVal,
      normalGuard: treeStep.normalGuard,
      failBranches: [...scrutS.failBranches, ...treeStep.failBranches],
    };
  }

  /**
   * B3: Properly merges ALL normal-resuming branches (caught fail branches + body normal branch)
   * without leaking `bodyS.normalGuard` after `catch`!
   */
  private lowerExecTry(
    expr: TryExpr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
  ): OutcomeStep {
    const bodyS = this.lowerExecExpr(expr.body, env, pathCond);
    const compiled = this.mod.compiledMatches.get(expr)!;
    const outerFails: { readonly guard: readonly SmtExpr[]; readonly errVal: SmtExpr }[] = [];
    const normalBranches: { readonly guard: readonly SmtExpr[]; readonly val: SmtExpr }[] = [];

    for (const fb of bodyS.failBranches) {
      const handled = this.lowerDecisionTreeExec(compiled, expr.arms, fb.errVal, env, fb.guard);
      outerFails.push(...handled.failBranches);
      if (handled.normalVal !== null) {
        normalBranches.push({ guard: handled.normalGuard, val: handled.normalVal });
      }
    }

    if (bodyS.normalVal !== null) {
      normalBranches.push({ guard: bodyS.normalGuard, val: bodyS.normalVal });
    }

    if (normalBranches.length === 0) {
      return { normalVal: null, normalGuard: pathCond, failBranches: outerFails };
    }

    // Fold right-to-left so earlier fail branches take precedence over later ones and normal body
    let mergedVal = normalBranches[normalBranches.length - 1]!.val;
    for (let i = normalBranches.length - 2; i >= 0; i--) {
      const br = normalBranches[i]!;
      mergedVal = smtIte(smtAnd(br.guard), br.val, mergedVal);
    }

    const mergedGuard: readonly SmtExpr[] =
      normalBranches.length === 1
        ? normalBranches[0]!.guard
        : [...pathCond, smtOr(normalBranches.map((b) => smtAnd(b.guard)))];

    return { normalVal: mergedVal, normalGuard: mergedGuard, failBranches: outerFails };
  }

  /**
   * Walks the shared typed `DecisionTree` from `patterns.ts`, emitting ONE path-sensitive
   * VC branch per `DecisionLeaf` alternative (NEVER merging refinements across or-patterns!)
   * and preserving exact normal-branch disjunction guards (M6).
   */
  private lowerDecisionTreeExec(
    compiled: CompiledMatch,
    arms: readonly MatchArm[],
    scrutinee: SmtExpr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
  ): OutcomeStep {
    const walk = (node: DecisionTree, curCond: readonly SmtExpr[]): OutcomeStep => {
      if (node.kind === "Fail") {
        this.emitVc("Unreachable", `non-exhaustive match: ${node.missingWitness}`, curCond, SMT_FALSE, null);
        return { normalVal: null, normalGuard: curCond, failBranches: [] };
      }
      if (node.kind === "Leaf") {
        if (node.isUnreachable) {
          this.emitVc(
            "Unreachable",
            "unreachable match alternative must be impossible",
            curCond,
            SMT_FALSE,
            node.altSpan,
          );
          return { normalVal: null, normalGuard: curCond, failBranches: [] };
        }
        const armEnv = new Map(env);
        for (const b of node.bindings) {
          armEnv.set(b.name, this.lowerAccessPath(scrutinee, compiled.scrutineeType, b.path));
        }
        return this.lowerExecExpr(arms[node.armIndex]!.body, armEnv, curCond);
      }

      const scrutVal = this.lowerAccessPath(scrutinee, compiled.scrutineeType, node.path);
      const branchResults: { readonly testExpr: SmtExpr; readonly step: OutcomeStep }[] = [];
      const negatedPrior: SmtExpr[] = [];
      const allFails: { readonly guard: readonly SmtExpr[]; readonly errVal: SmtExpr }[] = [];

      for (const br of node.branches) {
        const testExpr = this.lowerSwitchTest(scrutVal, node.scrutineeType, br.test);
        const brCond = [...curCond, ...negatedPrior, testExpr];
        const brStep = walk(br.subtree, brCond);
        branchResults.push({ testExpr, step: brStep });
        allFails.push(...brStep.failBranches);
        negatedPrior.push(smtNot(testExpr));
      }

      let defStep: OutcomeStep | null = null;
      if (node.defaultBranch !== null) {
        defStep = walk(node.defaultBranch, [...curCond, ...negatedPrior]);
        allFails.push(...defStep.failBranches);
      }

      // M6: collect ALL normal-resuming branch guards so negated fail-arm guards are NEVER dropped!
      const normalGuards: (readonly SmtExpr[])[] = [];
      let accVal: SmtExpr | null = null;

      if (defStep !== null && defStep.normalVal !== null) {
        accVal = defStep.normalVal;
        normalGuards.push(defStep.normalGuard);
      }

      for (let i = branchResults.length - 1; i >= 0; i--) {
        const { testExpr, step } = branchResults[i]!;
        if (step.normalVal === null) continue;
        accVal = accVal === null ? step.normalVal : smtIte(testExpr, step.normalVal, accVal);
        normalGuards.push(step.normalGuard);
      }

      const accGuard: readonly SmtExpr[] =
        normalGuards.length === 0
          ? curCond
          : normalGuards.length === 1
            ? normalGuards[0]!
            : [...curCond, smtOr(normalGuards.map((g) => smtAnd(g)))];

      return { normalVal: accVal, normalGuard: accGuard, failBranches: allFails };
    };

    return walk(compiled.tree, pathCond);
  }

  private lowerExecStructLit(
    expr: StructLitExpr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
  ): OutcomeStep {
    const ty = this.mod.exprTypes.get(expr)!;
    const segs = expr.path.segments.map((s) => s.name);
    const leaf = segs[segs.length - 1]!;
    const allFails: { readonly guard: readonly SmtExpr[]; readonly errVal: SmtExpr }[] = [];
    let curGuard = pathCond;

    if (ty.kind === "Adt" || ty.kind === "Error" || ty.kind === "ErrorSet") {
      const dt = this.smt.getDatatypeInfo(ty);
      const owner = this.resolveVariantOwner(ty, segs);
      const cKey = this.smt.variantCtorKey(ty, owner.moduleName, owner.name, leaf);
      const cInfo = dt.ctors.get(cKey)!;
      const shape = this.getVariantShape(ty, owner.moduleName, owner.name, leaf);
      const fieldOrder = shape?.kind === "Record" ? [...shape.fields.keys()] : expr.fields.map((f) => f.name.name);

      const evaluated = new Map<string, SmtExpr>();
      for (const f of expr.fields) {
        const s = this.lowerExecExpr(f.value, env, curGuard);
        allFails.push(...s.failBranches);
        if (s.normalVal === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
        evaluated.set(f.name.name, s.normalVal);
        curGuard = s.normalGuard;
      }
      const args = fieldOrder.map((fn) => evaluated.get(fn)!);
      return { normalVal: smtApp(cInfo.smtCtor, ...args), normalGuard: curGuard, failBranches: allFails };
    }

    if (ty.kind !== "Struct") {
      throw new Error(`VCGen: unexpected StructLitExpr type ${ty.kind}`);
    }
    const structDef = this.programModules.get(ty.moduleName)!.iface.structs.get(ty.name)!;
    const subst = makeTypeSubst(structDef.typeParams, ty.args);
    const dt = this.smt.getDatatypeInfo(ty);
    const cInfo = dt.ctors.get(ty.name)!;

    let spreadVal: SmtExpr | null = null;
    if (expr.spread !== null) {
      const spS = this.lowerExecExpr(expr.spread, env, curGuard);
      allFails.push(...spS.failBranches);
      if (spS.normalVal === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
      spreadVal = spS.normalVal;
      curGuard = spS.normalGuard;
    }

    const overrides = new Map<string, { readonly val: SmtExpr; readonly expr: Expr }>();
    for (const f of expr.fields) {
      const s = this.lowerExecExpr(f.value, env, curGuard);
      allFails.push(...s.failBranches);
      if (s.normalVal === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
      overrides.set(f.name.name, { val: s.normalVal, expr: f.value });
      curGuard = s.normalGuard;
    }

    const fieldVals: SmtExpr[] = [];
    for (let i = 0; i < structDef.fieldOrder.length; i++) {
      const fName = structDef.fieldOrder[i]!;
      const fTy = substituteTy(structDef.fields.get(fName)!, subst);
      const ov = overrides.get(fName);
      if (ov !== undefined) {
        if (
          fTy.kind === "Domain" &&
          !fTy.unnarrowed &&
          !this.narrowingsByExpr.has(ov.expr) &&
          !this.isDomainAlreadyChecked(ov.val, domainIdentity(fTy), curGuard)
        ) {
          this.emitDomainNarrowingVc(ov.val, fTy, curGuard, expr.span);
        }
        fieldVals.push(ov.val);
      } else if (spreadVal !== null) {
        fieldVals.push(smtApp(cInfo.fieldNames[i]!, spreadVal));
      } else {
        throw new Error(`VCGen: missing struct field '${fName}'`);
      }
    }

    const structExpr = smtApp(cInfo.smtCtor, ...fieldVals);
    this.emitStructInvariantVcs(structDef, structExpr, curGuard, expr.span);
    return { normalVal: structExpr, normalGuard: curGuard, failBranches: allFails };
  }

  private lowerExecUnary(
    expr: UnaryExpr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
  ): OutcomeStep {
    const ty = this.mod.exprTypes.get(expr);
    if (expr.op === "-" && expr.operand.kind === "IntLitExpr") {
      const big = -BigInt(expr.operand.digits);
      return {
        normalVal: ty?.kind === "WrapInt32" ? smtBv32(big) : smtInt(big),
        normalGuard: pathCond,
        failBranches: [],
      };
    }
    if (expr.op === "-" && expr.operand.kind === "DecimalLitExpr") {
      return {
        normalVal: smtInt(-BigInt(expr.operand.intPart + expr.operand.fracPart)),
        normalGuard: pathCond,
        failBranches: [],
      };
    }

    const s = this.lowerExecExpr(expr.operand, env, pathCond);
    if (s.normalVal === null) return s;
    if (expr.op === "!") {
      return { normalVal: smtNot(s.normalVal), normalGuard: s.normalGuard, failBranches: s.failBranches };
    }
    if (ty?.kind === "WrapInt32") {
      return {
        normalVal: smtBvNeg(s.normalVal),
        normalGuard: s.normalGuard,
        failBranches: s.failBranches,
      };
    }
    const res = smtNeg(s.normalVal);
    this.emitBaseRepOverflowVc(res, ty, s.normalGuard, expr.span, "unary negation");
    return { normalVal: res, normalGuard: s.normalGuard, failBranches: s.failBranches };
  }

  private lowerExecBinary(
    expr: BinaryExpr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
  ): OutcomeStep {
    if (expr.op === "&&") {
      const lhs = this.lowerExecExpr(expr.left, env, pathCond);
      if (lhs.normalVal === null) return lhs;
      const rhs = this.lowerExecExpr(expr.right, env, [...lhs.normalGuard, lhs.normalVal]);
      const allFails = [...lhs.failBranches, ...rhs.failBranches];
      if (rhs.normalVal === null) {
        return {
          normalVal: smtBool(false),
          normalGuard: [...lhs.normalGuard, smtNot(lhs.normalVal)],
          failBranches: allFails,
        };
      }
      return {
        normalVal: smtAnd([lhs.normalVal, rhs.normalVal]),
        normalGuard: lhs.normalGuard,
        failBranches: allFails,
      };
    }
    if (expr.op === "||") {
      const lhs = this.lowerExecExpr(expr.left, env, pathCond);
      if (lhs.normalVal === null) return lhs;
      const rhs = this.lowerExecExpr(expr.right, env, [...lhs.normalGuard, smtNot(lhs.normalVal)]);
      const allFails = [...lhs.failBranches, ...rhs.failBranches];
      if (rhs.normalVal === null) {
        return {
          normalVal: smtBool(true),
          normalGuard: [...lhs.normalGuard, lhs.normalVal],
          failBranches: allFails,
        };
      }
      return {
        normalVal: smtOr([lhs.normalVal, rhs.normalVal]),
        normalGuard: lhs.normalGuard,
        failBranches: allFails,
      };
    }

    const lhs = this.lowerExecExpr(expr.left, env, pathCond);
    if (lhs.normalVal === null) return lhs;
    const rhs = this.lowerExecExpr(expr.right, env, lhs.normalGuard);
    const allFails = [...lhs.failBranches, ...rhs.failBranches];
    if (rhs.normalVal === null) {
      return { normalVal: null, normalGuard: rhs.normalGuard, failBranches: allFails };
    }

    const a = lhs.normalVal;
    const b = rhs.normalVal;
    const g = rhs.normalGuard;
    const leftTy = this.mod.exprTypes.get(expr.left);
    const ty = this.mod.exprTypes.get(expr);

    // B5: Exact `QF_BV(32)` semantics for `WrapInt32`
    if (leftTy?.kind === "WrapInt32") {
      return {
        normalVal: this.lowerWrapInt32Binary(expr.op, a, b, g, expr.span, "DivByZero"),
        normalGuard: g,
        failBranches: allFails,
      };
    }

    switch (expr.op) {
      case "==":
        return { normalVal: smtEq(a, b), normalGuard: g, failBranches: allFails };
      case "!=":
        return { normalVal: smtNot(smtEq(a, b)), normalGuard: g, failBranches: allFails };
      case "<":
        return { normalVal: smtLt(a, b), normalGuard: g, failBranches: allFails };
      case "<=":
        return { normalVal: smtLe(a, b), normalGuard: g, failBranches: allFails };
      case ">":
        return { normalVal: smtGt(a, b), normalGuard: g, failBranches: allFails };
      case ">=":
        return { normalVal: smtGe(a, b), normalGuard: g, failBranches: allFails };
      case "+": {
        const res = smtAdd(a, b);
        this.emitBaseRepOverflowVc(res, ty, g, expr.span, "addition");
        return { normalVal: res, normalGuard: g, failBranches: allFails };
      }
      case "-": {
        const res = smtSub(a, b);
        this.emitBaseRepOverflowVc(res, ty, g, expr.span, "subtraction");
        return { normalVal: res, normalGuard: g, failBranches: allFails };
      }
      case "*": {
        const res = smtMul(a, b);
        this.emitBaseRepOverflowVc(res, ty, g, expr.span, "multiplication");
        return { normalVal: res, normalGuard: g, failBranches: allFails };
      }
      case "/": {
        this.emitVc("DivByZero", "division divisor must be non-zero", g, smtNot(smtEq(b, smtInt(0n))), expr.span);
        if (this.isInt32Like(ty)) {
          this.emitVc(
            "Overflow",
            "Int32.MIN / -1 overflow check",
            g,
            smtNot(smtAnd([smtEq(a, smtInt(MIN_INT32_BIG)), smtEq(b, smtInt(-1n))])),
            expr.span,
          );
        }
        return { normalVal: smtTruncDiv(a, b, this.smt.freshName("__td")), normalGuard: g, failBranches: allFails };
      }
      case "%": {
        this.emitVc("DivByZero", "remainder divisor must be non-zero", g, smtNot(smtEq(b, smtInt(0n))), expr.span);
        return { normalVal: smtTruncRem(a, b, this.smt.freshName("__tr")), normalGuard: g, failBranches: allFails };
      }
      default:
        throw new Error(`VCGen: unsupported binary op '${expr.op}'`);
    }
  }

  private lowerWrapInt32Binary(
    op: BinaryExpr["op"],
    a: SmtExpr,
    b: SmtExpr,
    pathCond: readonly SmtExpr[],
    span: Span,
    divVcKind: VcKind | null,
  ): SmtExpr {
    switch (op) {
      case "==":
        return smtEq(a, b);
      case "!=":
        return smtNot(smtEq(a, b));
      case "<":
        return smtBvSlt(a, b);
      case "<=":
        return smtBvSle(a, b);
      case ">":
        return smtBvSgt(a, b);
      case ">=":
        return smtBvSge(a, b);
      case "+":
        return smtBvAdd(a, b);
      case "-":
        return smtBvSub(a, b);
      case "*":
        return smtBvMul(a, b);
      case "/":
        if (divVcKind !== null) {
          this.emitVc(divVcKind, "WrapInt32 division divisor must be non-zero", pathCond, smtNot(smtEq(b, smtBv32(0n))), span);
        }
        return smtBvSdiv(a, b);
      case "%":
        if (divVcKind !== null) {
          this.emitVc(divVcKind, "WrapInt32 remainder divisor must be non-zero", pathCond, smtNot(smtEq(b, smtBv32(0n))), span);
        }
        return smtBvSrem(a, b);
      default:
        throw new Error(`VCGen: unsupported WrapInt32 binary op '${op}'`);
    }
  }

  private lowerExecField(
    expr: FieldExpr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
  ): OutcomeStep {
    const constVal = this.tryLowerConstantField(expr, this.mod);
    if (constVal !== null) {
      return { normalVal: constVal, normalGuard: pathCond, failBranches: [] };
    }
    const targetS = this.lowerExecExpr(expr.target, env, pathCond);
    if (targetS.normalVal === null) return targetS;
    const targetTy = this.mod.exprTypes.get(expr.target)!;
    const sel = this.projectField(targetS.normalVal, targetTy, expr.field.name);
    return { normalVal: sel, normalGuard: targetS.normalGuard, failBranches: targetS.failBranches };
  }

  /** Shared helper for domain bounds and Int/Int32/Array constants (M4: works in BOTH exec & contract!). */
  private tryLowerConstantField(expr: FieldExpr, activeMod: CheckedModule): SmtExpr | null {
    if (expr.target.kind !== "PathExpr") return null;
    const fieldName = expr.field.name;
    const segs = expr.target.path.segments.map((s) => s.name);
    const domDef = this.resolveDomainDef(segs, activeMod);
    if (domDef !== null) {
      if (fieldName === "min") return smtInt(domDef.min);
      if (fieldName === "max") return smtInt(domDef.max);
      if (fieldName === "zero") return smtInt(0n);
    }
    const key = segs.join(".");
    if ((key === "Array" || key === "Core.Array") && fieldName === "MAX_LEN") {
      return smtInt(BigInt(ARRAY_MAX_LEN));
    }
    if ((key === "Int" || key === "Core.Int") && fieldName === "MIN") {
      return smtInt(MIN_SAFE_INT_BIG);
    }
    if ((key === "Int" || key === "Core.Int") && fieldName === "MAX") {
      return smtInt(MAX_SAFE_INT_BIG);
    }
    if ((key === "Int32" || key === "Core.Int32") && fieldName === "MIN") {
      return smtInt(MIN_INT32_BIG);
    }
    if ((key === "Int32" || key === "Core.Int32") && fieldName === "MAX") {
      return smtInt(MAX_INT32_BIG);
    }
    return null;
  }

  private lowerExecCall(
    expr: CallExpr,
    pipedFirst: { readonly expr: SmtExpr; readonly ty: Ty } | null,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
  ): OutcomeStep {
    const allFails: { readonly guard: readonly SmtExpr[]; readonly errVal: SmtExpr }[] = [];
    let curGuard = pathCond;
    const evalArgs = (): SmtExpr[] | null => {
      const out: SmtExpr[] = pipedFirst !== null ? [pipedFirst.expr] : [];
      for (const a of expr.args) {
        if (a.kind === "FoldInvariantArg") continue;
        const s = this.lowerExecExpr(a.value, env, curGuard);
        allFails.push(...s.failBranches);
        if (s.normalVal === null) return null;
        out.push(s.normalVal);
        curGuard = s.normalGuard;
      }
      return out;
    };

    // 1. Variant constructor call (`Ok(x)`, `Fail(e)`, `Some(v)`)
    if (expr.callee.kind === "PathExpr") {
      const args = evalArgs();
      if (args === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
      const resTy = this.mod.exprTypes.get(expr)!;
      const segs = expr.callee.path.segments.map((s) => s.name);
      const leaf = segs[segs.length - 1]!;
      const dt = this.smt.getDatatypeInfo(resTy);
      const owner = this.resolveVariantOwner(resTy, segs);
      const cKey = this.smt.variantCtorKey(resTy, owner.moduleName, owner.name, leaf);
      const ctor = dt.ctors.get(cKey)!.smtCtor;
      return { normalVal: smtApp(ctor, ...args), normalGuard: curGuard, failBranches: allFails };
    }

    // 2. Qualified built-ins, Domain.from_*, & cross-module user calls
    if (expr.callee.kind === "FieldExpr" && expr.callee.target.kind === "PathExpr") {
      const segs = expr.callee.target.path.segments.map((s) => s.name);
      const member = expr.callee.field.name;
      const domDef = this.resolveDomainDef(segs);
      if (domDef !== null && (member === "from_decimal" || member === "from_int")) {
        const args = evalArgs();
        if (args === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
        this.emitDomainDefNarrowingVc(args[0]!, domDef, curGuard, expr.span);
        return { normalVal: args[0]!, normalGuard: curGuard, failBranches: allFails };
      }

      const modKey = segs.join(".");
      if (modKey === "Text" || modKey === "Core.Text") {
        const args = evalArgs();
        if (args === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
        return { normalVal: this.lowerTextBuiltin(member, args), normalGuard: curGuard, failBranches: allFails };
      }
      if (modKey === "Array" || modKey === "Core.Array") {
        // Commit 14: `Array.fold` with inline `invariant (i, acc) => ...`!
        if (member === "fold") {
          return this.lowerExecArrayFold(expr, pipedFirst, env, curGuard, allFails);
        }
        const args = evalArgs();
        if (args === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
        // M4: support piped `xs |> Array.len()` via `pipedFirst.ty`!
        const arrArgTy = (
          pipedFirst !== null
            ? pipedFirst.ty
            : this.mod.exprTypes.get(
                (expr.args[0] as Exclude<CallArg, { kind: "FoldInvariantArg" }>).value,
              )
        ) as Extract<Ty, { kind: "Array" }>;
        return {
          normalVal: this.lowerArrayBuiltin(
            member,
            args,
            arrArgTy,
            curGuard,
            expr.span,
            false,
            this.extraAssumptions,
          ),
          normalGuard: curGuard,
          failBranches: allFails,
        };
      }
      if (modKey === "Decimal" || modKey === "Core.Decimal") {
        return this.lowerExecDecimalBuiltin(expr, member, pipedFirst, env, curGuard, allFails);
      }
      if (modKey === "Int" || modKey === "Core.Int") {
        const args = evalArgs();
        if (args === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
        if (member === "div_euclid" || member === "rem_euclid") {
          this.emitVc("DivByZero", `${member} divisor non-zero`, curGuard, smtNot(smtEq(args[1]!, smtInt(0n))), expr.span);
          const val = member === "div_euclid" ? smtEuclidDiv(args[0]!, args[1]!) : smtEuclidRem(args[0]!, args[1]!);
          return { normalVal: val, normalGuard: curGuard, failBranches: allFails };
        }
      }
      if (modKey === "WrapInt32" || modKey === "Core.WrapInt32") {
        const args = evalArgs();
        if (args === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
        const bvVal = this.tryLowerWrapInt32Builtin(member, args);
        if (bvVal !== null) return { normalVal: bvVal, normalGuard: curGuard, failBranches: allFails };
      }

      // Cross-module user function call
      const targetMod = this.programModules.get(modKey);
      if (targetMod !== undefined) {
        const calleeDecl = this.findFnDeclInMod(targetMod, member);
        if (calleeDecl !== null) {
          const args = evalArgs();
          if (args === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
          return this.lowerModularCall(targetMod, calleeDecl, args, curGuard, allFails, expr.span);
        }
      }
    }

    // 3. Direct local user function call (B4: full modular outcome, fails, requires, ensures & invariants!)
    if (expr.callee.kind === "VarExpr") {
      const calleeDecl = this.findFnDeclInMod(this.mod, expr.callee.name);
      if (calleeDecl !== null) {
        const args = evalArgs();
        if (args === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
        return this.lowerModularCall(this.mod, calleeDecl, args, curGuard, allFails, expr.span);
      }
    }

    throw new Error(`VCGen: unsupported call expression in Phase 0B`);
  }

  /**
   * B4: Modular user function call lowering.
   * - Emits `CalleeRequires` VCs under `curGuard`.
   * - Declares fresh `callOutcome` of callee's `Outcome(retTy, calleeErrTy)`.
   * - Assumes `curGuard => (collectOutcomeAssumptions(callOutcome) && calleeEnsures)`.
   * - For fallible callees (`fails.length > 0`), splits into `is_Ok(callOutcome)` normal path
   *   and `is_Fail(callOutcome)` fail branch lifted to the caller's error sort!
   */
  private lowerModularCall(
    calleeMod: CheckedModule,
    calleeDecl: FnDecl,
    args: readonly SmtExpr[],
    curGuard: readonly SmtExpr[],
    priorFails: readonly { readonly guard: readonly SmtExpr[]; readonly errVal: SmtExpr }[],
    span: Span,
  ): OutcomeStep {
    const calleeSig = calleeMod.fnSigs.get(calleeDecl)!;
    const calleeEnv = new Map<string, SmtExpr>();
    for (let i = 0; i < calleeDecl.params.length; i++) {
      calleeEnv.set(calleeDecl.params[i]!.name.name, args[i]!);
    }

    // 1. Emit callee `requires` VCs
    for (let i = 0; i < calleeDecl.requires.length; i++) {
      const reqSmt = this.lowerContractExprPure(
        calleeDecl.requires[i]!,
        calleeEnv,
        calleeMod.iface.moduleName,
        this.extraAssumptions,
      );
      this.emitVc(
        "CalleeRequires",
        `callee '${calleeDecl.name.name}' precondition #${i + 1}`,
        curGuard,
        reqSmt,
        span,
      );
    }

    // 2. Declare fresh `callOutcome` of callee's `Outcome(retTy, calleeErrTy)`
    const calleeErrTy: Ty =
      calleeSig.fails.length === 0
        ? { kind: "Never" }
        : calleeSig.fails.length === 1
          ? calleeSig.fails[0]!
          : { kind: "ErrorSet", errors: calleeSig.fails };
    const calleeOutcomeTy = makeOutcomeTy(calleeSig.returnType, calleeErrTy);
    const calleeOutcomeSort = this.smt.ensureSort(calleeOutcomeTy);
    const calleeOutcomeDt = this.smt.getDatatypeInfo(calleeOutcomeTy);
    const callOutcomeName = this.smt.freshName(`call_${smtSafeId(calleeDecl.name.name)}`);
    this.smt.addDecl({ kind: "DeclareConst", name: callOutcomeName, sort: calleeOutcomeSort });
    const callOutcome = smtSym(callOutcomeName);

    // 3. Assert `curGuard => (outcomeAssumptions && calleeEnsures)`!
    const callAssumptions: SmtExpr[] = [];
    this.collectOutcomeAssumptionsFor(callOutcome, calleeOutcomeTy, calleeSig, callAssumptions);

    const calleeEnsEnv = new Map(calleeEnv);
    calleeEnsEnv.set("outcome", callOutcome);
    for (const ens of calleeDecl.ensures) {
      callAssumptions.push(
        this.lowerContractExprPure(ens, calleeEnsEnv, calleeMod.iface.moduleName, callAssumptions),
      );
    }

    if (callAssumptions.length > 0) {
      const conj = smtAnd(callAssumptions);
      this.extraAssumptions.push(curGuard.length === 0 ? conj : smtImplies(smtAnd(curGuard), conj));
    }

    const okInfo = calleeOutcomeDt.ctors.get("Ok")!;
    const failInfo = calleeOutcomeDt.ctors.get("Fail")!;
    const okVal = smtApp(okInfo.fieldNames[0]!, callOutcome);

    // 4. Split normal vs fail branch when callee can fail!
    if (calleeSig.fails.length === 0) {
      return { normalVal: okVal, normalGuard: curGuard, failBranches: [...priorFails] };
    }

    const rawErr = smtApp(failInfo.fieldNames[0]!, callOutcome);
    const liftedErr = this.liftErrorToOutcomeErrorSort(rawErr, calleeErrTy);
    return {
      normalVal: okVal,
      normalGuard: [...curGuard, smtIsCtor(okInfo.smtCtor, callOutcome)],
      failBranches: [
        ...priorFails,
        {
          guard: [...curGuard, smtIsCtor(failInfo.smtCtor, callOutcome)],
          errVal: liftedErr,
        },
      ],
    };
  }

  // ==========================================================================
  // Contract Expression Lowering (Path-Sensitive WD VCs, Unbounded MathInt/Decimal)
  // ==========================================================================

  private lowerContractExpr(
    expr: Expr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
    overrideModName?: string | undefined,
  ): SmtExpr {
    return this.lowerContractExprImpl(expr, env, pathCond, true, overrideModName, this.extraAssumptions);
  }

  private lowerContractExprPure(
    expr: Expr,
    env: ReadonlyMap<string, SmtExpr>,
    overrideModName?: string | undefined,
    axiomSink: SmtExpr[] | null = null,
  ): SmtExpr {
    return this.lowerContractExprImpl(expr, env, [], false, overrideModName, axiomSink);
  }

  /**
   * B6: Emits `ContractWD` VCs for domain bounds, domain invariants, opaque invariants,
   * and base representation bounds (`Int` / `Int32` / `Decimal53`) on contract nominal construction.
   */
  private emitContractTargetWdVcs(
    val: SmtExpr,
    targetTy: Ty,
    pathCond: readonly SmtExpr[],
    span: Span,
    label: string,
  ): void {
    switch (targetTy.kind) {
      case "Int":
        this.emitVc(
          "ContractWD",
          `${label} within 53-bit Int bounds`,
          pathCond,
          smtInRange(val, MIN_SAFE_INT_BIG, MAX_SAFE_INT_BIG),
          span,
        );
        return;
      case "Int32":
        this.emitVc(
          "ContractWD",
          `${label} within 32-bit Int32 bounds`,
          pathCond,
          smtInRange(val, MIN_INT32_BIG, MAX_INT32_BIG),
          span,
        );
        return;
      case "Decimal53":
        this.emitVc(
          "ContractWD",
          `${label} within 53-bit Decimal53 bounds`,
          pathCond,
          smtInRange(val, MIN_SAFE_INT_BIG, MAX_SAFE_INT_BIG),
          span,
        );
        return;
      case "Domain": {
        if (targetTy.unnarrowed) return;
        this.emitVc(
          "ContractWD",
          `${label} within domain '${targetTy.name}' bounds [${targetTy.min}, ${targetTy.max}]`,
          pathCond,
          smtInRange(val, targetTy.min, targetTy.max),
          span,
        );
        const domDef = this.programModules.get(targetTy.moduleName)?.iface.domains.get(targetTy.name);
        if (domDef !== undefined) {
          for (let i = 0; i < domDef.decl.invariants.length; i++) {
            const invSmt = this.lowerContractExprPure(
              domDef.decl.invariants[i]!,
              new Map([["self", val]]),
              domDef.moduleName,
              this.extraAssumptions,
            );
            this.emitVc(
              "ContractWD",
              `${label} satisfies domain '${domDef.name}' invariant #${i + 1}`,
              pathCond,
              invSmt,
              span,
            );
          }
        }
        return;
      }
      case "Opaque": {
        const base = this.smt.resolveOpaqueBase(targetTy);
        if (base !== null) {
          this.emitContractTargetWdVcs(val, base, pathCond, span, label);
        }
        this.emitOpaqueInvariantVcs(val, targetTy, pathCond, span, "ContractWD");
        return;
      }
      default:
        return;
    }
  }

  private lowerContractExprImpl(
    expr: Expr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
    emitWd: boolean,
    overrideModName: string | undefined,
    axiomSink: SmtExpr[] | null,
  ): SmtExpr {
    const activeMod =
      overrideModName !== undefined ? this.programModules.get(overrideModName) ?? this.mod : this.mod;

    switch (expr.kind) {
      case "UnitExpr":
        this.smt.ensureUnitSort();
        return smtSym("C_Unit");
      case "BoolLitExpr":
        return smtBool(expr.value);
      case "StringLitExpr":
      case "MultilineStringLitExpr":
        return this.smt.internStringLiteral(expr.value);
      case "IntLitExpr": {
        const ty = activeMod.exprTypes.get(expr);
        const big = BigInt(expr.digits);
        return ty?.kind === "WrapInt32" ? smtBv32(big) : smtInt(big);
      }
      case "DecimalLitExpr":
        return smtInt(BigInt(expr.intPart + expr.fracPart));
      case "VarExpr": {
        const v = env.get(expr.name);
        if (v === undefined) throw new Error(`VCGen(contract): unbound var '${expr.name}'`);
        return v;
      }
      case "PathExpr":
        return this.lowerPathExpr(expr, activeMod);
      case "ParenExpr":
        return this.lowerContractExprImpl(expr.inner, env, pathCond, emitWd, overrideModName, axiomSink);

      case "BlockExpr": {
        // Use nested `smtLet` for simple VarPat lets in contracts so let-chains stay O(n) AND pure!
        const localEnv = new Map(env);
        const letLayers: { readonly sym: string; readonly rhs: SmtExpr }[] = [];
        for (const stmt of expr.stmts) {
          if (stmt.kind === "LetStmt") {
            const v = this.lowerContractExprImpl(stmt.value, localEnv, pathCond, emitWd, overrideModName, axiomSink);
            const valTy = activeMod.exprTypes.get(stmt.value)!;
            if (stmt.pattern.kind === "VarPat" && !isAtomicSmtExpr(v)) {
              const letSym = this.smt.freshName(`clet_${smtSafeId(stmt.pattern.name.name)}`);
              letLayers.push({ sym: letSym, rhs: v });
              localEnv.set(stmt.pattern.name.name, smtSym(letSym));
            } else {
              this.bindPatternSmt(stmt.pattern, v, valTy, localEnv);
            }
          }
        }
        let bodyVal: SmtExpr =
          expr.tail !== null
            ? this.lowerContractExprImpl(expr.tail, localEnv, pathCond, emitWd, overrideModName, axiomSink)
            : (this.smt.ensureUnitSort(), smtSym("C_Unit"));
        for (let i = letLayers.length - 1; i >= 0; i--) {
          const layer = letLayers[i]!;
          bodyVal = smtLet([[layer.sym, layer.rhs]], bodyVal);
        }
        return bodyVal;
      }

      case "IfExpr": {
        const cond = this.lowerContractExprImpl(expr.condition, env, pathCond, emitWd, overrideModName, axiomSink);
        const thenVal = this.lowerContractExprImpl(
          expr.thenBranch,
          env,
          [...pathCond, cond],
          emitWd,
          overrideModName,
          axiomSink,
        );
        const elseVal =
          expr.elseBranch !== null
            ? this.lowerContractExprImpl(
                expr.elseBranch,
                env,
                [...pathCond, smtNot(cond)],
                emitWd,
                overrideModName,
                axiomSink,
              )
            : (this.smt.ensureUnitSort(), smtSym("C_Unit"));
        return smtIte(cond, thenVal, elseVal);
      }

      case "MatchExpr": {
        const scrut = this.lowerContractExprImpl(expr.scrutinee, env, pathCond, emitWd, overrideModName, axiomSink);
        const compiled = activeMod.compiledMatches.get(expr)!;
        return this.lowerDecisionTreeContract(
          compiled,
          expr.arms,
          scrut,
          env,
          pathCond,
          emitWd,
          overrideModName,
          axiomSink,
        );
      }

      case "TupleExpr": {
        const ty = activeMod.exprTypes.get(expr)!;
        const dt = this.smt.getDatatypeInfo(ty);
        const ctor = dt.ctors.get("Tuple")!.smtCtor;
        const elems = expr.elements.map((e) =>
          this.lowerContractExprImpl(e, env, pathCond, emitWd, overrideModName, axiomSink),
        );
        return smtApp(ctor, ...elems);
      }

      case "ArrayExpr": {
        const ty = activeMod.exprTypes.get(expr) as Extract<Ty, { kind: "Array" }>;
        const info = this.smt.ensureArrayInfo(ty.element);
        const baseName = this.smt.freshName("carr_lit_data");
        this.smt.addDecl({
          kind: "DeclareConst",
          name: baseName,
          sort: smtArraySort(SMT_INT, info.elemSort),
        });
        let dataExpr: SmtExpr = smtSym(baseName);
        for (let i = 0; i < expr.elements.length; i++) {
          const ev = this.lowerContractExprImpl(expr.elements[i]!, env, pathCond, emitWd, overrideModName, axiomSink);
          dataExpr = smtStore(dataExpr, smtInt(i), ev);
        }
        return smtApp(info.mkCtor, smtInt(expr.elements.length), dataExpr);
      }

      case "RecordLitExpr": {
        const ty = activeMod.exprTypes.get(expr) as Extract<Ty, { kind: "Record" }>;
        const dt = this.smt.getDatatypeInfo(ty);
        const cInfo = dt.ctors.get("Record")!;
        const sortedKeys = [...ty.fields.keys()].sort();
        const spreadVal =
          expr.spread !== null
            ? this.lowerContractExprImpl(expr.spread, env, pathCond, emitWd, overrideModName, axiomSink)
            : null;
        const overrides = new Map<string, SmtExpr>();
        for (const f of expr.fields) {
          overrides.set(
            f.name.name,
            this.lowerContractExprImpl(f.value, env, pathCond, emitWd, overrideModName, axiomSink),
          );
        }
        const fieldVals = sortedKeys.map((k, i) => overrides.get(k) ?? smtApp(cInfo.fieldNames[i]!, spreadVal!));
        return smtApp(cInfo.smtCtor, ...fieldVals);
      }

      case "StructLitExpr": {
        const ty = activeMod.exprTypes.get(expr)!;
        const segs = expr.path.segments.map((s) => s.name);
        const leaf = segs[segs.length - 1]!;
        if (ty.kind === "Adt" || ty.kind === "Error" || ty.kind === "ErrorSet") {
          const dt = this.smt.getDatatypeInfo(ty);
          const owner = this.resolveVariantOwner(ty, segs);
          const cKey = this.smt.variantCtorKey(ty, owner.moduleName, owner.name, leaf);
          const cInfo = dt.ctors.get(cKey)!;
          const shape = this.getVariantShape(ty, owner.moduleName, owner.name, leaf);
          const fieldOrder = shape?.kind === "Record" ? [...shape.fields.keys()] : expr.fields.map((f) => f.name.name);
          const evaluated = new Map<string, SmtExpr>();
          for (const f of expr.fields) {
            const fv = this.lowerContractExprImpl(f.value, env, pathCond, emitWd, overrideModName, axiomSink);
            if (emitWd && shape?.kind === "Record") {
              const fTy = shape.fields.get(f.name.name);
              if (fTy !== undefined) {
                this.emitContractTargetWdVcs(fv, fTy, pathCond, expr.span, `contract ${leaf}.${f.name.name}`);
              }
            }
            evaluated.set(f.name.name, fv);
          }
          return smtApp(cInfo.smtCtor, ...fieldOrder.map((fn) => evaluated.get(fn)!));
        }
        if (ty.kind !== "Struct") {
          throw new Error(`VCGen(contract): unexpected StructLitExpr type ${ty.kind}`);
        }
        const structDef = this.programModules.get(ty.moduleName)!.iface.structs.get(ty.name)!;
        const subst = makeTypeSubst(structDef.typeParams, ty.args);
        const dt = this.smt.getDatatypeInfo(ty);
        const cInfo = dt.ctors.get(ty.name)!;
        const spreadVal =
          expr.spread !== null
            ? this.lowerContractExprImpl(expr.spread, env, pathCond, emitWd, overrideModName, axiomSink)
            : null;
        const overrides = new Map<string, SmtExpr>();
        for (const f of expr.fields) {
          overrides.set(
            f.name.name,
            this.lowerContractExprImpl(f.value, env, pathCond, emitWd, overrideModName, axiomSink),
          );
        }
        const fieldVals: SmtExpr[] = [];
        for (let i = 0; i < structDef.fieldOrder.length; i++) {
          const fName = structDef.fieldOrder[i]!;
          const fTy = substituteTy(structDef.fields.get(fName)!, subst);
          const ov = overrides.get(fName);
          const fv = ov !== undefined ? ov : smtApp(cInfo.fieldNames[i]!, spreadVal!);
          // B6: check domain bounds + domain invariants + opaque invariants + base-rep bounds!
          if (emitWd && ov !== undefined) {
            this.emitContractTargetWdVcs(fv, fTy, pathCond, expr.span, `contract struct '${ty.name}.${fName}'`);
          }
          fieldVals.push(fv);
        }
        const structExpr = smtApp(cInfo.smtCtor, ...fieldVals);
        if (emitWd) {
          for (let i = 0; i < structDef.decl.invariants.length; i++) {
            const invSmt = this.lowerContractExprPure(
              structDef.decl.invariants[i]!,
              new Map([["self", structExpr]]),
              structDef.moduleName,
              this.extraAssumptions,
            );
            this.emitVc(
              "ContractWD",
              `contract struct '${structDef.name}' invariant #${i + 1}`,
              pathCond,
              invSmt,
              expr.span,
            );
          }
        }
        return structExpr;
      }

      case "UnaryExpr": {
        const ty = activeMod.exprTypes.get(expr);
        if (expr.op === "-" && expr.operand.kind === "IntLitExpr") {
          const big = -BigInt(expr.operand.digits);
          return ty?.kind === "WrapInt32" ? smtBv32(big) : smtInt(big);
        }
        if (expr.op === "-" && expr.operand.kind === "DecimalLitExpr") {
          return smtInt(-BigInt(expr.operand.intPart + expr.operand.fracPart));
        }
        const v = this.lowerContractExprImpl(expr.operand, env, pathCond, emitWd, overrideModName, axiomSink);
        if (expr.op === "!") return smtNot(v);
        if (ty?.kind === "WrapInt32") {
          return smtBvNeg(v);
        }
        return smtNeg(v);
      }

      case "BinaryExpr": {
        if (expr.op === "&&") {
          const a = this.lowerContractExprImpl(expr.left, env, pathCond, emitWd, overrideModName, axiomSink);
          const b = this.lowerContractExprImpl(expr.right, env, [...pathCond, a], emitWd, overrideModName, axiomSink);
          return smtAnd([a, b]);
        }
        if (expr.op === "||") {
          const a = this.lowerContractExprImpl(expr.left, env, pathCond, emitWd, overrideModName, axiomSink);
          const b = this.lowerContractExprImpl(
            expr.right,
            env,
            [...pathCond, smtNot(a)],
            emitWd,
            overrideModName,
            axiomSink,
          );
          return smtOr([a, b]);
        }
        const a = this.lowerContractExprImpl(expr.left, env, pathCond, emitWd, overrideModName, axiomSink);
        const b = this.lowerContractExprImpl(expr.right, env, pathCond, emitWd, overrideModName, axiomSink);
        const leftTy = activeMod.exprTypes.get(expr.left);
        if (leftTy?.kind === "WrapInt32") {
          return this.lowerWrapInt32Binary(expr.op, a, b, pathCond, expr.span, emitWd ? "ContractWD" : null);
        }
        switch (expr.op) {
          case "==":
            return smtEq(a, b);
          case "!=":
            return smtNot(smtEq(a, b));
          case "<":
            return smtLt(a, b);
          case "<=":
            return smtLe(a, b);
          case ">":
            return smtGt(a, b);
          case ">=":
            return smtGe(a, b);
          case "+":
            return smtAdd(a, b);
          case "-":
            return smtSub(a, b);
          case "*":
            return smtMul(a, b);
          case "/":
            if (emitWd) {
              this.emitVc(
                "ContractWD",
                "contract division divisor must be non-zero",
                pathCond,
                smtNot(smtEq(b, smtInt(0n))),
                expr.span,
              );
            }
            return smtTruncDiv(a, b, this.smt.freshName("__ctd"));
          case "%":
            if (emitWd) {
              this.emitVc(
                "ContractWD",
                "contract remainder divisor must be non-zero",
                pathCond,
                smtNot(smtEq(b, smtInt(0n))),
                expr.span,
              );
            }
            return smtTruncRem(a, b, this.smt.freshName("__ctr"));
          default:
            throw new Error(`VCGen(contract): unsupported binary op '${expr.op}'`);
        }
      }

      case "FieldExpr": {
        const constVal = this.tryLowerConstantField(expr, activeMod);
        if (constVal !== null) return constVal;
        const target = this.lowerContractExprImpl(expr.target, env, pathCond, emitWd, overrideModName, axiomSink);
        const targetTy = activeMod.exprTypes.get(expr.target)!;
        return this.projectField(target, targetTy, expr.field.name);
      }

      case "TupleIndexExpr": {
        const target = this.lowerContractExprImpl(expr.target, env, pathCond, emitWd, overrideModName, axiomSink);
        const targetTy = activeMod.exprTypes.get(expr.target)!;
        const dt = this.smt.getDatatypeInfo(targetTy);
        return smtApp(dt.ctors.get("Tuple")!.fieldNames[expr.index]!, target);
      }

      case "IndexExpr": {
        const arr = this.lowerContractExprImpl(expr.target, env, pathCond, emitWd, overrideModName, axiomSink);
        const idx = this.lowerContractExprImpl(expr.index, env, pathCond, emitWd, overrideModName, axiomSink);
        const arrTy = activeMod.exprTypes.get(expr.target) as Extract<Ty, { kind: "Array" }>;
        const info = this.smt.ensureArrayInfo(arrTy.element);
        if (emitWd) {
          this.emitVc(
            "ContractWD",
            "contract array index in bounds [0, len)",
            pathCond,
            smtAnd([smtGe(idx, smtInt(0n)), smtLt(idx, smtApp(info.lenField, arr))]),
            expr.span,
          );
        }
        const elemExpr = smtSelect(smtApp(info.dataField, arr), idx);
        this.instantiateArrayElementAxioms(arr, idx, elemExpr, arrTy, axiomSink);
        return elemExpr;
      }

      case "PipeExpr": {
        const leftVal = this.lowerContractExprImpl(expr.left, env, pathCond, emitWd, overrideModName, axiomSink);
        const leftTy = activeMod.exprTypes.get(expr.left)!;
        const rightTarget = expr.right.kind === "ParenExpr" ? expr.right.inner : expr.right;
        if (rightTarget.kind === "CallExpr") {
          return this.lowerContractCall(
            rightTarget,
            { expr: leftVal, ty: leftTy },
            env,
            pathCond,
            emitWd,
            overrideModName,
            activeMod,
            axiomSink,
          );
        }
        throw new Error("VCGen(contract): unsupported pipe target in Phase 0B");
      }

      case "CallExpr":
        return this.lowerContractCall(expr, null, env, pathCond, emitWd, overrideModName, activeMod, axiomSink);

      default:
        throw new Error(`VCGen(contract): unsupported expression kind '${expr.kind}'`);
    }
  }

  private lowerContractCall(
    expr: CallExpr,
    pipedFirst: { readonly expr: SmtExpr; readonly ty: Ty } | null,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
    emitWd: boolean,
    overrideModName: string | undefined,
    activeMod: CheckedModule,
    axiomSink: SmtExpr[] | null,
  ): SmtExpr {
    const evalContractArgs = (): SmtExpr[] => {
      const out: SmtExpr[] = pipedFirst !== null ? [pipedFirst.expr] : [];
      for (const a of expr.args) {
        if (a.kind === "FoldInvariantArg") continue;
        out.push(this.lowerContractExprImpl(a.value, env, pathCond, emitWd, overrideModName, axiomSink));
      }
      return out;
    };

    // 1. Variant constructor call (B6: check payload field bounds & invariants in contract mode!)
    if (expr.callee.kind === "PathExpr") {
      const args = evalContractArgs();
      const resTy = activeMod.exprTypes.get(expr)!;
      const segs = expr.callee.path.segments.map((s) => s.name);
      const leaf = segs[segs.length - 1]!;
      const dt = this.smt.getDatatypeInfo(resTy);
      const owner = this.resolveVariantOwner(resTy, segs);
      const cKey = this.smt.variantCtorKey(resTy, owner.moduleName, owner.name, leaf);
      if (emitWd) {
        const shape = this.getVariantShape(resTy, owner.moduleName, owner.name, leaf);
        if (shape?.kind === "Tuple") {
          for (let i = 0; i < shape.types.length && i < args.length; i++) {
            this.emitContractTargetWdVcs(args[i]!, shape.types[i]!, pathCond, expr.span, `contract ${leaf}.${i}`);
          }
        }
      }
      return smtApp(dt.ctors.get(cKey)!.smtCtor, ...args);
    }

    // 2. Qualified built-ins & Domain.from_* (B6: check bounds AND domain invariants!)
    if (expr.callee.kind === "FieldExpr" && expr.callee.target.kind === "PathExpr") {
      const segs = expr.callee.target.path.segments.map((s) => s.name);
      const member = expr.callee.field.name;
      const domDef = this.resolveDomainDef(segs, activeMod);
      if (domDef !== null && (member === "from_decimal" || member === "from_int")) {
        const args = evalContractArgs();
        if (emitWd) {
          this.emitVc(
            "ContractWD",
            `contract ${domDef.name}.${member} within bounds [${domDef.min}, ${domDef.max}]`,
            pathCond,
            smtInRange(args[0]!, domDef.min, domDef.max),
            expr.span,
          );
          for (let i = 0; i < domDef.decl.invariants.length; i++) {
            const invSmt = this.lowerContractExprPure(
              domDef.decl.invariants[i]!,
              new Map([["self", args[0]!]]),
              domDef.moduleName,
              this.extraAssumptions,
            );
            this.emitVc(
              "ContractWD",
              `contract ${domDef.name}.${member} invariant #${i + 1}`,
              pathCond,
              invSmt,
              expr.span,
            );
          }
        }
        return args[0]!;
      }
      const modKey = segs.join(".");
      if (modKey === "Text" || modKey === "Core.Text") {
        return this.lowerTextBuiltin(member, evalContractArgs());
      }
      if (modKey === "Array" || modKey === "Core.Array") {
        // Commit 14: `Array.sum_by` and `Array.prefix_sum_by` via quantifier-free ground UF axioms!
        if (member === "sum_by" || member === "prefix_sum_by") {
          return this.lowerContractSumOrPrefixSum(
            expr,
            member,
            pipedFirst,
            env,
            pathCond,
            emitWd,
            overrideModName,
            activeMod,
            axiomSink,
          );
        }
        const arrArgTy = (
          pipedFirst !== null
            ? pipedFirst.ty
            : activeMod.exprTypes.get(
                (expr.args[0] as Exclude<CallArg, { kind: "FoldInvariantArg" }>).value,
              )
        ) as Extract<Ty, { kind: "Array" }>;
        return this.lowerArrayBuiltin(member, evalContractArgs(), arrArgTy, pathCond, expr.span, !emitWd, axiomSink);
      }
      if (modKey === "Decimal" || modKey === "Core.Decimal") {
        return this.lowerContractDecimalBuiltin(
          expr,
          member,
          pipedFirst,
          env,
          pathCond,
          emitWd,
          overrideModName,
          activeMod,
          axiomSink,
        );
      }
      if (modKey === "Int" || modKey === "Core.Int") {
        const args = evalContractArgs();
        if (member === "div_euclid" || member === "rem_euclid") {
          if (emitWd) {
            this.emitVc(
              "ContractWD",
              `contract ${member} divisor non-zero`,
              pathCond,
              smtNot(smtEq(args[1]!, smtInt(0n))),
              expr.span,
            );
          }
          return member === "div_euclid" ? smtEuclidDiv(args[0]!, args[1]!) : smtEuclidRem(args[0]!, args[1]!);
        }
      }
      if (modKey === "WrapInt32" || modKey === "Core.WrapInt32") {
        const bvVal = this.tryLowerWrapInt32Builtin(member, evalContractArgs());
        if (bvVal !== null) return bvVal;
      }
    }

    // 3. Pure user function call inside a contract (congruence-preserving uninterpreted fn + ensures axiom!)
    if (expr.callee.kind === "VarExpr") {
      const calleeDecl = this.findFnDeclInMod(activeMod, expr.callee.name);
      if (calleeDecl !== null) {
        const calleeSig = activeMod.fnSigs.get(calleeDecl)!;
        const args = evalContractArgs();
        const calleeEnv = new Map<string, SmtExpr>();
        for (let i = 0; i < calleeDecl.params.length; i++) {
          calleeEnv.set(calleeDecl.params[i]!.name.name, args[i]!);
        }
        if (emitWd) {
          for (let i = 0; i < calleeDecl.requires.length; i++) {
            const reqSmt = this.lowerContractExprPure(
              calleeDecl.requires[i]!,
              calleeEnv,
              activeMod.iface.moduleName,
              axiomSink,
            );
            this.emitVc(
              "ContractWD",
              `contract call '${calleeDecl.name.name}' precondition #${i + 1}`,
              pathCond,
              reqSmt,
              expr.span,
            );
          }
        }
        const paramSorts = calleeSig.params.map((p) => this.smt.ensureSort(p.type));
        const retSort = this.smt.ensureSort(calleeSig.returnType);
        const ufName = this.smt.ensurePureContractFn(
          activeMod.iface.moduleName,
          calleeDecl.name.name,
          paramSorts,
          retSort,
        );
        const callExpr = args.length === 0 ? smtSym(ufName) : smtApp(ufName, ...args);
        if (axiomSink !== null && calleeSig.fails.length === 0) {
          const calleeOutcomeTy = makeOutcomeTy(calleeSig.returnType, { kind: "Never" });
          const calleeDt = this.smt.getDatatypeInfo(calleeOutcomeTy);
          const okCtor = calleeDt.ctors.get("Ok")!.smtCtor;
          const callAssumptions: SmtExpr[] = [];
          this.collectValueAssumptions(callExpr, calleeSig.returnType, callAssumptions);
          const ensEnv = new Map(calleeEnv);
          ensEnv.set("outcome", smtApp(okCtor, callExpr));
          for (const ens of calleeDecl.ensures) {
            callAssumptions.push(this.lowerContractExprPure(ens, ensEnv, activeMod.iface.moduleName, callAssumptions));
          }
          if (callAssumptions.length > 0) {
            const conj = smtAnd(callAssumptions);
            axiomSink.push(pathCond.length === 0 ? conj : smtImplies(smtAnd(pathCond), conj));
          }
        }
        return callExpr;
      }
    }

    throw new Error(`VCGen(contract): unsupported call expression`);
  }

  private lowerDecisionTreeContract(
    compiled: CompiledMatch,
    arms: readonly MatchArm[],
    scrutinee: SmtExpr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
    emitWd: boolean,
    overrideModName: string | undefined,
    axiomSink: SmtExpr[] | null,
  ): SmtExpr {
    const walk = (node: DecisionTree, curCond: readonly SmtExpr[]): SmtExpr => {
      if (node.kind === "Fail") return SMT_FALSE;
      if (node.kind === "Leaf") {
        const armEnv = new Map(env);
        for (const b of node.bindings) {
          armEnv.set(b.name, this.lowerAccessPath(scrutinee, compiled.scrutineeType, b.path));
        }
        return this.lowerContractExprImpl(
          arms[node.armIndex]!.body,
          armEnv,
          curCond,
          emitWd,
          overrideModName,
          axiomSink,
        );
      }

      const scrutVal = this.lowerAccessPath(scrutinee, compiled.scrutineeType, node.path);
      const pairs: { readonly testExpr: SmtExpr; readonly val: SmtExpr }[] = [];
      const negatedPrior: SmtExpr[] = [];
      for (const br of node.branches) {
        const testExpr = this.lowerSwitchTest(scrutVal, node.scrutineeType, br.test);
        const val = walk(br.subtree, [...curCond, ...negatedPrior, testExpr]);
        pairs.push({ testExpr, val });
        negatedPrior.push(smtNot(testExpr));
      }

      let acc: SmtExpr;
      if (node.defaultBranch !== null) {
        acc = walk(node.defaultBranch, [...curCond, ...negatedPrior]);
      } else {
        acc = pairs[pairs.length - 1]!.val;
        for (let i = pairs.length - 2; i >= 0; i--) {
          acc = smtIte(pairs[i]!.testExpr, pairs[i]!.val, acc);
        }
        return acc;
      }

      for (let i = pairs.length - 1; i >= 0; i--) {
        acc = smtIte(pairs[i]!.testExpr, pairs[i]!.val, acc);
      }
      return acc;
    };

    return walk(compiled.tree, pathCond);
  }

  // ==========================================================================
  // Shared Helpers (AccessPath, SwitchTest, Built-ins, Narrowing VCs, Error Lifting)
  // ==========================================================================

  private lowerAccessPath(root: SmtExpr, rootTy: Ty, path: AccessPath): SmtExpr {
    const resolveWithType = (p: AccessPath): { readonly expr: SmtExpr; readonly ty: Ty } => {
      if (p.kind === "Root") return { expr: root, ty: rootTy };
      const parent = resolveWithType(p.parent);
      if (p.kind === "TupleElem") {
        const tupleTy = parent.ty as Extract<Ty, { kind: "Tuple" }>;
        const dt = this.smt.getDatatypeInfo(tupleTy);
        return {
          expr: smtApp(dt.ctors.get("Tuple")!.fieldNames[p.index]!, parent.expr),
          ty: tupleTy.elements[p.index]!,
        };
      }
      if (p.kind === "RecordField") {
        return {
          expr: this.projectField(parent.expr, parent.ty, p.field),
          ty: this.getFieldType(parent.ty, p.field),
        };
      }
      const dt = this.smt.getDatatypeInfo(parent.ty);
      const owner = this.findVariantOwnerForName(parent.ty, p.variant);
      const cKey = this.smt.variantCtorKey(parent.ty, owner.moduleName, owner.name, p.variant);
      const cInfo = dt.ctors.get(cKey)!;
      const shape = this.getVariantShape(parent.ty, owner.moduleName, owner.name, p.variant)!;
      if (p.kind === "CtorArg" && shape.kind === "Tuple") {
        return {
          expr: smtApp(cInfo.fieldNames[p.index]!, parent.expr),
          ty: shape.types[p.index]!,
        };
      }
      if (p.kind === "CtorField" && shape.kind === "Record") {
        const keys = [...shape.fields.keys()];
        const idx = keys.indexOf(p.field);
        return {
          expr: smtApp(cInfo.fieldNames[idx]!, parent.expr),
          ty: shape.fields.get(p.field)!,
        };
      }
      throw new Error(`VCGen: invalid AccessPath ${p.kind}`);
    };
    return resolveWithType(path).expr;
  }

  private lowerSwitchTest(val: SmtExpr, scrutTy: Ty, test: SwitchTest): SmtExpr {
    switch (test.kind) {
      case "Bool":
        return test.value ? val : smtNot(val);
      case "Int":
        return scrutTy.kind === "WrapInt32"
          ? smtEq(val, smtBv32(test.value))
          : smtEq(val, smtInt(test.value));
      case "String":
        return smtEq(val, this.smt.internStringLiteral(test.value));
      case "Decimal": {
        const cleaned = test.raw.replace(/d$/, "").replaceAll("_", "");
        const dot = cleaned.indexOf(".");
        const coeff = BigInt(cleaned.slice(0, dot) + cleaned.slice(dot + 1));
        return smtEq(val, smtInt(test.negative ? -coeff : coeff));
      }
      case "Ctor": {
        const dt = this.smt.getDatatypeInfo(scrutTy);
        const cKey = this.smt.variantCtorKey(scrutTy, test.ownerModule, test.ownerName, test.variant);
        const cInfo = dt.ctors.get(cKey)!;
        return smtIsCtor(cInfo.smtCtor, val);
      }
    }
  }

  private bindPatternSmt(pat: Pattern, val: SmtExpr, ty: Ty, env: Map<string, SmtExpr>): void {
    switch (pat.kind) {
      case "WildcardPat":
        return;
      case "VarPat":
        env.set(pat.name.name, val);
        return;
      case "TuplePat": {
        if (pat.elements.length === 0) return;
        const tupTy = ty as Extract<Ty, { kind: "Tuple" }>;
        const dt = this.smt.getDatatypeInfo(tupTy);
        const fields = dt.ctors.get("Tuple")!.fieldNames;
        for (let i = 0; i < pat.elements.length; i++) {
          this.bindPatternSmt(pat.elements[i]!, smtApp(fields[i]!, val), tupTy.elements[i]!, env);
        }
        return;
      }
      case "RecordPat": {
        const recTy = ty as Extract<Ty, { kind: "Record" }>;
        for (const f of pat.fields) {
          this.bindPatternSmt(
            f.pattern,
            this.projectField(val, recTy, f.name.name),
            recTy.fields.get(f.name.name)!,
            env,
          );
        }
        return;
      }
      case "ConstructorPat": {
        if (ty.kind === "Struct" && pat.payload?.kind === "Record") {
          for (const f of pat.payload.fields) {
            this.bindPatternSmt(
              f.pattern,
              this.projectField(val, ty, f.name.name),
              this.getFieldType(ty, f.name.name),
              env,
            );
          }
        }
        return;
      }
      default:
        return;
    }
  }

  /** Handles qualified constant `PathExpr`s such as `Int.MAX`, `Int.MIN`, `Int32.MAX`, `Int32.MIN`, `Array.MAX_LEN`. */
  private tryLowerConstantPath(
    expr: { readonly path: { readonly segments: readonly { readonly name: string }[] } } & Expr,
  ): SmtExpr | null {
    const segs = expr.path.segments.map((s) => s.name);
    if (segs.length < 2) return null;
    const key = segs.slice(0, -1).join(".");
    const fieldName = segs[segs.length - 1]!;
    if ((key === "Array" || key === "Core.Array") && fieldName === "MAX_LEN") {
      return smtInt(BigInt(ARRAY_MAX_LEN));
    }
    if ((key === "Int" || key === "Core.Int") && fieldName === "MIN") {
      return smtInt(MIN_SAFE_INT_BIG);
    }
    if ((key === "Int" || key === "Core.Int") && fieldName === "MAX") {
      return smtInt(MAX_SAFE_INT_BIG);
    }
    if ((key === "Int32" || key === "Core.Int32") && fieldName === "MIN") {
      return smtInt(MIN_INT32_BIG);
    }
    if ((key === "Int32" || key === "Core.Int32") && fieldName === "MAX") {
      return smtInt(MAX_INT32_BIG);
    }
    return null;
  }

  private lowerPathExpr(
    expr: { readonly path: { readonly segments: readonly { readonly name: string }[] } } & Expr,
    activeMod: CheckedModule = this.mod,
  ): SmtExpr {
    const constVal = this.tryLowerConstantPath(expr);
    if (constVal !== null) return constVal;
    const segs = expr.path.segments.map((s) => s.name);
    const leaf = segs[segs.length - 1]!;
    const ty = activeMod.exprTypes.get(expr)!;
    const dt = this.smt.getDatatypeInfo(ty);
    const owner = this.resolveVariantOwner(ty, segs);
    const cKey = this.smt.variantCtorKey(ty, owner.moduleName, owner.name, leaf);
    return smtSym(dt.ctors.get(cKey)!.smtCtor);
  }

  private tryLowerWrapInt32Builtin(member: string, args: readonly SmtExpr[]): SmtExpr | null {
    switch (member) {
      case "bit_and":
        return smtBvAnd(args[0]!, args[1]!);
      case "bit_or":
        return smtBvOr(args[0]!, args[1]!);
      case "bit_xor":
        return smtBvXor(args[0]!, args[1]!);
      case "bit_not":
        return smtBvNot(args[0]!);
      case "shl":
        return smtBvShl(args[0]!, args[1]!);
      case "shr":
        return smtBvAshr(args[0]!, args[1]!);
      case "ushr":
        return smtBvLshr(args[0]!, args[1]!);
      default:
        return null;
    }
  }

  // ==========================================================================
  // Commit 14: Decimal.mul_int / Decimal.mul / Decimal.div & Rounding Modes
  // ==========================================================================

  private extractDecimalScale(expr: Expr, ty: Ty | undefined): number {
    if (ty?.kind === "Decimal53" || ty?.kind === "DecimalBig") return ty.scale;
    if (ty?.kind === "Domain" && (ty.base.kind === "Decimal53" || ty.base.kind === "DecimalBig")) {
      return ty.base.scale;
    }
    if (expr.kind === "ParenExpr") return this.extractDecimalScale(expr.inner, ty);
    if (expr.kind === "DecimalLitExpr") return expr.fracPart.length;
    if (expr.kind === "UnaryExpr" && expr.op === "-" && expr.operand.kind === "DecimalLitExpr") {
      return expr.operand.fracPart.length;
    }
    throw new Error(`VCGen: cannot determine decimal scale for expression '${expr.kind}'`);
  }

  private extractRoundingModeExpr(expr: Expr): SmtRoundingMode | null {
    if (expr.kind === "ParenExpr") return this.extractRoundingModeExpr(expr.inner);
    let leaf: string | null = null;
    if (expr.kind === "PathExpr") {
      leaf = expr.path.segments[expr.path.segments.length - 1]!.name;
    } else if (expr.kind === "VarExpr") {
      leaf = expr.name;
    }
    if (leaf === "HalfEven" || leaf === "Floor" || leaf === "Ceil" || leaf === "Trunc") {
      return leaf;
    }
    return null;
  }

  private tryExtractConstInt(expr: Expr): bigint | null {
    if (expr.kind === "ParenExpr") return this.tryExtractConstInt(expr.inner);
    if (expr.kind === "IntLitExpr") return BigInt(expr.digits);
    if (expr.kind === "DecimalLitExpr") return BigInt(expr.intPart + expr.fracPart);
    if (expr.kind === "UnaryExpr" && expr.op === "-") {
      const inner = this.tryExtractConstInt(expr.operand);
      return inner === null ? null : -inner;
    }
    return null;
  }

  private lowerSymbolicDivRound(
    num: SmtExpr,
    denom: SmtExpr,
    modeExpr: Expr,
    modeVal: SmtExpr,
    prefix: string,
  ): SmtExpr {
    const litMode = this.extractRoundingModeExpr(modeExpr);
    if (litMode !== null) {
      return smtDivRoundVar(num, denom, litMode, prefix);
    }
    const dt = this.smt.getDatatypeInfo({ kind: "RoundingMode" });
    const cHE = dt.ctors.get("HalfEven")!.smtCtor;
    const cFl = dt.ctors.get("Floor")!.smtCtor;
    const cCe = dt.ctors.get("Ceil")!.smtCtor;
    return smtIte(
      smtIsCtor(cHE, modeVal),
      smtDivRoundVar(num, denom, "HalfEven", `${prefix}_he`),
      smtIte(
        smtIsCtor(cFl, modeVal),
        smtDivRoundVar(num, denom, "Floor", `${prefix}_fl`),
        smtIte(
          smtIsCtor(cCe, modeVal),
          smtDivRoundVar(num, denom, "Ceil", `${prefix}_ce`),
          smtDivRoundVar(num, denom, "Trunc", `${prefix}_tr`),
        ),
      ),
    );
  }

  private unpackDecimalCallArgs(
    expr: CallExpr,
    pipedFirst: { readonly expr: SmtExpr; readonly ty: Ty } | null,
    isDiv: boolean,
  ): {
    readonly aExpr: Expr | null;
    readonly aTy: Ty | undefined;
    readonly bExpr: Expr;
    readonly toExpr: Expr;
    readonly roundExpr: Expr;
  } {
    const nonInv = expr.args.filter(
      (a): a is Exclude<CallArg, { kind: "FoldInvariantArg" }> => a.kind !== "FoldInvariantArg",
    );
    let aExpr: Expr | null = null;
    let bExpr: Expr | null = null;
    let toExpr: Expr | null = null;
    let roundExpr: Expr | null = null;
    const positional: Expr[] = [];
    for (const a of nonInv) {
      if (a.kind === "NamedArg") {
        const lbl = a.label.name;
        if (lbl === "to") toExpr = a.value;
        else if (lbl === "round") roundExpr = a.value;
        else if (isDiv && lbl === "divisor") bExpr = a.value;
        else positional.push(a.value);
      } else {
        positional.push(a.value);
      }
    }
    let pIdx = 0;
    if (pipedFirst === null) {
      aExpr = positional[pIdx++] ?? null;
    }
    if (bExpr === null) bExpr = positional[pIdx++] ?? null;
    if (toExpr === null) toExpr = positional[pIdx++] ?? null;
    if (roundExpr === null) roundExpr = positional[pIdx++] ?? null;
    if (bExpr === null || toExpr === null || roundExpr === null) {
      throw new Error(`VCGen: invalid Decimal.${isDiv ? "div" : "mul"} arguments`);
    }
    return { aExpr, aTy: pipedFirst?.ty, bExpr, toExpr, roundExpr };
  }

  private computeDecimalMulOrDiv(
    member: "mul" | "div",
    a: SmtExpr,
    scaleA: number,
    b: SmtExpr,
    bConst: bigint | null,
    scaleB: number,
    toScale: number,
    roundExpr: Expr,
    roundVal: SmtExpr,
    prefix: string,
  ): SmtExpr {
    if (member === "mul") {
      const prod = smtMul(a, b);
      const scaleSum = scaleA + scaleB;
      if (scaleSum === toScale) return prod;
      if (scaleSum < toScale) {
        return smtMul(prod, smtInt(smtPow10(toScale - scaleSum)));
      }
      const denom = smtPow10(scaleSum - toScale);
      return this.lowerSymbolicDivRound(prod, smtInt(denom), roundExpr, roundVal, prefix);
    }
    const shift = toScale + scaleB - scaleA;
    if (shift >= 0) {
      const num = shift === 0 ? a : smtMul(a, smtInt(smtPow10(shift)));
      const den = bConst !== null ? smtInt(bConst) : b;
      return this.lowerSymbolicDivRound(num, den, roundExpr, roundVal, prefix);
    }
    const factor = smtPow10(-shift);
    const den = bConst !== null ? smtInt(bConst * factor) : smtMul(b, smtInt(factor));
    return this.lowerSymbolicDivRound(a, den, roundExpr, roundVal, prefix);
  }

  private lowerExecDecimalBuiltin(
    expr: CallExpr,
    member: string,
    pipedFirst: { readonly expr: SmtExpr; readonly ty: Ty } | null,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
    priorFails: readonly { readonly guard: readonly SmtExpr[]; readonly errVal: SmtExpr }[],
  ): OutcomeStep {
    const allFails = [...priorFails];
    let curGuard = pathCond;
    const evalOne = (e: Expr): SmtExpr | null => {
      const s = this.lowerExecExpr(e, env, curGuard);
      allFails.push(...s.failBranches);
      if (s.normalVal === null) return null;
      curGuard = s.normalGuard;
      return s.normalVal;
    };

    const resTy = this.mod.exprTypes.get(expr);
    if (member === "mul_int") {
      const nonInv = expr.args.filter(
        (a): a is Exclude<CallArg, { kind: "FoldInvariantArg" }> => a.kind !== "FoldInvariantArg",
      );
      const aVal = pipedFirst !== null ? pipedFirst.expr : evalOne(nonInv[0]!.value);
      if (aVal === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
      const nVal = evalOne(nonInv[pipedFirst !== null ? 0 : 1]!.value);
      if (nVal === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
      const res = smtMul(aVal, nVal);
      this.emitBaseRepOverflowVc(res, resTy, curGuard, expr.span, "Decimal.mul_int");
      return { normalVal: res, normalGuard: curGuard, failBranches: allFails };
    }

    if (member === "mul" || member === "div") {
      const argsInfo = this.unpackDecimalCallArgs(expr, pipedFirst, member === "div");
      const aVal = pipedFirst !== null ? pipedFirst.expr : evalOne(argsInfo.aExpr!);
      if (aVal === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
      const bVal = evalOne(argsInfo.bExpr);
      if (bVal === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
      const toVal = evalOne(argsInfo.toExpr);
      if (toVal === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
      const roundVal = evalOne(argsInfo.roundExpr);
      if (roundVal === null) return { normalVal: null, normalGuard: curGuard, failBranches: allFails };

      const toScaleBig = this.tryExtractConstInt(argsInfo.toExpr);
      if (toScaleBig === null || toScaleBig < 0n || toScaleBig > 18n) {
        throw new Error(`VCGen: Decimal.${member} requires a constant 'to' scale in 0..=18`);
      }
      const scaleA = this.extractDecimalScale(
        argsInfo.aExpr ?? expr,
        pipedFirst !== null ? argsInfo.aTy : this.mod.exprTypes.get(argsInfo.aExpr!),
      );
      const scaleB = this.extractDecimalScale(argsInfo.bExpr, this.mod.exprTypes.get(argsInfo.bExpr));
      const bConst = this.tryExtractConstInt(argsInfo.bExpr);

      if (member === "div") {
        this.emitVc(
          "DivByZero",
          "Decimal.div divisor must be non-zero",
          curGuard,
          smtNot(smtEq(bVal, smtInt(0n))),
          expr.span,
        );
      }

      const rawRes = this.computeDecimalMulOrDiv(
        member,
        aVal,
        scaleA,
        bVal,
        bConst,
        scaleB,
        Number(toScaleBig),
        argsInfo.roundExpr,
        roundVal,
        this.smt.freshName(member === "mul" ? "__dmul" : "__ddiv"),
      );
      const res = this.bindSsa(member === "mul" ? "dmul" : "ddiv", rawRes, resTy ?? { kind: "Decimal53", scale: Number(toScaleBig) }, curGuard);
      this.emitBaseRepOverflowVc(res, resTy, curGuard, expr.span, `Decimal.${member}`);
      return { normalVal: res, normalGuard: curGuard, failBranches: allFails };
    }

    throw new Error(`VCGen: unsupported Decimal.${member} in Phase 0B`);
  }

  private lowerContractDecimalBuiltin(
    expr: CallExpr,
    member: string,
    pipedFirst: { readonly expr: SmtExpr; readonly ty: Ty } | null,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
    emitWd: boolean,
    overrideModName: string | undefined,
    activeMod: CheckedModule,
    axiomSink: SmtExpr[] | null,
  ): SmtExpr {
    const evalOne = (e: Expr): SmtExpr =>
      this.lowerContractExprImpl(e, env, pathCond, emitWd, overrideModName, axiomSink);

    if (member === "mul_int") {
      const nonInv = expr.args.filter(
        (a): a is Exclude<CallArg, { kind: "FoldInvariantArg" }> => a.kind !== "FoldInvariantArg",
      );
      const aVal = pipedFirst !== null ? pipedFirst.expr : evalOne(nonInv[0]!.value);
      const nVal = evalOne(nonInv[pipedFirst !== null ? 0 : 1]!.value);
      return smtMul(aVal, nVal);
    }

    if (member === "mul" || member === "div") {
      const argsInfo = this.unpackDecimalCallArgs(expr, pipedFirst, member === "div");
      const aVal = pipedFirst !== null ? pipedFirst.expr : evalOne(argsInfo.aExpr!);
      const bVal = evalOne(argsInfo.bExpr);
      const roundVal = evalOne(argsInfo.roundExpr);
      const toScaleBig = this.tryExtractConstInt(argsInfo.toExpr);
      if (toScaleBig === null || toScaleBig < 0n || toScaleBig > 18n) {
        throw new Error(`VCGen(contract): Decimal.${member} requires a constant 'to' scale in 0..=18`);
      }
      const scaleA = this.extractDecimalScale(
        argsInfo.aExpr ?? expr,
        pipedFirst !== null ? argsInfo.aTy : activeMod.exprTypes.get(argsInfo.aExpr!),
      );
      const scaleB = this.extractDecimalScale(argsInfo.bExpr, activeMod.exprTypes.get(argsInfo.bExpr));
      const bConst = this.tryExtractConstInt(argsInfo.bExpr);

      if (member === "div" && emitWd) {
        this.emitVc(
          "ContractWD",
          "contract Decimal.div divisor must be non-zero",
          pathCond,
          smtNot(smtEq(bVal, smtInt(0n))),
          expr.span,
        );
      }

      return this.computeDecimalMulOrDiv(
        member,
        aVal,
        scaleA,
        bVal,
        bConst,
        scaleB,
        Number(toScaleBig),
        argsInfo.roundExpr,
        roundVal,
        this.smt.freshName(member === "mul" ? "__cdmul" : "__cddiv"),
      );
    }

    throw new Error(`VCGen(contract): unsupported Decimal.${member} in Phase 0B`);
  }

  // ==========================================================================
  // Commit 14: Array.fold (inline invariant) & Array.sum_by / prefix_sum_by
  // ==========================================================================

  private collectLambdaFreeVars(lam: LambdaExpr): string[] {
    const bound = new Set<string>(lam.params.map((p) => p.name.name));
    const free = new Set<string>();
    const visit = (e: Expr, local: Set<string>): void => {
      switch (e.kind) {
        case "VarExpr":
          if (!local.has(e.name)) free.add(e.name);
          return;
        case "ParenExpr":
          visit(e.inner, local);
          return;
        case "UnaryExpr":
          visit(e.operand, local);
          return;
        case "BinaryExpr":
          visit(e.left, local);
          visit(e.right, local);
          return;
        case "PipeExpr":
          visit(e.left, local);
          visit(e.right, local);
          return;
        case "FieldExpr":
        case "TupleIndexExpr":
        case "TryPropagateExpr":
          visit(e.target, local);
          return;
        case "IndexExpr":
          visit(e.target, local);
          visit(e.index, local);
          return;
        case "TupleExpr":
        case "ArrayExpr":
          for (const el of e.elements) visit(el, local);
          return;
        case "RecordLitExpr":
        case "StructLitExpr":
          if (e.spread !== null) visit(e.spread, local);
          for (const f of e.fields) visit(f.value, local);
          return;
        case "CallExpr":
          visit(e.callee, local);
          for (const a of e.args) {
            if (a.kind === "FoldInvariantArg") continue;
            visit(a.value, local);
          }
          return;
        case "IfExpr":
          visit(e.condition, local);
          visit(e.thenBranch, local);
          if (e.elseBranch !== null) visit(e.elseBranch, local);
          return;
        case "LambdaExpr": {
          const inner = new Set(local);
          for (const p of e.params) inner.add(p.name.name);
          visit(e.body, inner);
          return;
        }
        case "BlockExpr": {
          const inner = new Set(local);
          for (const st of e.stmts) {
            if (st.kind === "LetStmt") {
              visit(st.value, inner);
              if (st.pattern.kind === "VarPat") inner.add(st.pattern.name.name);
            } else {
              visit(st.expr, inner);
            }
          }
          if (e.tail !== null) visit(e.tail, inner);
          return;
        }
        default:
          return;
      }
    };
    visit(lam.body, bound);
    return [...free].sort();
  }

  /** Alpha-canonical de Bruijn key for a lambda so `sum_by(xs, fn(x)=>...)` matches `prefix_sum_by(xs, i, fn(y)=>...)`. */
  private canonicalLambdaKey(lam: LambdaExpr, arrTy: Extract<Ty, { kind: "Array" }>): string {
    const paramNames = new Map<string, string>();
    lam.params.forEach((p, i) => paramNames.set(p.name.name, `$${i}`));
    const norm = (e: Expr): string => {
      switch (e.kind) {
        case "ParenExpr":
          return norm(e.inner);
        case "IntLitExpr":
          return `Int(${e.digits})`;
        case "DecimalLitExpr":
          return `Dec(${BigInt(e.intPart + e.fracPart)}@${e.fracPart.length})`;
        case "BoolLitExpr":
          return `Bool(${e.value})`;
        case "VarExpr":
          return paramNames.get(e.name) ?? `FV(${e.name})`;
        case "PathExpr":
          return `P(${e.path.segments.map((s) => s.name).join(".")})`;
        case "UnaryExpr":
          return `(${e.op} ${norm(e.operand)})`;
        case "BinaryExpr":
          return `(${e.op} ${norm(e.left)} ${norm(e.right)})`;
        case "FieldExpr":
          return `(field ${norm(e.target)} ${e.field.name})`;
        case "TupleIndexExpr":
          return `(tidx ${norm(e.target)} ${e.index})`;
        case "IndexExpr":
          return `(idx ${norm(e.target)} ${norm(e.index)})`;
        case "CallExpr": {
          // Strip transparent domain conversion wrappers `D.from_decimal(x)` / `D.from_int(x)`
          if (e.callee.kind === "FieldExpr" && e.callee.target.kind === "PathExpr") {
            const member = e.callee.field.name;
            if (
              (member === "from_decimal" || member === "from_int") &&
              this.resolveDomainDef(e.callee.target.path.segments.map((s) => s.name)) !== null &&
              e.args.length === 1 &&
              e.args[0]!.kind !== "FoldInvariantArg"
            ) {
              return norm(e.args[0]!.value);
            }
          }
          const args = e.args
            .map((a) =>
              a.kind === "PositionalArg"
                ? norm(a.value)
                : a.kind === "NamedArg"
                  ? `${a.label.name}:${norm(a.value)}`
                  : "",
            )
            .join(" ");
          return `(call ${norm(e.callee)} ${args})`;
        }
        case "IfExpr":
          return `(if ${norm(e.condition)} ${norm(e.thenBranch)} ${e.elseBranch ? norm(e.elseBranch) : "U"})`;
        default: {
          let uid = this.unknownLambdaNodeIds.get(e);
          if (uid === undefined) {
            uid = this.unknownLambdaNodeSeq++;
            this.unknownLambdaNodeIds.set(e, uid);
          }
          return `${e.kind}#${uid}`;
        }
      }
    };
    return `${this.smt.tyKey(arrTy)}::${norm(lam.body)}`;
  }

  private readonly unknownLambdaNodeIds = new WeakMap<object, number>();
  private unknownLambdaNodeSeq = 1;

  private emitPrefixSumBaseAxiom(
    ufName: string,
    arrExpr: SmtExpr,
    freeVarExprs: readonly SmtExpr[],
    axiomSink: SmtExpr[] | null,
  ): void {
    const key = `${ufName}::${serializeExpr(arrExpr)}::${freeVarExprs.map(serializeExpr).join(",")}`;
    if (this.prefixBaseEmitted.has(key)) return;
    this.prefixBaseEmitted.add(key);
    const app0 = smtApp(ufName, arrExpr, smtInt(0n), ...freeVarExprs);
    const sink = axiomSink ?? this.extraAssumptions;
    sink.push(smtEq(app0, smtInt(0n)));
  }

  private lowerContractSumOrPrefixSum(
    expr: CallExpr,
    member: "sum_by" | "prefix_sum_by",
    pipedFirst: { readonly expr: SmtExpr; readonly ty: Ty } | null,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
    emitWd: boolean,
    overrideModName: string | undefined,
    activeMod: CheckedModule,
    axiomSink: SmtExpr[] | null,
  ): SmtExpr {
    const nonInv = expr.args.filter(
      (a): a is Exclude<CallArg, { kind: "FoldInvariantArg" }> => a.kind !== "FoldInvariantArg",
    );
    const offset = pipedFirst !== null ? -1 : 0;
    const arrExpr =
      pipedFirst !== null
        ? pipedFirst.expr
        : this.lowerContractExprImpl(nonInv[0]!.value, env, pathCond, emitWd, overrideModName, axiomSink);
    const arrTy = (
      pipedFirst !== null ? pipedFirst.ty : activeMod.exprTypes.get(nonInv[0]!.value)
    ) as Extract<Ty, { kind: "Array" }>;
    const info = this.smt.ensureArrayInfo(arrTy.element);

    const countExpr: SmtExpr =
      member === "sum_by"
        ? smtApp(info.lenField, arrExpr)
        : this.lowerContractExprImpl(nonInv[1 + offset]!.value, env, pathCond, emitWd, overrideModName, axiomSink);

    const fnExpr = nonInv[(member === "sum_by" ? 1 : 2) + offset]!.value;
    if (fnExpr.kind !== "LambdaExpr") {
      throw new Error(`VCGen(contract): Array.${member} expects a literal lambda`);
    }

    const freeVarNames = this.collectLambdaFreeVars(fnExpr).filter((n) => env.has(n));
    const freeVarExprs = freeVarNames.map((n) => env.get(n)!);
    const capturedSorts = freeVarExprs.map((e) => this.smt.inferExprSort(e));
    const lamKey = this.canonicalLambdaKey(fnExpr, arrTy);
    const ufName = this.smt.ensurePrefixSumFn(smtSort(info.sortName), capturedSorts, lamKey);

    this.emitPrefixSumBaseAxiom(ufName, arrExpr, freeVarExprs, this.extraAssumptions);

    if (this.activePrefixUses !== null) {
      this.activePrefixUses.push({
        ufName,
        arrExpr,
        arrTy,
        lambda: fnExpr,
        activeMod,
        freeVarNames,
        freeVarExprs,
      });
    }

    return smtApp(ufName, arrExpr, countExpr, ...freeVarExprs);
  }

  /**
   * Commit 14: Inductive VC lowering for `Array.fold(items, init: ..., invariant (i, acc) => ..., step: ...)`.
   * Proves base case `inv(0, init)`, inductive step safety & preservation `inv(i, acc) => inv(i + 1, step(acc, xs[i]))`
   * with quantifier-free ground `prefix_sum_by` step axioms, and assumes `inv(len(xs), foldRes)` post-loop!
   */
  private lowerExecArrayFold(
    expr: CallExpr,
    pipedFirst: { readonly expr: SmtExpr; readonly ty: Ty } | null,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
    priorFails: readonly { readonly guard: readonly SmtExpr[]; readonly errVal: SmtExpr }[],
  ): OutcomeStep {
    const allFails = [...priorFails];
    let curGuard = pathCond;

    let itemsExprNode: Expr | null = null;
    let initExprNode: Expr | null = null;
    let invArg: FoldInvariantArg | null = null;
    let stepExprNode: Expr | null = null;
    const positional: Expr[] = [];
    for (const a of expr.args) {
      if (a.kind === "FoldInvariantArg") {
        invArg = a;
      } else if (a.kind === "NamedArg") {
        if (a.label.name === "init") initExprNode = a.value;
        else if (a.label.name === "step") stepExprNode = a.value;
        else positional.push(a.value);
      } else {
        positional.push(a.value);
      }
    }
    let pIdx = 0;
    if (pipedFirst === null) itemsExprNode = positional[pIdx++] ?? null;
    if (initExprNode === null) initExprNode = positional[pIdx++] ?? null;
    if (stepExprNode === null) stepExprNode = positional[pIdx++] ?? null;
    if (initExprNode === null || stepExprNode === null) {
      throw new Error("VCGen: invalid Array.fold arguments");
    }

    let arrVal: SmtExpr;
    let arrTy: Extract<Ty, { kind: "Array" }>;
    if (pipedFirst !== null) {
      arrVal = pipedFirst.expr;
      arrTy = pipedFirst.ty as Extract<Ty, { kind: "Array" }>;
    } else {
      const arrStep = this.lowerExecExpr(itemsExprNode!, env, curGuard);
      allFails.push(...arrStep.failBranches);
      if (arrStep.normalVal === null) {
        return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
      }
      arrVal = arrStep.normalVal;
      curGuard = arrStep.normalGuard;
      arrTy = this.mod.exprTypes.get(itemsExprNode!) as Extract<Ty, { kind: "Array" }>;
    }

    const initStep = this.lowerExecExpr(initExprNode, env, curGuard);
    allFails.push(...initStep.failBranches);
    if (initStep.normalVal === null) {
      return { normalVal: null, normalGuard: curGuard, failBranches: allFails };
    }
    const initVal = initStep.normalVal;
    curGuard = initStep.normalGuard;

    if (stepExprNode.kind !== "LambdaExpr" || stepExprNode.params.length !== 2) {
      throw new Error("VCGen: Array.fold step must be a 2-parameter lambda");
    }

    const foldResTy = this.mod.exprTypes.get(expr)!;
    const accTy = foldResTy;
    const arrInfo = this.smt.ensureArrayInfo(arrTy.element);
    const lenExpr = smtApp(arrInfo.lenField, arrVal);

    // Check base `init` narrows into `accTy` if `accTy` is a Domain (and not already checked)
    if (
      accTy.kind === "Domain" &&
      !accTy.unnarrowed &&
      !this.isDomainAlreadyChecked(initVal, domainIdentity(accTy), curGuard)
    ) {
      this.emitDomainNarrowingVc(initVal, accTy, curGuard, initExprNode.span);
    }

    // 1. Base case: `inv(0, init)` + WD
    if (invArg !== null) {
      const idxName = invArg.params[0]!.name;
      const accName = invArg.params[1]!.name;
      const baseInvEnv = new Map(env);
      if (idxName !== "_") baseInvEnv.set(idxName, smtInt(0n));
      if (accName !== "_") baseInvEnv.set(accName, initVal);
      const baseInvSmt = this.lowerContractExpr(invArg.body, baseInvEnv, curGuard);
      this.emitVc(
        "LoopInvariant",
        "Array.fold invariant holds at base case (i = 0, init)",
        curGuard,
        baseInvSmt,
        invArg.span,
      );
    }

    // 2. Inductive step: fresh `i` (`0 <= i < len(xs)`), fresh `acc` (`inv(i, acc)`), `elem = xs[i]`
    const iSymName = this.smt.freshName("fold_i");
    const accSymName = this.smt.freshName("fold_acc");
    this.smt.addDecl({ kind: "DeclareConst", name: iSymName, sort: SMT_INT });
    this.smt.addDecl({ kind: "DeclareConst", name: accSymName, sort: this.smt.ensureSort(accTy) });
    const iExpr = smtSym(iSymName);
    const accExpr = smtSym(accSymName);
    const elemExpr = smtSelect(smtApp(arrInfo.dataField, arrVal), iExpr);

    const stepAssumptions: SmtExpr[] = [
      smtGe(iExpr, smtInt(0n)),
      smtLt(iExpr, lenExpr),
    ];
    this.collectValueAssumptions(accExpr, accTy, stepAssumptions);
    this.collectValueAssumptions(elemExpr, arrTy.element, stepAssumptions);

    const prefixUses: NonNullable<FnVcGenerator["activePrefixUses"]> = [];
    const prevCollector = this.activePrefixUses;
    this.activePrefixUses = prefixUses;

    try {
      if (invArg !== null) {
        const idxName = invArg.params[0]!.name;
        const accName = invArg.params[1]!.name;
        const stepInvEnv = new Map(env);
        if (idxName !== "_") stepInvEnv.set(idxName, iExpr);
        if (accName !== "_") stepInvEnv.set(accName, accExpr);
        const invI = this.lowerContractExprPure(invArg.body, stepInvEnv, undefined, stepAssumptions);
        stepAssumptions.push(invI);
      }

      const stepPathCond: readonly SmtExpr[] = [...curGuard, ...stepAssumptions];
      const stepBodyEnv = new Map(env);
      const stepAccParam = stepExprNode.params[0]!.name.name;
      const stepElemParam = stepExprNode.params[1]!.name.name;
      if (stepAccParam !== "_") stepBodyEnv.set(stepAccParam, accExpr);
      if (stepElemParam !== "_") stepBodyEnv.set(stepElemParam, elemExpr);

      const stepOut = this.lowerExecExpr(stepExprNode.body, stepBodyEnv, stepPathCond);
      if (stepOut.failBranches.length > 0) {
        throw new Error("VCGen: fallible Array.fold step body is unsupported in Phase 0B (fail-closed)");
      }
      if (stepOut.normalVal !== null) {
        const nextAcc = stepOut.normalVal;
        if (
          accTy.kind === "Domain" &&
          !accTy.unnarrowed &&
          !this.isDomainAlreadyChecked(nextAcc, domainIdentity(accTy), stepOut.normalGuard)
        ) {
          this.emitDomainNarrowingVc(nextAcc, accTy, stepOut.normalGuard, stepExprNode.body.span);
        }

        if (invArg !== null) {
          const idxName = invArg.params[0]!.name;
          const accName = invArg.params[1]!.name;
          const nextInvEnv = new Map(env);
          if (idxName !== "_") nextInvEnv.set(idxName, smtAdd(iExpr, smtInt(1n)));
          if (accName !== "_") nextInvEnv.set(accName, nextAcc);

          const invNext = this.lowerContractExpr(invArg.body, nextInvEnv, stepOut.normalGuard);

          // Ground one-step prefix_sum_by axioms for every UF referenced in inv(i) / inv(i + 1)!
          const emittedStepKeys = new Set<string>();
          const indGuardWithAxioms: SmtExpr[] = [...stepOut.normalGuard];
          for (const use of prefixUses) {
            const key = `${use.ufName}::${serializeExpr(use.arrExpr)}::${use.freeVarExprs.map(serializeExpr).join(",")}`;
            if (emittedStepKeys.has(key)) continue;
            emittedStepKeys.add(key);

            const useArrInfo = this.smt.ensureArrayInfo(use.arrTy.element);
            const useElem = smtSelect(smtApp(useArrInfo.dataField, use.arrExpr), iExpr);
            const sameArr = serializeExpr(use.arrExpr) === serializeExpr(arrVal);
            const inUseBounds = smtAnd([
              smtGe(iExpr, smtInt(0n)),
              smtLt(iExpr, smtApp(useArrInfo.lenField, use.arrExpr)),
            ]);
            const termAssumptions: SmtExpr[] = [];
            this.collectValueAssumptions(useElem, use.arrTy.element, termAssumptions);
            const lamEnv = new Map<string, SmtExpr>();
            for (let fi = 0; fi < use.freeVarNames.length; fi++) {
              lamEnv.set(use.freeVarNames[fi]!, use.freeVarExprs[fi]!);
            }
            const pName = use.lambda.params[0]!.name.name;
            if (pName !== "_") lamEnv.set(pName, useElem);
            const termAxioms: SmtExpr[] = [];
            const termExpr = this.lowerContractExprPure(
              use.lambda.body,
              lamEnv,
              use.activeMod.iface.moduleName,
              termAxioms,
            );
            const sumI = smtApp(use.ufName, use.arrExpr, iExpr, ...use.freeVarExprs);
            const sumNext = smtApp(use.ufName, use.arrExpr, smtAdd(iExpr, smtInt(1n)), ...use.freeVarExprs);
            const stepEq = smtEq(sumNext, smtAdd(sumI, termExpr));
            if (sameArr) {
              indGuardWithAxioms.push(...termAssumptions, ...termAxioms, stepEq);
            } else {
              indGuardWithAxioms.push(
                smtImplies(inUseBounds, smtAnd([...termAssumptions, ...termAxioms, stepEq])),
              );
            }
          }

          this.emitVc(
            "LoopInvariant",
            "Array.fold invariant preserved across step (i -> i + 1)",
            indGuardWithAxioms,
            invNext,
            invArg.span,
          );
        }
      }
    } finally {
      this.activePrefixUses = prevCollector;
    }

    // 3. Post-loop: fresh `fold_res` assuming type/domain assumptions AND `inv(len(xs), fold_res)`!
    const resName = this.smt.freshName("fold_res");
    this.smt.addDecl({ kind: "DeclareConst", name: resName, sort: this.smt.ensureSort(foldResTy) });
    const resSym = smtSym(resName);

    const postAssumptions: SmtExpr[] = [];
    this.collectValueAssumptions(resSym, foldResTy, postAssumptions);
    if (invArg !== null) {
      const idxName = invArg.params[0]!.name;
      const accName = invArg.params[1]!.name;
      const postInvEnv = new Map(env);
      if (idxName !== "_") postInvEnv.set(idxName, lenExpr);
      if (accName !== "_") postInvEnv.set(accName, resSym);
      postAssumptions.push(this.lowerContractExprPure(invArg.body, postInvEnv, undefined, postAssumptions));
    }
    if (postAssumptions.length > 0) {
      const conj = smtAnd(postAssumptions);
      this.extraAssumptions.push(curGuard.length === 0 ? conj : smtImplies(smtAnd(curGuard), conj));
    }

    return { normalVal: resSym, normalGuard: curGuard, failBranches: allFails };
  }

  private lowerTextBuiltin(member: string, args: readonly SmtExpr[]): SmtExpr {
    if (member === "is_empty") {
      this.smt.ensureTextIsEmpty();
      return smtApp("taut_text_is_empty", args[0]!);
    }
    if (member === "utf16_len" || member === "utf8_byte_len" || member === "scalar_count") {
      const fnName = `taut_text_${member}`;
      this.smt.ensureTextLenFn(fnName);
      return smtApp(fnName, args[0]!);
    }
    throw new Error(`VCGen: unsupported Text.${member}`);
  }

  private lowerArrayBuiltin(
    member: string,
    args: readonly SmtExpr[],
    arrTy: Extract<Ty, { kind: "Array" }>,
    pathCond: readonly SmtExpr[],
    span: Span,
    pureNoVc: boolean,
    axiomSink: SmtExpr[] | null,
  ): SmtExpr {
    const info = this.smt.ensureArrayInfo(arrTy.element);
    const lenA = smtApp(info.lenField, args[0]!);
    const dataA = smtApp(info.dataField, args[0]!);
    switch (member) {
      case "len":
        return lenA;
      case "get": {
        if (!pureNoVc) {
          this.emitVc(
            "ArrayBounds",
            "Array.get index in bounds [0, len)",
            pathCond,
            smtAnd([smtGe(args[1]!, smtInt(0n)), smtLt(args[1]!, lenA)]),
            span,
          );
        }
        const elemExpr = smtSelect(dataA, args[1]!);
        this.instantiateArrayElementAxioms(args[0]!, args[1]!, elemExpr, arrTy, axiomSink);
        return elemExpr;
      }
      case "set": {
        if (!pureNoVc) {
          this.emitVc(
            "ArrayBounds",
            "Array.set index in bounds [0, len)",
            pathCond,
            smtAnd([smtGe(args[1]!, smtInt(0n)), smtLt(args[1]!, lenA)]),
            span,
          );
        }
        return smtApp(info.mkCtor, lenA, smtStore(dataA, args[1]!, args[2]!));
      }
      case "push": {
        if (!pureNoVc) {
          this.emitVc(
            "ArrayMaxLen",
            `Array.push requires len(xs) < Array.MAX_LEN (${ARRAY_MAX_LEN})`,
            pathCond,
            smtLt(lenA, smtInt(BigInt(ARRAY_MAX_LEN))),
            span,
          );
        }
        return smtApp(info.mkCtor, smtAdd(lenA, smtInt(1n)), smtStore(dataA, lenA, args[1]!));
      }
      case "concat": {
        const lenB = smtApp(info.lenField, args[1]!);
        if (!pureNoVc) {
          this.emitVc(
            "ArrayMaxLen",
            `Array.concat requires len(xs) + len(ys) <= Array.MAX_LEN (${ARRAY_MAX_LEN})`,
            pathCond,
            smtLe(smtAdd(lenA, lenB), smtInt(BigInt(ARRAY_MAX_LEN))),
            span,
          );
        }
        const resName = this.smt.freshName("concat_data");
        this.smt.addDecl({
          kind: "DeclareConst",
          name: resName,
          sort: smtArraySort(SMT_INT, info.elemSort),
        });
        return smtApp(info.mkCtor, smtAdd(lenA, lenB), smtSym(resName));
      }
      default:
        throw new Error(`VCGen: unsupported Array.${member} in Phase 0B`);
    }
  }

  private emitBaseRepOverflowVc(
    expr: SmtExpr,
    ty: Ty | undefined,
    pathCond: readonly SmtExpr[],
    span: Span,
    opLabel: string,
  ): void {
    if (ty === undefined) return;
    if (ty.kind === "Int" || ty.kind === "Decimal53") {
      this.emitVc(
        "Overflow",
        `${opLabel} within 53-bit safe integer bounds`,
        pathCond,
        smtInRange(expr, MIN_SAFE_INT_BIG, MAX_SAFE_INT_BIG),
        span,
      );
      return;
    }
    if (ty.kind === "Int32") {
      this.emitVc(
        "Overflow",
        `${opLabel} within 32-bit signed integer bounds`,
        pathCond,
        smtInRange(expr, MIN_INT32_BIG, MAX_INT32_BIG),
        span,
      );
      return;
    }
    if (ty.kind === "Domain") {
      if (ty.base.kind === "Int" || ty.base.kind === "Decimal53") {
        this.emitVc(
          "Overflow",
          `${ty.name} ${opLabel} within 53-bit base representation`,
          pathCond,
          smtInRange(expr, MIN_SAFE_INT_BIG, MAX_SAFE_INT_BIG),
          span,
        );
      } else if (ty.base.kind === "Int32") {
        this.emitVc(
          "Overflow",
          `${ty.name} ${opLabel} within 32-bit base representation`,
          pathCond,
          smtInRange(expr, MIN_INT32_BIG, MAX_INT32_BIG),
          span,
        );
      }
    }
  }

  private emitDomainNarrowingVc(
    val: SmtExpr,
    domTy: DomainTy,
    pathCond: readonly SmtExpr[],
    span: Span,
  ): void {
    if (!this.markDomainChecked(val, domainIdentity(domTy), pathCond)) return;
    this.emitVc(
      "DomainBound",
      `value within nominal domain '${domTy.name}' bounds [${domTy.min}, ${domTy.max}]`,
      pathCond,
      smtInRange(val, domTy.min, domTy.max),
      span,
    );
    const domDef = this.programModules.get(domTy.moduleName)?.iface.domains.get(domTy.name);
    if (domDef !== undefined) {
      for (let i = 0; i < domDef.decl.invariants.length; i++) {
        const invSmt = this.lowerContractExprPure(
          domDef.decl.invariants[i]!,
          new Map([["self", val]]),
          domDef.moduleName,
          this.extraAssumptions,
        );
        this.emitVc("DomainBound", `domain '${domDef.name}' invariant #${i + 1}`, pathCond, invSmt, span);
      }
    }
  }

  private emitDomainDefNarrowingVc(
    val: SmtExpr,
    domDef: DomainDef,
    pathCond: readonly SmtExpr[],
    span: Span,
  ): void {
    if (!this.markDomainChecked(val, domainIdentity(domDef), pathCond)) return;
    this.emitVc(
      "DomainBound",
      `${domDef.name} conversion within bounds [${domDef.min}, ${domDef.max}]`,
      pathCond,
      smtInRange(val, domDef.min, domDef.max),
      span,
    );
    for (let i = 0; i < domDef.decl.invariants.length; i++) {
      const invSmt = this.lowerContractExprPure(
        domDef.decl.invariants[i]!,
        new Map([["self", val]]),
        domDef.moduleName,
        this.extraAssumptions,
      );
      this.emitVc("DomainBound", `domain '${domDef.name}' invariant #${i + 1}`, pathCond, invSmt, span);
    }
  }

  private emitStructInvariantVcs(
    structDef: StructDef,
    structVal: SmtExpr,
    pathCond: readonly SmtExpr[],
    span: Span,
  ): void {
    for (let i = 0; i < structDef.decl.invariants.length; i++) {
      const invSmt = this.lowerContractExprPure(
        structDef.decl.invariants[i]!,
        new Map([["self", structVal]]),
        structDef.moduleName,
        this.extraAssumptions,
      );
      this.emitVc(
        "StructInvariant",
        `struct '${structDef.name}' invariant #${i + 1} preserved`,
        pathCond,
        invSmt,
        span,
      );
    }
  }

  private isInt32Like(ty: Ty | undefined): boolean {
    return ty?.kind === "Int32" || (ty?.kind === "Domain" && ty.base.kind === "Int32");
  }

  private projectField(target: SmtExpr, targetTy: Ty, fieldName: string): SmtExpr {
    if (targetTy.kind === "Struct") {
      const def = this.programModules.get(targetTy.moduleName)!.iface.structs.get(targetTy.name)!;
      const dt = this.smt.getDatatypeInfo(targetTy);
      const idx = def.fieldOrder.indexOf(fieldName);
      return smtApp(dt.ctors.get(targetTy.name)!.fieldNames[idx]!, target);
    }
    if (targetTy.kind === "Record") {
      const dt = this.smt.getDatatypeInfo(targetTy);
      const sortedKeys = [...targetTy.fields.keys()].sort();
      const idx = sortedKeys.indexOf(fieldName);
      return smtApp(dt.ctors.get("Record")!.fieldNames[idx]!, target);
    }
    throw new Error(`VCGen: cannot project field '${fieldName}' from ${targetTy.kind}`);
  }

  private getFieldType(targetTy: Ty, fieldName: string): Ty {
    if (targetTy.kind === "Struct") {
      const def = this.programModules.get(targetTy.moduleName)!.iface.structs.get(targetTy.name)!;
      const subst = makeTypeSubst(def.typeParams, targetTy.args);
      return substituteTy(def.fields.get(fieldName)!, subst);
    }
    if (targetTy.kind === "Record") {
      return targetTy.fields.get(fieldName)!;
    }
    throw new Error(`VCGen: no field '${fieldName}' on ${targetTy.kind}`);
  }

  private resolveDomainDef(segs: readonly string[], activeMod: CheckedModule = this.mod): DomainDef | null {
    if (segs.length === 1) {
      return activeMod.iface.domains.get(segs[0]!) ?? null;
    }
    const modPath = segs.slice(0, -1).join(".");
    const targetMod = this.programModules.get(modPath);
    return targetMod?.iface.domains.get(segs[segs.length - 1]!) ?? null;
  }

  private findFnDeclInMod(mod: CheckedModule, name: string): FnDecl | null {
    for (const d of mod.module.decls) {
      if (d.kind === "FnDecl" && d.name.name === name) return d;
    }
    return null;
  }

  private resolveVariantOwner(
    ty: Ty,
    segs: readonly string[],
  ): { readonly moduleName: string; readonly name: string } {
    if (ty.kind === "Adt" || ty.kind === "Error") {
      return { moduleName: ty.moduleName, name: ty.name };
    }
    if (ty.kind === "RoundingMode") {
      return { moduleName: "Core", name: "RoundingMode" };
    }
    if (ty.kind === "ErrorSet") {
      const leaf = segs[segs.length - 1]!;
      const ownerSeg = segs.length >= 2 ? segs[segs.length - 2]! : null;
      for (const e of ty.errors) {
        if (ownerSeg !== null && e.name !== ownerSeg) continue;
        const def = this.programModules.get(e.moduleName)?.iface.errors.get(e.name);
        if (def?.variants.has(leaf)) return e;
      }
      return ty.errors[0]!;
    }
    return { moduleName: "Core", name: ty.kind };
  }

  private findVariantOwnerForName(
    ty: Ty,
    variantName: string,
  ): { readonly moduleName: string; readonly name: string } {
    return this.resolveVariantOwner(ty, [variantName]);
  }

  private getVariantShape(
    ty: Ty,
    ownerModule: string,
    ownerName: string,
    variantName: string,
  ): VariantShape | null {
    if (ty.kind === "Adt") {
      if (ty.moduleName === "Core" && ty.name === "Outcome") {
        if (variantName === "Ok") return { kind: "Tuple", types: [ty.args[0]!] };
        if (variantName === "Fail") return { kind: "Tuple", types: [ty.args[1]!] };
      }
      const def = this.programModules.get(ty.moduleName)?.iface.adts.get(ty.name);
      const raw = def?.variants.get(variantName);
      if (def === undefined || raw === undefined) return null;
      // B8: substitute generic ADT type params!
      return substituteVariantShape(raw, makeTypeSubst(def.typeParams, ty.args));
    }
    if (ty.kind === "Error" || ty.kind === "ErrorSet") {
      return this.programModules.get(ownerModule)?.iface.errors.get(ownerName)?.variants.get(variantName) ?? null;
    }
    return null;
  }

  /**
   * B7: Lifts a single `Error` or subset `ErrorSet` value into the function's target `ErrorSet` sort
   * by reconstructing every variant via `ite(is_srcCtor(errVal), dstCtor(fields...), ...)`.
   */
  private liftErrorToOutcomeErrorSort(errVal: SmtExpr, errExprTy: Ty): SmtExpr {
    const outcomeErrTy = (this.outcomeTy as Extract<Ty, { kind: "Adt" }>).args[1]!;
    if (this.smt.tyKey(errExprTy) === this.smt.tyKey(outcomeErrTy)) {
      return errVal;
    }
    if (
      outcomeErrTy.kind !== "ErrorSet" ||
      (errExprTy.kind !== "Error" && errExprTy.kind !== "ErrorSet")
    ) {
      return errVal;
    }

    const srcDt = this.smt.getDatatypeInfo(errExprTy);
    const dstDt = this.smt.getDatatypeInfo(outcomeErrTy);
    const srcErrors: readonly ErrorTy[] = errExprTy.kind === "Error" ? [errExprTy] : errExprTy.errors;

    const cases: { readonly test: SmtExpr; readonly lifted: SmtExpr }[] = [];
    for (const e of srcErrors) {
      const eDef = this.programModules.get(e.moduleName)?.iface.errors.get(e.name);
      if (eDef === undefined) continue;
      for (const [vName] of eDef.variants) {
        const srcKey = this.smt.variantCtorKey(errExprTy, e.moduleName, e.name, vName);
        const dstKey = this.smt.variantCtorKey(outcomeErrTy, e.moduleName, e.name, vName);
        const srcCtor = srcDt.ctors.get(srcKey);
        const dstCtor = dstDt.ctors.get(dstKey);
        if (srcCtor === undefined || dstCtor === undefined) continue;
        const lifted =
          srcCtor.fieldNames.length === 0
            ? smtSym(dstCtor.smtCtor)
            : smtApp(dstCtor.smtCtor, ...srcCtor.fieldNames.map((fn) => smtApp(fn, errVal)));
        cases.push({ test: smtIsCtor(srcCtor.smtCtor, errVal), lifted });
      }
    }

    if (cases.length === 0) return errVal;
    if (cases.length === 1) return cases[0]!.lifted;

    let acc = cases[cases.length - 1]!.lifted;
    for (let i = cases.length - 2; i >= 0; i--) {
      acc = smtIte(cases[i]!.test, cases[i]!.lifted, acc);
    }
    return acc;
  }
}

// ============================================================================
// `SpecMirrorsBody` Structural Anti-Tautology Lint (SPEC §4.5.3, M5)
// ============================================================================

function normalizePatternCanonical(pat: Pattern): string {
  switch (pat.kind) {
    case "WildcardPat":
      return "_";
    case "VarPat":
      return pat.name.name;
    case "TuplePat":
      return `(tup ${pat.elements.map(normalizePatternCanonical).join(" ")})`;
    case "RecordPat":
      return `(rec ${pat.fields.map((f) => `${f.name.name}:${normalizePatternCanonical(f.pattern)}`).join(" ")})`;
    default:
      return pat.kind;
  }
}

function normalizeExprCanonical(expr: Expr): string {
  switch (expr.kind) {
    case "ParenExpr":
      return normalizeExprCanonical(expr.inner);
    case "IntLitExpr":
      return `Int(${expr.digits})`;
    case "DecimalLitExpr":
      return `Dec(${expr.intPart}.${expr.fracPart})`;
    case "FloatLitExpr":
      return `Float(${expr.raw})`;
    case "BoolLitExpr":
      return `Bool(${expr.value})`;
    case "StringLitExpr":
    case "MultilineStringLitExpr":
      return `Str(${JSON.stringify(expr.value)})`;
    case "UnitExpr":
      return "Unit";
    case "VarExpr":
      return `Var(${expr.name})`;
    case "PathExpr":
      return `Path(${expr.path.segments.map((s) => s.name).join(".")})`;
    case "UnaryExpr":
      return `(${expr.op} ${normalizeExprCanonical(expr.operand)})`;
    case "BinaryExpr":
      return `(${expr.op} ${normalizeExprCanonical(expr.left)} ${normalizeExprCanonical(expr.right)})`;
    case "FieldExpr":
      return `(field ${normalizeExprCanonical(expr.target)} ${expr.field.name})`;
    case "TupleIndexExpr":
      return `(tidx ${normalizeExprCanonical(expr.target)} ${expr.index})`;
    case "IndexExpr":
      return `(idx ${normalizeExprCanonical(expr.target)} ${normalizeExprCanonical(expr.index)})`;
    case "TupleExpr":
      return `(tuple ${expr.elements.map(normalizeExprCanonical).join(" ")})`;
    case "ArrayExpr":
      return `(array ${expr.elements.map(normalizeExprCanonical).join(" ")})`;
    case "StructLitExpr": {
      const name = expr.path.segments.map((s) => s.name).join(".");
      const sp = expr.spread !== null ? ` ..${normalizeExprCanonical(expr.spread)}` : "";
      const fs = [...expr.fields]
        .sort((a, b) => (a.name.name < b.name.name ? -1 : a.name.name > b.name.name ? 1 : 0))
        .map((f) => `${f.name.name}:${normalizeExprCanonical(f.value)}`)
        .join(" ");
      // M5: fixed double `))` bug!
      return `(struct ${name}${sp}${fs.length > 0 ? " " + fs : ""})`;
    }
    case "CallExpr": {
      const callee = normalizeExprCanonical(expr.callee);
      const args = expr.args
        .map((a) =>
          a.kind === "PositionalArg"
            ? normalizeExprCanonical(a.value)
            : a.kind === "NamedArg"
              ? `${a.label.name}:${normalizeExprCanonical(a.value)}`
              : "inv",
        )
        .join(" ");
      return `(call ${callee} ${args})`;
    }
    case "IfExpr": {
      const c = normalizeExprCanonical(expr.condition);
      const t = normalizeExprCanonical(expr.thenBranch);
      const e = expr.elseBranch !== null ? normalizeExprCanonical(expr.elseBranch) : "Unit";
      return `(if ${c} ${t} ${e})`;
    }
    case "BlockExpr":
      if (expr.stmts.length === 0 && expr.tail !== null) {
        return normalizeExprCanonical(expr.tail);
      }
      return `(block ${expr.stmts
        .map((s) =>
          s.kind === "LetStmt"
            ? `(let ${normalizePatternCanonical(s.pattern)} ${normalizeExprCanonical(s.value)})`
            : normalizeExprCanonical(s.expr),
        )
        .join(" ")} ${expr.tail ? normalizeExprCanonical(expr.tail) : "Unit"})`;
    default:
      return expr.kind;
  }
}

/** Normalizes a function body (including `let` bindings & early-exit `if c { fail e }` chains) into canonical Outcome form (M5). */
function normalizeBodyAsOutcome(body: Expr): string {
  if (body.kind === "BlockExpr") {
    const buildFrom = (idx: number): string => {
      if (idx >= body.stmts.length) {
        if (body.tail === null) return "(call Path(Ok) Unit)";
        if (body.tail.kind === "FailExpr") {
          return `(call Path(Fail) ${normalizeExprCanonical(body.tail.error)})`;
        }
        return `(call Path(Ok) ${normalizeExprCanonical(body.tail)})`;
      }
      const stmt = body.stmts[idx]!;
      // M5: NEVER skip LetStmt (prevents false positive on shadowed `let x = x + 1; x`)!
      if (stmt.kind === "LetStmt") {
        return `(let ${normalizePatternCanonical(stmt.pattern)} ${normalizeExprCanonical(stmt.value)} ${buildFrom(idx + 1)})`;
      }
      if (
        stmt.kind === "ExprStmt" &&
        stmt.expr.kind === "IfExpr" &&
        stmt.expr.elseBranch === null &&
        stmt.expr.thenBranch.stmts.length === 0 &&
        stmt.expr.thenBranch.tail?.kind === "FailExpr"
      ) {
        const cond = normalizeExprCanonical(stmt.expr.condition);
        const failNode = `(call Path(Fail) ${normalizeExprCanonical(stmt.expr.thenBranch.tail.error)})`;
        return `(if ${cond} ${failNode} ${buildFrom(idx + 1)})`;
      }
      return `(seq ${normalizeExprCanonical(stmt.expr)} ${buildFrom(idx + 1)})`;
    };
    return buildFrom(0);
  }
  return `(call Path(Ok) ${normalizeExprCanonical(body)})`;
}

/** Checks whether any `ensures` clause structurally mirrors the function body (SPEC §4.5.3). */
export function checkSpecMirrorsBody(fnDecl: FnDecl): SpecMirrorsBodyReport {
  if (fnDecl.body === null || fnDecl.ensures.length === 0) {
    return {
      mirrorsBody: false,
      matchingEnsuresIndices: [],
      hasIndependentEnsures: false,
      message: "No ensures clauses to compare",
    };
  }
  const canonicalBody = normalizeBodyAsOutcome(fnDecl.body);
  const matching: number[] = [];

  for (let i = 0; i < fnDecl.ensures.length; i++) {
    const ens = fnDecl.ensures[i]!;
    let rhs: Expr | null = null;
    if (ens.kind === "BinaryExpr" && ens.op === "==") {
      if (ens.left.kind === "VarExpr" && ens.left.name === "outcome") rhs = ens.right;
      else if (ens.right.kind === "VarExpr" && ens.right.name === "outcome") rhs = ens.left;
    }
    if (rhs !== null) {
      const canonicalSpec = normalizeExprCanonical(rhs);
      if (canonicalSpec === canonicalBody) {
        matching.push(i);
      }
    }
  }

  const mirrorsBody = matching.length > 0;
  const hasIndependentEnsures = fnDecl.ensures.length > matching.length;
  const message = !mirrorsBody
    ? "No ensures clause mirrors the body"
    : hasIndependentEnsures
      ? `ensures clause(s) [${matching.map((i) => i + 1).join(", ")}] structurally mirror the body (accompanied by independent law(s))`
      : `WARNING: ensures clause(s) [${matching.map((i) => i + 1).join(", ")}] structurally mirror the body with no independent laws`;

  return { mirrorsBody, matchingEnsuresIndices: matching, hasIndependentEnsures, message };
}

function classifyDeterminacyDifferences(
  model: ReadonlyMap<string, string> | null,
): string[] {
  if (model === null) return ["outcome_1 != outcome_2"];
  const o1 = model.get("outcome_1") ?? "";
  const o2 = model.get("outcome_2") ?? "";
  if (!o1 || !o2) return ["outcome_1 != outcome_2"];

  const diffs: string[] = [];
  const o1IsOk = o1.includes("_Ok");
  const o2IsOk = o2.includes("_Ok");
  if (o1IsOk !== o2IsOk) {
    diffs.push("Ok/Fail discriminant under-determined");
  } else if (o1IsOk && o2IsOk) {
    diffs.push(`Ok payload under-determined (outcome_1=${o1}, outcome_2=${o2})`);
  } else {
    diffs.push(`Fail outcome under-determined (outcome_1=${o1}, outcome_2=${o2})`);
  }
  return diffs;
}

// ============================================================================
// Public Verification Entrypoints
// ============================================================================

function toVcCheckResult(vc: GeneratedVc, res: Z3QueryResult): VcCheckResult {
  const passed = vc.expectSat ? res.status === "sat" : res.status === "unsat";
  return {
    id: vc.id,
    kind: vc.kind,
    description: vc.description,
    passed,
    z3Status: res.status,
    durationMs: res.durationMs,
    model: res.model,
    rawModel: res.rawModel,
    errorMessage: res.errorMessage,
  };
}

/** Verifies a single function in a `CheckedModule` using Z3 (fresh `(reset)` per VC). */
export async function verifyFunction(
  checkedMod: CheckedModule,
  fnName: string,
  options: VerifyOptions = {},
  extraModules: ReadonlyMap<string, CheckedModule> = new Map(),
  sharedSession?: Z3Session | undefined,
): Promise<FnVerificationReport> {
  const t0 = performance.now();
  const programModules = new Map<string, CheckedModule>(extraModules);
  programModules.set(checkedMod.iface.moduleName, checkedMod);

  const fnDecl = checkedMod.module.decls.find(
    (d): d is FnDecl => d.kind === "FnDecl" && d.name.name === fnName,
  );
  if (fnDecl === undefined) {
    throw new Error(`Module '${checkedMod.iface.moduleName}' has no function '${fnName}'`);
  }
  const fnSig = checkedMod.fnSigs.get(fnDecl)!;
  const isCompleteAnnotated = fnDecl.attrs.some((a) => a.name.name === "complete");
  const rlimit = options.rlimit ?? 1_000_000;
  const checkDet = options.checkDeterminacy ?? true;

  const gen = new FnVcGenerator(programModules, checkedMod, fnDecl, fnSig);
  const bundle = gen.generate(rlimit, checkDet);
  const specMirrorsBody = checkSpecMirrorsBody(fnDecl);

  const ownSession = sharedSession === undefined;
  const session = sharedSession ?? new Z3Session({ ...options, defaultRlimit: rlimit });

  try {
    const runOne = async (vc: GeneratedVc, wantModelOnSat: boolean): Promise<VcCheckResult> => {
      const q: Z3Query = { id: vc.id, smtBody: vc.smtBody, wantModel: wantModelOnSat };
      const r = await session.check(q);
      return toVcCheckResult(vc, r);
    };

    const vacuity = await runOne(bundle.vacuityVc, false);
    const okReachable = await runOne(bundle.okReachableVc, false);

    const vcResults: VcCheckResult[] = [];
    for (const vc of bundle.vcs) {
      vcResults.push(await runOne(vc, true));
    }

    let determinacy: DeterminacyReport;
    let detZ3Status: Z3SatStatus | null = null;
    if (bundle.determinacyVc === null) {
      determinacy = {
        status: "Skipped",
        durationMs: 0,
        differences: [],
        model: null,
        rawModel: null,
      };
    } else {
      const detRes = await runOne(bundle.determinacyVc, true);
      detZ3Status = detRes.z3Status;
      if (detRes.z3Status === "unsat") {
        determinacy = {
          status: "Complete",
          durationMs: detRes.durationMs,
          differences: [],
          model: null,
          rawModel: null,
        };
      } else if (detRes.z3Status === "sat") {
        determinacy = {
          status: "Underdetermined",
          durationMs: detRes.durationMs,
          differences: classifyDeterminacyDifferences(detRes.model),
          model: detRes.model,
          rawModel: detRes.rawModel,
        };
      } else {
        determinacy = {
          status: "Unknown",
          durationMs: detRes.durationMs,
          differences: [detRes.errorMessage ?? "solver returned unknown"],
          model: null,
          rawModel: null,
        };
      }
    }

    // B1: propagate ALL solver errors (including okReachable & determinacy) and map vacuity unknown -> Unknown!
    let status: FnVerificationStatus = "Proved";
    if (
      vacuity.z3Status === "error" ||
      okReachable.z3Status === "error" ||
      detZ3Status === "error" ||
      vcResults.some((v) => v.z3Status === "error")
    ) {
      status = "Error";
    } else if (vacuity.z3Status === "unknown") {
      status = "Unknown";
    } else if (!vacuity.passed) {
      status = "Vacuous";
    } else if (vcResults.some((v) => v.z3Status === "sat")) {
      status = "Refuted";
    } else if (
      vcResults.some((v) => v.z3Status === "unknown") ||
      okReachable.z3Status === "unknown"
    ) {
      status = "Unknown";
    } else if (isCompleteAnnotated && determinacy.status !== "Complete") {
      status = determinacy.status === "Underdetermined" ? "Underdetermined" : "Unknown";
    }

    return {
      moduleName: checkedMod.iface.moduleName,
      fnName,
      isCompleteAnnotated,
      status,
      totalDurationMs: performance.now() - t0,
      vcs: vcResults,
      vacuity,
      okReachable,
      determinacy,
      specMirrorsBody,
    };
  } finally {
    if (ownSession) {
      await session.close();
    }
  }
}

/** Verifies all executable functions in a `CheckedModule` using ONE shared Z3 session (fresh `(reset)` per VC). */
export async function verifyModule(
  checkedMod: CheckedModule,
  options: VerifyOptions = {},
  extraModules: ReadonlyMap<string, CheckedModule> = new Map(),
  sharedSession?: Z3Session | undefined,
): Promise<ModuleVerificationReport> {
  const t0 = performance.now();
  const rlimit = options.rlimit ?? 1_000_000;
  const ownSession = sharedSession === undefined;
  const session = sharedSession ?? new Z3Session({ ...options, defaultRlimit: rlimit });
  try {
    const functions: FnVerificationReport[] = [];
    for (const decl of checkedMod.module.decls) {
      if (decl.kind === "FnDecl" && decl.body !== null) {
        functions.push(await verifyFunction(checkedMod, decl.name.name, options, extraModules, session));
      }
    }
    return {
      moduleName: checkedMod.iface.moduleName,
      functions,
      allProved: functions.every((f) => f.status === "Proved"),
      totalDurationMs: performance.now() - t0,
    };
  } finally {
    if (ownSession) {
      await session.close();
    }
  }
}

/** Verifies all modules in a `CheckedProgram` using ONE shared Z3 session (P2). */
export async function verifyProgram(
  program: CheckedProgram,
  options: VerifyOptions = {},
): Promise<Map<string, ModuleVerificationReport>> {
  const reports = new Map<string, ModuleVerificationReport>();
  const rlimit = options.rlimit ?? 1_000_000;
  const session = new Z3Session({ ...options, defaultRlimit: rlimit });
  try {
    for (const modName of program.order) {
      const mod = program.modules.get(modName)!;
      reports.set(modName, await verifyModule(mod, options, program.modules, session));
    }
    return reports;
  } finally {
    await session.close();
  }
}
