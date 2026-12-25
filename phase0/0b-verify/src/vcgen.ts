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
  type TypeExpr,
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
  smtForall,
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
  | "Termination"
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
  /** Qualified names of unverified/non-Proved callees this function transitively depends on (B10). */
  readonly unverifiedDeps?: readonly string[] | undefined;
  /** A5: Span-free canonical SHA-256 hashes binding this report to the exact verified source. */
  readonly sourceBodyHash?: string | undefined;
  readonly sourceContractsHash?: string | undefined;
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
  | { readonly kind: "ArrayElem" }
  | { readonly kind: "TypeArg"; readonly index: number };

/** Parses `NarrowingObligation.path` / `OpaqueObligation.path` (e.g. `.0`, `.x[].1`, `<0>.0`, `<0>[]`). */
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
    if (path[i] === "<") {
      const close = path.indexOf(">", i + 1);
      if (close !== -1) {
        const seg = path.slice(i + 1, close);
        if (/^\d+$/.test(seg)) {
          steps.push({ kind: "TypeArg", index: Number(seg) });
        }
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
  private readonly sortNameByTyKey = new Map<string, string>();
  private readonly tyKeyCache = new WeakMap<Ty, string>();
  private readonly semanticTyKeyCache = new WeakMap<Ty, string>();
  private readonly sortCache = new WeakMap<Ty, SmtSort>();
  private readonly wfPredicates = new Map<string, string | null>();
  private readonly wfInProgress = new Set<string>();
  private wfInternSeq = 0;
  private sortInternSeq = 0;
  private readonly stringLiterals = new Map<string, string>();
  private readonly pureFnDecls = new Map<string, string>();
  private readonly prefixSumFns = new Map<string, string>();
  private readonly constSorts = new Map<string, SmtSort>();
  private readonly textIsEmptyArgs = new Map<string, SmtExpr>();
  private readonly textUtf16LenArgs = new Map<string, SmtExpr>();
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
    // V5: Intern qualified module::fn identity to collision-free numeric symbol (A.B.h !== A_B.h).
    const key = `${moduleName}::${fnName}`;
    let smtName = this.pureFnDecls.get(key);
    if (smtName === undefined) {
      smtName = `uf_fn_${this.pureFnDecls.size}`;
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

  getWfPredicate(tyKey: string): string | null | undefined {
    return this.wfPredicates.get(tyKey);
  }

  setWfPredicate(tyKey: string, fnName: string | null): void {
    this.wfPredicates.set(tyKey, fnName);
  }

  isWfInProgress(tyKey: string): boolean {
    return this.wfInProgress.has(tyKey);
  }

  enterWf(tyKey: string): void {
    this.wfInProgress.add(tyKey);
  }

  exitWf(tyKey: string): void {
    this.wfInProgress.delete(tyKey);
  }

  recordTextIsEmptyArg(arg: SmtExpr): boolean {
    const k = serializeExpr(arg);
    this.textIsEmptyArgs.set(k, arg);
    return this.textUtf16LenArgs.has(k);
  }

  recordTextUtf16LenArg(arg: SmtExpr): boolean {
    const k = serializeExpr(arg);
    this.textUtf16LenArgs.set(k, arg);
    return this.textIsEmptyArgs.has(k);
  }

  freshWfName(): string {
    return `wf_${this.wfInternSeq++}`;
  }

  /**
   * R1: Full canonical semantic `Ty` key preserving nominal domain/opaque identities,
   * bounds, and decimal scales (NEVER collapsed to erased SMT sorts!).
   */
  semanticTyKey(ty: Ty): string {
    return computeSemanticTyKey(ty, this.semanticTyKeyCache);
  }

  private getInternedSortName(prefix: string, tyKeyStr: string): string {
    const existing = this.sortNameByTyKey.get(tyKeyStr);
    if (existing !== undefined) return existing;
    const name = `DT_${prefix}_${this.sortInternSeq++}`;
    this.sortNameByTyKey.set(tyKeyStr, name);
    return name;
  }

  tyKey(ty: Ty): string {
    const cached = this.tyKeyCache.get(ty);
    if (cached !== undefined) return cached;
    let res: string;
    switch (ty.kind) {
      case "Int":
      case "Int32":
      case "BigInt":
      case "Decimal53":
      case "DecimalBig":
      case "Domain":
        res = "Int";
        break;
      case "WrapInt32":
        res = "BV32";
        break;
      case "Bool":
        res = "Bool";
        break;
      case "Text":
        res = "Text";
        break;
      case "Unit":
        res = "Unit";
        break;
      case "Never":
        res = "Never";
        break;
      case "RoundingMode":
        res = "RoundingMode";
        break;
      case "Opaque": {
        const base = this.resolveOpaqueBase(ty);
        if (base !== null) {
          res = this.tyKey(base);
          break;
        }
        const baseName = `Opaque_${smtSafeId(ty.moduleName)}_${smtSafeId(ty.name)}`;
        res = ty.args.length === 0 ? baseName : `${baseName}(${ty.args.map((a) => this.tyKey(a)).join(",")})`;
        break;
      }
      case "Struct": {
        const base = `Struct_${smtSafeId(ty.moduleName)}_${smtSafeId(ty.name)}`;
        res = ty.args.length === 0 ? base : `${base}(${ty.args.map((a) => this.tyKey(a)).join(",")})`;
        break;
      }
      case "Adt": {
        const base = `Adt_${smtSafeId(ty.moduleName)}_${smtSafeId(ty.name)}`;
        res = ty.args.length === 0 ? base : `${base}(${ty.args.map((a) => this.tyKey(a)).join(",")})`;
        break;
      }
      case "Error":
        res = `Err_${smtSafeId(ty.moduleName)}_${smtSafeId(ty.name)}`;
        break;
      case "ErrorSet":
        res = `ErrSet_${ty.errors.map((e) => `${smtSafeId(e.moduleName)}_${smtSafeId(e.name)}`).join("__")}`;
        break;
      case "Tuple":
        res = `Tuple${ty.elements.length}(${ty.elements.map((e) => this.tyKey(e)).join(",")})`;
        break;
      case "Array":
        res = `Arr(${this.tyKey(ty.element)})`;
        break;
      case "Record": {
        const keys = [...ty.fields.keys()].sort();
        res = `Rec{${keys.map((k) => `${k}:${this.tyKey(ty.fields.get(k)!)}`).join(",")}}`;
        break;
      }
      default:
        res = `Sort_${smtSafeId(ty.kind)}`;
        break;
    }
    this.tyKeyCache.set(ty, res);
    return res;
  }

  ensureSort(ty: Ty): SmtSort {
    const cached = this.sortCache.get(ty);
    if (cached !== undefined) return cached;
    const res = this.ensureSortUncached(ty);
    this.sortCache.set(ty, res);
    return res;
  }

  private ensureSortUncached(ty: Ty): SmtSort {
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
        const sName = `Taut_${this.getInternedSortName("Opq", this.tyKey(ty))}`;
        this.addDecl({ kind: "DeclareSort", name: sName, arity: 0 });
        return smtSort(sName);
      }
      case "RoundingMode": {
        this.sortNameByTyKey.set("RoundingMode", "DT_RoundingMode");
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
        const sortName = this.getInternedSortName("Tup", this.tyKey(ty));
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
        const sortName = this.getInternedSortName("Rec", this.tyKey(ty));
        const sortedKeys = [...ty.fields.keys()].sort();
        const fieldSorts = sortedKeys.map((k) => this.ensureSort(ty.fields.get(k)!));
        this.ensureDatatype(
          sortName,
          () => [
            {
              name: `C_${sortName}`,
              fields: sortedKeys.map((_k, i) => ({
                name: `F_${sortName}_${i}`,
                sort: fieldSorts[i]!,
              })),
            },
          ],
          ["Record"],
        );
        return smtSort(sortName);
      }
      case "Struct": {
        const sortName = this.getInternedSortName("St", this.tyKey(ty));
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
              fields: def.fieldOrder.map((_fn, i) => ({
                name: `F_${sortName}_${i}`,
                sort: fieldSorts[i]!,
              })),
            },
          ],
          [ty.name],
        );
        return smtSort(sortName);
      }
      case "Adt": {
        const sortName = this.getInternedSortName("Adt", this.tyKey(ty));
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
        const sortName = this.getInternedSortName("Err", this.tyKey(ty));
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
        const sortName = this.getInternedSortName("ErrSet", this.tyKey(ty));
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
    const key = this.tyKey(ty);
    const sortName = this.sortNameByTyKey.get(key);
    if (sortName === undefined) {
      throw new Error(`Internal VCGen error: missing sort name for ${key}`);
    }
    const info = this.datatypes.get(sortName);
    if (info === undefined) {
      throw new Error(`Internal VCGen error: missing DatatypeInfo for ${sortName}`);
    }
    return info;
  }

  ensureArrayInfo(elemTy: Ty): ArrayTypeInfo {
    const elemSort = this.ensureSort(elemTy);
    const sortName = this.getInternedSortName("Arr", `Arr(${this.tyKey(elemTy)})`);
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
  /** B1/B4: Temporal assumption scope at VC emission time. */
  readonly mode: "req" | "body";
  /** Temporal epoch (only non-definitional assumptions bump this). */
  readonly epoch: number;
  /** Exact assumption slice length at emission time for `req` mode (or exact snapshot for `body`). */
  readonly assumptionsEnd: number;
}

interface FailBranch {
  readonly guard: readonly SmtExpr[];
  readonly errVal: SmtExpr;
  readonly errTy: Ty;
}

interface OutcomeStep {
  /** Symbolic value of the expression if it completes normally (or null if always fails/unreachable). */
  readonly normalVal: SmtExpr | null;
  /** Path guards under which control reaches normalVal. */
  readonly normalGuard: readonly SmtExpr[];
  /** Early-exit Fail branches encountered during evaluation: `(guard, errVal, errTy)`. */
  readonly failBranches: readonly FailBranch[];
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
  /** B4: Pure specification assumptions gathered sequentially while lowering `requires` clauses. */
  private readonly reqAssumptions: SmtExpr[] = [];
  /** SSA let-definitions, modular call assumptions, and ground Array element axioms. */
  private readonly extraAssumptions: SmtExpr[] = [];
  /** B1: Monotonic temporal epoch incremented whenever a non-definitional assumption is appended. */
  private extraEpoch = 0;
  private reqEpoch = 0;
  private activeVcMode: "req" | "body" = "body";
  private activeAxiomSink: SmtExpr[] | null = null;
  /** Pure definitional SSA bindings (`bindSsa`, `ng_*`, `clet_*`) that never widen logical strength. */
  private readonly definitionalExtraDecls: SmtExpr[] = [];
  /** Perf #3: Append-only list of non-definitional `extraAssumptions` and O(1) epoch prefix lengths. */
  private readonly nonDefExtraAssumptions: SmtExpr[] = [];
  private readonly nonDefLenByEpoch = new Map<number, number>();
  /** R4: Deduplicates identical `(lambda, arr, count, pathCond)` prefix-sum ContractWD checks. */
  private readonly checkedPrefixSumWds = new Set<string>();
  /** P1b: Per-sink dedup for `Text.is_empty(x) <=> Text.utf16_len(x) == 0` ground links. */
  private readonly textEmptyLenLinkedBySink = new WeakMap<SmtExpr[], Set<string>>();
  /** B2: Symbols known to hold fully well-formed values (params, callee returns, fold results, safe SSAs). */
  private readonly knownWfSyms = new Set<string>();
  /** Exact declared types of `knownWfSyms` so `emitContractTargetWdVcs` never skips narrowing `Int -> Score`! */
  private readonly knownWfSymTys = new Map<string, Ty>();
  /** Memoization for `tyContainsArray` on DAGs. */
  private readonly containsArrayCache = new Map<string, boolean>();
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
        readonly countExpr: SmtExpr;
        readonly usePathCond: readonly SmtExpr[];
        readonly lambda: LambdaExpr;
        readonly activeMod: CheckedModule;
        readonly freeVarNames: readonly string[];
        readonly freeVarExprs: readonly SmtExpr[];
      }[]
    | null = null;
  private vcSeq = 0;
  /** Optional batch grouping key metadata per generated VC (Perf P1 epoch batching). */
  readonly vcBatchKeys = new Map<string, string>();
  readonly vcMetaById = new Map<
    string,
    { readonly prefix: string; readonly extraAssertions: readonly SmtExpr[] }
  >();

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

  private pushNonDefAssumption(expr: SmtExpr, sink: SmtExpr[] | null = this.activeAxiomSink): void {
    if (sink === null) return;
    sink.push(expr);
    if (sink === this.extraAssumptions) {
      this.nonDefExtraAssumptions.push(expr);
      this.extraEpoch += 1;
    } else if (sink === this.reqAssumptions) {
      this.reqEpoch += 1;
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
    const isReq = this.activeVcMode === "req";
    const epoch = isReq ? this.reqEpoch : this.extraEpoch;
    const assumptionsEnd = isReq ? this.reqAssumptions.length : this.extraAssumptions.length;
    if (!isReq && !this.nonDefLenByEpoch.has(epoch)) {
      this.nonDefLenByEpoch.set(epoch, this.nonDefExtraAssumptions.length);
    }
    this.pendingVcs.push({
      id: `${this.fnDecl.name.name}::${kind}#${this.vcSeq}`,
      kind,
      description,
      pathCond: [...pathCond],
      obligation,
      span,
      mode: this.activeVcMode,
      epoch,
      assumptionsEnd,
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
    const binding = pathCond.length === 0 ? eq : smtImplies(smtAnd(pathCond), eq);
    if (this.activeAxiomSink === this.reqAssumptions) {
      this.reqAssumptions.push(binding);
    } else {
      this.extraAssumptions.push(binding);
      this.definitionalExtraDecls.push(binding);
    }
    if (this.isKnownWfValue(val)) {
      this.knownWfSyms.add(name);
    }
    return sym;
  }

  /** Perf P1: shares merged normal-path disjunctions as SSA `Bool` constants (prevents 2^N blowup on chained matches). */
  private mergeGuards(
    baseCond: readonly SmtExpr[],
    branchGuards: readonly (readonly SmtExpr[])[],
  ): readonly SmtExpr[] {
    if (branchGuards.length === 0) return baseCond;
    if (branchGuards.length === 1) return branchGuards[0]!;

    const extras: SmtExpr[] = [];
    for (let i = 0; i < branchGuards.length; i++) {
      const g = branchGuards[i]!;
      let prefixMatch = g.length >= baseCond.length;
      if (prefixMatch) {
        for (let j = 0; j < baseCond.length; j++) {
          if (g[j] !== baseCond[j]) {
            prefixMatch = false;
            break;
          }
        }
      }
      const slice = prefixMatch ? g.slice(baseCond.length) : g;
      if (slice.length === 0) return baseCond;
      const conj = smtAnd(slice);
      if (conj.kind === "Bool" && conj.value) return baseCond;
      if (conj.kind === "Bool" && !conj.value) continue;
      extras.push(conj);
    }

    if (extras.length === 0) return [...baseCond, SMT_FALSE];
    if (extras.length === 1) return [...baseCond, extras[0]!];

    // Exact complement fast-path: `c || !c` -> `true` (common simple `if c { ... } else { ... }`).
    if (extras.length === 2) {
      const a = extras[0]!;
      const b = extras[1]!;
      if (b.kind === "App" && b.op === "not" && b.args.length === 1 && serializeExpr(b.args[0]!) === serializeExpr(a)) {
        return baseCond;
      }
      if (a.kind === "App" && a.op === "not" && a.args.length === 1 && serializeExpr(a.args[0]!) === serializeExpr(b)) {
        return baseCond;
      }
    }

    const disj = smtOr(extras);
    if (disj.kind === "Bool") {
      return disj.value ? baseCond : [...baseCond, SMT_FALSE];
    }
    const name = this.smt.freshName("ng");
    this.smt.addDecl({ kind: "DeclareConst", name, sort: SMT_BOOL });
    const sym = smtSym(name);
    const binding = smtEq(sym, disj);
    this.extraAssumptions.push(binding);
    this.definitionalExtraDecls.push(binding);
    return [...baseCond, sym];
  }

  /** B2: True iff `expr` is proven to contain well-formed elements (params, callee returns, fold results). */
  private isKnownWfValue(expr: SmtExpr): boolean {
    if (expr.kind === "Sym") {
      return this.knownWfSyms.has(expr.name);
    }
    if (expr.kind === "App") {
      // Datatype field projection `F_<sort>_<i>(arg)` preserves well-formedness!
      if (expr.op.startsWith("F_") && expr.args.length === 1) {
        return this.isKnownWfValue(expr.args[0]!);
      }
      // `ite(c, a, b)` is well-formed iff BOTH branches are well-formed.
      if (expr.op === "ite" && expr.args.length === 3) {
        return this.isKnownWfValue(expr.args[1]!) && this.isKnownWfValue(expr.args[2]!);
      }
    }
    return false;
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

    // V3: Verify `spec fn` (`isContractOnly`) under unbounded mathematical input semantics!
    const isSpecFn = this.fnSig.isContractOnly;
    for (let i = 0; i < this.fnSig.params.length; i++) {
      const p = this.fnSig.params[i]!;
      const pSym = `p_${smtSafeId(p.name)}`;
      const pSort = this.smt.ensureSort(p.type);
      this.smt.addDecl({ kind: "DeclareConst", name: pSym, sort: pSort });
      const pExpr = smtSym(pSym);
      this.knownWfSyms.add(pSym);
      this.knownWfSymTys.set(pSym, p.type);
      paramEnv.set(p.name, pExpr);
      paramSmtNames.push(pSym);
      this.collectValueAssumptions(pExpr, p.type, inputAssumptions, new Set(), isSpecFn);
    }

    // P1a: Check that every Domain/Struct/Opaque invariant reachable from input parameters is well-defined!
    this.activeVcMode = "req";
    const checkedInvTypes = new Set<string>();
    const visitedInvWalk = new Set<string>();
    for (let i = 0; i < this.fnSig.params.length; i++) {
      this.emitInputTypeInvariantWds(this.fnSig.params[i]!.type, checkedInvTypes, visitedInvWalk);
    }

    // B4: Lower `requires` clauses sequentially — each `ContractWD` sees ONLY preceding conjuncts/clauses!
    const reqPath: SmtExpr[] = [];
    this.activeVcMode = "req";
    this.activeAxiomSink = this.reqAssumptions;
    for (let i = 0; i < this.fnDecl.requires.length; i++) {
      const reqExpr = this.fnDecl.requires[i]!;
      const smtReq = this.lowerContractExpr(reqExpr, paramEnv, reqPath);
      this.reqAssumptions.push(smtReq);
      this.reqEpoch += 1;
      reqPath.push(smtReq);
    }

    // 2. Symbolically execute function body -> bind `bodyOutcome` to SSA `__outcome` (Perf P1!)
    this.activeVcMode = "body";
    this.activeAxiomSink = this.extraAssumptions;
    if (this.fnDecl.body === null) {
      throw new Error(`Function '${this.fnDecl.name.name}' has no body to verify`);
    }
    let bodyOutcomeExpr: SmtExpr;
    if (isSpecFn && this.fnSig.fails.length === 0) {
      const specVal = this.lowerContractExpr(this.fnDecl.body, paramEnv, []);
      // V3-a: Always check nominal return bounds & invariants on `spec fn` body (skip base rep bounds)!
      this.emitContractTargetWdVcs(
        specVal,
        this.fnSig.returnType,
        [],
        this.fnDecl.body.span,
        `spec fn '${this.fnDecl.name.name}' return`,
        true,
      );
      const okCtor = outcomeDt.ctors.get("Ok")!.smtCtor;
      bodyOutcomeExpr = smtApp(okCtor, specVal);
    } else {
      const step = this.lowerExecExpr(this.fnDecl.body, paramEnv, []);
      bodyOutcomeExpr = this.assembleOutcome(step, this.fnSig.returnType);
    }

    // Bind `__outcome` ONCE via DeclareConst + equality so `ensures` & `okReachable` share it in O(1)!
    this.smt.addDecl({ kind: "DeclareConst", name: "__outcome", sort: outcomeSort });
    const outcomeSym = smtSym("__outcome");
    const outcomeDef = smtEq(outcomeSym, bodyOutcomeExpr);
    this.extraAssumptions.push(outcomeDef);
    this.definitionalExtraDecls.push(outcomeDef);

    // 3. Lower `ensures` clauses against `__outcome` (collecting path-sensitive ContractWD VCs!)
    const ensuresBodyEnv = new Map(paramEnv);
    ensuresBodyEnv.set("outcome", outcomeSym);

    const ensuresExprsOnBody: SmtExpr[] = [];
    for (let i = 0; i < this.fnDecl.ensures.length; i++) {
      const ens = this.fnDecl.ensures[i]!;
      const ensSmt = this.lowerContractExpr(ens, ensuresBodyEnv, []);
      ensuresExprsOnBody.push(ensSmt);
    }

    // 4. Lower pure spec-only Determinacy (B3: keep `detDecls` separate so `vacuity` & body VCs never include det Skolems!)
    const declCountBeforeDet = this.smt.getDecls().length;
    let detExtraDecls: SmtDecl[] = [];
    let detExtraAssertions: SmtExpr[] = [];
    const hasDet = checkDeterminacy && this.fnDecl.ensures.length > 0;
    if (hasDet) {
      const o1 = smtSym("outcome_1");
      const o2 = smtSym("outcome_2");
      detExtraDecls = [
        { kind: "DeclareConst", name: "outcome_1", sort: outcomeSort },
        { kind: "DeclareConst", name: "outcome_2", sort: outcomeSort },
      ];
      detExtraAssertions = [];

      this.collectOutcomeAssumptionsFor(o1, this.outcomeTy, this.fnSig, detExtraAssertions, isSpecFn);
      this.collectOutcomeAssumptionsFor(o2, this.outcomeTy, this.fnSig, detExtraAssertions, isSpecFn);

      const env1 = new Map(paramEnv);
      env1.set("outcome", o1);
      const env2 = new Map(paramEnv);
      env2.set("outcome", o2);

      for (const ens of this.fnDecl.ensures) {
        detExtraAssertions.push(this.lowerContractExprPure(ens, env1, undefined, detExtraAssertions));
        detExtraAssertions.push(this.lowerContractExprPure(ens, env2, undefined, detExtraAssertions));
      }

      // M2/M5: quantifier-free structural inequality with element invariants on witness index `det_k`!
      const neqExpr = this.smtValuesNotEqual(o1, o2, this.outcomeTy, detExtraDecls);
      detExtraAssertions.push(neqExpr);

      const addedDecls = this.smt.getDecls().slice(declCountBeforeDet);
      detExtraDecls = [...addedDecls, ...detExtraDecls];
    }

    // String literal distinctness & ground facts
    const strFacts = this.smt.getStringLiteralAssertions();
    // B3: Vacuity & Determinacy contain ONLY pure input + `requires` assumptions — ZERO body assumptions!
    const vacuityAssumptions = [...strFacts, ...inputAssumptions, ...this.reqAssumptions];
    const bodyBaseAssumptions = [...vacuityAssumptions, ...this.extraAssumptions];
    const decls = this.smt.getDecls().slice(0, declCountBeforeDet);

    // Perf P1: cache pre-serialized prefixes per `(mode, epoch)` (definitional SSA bindings share epoch!)
    const sharedPrefix = serializeScriptBody(decls, bodyBaseAssumptions, { omitOptions: true });
    const reqPrefixCache = new Map<number, string>();
    const bodyEpochPrefixCache = new Map<number, string>();
    const getReqPrefix = (end: number): string => {
      let p = reqPrefixCache.get(end);
      if (p === undefined) {
        const assumptions = [...strFacts, ...inputAssumptions, ...this.reqAssumptions.slice(0, end)];
        p = serializeScriptBody(decls, assumptions, { omitOptions: true });
        reqPrefixCache.set(end, p);
      }
      return p;
    };
    const getBodyEpochPrefix = (epoch: number): string => {
      let p = bodyEpochPrefixCache.get(epoch);
      if (p === undefined) {
        if (epoch === this.extraEpoch) {
          p = sharedPrefix;
        } else {
          // Only non-def assumptions from epochs <= `epoch` PLUS all pure definitional bindings (conservative extension!)
          const nonDefLen = this.nonDefLenByEpoch.get(epoch) ?? this.nonDefExtraAssumptions.length;
          const nonDefSnap = this.nonDefExtraAssumptions.slice(0, nonDefLen);
          const seen = new Set<SmtExpr>(nonDefSnap);
          const merged = [...vacuityAssumptions, ...nonDefSnap];
          for (let i = 0; i < this.definitionalExtraDecls.length; i++) {
            const d = this.definitionalExtraDecls[i]!;
            if (!seen.has(d)) merged.push(d);
          }
          p = serializeScriptBody(decls, merged, { omitOptions: true });
        }
        bodyEpochPrefixCache.set(epoch, p);
      }
      return p;
    };

    // 5. Serialize safety / WD VCs + postcondition VCs using temporal epoch prefixes!
    const generatedVcs: GeneratedVc[] = [];

    for (const vc of this.pendingVcs) {
      const prefix = vc.mode === "req" ? getReqPrefix(vc.assumptionsEnd) : getBodyEpochPrefix(vc.epoch);
      const batchKey = vc.mode === "req" ? `req:${vc.assumptionsEnd}` : `body:${vc.epoch}`;
      const extraAssertions = [...vc.pathCond, smtNot(vc.obligation)];
      generatedVcs.push({
        id: vc.id,
        kind: vc.kind,
        description: vc.description,
        expectSat: false,
        smtBody: appendToSerializedPrefix(prefix, [], extraAssertions),
        span: vc.span,
      });
      this.vcBatchKeys.set(vc.id, batchKey);
      this.vcMetaById.set(vc.id, { prefix, extraAssertions });
    }

    for (let i = 0; i < ensuresExprsOnBody.length; i++) {
      const id = `${this.fnDecl.name.name}::Postcondition#${i + 1}`;
      const extraAssertions = [smtNot(ensuresExprsOnBody[i]!)];
      generatedVcs.push({
        id,
        kind: "Postcondition",
        description: `ensures clause #${i + 1} holds for all valid inputs`,
        expectSat: false,
        smtBody: appendToSerializedPrefix(sharedPrefix, [], extraAssertions),
        span: this.fnDecl.ensures[i]!.span,
      });
      this.vcBatchKeys.set(id, `body:${this.extraEpoch}`);
      this.vcMetaById.set(id, { prefix: sharedPrefix, extraAssertions });
    }

    // 6. Vacuity check: pure `vacuityAssumptions` (NO body assumptions!) must be SAT
    const vacuityPrefix = serializeScriptBody(decls, vacuityAssumptions, { omitOptions: true });
    const vacuityVc: GeneratedVc = {
      id: `${this.fnDecl.name.name}::Vacuity`,
      kind: "Vacuity",
      description: "requires and input invariants are satisfiable (non-vacuous)",
      expectSat: true,
      smtBody: vacuityPrefix,
      span: this.fnDecl.span,
    };

    // 7. Ok reachability check: `bodyBaseAssumptions ∧ is-Ok(__outcome)` is SAT
    const okCtor = outcomeDt.ctors.get("Ok")!.smtCtor;
    const okReachableVc: GeneratedVc = {
      id: `${this.fnDecl.name.name}::OkReachable`,
      kind: "OkReachable",
      description: "Ok outcome branch is reachable",
      expectSat: true,
      smtBody: appendToSerializedPrefix(sharedPrefix, [], [smtIsCtor(okCtor, outcomeSym)]),
      span: this.fnDecl.span,
    };

    // 8. Full-Outcome Determinacy check (B3: pure spec-only `vacuityPrefix`, ZERO body assumptions!)
    const determinacyVc: GeneratedVc | null = hasDet
      ? {
          id: `${this.fnDecl.name.name}::Determinacy`,
          kind: "Determinacy",
          description: "Full-outcome determinacy: ensures uniquely determines outcome (tag + all fields)",
          expectSat: false,
          smtBody: appendToSerializedPrefix(vacuityPrefix, detExtraDecls, detExtraAssertions),
          span: this.fnDecl.span,
        }
      : null;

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
    const cached = this.containsArrayCache.get(key);
    if (cached !== undefined) return cached;
    if (visited.has(key)) return false;
    visited.add(key);
    let result = false;
    switch (ty.kind) {
      case "Tuple":
        result = ty.elements.some((e) => this.tyContainsArray(e, visited));
        break;
      case "Record":
        for (const v of ty.fields.values()) {
          if (this.tyContainsArray(v, visited)) {
            result = true;
            break;
          }
        }
        break;
      case "Struct": {
        const def = this.programModules.get(ty.moduleName)?.iface.structs.get(ty.name);
        if (def !== undefined) {
          const subst = makeTypeSubst(def.typeParams, ty.args);
          for (const fTy of def.fields.values()) {
            if (this.tyContainsArray(substituteTy(fTy, subst), visited)) {
              result = true;
              break;
            }
          }
        }
        break;
      }
      case "Opaque": {
        const base = this.smt.resolveOpaqueBase(ty);
        result = base !== null ? this.tyContainsArray(base, visited) : false;
        break;
      }
      case "Adt": {
        if (ty.moduleName === "Core" && ty.name === "Outcome") {
          result =
            this.tyContainsArray(ty.args[0]!, visited) ||
            this.tyContainsArray(ty.args[1]!, visited);
          break;
        }
        const def = this.programModules.get(ty.moduleName)?.iface.adts.get(ty.name);
        if (def !== undefined) {
          const subst = makeTypeSubst(def.typeParams, ty.args);
          outer: for (const rawShape of def.variants.values()) {
            const shape = substituteVariantShape(rawShape, subst);
            if (shape.kind === "Tuple" && shape.types.some((t) => this.tyContainsArray(t, visited))) {
              result = true;
              break;
            }
            if (shape.kind === "Record") {
              for (const fTy of shape.fields.values()) {
                if (this.tyContainsArray(fTy, visited)) {
                  result = true;
                  break outer;
                }
              }
            }
          }
        }
        break;
      }
      case "Error": {
        const def = this.programModules.get(ty.moduleName)?.iface.errors.get(ty.name);
        if (def !== undefined) {
          outer: for (const shape of def.variants.values()) {
            if (shape.kind === "Tuple" && shape.types.some((t) => this.tyContainsArray(t, visited))) {
              result = true;
              break;
            }
            if (shape.kind === "Record") {
              for (const fTy of shape.fields.values()) {
                if (this.tyContainsArray(fTy, visited)) {
                  result = true;
                  break outer;
                }
              }
            }
          }
        }
        break;
      }
      case "ErrorSet":
        result = ty.errors.some((e) => this.tyContainsArray(e, visited));
        break;
      default:
        result = false;
        break;
    }
    this.containsArrayCache.set(key, result);
    return result;
  }

  /** M4: Extracts concrete elements from a constant-length literal `Array` SMT term (<= 32 items). */
  private tryExtractConstArray(arrExpr: SmtExpr, info: ArrayTypeInfo): SmtExpr[] | null {
    if (arrExpr.kind !== "App" || arrExpr.op !== info.mkCtor || arrExpr.args.length !== 2) {
      return null;
    }
    const lenNode = arrExpr.args[0]!;
    if (lenNode.kind !== "Int" || lenNode.value < 0n || lenNode.value > 32n) {
      return null;
    }
    const len = Number(lenNode.value);
    if (len === 0) return [];
    const elems = new Map<number, SmtExpr>();
    let cur = arrExpr.args[1]!;
    while (cur.kind === "App" && cur.op === "store" && cur.args.length === 3) {
      const idxNode = cur.args[1]!;
      if (idxNode.kind !== "Int") return null;
      const idx = Number(idxNode.value);
      if (idx >= 0 && idx < len && !elems.has(idx)) {
        elems.set(idx, cur.args[2]!);
      }
      cur = cur.args[0]!;
    }
    if (elems.size !== len) return null;
    const out: SmtExpr[] = [];
    for (let i = 0; i < len; i++) {
      out.push(elems.get(i)!);
    }
    return out;
  }

  /** M4: Structural equality (`==`) using in-range comparison for `Array` (zero backing-array leaks!). */
  private smtValuesEqual(a: SmtExpr, b: SmtExpr, ty: Ty | undefined): SmtExpr {
    if (a === b) return SMT_TRUE;
    if (a.kind === "Sym" && b.kind === "Sym" && a.name === b.name) return SMT_TRUE;
    if (ty === undefined || !this.tyContainsArray(ty)) {
      return smtEq(a, b);
    }
    switch (ty.kind) {
      case "Array": {
        const info = this.smt.ensureArrayInfo(ty.element);
        const litA = this.tryExtractConstArray(a, info);
        const litB = this.tryExtractConstArray(b, info);
        if (litA !== null && litB !== null) {
          if (litA.length !== litB.length) return SMT_FALSE;
          if (litA.length === 0) return SMT_TRUE;
          return smtAnd(litA.map((ea, i) => this.smtValuesEqual(ea, litB[i]!, ty.element)));
        }
        const len1 = smtApp(info.lenField, a);
        const len2 = smtApp(info.lenField, b);
        const iSymName = this.smt.freshName("eq_i");
        const iSym = smtSym(iSymName);
        const e1 = smtSelect(smtApp(info.dataField, a), iSym);
        const e2 = smtSelect(smtApp(info.dataField, b), iSym);
        return smtAnd([
          smtEq(len1, len2),
          smtForall(
            [{ name: iSymName, sort: SMT_INT }],
            smtImplies(
              smtAnd([smtGe(iSym, smtInt(0n)), smtLt(iSym, len1)]),
              this.smtValuesEqual(e1, e2, ty.element),
            ),
          ),
        ]);
      }
      case "Opaque": {
        const base = this.smt.resolveOpaqueBase(ty);
        return base !== null ? this.smtValuesEqual(a, b, base) : smtEq(a, b);
      }
      case "Tuple": {
        const dt = this.smt.getDatatypeInfo(ty);
        const fields = dt.ctors.get("Tuple")!.fieldNames;
        return smtAnd(
          ty.elements.map((elTy, i) =>
            this.smtValuesEqual(smtApp(fields[i]!, a), smtApp(fields[i]!, b), elTy),
          ),
        );
      }
      case "Record": {
        const dt = this.smt.getDatatypeInfo(ty);
        const sortedKeys = [...ty.fields.keys()].sort();
        const fields = dt.ctors.get("Record")!.fieldNames;
        return smtAnd(
          sortedKeys.map((k, i) =>
            this.smtValuesEqual(smtApp(fields[i]!, a), smtApp(fields[i]!, b), ty.fields.get(k)!),
          ),
        );
      }
      case "Struct": {
        const def = this.programModules.get(ty.moduleName)!.iface.structs.get(ty.name)!;
        const subst = makeTypeSubst(def.typeParams, ty.args);
        const dt = this.smt.getDatatypeInfo(ty);
        const fields = dt.ctors.get(ty.name)!.fieldNames;
        return smtAnd(
          def.fieldOrder.map((fn, i) =>
            this.smtValuesEqual(
              smtApp(fields[i]!, a),
              smtApp(fields[i]!, b),
              substituteTy(def.fields.get(fn)!, subst),
            ),
          ),
        );
      }
      case "Adt":
      case "Error":
      case "ErrorSet": {
        const dt = this.smt.getDatatypeInfo(ty);
        const disjuncts: SmtExpr[] = [];
        for (const v of this.enumerateVariants(ty)) {
          const cInfo = dt.ctors.get(v.ctorKey);
          if (cInfo === undefined) continue;
          const is1 = smtIsCtor(cInfo.smtCtor, a);
          const is2 = smtIsCtor(cInfo.smtCtor, b);
          if (v.fieldTypes.length === 0) {
            disjuncts.push(smtAnd([is1, is2]));
          } else {
            const fEqs = v.fieldTypes.map((fTy, i) =>
              this.smtValuesEqual(smtApp(cInfo.fieldNames[i]!, a), smtApp(cInfo.fieldNames[i]!, b), fTy),
            );
            disjuncts.push(smtAnd([is1, is2, ...fEqs]));
          }
        }
        return disjuncts.length > 0 ? smtOr(disjuncts) : smtEq(a, b);
      }
      default:
        return smtEq(a, b);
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
        // M5: Apply element type/domain invariants to the Array determinacy witness index `k`!
        const elemAssumptions: SmtExpr[] = [];
        this.collectValueAssumptions(e1, ty.element, elemAssumptions);
        this.collectValueAssumptions(e2, ty.element, elemAssumptions);
        return smtOr([
          smtNot(smtEq(len1, len2)),
          smtAnd([
            smtGe(k, smtInt(0n)),
            smtLt(k, len1),
            ...elemAssumptions,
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

  /**
   * P1a: Emits `ContractWD` obligations proving each reachable `Domain`/`Struct`/`Opaque` invariant
   * is well-defined over all values satisfying the type's bounds/fields (NOT assuming the invariant itself).
   */
  private emitInputTypeInvariantWds(
    ty: Ty,
    checkedInvTypes: Set<string>,
    visitedWalk: Set<string>,
  ): void {
    const semKey = this.smt.semanticTyKey(ty);
    if (visitedWalk.has(semKey)) return;
    visitedWalk.add(semKey);

    const prevSink = this.activeAxiomSink;
    this.activeAxiomSink = null;
    try {
      switch (ty.kind) {
        case "Domain": {
          const domDef = this.programModules.get(ty.moduleName)?.iface.domains.get(ty.name);
          if (domDef !== undefined && domDef.decl.invariants.length > 0 && !checkedInvTypes.has(semKey)) {
            checkedInvTypes.add(semKey);
            const selfName = this.smt.freshName(`inv_dom_${smtSafeId(domDef.name)}`);
            const baseSort = this.smt.ensureSort(domDef.base);
            this.smt.addDecl({ kind: "DeclareConst", name: selfName, sort: baseSort });
            const selfSym = smtSym(selfName);
            const invCond: SmtExpr[] = [smtInRange(selfSym, domDef.min, domDef.max)];
            for (let i = 0; i < domDef.decl.invariants.length; i++) {
              const invSmt = this.lowerContractExpr(
                domDef.decl.invariants[i]!,
                new Map([["self", selfSym]]),
                invCond,
                domDef.moduleName,
              );
              invCond.push(invSmt);
            }
          }
          return;
        }
        case "Opaque": {
          const opDef = this.programModules.get(ty.moduleName)?.iface.opaques.get(ty.name);
          const base = this.smt.resolveOpaqueBase(ty);
          if (base !== null) {
            this.emitInputTypeInvariantWds(base, checkedInvTypes, visitedWalk);
          }
          if (opDef !== undefined && opDef.decl.invariants.length > 0 && !checkedInvTypes.has(semKey)) {
            checkedInvTypes.add(semKey);
            const selfName = this.smt.freshName(`inv_opq_${smtSafeId(opDef.name)}`);
            const sort = this.smt.ensureSort(ty);
            this.smt.addDecl({ kind: "DeclareConst", name: selfName, sort });
            const selfSym = smtSym(selfName);
            const invCond: SmtExpr[] = [];
            if (base !== null) {
              this.collectValueAssumptions(selfSym, base, invCond);
            }
            for (let i = 0; i < opDef.decl.invariants.length; i++) {
              const invSmt = this.lowerContractExpr(
                opDef.decl.invariants[i]!,
                new Map([["self", selfSym]]),
                invCond,
                opDef.moduleName,
              );
              invCond.push(invSmt);
            }
          }
          return;
        }
        case "Struct": {
          const stDef = this.programModules.get(ty.moduleName)?.iface.structs.get(ty.name);
          if (stDef === undefined) return;
          const subst = makeTypeSubst(stDef.typeParams, ty.args);
          for (const fName of stDef.fieldOrder) {
            this.emitInputTypeInvariantWds(substituteTy(stDef.fields.get(fName)!, subst), checkedInvTypes, visitedWalk);
          }
          if (stDef.decl.invariants.length > 0 && !checkedInvTypes.has(semKey)) {
            checkedInvTypes.add(semKey);
            const selfName = this.smt.freshName(`inv_st_${smtSafeId(stDef.name)}`);
            const sort = this.smt.ensureSort(ty);
            this.smt.addDecl({ kind: "DeclareConst", name: selfName, sort });
            const selfSym = smtSym(selfName);
            const dt = this.smt.getDatatypeInfo(ty);
            const ctorInfo = dt.ctors.get(stDef.name)!;
            const invCond: SmtExpr[] = [];
            for (let i = 0; i < stDef.fieldOrder.length; i++) {
              const fTy = substituteTy(stDef.fields.get(stDef.fieldOrder[i]!)!, subst);
              this.collectValueAssumptions(smtApp(ctorInfo.fieldNames[i]!, selfSym), fTy, invCond);
            }
            for (let i = 0; i < stDef.decl.invariants.length; i++) {
              const invSmt = this.lowerContractExpr(
                stDef.decl.invariants[i]!,
                new Map([["self", selfSym]]),
                invCond,
                stDef.moduleName,
              );
              invCond.push(invSmt);
            }
          }
          return;
        }
        case "Tuple":
          for (const e of ty.elements) this.emitInputTypeInvariantWds(e, checkedInvTypes, visitedWalk);
          return;
        case "Record":
          for (const ft of ty.fields.values()) this.emitInputTypeInvariantWds(ft, checkedInvTypes, visitedWalk);
          return;
        case "Array":
          this.emitInputTypeInvariantWds(ty.element, checkedInvTypes, visitedWalk);
          return;
        case "Adt":
        case "Error":
        case "ErrorSet":
          for (const v of this.enumerateVariants(ty)) {
            for (const ft of v.fieldTypes) this.emitInputTypeInvariantWds(ft, checkedInvTypes, visitedWalk);
          }
          return;
        default:
          return;
      }
    } finally {
      this.activeAxiomSink = prevSink;
    }
  }

  /**
   * Perf P1: Generates a compact, reusable `(define-fun wf_... ((v Sort)) Bool ...)` predicate
   * for non-recursive, array-free composite types so deep DAG structs (e.g. `dag 10`) stay O(N)
   * instead of expanding to 2^N field assertions!
   * R1: Keyed by `semanticTyKey(ty)` with unique interned `wf_<id>` name (never erased SMT sort!).
   */
  private ensureWfPredicate(ty: Ty): string | null {
    if (ty.kind !== "Struct" && ty.kind !== "Tuple" && ty.kind !== "Record") return null;
    if (this.tyContainsArray(ty)) return null;
    const key = this.smt.semanticTyKey(ty);
    const cached = this.smt.getWfPredicate(key);
    if (cached !== undefined) return cached;
    if (this.smt.isWfInProgress(key)) return null;
    this.smt.enterWf(key);
    try {
      const sort = this.smt.ensureSort(ty);
      if (sort.kind !== "Sort") {
        this.smt.setWfPredicate(key, null);
        return null;
      }
      const wfName = this.smt.freshWfName();
      const paramSym = smtSym("__v");
      const bodyParts: SmtExpr[] = [];
      const tmpAxioms: SmtExpr[] = [];
      const declsBefore = this.smt.getDecls().length;
      if (ty.kind === "Struct") {
        const def = this.programModules.get(ty.moduleName)?.iface.structs.get(ty.name);
        if (def === undefined) {
          this.smt.setWfPredicate(key, null);
          return null;
        }
        const subst = makeTypeSubst(def.typeParams, ty.args);
        const dt = this.smt.getDatatypeInfo(ty);
        const ctorInfo = dt.ctors.get(ty.name)!;
        for (let i = 0; i < def.fieldOrder.length; i++) {
          const fTy = substituteTy(def.fields.get(def.fieldOrder[i]!)!, subst);
          this.collectValueAssumptions(smtApp(ctorInfo.fieldNames[i]!, paramSym), fTy, bodyParts, new Set([key]), false, true);
        }
        for (const inv of def.decl.invariants) {
          bodyParts.push(this.lowerContractExprPure(inv, new Map([["self", paramSym]]), ty.moduleName, tmpAxioms));
        }
      } else if (ty.kind === "Record") {
        const dt = this.smt.getDatatypeInfo(ty);
        const sortedKeys = [...ty.fields.keys()].sort();
        const ctorInfo = dt.ctors.get("Record")!;
        for (let i = 0; i < sortedKeys.length; i++) {
          this.collectValueAssumptions(
            smtApp(ctorInfo.fieldNames[i]!, paramSym),
            ty.fields.get(sortedKeys[i]!)!,
            bodyParts,
            new Set([key]),
            false,
            true,
          );
        }
      } else {
        const dt = this.smt.getDatatypeInfo(ty);
        const ctorInfo = dt.ctors.get("Tuple")!;
        for (let i = 0; i < ty.elements.length; i++) {
          this.collectValueAssumptions(
            smtApp(ctorInfo.fieldNames[i]!, paramSym),
            ty.elements[i]!,
            bodyParts,
            new Set([key]),
            false,
            true,
          );
        }
      }
      // Bail out cleanly if any invariant required side-effect axioms (e.g. array/UF base facts)
      if (tmpAxioms.length > 0 || this.smt.getDecls().length !== declsBefore) {
        // Check if only `DefineFun` / `DeclareFun` / `Datatype` were added — those are valid before `DefineFun`!
        let hasConstOrIncompatible = false;
        const allDecls = this.smt.getDecls();
        for (let i = declsBefore; i < allDecls.length; i++) {
          if (allDecls[i]!.kind === "DeclareConst") {
            hasConstOrIncompatible = true;
            break;
          }
        }
        if (tmpAxioms.length > 0 || hasConstOrIncompatible) {
          this.smt.setWfPredicate(key, null);
          return null;
        }
      }
      const body = smtAnd(bodyParts);
      this.smt.addDecl({
        kind: "DefineFun",
        name: wfName,
        params: [{ name: "__v", sort }],
        returnSort: SMT_BOOL,
        body,
      });
      this.smt.setWfPredicate(key, wfName);
      return wfName;
    } finally {
      this.smt.exitWf(key);
    }
  }

  private collectValueAssumptions(
    val: SmtExpr,
    ty: Ty,
    out: SmtExpr[],
    visited = new Set<string>(),
    skipBaseRepBounds = false,
    insideWfDef = false,
  ): void {
    // Perf P1: use reusable `wf_<sort>` `define-fun` for non-recursive DAG structs/tuples/records!
    if (
      !skipBaseRepBounds &&
      (ty.kind === "Struct" || ty.kind === "Tuple" || ty.kind === "Record") &&
      (insideWfDef || visited.size === 0) &&
      !this.tyContainsArray(ty)
    ) {
      const wfName = this.ensureWfPredicate(ty);
      if (wfName !== null) {
        out.push(smtApp(wfName, val));
        return;
      }
    }

    switch (ty.kind) {
      case "Int":
        if (!skipBaseRepBounds) out.push(smtInRange(val, MIN_SAFE_INT_BIG, MAX_SAFE_INT_BIG));
        return;
      case "Int32":
        if (!skipBaseRepBounds) out.push(smtInRange(val, MIN_INT32_BIG, MAX_INT32_BIG));
        return;
      case "Decimal53":
        if (!skipBaseRepBounds) out.push(smtInRange(val, MIN_SAFE_INT_BIG, MAX_SAFE_INT_BIG));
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
            this.collectValueAssumptions(val, base, out, visited, skipBaseRepBounds, insideWfDef);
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
          this.collectValueAssumptions(fExpr, fTy, out, nextVisited, skipBaseRepBounds, insideWfDef);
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
            skipBaseRepBounds,
            insideWfDef,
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
            skipBaseRepBounds,
            insideWfDef,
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
              skipBaseRepBounds,
              insideWfDef,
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
    skipBaseRepBounds = false,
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
      new Set(),
      skipBaseRepBounds,
    );
    if (okPayloadAssumptions.length > 0) {
      out.push(smtImplies(smtIsCtor(okInfo.smtCtor, outcomeVal), smtAnd(okPayloadAssumptions)));
    }

    if (sig.fails.length > 0) {
      const failVal = smtApp(failInfo.fieldNames[0]!, outcomeVal);
      const errTy = (outcomeTy as Extract<Ty, { kind: "Adt" }>).args[1]!;
      const failAssumptions: SmtExpr[] = [];
      this.collectValueAssumptions(failVal, errTy, failAssumptions, new Set(), skipBaseRepBounds);
      if (failAssumptions.length > 0) {
        out.push(smtImplies(smtIsCtor(failInfo.smtCtor, outcomeVal), smtAnd(failAssumptions)));
      }
    }
  }

  /**
   * B2: Sound, path-guarded ground element well-formedness axioms for `arr[idx]`.
   * - Walks through `store(prevData, j, _val)` WITHOUT ever assuming anything about freshly stored `_val`.
   * - Only emits element invariants on proven well-formed backing arrays (params, callee returns, fold results).
   * - Always guards the axiom with `pathCond` so dead branches (e.g. `if false { ... }`) NEVER leak globally!
   */
  private instantiateArrayElementAxioms(
    arrExpr: SmtExpr,
    idxExpr: SmtExpr,
    _elemExpr: SmtExpr,
    arrTy: Extract<Ty, { kind: "Array" }>,
    pathCond: readonly SmtExpr[],
    axiomSink: SmtExpr[] | null,
  ): void {
    if (axiomSink === null) return;
    const info = this.smt.ensureArrayInfo(arrTy.element);
    const dataExpr =
      arrExpr.kind === "App" && arrExpr.op === info.mkCtor && arrExpr.args.length === 2
        ? arrExpr.args[1]!
        : smtApp(info.dataField, arrExpr);
    this.instantiateArrayDataReadAxioms(dataExpr, idxExpr, arrTy.element, pathCond, axiomSink);
  }

  private instantiateArrayDataReadAxioms(
    dataExpr: SmtExpr,
    idxExpr: SmtExpr,
    elemTy: Ty,
    guard: readonly SmtExpr[],
    axiomSink: SmtExpr[],
  ): void {
    // Walk through `store(prev, storeIdx, _storeVal)` — never assume anything about `_storeVal`!
    if (dataExpr.kind === "App" && dataExpr.op === "store" && dataExpr.args.length === 3) {
      this.instantiateArrayDataReadAxioms(
        dataExpr.args[0]!,
        idxExpr,
        elemTy,
        [...guard, smtNot(smtEq(idxExpr, dataExpr.args[1]!))],
        axiomSink,
      );
      return;
    }
    // Base case: projection `F_Arr_k_data(arr)` where `arr` is proven well-formed!
    if (dataExpr.kind === "App" && dataExpr.op.endsWith("_data") && dataExpr.args.length === 1) {
      const baseArr = dataExpr.args[0]!;
      if (!this.isKnownWfValue(baseArr)) return;
      const info = this.smt.ensureArrayInfo(elemTy);
      const lenExpr = smtApp(info.lenField, baseArr);
      const elemAssumptions: SmtExpr[] = [];
      this.collectValueAssumptions(smtSelect(dataExpr, idxExpr), elemTy, elemAssumptions);
      if (elemAssumptions.length > 0) {
        const cond = smtAnd([...guard, smtGe(idxExpr, smtInt(0n)), smtLt(idxExpr, lenExpr)]);
        this.pushNonDefAssumption(smtImplies(cond, smtAnd(elemAssumptions)), axiomSink);
      }
    }
  }

  private assembleOutcome(step: OutcomeStep, retTy: Ty): SmtExpr {
    const dt = this.smt.getDatatypeInfo(this.outcomeTy);
    const okCtor = dt.ctors.get("Ok")!.smtCtor;
    const failCtor = dt.ctors.get("Fail")!.smtCtor;
    const outcomeErrTy = (this.outcomeTy as Extract<Ty, { kind: "Adt" }>).args[1]!;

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

    const lift = (fb: FailBranch): SmtExpr =>
      smtApp(failCtor, this.liftErrorToErrorSort(fb.errVal, fb.errTy, outcomeErrTy));

    let result: SmtExpr =
      step.normalVal !== null
        ? smtApp(okCtor, step.normalVal)
        : lift(step.failBranches[step.failBranches.length - 1]!);

    const startIdx = step.normalVal !== null ? step.failBranches.length - 1 : step.failBranches.length - 2;
    for (let i = startIdx; i >= 0; i--) {
      const fb = step.failBranches[i]!;
      const failOutcome = lift(fb);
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
    if (step.kind === "TypeArg") {
      // B6: Descend through generic `Struct` / `Adt` fields referencing `typeParams[step.index]`!
      if (valTy?.kind === "Struct") {
        const def = this.programModules.get(valTy.moduleName)?.iface.structs.get(valTy.name);
        if (def !== undefined && step.index < def.typeParams.length) {
          const tpName = def.typeParams[step.index]!;
          const subst = makeTypeSubst(def.typeParams, valTy.args);
          const dt = this.smt.getDatatypeInfo(valTy);
          const cInfo = dt.ctors.get(valTy.name)!;
          for (let i = 0; i < def.fieldOrder.length; i++) {
            const rawFieldTy = def.fields.get(def.fieldOrder[i]!)!;
            const substFieldTy = substituteTy(rawFieldTy, subst);
            const fVal = smtApp(cInfo.fieldNames[i]!, val);
            this.emitTypeVarObligation(fVal, rawFieldTy, substFieldTy, tpName, steps, stepIdx + 1, target, pathCond, span);
          }
        }
        return;
      }
      if (valTy?.kind === "Adt") {
        const def = this.programModules.get(valTy.moduleName)?.iface.adts.get(valTy.name);
        if (def !== undefined && step.index < def.typeParams.length) {
          const tpName = def.typeParams[step.index]!;
          const subst = makeTypeSubst(def.typeParams, valTy.args);
          const dt = this.smt.getDatatypeInfo(valTy);
          for (const [vName, rawShape] of def.variants) {
            const cInfo = dt.ctors.get(vName);
            if (cInfo === undefined || rawShape.kind === "Nullary") continue;
            const vCond = [...pathCond, smtIsCtor(cInfo.smtCtor, val)];
            if (rawShape.kind === "Tuple") {
              for (let i = 0; i < rawShape.types.length; i++) {
                const rawTy = rawShape.types[i]!;
                const substTy = substituteTy(rawTy, subst);
                const fVal = smtApp(cInfo.fieldNames[i]!, val);
                this.emitTypeVarObligation(fVal, rawTy, substTy, tpName, steps, stepIdx + 1, target, vCond, span);
              }
            } else {
              let fi = 0;
              for (const [, rawTy] of rawShape.fields) {
                const substTy = substituteTy(rawTy, subst);
                const fVal = smtApp(cInfo.fieldNames[fi]!, val);
                this.emitTypeVarObligation(fVal, rawTy, substTy, tpName, steps, stepIdx + 1, target, vCond, span);
                fi++;
              }
            }
          }
        }
        return;
      }
      return;
    }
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

  /** B6: Locates occurrences of generic `tpName` inside a raw field/payload type and continues walking `steps`. */
  private emitTypeVarObligation(
    val: SmtExpr,
    rawTy: Ty,
    substTy: Ty,
    tpName: string,
    steps: readonly PathStep[],
    stepIdx: number,
    target: { readonly kind: "Domain"; readonly ty: DomainTy } | { readonly kind: "Opaque"; readonly ty: OpaqueTy },
    pathCond: readonly SmtExpr[],
    span: Span,
  ): void {
    if (rawTy.kind === "TypeVar" && rawTy.name === tpName) {
      this.emitPathObligation(val, substTy, steps, stepIdx, target, pathCond, span);
      return;
    }
    if (rawTy.kind === "Tuple" && substTy.kind === "Tuple") {
      const dt = this.smt.getDatatypeInfo(substTy);
      const fields = dt.ctors.get("Tuple")!.fieldNames;
      for (let i = 0; i < rawTy.elements.length; i++) {
        this.emitTypeVarObligation(
          smtApp(fields[i]!, val),
          rawTy.elements[i]!,
          substTy.elements[i]!,
          tpName,
          steps,
          stepIdx,
          target,
          pathCond,
          span,
        );
      }
      return;
    }
    if (rawTy.kind === "Record" && substTy.kind === "Record") {
      const dt = this.smt.getDatatypeInfo(substTy);
      const sortedKeys = [...substTy.fields.keys()].sort();
      const fields = dt.ctors.get("Record")!.fieldNames;
      for (let i = 0; i < sortedKeys.length; i++) {
        const k = sortedKeys[i]!;
        const rField = rawTy.fields.get(k);
        if (rField === undefined) continue;
        this.emitTypeVarObligation(
          smtApp(fields[i]!, val),
          rField,
          substTy.fields.get(k)!,
          tpName,
          steps,
          stepIdx,
          target,
          pathCond,
          span,
        );
      }
      return;
    }
    if (rawTy.kind === "Array" && substTy.kind === "Array") {
      const info = this.smt.ensureArrayInfo(substTy.element);
      const kName = this.smt.freshName("narrow_tk");
      this.smt.addDecl({ kind: "DeclareConst", name: kName, sort: SMT_INT });
      const k = smtSym(kName);
      const lenExpr = smtApp(info.lenField, val);
      const elemVal = smtSelect(smtApp(info.dataField, val), k);
      this.emitTypeVarObligation(
        elemVal,
        rawTy.element,
        substTy.element,
        tpName,
        steps,
        stepIdx,
        target,
        [...pathCond, smtGe(k, smtInt(0n)), smtLt(k, lenExpr)],
        span,
      );
      return;
    }
    if (rawTy.kind === "Struct" && substTy.kind === "Struct") {
      const def = this.programModules.get(substTy.moduleName)?.iface.structs.get(substTy.name);
      if (def === undefined) return;
      const innerSubst = makeTypeSubst(def.typeParams, rawTy.args);
      const fullSubst = makeTypeSubst(def.typeParams, substTy.args);
      const dt = this.smt.getDatatypeInfo(substTy);
      const fields = dt.ctors.get(substTy.name)!.fieldNames;
      for (let i = 0; i < def.fieldOrder.length; i++) {
        const rawDefField = def.fields.get(def.fieldOrder[i]!)!;
        this.emitTypeVarObligation(
          smtApp(fields[i]!, val),
          substituteTy(rawDefField, innerSubst),
          substituteTy(rawDefField, fullSubst),
          tpName,
          steps,
          stepIdx,
          target,
          pathCond,
          span,
        );
      }
      return;
    }
    if (rawTy.kind === "Adt" && substTy.kind === "Adt") {
      const def = this.programModules.get(substTy.moduleName)?.iface.adts.get(substTy.name);
      if (def === undefined) return;
      const innerSubst = makeTypeSubst(def.typeParams, rawTy.args);
      const fullSubst = makeTypeSubst(def.typeParams, substTy.args);
      const dt = this.smt.getDatatypeInfo(substTy);
      for (const [vName, rawShape] of def.variants) {
        const cInfo = dt.ctors.get(vName);
        if (cInfo === undefined || rawShape.kind === "Nullary") continue;
        const vCond = [...pathCond, smtIsCtor(cInfo.smtCtor, val)];
        if (rawShape.kind === "Tuple") {
          for (let i = 0; i < rawShape.types.length; i++) {
            this.emitTypeVarObligation(
              smtApp(cInfo.fieldNames[i]!, val),
              substituteTy(rawShape.types[i]!, innerSubst),
              substituteTy(rawShape.types[i]!, fullSubst),
              tpName,
              steps,
              stepIdx,
              target,
              vCond,
              span,
            );
          }
        } else {
          let fi = 0;
          for (const [, rawDefField] of rawShape.fields) {
            this.emitTypeVarObligation(
              smtApp(cInfo.fieldNames[fi]!, val),
              substituteTy(rawDefField, innerSubst),
              substituteTy(rawDefField, fullSubst),
              tpName,
              steps,
              stepIdx,
              target,
              vCond,
              span,
            );
            fi++;
          }
        }
      }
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
    // B7: Emit path-sensitive ContractWD VCs for opaque invariants!
    for (let i = 0; i < def.decl.invariants.length; i++) {
      const invSmt = this.lowerContractExpr(
        def.decl.invariants[i]!,
        new Map([["self", val]]),
        pathCond,
        def.moduleName,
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
        const fails: FailBranch[] = [...errStep.failBranches];
        if (errStep.normalVal !== null) {
          fails.push({
            guard: errStep.normalGuard,
            errVal: errStep.normalVal,
            errTy: this.mod.exprTypes.get(expr.error)!,
          });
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
        const fails: FailBranch[] = [];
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
        const fails: FailBranch[] = [];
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
        const fails: FailBranch[] = [];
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
        // B2: sound, path-guarded ground element well-formedness axioms (never on freshly stored slots!)
        this.instantiateArrayElementAxioms(
          arrS.normalVal,
          idxS.normalVal,
          elemExpr,
          arrTy,
          idxS.normalGuard,
          this.extraAssumptions,
        );
        return ok(elemExpr, idxS.normalGuard, fails);
      }

      case "CallExpr":
        return this.lowerExecCall(expr, null, env, pathCond, expr);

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
            expr,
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
    const allFails: FailBranch[] = [];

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
      // B5: Preserve exact normal-path guard when nested `if` inside `thenBranch` fails unconditionally!
      return {
        normalVal: smtSym("C_Unit"),
        normalGuard: this.mergeGuards(condS.normalGuard, [thenS.normalGuard, elseGuard]),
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
      normalGuard: this.mergeGuards(condS.normalGuard, [thenS.normalGuard, elseS.normalGuard]),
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
    const outerFails: FailBranch[] = [];
    const normalBranches: { readonly guard: readonly SmtExpr[]; readonly val: SmtExpr }[] = [];

    for (const fb of bodyS.failBranches) {
      // M6: Lift caught error value into the active `try ... catch` handler's unified ErrorSet sort!
      const catchErrVal = this.liftErrorToErrorSort(fb.errVal, fb.errTy, compiled.scrutineeType);
      const handled = this.lowerDecisionTreeExec(compiled, expr.arms, catchErrVal, env, fb.guard);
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

    const mergedGuard = this.mergeGuards(
      pathCond,
      normalBranches.map((b) => b.guard),
    );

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
      const branchResults: {
        readonly testExpr: SmtExpr;
        readonly brCond: readonly SmtExpr[];
        readonly step: OutcomeStep;
      }[] = [];
      const negatedPrior: SmtExpr[] = [];
      const allFails: FailBranch[] = [];

      // Perf P1: For wide switches (> 8 arms), maintain a linear SSA remainder guard chain
      // (`rem_i = rem_{i-1} && !test_{i-1}`) so branch conditions stay strictly O(1) instead of O(N^2)!
      const useSsaChain = node.branches.length > 8;
      let remSym: SmtExpr | null = null;

      for (const br of node.branches) {
        const testExpr = this.lowerSwitchTest(scrutVal, node.scrutineeType, br.test);
        const brCond = useSsaChain
          ? remSym !== null
            ? [...curCond, remSym, testExpr]
            : [...curCond, testExpr]
          : [...curCond, ...negatedPrior, testExpr];
        const brStep = walk(br.subtree, brCond);
        branchResults.push({ testExpr, brCond, step: brStep });
        allFails.push(...brStep.failBranches);
        if (useSsaChain) {
          const nextRemExpr = remSym !== null ? smtAnd([remSym, smtNot(testExpr)]) : smtNot(testExpr);
          const rName = this.smt.freshName("swrem");
          this.smt.addDecl({ kind: "DeclareConst", name: rName, sort: SMT_BOOL });
          const nextSym = smtSym(rName);
          const binding = smtEq(nextSym, nextRemExpr);
          this.extraAssumptions.push(binding);
          this.definitionalExtraDecls.push(binding);
          remSym = nextSym;
        } else {
          negatedPrior.push(smtNot(testExpr));
        }
      }

      let defStep: OutcomeStep | null = null;
      let defCond: readonly SmtExpr[] | null = null;
      if (node.defaultBranch !== null) {
        defCond = useSsaChain
          ? remSym !== null
            ? [...curCond, remSym]
            : curCond
          : [...curCond, ...negatedPrior];
        defStep = walk(node.defaultBranch, defCond);
        allFails.push(...defStep.failBranches);
      }

      // Perf P1: Fast path when every branch returns normally with its exact input guard -> merged guard is `curCond`!
      const allBranchesNormalExact =
        (defStep === null || (defStep.normalVal !== null && defStep.normalGuard === defCond)) &&
        branchResults.every((b) => b.step.normalVal !== null && b.step.normalGuard === b.brCond);

      // M6 + Perf P1: collect ALL normal-resuming branch guards & share merged disjunction as SSA Bool!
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

      const accGuard =
        allBranchesNormalExact && defStep !== null
          ? curCond
          : normalGuards.length === 0
            ? curCond
            : this.mergeGuards(curCond, normalGuards);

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
    const allFails: FailBranch[] = [];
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
        normalGuard: this.mergeGuards(lhs.normalGuard, [
          [...lhs.normalGuard, smtNot(lhs.normalVal)],
          rhs.normalGuard,
        ]),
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
        normalGuard: this.mergeGuards(lhs.normalGuard, [
          [...lhs.normalGuard, lhs.normalVal],
          rhs.normalGuard,
        ]),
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
        return { normalVal: this.smtValuesEqual(a, b, leftTy), normalGuard: g, failBranches: allFails };
      case "!=":
        return { normalVal: smtNot(this.smtValuesEqual(a, b, leftTy)), normalGuard: g, failBranches: allFails };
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
    outerExpr: Expr = expr,
  ): OutcomeStep {
    const allFails: FailBranch[] = [];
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
      const resTy = (this.mod.exprTypes.get(outerExpr) ?? this.mod.exprTypes.get(expr))!;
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
        return {
          normalVal: this.lowerTextBuiltin(member, args, curGuard, this.extraAssumptions),
          normalGuard: curGuard,
          failBranches: allFails,
        };
      }
      if (modKey === "Array" || modKey === "Core.Array") {
        // Commit 14: `Array.fold` with inline `invariant (i, acc) => ...`!
        if (member === "fold") {
          return this.lowerExecArrayFold(expr, pipedFirst, env, curGuard, allFails, outerExpr);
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
        return this.lowerExecDecimalBuiltin(expr, member, pipedFirst, env, curGuard, allFails, outerExpr);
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

      // Cross-module user function call (P1d: supports imported short aliases like `Lib.h`)
      const targetMod = resolveModuleByKey(modKey, this.mod, this.programModules);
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
    priorFails: readonly FailBranch[],
    span: Span,
  ): OutcomeStep {
    const calleeSig = calleeMod.fnSigs.get(calleeDecl)!;
    const calleeEnv = new Map<string, SmtExpr>();
    for (let i = 0; i < calleeDecl.params.length; i++) {
      calleeEnv.set(calleeDecl.params[i]!.name.name, args[i]!);
    }

    // 1. Emit callee `requires` VCs (B1: snapshotted BEFORE appending callee `ensures`!)
    // R2: Guard any nested pure-call `ensures` axioms emitted while lowering `req[i]` by `curGuard && req[0..i-1]`!
    const reqGuard: SmtExpr[] = [...curGuard];
    for (let i = 0; i < calleeDecl.requires.length; i++) {
      const reqSmt = this.lowerContractExprPureWithGuard(
        calleeDecl.requires[i]!,
        calleeEnv,
        reqGuard,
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
      reqGuard.push(reqSmt);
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
    this.knownWfSyms.add(callOutcomeName);
    const callOutcome = smtSym(callOutcomeName);

    // 3. Assert `curGuard => (outcomeAssumptions && calleeEnsures)` (B1: bumps extraEpoch!)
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
      this.pushNonDefAssumption(
        curGuard.length === 0 ? conj : smtImplies(smtAnd(curGuard), conj),
        this.extraAssumptions,
      );
    }

    const okInfo = calleeOutcomeDt.ctors.get("Ok")!;
    const failInfo = calleeOutcomeDt.ctors.get("Fail")!;
    const okVal = smtApp(okInfo.fieldNames[0]!, callOutcome);

    // 4. Split normal vs fail branch when callee can fail (M6: preserve raw calleeErrTy!)
    if (calleeSig.fails.length === 0) {
      return { normalVal: okVal, normalGuard: curGuard, failBranches: [...priorFails] };
    }

    const rawErr = smtApp(failInfo.fieldNames[0]!, callOutcome);
    return {
      normalVal: okVal,
      normalGuard: [...curGuard, smtIsCtor(okInfo.smtCtor, callOutcome)],
      failBranches: [
        ...priorFails,
        {
          guard: [...curGuard, smtIsCtor(failInfo.smtCtor, callOutcome)],
          errVal: rawErr,
          errTy: calleeErrTy,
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
    return this.lowerContractExprImpl(expr, env, pathCond, true, overrideModName, this.activeAxiomSink);
  }

  private lowerContractExprPure(
    expr: Expr,
    env: ReadonlyMap<string, SmtExpr>,
    overrideModName?: string | undefined,
    axiomSink: SmtExpr[] | null = null,
  ): SmtExpr {
    return this.lowerContractExprImpl(expr, env, [], false, overrideModName, axiomSink);
  }

  private lowerContractExprPureWithGuard(
    expr: Expr,
    env: ReadonlyMap<string, SmtExpr>,
    pathCond: readonly SmtExpr[],
    overrideModName?: string | undefined,
    axiomSink: SmtExpr[] | null = null,
  ): SmtExpr {
    return this.lowerContractExprImpl(expr, env, pathCond, false, overrideModName, axiomSink);
  }

  /**
   * B6/B8/B9: Emits `ContractWD` VCs for domain bounds, domain invariants, opaque invariants,
   * struct invariants, nested compound types, and (unless `skipBaseRepBounds`) base rep bounds.
   */
  private sameVerifiedType(a: Ty, b: Ty): boolean {
    if (a === b) return true;
    if (a.kind !== b.kind) return false;
    switch (a.kind) {
      case "Int":
      case "Int32":
      case "BigInt":
      case "DecimalBig":
      case "WrapInt32":
      case "Bool":
      case "Text":
      case "Unit":
      case "Never":
      case "RoundingMode":
        return true;
      case "Decimal53":
        return a.scale === (b as typeof a).scale;
      case "Domain": {
        const bd = b as typeof a;
        return a.moduleName === bd.moduleName && a.name === bd.name && !a.unnarrowed;
      }
      case "Opaque": {
        const bo = b as typeof a;
        return (
          a.moduleName === bo.moduleName &&
          a.name === bo.name &&
          a.args.length === bo.args.length &&
          a.args.every((t, i) => this.sameVerifiedType(t, bo.args[i]!))
        );
      }
      case "Struct": {
        const bs = b as typeof a;
        return (
          a.moduleName === bs.moduleName &&
          a.name === bs.name &&
          a.args.length === bs.args.length &&
          a.args.every((t, i) => this.sameVerifiedType(t, bs.args[i]!))
        );
      }
      case "Adt": {
        const ba = b as typeof a;
        return (
          a.moduleName === ba.moduleName &&
          a.name === ba.name &&
          a.args.length === ba.args.length &&
          a.args.every((t, i) => this.sameVerifiedType(t, ba.args[i]!))
        );
      }
      case "Tuple": {
        const bt = b as typeof a;
        return (
          a.elements.length === bt.elements.length &&
          a.elements.every((t, i) => this.sameVerifiedType(t, bt.elements[i]!))
        );
      }
      case "Record": {
        const br = b as typeof a;
        if (a.fields.size !== br.fields.size) return false;
        for (const [k, ft] of a.fields) {
          const bt = br.fields.get(k);
          if (bt === undefined || !this.sameVerifiedType(ft, bt)) return false;
        }
        return true;
      }
      case "Array":
        return this.sameVerifiedType(a.element, (b as typeof a).element);
      default:
        return false;
    }
  }

  private needsContractWd(ty: Ty, skipBaseRepBounds: boolean, visited = new Set<string>()): boolean {
    const k = this.smt.semanticTyKey(ty);
    if (visited.has(k)) return false;
    visited.add(k);
    switch (ty.kind) {
      case "Int":
      case "Int32":
      case "Decimal53":
        return !skipBaseRepBounds;
      case "Domain":
        return !ty.unnarrowed;
      case "Opaque": {
        const def = this.programModules.get(ty.moduleName)?.iface.opaques.get(ty.name);
        if (def !== undefined && def.decl.invariants.length > 0) return true;
        const base = this.smt.resolveOpaqueBase(ty);
        return base !== null && this.needsContractWd(base, skipBaseRepBounds, visited);
      }
      case "Struct": {
        const def = this.programModules.get(ty.moduleName)?.iface.structs.get(ty.name);
        if (def === undefined) return false;
        if (def.decl.invariants.length > 0) return true;
        const subst = makeTypeSubst(def.typeParams, ty.args);
        for (const fn of def.fieldOrder) {
          if (this.needsContractWd(substituteTy(def.fields.get(fn)!, subst), skipBaseRepBounds, visited)) {
            return true;
          }
        }
        return false;
      }
      case "Tuple":
        return ty.elements.some((e) => this.needsContractWd(e, skipBaseRepBounds, visited));
      case "Record":
        for (const ft of ty.fields.values()) {
          if (this.needsContractWd(ft, skipBaseRepBounds, visited)) return true;
        }
        return false;
      case "Array":
        return this.needsContractWd(ty.element, skipBaseRepBounds, visited);
      case "Adt":
        return this.enumerateVariants(ty).some((v) =>
          v.fieldTypes.some((ft) => this.needsContractWd(ft, skipBaseRepBounds, visited)),
        );
      default:
        return false;
    }
  }

  private resolveTypeExprFallback(te: TypeExpr, activeMod: CheckedModule): Ty | null {
    switch (te.kind) {
      case "NamedType": {
        const segs = te.path.segments.map((s) => s.name);
        if (segs.length === 1) {
          switch (segs[0]) {
            case "Int":
              return { kind: "Int" };
            case "Int32":
              return { kind: "Int32" };
            case "BigInt":
              return { kind: "BigInt" };
            case "WrapInt32":
              return { kind: "WrapInt32" };
            case "Bool":
              return { kind: "Bool" };
            case "Text":
              return { kind: "Text" };
            case "Unit":
              return { kind: "Unit" };
            case "Array":
              if (te.args.length === 1 && te.args[0]!.kind !== "IntTypeArg") {
                const elem = this.resolveTypeExprFallback(te.args[0]!, activeMod);
                return elem !== null ? { kind: "Array", element: elem } : null;
              }
              return null;
            default:
              break;
          }
        }
        const domDef = this.resolveDomainDef(segs, activeMod);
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
        const modKey = segs.length > 1 ? segs.slice(0, -1).join(".") : null;
        const leaf = segs[segs.length - 1]!;
        const targetMod =
          modKey !== null ? resolveModuleByKey(modKey, activeMod, this.programModules) : activeMod;
        if (targetMod === undefined) return null;
        const opDef = targetMod.iface.opaques.get(leaf);
        if (opDef !== undefined) {
          return { kind: "Opaque", moduleName: opDef.moduleName, name: opDef.name, args: [] };
        }
        const stDef = targetMod.iface.structs.get(leaf);
        if (stDef !== undefined) {
          return { kind: "Struct", moduleName: stDef.moduleName, name: stDef.name, args: [] };
        }
        return null;
      }
      case "TupleType": {
        const elems: Ty[] = [];
        for (const e of te.elements) {
          const r = this.resolveTypeExprFallback(e, activeMod);
          if (r === null) return null;
          elems.push(r);
        }
        return { kind: "Tuple", elements: elems };
      }
      case "RecordType": {
        const fields = new Map<string, Ty>();
        for (const f of te.fields) {
          const r = this.resolveTypeExprFallback(f.type, activeMod);
          if (r === null) return null;
          fields.set(f.name.name, r);
        }
        return { kind: "Record", fields };
      }
      default:
        return null;
    }
  }

  private emitContractTargetWdVcs(
    val: SmtExpr,
    targetTy: Ty,
    pathCond: readonly SmtExpr[],
    span: Span,
    label: string,
    skipBaseRepBounds = false,
    visited = new Set<string>(),
  ): void {
    // Perf P1 (Sound!): Only skip when `val` is a proven well-formed symbol of the EXACT same verified type!
    // V3-b: Never skip executable base-rep bounds checks for unbounded `spec fn` parameters!
    if (val.kind === "Sym" && (!this.fnSig.isContractOnly || skipBaseRepBounds)) {
      const knownTy = this.knownWfSymTys.get(val.name);
      if (knownTy !== undefined && this.sameVerifiedType(knownTy, targetTy)) return;
    }
    const semKey = this.smt.semanticTyKey(targetTy);
    if (visited.has(semKey)) return;
    switch (targetTy.kind) {
      case "Int":
        if (!skipBaseRepBounds) {
          this.emitVc(
            "ContractWD",
            `${label} within 53-bit Int bounds`,
            pathCond,
            smtInRange(val, MIN_SAFE_INT_BIG, MAX_SAFE_INT_BIG),
            span,
          );
        }
        return;
      case "Int32":
        if (!skipBaseRepBounds) {
          this.emitVc(
            "ContractWD",
            `${label} within 32-bit Int32 bounds`,
            pathCond,
            smtInRange(val, MIN_INT32_BIG, MAX_INT32_BIG),
            span,
          );
        }
        return;
      case "Decimal53":
        if (!skipBaseRepBounds) {
          this.emitVc(
            "ContractWD",
            `${label} within 53-bit Decimal53 bounds`,
            pathCond,
            smtInRange(val, MIN_SAFE_INT_BIG, MAX_SAFE_INT_BIG),
            span,
          );
        }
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
            const invSmt = this.lowerContractExpr(
              domDef.decl.invariants[i]!,
              new Map([["self", val]]),
              pathCond,
              domDef.moduleName,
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
          this.emitContractTargetWdVcs(val, base, pathCond, span, label, skipBaseRepBounds);
        }
        this.emitOpaqueInvariantVcs(val, targetTy, pathCond, span, "ContractWD");
        return;
      }
      case "Tuple": {
        const dt = this.smt.getDatatypeInfo(targetTy);
        const fields = dt.ctors.get("Tuple")!.fieldNames;
        for (let i = 0; i < targetTy.elements.length; i++) {
          this.emitContractTargetWdVcs(
            smtApp(fields[i]!, val),
            targetTy.elements[i]!,
            pathCond,
            span,
            `${label}.${i}`,
            skipBaseRepBounds,
          );
        }
        return;
      }
      case "Record": {
        const dt = this.smt.getDatatypeInfo(targetTy);
        const sortedKeys = [...targetTy.fields.keys()].sort();
        const fields = dt.ctors.get("Record")!.fieldNames;
        for (let i = 0; i < sortedKeys.length; i++) {
          const k = sortedKeys[i]!;
          this.emitContractTargetWdVcs(
            smtApp(fields[i]!, val),
            targetTy.fields.get(k)!,
            pathCond,
            span,
            `${label}.${k}`,
            skipBaseRepBounds,
          );
        }
        return;
      }
      case "Struct": {
        const def = this.programModules.get(targetTy.moduleName)?.iface.structs.get(targetTy.name);
        if (def === undefined) return;
        const subst = makeTypeSubst(def.typeParams, targetTy.args);
        const dt = this.smt.getDatatypeInfo(targetTy);
        const fields = dt.ctors.get(targetTy.name)!.fieldNames;
        for (let i = 0; i < def.fieldOrder.length; i++) {
          const fn = def.fieldOrder[i]!;
          this.emitContractTargetWdVcs(
            smtApp(fields[i]!, val),
            substituteTy(def.fields.get(fn)!, subst),
            pathCond,
            span,
            `${label}.${fn}`,
            skipBaseRepBounds,
          );
        }
        for (let i = 0; i < def.decl.invariants.length; i++) {
          const invSmt = this.lowerContractExpr(
            def.decl.invariants[i]!,
            new Map([["self", val]]),
            pathCond,
            def.moduleName,
          );
          this.emitVc("ContractWD", `${label} satisfies struct '${def.name}' invariant #${i + 1}`, pathCond, invSmt, span);
        }
        return;
      }
      case "Adt": {
        const dt = this.smt.getDatatypeInfo(targetTy);
        for (const v of this.enumerateVariants(targetTy)) {
          const cInfo = dt.ctors.get(v.ctorKey);
          if (cInfo === undefined || v.fieldTypes.length === 0) continue;
          const vCond = [...pathCond, smtIsCtor(cInfo.smtCtor, val)];
          for (let i = 0; i < v.fieldTypes.length; i++) {
            this.emitContractTargetWdVcs(
              smtApp(cInfo.fieldNames[i]!, val),
              v.fieldTypes[i]!,
              vCond,
              span,
              `${label}.${v.ctorKey}.${i}`,
              skipBaseRepBounds,
            );
          }
        }
        return;
      }
      case "Array": {
        const info = this.smt.ensureArrayInfo(targetTy.element);
        const litElems = this.tryExtractConstArray(val, info);
        if (litElems !== null) {
          for (let i = 0; i < litElems.length; i++) {
            this.emitContractTargetWdVcs(
              litElems[i]!,
              targetTy.element,
              pathCond,
              span,
              `${label}[${i}]`,
              skipBaseRepBounds,
              visited,
            );
          }
          return;
        }
        // R8: Check non-literal Array elements via fresh Skolem `0 <= k < len`!
        if (this.needsContractWd(targetTy.element, skipBaseRepBounds, new Set(visited))) {
          const nextVisited = new Set(visited);
          nextVisited.add(semKey);
          const kName = this.smt.freshName("cwd_arr_k");
          this.smt.addDecl({ kind: "DeclareConst", name: kName, sort: SMT_INT });
          const k = smtSym(kName);
          const lenExpr =
            val.kind === "App" && val.op === info.mkCtor && val.args.length === 2
              ? val.args[0]!
              : smtApp(info.lenField, val);
          const dataExpr =
            val.kind === "App" && val.op === info.mkCtor && val.args.length === 2
              ? val.args[1]!
              : smtApp(info.dataField, val);
          const elem = smtSelect(dataExpr, k);
          this.emitContractTargetWdVcs(
            elem,
            targetTy.element,
            [...pathCond, smtGe(k, smtInt(0n)), smtLt(k, lenExpr)],
            span,
            `${label}[k]`,
            skipBaseRepBounds,
            nextVisited,
          );
        }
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
        // M7 + B8: When `emitWd` is true, bind contract `let`s as SSA `DeclareConst` + guarded equality
        // so separately emitted `ContractWD` VCs can reference them without `unknown constant` errors!
        // Also lower `ExprStmt` statements so `if x == 0 { let _ = 1 / x }` is WD-checked!
        const localEnv = new Map(env);
        const letLayers: { readonly sym: string; readonly rhs: SmtExpr }[] = [];
        for (const stmt of expr.stmts) {
          if (stmt.kind === "LetStmt") {
            const v = this.lowerContractExprImpl(stmt.value, localEnv, pathCond, emitWd, overrideModName, axiomSink);
            const valTy = activeMod.exprTypes.get(stmt.value)!;
            if (emitWd) {
              const ns = this.narrowingsByExpr.get(stmt.value);
              const annotTy =
                stmt.type !== null
                  ? activeMod.letTypes?.get(stmt) ?? this.resolveTypeExprFallback(stmt.type, activeMod)
                  : null;
              let coveredExactAnnot = false;
              if (ns !== undefined) {
                for (const n of ns) {
                  if (n.path === undefined && annotTy !== null && this.sameVerifiedType(n.targetDomain, annotTy)) {
                    coveredExactAnnot = true;
                  }
                  this.emitContractTargetWdVcs(
                    v,
                    n.targetDomain,
                    pathCond,
                    n.span,
                    `contract let '${n.targetDomain.name}'`,
                  );
                }
              }
              const os = this.opaquesByExpr.get(stmt.value);
              if (os !== undefined) {
                for (const o of os) {
                  if (o.path === undefined && annotTy !== null && this.sameVerifiedType(o.targetOpaque, annotTy)) {
                    coveredExactAnnot = true;
                  }
                  this.emitContractTargetWdVcs(
                    v,
                    o.targetOpaque,
                    pathCond,
                    o.span,
                    `contract let '${o.targetOpaque.name}'`,
                  );
                }
              }
              // R8: Enforce recursive `emitContractTargetWdVcs` on ALL annotated contract `let`s
              // (tuples, arrays, records, structs, domains, opaques)!
              if (!coveredExactAnnot && annotTy !== null) {
                this.emitContractTargetWdVcs(v, annotTy, pathCond, stmt.span, "contract let", true);
              }
            }
            if (stmt.pattern.kind === "VarPat" && !isAtomicSmtExpr(v)) {
              // P1c: Whenever `emitWd || axiomSink !== null` (including Determinacy!), declare `clet_*`
              // as SSA `DeclareConst` so axioms pushed into `axiomSink` can reference it in scope!
              if (emitWd || axiomSink !== null) {
                const letSym = this.smt.freshName(`clet_${smtSafeId(stmt.pattern.name.name)}`);
                const sort = this.smt.ensureSort(valTy);
                this.smt.addDecl({ kind: "DeclareConst", name: letSym, sort });
                const symExpr = smtSym(letSym);
                const eq = smtEq(symExpr, v);
                const binding = pathCond.length === 0 ? eq : smtImplies(smtAnd(pathCond), eq);
                if (axiomSink === this.reqAssumptions || (axiomSink === null && this.activeAxiomSink === this.reqAssumptions)) {
                  this.reqAssumptions.push(binding);
                } else if (axiomSink === null || axiomSink === this.extraAssumptions) {
                  this.extraAssumptions.push(binding);
                  this.definitionalExtraDecls.push(binding);
                } else {
                  axiomSink.push(binding);
                }
                localEnv.set(stmt.pattern.name.name, symExpr);
              } else {
                const letSym = this.smt.freshName(`clet_${smtSafeId(stmt.pattern.name.name)}`);
                letLayers.push({ sym: letSym, rhs: v });
                localEnv.set(stmt.pattern.name.name, smtSym(letSym));
              }
            } else {
              this.bindPatternSmt(stmt.pattern, v, valTy, localEnv);
            }
          } else if (stmt.kind === "ExprStmt") {
            // B8: Check WD inside statement-level expressions in contract blocks!
            this.lowerContractExprImpl(stmt.expr, localEnv, pathCond, emitWd, overrideModName, axiomSink);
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
            const invSmt = this.lowerContractExpr(
              structDef.decl.invariants[i]!,
              new Map([["self", structExpr]]),
              pathCond,
              structDef.moduleName,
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
            return this.smtValuesEqual(a, b, leftTy);
          case "!=":
            return smtNot(this.smtValuesEqual(a, b, leftTy));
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
        this.instantiateArrayElementAxioms(arr, idx, elemExpr, arrTy, pathCond, axiomSink);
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
            const invSmt = this.lowerContractExpr(
              domDef.decl.invariants[i]!,
              new Map([["self", args[0]!]]),
              pathCond,
              domDef.moduleName,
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
        return this.lowerTextBuiltin(member, evalContractArgs(), pathCond, axiomSink);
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
        const args = evalContractArgs();
        const arrArgTy = (
          pipedFirst !== null
            ? pipedFirst.ty
            : activeMod.exprTypes.get(
                (expr.args[0] as Exclude<CallArg, { kind: "FoldInvariantArg" }>).value,
              )
        ) as Extract<Ty, { kind: "Array" }>;
        // B8: Check nominal bounds/invariants on `Array.push` / `Array.set` elements in contracts!
        if (emitWd && member === "push" && args.length >= 2) {
          this.emitContractTargetWdVcs(args[1]!, arrArgTy.element, pathCond, expr.span, "contract Array.push value");
        } else if (emitWd && member === "set" && args.length >= 3) {
          this.emitContractTargetWdVcs(args[2]!, arrArgTy.element, pathCond, expr.span, "contract Array.set value");
        }
        return this.lowerArrayBuiltin(member, args, arrArgTy, pathCond, expr.span, !emitWd, axiomSink);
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

      // M8 + P1d: Cross-module qualified imported pure user function calls in contracts (`Lib.h(...)`)!
      const targetMod = resolveModuleByKey(modKey, activeMod, this.programModules);
      if (targetMod !== undefined) {
        const calleeDecl = this.findFnDeclInMod(targetMod, member);
        if (calleeDecl !== null) {
          const args = evalContractArgs();
          return this.lowerPureContractUserCall(targetMod, calleeDecl, args, pathCond, emitWd, expr.span, axiomSink);
        }
      }
    }

    // 3. Pure user function call inside a contract (congruence-preserving uninterpreted fn + ensures axiom!)
    if (expr.callee.kind === "VarExpr") {
      const calleeDecl = this.findFnDeclInMod(activeMod, expr.callee.name);
      if (calleeDecl !== null) {
        const args = evalContractArgs();
        return this.lowerPureContractUserCall(activeMod, calleeDecl, args, pathCond, emitWd, expr.span, axiomSink);
      }
    }

    throw new Error(`VCGen(contract): unsupported call expression`);
  }

  private lowerPureContractUserCall(
    calleeMod: CheckedModule,
    calleeDecl: FnDecl,
    args: readonly SmtExpr[],
    pathCond: readonly SmtExpr[],
    emitWd: boolean,
    span: Span,
    axiomSink: SmtExpr[] | null,
  ): SmtExpr {
    const calleeSig = calleeMod.fnSigs.get(calleeDecl)!;
    const calleeEnv = new Map<string, SmtExpr>();
    for (let i = 0; i < calleeDecl.params.length; i++) {
      calleeEnv.set(calleeDecl.params[i]!.name.name, args[i]!);
    }
    if (emitWd) {
      // R7: Check base rep bounds on args when calling non-`spec` executable functions in contracts!
      // (`spec fn` stays unbounded MathInt/MathDecimal.)
      const skipArgBaseBounds = calleeSig.isContractOnly || calleeDecl.body === null;
      for (let i = 0; i < calleeSig.params.length && i < args.length; i++) {
        this.emitContractTargetWdVcs(
          args[i]!,
          calleeSig.params[i]!.type,
          pathCond,
          span,
          `contract call '${calleeDecl.name.name}' arg '${calleeSig.params[i]!.name}'`,
          skipArgBaseBounds,
        );
      }
      // B1 + R2: Emit callee precondition WD VCs BEFORE pushing callee `ensures` axiom,
      // and guard any nested pure-call `ensures` axioms by `pathCond && req[0..i-1]`!
      const reqGuard: SmtExpr[] = [...pathCond];
      for (let i = 0; i < calleeDecl.requires.length; i++) {
        const reqSmt = this.lowerContractExprPureWithGuard(
          calleeDecl.requires[i]!,
          calleeEnv,
          reqGuard,
          calleeMod.iface.moduleName,
          axiomSink,
        );
        this.emitVc(
          "ContractWD",
          `contract call '${calleeDecl.name.name}' precondition #${i + 1}`,
          pathCond,
          reqSmt,
          span,
        );
        reqGuard.push(reqSmt);
      }
    }
    const paramSorts = calleeSig.params.map((p) => this.smt.ensureSort(p.type));
    const retSort = this.smt.ensureSort(calleeSig.returnType);
    const ufName = this.smt.ensurePureContractFn(
      calleeMod.iface.moduleName,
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
      // B9: Do NOT assert 53-bit executable base-rep bounds on pure contract call return values!
      this.collectValueAssumptions(callExpr, calleeSig.returnType, callAssumptions, new Set(), true);
      const ensEnv = new Map(calleeEnv);
      ensEnv.set("outcome", smtApp(okCtor, callExpr));
      for (const ens of calleeDecl.ensures) {
        callAssumptions.push(this.lowerContractExprPure(ens, ensEnv, calleeMod.iface.moduleName, callAssumptions));
      }
      if (callAssumptions.length > 0) {
        const conj = smtAnd(callAssumptions);
        this.pushNonDefAssumption(
          pathCond.length === 0 ? conj : smtImplies(smtAnd(pathCond), conj),
          axiomSink,
        );
      }
    }
    return callExpr;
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
    priorFails: readonly FailBranch[],
    outerExpr: Expr = expr,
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

    // R5: Look up `outerExpr` (PipeExpr) before `expr`, and fail closed if result type is missing!
    const resTy = this.mod.exprTypes.get(outerExpr) ?? this.mod.exprTypes.get(expr);
    if (resTy === undefined) {
      throw new Error(`VCGen: missing result type for Decimal.${member}`);
    }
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
  private canonicalLambdaKey(
    lam: LambdaExpr,
    arrTy: Extract<Ty, { kind: "Array" }>,
    stripConversions = true,
  ): string {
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
          // Strip transparent domain conversion wrappers `D.from_decimal(x)` / `D.from_int(x)` (UF key only; NEVER for wdKey!)
          if (stripConversions && e.callee.kind === "FieldExpr" && e.callee.target.kind === "PathExpr") {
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
    const sink = axiomSink ?? this.activeAxiomSink;
    this.pushNonDefAssumption(smtEq(app0, smtInt(0n)), sink);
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

    this.emitPrefixSumBaseAxiom(ufName, arrExpr, freeVarExprs, axiomSink);

    // R4: Emit ContractWD for `0 <= count <= len(arr)` on `prefix_sum_by`, AND prove the measure
    // callback `f(arr[k])` is well-defined for a fresh Skolem `0 <= k < count`!
    if (emitWd) {
      if (member === "prefix_sum_by") {
        this.emitVc(
          "ContractWD",
          "contract Array.prefix_sum_by count in bounds [0, len]",
          pathCond,
          smtAnd([smtGe(countExpr, smtInt(0n)), smtLe(countExpr, smtApp(info.lenField, arrExpr))]),
          expr.span,
        );
      }
      // V1: Include serialized captured freeVarExprs AND preserve domain conversions in `wdKey`
      // so `fn(x) => x` never caches/discharges `fn(x) => D.from_int(x)`!
      const wdLamKey = this.canonicalLambdaKey(fnExpr, arrTy, false);
      const wdKey = `${wdLamKey}::${serializeExpr(arrExpr)}::${serializeExpr(countExpr)}::${freeVarExprs.map(serializeExpr).join(",")}::${pathCond.map(serializeExpr).join("&")}`;
      if (!this.checkedPrefixSumWds.has(wdKey)) {
        this.checkedPrefixSumWds.add(wdKey);
        const kName = this.smt.freshName("psum_k");
        this.smt.addDecl({ kind: "DeclareConst", name: kName, sort: SMT_INT });
        const k = smtSym(kName);
        const arrData =
          arrExpr.kind === "App" && arrExpr.op === info.mkCtor && arrExpr.args.length === 2
            ? arrExpr.args[1]!
            : smtApp(info.dataField, arrExpr);
        const elemExpr = smtSelect(arrData, k);
        const elemAxioms: SmtExpr[] = [];
        this.instantiateArrayDataReadAxioms(arrData, k, arrTy.element, [], elemAxioms);
        const lamEnv = new Map(env);
        const pName = fnExpr.params[0]?.name.name;
        if (pName !== undefined && pName !== "_") lamEnv.set(pName, elemExpr);
        const wdPath = [...pathCond, smtGe(k, smtInt(0n)), smtLt(k, countExpr), ...elemAxioms];
        this.lowerContractExprImpl(fnExpr.body, lamEnv, wdPath, true, overrideModName, axiomSink);
      }
    }

    if (this.activePrefixUses !== null) {
      this.activePrefixUses.push({
        ufName,
        arrExpr,
        arrTy,
        countExpr,
        usePathCond: [...pathCond],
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
    priorFails: readonly FailBranch[],
    outerExpr: Expr = expr,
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

    const foldResTy = this.mod.exprTypes.get(outerExpr) ?? this.mod.exprTypes.get(expr);
    if (foldResTy === undefined) {
      throw new Error("VCGen: missing result type for Array.fold");
    }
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
    // R3: Only assume element well-formedness when `arrVal` is backed by a proven `knownWf` array!
    // Never assume freshly constructed literal elements like `[x + x]` already satisfy nominal bounds.
    const arrDataExpr =
      arrVal.kind === "App" && arrVal.op === arrInfo.mkCtor && arrVal.args.length === 2
        ? arrVal.args[1]!
        : smtApp(arrInfo.dataField, arrVal);
    this.instantiateArrayDataReadAxioms(arrDataExpr, iExpr, arrTy.element, [], stepAssumptions);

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
          // V2: Guard step recurrence AND callback axioms by `i < countExpr` (and active path + array bounds)!
          const emittedStepKeys = new Set<string>();
          const indGuardWithAxioms: SmtExpr[] = [...stepOut.normalGuard];
          for (const use of prefixUses) {
            const key = `${use.ufName}::${serializeExpr(use.arrExpr)}::${serializeExpr(use.countExpr)}::${use.freeVarExprs.map(serializeExpr).join(",")}`;
            if (emittedStepKeys.has(key)) continue;
            emittedStepKeys.add(key);

            const useArrInfo = this.smt.ensureArrayInfo(use.arrTy.element);
            const useElem = smtSelect(smtApp(useArrInfo.dataField, use.arrExpr), iExpr);
            const sameArr = serializeExpr(use.arrExpr) === serializeExpr(arrVal);
            const inUseBounds = smtAnd([
              smtGe(iExpr, smtInt(0n)),
              smtLt(iExpr, smtApp(useArrInfo.lenField, use.arrExpr)),
            ]);
            const stepGuardConds: SmtExpr[] = [smtLt(iExpr, use.countExpr)];
            if (!sameArr) stepGuardConds.push(inUseBounds);
            for (const pg of use.usePathCond) {
              stepGuardConds.push(pg);
            }
            const termAssumptions: SmtExpr[] = [];
            const useArrData =
              use.arrExpr.kind === "App" &&
              use.arrExpr.op === useArrInfo.mkCtor &&
              use.arrExpr.args.length === 2
                ? use.arrExpr.args[1]!
                : smtApp(useArrInfo.dataField, use.arrExpr);
            this.instantiateArrayDataReadAxioms(useArrData, iExpr, use.arrTy.element, [], termAssumptions);
            const lamEnv = new Map<string, SmtExpr>();
            for (let fi = 0; fi < use.freeVarNames.length; fi++) {
              lamEnv.set(use.freeVarNames[fi]!, use.freeVarExprs[fi]!);
            }
            const pName = use.lambda.params[0]!.name.name;
            if (pName !== "_") lamEnv.set(pName, useElem);
            const termAxioms: SmtExpr[] = [];
            const termExpr = this.lowerContractExprPureWithGuard(
              use.lambda.body,
              lamEnv,
              stepGuardConds,
              use.activeMod.iface.moduleName,
              termAxioms,
            );
            const sumI = smtApp(use.ufName, use.arrExpr, iExpr, ...use.freeVarExprs);
            const sumNext = smtApp(use.ufName, use.arrExpr, smtAdd(iExpr, smtInt(1n)), ...use.freeVarExprs);
            const stepEq = smtEq(sumNext, smtAdd(sumI, termExpr));
            indGuardWithAxioms.push(
              smtImplies(smtAnd(stepGuardConds), smtAnd([...termAssumptions, ...termAxioms, stepEq])),
            );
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
    this.knownWfSyms.add(resName);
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
      this.pushNonDefAssumption(
        curGuard.length === 0 ? conj : smtImplies(smtAnd(curGuard), conj),
        this.extraAssumptions,
      );
    }

    return { normalVal: resSym, normalGuard: curGuard, failBranches: allFails };
  }

  private lowerTextBuiltin(
    member: string,
    args: readonly SmtExpr[],
    pathCond: readonly SmtExpr[] = [],
    axiomSink: SmtExpr[] | null = this.activeAxiomSink,
  ): SmtExpr {
    if (member === "is_empty") {
      this.smt.ensureTextIsEmpty();
      const arg = args[0]!;
      const res = smtApp("taut_text_is_empty", arg);
      if (this.smt.recordTextIsEmptyArg(arg) && axiomSink !== null) {
        this.emitTextEmptyLenLink(arg, pathCond, axiomSink);
      }
      return res;
    }
    if (member === "utf16_len" || member === "utf8_byte_len" || member === "scalar_count") {
      const fnName = `taut_text_${member}`;
      this.smt.ensureTextLenFn(fnName);
      const arg = args[0]!;
      const res = smtApp(fnName, arg);
      // M3: Ground non-negativity axiom so `requires Text.utf16_len(x) < 0` is caught as Vacuous!
      if (axiomSink !== null) {
        const ax = smtGe(res, smtInt(0n));
        this.pushNonDefAssumption(pathCond.length === 0 ? ax : smtImplies(smtAnd(pathCond), ax), axiomSink);
        if (member === "utf16_len" && this.smt.recordTextUtf16LenArg(arg)) {
          this.emitTextEmptyLenLink(arg, pathCond, axiomSink);
        }
      }
      return res;
    }
    throw new Error(`VCGen: unsupported Text.${member}`);
  }

  /** P1b: Assert ground `Text.is_empty(x) <=> Text.utf16_len(x) == 0` when both appear on `x`. */
  private emitTextEmptyLenLink(
    arg: SmtExpr,
    pathCond: readonly SmtExpr[],
    axiomSink: SmtExpr[],
  ): void {
    const key = serializeExpr(arg);
    let seen = this.textEmptyLenLinkedBySink.get(axiomSink);
    if (seen === undefined) {
      seen = new Set<string>();
      this.textEmptyLenLinkedBySink.set(axiomSink, seen);
    }
    if (seen.has(key)) return;
    seen.add(key);
    const link = smtEq(
      smtApp("taut_text_is_empty", arg),
      smtEq(smtApp("taut_text_utf16_len", arg), smtInt(0n)),
    );
    this.pushNonDefAssumption(link, axiomSink);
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
        this.instantiateArrayElementAxioms(args[0]!, args[1]!, elemExpr, arrTy, pathCond, axiomSink);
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
        const dataB = smtApp(info.dataField, args[1]!);
        if (!pureNoVc) {
          this.emitVc(
            "ArrayMaxLen",
            `Array.concat requires len(xs) + len(ys) <= Array.MAX_LEN (${ARRAY_MAX_LEN})`,
            pathCond,
            smtLe(smtAdd(lenA, lenB), smtInt(BigInt(ARRAY_MAX_LEN))),
            span,
          );
        }
        // M8: Unroll constant-length literal concatenations directly (pure QF_LIA!), else emit exact `forall` axiom!
        const litA = this.tryExtractConstArray(args[0]!, info);
        const litB = this.tryExtractConstArray(args[1]!, info);
        if (litA !== null && litB !== null && litA.length + litB.length <= 32) {
          const baseName = this.smt.freshName("concat_data");
          this.smt.addDecl({
            kind: "DeclareConst",
            name: baseName,
            sort: smtArraySort(SMT_INT, info.elemSort),
          });
          let dataExpr: SmtExpr = smtSym(baseName);
          for (let i = 0; i < litA.length; i++) {
            dataExpr = smtStore(dataExpr, smtInt(i), litA[i]!);
          }
          for (let j = 0; j < litB.length; j++) {
            dataExpr = smtStore(dataExpr, smtInt(litA.length + j), litB[j]!);
          }
          return smtApp(info.mkCtor, smtInt(litA.length + litB.length), dataExpr);
        }
        const resName = this.smt.freshName("concat_data");
        this.smt.addDecl({
          kind: "DeclareConst",
          name: resName,
          sort: smtArraySort(SMT_INT, info.elemSort),
        });
        const resData = smtSym(resName);
        if (axiomSink !== null) {
          const idxName = this.smt.freshName("ci");
          const ci = smtSym(idxName);
          const totalLen = smtAdd(lenA, lenB);
          const ax = smtForall(
            [{ name: idxName, sort: SMT_INT }],
            smtImplies(
              smtAnd([smtGe(ci, smtInt(0n)), smtLt(ci, totalLen)]),
              smtEq(
                smtSelect(resData, ci),
                smtIte(smtLt(ci, lenA), smtSelect(dataA, ci), smtSelect(dataB, smtSub(ci, lenA))),
              ),
            ),
          );
          this.pushNonDefAssumption(pathCond.length === 0 ? ax : smtImplies(smtAnd(pathCond), ax), axiomSink);
        }
        return smtApp(info.mkCtor, smtAdd(lenA, lenB), resData);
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
      // B7: Emit path-sensitive ContractWD VCs for domain invariants!
      for (let i = 0; i < domDef.decl.invariants.length; i++) {
        const invSmt = this.lowerContractExpr(
          domDef.decl.invariants[i]!,
          new Map([["self", val]]),
          pathCond,
          domDef.moduleName,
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
    // B7: Emit path-sensitive ContractWD VCs for domain invariants!
    for (let i = 0; i < domDef.decl.invariants.length; i++) {
      const invSmt = this.lowerContractExpr(
        domDef.decl.invariants[i]!,
        new Map([["self", val]]),
        pathCond,
        domDef.moduleName,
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
    // B7: Emit path-sensitive ContractWD VCs for struct invariants!
    for (let i = 0; i < structDef.decl.invariants.length; i++) {
      const invSmt = this.lowerContractExpr(
        structDef.decl.invariants[i]!,
        new Map([["self", structVal]]),
        pathCond,
        structDef.moduleName,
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
    const targetMod = resolveModuleByKey(modPath, activeMod, this.programModules);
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
   * M6: Lifts a single `Error` or subset `ErrorSet` value into ANY target `Error` or `ErrorSet` sort
   * by reconstructing every variant via `ite(is_srcCtor(errVal), dstCtor(fields...), ...)`.
   */
  private liftErrorToErrorSort(errVal: SmtExpr, srcTy: Ty, dstTy: Ty): SmtExpr {
    if (this.smt.tyKey(srcTy) === this.smt.tyKey(dstTy)) {
      return errVal;
    }
    if (
      (dstTy.kind !== "Error" && dstTy.kind !== "ErrorSet") ||
      (srcTy.kind !== "Error" && srcTy.kind !== "ErrorSet")
    ) {
      return errVal;
    }

    const srcDt = this.smt.getDatatypeInfo(srcTy);
    const dstDt = this.smt.getDatatypeInfo(dstTy);
    const srcErrors: readonly ErrorTy[] = srcTy.kind === "Error" ? [srcTy] : srcTy.errors;

    const cases: { readonly test: SmtExpr; readonly lifted: SmtExpr }[] = [];
    for (const e of srcErrors) {
      const eDef = this.programModules.get(e.moduleName)?.iface.errors.get(e.name);
      if (eDef === undefined) continue;
      for (const [vName] of eDef.variants) {
        const srcKey = this.smt.variantCtorKey(srcTy, e.moduleName, e.name, vName);
        const dstKey = this.smt.variantCtorKey(dstTy, e.moduleName, e.name, vName);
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
    case "LiteralPat": {
      const lit = pat.literal;
      if (lit.kind === "Int") return `Int(${lit.negative ? "-" : ""}${lit.raw})`;
      if (lit.kind === "Decimal") return `Dec(${lit.negative ? "-" : ""}${lit.raw})`;
      if (lit.kind === "Bool") return `Bool(${lit.value})`;
      return `Str(${JSON.stringify(lit.value)})`;
    }
    case "TuplePat":
      return `(tup ${pat.elements.map(normalizePatternCanonical).join(" ")})`;
    case "RecordPat":
      return `(rec ${pat.fields.map((f) => `${f.name.name}:${normalizePatternCanonical(f.pattern)}`).join(" ")}${pat.hasRest ? " .." : ""})`;
    case "OrPat":
      return `(or ${pat.alternatives.map(normalizePatternCanonical).join(" ")})`;
    case "ConstructorPat": {
      const pName = pat.path.segments.map((s) => s.name).join(".");
      if (pat.payload === null) return `(ctor ${pName})`;
      if (pat.payload.kind === "Tuple") {
        return `(ctor ${pName} ${pat.payload.args.map(normalizePatternCanonical).join(" ")})`;
      }
      return `(ctor ${pName} {${pat.payload.fields.map((f) => `${f.name.name}:${normalizePatternCanonical(f.pattern)}`).join(" ")}${pat.payload.hasRest ? " .." : ""}})`;
    }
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
    case "MatchExpr": {
      const scrut = normalizeExprCanonical(expr.scrutinee);
      const arms = expr.arms
        .map((a) => `(${normalizePatternCanonical(a.pattern)} => ${normalizeExprCanonical(a.body)})`)
        .join(" ");
      return `(match ${scrut} ${arms})`;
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
  const canonicalOkWrappedBody = `(call Path(Ok) ${normalizeExprCanonical(fnDecl.body)})`;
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
      if (canonicalSpec === canonicalBody || canonicalSpec === canonicalOkWrappedBody) {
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

function splitSexprTopArgs(expr: string): { readonly head: string; readonly args: string[] } | null {
  const trimmed = expr.trim();
  if (!trimmed.startsWith("(") || !trimmed.endsWith(")")) return null;
  const inner = trimmed.slice(1, -1).trim();
  const parts: string[] = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /\s/.test(inner[i]!)) i++;
    if (i >= inner.length) break;
    if (inner[i] === "(") {
      let depth = 0;
      const start = i;
      while (i < inner.length) {
        if (inner[i] === "(") depth++;
        else if (inner[i] === ")") {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        i++;
      }
      parts.push(inner.slice(start, i));
    } else {
      const start = i;
      while (i < inner.length && !/\s/.test(inner[i]!)) i++;
      parts.push(inner.slice(start, i));
    }
  }
  if (parts.length === 0) return null;
  return { head: parts[0]!, args: parts.slice(1) };
}

function collectTermDiffs(a: string, b: string, path: string, out: string[]): void {
  if (a === b) return;
  const pa = splitSexprTopArgs(a);
  const pb = splitSexprTopArgs(b);
  if (pa !== null && pb !== null && pa.head === pb.head && pa.args.length === pb.args.length) {
    for (let i = 0; i < pa.args.length; i++) {
      collectTermDiffs(pa.args[i]!, pb.args[i]!, `${path}.field${i}`, out);
    }
    return;
  }
  out.push(`${path} differs (${a} vs ${b})`);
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
  } else {
    const p1 = splitSexprTopArgs(o1);
    const p2 = splitSexprTopArgs(o2);
    if (p1 !== null && p2 !== null && p1.head === p2.head && p1.args.length === p2.args.length) {
      const label = o1IsOk ? "Ok" : "Fail";
      collectTermDiffs(p1.args[0]!, p2.args[0]!, label, diffs);
    }
    if (diffs.length === 0) {
      diffs.push(
        o1IsOk
          ? `Ok payload under-determined (outcome_1=${o1}, outcome_2=${o2})`
          : `Fail outcome under-determined (outcome_1=${o1}, outcome_2=${o2})`,
      );
    }
  }
  return diffs;
}

// ============================================================================
// B10: Call-Graph Extraction, Recursion/Termination Check, & Transitive Provenance
// ============================================================================

/** P1d: Resolves either a full module path (`Demo.Lib`) or an unambiguous imported short alias (`Lib`). */
function resolveModuleByKey(
  modKey: string,
  activeMod: CheckedModule,
  programModules: ReadonlyMap<string, CheckedModule>,
): CheckedModule | undefined {
  const exact = programModules.get(modKey);
  if (exact !== undefined) return exact;
  let found: CheckedModule | undefined;
  for (const imp of activeMod.module.imports) {
    const segs = imp.path.segments.map((s) => s.name);
    if (segs.length === 0) continue;
    const impFull = segs.join(".");
    const impLeaf = segs[segs.length - 1]!;
    let candidateName: string | null = null;
    if (modKey === impLeaf) {
      candidateName = impFull;
    } else if (modKey.startsWith(`${impLeaf}.`)) {
      candidateName = impFull + modKey.slice(impLeaf.length);
    }
    if (candidateName !== null) {
      const candidate = programModules.get(candidateName);
      if (candidate !== undefined) {
        if (found !== undefined && found !== candidate) return undefined;
        found = candidate;
      }
    }
  }
  return found;
}

/** Shared full canonical semantic `Ty` key (never erases domains or collapses generic args). */
function computeSemanticTyKey(ty: Ty, cache?: WeakMap<Ty, string>): string {
  if (cache !== undefined) {
    const cached = cache.get(ty);
    if (cached !== undefined) return cached;
  }
  const rec = (t: Ty): string => computeSemanticTyKey(t, cache);
  let res: string;
  switch (ty.kind) {
    case "Int":
    case "Int32":
    case "BigInt":
    case "WrapInt32":
    case "Float64":
    case "FiniteFloat":
    case "Bool":
    case "Text":
    case "Unit":
    case "Never":
    case "RoundingMode":
      res = ty.kind;
      break;
    case "Decimal53":
      res = `Decimal53(${ty.scale})`;
      break;
    case "DecimalBig":
      res = `DecimalBig(${ty.scale})`;
      break;
    case "Domain":
      res = `Domain(${ty.moduleName}.${ty.name}:${ty.unnarrowed ? "u" : "n"}:${ty.min}..${ty.max})`;
      break;
    case "Opaque":
      res = `Opaque(${ty.moduleName}.${ty.name}(${ty.args.map(rec).join(",")}))`;
      break;
    case "Struct":
      res = `Struct(${ty.moduleName}.${ty.name}(${ty.args.map(rec).join(",")}))`;
      break;
    case "Adt":
      res = `Adt(${ty.moduleName}.${ty.name}(${ty.args.map(rec).join(",")}))`;
      break;
    case "Error":
      res = `Error(${ty.moduleName}.${ty.name})`;
      break;
    case "ErrorSet":
      res = `ErrorSet(${ty.errors.map((e) => `${e.moduleName}.${e.name}`).sort().join("|")})`;
      break;
    case "Tuple":
      res = `Tuple${ty.elements.length}(${ty.elements.map(rec).join(",")})`;
      break;
    case "Array":
      res = `Array(${rec(ty.element)})`;
      break;
    case "Record": {
      const keys = [...ty.fields.keys()].sort();
      res = `Record{${keys.map((k) => `${k}:${rec(ty.fields.get(k)!)}`).join(",")}}`;
      break;
    }
    default:
      res = `Ty(${ty.kind})`;
      break;
  }
  if (cache !== undefined) cache.set(ty, res);
  return res;
}

function collectTypeInvariantCallees(
  ty: Ty | undefined,
  programModules: ReadonlyMap<string, CheckedModule>,
  out: Set<string>,
  visitedTypes: Set<string>,
): void {
  if (ty === undefined) return;
  switch (ty.kind) {
    case "Tuple":
      for (const e of ty.elements) collectTypeInvariantCallees(e, programModules, out, visitedTypes);
      return;
    case "Record":
      for (const ft of ty.fields.values()) collectTypeInvariantCallees(ft, programModules, out, visitedTypes);
      return;
    case "Array":
      collectTypeInvariantCallees(ty.element, programModules, out, visitedTypes);
      return;
    case "ErrorSet":
      for (const err of ty.errors) collectTypeInvariantCallees(err, programModules, out, visitedTypes);
      return;
    case "Domain":
    case "Opaque":
    case "Struct":
    case "Adt":
    case "Error":
      break;
    default:
      return;
  }
  const key = computeSemanticTyKey(ty);
  if (visitedTypes.has(key)) return;
  visitedTypes.add(key);

  if (ty.kind === "Domain") {
    const ownerMod = programModules.get(ty.moduleName);
    const def = ownerMod?.iface.domains.get(ty.name);
    if (ownerMod !== undefined && def !== undefined) {
      for (const inv of def.decl.invariants) {
        collectExprCallees(inv, ownerMod, programModules, out, visitedTypes);
      }
    }
    return;
  }
  if (ty.kind === "Opaque") {
    const ownerMod = programModules.get(ty.moduleName);
    const def = ownerMod?.iface.opaques.get(ty.name);
    if (ownerMod !== undefined && def !== undefined) {
      if (def.baseType !== null) {
        const subst = makeTypeSubst(def.typeParams, ty.args);
        collectTypeInvariantCallees(substituteTy(def.baseType, subst), programModules, out, visitedTypes);
      }
      for (const inv of def.decl.invariants) {
        collectExprCallees(inv, ownerMod, programModules, out, visitedTypes);
      }
    }
    return;
  }
  if (ty.kind === "Struct") {
    const ownerMod = programModules.get(ty.moduleName);
    const def = ownerMod?.iface.structs.get(ty.name);
    if (ownerMod !== undefined && def !== undefined) {
      const subst = makeTypeSubst(def.typeParams, ty.args);
      for (const fName of def.fieldOrder) {
        collectTypeInvariantCallees(
          substituteTy(def.fields.get(fName)!, subst),
          programModules,
          out,
          visitedTypes,
        );
      }
      for (const inv of def.decl.invariants) {
        collectExprCallees(inv, ownerMod, programModules, out, visitedTypes);
      }
    }
    return;
  }
  if (ty.kind === "Adt") {
    const ownerMod = programModules.get(ty.moduleName);
    const def = ownerMod?.iface.adts.get(ty.name);
    if (ownerMod !== undefined && def !== undefined) {
      const subst = makeTypeSubst(def.typeParams, ty.args);
      for (const v of def.variants.values()) {
        if (v.kind === "Tuple") {
          for (const t of v.types) {
            collectTypeInvariantCallees(substituteTy(t, subst), programModules, out, visitedTypes);
          }
        } else if (v.kind === "Record") {
          for (const t of v.fields.values()) {
            collectTypeInvariantCallees(substituteTy(t, subst), programModules, out, visitedTypes);
          }
        }
      }
    }
    return;
  }
  if (ty.kind === "Error") {
    const ownerMod = programModules.get(ty.moduleName);
    const def = ownerMod?.iface.errors.get(ty.name);
    if (ownerMod !== undefined && def !== undefined) {
      for (const v of def.variants.values()) {
        if (v.kind === "Tuple") {
          for (const t of v.types) collectTypeInvariantCallees(t, programModules, out, visitedTypes);
        } else if (v.kind === "Record") {
          for (const t of v.fields.values()) collectTypeInvariantCallees(t, programModules, out, visitedTypes);
        }
      }
    }
  }
}

function collectExprCallees(
  expr: Expr,
  mod: CheckedModule,
  programModules: ReadonlyMap<string, CheckedModule>,
  out: Set<string>,
  visitedTypes = new Set<string>(),
): void {
  const visit = (node: Expr): void => {
    collectTypeInvariantCallees(mod.exprTypes.get(node), programModules, out, visitedTypes);
    switch (node.kind) {
      case "CallExpr": {
        const callee = node.callee;
        if (callee.kind === "VarExpr") {
          const localDecl = mod.module.decls.find(
            (d): d is FnDecl => d.kind === "FnDecl" && d.name.name === callee.name,
          );
          if (localDecl !== undefined) {
            out.add(`${mod.iface.moduleName}.${localDecl.name.name}`);
          }
        } else if (callee.kind === "FieldExpr" && callee.target.kind === "PathExpr") {
          const modKey = callee.target.path.segments.map((s) => s.name).join(".");
          const member = callee.field.name;
          const targetMod = resolveModuleByKey(modKey, mod, programModules);
          if (targetMod !== undefined) {
            const targetDecl = targetMod.module.decls.find(
              (d): d is FnDecl => d.kind === "FnDecl" && d.name.name === member,
            );
            if (targetDecl !== undefined) {
              out.add(`${targetMod.iface.moduleName}.${targetDecl.name.name}`);
            }
          }
        } else {
          visit(callee);
        }
        for (const a of node.args) {
          if (a.kind === "FoldInvariantArg") visit(a.body);
          else visit(a.value);
        }
        return;
      }
      case "ParenExpr":
        visit(node.inner);
        return;
      case "BlockExpr":
        for (const s of node.stmts) {
          if (s.kind === "LetStmt") visit(s.value);
          else visit(s.expr);
        }
        if (node.tail !== null) visit(node.tail);
        return;
      case "IfExpr":
        visit(node.condition);
        visit(node.thenBranch);
        if (node.elseBranch !== null) visit(node.elseBranch);
        return;
      case "MatchExpr":
        visit(node.scrutinee);
        for (const arm of node.arms) visit(arm.body);
        return;
      case "TryExpr":
        visit(node.body);
        for (const arm of node.arms) visit(arm.body);
        return;
      case "TryPropagateExpr":
        visit(node.target);
        return;
      case "FailExpr":
        visit(node.error);
        return;
      case "UnaryExpr":
        visit(node.operand);
        return;
      case "BinaryExpr":
        visit(node.left);
        visit(node.right);
        return;
      case "PipeExpr":
        visit(node.left);
        visit(node.right);
        return;
      case "FieldExpr":
        visit(node.target);
        return;
      case "TupleIndexExpr":
        visit(node.target);
        return;
      case "IndexExpr":
        visit(node.target);
        visit(node.index);
        return;
      case "TupleExpr":
      case "ArrayExpr":
        for (const e of node.elements) visit(e);
        return;
      case "RecordLitExpr":
        if (node.spread !== null) visit(node.spread);
        for (const f of node.fields) visit(f.value);
        return;
      case "StructLitExpr":
        if (node.spread !== null) visit(node.spread);
        for (const f of node.fields) visit(f.value);
        return;
      case "LambdaExpr":
        visit(node.body);
        return;
      default:
        return;
    }
  };
  visit(expr);
}

function getDirectCallees(
  mod: CheckedModule,
  fnDecl: FnDecl,
  programModules: ReadonlyMap<string, CheckedModule>,
): Set<string> {
  const out = new Set<string>();
  const visitedTypes = new Set<string>();
  const fnSig = mod.fnSigs.get(fnDecl);
  if (fnSig !== undefined) {
    for (const p of fnSig.params) {
      collectTypeInvariantCallees(p.type, programModules, out, visitedTypes);
    }
    collectTypeInvariantCallees(fnSig.returnType, programModules, out, visitedTypes);
    for (const f of fnSig.fails) {
      collectTypeInvariantCallees(f, programModules, out, visitedTypes);
    }
  }
  for (const r of fnDecl.requires) collectExprCallees(r, mod, programModules, out, visitedTypes);
  for (const e of fnDecl.ensures) collectExprCallees(e, mod, programModules, out, visitedTypes);
  if (fnDecl.body !== null) collectExprCallees(fnDecl.body, mod, programModules, out, visitedTypes);
  return out;
}

function buildProgramCallGraph(
  programModules: ReadonlyMap<string, CheckedModule>,
): Map<string, Set<string>> {
  const graph = new Map<string, Set<string>>();
  for (const [modName, mod] of programModules) {
    for (const decl of mod.module.decls) {
      if (decl.kind === "FnDecl") {
        graph.set(`${modName}.${decl.name.name}`, getDirectCallees(mod, decl, programModules));
      }
    }
  }
  return graph;
}

function isFnInRecursionCycle(
  qualifiedName: string,
  graph: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  const direct = graph.get(qualifiedName);
  if (direct === undefined || direct.size === 0) return false;
  const stack = [...direct];
  const visited = new Set<string>();
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === qualifiedName) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const next = graph.get(cur);
    if (next !== undefined) {
      for (const n of next) stack.push(n);
    }
  }
  return false;
}

function collectTransitiveCallees(
  qualifiedName: string,
  graph: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> {
  const deps = new Set<string>();
  const stack = [...(graph.get(qualifiedName) ?? [])];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === qualifiedName || deps.has(cur)) continue;
    deps.add(cur);
    const next = graph.get(cur);
    if (next !== undefined) {
      for (const n of next) stack.push(n);
    }
  }
  return deps;
}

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

// ============================================================================
// A5 Support: Pure-TS Span-Free Canonical Source Hashes (Zero Node Deps)
// ============================================================================

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function pureSha256Hex(input: string): string {
  const utf8 = new TextEncoder().encode(input);
  const bitLen = utf8.length * 8;
  const paddedLen = Math.ceil((utf8.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(utf8);
  buf[utf8.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((v) => v.toString(16).padStart(8, "0")).join("");
}

function canonicalSpanFreeJson(value: unknown): string {
  return JSON.stringify(value, (k, v) => {
    if (k === "span") return undefined;
    if (typeof v === "bigint") return { $bigint: v.toString() };
    if (v !== null && typeof v === "object" && !Array.isArray(v)) {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(v as Record<string, unknown>).sort()) {
        sorted[key] = (v as Record<string, unknown>)[key];
      }
      return sorted;
    }
    return v;
  });
}

/** A5: Computes span-free canonical SHA-256 hashes of `fnDecl.body` and contract clauses/signature. */
export function computeFnSourceHashes(fnDecl: FnDecl): {
  readonly sourceBodyHash: string;
  readonly sourceContractsHash: string;
} {
  const sourceBodyHash = pureSha256Hex(canonicalSpanFreeJson(fnDecl.body));
  const sourceContractsHash = pureSha256Hex(
    canonicalSpanFreeJson({
      modifier: fnDecl.modifier,
      isExport: fnDecl.isExport,
      isPub: fnDecl.isPub,
      attrs: fnDecl.attrs,
      params: fnDecl.params,
      returnType: fnDecl.returnType,
      whereBounds: fnDecl.whereBounds,
      fails: fnDecl.fails,
      uses: fnDecl.uses,
      requires: fnDecl.requires,
      ensures: fnDecl.ensures,
      decreases: fnDecl.decreases,
      unspecified: fnDecl.unspecified,
    }),
  );
  return { sourceBodyHash, sourceContractsHash };
}

/** V4: Collects any referenced nominal owner modules missing from `programModules`. */
function collectMissingNominalOwnerModules(
  mod: CheckedModule,
  fnDecl: FnDecl,
  programModules: ReadonlyMap<string, CheckedModule>,
): string[] {
  const missing = new Set<string>();
  const visitedTypes = new Set<string>();

  const visitTy = (ty: Ty | undefined): void => {
    if (ty === undefined) return;
    switch (ty.kind) {
      case "Tuple":
        for (const e of ty.elements) visitTy(e);
        return;
      case "Record":
        for (const ft of ty.fields.values()) visitTy(ft);
        return;
      case "Array":
        visitTy(ty.element);
        return;
      case "ErrorSet":
        for (const err of ty.errors) visitTy(err);
        return;
      case "Domain":
      case "Opaque":
      case "Struct":
      case "Adt":
      case "Error":
        break;
      default:
        return;
    }
    const key = computeSemanticTyKey(ty);
    if (visitedTypes.has(key)) return;
    visitedTypes.add(key);

    // V4: Always recurse into `ty.args` on `Core.*` generic wrappers (e.g. `Outcome(Lib.D, Int)`, `Array(Lib.D)`)!
    if (ty.moduleName === "Core" || ty.moduleName.startsWith("Core.")) {
      if (ty.kind === "Opaque" || ty.kind === "Struct" || ty.kind === "Adt") {
        for (const a of ty.args) visitTy(a);
      }
      return;
    }
    const ownerMod = programModules.get(ty.moduleName);
    if (ownerMod === undefined) {
      missing.add(ty.moduleName);
      return;
    }
    if (ty.kind === "Domain") {
      const def = ownerMod.iface.domains.get(ty.name);
      if (def !== undefined) {
        for (const inv of def.decl.invariants) visitExpr(inv, ownerMod);
      }
      return;
    }
    if (ty.kind === "Opaque") {
      const def = ownerMod.iface.opaques.get(ty.name);
      if (def !== undefined) {
        if (def.baseType !== null) {
          visitTy(substituteTy(def.baseType, makeTypeSubst(def.typeParams, ty.args)));
        }
        for (const inv of def.decl.invariants) visitExpr(inv, ownerMod);
      }
      return;
    }
    if (ty.kind === "Struct") {
      const def = ownerMod.iface.structs.get(ty.name);
      if (def !== undefined) {
        const subst = makeTypeSubst(def.typeParams, ty.args);
        for (const fName of def.fieldOrder) visitTy(substituteTy(def.fields.get(fName)!, subst));
        for (const inv of def.decl.invariants) visitExpr(inv, ownerMod);
      }
      return;
    }
    if (ty.kind === "Adt") {
      const def = ownerMod.iface.adts.get(ty.name);
      if (def !== undefined) {
        const subst = makeTypeSubst(def.typeParams, ty.args);
        for (const v of def.variants.values()) {
          if (v.kind === "Tuple") {
            for (const t of v.types) visitTy(substituteTy(t, subst));
          } else if (v.kind === "Record") {
            for (const t of v.fields.values()) visitTy(substituteTy(t, subst));
          }
        }
      }
      return;
    }
    if (ty.kind === "Error") {
      const def = ownerMod.iface.errors.get(ty.name);
      if (def !== undefined) {
        for (const v of def.variants.values()) {
          if (v.kind === "Tuple") {
            for (const t of v.types) visitTy(t);
          } else if (v.kind === "Record") {
            for (const t of v.fields.values()) visitTy(t);
          }
        }
      }
    }
  };

  const visitExpr = (node: Expr, activeMod: CheckedModule): void => {
    visitTy(activeMod.exprTypes.get(node));
    switch (node.kind) {
      case "CallExpr":
        visitExpr(node.callee, activeMod);
        for (const a of node.args) {
          if (a.kind === "FoldInvariantArg") visitExpr(a.body, activeMod);
          else visitExpr(a.value, activeMod);
        }
        return;
      case "ParenExpr":
        visitExpr(node.inner, activeMod);
        return;
      case "BlockExpr":
        for (const s of node.stmts) {
          if (s.kind === "LetStmt") {
            visitTy(activeMod.letTypes?.get(s));
            visitExpr(s.value, activeMod);
          } else {
            visitExpr(s.expr, activeMod);
          }
        }
        if (node.tail !== null) visitExpr(node.tail, activeMod);
        return;
      case "IfExpr":
        visitExpr(node.condition, activeMod);
        visitExpr(node.thenBranch, activeMod);
        if (node.elseBranch !== null) visitExpr(node.elseBranch, activeMod);
        return;
      case "MatchExpr":
        visitExpr(node.scrutinee, activeMod);
        for (const arm of node.arms) visitExpr(arm.body, activeMod);
        return;
      case "TryExpr":
        visitExpr(node.body, activeMod);
        for (const arm of node.arms) visitExpr(arm.body, activeMod);
        return;
      case "TryPropagateExpr":
        visitExpr(node.target, activeMod);
        return;
      case "FailExpr":
        visitExpr(node.error, activeMod);
        return;
      case "UnaryExpr":
        visitExpr(node.operand, activeMod);
        return;
      case "BinaryExpr":
        visitExpr(node.left, activeMod);
        visitExpr(node.right, activeMod);
        return;
      case "PipeExpr":
        visitExpr(node.left, activeMod);
        visitExpr(node.right, activeMod);
        return;
      case "FieldExpr":
      case "TupleIndexExpr":
        visitExpr(node.target, activeMod);
        return;
      case "IndexExpr":
        visitExpr(node.target, activeMod);
        visitExpr(node.index, activeMod);
        return;
      case "TupleExpr":
      case "ArrayExpr":
        for (const e of node.elements) visitExpr(e, activeMod);
        return;
      case "RecordLitExpr":
      case "StructLitExpr":
        if (node.spread !== null) visitExpr(node.spread, activeMod);
        for (const f of node.fields) visitExpr(f.value, activeMod);
        return;
      case "LambdaExpr":
        visitExpr(node.body, activeMod);
        return;
      default:
        return;
    }
  };

  const fnSig = mod.fnSigs.get(fnDecl);
  if (fnSig !== undefined) {
    for (const p of fnSig.params) visitTy(p.type);
    visitTy(fnSig.returnType);
    for (const f of fnSig.fails) visitTy(f);
  }
  for (const r of fnDecl.requires) visitExpr(r, mod);
  for (const e of fnDecl.ensures) visitExpr(e, mod);
  if (fnDecl.body !== null) visitExpr(fnDecl.body, mod);
  return [...missing].sort();
}

/** Verifies a single function in a `CheckedModule` using Z3 (fresh `(reset)` per VC). */
export async function verifyFunction(
  checkedMod: CheckedModule,
  fnName: string,
  options: VerifyOptions = {},
  extraModules: ReadonlyMap<string, CheckedModule> = new Map(),
  sharedSession?: Z3Session | undefined,
  internalOpts?: {
    readonly callGraph?: ReadonlyMap<string, ReadonlySet<string>>;
    readonly skipStandaloneDepCheck?: boolean;
    readonly localStatusMemo?: Map<string, FnVerificationStatus>;
  },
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
      const q: Z3Query = { id: vc.id, smtBody: vc.smtBody, wantModel: wantModelOnSat, rlimit };
      const r = await session.check(q);
      return toVcCheckResult(vc, r);
    };

    // B10 + Perf #4: Reuse precomputed call graph when provided; check direct/mutual recursion!
    const callGraph = internalOpts?.callGraph ?? buildProgramCallGraph(programModules);
    const qualifiedName = `${checkedMod.iface.moduleName}.${fnName}`;
    const isRecursive = isFnInRecursionCycle(qualifiedName, callGraph);

    const vacuity = await runOne(bundle.vacuityVc, false);
    const okReachable = await runOne(bundle.okReachableVc, false);

    // Perf P1: Batch compatible safety/WD/postcondition VCs sharing identical temporal epoch snapshot!
    // If the batched conjunction returns `unsat`, ALL VCs in the batch are proved in ONE Z3 query.
    // If `sat` or `unknown`, split to individual queries so every failing VC gets an exact model!
    const vcResultsByIdx = new Map<number, VcCheckResult>();
    const groups = new Map<string, { vc: GeneratedVc; idx: number }[]>();
    for (let i = 0; i < bundle.vcs.length; i++) {
      const vc = bundle.vcs[i]!;
      const bKey = gen.vcBatchKeys.get(vc.id) ?? `solo:${i}`;
      const list = groups.get(bKey);
      if (list === undefined) groups.set(bKey, [{ vc, idx: i }]);
      else list.push({ vc, idx: i });
    }

    for (const [, group] of groups) {
      if (group.length === 1) {
        const { vc, idx } = group[0]!;
        vcResultsByIdx.set(idx, await runOne(vc, true));
        continue;
      }
      const firstMeta = gen.vcMetaById.get(group[0]!.vc.id);
      if (firstMeta === undefined) {
        for (const { vc, idx } of group) {
          vcResultsByIdx.set(idx, await runOne(vc, true));
        }
        continue;
      }
      // Build `not(and(vc1, vc2, ...))` = `or(extra1, extra2, ...)` under shared epoch prefix!
      const disjuncts: SmtExpr[] = [];
      let allHaveMeta = true;
      for (const { vc } of group) {
        const meta = gen.vcMetaById.get(vc.id);
        if (meta === undefined || meta.prefix !== firstMeta.prefix) {
          allHaveMeta = false;
          break;
        }
        disjuncts.push(smtAnd(meta.extraAssertions));
      }
      if (!allHaveMeta) {
        for (const { vc, idx } of group) {
          vcResultsByIdx.set(idx, await runOne(vc, true));
        }
        continue;
      }
      const batchRes = await session.check({
        id: `${fnName}::Batch(${group.length})`,
        smtBody: appendToSerializedPrefix(firstMeta.prefix, [], [smtOr(disjuncts)]),
        wantModel: false,
        rlimit,
      });
      if (batchRes.status === "unsat") {
        const perMs = batchRes.durationMs / group.length;
        for (const { vc, idx } of group) {
          vcResultsByIdx.set(idx, {
            id: vc.id,
            kind: vc.kind,
            description: vc.description,
            passed: true,
            z3Status: "unsat",
            durationMs: perMs,
            model: null,
            rawModel: null,
            errorMessage: null,
          });
        }
      } else {
        // Fall back to individual queries for exact per-VC counterexample models & diagnostics
        for (const { vc, idx } of group) {
          vcResultsByIdx.set(idx, await runOne(vc, true));
        }
      }
    }

    const vcResults: VcCheckResult[] = [];
    for (let i = 0; i < bundle.vcs.length; i++) {
      vcResults.push(vcResultsByIdx.get(i)!);
    }

    if (isRecursive) {
      vcResults.push({
        id: `${fnName}::Termination#1`,
        kind: "Termination",
        description: `recursive function '${fnName}' lacks a proved well-founded termination measure`,
        passed: false,
        z3Status: "unknown",
        durationMs: 0,
        model: null,
        rawModel: null,
        errorMessage: `recursive function '${fnName}' lacks a proved well-founded decreases measure`,
      });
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

    // B1 + M2: propagate ALL solver errors, unknown vacuity, AND unknown determinacy!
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
      okReachable.z3Status === "unknown" ||
      determinacy.status === "Unknown"
    ) {
      status = "Unknown";
    } else if (isCompleteAnnotated && determinacy.status !== "Complete") {
      status = "Underdetermined";
    }

    // V4: Never grant bare `Proved` if any referenced nominal owner module is missing from `programModules`!
    let unverifiedDeps: string[] | undefined;
    if (status === "Proved") {
      const missingOwners = collectMissingNominalOwnerModules(checkedMod, fnDecl, programModules);
      if (missingOwners.length > 0) {
        status = "Unknown";
        unverifiedDeps = missingOwners;
      }
    }

    // R9: Standalone `verifyFunction` must NEVER grant bare `Proved` if any transitive executable
    // callee or invariant helper is unverified, external (no supplied status), or refuted!
    if (!internalOpts?.skipStandaloneDepCheck && status === "Proved") {
      const deps = collectTransitiveCallees(qualifiedName, callGraph);
      const localMemo = internalOpts?.localStatusMemo ?? new Map<string, FnVerificationStatus>();
      localMemo.set(qualifiedName, status);
      const badDeps: string[] = [];
      for (const d of deps) {
        const dotIdx = d.lastIndexOf(".");
        if (dotIdx <= 0) continue;
        const depModName = d.slice(0, dotIdx);
        const depFnName = d.slice(dotIdx + 1);
        const depMod = programModules.get(depModName);
        const depDecl = depMod?.module.decls.find(
          (decl): decl is FnDecl => decl.kind === "FnDecl" && decl.name.name === depFnName,
        );
        if (depDecl === undefined || depDecl.body === null) continue;
        if (depModName === checkedMod.iface.moduleName) {
          let depStatus = localMemo.get(d);
          if (depStatus === undefined) {
            const depReport = await verifyFunction(
              checkedMod,
              depFnName,
              options,
              extraModules,
              session,
              { callGraph, skipStandaloneDepCheck: true, localStatusMemo: localMemo },
            );
            depStatus = depReport.status;
            localMemo.set(d, depStatus);
          }
          if (depStatus !== "Proved") {
            badDeps.push(d);
          }
        } else {
          badDeps.push(d);
        }
      }
      if (badDeps.length > 0) {
        badDeps.sort();
        status = "Unknown";
        unverifiedDeps = badDeps;
      }
    }

    const { sourceBodyHash, sourceContractsHash } = computeFnSourceHashes(fnDecl);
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
      sourceBodyHash,
      sourceContractsHash,
      ...(unverifiedDeps !== undefined ? { unverifiedDeps } : {}),
    };
  } finally {
    if (ownSession) {
      await session.close();
    }
  }
}

/** B10 + R9 + Perf #4: Downgrades callers whose `Proved` result transitively relied on any non-`Proved` or unverified executable callee. */
function applyTransitiveCalleeDowngrade(
  functions: FnVerificationReport[],
  programModules: ReadonlyMap<string, CheckedModule>,
  knownStatuses: Map<string, FnVerificationStatus>,
  callGraph: ReadonlyMap<string, ReadonlySet<string>>,
): FnVerificationReport[] {
  for (const r of functions) {
    knownStatuses.set(`${r.moduleName}.${r.fnName}`, r.status);
  }
  let changed = true;
  const result = [...functions];
  while (changed) {
    changed = false;
    for (let i = 0; i < result.length; i++) {
      const r = result[i]!;
      if (r.status !== "Proved") continue;
      const qual = `${r.moduleName}.${r.fnName}`;
      const deps = collectTransitiveCallees(qual, callGraph);
      const badDeps: string[] = [];
      for (const d of deps) {
        const st = knownStatuses.get(d);
        if (st === "Proved") continue;
        if (st !== undefined) {
          badDeps.push(d);
          continue;
        }
        const dotIdx = d.lastIndexOf(".");
        if (dotIdx > 0) {
          const depMod = programModules.get(d.slice(0, dotIdx));
          const depFnName = d.slice(dotIdx + 1);
          const depDecl = depMod?.module.decls.find(
            (decl): decl is FnDecl => decl.kind === "FnDecl" && decl.name.name === depFnName,
          );
          if (depDecl !== undefined && depDecl.body !== null) {
            badDeps.push(d);
          }
        }
      }
      if (badDeps.length > 0) {
        badDeps.sort();
        knownStatuses.set(qual, "Unknown");
        result[i] = { ...r, status: "Unknown", unverifiedDeps: badDeps };
        changed = true;
      }
    }
  }
  return result;
}

/** Verifies all executable functions in a `CheckedModule` using ONE shared Z3 session (fresh `(reset)` per VC). */
export async function verifyModule(
  checkedMod: CheckedModule,
  options: VerifyOptions = {},
  extraModules: ReadonlyMap<string, CheckedModule> = new Map(),
  sharedSession?: Z3Session | undefined,
  externalStatuses?: Map<string, FnVerificationStatus> | undefined,
  sharedCallGraph?: ReadonlyMap<string, ReadonlySet<string>> | undefined,
): Promise<ModuleVerificationReport> {
  const t0 = performance.now();
  const rlimit = options.rlimit ?? 1_000_000;
  const ownSession = sharedSession === undefined;
  const session = sharedSession ?? new Z3Session({ ...options, defaultRlimit: rlimit });
  const programModules = new Map<string, CheckedModule>(extraModules);
  programModules.set(checkedMod.iface.moduleName, checkedMod);
  const statusMap = externalStatuses ?? new Map<string, FnVerificationStatus>();
  const callGraph = sharedCallGraph ?? buildProgramCallGraph(programModules);
  try {
    let functions: FnVerificationReport[] = [];
    for (const decl of checkedMod.module.decls) {
      if (decl.kind === "FnDecl" && decl.body !== null) {
        functions.push(
          await verifyFunction(checkedMod, decl.name.name, options, extraModules, session, {
            callGraph,
            skipStandaloneDepCheck: true,
          }),
        );
      }
    }
    functions = applyTransitiveCalleeDowngrade(functions, programModules, statusMap, callGraph);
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

/** Verifies all modules in a `CheckedProgram` using ONE shared Z3 session (P2 + B10 transitive evidence + Perf #4 shared call graph). */
export async function verifyProgram(
  program: CheckedProgram,
  options: VerifyOptions = {},
): Promise<Map<string, ModuleVerificationReport>> {
  const reports = new Map<string, ModuleVerificationReport>();
  const rlimit = options.rlimit ?? 1_000_000;
  const session = new Z3Session({ ...options, defaultRlimit: rlimit });
  const statusMap = new Map<string, FnVerificationStatus>();
  const callGraph = buildProgramCallGraph(program.modules);
  try {
    for (const modName of program.order) {
      const mod = program.modules.get(modName)!;
      reports.set(
        modName,
        await verifyModule(mod, options, program.modules, session, statusMap, callGraph),
      );
    }
    return reports;
  } finally {
    await session.close();
  }
}
