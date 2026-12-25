/**
 * Taut Phase 0B — Real Z3 5.5.0 Semantic Contract Differ (`taut audit --diff`).
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §4.5.4.
 *
 * Security-First Auto-Approve Policy:
 * - `[AUTO-APPROVED]` ONLY when:
 *   1. `P_old <=> P_new` (mutual precondition entailment proved in Z3),
 *   2. `Q_old <=> Q_new` (mutual outcome entailment proved in Z3 under `P_old && inv(x) && inv(out)`),
 *   3. `fails_new ⊆ fails_old`, `uses_new ⊆ uses_old`, `inv_old == inv_new`,
 *   4. No `RealmWidened`, `ExposureIncreased`, `RemoteSurfaceChanged`, `LevelDowngraded`,
 *      `EvidenceDowngraded`, `TrustIncreased` (`@unchecked_export`), or `WaiverAdded`,
 *   5. No `UnderdeterminedBodyChange` (if body changed, full-outcome determinacy MUST be proved `Complete`).
 * - Everything else (including `DomainWidened`, `StrictStrengthening`, `PostconditionWeakened`,
 *   `Incomparable`, `Unknown`, `Error`) is **`[BLOCKED]`** requiring CODEOWNERS review!
 */

import type {
  AssuranceLevel,
  BinaryExpr,
  CallArg,
  CallExpr,
  Expr,
  FnDecl,
  IfExpr,
  MatchExpr,
  Pattern,
  Realm,
  StructLitExpr,
  UnaryExpr,
} from "../../0a-kernel/src/ast.ts";
import {
  MAX_INT32_BIG,
  MAX_SAFE_INT_BIG,
  MIN_INT32_BIG,
  MIN_SAFE_INT_BIG,
} from "../../0a-kernel/src/errors.ts";
import type {
  CompiledMatch,
  DecisionTree,
  DomainTy,
  SwitchTest,
  Ty,
  VariantShape,
} from "../../0a-kernel/src/patterns.ts";
import {
  type CheckedModule,
  type FnSig,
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
  smtSub,
  smtSym,
  smtTruncDiv,
  smtTruncRem,
} from "./smt.ts";
import {
  type ContractsLockfile,
  type EvidenceStatus,
  type FunctionContractLock,
  type ModuleContractLock,
  buildModuleLock,
  isModuleReportStale,
  isReportStaleForFn,
  resolveImportedModuleName,
} from "./lockfile.ts";
import { type Z3SatStatus, Z3Session, type Z3SessionOptions } from "./z3_runner.ts";
import type { ModuleVerificationReport } from "./vcgen.ts";

// ============================================================================
// Audit Diff Types
// ============================================================================

export type BlockReason =
  | "DomainWidened"
  | "PreconditionTightened"
  | "PreconditionIncomparable"
  | "PostconditionWeakened"
  | "StrictStrengthening"
  | "PostconditionIncomparable"
  | "UnderdeterminedBodyChange"
  | "RealmWidened"
  | "RealmChanged"
  | "ExposureIncreased"
  | "ExposureChanged"
  | "RemoteSurfaceChanged"
  | "CompletenessChanged"
  | "LevelDowngraded"
  | "LevelChanged"
  | "LevelNotL3"
  | "EvidenceDowngraded"
  | "EvidenceChanged"
  | "EvidenceNotProved"
  | "TrustIncreased"
  | "WaiverAdded"
  | "WaiverChanged"
  | "FailsWidened"
  | "UsesWidened"
  | "InvariantChanged"
  | "TypesChanged"
  | "ContractDepChanged"
  | "StaleLock"
  | "SignatureChanged"
  | "FunctionAdded"
  | "FunctionRemoved"
  | "Unknown"
  | "Error";

export type PreconditionRelation =
  | "Equivalent"
  | "DomainWidened"
  | "PreconditionTightened"
  | "Incomparable"
  | "Unknown"
  | "Error";

export type PostconditionRelation =
  | "Equivalent"
  | "Weakened"
  | "StrictStrengthening"
  | "Incomparable"
  | "Unknown"
  | "Error";

export interface EntailmentCheckResult {
  readonly id: string;
  readonly status: Z3SatStatus;
  readonly durationMs: number;
  readonly model: ReadonlyMap<string, string> | null;
  readonly errorMessage: string | null;
}

export interface FunctionDiffReport {
  readonly moduleName: string;
  readonly fnName: string;
  readonly verdict: "AUTO-APPROVED" | "BLOCKED";
  readonly blockReasons: readonly BlockReason[];
  readonly preconditionRelation: PreconditionRelation | null;
  readonly postconditionRelation: PostconditionRelation | null;
  readonly entailments: readonly EntailmentCheckResult[];
  readonly summary: string;
  readonly totalDurationMs: number;
}

export interface ProgramDiffReport {
  readonly verdict: "AUTO-APPROVED" | "BLOCKED";
  readonly functions: readonly FunctionDiffReport[];
  readonly totalDurationMs: number;
}

export interface DiffSide {
  readonly checkedModule: CheckedModule;
  readonly lock?: ModuleContractLock | undefined;
  readonly moduleMap?: ReadonlyMap<string, CheckedModule> | undefined;
  readonly verificationReport?: ModuleVerificationReport | undefined;
  readonly evidenceOverrides?: Readonly<
    Record<string, { readonly evidence: EvidenceStatus; readonly provedModuloDeps?: readonly string[] | undefined }>
  > | undefined;
}

export interface AuditDiffOptions extends Z3SessionOptions {
  readonly rlimit?: number | undefined;
}

// ============================================================================
// Metadata Comparison Helpers
// ============================================================================

const LEVEL_RANK: Readonly<Record<AssuranceLevel, number>> = {
  L0: 0,
  L1: 1,
  L2: 2,
  L3: 3,
};

const EVIDENCE_RANK: Readonly<Record<EvidenceStatus, number>> = {
  Unchecked: 0,
  Refuted: 0,
  Unknown: 1,
  ResourceLimit: 1,
  ProvedModulo: 2,
  Exhaustive: 3,
  Proved: 3,
};

/**
 * Realm widening: moving from a narrower execution realm to a wider client-visible realm
 * (`server -> shared`, `server -> client`, or `client -> shared`).
 */
function isRealmWidened(oldRealm: Realm, newRealm: Realm): boolean {
  if (oldRealm === newRealm) return false;
  if (newRealm === "shared") return true;
  if (oldRealm === "server" && newRealm === "client") return true;
  return false;
}

function isSubset(sub: readonly string[], sup: readonly string[]): boolean {
  const supSet = new Set(sup);
  return sub.every((item) => supSet.has(item));
}

function findFnDecl(mod: CheckedModule, fnName: string): FnDecl | null {
  for (const d of mod.module.decls) {
    if (d.kind === "FnDecl" && d.name.name === fnName) return d;
  }
  return null;
}

// ============================================================================
// Lightweight Shared SMT Context for Dual-Entailment Contract Queries
// ============================================================================

interface DiffDtInfo {
  readonly sortName: string;
  readonly ctors: ReadonlyMap<
    string,
    { readonly smtCtor: string; readonly fieldNames: readonly string[]; readonly fieldSorts: readonly SmtSort[] }
  >;
}

interface DiffArrayInfo {
  readonly sortName: string;
  readonly mkCtor: string;
  readonly lenField: string;
  readonly dataField: string;
  readonly elemSort: SmtSort;
}

function makeSubst(typeParams: readonly string[], args: readonly Ty[]): ReadonlyMap<string, Ty> {
  const m = new Map<string, Ty>();
  for (let i = 0; i < Math.min(typeParams.length, args.length); i++) {
    m.set(typeParams[i]!, args[i]!);
  }
  return m;
}

function substTy(ty: Ty, subst: ReadonlyMap<string, Ty>): Ty {
  if (subst.size === 0) return ty;
  switch (ty.kind) {
    case "TypeVar":
      return subst.get(ty.name) ?? ty;
    case "Array":
      return { kind: "Array", element: substTy(ty.element, subst) };
    case "Tuple":
      return { kind: "Tuple", elements: ty.elements.map((e) => substTy(e, subst)) };
    case "Record": {
      const m = new Map<string, Ty>();
      for (const [k, v] of ty.fields) m.set(k, substTy(v, subst));
      return { kind: "Record", fields: m };
    }
    case "Struct":
    case "Adt":
    case "Opaque":
      return ty.args.length === 0 ? ty : { ...ty, args: ty.args.map((a) => substTy(a, subst)) };
    default:
      return ty;
  }
}

function substShape(shape: VariantShape, subst: ReadonlyMap<string, Ty>): VariantShape {
  if (subst.size === 0 || shape.kind === "Nullary") return shape;
  if (shape.kind === "Tuple") {
    return { kind: "Tuple", types: shape.types.map((t) => substTy(t, subst)) };
  }
  const fields = new Map<string, Ty>();
  for (const [k, v] of shape.fields) fields.set(k, substTy(v, subst));
  return { kind: "Record", fields };
}

class DiffSmtEncoder {
  private readonly mod: CheckedModule;
  private readonly decls: SmtDecl[] = [];
  private readonly declared = new Set<string>();
  private readonly datatypes = new Map<string, DiffDtInfo>();
  private readonly arrays = new Map<string, DiffArrayInfo>();
  private readonly strLits = new Map<string, string>();
  private readonly pureFns = new Map<string, string>();
  private textDeclared = false;
  private textIsEmptyDeclared = false;
  private textLenFuncs = new Set<string>();
  private unitDeclared = false;
  private tempSeq = 0;

  constructor(mod: CheckedModule) {
    this.mod = mod;
  }

  fresh(prefix: string): string {
    return `${prefix}_${++this.tempSeq}`;
  }

  addDecl(decl: SmtDecl): void {
    const key = decl.kind === "Datatype" ? `DT:${decl.name}` : `${decl.kind}:${decl.name}`;
    if (this.declared.has(key)) return;
    this.declared.add(key);
    this.decls.push(decl);
  }

  getDecls(): readonly SmtDecl[] {
    return this.decls;
  }

  getStringAssertions(): SmtExpr[] {
    if (this.strLits.size === 0) return [];
    const out: SmtExpr[] = [];
    const syms: SmtExpr[] = [];
    for (const [lit, name] of this.strLits) {
      const s = smtSym(name);
      syms.push(s);
      if (this.textIsEmptyDeclared) {
        out.push(smtEq(smtApp("taut_text_is_empty", s), smtBool(lit.length === 0)));
      }
      if (this.textLenFuncs.has("taut_text_utf16_len")) {
        out.push(smtEq(smtApp("taut_text_utf16_len", s), smtInt(lit.length)));
      }
    }
    if (syms.length > 1) out.push(smtDistinct(syms));
    return out;
  }

  private ensureText(): SmtSort {
    if (!this.textDeclared) {
      this.textDeclared = true;
      this.addDecl({ kind: "DeclareSort", name: "Taut_Text", arity: 0 });
    }
    return SMT_TEXT;
  }

  private ensureUnit(): SmtSort {
    if (!this.unitDeclared) {
      this.unitDeclared = true;
      this.addDecl({ kind: "Datatype", name: "Taut_Unit", ctors: [{ name: "taut_unit", fields: [] }] });
    }
    return SMT_UNIT;
  }

  internString(lit: string): SmtExpr {
    this.ensureText();
    let name = this.strLits.get(lit);
    if (name === undefined) {
      name = `str_${this.strLits.size}`;
      this.strLits.set(lit, name);
      this.addDecl({ kind: "DeclareConst", name, sort: SMT_TEXT });
    }
    return smtSym(name);
  }

  tyKey(ty: Ty): string {
    switch (ty.kind) {
      case "Int":
      case "Int32":
      case "BigInt":
      case "Domain":
      case "Decimal53":
      case "DecimalBig":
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
      case "Array":
        return `Arr_${this.tyKey(ty.element)}`;
      case "Tuple":
        return `Tup_${ty.elements.map((e) => this.tyKey(e)).join("_")}`;
      case "Record": {
        const keys = [...ty.fields.keys()].sort();
        return `Rec_${keys.map((k) => `${smtSafeId(k)}_${this.tyKey(ty.fields.get(k)!)}`).join("_")}`;
      }
      case "Struct":
      case "Adt":
      case "Opaque": {
        const base = `${ty.kind[0]}_${smtSafeId(ty.moduleName)}_${smtSafeId(ty.name)}`;
        return ty.args.length === 0 ? base : `${base}_${ty.args.map((a) => this.tyKey(a)).join("_")}`;
      }
      case "Error":
        return `Err_${smtSafeId(ty.moduleName)}_${smtSafeId(ty.name)}`;
      case "ErrorSet":
        return `ErrSet_${ty.errors.map((e) => `${smtSafeId(e.moduleName)}_${smtSafeId(e.name)}`).join("__")}`;
      default:
        return `Unk_${smtSafeId(ty.kind)}`;
    }
  }

  resolveOpaqueBase(ty: Extract<Ty, { kind: "Opaque" }>): Ty | null {
    const def = this.mod.iface.opaques.get(ty.name);
    if (def === undefined || def.baseType === null) return null;
    return substTy(def.baseType, makeSubst(def.typeParams, ty.args));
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
        return SMT_BV32;
      case "Bool":
        return SMT_BOOL;
      case "Text":
        return this.ensureText();
      case "Unit":
        return this.ensureUnit();
      case "Never": {
        const name = "Taut_Never";
        this.addDecl({ kind: "DeclareSort", name, arity: 0 });
        return smtSort(name);
      }
      case "Opaque": {
        const base = this.resolveOpaqueBase(ty);
        if (base !== null) return this.ensureSort(base);
        const name = `Op_${this.tyKey(ty)}`;
        this.addDecl({ kind: "DeclareSort", name, arity: 0 });
        return smtSort(name);
      }
      case "Array":
        return smtSort(this.ensureArray(ty.element).sortName);
      case "Tuple": {
        const sortName = `DT_${this.tyKey(ty)}`;
        if (!this.datatypes.has(sortName)) {
          const fields: SmtDatatypeField[] = ty.elements.map((e, i) => ({
            name: `F_${sortName}_${i}`,
            sort: this.ensureSort(e),
          }));
          this.registerDt(sortName, [{ key: "Tuple", smtCtor: `C_${sortName}`, fields }]);
        }
        return smtSort(sortName);
      }
      case "Record": {
        const sortName = `DT_${this.tyKey(ty)}`;
        if (!this.datatypes.has(sortName)) {
          const keys = [...ty.fields.keys()].sort();
          const fields: SmtDatatypeField[] = keys.map((k) => ({
            name: `F_${sortName}_${smtSafeId(k)}`,
            sort: this.ensureSort(ty.fields.get(k)!),
          }));
          this.registerDt(sortName, [{ key: "Record", smtCtor: `C_${sortName}`, fields }]);
        }
        return smtSort(sortName);
      }
      case "Struct": {
        const sortName = `DT_${this.tyKey(ty)}`;
        if (!this.datatypes.has(sortName)) {
          const def = this.mod.iface.structs.get(ty.name);
          if (def === undefined) {
            throw new Error(`AuditDiff: unknown struct '${ty.name}'`);
          }
          const subst = makeSubst(def.typeParams, ty.args);
          const fields: SmtDatatypeField[] = def.fieldOrder.map((fn) => ({
            name: `F_${sortName}_${smtSafeId(fn)}`,
            sort: this.ensureSort(substTy(def.fields.get(fn)!, subst)),
          }));
          this.registerDt(sortName, [{ key: ty.name, smtCtor: `C_${sortName}`, fields }]);
        }
        return smtSort(sortName);
      }
      case "RoundingMode": {
        const sortName = "DT_RoundingMode";
        if (!this.datatypes.has(sortName)) {
          this.registerDt(
            sortName,
            ["HalfEven", "Floor", "Ceil", "Trunc"].map((v) => ({
              key: v,
              smtCtor: `C_${sortName}_${v}`,
              fields: [],
            })),
          );
        }
        return smtSort(sortName);
      }
      case "Adt": {
        const sortName = `DT_${this.tyKey(ty)}`;
        if (!this.datatypes.has(sortName)) {
          if (ty.moduleName === "Core" && ty.name === "Outcome") {
            const okSort = this.ensureSort(ty.args[0]!);
            const errSort = this.ensureSort(ty.args[1]!);
            this.registerDt(sortName, [
              { key: "Ok", smtCtor: `C_${sortName}_Ok`, fields: [{ name: `F_${sortName}_Ok_0`, sort: okSort }] },
              { key: "Fail", smtCtor: `C_${sortName}_Fail`, fields: [{ name: `F_${sortName}_Fail_0`, sort: errSort }] },
            ]);
          } else {
            const def = this.mod.iface.adts.get(ty.name);
            if (def === undefined) throw new Error(`AuditDiff: unknown ADT '${ty.name}'`);
            const subst = makeSubst(def.typeParams, ty.args);
            const ctors: { key: string; smtCtor: string; fields: SmtDatatypeField[] }[] = [];
            for (const [vn, rawShape] of def.variants) {
              const shape = substShape(rawShape, subst);
              const smtCtor = `C_${sortName}_${smtSafeId(vn)}`;
              if (shape.kind === "Nullary") {
                ctors.push({ key: vn, smtCtor, fields: [] });
              } else if (shape.kind === "Tuple") {
                ctors.push({
                  key: vn,
                  smtCtor,
                  fields: shape.types.map((t, i) => ({ name: `F_${sortName}_${smtSafeId(vn)}_${i}`, sort: this.ensureSort(t) })),
                });
              } else {
                const keys = [...shape.fields.keys()].sort();
                ctors.push({
                  key: vn,
                  smtCtor,
                  fields: keys.map((k) => ({
                    name: `F_${sortName}_${smtSafeId(vn)}_${smtSafeId(k)}`,
                    sort: this.ensureSort(shape.fields.get(k)!),
                  })),
                });
              }
            }
            this.registerDt(sortName, ctors);
          }
        }
        return smtSort(sortName);
      }
      case "Error": {
        const sortName = `DT_${this.tyKey(ty)}`;
        if (!this.datatypes.has(sortName)) {
          const def = this.mod.iface.errors.get(ty.name);
          if (def === undefined) throw new Error(`AuditDiff: unknown error '${ty.name}'`);
          const ctors = this.buildErrorCtors(sortName, def.moduleName, def.name, def.variants);
          this.registerDt(sortName, ctors);
        }
        return smtSort(sortName);
      }
      case "ErrorSet": {
        const sortName = `DT_${this.tyKey(ty)}`;
        if (!this.datatypes.has(sortName)) {
          const ctors: { key: string; smtCtor: string; fields: SmtDatatypeField[] }[] = [];
          for (const e of ty.errors) {
            const def = this.mod.iface.errors.get(e.name);
            if (def === undefined) throw new Error(`AuditDiff: unknown error '${e.name}'`);
            ctors.push(...this.buildErrorCtors(sortName, def.moduleName, def.name, def.variants));
          }
          this.registerDt(sortName, ctors);
        }
        return smtSort(sortName);
      }
      default:
        throw new Error(`AuditDiff: unsupported type in contract diff: '${ty.kind}'`);
    }
  }

  private buildErrorCtors(
    sortName: string,
    modName: string,
    errName: string,
    variants: ReadonlyMap<string, VariantShape>,
  ): { key: string; smtCtor: string; fields: SmtDatatypeField[] }[] {
    const out: { key: string; smtCtor: string; fields: SmtDatatypeField[] }[] = [];
    for (const [vn, shape] of variants) {
      const key = `${modName}.${errName}.${vn}`;
      const smtCtor = `C_${sortName}_${smtSafeId(modName)}_${smtSafeId(errName)}_${smtSafeId(vn)}`;
      if (shape.kind === "Nullary") {
        out.push({ key, smtCtor, fields: [] });
      } else if (shape.kind === "Tuple") {
        out.push({
          key,
          smtCtor,
          fields: shape.types.map((t, i) => ({ name: `${smtCtor}_${i}`, sort: this.ensureSort(t) })),
        });
      } else {
        const keys = [...shape.fields.keys()].sort();
        out.push({
          key,
          smtCtor,
          fields: keys.map((k) => ({ name: `${smtCtor}_${smtSafeId(k)}`, sort: this.ensureSort(shape.fields.get(k)!) })),
        });
      }
    }
    return out;
  }

  private registerDt(
    sortName: string,
    ctors: readonly { key: string; smtCtor: string; fields: SmtDatatypeField[] }[],
  ): void {
    const smtCtors: SmtDatatypeCtor[] = ctors.map((c) => ({ name: c.smtCtor, fields: c.fields }));
    this.addDecl({ kind: "Datatype", name: sortName, ctors: smtCtors });
    const map = new Map<
      string,
      { readonly smtCtor: string; readonly fieldNames: readonly string[]; readonly fieldSorts: readonly SmtSort[] }
    >();
    for (const c of ctors) {
      map.set(c.key, {
        smtCtor: c.smtCtor,
        fieldNames: c.fields.map((f) => f.name),
        fieldSorts: c.fields.map((f) => f.sort),
      });
    }
    this.datatypes.set(sortName, { sortName, ctors: map });
  }

  getDt(ty: Ty): DiffDtInfo {
    this.ensureSort(ty);
    const info = this.datatypes.get(`DT_${this.tyKey(ty)}`);
    if (info === undefined) throw new Error(`AuditDiff: missing datatype for ${ty.kind}`);
    return info;
  }

  ensureArray(elemTy: Ty): DiffArrayInfo {
    const elemSort = this.ensureSort(elemTy);
    const sortName = `DT_Arr_${this.tyKey(elemTy)}`;
    const hit = this.arrays.get(sortName);
    if (hit !== undefined) return hit;
    const mkCtor = `C_${sortName}`;
    const lenField = `F_${sortName}_len`;
    const dataField = `F_${sortName}_data`;
    this.addDecl({
      kind: "Datatype",
      name: sortName,
      ctors: [{ name: mkCtor, fields: [{ name: lenField, sort: SMT_INT }, { name: dataField, sort: smtArraySort(SMT_INT, elemSort) }] }],
    });
    const info: DiffArrayInfo = { sortName, mkCtor, lenField, dataField, elemSort };
    this.arrays.set(sortName, info);
    return info;
  }

  collectValueAssumptions(val: SmtExpr, ty: Ty, out: SmtExpr[]): void {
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
        const def = this.mod.iface.domains.get(ty.name);
        if (def !== undefined) {
          for (const inv of def.decl.invariants) {
            out.push(this.lowerExpr(inv, new Map([["self", val]])));
          }
        }
        return;
      }
      case "Opaque": {
        const def = this.mod.iface.opaques.get(ty.name);
        if (def !== undefined) {
          for (const inv of def.decl.invariants) {
            out.push(this.lowerExpr(inv, new Map([["self", val]])));
          }
        }
        const base = this.resolveOpaqueBase(ty);
        if (base !== null) this.collectValueAssumptions(val, base, out);
        return;
      }
      case "Tuple": {
        const dt = this.getDt(ty);
        const fNames = dt.ctors.get("Tuple")!.fieldNames;
        for (let i = 0; i < ty.elements.length; i++) {
          this.collectValueAssumptions(smtApp(fNames[i]!, val), ty.elements[i]!, out);
        }
        return;
      }
      case "Record": {
        const dt = this.getDt(ty);
        const keys = [...ty.fields.keys()].sort();
        const fNames = dt.ctors.get("Record")!.fieldNames;
        for (let i = 0; i < keys.length; i++) {
          this.collectValueAssumptions(smtApp(fNames[i]!, val), ty.fields.get(keys[i]!)!, out);
        }
        return;
      }
      case "Struct": {
        const def = this.mod.iface.structs.get(ty.name);
        if (def === undefined) return;
        const dt = this.getDt(ty);
        const fNames = dt.ctors.get(ty.name)!.fieldNames;
        const subst = makeSubst(def.typeParams, ty.args);
        for (let i = 0; i < def.fieldOrder.length; i++) {
          const fn = def.fieldOrder[i]!;
          this.collectValueAssumptions(smtApp(fNames[i]!, val), substTy(def.fields.get(fn)!, subst), out);
        }
        for (const inv of def.decl.invariants) {
          out.push(this.lowerExpr(inv, new Map([["self", val]])));
        }
        return;
      }
      case "Array": {
        const info = this.ensureArray(ty.element);
        out.push(smtGe(smtApp(info.lenField, val), smtInt(0n)));
        return;
      }
      default:
        return;
    }
  }

  private resolveConstantField(expr: Expr, activeMod: CheckedModule): SmtExpr | null {
    if (expr.kind === "FieldExpr" && expr.target.kind === "PathExpr") {
      const segs = expr.target.path.segments.map((s) => s.name);
      const leaf = segs[segs.length - 1]!;
      const domDef = activeMod.iface.domains.get(leaf);
      if (domDef !== undefined) {
        if (expr.field.name === "min") return smtInt(domDef.min);
        if (expr.field.name === "max") return smtInt(domDef.max);
        if (expr.field.name === "zero") return smtInt(0n);
      }
      if (leaf === "Int" || leaf === "Core.Int") {
        if (expr.field.name === "MIN") return smtInt(MIN_SAFE_INT_BIG);
        if (expr.field.name === "MAX") return smtInt(MAX_SAFE_INT_BIG);
      }
      if (leaf === "Int32" || leaf === "Core.Int32") {
        if (expr.field.name === "MIN") return smtInt(MIN_INT32_BIG);
        if (expr.field.name === "MAX") return smtInt(MAX_INT32_BIG);
      }
    }
    if (expr.kind === "PathExpr") {
      const segs = expr.path.segments.map((s) => s.name);
      if (segs.length === 2) {
        const [modSeg, leaf] = segs as [string, string];
        if (modSeg === "Int" && leaf === "MIN") return smtInt(MIN_SAFE_INT_BIG);
        if (modSeg === "Int" && leaf === "MAX") return smtInt(MAX_SAFE_INT_BIG);
        if (modSeg === "Int32" && leaf === "MIN") return smtInt(MIN_INT32_BIG);
        if (modSeg === "Int32" && leaf === "MAX") return smtInt(MAX_INT32_BIG);
      }
    }
    return null;
  }

  private isWrapExpr(expr: Expr, activeMod: CheckedModule): boolean {
    const ty = activeMod.exprTypes.get(expr);
    return ty?.kind === "WrapInt32";
  }

  lowerExpr(expr: Expr, env: ReadonlyMap<string, SmtExpr>, activeMod: CheckedModule = this.mod): SmtExpr {
    switch (expr.kind) {
      case "IntLitExpr": {
        const v = BigInt(expr.digits);
        return this.isWrapExpr(expr, activeMod) ? smtBv32(v) : smtInt(v);
      }
      case "DecimalLitExpr":
        return smtInt(BigInt(`${expr.intPart}${expr.fracPart}`));
      case "BoolLitExpr":
        return smtBool(expr.value);
      case "StringLitExpr":
      case "MultilineStringLitExpr":
        return this.internString(expr.value);
      case "UnitExpr":
        this.ensureUnit();
        return smtSym("taut_unit");
      case "ParenExpr":
        return this.lowerExpr(expr.inner, env, activeMod);
      case "VarExpr": {
        const bound = env.get(expr.name);
        if (bound !== undefined) return bound;
        throw new Error(`AuditDiff: unbound variable '${expr.name}'`);
      }
      case "PathExpr": {
        const constVal = this.resolveConstantField(expr, activeMod);
        if (constVal !== null) return constVal;
        const ty = activeMod.exprTypes.get(expr)!;
        const dt = this.getDt(ty);
        const leaf = expr.path.segments[expr.path.segments.length - 1]!.name;
        for (const [k, info] of dt.ctors) {
          if (k === leaf || k.endsWith(`.${leaf}`)) {
            return smtSym(info.smtCtor);
          }
        }
        throw new Error(`AuditDiff: unknown nullary ctor '${leaf}'`);
      }
      case "UnaryExpr":
        return this.lowerUnary(expr, env, activeMod);
      case "BinaryExpr":
        return this.lowerBinary(expr, env, activeMod);
      case "FieldExpr": {
        const constVal = this.resolveConstantField(expr, activeMod);
        if (constVal !== null) return constVal;
        const target = this.lowerExpr(expr.target, env, activeMod);
        const targetTy = activeMod.exprTypes.get(expr.target)!;
        const dt = this.getDt(targetTy);
        if (targetTy.kind === "Struct") {
          const def = activeMod.iface.structs.get(targetTy.name)!;
          const idx = def.fieldOrder.indexOf(expr.field.name);
          return smtApp(dt.ctors.get(targetTy.name)!.fieldNames[idx]!, target);
        }
        if (targetTy.kind === "Record") {
          const keys = [...targetTy.fields.keys()].sort();
          const idx = keys.indexOf(expr.field.name);
          return smtApp(dt.ctors.get("Record")!.fieldNames[idx]!, target);
        }
        throw new Error(`AuditDiff: cannot project field '${expr.field.name}' on '${targetTy.kind}'`);
      }
      case "TupleIndexExpr": {
        const target = this.lowerExpr(expr.target, env, activeMod);
        const targetTy = activeMod.exprTypes.get(expr.target)!;
        const dt = this.getDt(targetTy);
        return smtApp(dt.ctors.get("Tuple")!.fieldNames[expr.index]!, target);
      }
      case "TupleExpr": {
        const ty = activeMod.exprTypes.get(expr)!;
        const dt = this.getDt(ty);
        const vals = expr.elements.map((e) => this.lowerExpr(e, env, activeMod));
        return smtApp(dt.ctors.get("Tuple")!.smtCtor, ...vals);
      }
      case "StructLitExpr":
        return this.lowerStructOrRecordVariant(expr, env, activeMod);
      case "RecordLitExpr": {
        const ty = activeMod.exprTypes.get(expr)!;
        const dt = this.getDt(ty);
        const keys = [...(ty as Extract<Ty, { kind: "Record" }>).fields.keys()].sort();
        const base = expr.spread ? this.lowerExpr(expr.spread, env, activeMod) : null;
        const fieldMap = new Map(expr.fields.map((f) => [f.name.name, f.value]));
        const fNames = dt.ctors.get("Record")!.fieldNames;
        const vals = keys.map((k, i) => {
          const fExpr = fieldMap.get(k);
          if (fExpr !== undefined) return this.lowerExpr(fExpr, env, activeMod);
          return smtApp(fNames[i]!, base!);
        });
        return smtApp(dt.ctors.get("Record")!.smtCtor, ...vals);
      }
      case "IfExpr":
        return this.lowerIf(expr, env, activeMod);
      case "MatchExpr":
        return this.lowerMatch(expr, env, activeMod);
      case "BlockExpr": {
        const childEnv = new Map(env);
        const bindings: [string, SmtExpr][] = [];
        for (const s of expr.stmts) {
          if (s.kind === "LetStmt" && s.pattern.kind === "VarPat") {
            const sym = this.fresh(`dl_${smtSafeId(s.pattern.name.name)}`);
            bindings.push([sym, this.lowerExpr(s.value, childEnv, activeMod)]);
            childEnv.set(s.pattern.name.name, smtSym(sym));
          }
        }
        const tail = expr.tail ? this.lowerExpr(expr.tail, childEnv, activeMod) : (() => { this.ensureUnit(); return smtSym("taut_unit"); })();
        return smtLet(bindings, tail);
      }
      case "PipeExpr": {
        const leftVal = this.lowerExpr(expr.left, env, activeMod);
        const leftTy = activeMod.exprTypes.get(expr.left)!;
        const rightTarget = expr.right.kind === "ParenExpr" ? expr.right.inner : expr.right;
        if (rightTarget.kind === "CallExpr") {
          return this.lowerCall(rightTarget, env, activeMod, { expr: leftVal, ty: leftTy });
        }
        throw new Error(`AuditDiff: unsupported pipe target '${rightTarget.kind}'`);
      }
      case "CallExpr":
        return this.lowerCall(expr, env, activeMod);
      case "IndexExpr": {
        const arr = this.lowerExpr(expr.target, env, activeMod);
        const idx = this.lowerExpr(expr.index, env, activeMod);
        const arrTy = activeMod.exprTypes.get(expr.target) as Extract<Ty, { kind: "Array" }>;
        const info = this.ensureArray(arrTy.element);
        return smtSelect(smtApp(info.dataField, arr), idx);
      }
      default:
        throw new Error(`AuditDiff: unsupported contract expression kind '${expr.kind}'`);
    }
  }

  private lowerUnary(expr: UnaryExpr, env: ReadonlyMap<string, SmtExpr>, activeMod: CheckedModule): SmtExpr {
    if (expr.op === "!") return smtNot(this.lowerExpr(expr.operand, env, activeMod));
    if (expr.operand.kind === "IntLitExpr") {
      const v = -BigInt(expr.operand.digits);
      return this.isWrapExpr(expr, activeMod) ? smtBv32(v) : smtInt(v);
    }
    if (expr.operand.kind === "DecimalLitExpr") {
      return smtInt(-BigInt(`${expr.operand.intPart}${expr.operand.fracPart}`));
    }
    const inner = this.lowerExpr(expr.operand, env, activeMod);
    return this.isWrapExpr(expr, activeMod) ? smtBvNeg(inner) : smtNeg(inner);
  }

  private lowerBinary(expr: BinaryExpr, env: ReadonlyMap<string, SmtExpr>, activeMod: CheckedModule): SmtExpr {
    const a = this.lowerExpr(expr.left, env, activeMod);
    const b = this.lowerExpr(expr.right, env, activeMod);
    const isBv = this.isWrapExpr(expr.left, activeMod);
    switch (expr.op) {
      case "&&":
        return smtAnd([a, b]);
      case "||":
        return smtOr([a, b]);
      case "==":
        return smtEq(a, b);
      case "!=":
        return smtNot(smtEq(a, b));
      case "<":
        return isBv ? smtBvSlt(a, b) : smtLt(a, b);
      case "<=":
        return isBv ? smtBvSle(a, b) : smtLe(a, b);
      case ">":
        return isBv ? smtBvSgt(a, b) : smtGt(a, b);
      case ">=":
        return isBv ? smtBvSge(a, b) : smtGe(a, b);
      case "+":
        return isBv ? smtBvAdd(a, b) : smtAdd(a, b);
      case "-":
        return isBv ? smtBvSub(a, b) : smtSub(a, b);
      case "*":
        return isBv ? smtBvMul(a, b) : smtMul(a, b);
      case "/":
        return isBv ? smtBvSdiv(a, b) : smtTruncDiv(a, b, this.fresh("__dtd"));
      case "%":
        return isBv ? smtBvSrem(a, b) : smtTruncRem(a, b, this.fresh("__dtr"));
      default:
        throw new Error(`AuditDiff: unsupported binary op '${expr.op}'`);
    }
  }

  private lowerIf(expr: IfExpr, env: ReadonlyMap<string, SmtExpr>, activeMod: CheckedModule): SmtExpr {
    const cond = this.lowerExpr(expr.condition, env, activeMod);
    const t = this.lowerExpr(expr.thenBranch, env, activeMod);
    const e = expr.elseBranch ? this.lowerExpr(expr.elseBranch, env, activeMod) : (() => { this.ensureUnit(); return smtSym("taut_unit"); })();
    return smtIte(cond, t, e);
  }

  private lowerStructOrRecordVariant(expr: StructLitExpr, env: ReadonlyMap<string, SmtExpr>, activeMod: CheckedModule): SmtExpr {
    const ty = activeMod.exprTypes.get(expr)!;
    const dt = this.getDt(ty);
    const fieldMap = new Map(expr.fields.map((f) => [f.name.name, f.value]));
    if (ty.kind === "Struct") {
      const def = activeMod.iface.structs.get(ty.name)!;
      const info = dt.ctors.get(ty.name)!;
      const base = expr.spread ? this.lowerExpr(expr.spread, env, activeMod) : null;
      const vals = def.fieldOrder.map((fn, i) => {
        const fExpr = fieldMap.get(fn);
        if (fExpr !== undefined) return this.lowerExpr(fExpr, env, activeMod);
        return smtApp(info.fieldNames[i]!, base!);
      });
      return smtApp(info.smtCtor, ...vals);
    }
    const leaf = expr.path.segments[expr.path.segments.length - 1]!.name;
    let foundKey: string | null = null;
    for (const k of dt.ctors.keys()) {
      if (k === leaf || k.endsWith(`.${leaf}`)) {
        foundKey = k;
        break;
      }
    }
    if (foundKey === null) throw new Error(`AuditDiff: unknown record variant '${leaf}'`);
    const info = dt.ctors.get(foundKey)!;
    const sortedNames = [...fieldMap.keys()].sort();
    const vals = sortedNames.map((fn) => this.lowerExpr(fieldMap.get(fn)!, env, activeMod));
    return smtApp(info.smtCtor, ...vals);
  }

  // B3: Use unified outcome sort (`oldSig.fails`) when lowering `new` `match outcome` so shrinking `fails E -> {}` never causes a Z3 recognizer sort mismatch!
  private sharedOutcomeTy: Ty | null = null;

  setSharedOutcomeTy(ty: Ty): void {
    this.sharedOutcomeTy = ty;
  }

  private lowerMatch(expr: MatchExpr, env: ReadonlyMap<string, SmtExpr>, activeMod: CheckedModule): SmtExpr {
    const scrut = this.lowerExpr(expr.scrutinee, env, activeMod);
    const compiled = activeMod.compiledMatches.get(expr)!;
    const isOutcomeMatch =
      this.sharedOutcomeTy !== null &&
      compiled.scrutineeType.kind === "Adt" &&
      compiled.scrutineeType.moduleName === "Core" &&
      compiled.scrutineeType.name === "Outcome";
    return this.lowerTree(
      compiled.tree,
      compiled,
      expr.arms,
      scrut,
      env,
      activeMod,
      isOutcomeMatch ? this.sharedOutcomeTy! : undefined,
    );
  }

  private lowerAccessPath(
    root: SmtExpr,
    rootTy: Ty,
    path: import("../../0a-kernel/src/patterns.ts").AccessPath,
  ): { expr: SmtExpr; ty: Ty } {
    if (path.kind === "Root") return { expr: root, ty: rootTy };
    const parent = this.lowerAccessPath(root, rootTy, path.parent);
    const dt = this.getDt(parent.ty);
    if (path.kind === "TupleElem") {
      const eTy = (parent.ty as Extract<Ty, { kind: "Tuple" }>).elements[path.index]!;
      return { expr: smtApp(dt.ctors.get("Tuple")!.fieldNames[path.index]!, parent.expr), ty: eTy };
    }
    if (path.kind === "RecordField") {
      if (parent.ty.kind === "Struct") {
        const def = this.mod.iface.structs.get(parent.ty.name)!;
        const idx = def.fieldOrder.indexOf(path.field);
        const subst = makeSubst(def.typeParams, parent.ty.args);
        return {
          expr: smtApp(dt.ctors.get(parent.ty.name)!.fieldNames[idx]!, parent.expr),
          ty: substTy(def.fields.get(path.field)!, subst),
        };
      }
      const keys = [...(parent.ty as Extract<Ty, { kind: "Record" }>).fields.keys()].sort();
      const idx = keys.indexOf(path.field);
      return {
        expr: smtApp(dt.ctors.get("Record")!.fieldNames[idx]!, parent.expr),
        ty: (parent.ty as Extract<Ty, { kind: "Record" }>).fields.get(path.field)!,
      };
    }
    if (path.kind === "CtorArg") {
      let ctorKey = path.variant;
      let argTy: Ty = { kind: "Int" };
      if (parent.ty.kind === "Adt" && parent.ty.moduleName === "Core" && parent.ty.name === "Outcome") {
        argTy = path.variant === "Ok" ? parent.ty.args[0]! : parent.ty.args[1]!;
      } else if (parent.ty.kind === "Adt") {
        const def = this.mod.iface.adts.get(parent.ty.name)!;
        const sh = substShape(def.variants.get(path.variant)!, makeSubst(def.typeParams, parent.ty.args));
        if (sh.kind === "Tuple") argTy = sh.types[path.index]!;
      } else {
        for (const k of dt.ctors.keys()) {
          if (k === path.variant || k.endsWith(`.${path.variant}`)) {
            ctorKey = k;
            break;
          }
        }
      }
      return { expr: smtApp(dt.ctors.get(ctorKey)!.fieldNames[path.index]!, parent.expr), ty: argTy };
    }
    // CtorField
    let ctorKey = path.variant;
    let fNames: readonly string[] = [];
    let fieldTy: Ty = { kind: "Int" };
    if (parent.ty.kind === "Adt") {
      const def = this.mod.iface.adts.get(parent.ty.name)!;
      const sh = substShape(def.variants.get(path.variant)!, makeSubst(def.typeParams, parent.ty.args));
      if (sh.kind === "Record") {
        const keys = [...sh.fields.keys()].sort();
        fieldTy = sh.fields.get(path.field)!;
        fNames = dt.ctors.get(ctorKey)!.fieldNames;
        return { expr: smtApp(fNames[keys.indexOf(path.field)]!, parent.expr), ty: fieldTy };
      }
    }
    for (const k of dt.ctors.keys()) {
      if (k === path.variant || k.endsWith(`.${path.variant}`)) {
        ctorKey = k;
        break;
      }
    }
    const errMod = parent.ty.kind === "Error" ? parent.ty.name : ctorKey.split(".").slice(-2, -1)[0]!;
    const errDef = this.mod.iface.errors.get(errMod)!;
    const sh = errDef.variants.get(path.variant)!;
    const keys = sh.kind === "Record" ? [...sh.fields.keys()].sort() : [];
    fNames = dt.ctors.get(ctorKey)!.fieldNames;
    if (sh.kind === "Record") fieldTy = sh.fields.get(path.field)!;
    return { expr: smtApp(fNames[keys.indexOf(path.field)]!, parent.expr), ty: fieldTy };
  }

  private lowerSwitchTest(val: SmtExpr, scrutTy: Ty, test: SwitchTest): SmtExpr {
    switch (test.kind) {
      case "Bool":
        return smtEq(val, smtBool(test.value));
      case "Int":
        return scrutTy.kind === "WrapInt32"
          ? smtEq(val, smtBv32(test.value))
          : smtEq(val, smtInt(test.value));
      case "Decimal": {
        const coeff =
          test.scaled ??
          (() => {
            const raw = BigInt(test.raw.slice(0, -1).replaceAll("_", "").replace(".", ""));
            return test.negative && raw !== 0n ? -raw : raw;
          })();
        return smtEq(val, smtInt(coeff));
      }
      case "String":
        return smtEq(val, this.internString(test.value));
      case "Ctor": {
        const dt = this.getDt(scrutTy);
        const key =
          scrutTy.kind === "Error" || scrutTy.kind === "ErrorSet"
            ? `${test.ownerModule}.${test.ownerName}.${test.variant}`
            : test.variant;
        return smtIsCtor(dt.ctors.get(key)!.smtCtor, val);
      }
    }
  }

  private lowerTree(
    node: DecisionTree,
    compiled: CompiledMatch,
    arms: readonly { readonly body: Expr }[],
    scrutinee: SmtExpr,
    env: ReadonlyMap<string, SmtExpr>,
    activeMod: CheckedModule,
    scrutineeTyOverride?: Ty,
  ): SmtExpr {
    const effScrutTy = scrutineeTyOverride ?? compiled.scrutineeType;
    if (node.kind === "Fail") return SMT_FALSE;
    if (node.kind === "Leaf") {
      const armEnv = new Map(env);
      for (const b of node.bindings) {
        armEnv.set(b.name, this.lowerAccessPath(scrutinee, effScrutTy, b.path).expr);
      }
      return this.lowerExpr(arms[node.armIndex]!.body, armEnv, activeMod);
    }
    const val = this.lowerAccessPath(scrutinee, effScrutTy, node.path).expr;
    const isRootOutcome =
      node.path.kind === "Root" &&
      effScrutTy.kind === "Adt" &&
      effScrutTy.moduleName === "Core" &&
      effScrutTy.name === "Outcome";
    const nodeScrutTy = isRootOutcome ? effScrutTy : node.scrutineeType;
    let acc: SmtExpr =
      node.defaultBranch !== null
        ? this.lowerTree(node.defaultBranch, compiled, arms, scrutinee, env, activeMod, effScrutTy)
        : this.lowerTree(node.branches[node.branches.length - 1]!.subtree, compiled, arms, scrutinee, env, activeMod, effScrutTy);
    const limit = node.defaultBranch !== null ? node.branches.length : node.branches.length - 1;
    for (let i = limit - 1; i >= 0; i--) {
      const b = node.branches[i]!;
      const cond = this.lowerSwitchTest(val, nodeScrutTy, b.test);
      const sub = this.lowerTree(b.subtree, compiled, arms, scrutinee, env, activeMod, effScrutTy);
      acc = smtIte(cond, sub, acc);
    }
    return acc;
  }

  private extractDecimalInfo(ty: Ty): { readonly family: "Decimal53" | "DecimalBig"; readonly scale: number } | null {
    if (ty.kind === "Decimal53" || ty.kind === "DecimalBig") {
      return { family: ty.kind, scale: ty.scale };
    }
    if (ty.kind === "Domain" && (ty.base.kind === "Decimal53" || ty.base.kind === "DecimalBig")) {
      return { family: ty.base.kind, scale: ty.base.scale };
    }
    return null;
  }

  private extractRoundingMode(expr: Expr): SmtRoundingMode | null {
    if (expr.kind === "ParenExpr") return this.extractRoundingMode(expr.inner);
    if (expr.kind === "PathExpr") {
      const leaf = expr.path.segments[expr.path.segments.length - 1]!.name;
      if (leaf === "HalfEven" || leaf === "Floor" || leaf === "Ceil" || leaf === "Trunc") {
        return leaf;
      }
    }
    return null;
  }

  private readonly lambdaKeyToId = new Map<string, number>();

  private internLambdaId(key: string): number {
    const existing = this.lambdaKeyToId.get(key);
    if (existing !== undefined) return existing;
    const id = this.lambdaKeyToId.size;
    this.lambdaKeyToId.set(key, id);
    return id;
  }

  private encodeBinOpTag(op: string): string {
    switch (op) {
      case "+":
        return "add";
      case "-":
        return "sub";
      case "*":
        return "mul";
      case "/":
        return "div";
      case "%":
        return "rem";
      case "==":
        return "eq";
      case "!=":
        return "neq";
      case "<":
        return "lt";
      case "<=":
        return "lte";
      case ">":
        return "gt";
      case ">=":
        return "gte";
      case "&&":
        return "and";
      case "||":
        return "or";
      default:
        throw new Error(`AuditDiff: unsupported binary operator '${op}' in measure lambda`);
    }
  }

  private encodeUnaryOpTag(op: string): string {
    switch (op) {
      case "-":
        return "neg";
      case "!":
        return "not";
      default:
        throw new Error(`AuditDiff: unsupported unary operator '${op}' in measure lambda`);
    }
  }

  /** R11 + A3 + P1: Collision-free canonical measure lambda key with domain-only stripping & free variable types. */
  private canonicalLambdaKey(
    lam: import("../../0a-kernel/src/ast.ts").LambdaExpr,
    activeMod: CheckedModule,
  ): { readonly key: string; readonly freeVars: readonly string[]; readonly freeTypes: ReadonlyMap<string, Ty> } {
    const paramNames = new Map<string, string>();
    lam.params.forEach((p, i) => paramNames.set(p.name.name, `$${i}`));
    const freeSet = new Set<string>();
    const freeTypes = new Map<string, Ty>();

    const isDomainConversionCall = (call: CallExpr): boolean => {
      if (call.callee.kind !== "FieldExpr") return false;
      const member = call.callee.field.name;
      if (member !== "from_decimal" && member !== "from_int") return false;
      if (call.callee.target.kind !== "PathExpr") return false;
      const segs = call.callee.target.path.segments.map((s) => s.name);
      if (segs.length === 1) {
        return activeMod.iface.domains.has(segs[0]!);
      }
      // If `segs` resolves directly to an imported module (e.g. `Lib` in `import Demo.Lib`),
      // `Lib.from_int` is a module function, NOT a Domain conversion!
      if (resolveImportedModuleName(activeMod, segs) !== null) return false;
      const parentMod = resolveImportedModuleName(activeMod, segs.slice(0, -1));
      if (parentMod === null) return false;
      const retTy = activeMod.exprTypes.get(call);
      return retTy?.kind === "Domain" && retTy.moduleName === parentMod && retTy.name === segs[segs.length - 1];
    };

    const canon = (e: Expr): string => {
      switch (e.kind) {
        case "ParenExpr":
          return canon(e.inner);
        case "VarExpr": {
          const p = paramNames.get(e.name);
          if (p !== undefined) return p;
          freeSet.add(e.name);
          const vTy = activeMod.exprTypes.get(e);
          if (vTy !== undefined && !freeTypes.has(e.name)) {
            freeTypes.set(e.name, vTy);
          }
          return `free:${e.name}`;
        }
        case "IntLitExpr":
          return `int:${e.digits}`;
        case "DecimalLitExpr":
          return `dec:${e.intPart}.${e.fracPart}@${e.scale}`;
        case "BoolLitExpr":
          return `bool:${e.value}`;
        case "StringLitExpr":
        case "MultilineStringLitExpr":
          return `str:${JSON.stringify(e.value)}`;
        case "UnitExpr":
          return "unit";
        case "UnaryExpr":
          return `un(${this.encodeUnaryOpTag(e.op)},${canon(e.operand)})`;
        case "BinaryExpr":
          return `bin(${this.encodeBinOpTag(e.op)},${canon(e.left)},${canon(e.right)})`;
        case "FieldExpr":
          return `fld(${canon(e.target)}.${e.field.name})`;
        case "TupleIndexExpr":
          return `tidx(${canon(e.target)}.${e.index})`;
        case "TupleExpr":
          return `tup(${e.elements.map(canon).join(",")})`;
        case "IfExpr":
          return `if(${canon(e.condition)},${canon(e.thenBranch)},${e.elseBranch ? canon(e.elseBranch) : "unit"})`;
        case "CallExpr": {
          // A3: Strip ONLY genuine `Domain.from_decimal`/`Domain.from_int` conversions, NEVER user fns!
          if (isDomainConversionCall(e)) {
            const first = e.args[0];
            if (first !== undefined && first.kind !== "FoldInvariantArg") {
              return canon(first.value);
            }
          }
          const cStr = e.callee.kind === "FieldExpr"
            ? `${e.callee.target.kind === "PathExpr" ? e.callee.target.path.segments.map((s) => s.name).join(".") : canon(e.callee.target)}.${e.callee.field.name}`
            : e.callee.kind === "PathExpr"
              ? e.callee.path.segments.map((s) => s.name).join(".")
              : canon(e.callee);
          const aStr = e.args
            .filter((a): a is Exclude<CallArg, { kind: "FoldInvariantArg" }> => a.kind !== "FoldInvariantArg")
            .map((a) => (a.kind === "NamedArg" ? `${a.label.name}:${canon(a.value)}` : canon(a.value)))
            .join(",");
          return `call(${cStr})(${aStr})`;
        }
        default:
          // R11: Fail closed on unsupported lambda forms instead of collapsing to `other:<kind>`!
          throw new Error(`AuditDiff: unsupported expression '${e.kind}' inside measure lambda`);
      }
    };
    const key = `lam(${lam.params.length})=${canon(lam.body)}`;
    return { key, freeVars: [...freeSet].sort(), freeTypes };
  }

  private lowerCall(
    expr: CallExpr,
    env: ReadonlyMap<string, SmtExpr>,
    activeMod: CheckedModule,
    pipedFirst: { readonly expr: SmtExpr; readonly ty: Ty } | null = null,
  ): SmtExpr {
    const evalArgs = (args: readonly CallArg[]): SmtExpr[] => {
      const out: SmtExpr[] = pipedFirst !== null ? [pipedFirst.expr] : [];
      for (const a of args) {
        if (a.kind !== "FoldInvariantArg") out.push(this.lowerExpr(a.value, env, activeMod));
      }
      return out;
    };

    if (expr.callee.kind === "PathExpr") {
      const leaf = expr.callee.path.segments[expr.callee.path.segments.length - 1]!.name;
      const args = evalArgs(expr.args);
      const ty = activeMod.exprTypes.get(expr)!;
      const dt = this.getDt(ty);
      if (ty.kind === "Adt" && ty.moduleName === "Core" && ty.name === "Outcome") {
        return smtApp(dt.ctors.get(leaf)!.smtCtor, ...args);
      }
      for (const [k, info] of dt.ctors) {
        if (k === leaf || k.endsWith(`.${leaf}`)) {
          return smtApp(info.smtCtor, ...args);
        }
      }
      throw new Error(`AuditDiff: unknown constructor '${leaf}'`);
    }

    if (expr.callee.kind === "FieldExpr" && expr.callee.target.kind === "PathExpr") {
      const modSeg = expr.callee.target.path.segments.map((s) => s.name).join(".");
      const member = expr.callee.field.name;

      // Exact Decimal.mul_int / Decimal.mul / Decimal.div using smt.ts Commit 14 rounding helpers (B4)!
      if (modSeg === "Decimal" || modSeg === "Core.Decimal") {
        const nonInv = expr.args.filter((a): a is Exclude<CallArg, { kind: "FoldInvariantArg" }> => a.kind !== "FoldInvariantArg");
        const firstTy = pipedFirst !== null ? pipedFirst.ty : activeMod.exprTypes.get(nonInv[0]!.value)!;
        const args = evalArgs(expr.args);
        if (member === "mul_int") {
          return smtMul(args[0]!, args[1]!);
        }
        if (member === "mul" || member === "div") {
          const secondIdx = pipedFirst !== null ? 0 : 1;
          const toIdx = pipedFirst !== null ? 1 : 2;
          const roundIdx = pipedFirst !== null ? 2 : 3;
          const secondTy = activeMod.exprTypes.get(nonInv[secondIdx]!.value)!;
          const aInfo = this.extractDecimalInfo(firstTy);
          const bInfo = this.extractDecimalInfo(secondTy);
          const toExpr = nonInv[toIdx]!.value;
          const toScale = toExpr.kind === "IntLitExpr" ? Number(toExpr.digits) : 0;
          const mode = this.extractRoundingMode(nonInv[roundIdx]!.value);
          if (aInfo === null || bInfo === null || mode === null) {
            throw new Error(`AuditDiff: unsupported Decimal.${member} arguments`);
          }
          if (member === "mul") {
            const diff = aInfo.scale + bInfo.scale - toScale;
            const prod = smtMul(args[0]!, args[1]!);
            if (diff === 0) return prod;
            if (diff < 0) return smtMul(prod, smtInt(smtPow10(-diff)));
            return smtDivRoundConst(prod, smtPow10(diff), mode, this.fresh("__adm"));
          }
          // Decimal.div
          const shift = toScale + bInfo.scale - aInfo.scale;
          const num = shift >= 0 ? smtMul(args[0]!, smtInt(smtPow10(shift))) : args[0]!;
          const den = shift < 0 ? smtMul(args[1]!, smtInt(smtPow10(-shift))) : args[1]!;
          if (den.kind === "Int" && den.value !== 0n) {
            return smtDivRoundConst(num, den.value, mode, this.fresh("__add"));
          }
          return smtDivRoundVar(num, den, mode, this.fresh("__add"));
        }
      }

      // Alpha-canonical Array.sum_by / Array.prefix_sum_by UFs (B4)!
      if ((modSeg === "Array" || modSeg === "Core.Array") && (member === "sum_by" || member === "prefix_sum_by")) {
        const nonInv = expr.args.filter((a): a is Exclude<CallArg, { kind: "FoldInvariantArg" }> => a.kind !== "FoldInvariantArg");
        const arrArgTy = (pipedFirst !== null ? pipedFirst.ty : activeMod.exprTypes.get(nonInv[0]!.value)!) as Extract<Ty, { kind: "Array" }>;
        const arrInfo = this.ensureArray(arrArgTy.element);
        const arrVal = pipedFirst !== null ? pipedFirst.expr : this.lowerExpr(nonInv[0]!.value, env, activeMod);
        const limitExpr =
          member === "sum_by"
            ? smtApp(arrInfo.lenField, arrVal)
            : this.lowerExpr(nonInv[pipedFirst !== null ? 0 : 1]!.value, env, activeMod);
        const lamIdx = member === "sum_by" ? (pipedFirst !== null ? 0 : 1) : (pipedFirst !== null ? 1 : 2);
        const lamExpr = nonInv[lamIdx]!.value;
        if (lamExpr.kind !== "LambdaExpr") {
          throw new Error(`AuditDiff: Array.${member} requires a literal lambda expression`);
        }
        const { key: lamKey, freeVars, freeTypes } = this.canonicalLambdaKey(lamExpr, activeMod);
        const boundFree = freeVars.filter((n) => env.has(n));
        const freeExprs = boundFree.map((n) => env.get(n)!);
        // P1: Declare captured free variables with their actual resolved SMT sorts (not hardcoded Int).
        const freeSorts = boundFree.map((n) => {
          const ft = freeTypes.get(n);
          return ft !== undefined ? this.ensureSort(ft) : SMT_INT;
        });
        const freeSig = boundFree.map((n) => {
          const ft = freeTypes.get(n);
          return `${n}:${ft !== undefined ? this.tyKey(ft) : "Int"}`;
        });
        const fullKey = `${this.tyKey(arrArgTy.element)}::${lamKey}::${freeSig.join(",")}`;
        const lamId = this.internLambdaId(fullKey);
        const ufName = `uf_psum_${lamId}`;
        if (!this.pureFns.has(ufName)) {
          this.pureFns.set(ufName, ufName);
          this.addDecl({
            kind: "DeclareFun",
            name: ufName,
            paramSorts: [smtSort(arrInfo.sortName), SMT_INT, ...freeSorts],
            returnSort: SMT_INT,
          });
        }
        return smtApp(ufName, arrVal, limitExpr, ...freeExprs);
      }

      const args = evalArgs(expr.args);
      if ((modSeg === "Text" || modSeg === "Core.Text") && member === "is_empty") {
        this.ensureText();
        if (!this.textIsEmptyDeclared) {
          this.textIsEmptyDeclared = true;
          this.addDecl({ kind: "DeclareFun", name: "taut_text_is_empty", paramSorts: [SMT_TEXT], returnSort: SMT_BOOL });
        }
        return smtApp("taut_text_is_empty", args[0]!);
      }
      if ((modSeg === "Text" || modSeg === "Core.Text") && (member === "utf16_len" || member === "utf8_byte_len" || member === "scalar_count")) {
        this.ensureText();
        const fnName = `taut_text_${member}`;
        if (!this.textLenFuncs.has(fnName)) {
          this.textLenFuncs.add(fnName);
          this.addDecl({ kind: "DeclareFun", name: fnName, paramSorts: [SMT_TEXT], returnSort: SMT_INT });
        }
        return smtApp(fnName, args[0]!);
      }
      if ((modSeg === "Array" || modSeg === "Core.Array") && member === "len") {
        const arrArgTy = (
          pipedFirst !== null
            ? pipedFirst.ty
            : activeMod.exprTypes.get(expr.args[0]!.kind === "FoldInvariantArg" ? expr : expr.args[0]!.value)!
        ) as Extract<Ty, { kind: "Array" }>;
        return smtApp(this.ensureArray(arrArgTy.element).lenField, args[0]!);
      }
      if ((modSeg === "Int" || modSeg === "Core.Int") && member === "div_euclid") {
        return smtEuclidDiv(args[0]!, args[1]!);
      }
      if ((modSeg === "Int" || modSeg === "Core.Int") && member === "rem_euclid") {
        return smtEuclidRem(args[0]!, args[1]!);
      }
      if (activeMod.iface.domains.has(modSeg) && (member === "from_int" || member === "from_decimal")) {
        return args[0]!;
      }
    }

    // Pure user function call -> uninterpreted function (identical symbol across old/new by module+name)
    const calleeName =
      expr.callee.kind === "VarExpr"
        ? expr.callee.name
        : expr.callee.kind === "FieldExpr"
          ? `${expr.callee.target.kind === "PathExpr" ? expr.callee.target.path.segments.map((s) => s.name).join(".") : "m"}.${expr.callee.field.name}`
          : "fn";
    const args = evalArgs(expr.args);
    const paramSorts = expr.args
      .filter((a): a is Exclude<CallArg, { kind: "FoldInvariantArg" }> => a.kind !== "FoldInvariantArg")
      .map((a) => this.ensureSort(activeMod.exprTypes.get(a.value)!));
    const retSort = this.ensureSort(activeMod.exprTypes.get(expr)!);
    const ufName = `uf_${smtSafeId(activeMod.iface.moduleName)}_${smtSafeId(calleeName)}`;
    if (!this.pureFns.has(ufName)) {
      this.pureFns.set(ufName, ufName);
      this.addDecl({ kind: "DeclareFun", name: ufName, paramSorts, returnSort: retSort });
    }
    return smtApp(ufName, ...args);
  }
}

// ============================================================================
// Dual-Entailment Z3 Contract Diff Engine
// ============================================================================

async function runEntailment(
  session: Z3Session,
  id: string,
  smtBody: string,
  rlimit: number,
): Promise<EntailmentCheckResult> {
  const res = await session.check({ id, smtBody, wantModel: true, rlimit });
  return {
    id,
    status: res.status,
    durationMs: res.durationMs,
    model: res.model,
    errorMessage: res.errorMessage,
  };
}

/** R13 #7 + A4 + A5: Recomputes lock hashes from `side.checkedModule` and flags any tampered/stale/unverified lock entry. */
function isSuppliedLockStale(
  side: DiffSide,
  supplied: ModuleContractLock,
  fnName: string,
  requireReportForVerified = false,
): boolean {
  const fresh = buildModuleLock({
    checkedModule: side.checkedModule,
    moduleMap: side.moduleMap,
    verificationReport: side.verificationReport,
    evidenceOverrides: side.evidenceOverrides,
  });
  if (supplied.typesHash !== fresh.typesHash || supplied.invariantsHash !== fresh.invariantsHash) {
    return true;
  }
  if (supplied.realm !== fresh.realm || supplied.level !== fresh.level) {
    return true;
  }
  // A4: Supplied lockfile must match the candidate CheckedModule's complete public function inventory!
  const supKeys = Object.keys(supplied.functions).sort();
  const freshKeys = Object.keys(fresh.functions).sort();
  if (supKeys.length !== freshKeys.length || supKeys.some((k, i) => k !== freshKeys[i])) {
    return true;
  }
  const sFn = supplied.functions[fnName];
  const fFn = fresh.functions[fnName];
  if (sFn === undefined && fFn === undefined) return false;
  if (sFn === undefined || fFn === undefined) return true;
  if (
    sFn.bodyHash !== fFn.bodyHash ||
    sFn.contractHash !== fFn.contractHash ||
    sFn.signatureHash !== fFn.signatureHash ||
    sFn.requiresHash !== fFn.requiresHash ||
    sFn.ensuresHash !== fFn.ensuresHash ||
    (sFn.contractDepsHash ?? "") !== (fFn.contractDepsHash ?? "") ||
    sFn.realm !== fFn.realm ||
    sFn.level !== fFn.level ||
    sFn.isExport !== fFn.isExport ||
    sFn.isRemote !== fFn.isRemote ||
    sFn.isCompleteAnnotated !== fFn.isCompleteAnnotated ||
    sFn.uncheckedExport !== fFn.uncheckedExport ||
    JSON.stringify(sFn.waivers) !== JSON.stringify(fFn.waivers)
  ) {
    return true;
  }
  // A5: Never trust an unverified caller-supplied `newLock` claiming verified evidence without a report!
  if (
    requireReportForVerified &&
    side.verificationReport === undefined &&
    side.evidenceOverrides === undefined &&
    sFn.evidence !== "Unchecked"
  ) {
    return true;
  }
  if (side.verificationReport !== undefined || side.evidenceOverrides !== undefined) {
    if (
      sFn.evidence !== fFn.evidence ||
      sFn.determinacy !== fFn.determinacy ||
      JSON.stringify(sFn.provedModuloDeps) !== JSON.stringify(fFn.provedModuloDeps)
    ) {
      return true;
    }
  }
  return false;
}

/** A5: Checks whether a supplied `verificationReport` carries stale source hashes for `fnName` or any private callee. */
function isSideReportStale(side: DiffSide, fnName: string): boolean {
  if (side.verificationReport === undefined) return false;
  if (isModuleReportStale(side.checkedModule, side.verificationReport)) return true;
  const fnDecl = findFnDecl(side.checkedModule, fnName);
  if (fnDecl === null) return false;
  const fnRep = side.verificationReport.functions.find((r) => r.fnName === fnName);
  return isReportStaleForFn(fnDecl, fnRep);
}

function sigCompatibleForZ3(oldSig: FnSig, newSig: FnSig): boolean {
  if (oldSig.params.length !== newSig.params.length) return false;
  for (let i = 0; i < oldSig.params.length; i++) {
    if (oldSig.params[i]!.name !== newSig.params[i]!.name) return false;
  }
  return true;
}

/**
 * Compares a single function between `oldSide` and `newSide` using real Z3 dual-entailment queries.
 */
export async function diffFunctionContracts(
  oldSide: DiffSide,
  newSide: DiffSide,
  fnName: string,
  options: AuditDiffOptions = {},
  sharedSession?: Z3Session | undefined,
): Promise<FunctionDiffReport> {
  const t0 = performance.now();
  const oldModLock =
    oldSide.lock ??
    buildModuleLock({
      checkedModule: oldSide.checkedModule,
      moduleMap: oldSide.moduleMap,
      verificationReport: oldSide.verificationReport,
      evidenceOverrides: oldSide.evidenceOverrides,
    });
  const newModLock =
    newSide.lock ??
    buildModuleLock({
      checkedModule: newSide.checkedModule,
      moduleMap: newSide.moduleMap,
      verificationReport: newSide.verificationReport,
      evidenceOverrides: newSide.evidenceOverrides,
    });

  const oldLock = oldModLock.functions[fnName];
  const newLock = newModLock.functions[fnName];
  const moduleName = newModLock.moduleName;
  const blockReasons = new Set<BlockReason>();
  const entailments: EntailmentCheckResult[] = [];

  if (oldLock === undefined && newLock !== undefined) {
    blockReasons.add("FunctionAdded");
    if (oldSide.lock !== undefined && isSuppliedLockStale(oldSide, oldModLock, fnName, false)) {
      blockReasons.add("StaleLock");
    }
    if (newSide.lock !== undefined && isSuppliedLockStale(newSide, newModLock, fnName, true)) {
      blockReasons.add("StaleLock");
    }
    return finalizeReport(moduleName, fnName, blockReasons, null, null, entailments, t0);
  }
  if (oldLock !== undefined && newLock === undefined) {
    blockReasons.add("FunctionRemoved");
    if (oldSide.lock !== undefined && isSuppliedLockStale(oldSide, oldModLock, fnName, false)) {
      blockReasons.add("StaleLock");
    }
    if (newSide.lock !== undefined && isSuppliedLockStale(newSide, newModLock, fnName, true)) {
      blockReasons.add("StaleLock");
    }
    return finalizeReport(moduleName, fnName, blockReasons, null, null, entailments, t0);
  }
  if (oldLock === undefined || newLock === undefined) {
    // A4: Function exists in candidate CheckedModule's real inventory even though absent from supplied locks!
    const oldStale = oldSide.lock !== undefined && isSuppliedLockStale(oldSide, oldModLock, fnName, false);
    const newStale = newSide.lock !== undefined && isSuppliedLockStale(newSide, newModLock, fnName, true);
    if (oldStale || newStale) {
      blockReasons.add("StaleLock");
      const inOldSrc = findFnDecl(oldSide.checkedModule, fnName) !== null;
      const inNewSrc = findFnDecl(newSide.checkedModule, fnName) !== null;
      if (!inOldSrc && inNewSrc) blockReasons.add("FunctionAdded");
      if (inOldSrc && !inNewSrc) blockReasons.add("FunctionRemoved");
      return finalizeReport(moduleName, fnName, blockReasons, null, null, entailments, t0);
    }
    throw new Error(`AuditDiff: function '${fnName}' not found in either side`);
  }

  // R13 #7 + A4 + A5: Never blindly trust a caller-supplied lock or stale verification report!
  if (oldSide.lock !== undefined && isSuppliedLockStale(oldSide, oldModLock, fnName, false)) {
    blockReasons.add("StaleLock");
  }
  if (newSide.lock !== undefined && isSuppliedLockStale(newSide, newModLock, fnName, true)) {
    blockReasons.add("StaleLock");
  }
  if (isSideReportStale(oldSide, fnName) || isSideReportStale(newSide, fnName)) {
    blockReasons.add("StaleLock");
  }

  // 1. Metadata, realm, exposure, level, evidence, waiver & TCB gates (R13 strict §4.5.4!)
  if (isRealmWidened(oldLock.realm, newLock.realm)) {
    blockReasons.add("RealmWidened");
  }
  if (oldLock.realm !== newLock.realm) {
    blockReasons.add("RealmChanged");
  }
  if (!oldLock.isExport && newLock.isExport) {
    blockReasons.add("ExposureIncreased");
  }
  if (oldLock.isExport !== newLock.isExport) {
    blockReasons.add("ExposureChanged");
  }
  if (oldLock.isRemote !== newLock.isRemote) {
    blockReasons.add("RemoteSurfaceChanged");
  }
  if (oldLock.isCompleteAnnotated !== newLock.isCompleteAnnotated) {
    blockReasons.add("CompletenessChanged");
  }
  if (!oldLock.uncheckedExport && newLock.uncheckedExport) {
    blockReasons.add("TrustIncreased");
  }
  // R13 #1 (SPEC §4.5.4): `[AUTO-APPROVED]` ONLY for bare `Proved` (NOT `Exhaustive`, NOT `ProvedModulo`!)
  // at L3 with proved full-outcome determinacy and zero new TCB!
  if (newLock.level !== "L3") {
    blockReasons.add("LevelNotL3");
  }
  if (oldLock.level !== newLock.level) {
    blockReasons.add("LevelChanged");
  }
  if (newLock.evidence !== "Proved") {
    blockReasons.add("EvidenceNotProved");
  }
  if (oldLock.evidence !== newLock.evidence) {
    blockReasons.add("EvidenceChanged");
  }
  if (!isSubset(newLock.provedModuloDeps, oldLock.provedModuloDeps)) {
    blockReasons.add("TrustIncreased");
  }
  if (LEVEL_RANK[newLock.level] < LEVEL_RANK[oldLock.level]) {
    blockReasons.add("LevelDowngraded");
  }
  if (
    EVIDENCE_RANK[newLock.evidence] < EVIDENCE_RANK[oldLock.evidence] ||
    (oldLock.evidence === "Proved" && newLock.evidence === "ProvedModulo")
  ) {
    blockReasons.add("EvidenceDowngraded");
  }
  if (!isSubset(newLock.waivers, oldLock.waivers)) {
    blockReasons.add("WaiverAdded");
  }
  if (JSON.stringify(oldLock.waivers) !== JSON.stringify(newLock.waivers)) {
    blockReasons.add("WaiverChanged");
  }
  if (!isSubset(newLock.fails, oldLock.fails)) {
    blockReasons.add("FailsWidened");
  }
  if (!isSubset(newLock.uses, oldLock.uses)) {
    blockReasons.add("UsesWidened");
  }
  // R12: Detect domain bound/scale changes (`Decimal53(2)` -> `Decimal53(1)`) and struct/ADT/error changes!
  if (oldModLock.typesHash !== newModLock.typesHash) {
    blockReasons.add("TypesChanged");
  }
  if (oldModLock.invariantsHash !== newModLock.invariantsHash) {
    blockReasons.add("InvariantChanged");
  }
  // R10: Detect changes to transitive helper functions referenced in requires/ensures/invariants!
  if ((oldLock.contractDepsHash ?? "") !== (newLock.contractDepsHash ?? "")) {
    blockReasons.add("ContractDepChanged");
  }
  if (newLock.determinacy !== "Complete") {
    blockReasons.add("UnderdeterminedBodyChange");
  }

  const oldDecl = findFnDecl(oldSide.checkedModule, fnName);
  const newDecl = findFnDecl(newSide.checkedModule, fnName);
  const oldSig = oldDecl ? oldSide.checkedModule.fnSigs.get(oldDecl) : undefined;
  const newSig = newDecl ? newSide.checkedModule.fnSigs.get(newDecl) : undefined;

  if (oldDecl === null || newDecl === null || oldSig === undefined || newSig === undefined) {
    blockReasons.add("SignatureChanged");
    return finalizeReport(moduleName, fnName, blockReasons, null, null, entailments, t0);
  }

  if (!sigCompatibleForZ3(oldSig, newSig) || oldLock.signatureHash !== newLock.signatureHash) {
    // Allow subset shrinking of fails/uses when params & returnType match
    const paramsMatch = JSON.stringify(oldLock.params) === JSON.stringify(newLock.params);
    const retMatch = oldLock.returnType === newLock.returnType;
    if (!paramsMatch || !retMatch) {
      blockReasons.add("SignatureChanged");
      return finalizeReport(moduleName, fnName, blockReasons, null, null, entailments, t0);
    }
  }

  // 2. Dual-entailment Z3 queries (with input/output invariants + identical alpha-renamed symbols!)
  const rlimit = options.rlimit ?? 1_000_000;
  const ownSession = sharedSession === undefined;
  const session = sharedSession ?? new Z3Session({ ...options, defaultRlimit: rlimit });

  let preRel: PreconditionRelation = "Equivalent";
  let postRel: PostconditionRelation = "Equivalent";

  try {
    const encNew = new DiffSmtEncoder(newSide.checkedModule);

    const paramEnv = new Map<string, SmtExpr>();
    const oldInputAssumptions: SmtExpr[] = [];
    const newInputAssumptions: SmtExpr[] = [];
    for (let i = 0; i < oldSig.params.length; i++) {
      const pOld = oldSig.params[i]!;
      const pNew = newSig.params[i]!;
      const pName = `p_${smtSafeId(pOld.name)}`;
      const pSort = encNew.ensureSort(pOld.type);
      encNew.addDecl({ kind: "DeclareConst", name: pName, sort: pSort });
      const pSym = smtSym(pName);
      paramEnv.set(pOld.name, pSym);
      encNew.collectValueAssumptions(pSym, pOld.type, oldInputAssumptions);
      encNew.collectValueAssumptions(pSym, pNew.type, newInputAssumptions);
    }

    // Build shared outcome sort & assumptions (including nominal invariants on Fail variants too)
    // B3: Register `sharedOutcomeTy` so shrinking `fails E -> {}` lowers `new`'s `match outcome`
    // against the unified `Outcome(T, E)` sort without recognizer sort errors!
    const errTy: Ty =
      oldSig.fails.length === 0
        ? { kind: "Never" }
        : oldSig.fails.length === 1
          ? oldSig.fails[0]!
          : { kind: "ErrorSet", errors: oldSig.fails };
    const outcomeTy = makeOutcomeTy(oldSig.returnType, errTy);
    encNew.setSharedOutcomeTy(outcomeTy);
    const outcomeSort = encNew.ensureSort(outcomeTy);
    encNew.addDecl({ kind: "DeclareConst", name: "outcome", sort: outcomeSort });
    const outSym = smtSym("outcome");
    const outAssumptions: SmtExpr[] = [];
    const outDt = encNew.getDt(outcomeTy);
    const okCtor = outDt.ctors.get("Ok")!;
    const okVal = smtApp(okCtor.fieldNames[0]!, outSym);
    const okAssump: SmtExpr[] = [];
    encNew.collectValueAssumptions(okVal, oldSig.returnType, okAssump);
    if (okAssump.length > 0) {
      outAssumptions.push(smtImplies(smtIsCtor(okCtor.smtCtor, outSym), smtAnd(okAssump)));
    }
    if (oldSig.fails.length > 0) {
      const failCtor = outDt.ctors.get("Fail")!;
      const failVal = smtApp(failCtor.fieldNames[0]!, outSym);
      const errDt = encNew.getDt(errTy);
      for (const eTy of oldSig.fails) {
        const def = oldSide.checkedModule.iface.errors.get(eTy.name);
        if (def === undefined) continue;
        for (const [vn, shape] of def.variants) {
          const cKey = `${def.moduleName}.${def.name}.${vn}`;
          const cInfo = errDt.ctors.get(cKey);
          if (cInfo === undefined) continue;
          const vAssump: SmtExpr[] = [];
          if (shape.kind === "Tuple") {
            for (let i = 0; i < shape.types.length; i++) {
              encNew.collectValueAssumptions(smtApp(cInfo.fieldNames[i]!, failVal), shape.types[i]!, vAssump);
            }
          } else if (shape.kind === "Record") {
            const keys = [...shape.fields.keys()].sort();
            for (let i = 0; i < keys.length; i++) {
              encNew.collectValueAssumptions(smtApp(cInfo.fieldNames[i]!, failVal), shape.fields.get(keys[i]!)!, vAssump);
            }
          }
          if (vAssump.length > 0) {
            outAssumptions.push(
              smtImplies(smtAnd([smtIsCtor(failCtor.smtCtor, outSym), smtIsCtor(cInfo.smtCtor, failVal)]), smtAnd(vAssump)),
            );
          }
        }
      }
    }

    // Lower OLD requires/ensures using `oldSide.checkedModule`'s side tables and
    // NEW requires/ensures using `newSide.checkedModule`'s side tables, sharing `encNew` symbols!
    const oldReq = smtAnd([
      ...oldInputAssumptions,
      ...oldDecl.requires.map((r) => encNew.lowerExpr(r, paramEnv, oldSide.checkedModule)),
    ]);
    const newReq = smtAnd([
      ...newInputAssumptions,
      ...newDecl.requires.map((r) => encNew.lowerExpr(r, paramEnv, newSide.checkedModule)),
    ]);

    const ensEnv = new Map(paramEnv);
    ensEnv.set("outcome", outSym);
    const oldEns = smtAnd(oldDecl.ensures.map((e) => encNew.lowerExpr(e, ensEnv, oldSide.checkedModule)));
    const newEns = smtAnd(newDecl.ensures.map((e) => encNew.lowerExpr(e, ensEnv, newSide.checkedModule)));

    const strFacts = encNew.getStringAssertions();
    const baseDecls = encNew.getDecls();
    const prePrefix = serializeScriptBody(baseDecls, [...strFacts], { omitOptions: true });
    const postPrefix = serializeScriptBody(baseDecls, [...strFacts, ...oldInputAssumptions, ...outAssumptions], { omitOptions: true });

    // Precondition check 1: inv(x) && P_old(x) => P_new(x)  (sat => PreconditionTightened)
    const preOldImpNew = await runEntailment(
      session,
      `${fnName}::Pre_Old=>New`,
      appendToSerializedPrefix(prePrefix, [], [oldReq, smtNot(newReq)]),
      rlimit,
    );
    entailments.push(preOldImpNew);

    // Precondition check 2: inv(x) && P_new(x) => P_old(x)  (sat => DomainWidened!)
    const preNewImpOld = await runEntailment(
      session,
      `${fnName}::Pre_New=>Old`,
      appendToSerializedPrefix(prePrefix, [], [newReq, smtNot(oldReq)]),
      rlimit,
    );
    entailments.push(preNewImpOld);

    if (preOldImpNew.status === "error" || preNewImpOld.status === "error") {
      preRel = "Error";
      blockReasons.add("Error");
    } else if (preOldImpNew.status === "unknown" || preNewImpOld.status === "unknown") {
      preRel = "Unknown";
      blockReasons.add("Unknown");
    } else if (preOldImpNew.status === "unsat" && preNewImpOld.status === "unsat") {
      preRel = "Equivalent";
    } else if (preOldImpNew.status === "unsat" && preNewImpOld.status === "sat") {
      preRel = "DomainWidened";
      blockReasons.add("DomainWidened");
    } else if (preOldImpNew.status === "sat" && preNewImpOld.status === "unsat") {
      preRel = "PreconditionTightened";
      blockReasons.add("PreconditionTightened");
    } else {
      preRel = "Incomparable";
      blockReasons.add("PreconditionIncomparable");
    }

    // Outcome check 1: inv(x) && inv(out) && P_old(x) && Q_new(x, out) => Q_old(x, out) (sat => Weakened)
    const postNewImpOld = await runEntailment(
      session,
      `${fnName}::Post_New=>Old`,
      appendToSerializedPrefix(postPrefix, [], [oldReq, newEns, smtNot(oldEns)]),
      rlimit,
    );
    entailments.push(postNewImpOld);

    // Outcome check 2: inv(x) && inv(out) && P_old(x) && Q_old(x, out) => Q_new(x, out) (sat => StrictStrengthening)
    const postOldImpNew = await runEntailment(
      session,
      `${fnName}::Post_Old=>New`,
      appendToSerializedPrefix(postPrefix, [], [oldReq, oldEns, smtNot(newEns)]),
      rlimit,
    );
    entailments.push(postOldImpNew);

    if (postNewImpOld.status === "error" || postOldImpNew.status === "error") {
      postRel = "Error";
      blockReasons.add("Error");
    } else if (postNewImpOld.status === "unknown" || postOldImpNew.status === "unknown") {
      postRel = "Unknown";
      blockReasons.add("Unknown");
    } else if (postNewImpOld.status === "unsat" && postOldImpNew.status === "unsat") {
      postRel = "Equivalent";
    } else if (postNewImpOld.status === "sat" && postOldImpNew.status === "unsat") {
      postRel = "Weakened";
      blockReasons.add("PostconditionWeakened");
    } else if (postNewImpOld.status === "unsat" && postOldImpNew.status === "sat") {
      postRel = "StrictStrengthening";
      blockReasons.add("StrictStrengthening");
    } else {
      postRel = "Incomparable";
      blockReasons.add("PostconditionIncomparable");
    }
  } catch (err) {
    blockReasons.add("Error");
    entailments.push({
      id: `${fnName}::AuditEncode`,
      status: "error",
      durationMs: performance.now() - t0,
      model: null,
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    preRel = "Error";
    postRel = "Error";
  } finally {
    if (ownSession) {
      await session.close();
    }
  }

  return finalizeReport(moduleName, fnName, blockReasons, preRel, postRel, entailments, t0);
}

function finalizeReport(
  moduleName: string,
  fnName: string,
  blockReasons: Set<BlockReason>,
  preRel: PreconditionRelation | null,
  postRel: PostconditionRelation | null,
  entailments: readonly EntailmentCheckResult[],
  t0: number,
): FunctionDiffReport {
  const reasons = [...blockReasons];
  const verdict = reasons.length === 0 ? "AUTO-APPROVED" : "BLOCKED";
  const summary =
    verdict === "AUTO-APPROVED"
      ? `[AUTO-APPROVED] '${moduleName}.${fnName}' is Equivalent (P_old <=> P_new, Q_old <=> Q_new) with proved determinacy and unchanged trust surface`
      : `[BLOCKED: ${reasons.join(", ")}] '${moduleName}.${fnName}' requires CODEOWNERS approval`;
  return {
    moduleName,
    fnName,
    verdict,
    blockReasons: reasons,
    preconditionRelation: preRel,
    postconditionRelation: postRel,
    entailments,
    summary,
    totalDurationMs: performance.now() - t0,
  };
}

/**
 * Compares all public/exported functions between two modules using a single shared Z3Session.
 */
export async function diffContracts(
  oldSide: DiffSide,
  newSide: DiffSide,
  options: AuditDiffOptions = {},
): Promise<ProgramDiffReport> {
  const t0 = performance.now();
  const freshOldModLock = buildModuleLock({
    checkedModule: oldSide.checkedModule,
    moduleMap: oldSide.moduleMap,
    verificationReport: oldSide.verificationReport,
    evidenceOverrides: oldSide.evidenceOverrides,
  });
  const freshNewModLock = buildModuleLock({
    checkedModule: newSide.checkedModule,
    moduleMap: newSide.moduleMap,
    verificationReport: newSide.verificationReport,
    evidenceOverrides: newSide.evidenceOverrides,
  });
  const oldModLock = oldSide.lock ?? freshOldModLock;
  const newModLock = newSide.lock ?? freshNewModLock;

  // A4: Always include candidate CheckedModule's complete public function inventory!
  const fnNames = [
    ...new Set([
      ...Object.keys(oldModLock.functions),
      ...Object.keys(newModLock.functions),
      ...Object.keys(freshOldModLock.functions),
      ...Object.keys(freshNewModLock.functions),
    ]),
  ].sort();
  const rlimit = options.rlimit ?? 1_000_000;
  const session = new Z3Session({ ...options, defaultRlimit: rlimit });
  try {
    const reports: FunctionDiffReport[] = [];
    // R13 #6 + A6: Emit module-level TypesChanged/InvariantChanged/RealmChanged even with zero public functions!
    if (fnNames.length === 0) {
      const modReasons = new Set<BlockReason>();
      if (oldModLock.typesHash !== newModLock.typesHash) modReasons.add("TypesChanged");
      if (oldModLock.invariantsHash !== newModLock.invariantsHash) modReasons.add("InvariantChanged");
      if (isRealmWidened(oldModLock.realm, newModLock.realm)) modReasons.add("RealmWidened");
      if (oldModLock.realm !== newModLock.realm) modReasons.add("RealmChanged");
      if (LEVEL_RANK[newModLock.level] < LEVEL_RANK[oldModLock.level]) modReasons.add("LevelDowngraded");
      if (oldModLock.level !== newModLock.level) modReasons.add("LevelChanged");
      if (oldSide.lock !== undefined && isSuppliedLockStale(oldSide, oldModLock, "<module>", false)) modReasons.add("StaleLock");
      if (newSide.lock !== undefined && isSuppliedLockStale(newSide, newModLock, "<module>", true)) modReasons.add("StaleLock");
      if (modReasons.size > 0) {
        reports.push(finalizeReport(newModLock.moduleName, "<module>", modReasons, null, null, [], t0));
      }
    }
    for (const fnName of fnNames) {
      reports.push(
        await diffFunctionContracts(
          { ...oldSide, lock: oldModLock },
          { ...newSide, lock: newModLock },
          fnName,
          options,
          session,
        ),
      );
    }
    const allApproved = reports.every((r) => r.verdict === "AUTO-APPROVED");
    return {
      verdict: allApproved ? "AUTO-APPROVED" : "BLOCKED",
      functions: reports,
      totalDurationMs: performance.now() - t0,
    };
  } finally {
    await session.close();
  }
}

/**
 * Compares two serialized `ContractsLockfile` objects for fast metadata-only CI gating
 * (realm/exposure/level/evidence/waiver/invariant drift without needing AST sources).
 */
export function diffLockfilesMetadata(
  oldLockfile: ContractsLockfile,
  newLockfile: ContractsLockfile,
): readonly { readonly moduleName: string; readonly fnName: string; readonly blockReasons: readonly BlockReason[] }[] {
  const findings: { moduleName: string; fnName: string; blockReasons: BlockReason[] }[] = [];
  const modNames = [...new Set([...Object.keys(oldLockfile.modules), ...Object.keys(newLockfile.modules)])].sort();

  for (const modName of modNames) {
    const om = oldLockfile.modules[modName];
    const nm = newLockfile.modules[modName];
    // B5 + A6: Never silently skip added or removed modules (including zero-function types-only modules)!
    if (om === undefined && nm !== undefined) {
      const nKeys = Object.keys(nm.functions).sort();
      if (nKeys.length === 0) {
        findings.push({ moduleName: modName, fnName: "<module>", blockReasons: ["TypesChanged"] });
      } else {
        for (const fnName of nKeys) {
          findings.push({ moduleName: modName, fnName, blockReasons: ["FunctionAdded"] });
        }
      }
      continue;
    }
    if (om !== undefined && nm === undefined) {
      const oKeys = Object.keys(om.functions).sort();
      if (oKeys.length === 0) {
        findings.push({ moduleName: modName, fnName: "<module>", blockReasons: ["TypesChanged"] });
      } else {
        for (const fnName of oKeys) {
          findings.push({ moduleName: modName, fnName, blockReasons: ["FunctionRemoved"] });
        }
      }
      continue;
    }
    if (om === undefined || nm === undefined) continue;
    const fnNames = [...new Set([...Object.keys(om.functions), ...Object.keys(nm.functions)])].sort();
    // R13 #6 + A6: Emit module-level TypesChanged/InvariantChanged/RealmChanged even with zero public functions!
    if (fnNames.length === 0) {
      const modReasons: BlockReason[] = [];
      if (om.typesHash !== nm.typesHash) modReasons.push("TypesChanged");
      if (om.invariantsHash !== nm.invariantsHash) modReasons.push("InvariantChanged");
      if (isRealmWidened(om.realm, nm.realm)) modReasons.push("RealmWidened");
      if (om.realm !== nm.realm) modReasons.push("RealmChanged");
      if (LEVEL_RANK[nm.level] < LEVEL_RANK[om.level]) modReasons.push("LevelDowngraded");
      if (om.level !== nm.level) modReasons.push("LevelChanged");
      if (modReasons.length > 0) {
        findings.push({ moduleName: modName, fnName: "<module>", blockReasons: modReasons });
      }
      continue;
    }
    for (const fnName of fnNames) {
      const ofn = om.functions[fnName];
      const nfn = nm.functions[fnName];
      const reasons: BlockReason[] = [];
      if (ofn === undefined) {
        reasons.push("FunctionAdded");
      } else if (nfn === undefined) {
        reasons.push("FunctionRemoved");
      } else {
        if (isRealmWidened(ofn.realm, nfn.realm)) reasons.push("RealmWidened");
        if (ofn.realm !== nfn.realm) reasons.push("RealmChanged");
        if (!ofn.isExport && nfn.isExport) reasons.push("ExposureIncreased");
        if (ofn.isExport !== nfn.isExport) reasons.push("ExposureChanged");
        if (ofn.isRemote !== nfn.isRemote) reasons.push("RemoteSurfaceChanged");
        if (ofn.isCompleteAnnotated !== nfn.isCompleteAnnotated) reasons.push("CompletenessChanged");
        if (!ofn.uncheckedExport && nfn.uncheckedExport) reasons.push("TrustIncreased");
        if (nfn.level !== "L3") reasons.push("LevelNotL3");
        if (ofn.level !== nfn.level) reasons.push("LevelChanged");
        if (nfn.evidence !== "Proved") reasons.push("EvidenceNotProved");
        if (ofn.evidence !== nfn.evidence) reasons.push("EvidenceChanged");
        if (!isSubset(nfn.provedModuloDeps, ofn.provedModuloDeps)) reasons.push("TrustIncreased");
        if (LEVEL_RANK[nfn.level] < LEVEL_RANK[ofn.level]) reasons.push("LevelDowngraded");
        if (
          EVIDENCE_RANK[nfn.evidence] < EVIDENCE_RANK[ofn.evidence] ||
          (ofn.evidence === "Proved" && nfn.evidence === "ProvedModulo")
        ) {
          reasons.push("EvidenceDowngraded");
        }
        if (!isSubset(nfn.waivers, ofn.waivers)) reasons.push("WaiverAdded");
        if (JSON.stringify(ofn.waivers) !== JSON.stringify(nfn.waivers)) reasons.push("WaiverChanged");
        if (!isSubset(nfn.fails, ofn.fails)) reasons.push("FailsWidened");
        if (!isSubset(nfn.uses, ofn.uses)) reasons.push("UsesWidened");
        if (om.typesHash !== nm.typesHash) reasons.push("TypesChanged");
        if (om.invariantsHash !== nm.invariantsHash) reasons.push("InvariantChanged");
        if ((ofn.contractDepsHash ?? "") !== (nfn.contractDepsHash ?? "")) reasons.push("ContractDepChanged");
        if (nfn.determinacy !== "Complete") reasons.push("UnderdeterminedBodyChange");
      }
      if (reasons.length > 0) {
        findings.push({ moduleName: modName, fnName, blockReasons: reasons });
      }
    }
  }
  return findings;
}
