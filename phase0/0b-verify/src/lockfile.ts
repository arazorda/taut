/**
 * Taut Phase 0B — Canonical, Deterministic Contract Lockfile (`taut.contracts.lock`).
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §4.4, §4.5.
 *
 * Security-first lockfile design:
 * - Zero `status` lines inside `.tt` source; approval & evidence provenance live solely here.
 * - Deterministic key-sorted JSON serialization with SHA-256 content hashes.
 * - Explicitly excludes private helper `uses` sets so private `taut check --fix` propagation
 *   never churns the lockfile (SPEC §4.5.4).
 */

import { createHash } from "node:crypto";
import type {
  AssuranceLevel,
  Expr,
  FnDecl,
  Realm,
} from "../../0a-kernel/src/ast.ts";
import type { CheckedModule, FnSig } from "../../0a-kernel/src/typecheck.ts";
import { effectiveRealm, formatType } from "../../0a-kernel/src/typecheck.ts";
import {
  type DeterminacyReport,
  type FnVerificationReport,
  type ModuleVerificationReport,
  computeFnSourceHashes,
} from "./vcgen.ts";

// ============================================================================
// Lockfile Schema Types
// ============================================================================

export type EvidenceStatus =
  | "Proved"
  | "ProvedModulo"
  | "Exhaustive"
  | "Refuted"
  | "Unknown"
  | "ResourceLimit"
  | "Unchecked";

export type LockDeterminacyStatus =
  | "Complete"
  | "Underdetermined"
  | "Unknown"
  | "Skipped";

export interface FunctionContractLock {
  readonly name: string;
  readonly isPub: boolean;
  readonly isExport: boolean;
  readonly isRemote: boolean;
  readonly isCompleteAnnotated: boolean;
  readonly uncheckedExport: boolean;
  readonly realm: Realm;
  readonly declaredRealm: Realm | null;
  readonly level: AssuranceLevel;
  readonly evidence: EvidenceStatus;
  /** Non-empty when `evidence === "ProvedModulo"` (unverified/assumed transitive deps). */
  readonly provedModuloDeps: readonly string[];
  readonly determinacy: LockDeterminacyStatus;
  /** Explicit `unspecified <field>` waiver identifiers (sorted, deduplicated). */
  readonly waivers: readonly string[];
  readonly params: readonly { readonly name: string; readonly positional: boolean; readonly type: string }[];
  readonly returnType: string;
  readonly fails: readonly string[];
  readonly uses: readonly string[];
  readonly requiresHash: string;
  readonly ensuresHash: string;
  readonly signatureHash: string;
  readonly bodyHash: string;
  readonly contractHash: string;
  /** SHA-256 of transitive closure of helper functions referenced in requires/ensures/invariants (R10). */
  readonly contractDepsHash?: string;
  /** Canonical SMT-LIB2 snapshot of the function's contract (requires + ensures + metadata). */
  readonly smtSnapshot: string;
}

export interface ModuleContractLock {
  readonly moduleName: string;
  readonly realm: Realm;
  readonly declaredRealm: Realm | null;
  readonly level: AssuranceLevel;
  readonly typesHash: string;
  readonly invariantsHash: string;
  readonly functions: Readonly<Record<string, FunctionContractLock>>;
}

export interface ContractsLockfile {
  readonly schemaVersion: 1;
  readonly modules: Readonly<Record<string, ModuleContractLock>>;
}

export interface LockVerificationInput {
  readonly checkedModule: CheckedModule;
  readonly verificationReport?: ModuleVerificationReport | undefined;
  /** Optional program module map so imported contract/invariant helper defs are hashed (A2). */
  readonly moduleMap?: ReadonlyMap<string, CheckedModule> | undefined;
  /** Explicit evidence override per function name (e.g. `ProvedModulo` with deps). */
  readonly evidenceOverrides?: Readonly<
    Record<string, { readonly evidence: EvidenceStatus; readonly provedModuloDeps?: readonly string[] | undefined }>
  > | undefined;
  /** Optional custom SMT snapshot text per function name. */
  readonly smtSnapshots?: Readonly<Record<string, string>> | undefined;
}

/** A5: Checks whether a `FnVerificationReport` carries BOTH valid source hashes matching `fnDecl`. */
export function isReportStaleForFn(fnDecl: FnDecl, report: FnVerificationReport | undefined): boolean {
  if (report === undefined) return false;
  const rh = report as FnVerificationReport & {
    readonly sourceBodyHash?: string | undefined;
    readonly sourceContractsHash?: string | undefined;
  };
  // A5: Require BOTH sourceBodyHash AND sourceContractsHash to be present and match `fnDecl`!
  if (typeof rh.sourceBodyHash !== "string" || typeof rh.sourceContractsHash !== "string") {
    return true;
  }
  const { sourceBodyHash, sourceContractsHash } = computeFnSourceHashes(fnDecl);
  return rh.sourceBodyHash !== sourceBodyHash || rh.sourceContractsHash !== sourceContractsHash;
}

/** A5: Validates ALL function reports (including private callees) in a `ModuleVerificationReport` against `checkedModule`. */
export function isModuleReportStale(
  checkedModule: CheckedModule,
  modReport: ModuleVerificationReport | undefined,
): boolean {
  if (modReport === undefined) return false;
  const declByName = new Map<string, FnDecl>();
  for (const d of checkedModule.module.decls) {
    if (d.kind === "FnDecl") declByName.set(d.name.name, d);
  }
  const reported = new Set<string>();
  for (const fnRep of modReport.functions) {
    const fnDecl = declByName.get(fnRep.fnName);
    if (fnDecl === undefined) return true;
    if (isReportStaleForFn(fnDecl, fnRep)) return true;
    reported.add(fnRep.fnName);
  }
  // Require complete report inventory for every FnDecl with a body (matching verifyModule's inventory)!
  for (const [name, fnDecl] of declByName) {
    if (fnDecl.body !== null && !reported.has(name)) return true;
  }
  return false;
}

/** Resolves an imported module alias (e.g. `Lib` from `import Old.Lib`) or full path (`Old.Lib`) to its canonical module name. */
export function resolveImportedModuleName(mod: CheckedModule, segs: readonly string[]): string | null {
  if (segs.length === 0) return null;
  const full = segs.join(".");
  if (full === mod.iface.moduleName) return mod.iface.moduleName;
  for (const imp of mod.module.imports) {
    const impFull = imp.path.segments.map((s) => s.name).join(".");
    if (impFull === full) return impFull;
  }
  if (segs.length === 1) {
    let matched: string | null = null;
    for (const imp of mod.module.imports) {
      const impSegs = imp.path.segments.map((s) => s.name);
      if (impSegs[impSegs.length - 1] === segs[0]) {
        const impFull = impSegs.join(".");
        if (matched !== null && matched !== impFull) return null;
        matched = impFull;
      }
    }
    return matched;
  }
  return null;
}

// ============================================================================
// Hashing & Canonical AST Normalization
// ============================================================================

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * Produces a deterministic, span-free canonical string representation of an AST expression
 * (immune to whitespace/comments/line-number edits so formatting never churns hashes).
 */
export function canonicalizeExprAst(expr: Expr): string {
  switch (expr.kind) {
    case "IntLitExpr":
      return `Int(${expr.digits})`;
    case "DecimalLitExpr":
      return `Dec(${expr.raw},s=${expr.scale})`;
    case "FloatLitExpr":
      return `F64(${expr.raw})`;
    case "StringLitExpr":
      return `Str(${JSON.stringify(expr.value)})`;
    case "MultilineStringLitExpr":
      return `MStr(${JSON.stringify(expr.value)})`;
    case "BoolLitExpr":
      return expr.value ? "Bool(true)" : "Bool(false)";
    case "UnitExpr":
      return "Unit";
    case "UnreachableExpr":
      return "Unreachable";
    case "VarExpr":
      return `Var(${expr.name})`;
    case "PathExpr":
      return `Path(${expr.path.segments.map((s) => s.name).join(".")})`;
    case "ParenExpr":
      return canonicalizeExprAst(expr.inner);
    case "UnaryExpr":
      return `Un(${expr.op},${canonicalizeExprAst(expr.operand)})`;
    case "BinaryExpr":
      return `Bin(${expr.op},${canonicalizeExprAst(expr.left)},${canonicalizeExprAst(expr.right)})`;
    case "PipeExpr":
      return `Pipe(${canonicalizeExprAst(expr.left)},${canonicalizeExprAst(expr.right)})`;
    case "FieldExpr":
      return `Field(${canonicalizeExprAst(expr.target)}.${expr.field.name})`;
    case "TupleIndexExpr":
      return `TupIdx(${canonicalizeExprAst(expr.target)}.${expr.index})`;
    case "IndexExpr":
      return `Idx(${canonicalizeExprAst(expr.target)},${canonicalizeExprAst(expr.index)})`;
    case "TupleExpr":
      return `Tup(${expr.elements.map(canonicalizeExprAst).join(",")})`;
    case "ArrayExpr":
      return `Arr(${expr.elements.map(canonicalizeExprAst).join(",")})`;
    case "RecordLitExpr": {
      const sp = expr.spread ? `..${canonicalizeExprAst(expr.spread)},` : "";
      const fs = [...expr.fields]
        .sort((a, b) => compareStrings(a.name.name, b.name.name))
        .map((f) => `${f.name.name}:${canonicalizeExprAst(f.value)}`)
        .join(",");
      return `Rec{${sp}${fs}}`;
    }
    case "StructLitExpr": {
      const path = expr.path.segments.map((s) => s.name).join(".");
      const sp = expr.spread ? `..${canonicalizeExprAst(expr.spread)},` : "";
      const fs = [...expr.fields]
        .sort((a, b) => compareStrings(a.name.name, b.name.name))
        .map((f) => `${f.name.name}:${canonicalizeExprAst(f.value)}`)
        .join(",");
      return `Struct(${path}){${sp}${fs}}`;
    }
    case "CallExpr": {
      const args = expr.args.map((a) => {
        if (a.kind === "PositionalArg") return canonicalizeExprAst(a.value);
        if (a.kind === "NamedArg") return `${a.label.name}:${canonicalizeExprAst(a.value)}`;
        return `inv(${a.params.map((p) => p.name).join(",")})=>${canonicalizeExprAst(a.body)}`;
      });
      return `Call(${canonicalizeExprAst(expr.callee)})(${args.join(",")})`;
    }
    case "BlockExpr": {
      const stmts = expr.stmts.map((s) =>
        s.kind === "LetStmt"
          ? `let ${canonicalizePattern(s.pattern)}=${canonicalizeExprAst(s.value)}`
          : `do ${canonicalizeExprAst(s.expr)}`,
      );
      if (expr.tail !== null) stmts.push(canonicalizeExprAst(expr.tail));
      return `Block{${stmts.join(";")}}`;
    }
    case "IfExpr":
      return `If(${canonicalizeExprAst(expr.condition)},${canonicalizeExprAst(expr.thenBranch)},${expr.elseBranch ? canonicalizeExprAst(expr.elseBranch) : "Unit"})`;
    case "MatchExpr": {
      const arms = expr.arms.map(
        (a) => `${canonicalizePattern(a.pattern)}=>${canonicalizeExprAst(a.body)}`,
      );
      return `Match(${canonicalizeExprAst(expr.scrutinee)}){${arms.join(",")}}`;
    }
    case "TryExpr": {
      const arms = expr.arms.map(
        (a) => `${canonicalizePattern(a.pattern)}=>${canonicalizeExprAst(a.body)}`,
      );
      return `Try(${canonicalizeExprAst(expr.body)}){${arms.join(",")}}`;
    }
    case "ForExpr":
      return `For(${canonicalizePattern(expr.pattern)} in ${canonicalizeExprAst(expr.iterable)}){${canonicalizeExprAst(expr.body)}}`;
    case "FailExpr":
      return `Fail(${canonicalizeExprAst(expr.error)})`;
    case "AwaitExpr":
      return `Await(${canonicalizeExprAst(expr.target)})`;
    case "TryPropagateExpr":
      return `TryProp(${canonicalizeExprAst(expr.target)})`;
    case "LambdaExpr":
      return `Lam(${expr.params.map((p) => p.name.name).join(",")})=>${canonicalizeExprAst(expr.body)}`;
  }
}

function canonicalizePattern(pat: import("../../0a-kernel/src/ast.ts").Pattern): string {
  switch (pat.kind) {
    case "WildcardPat":
      return "_";
    case "VarPat":
      return pat.name.name;
    case "LiteralPat":
      if (pat.literal.kind === "Bool") return String(pat.literal.value);
      if (pat.literal.kind === "String") return JSON.stringify(pat.literal.value);
      return `${pat.literal.negative ? "-" : ""}${pat.literal.raw}`;
    case "OrPat":
      return pat.alternatives.map(canonicalizePattern).join("|");
    case "TuplePat":
      return `(${pat.elements.map(canonicalizePattern).join(",")})`;
    case "RecordPat": {
      const fs = [...pat.fields]
        .sort((a, b) => compareStrings(a.name.name, b.name.name))
        .map((f) => `${f.name.name}:${canonicalizePattern(f.pattern)}`);
      if (pat.hasRest) fs.push("..");
      return `{${fs.join(",")}}`;
    }
    case "ConstructorPat": {
      const p = pat.path.segments.map((s) => s.name).join(".");
      if (pat.payload === null) return p;
      if (pat.payload.kind === "Tuple") {
        return `${p}(${pat.payload.args.map(canonicalizePattern).join(",")})`;
      }
      const fs = [...pat.payload.fields]
        .sort((a, b) => compareStrings(a.name.name, b.name.name))
        .map((f) => `${f.name.name}:${canonicalizePattern(f.pattern)}`);
      if (pat.payload.hasRest) fs.push("..");
      return `${p}{${fs.join(",")}}`;
    }
  }
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedUnique(items: readonly string[]): string[] {
  return [...new Set(items)].sort(compareStrings);
}

// ============================================================================
// Building Lockfiles from CheckedModule + Optional Verification Reports
// ============================================================================

function mapEvidenceStatus(report: FnVerificationReport | undefined): EvidenceStatus {
  if (report === undefined) return "Unchecked";
  switch (report.status) {
    case "Proved":
      return "Proved";
    case "Refuted":
      return "Refuted";
    case "Vacuous":
      return "Refuted";
    case "Underdetermined":
      return "Unknown";
    case "Unknown":
      return "Unknown";
    case "Error":
      return "Unchecked";
  }
}

function mapDeterminacyStatus(det: DeterminacyReport | undefined): LockDeterminacyStatus {
  if (det === undefined) return "Skipped";
  return det.status;
}

function collectContractHelperRefs(
  expr: Expr,
  mod: CheckedModule,
  localFns: ReadonlyMap<string, FnDecl>,
  outFns: Set<string>,
  outExternalFns: Set<string>,
  outTypes: Set<string>,
  outLets?: Set<string>,
  outExternalTypes?: Set<string>,
): void {
  const visit = (node: Expr): void => {
    switch (node.kind) {
      case "CallExpr": {
        const callee = node.callee;
        if (callee.kind === "VarExpr") {
          if (localFns.has(callee.name)) outFns.add(callee.name);
        } else if (callee.kind === "FieldExpr" && callee.target.kind === "PathExpr") {
          const segs = callee.target.path.segments.map((s) => s.name);
          const modKey = segs.join(".");
          if (modKey === mod.iface.moduleName && localFns.has(callee.field.name)) {
            outFns.add(callee.field.name);
          } else if (segs.length === 1 && mod.iface.domains.has(segs[0]!)) {
            outTypes.add(segs[0]!);
          } else {
            // A2: Record user imported module helper references (e.g. `Lib.cap` -> `Old.Lib::cap`),
            // excluding immutable built-in `Core.*` stdlib modules so `Decimal.mul_int(a, 2)` == `a + a`.
            const impMod = resolveImportedModuleName(mod, segs);
            if (impMod !== null && impMod !== mod.iface.moduleName && !impMod.startsWith("Core.")) {
              outExternalFns.add(`${impMod}::${callee.field.name}`);
            } else if (segs.length >= 2) {
              const parentMod = resolveImportedModuleName(mod, segs.slice(0, -1));
              if (parentMod !== null && parentMod !== mod.iface.moduleName && !parentMod.startsWith("Core.")) {
                if (outExternalTypes !== undefined) {
                  outExternalTypes.add(`${parentMod}::${segs[segs.length - 1]!}`);
                }
                outExternalFns.add(`${parentMod}::${segs[segs.length - 1]}.${callee.field.name}`);
              }
            }
          }
        } else if (
          callee.kind === "FieldExpr" &&
          callee.target.kind === "FieldExpr" &&
          callee.target.target.kind === "PathExpr"
        ) {
          const modSegs = callee.target.target.path.segments.map((s) => s.name);
          const domName = callee.target.field.name;
          const parentMod = resolveImportedModuleName(mod, modSegs);
          if (parentMod !== null && !parentMod.startsWith("Core.")) {
            if (parentMod === mod.iface.moduleName) {
              outTypes.add(domName);
            } else if (outExternalTypes !== undefined) {
              outExternalTypes.add(`${parentMod}::${domName}`);
            } else {
              outExternalFns.add(`${parentMod}::${domName}.${callee.field.name}`);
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
      case "PipeExpr":
        visit(node.left);
        visit(node.right);
        return;
      case "VarExpr": {
        if (localFns.has(node.name)) outFns.add(node.name);
        else if (outLets !== undefined) outLets.add(node.name);
        return;
      }
      case "FieldExpr": {
        if (node.target.kind === "PathExpr") {
          const segs = node.target.path.segments.map((s) => s.name);
          if (segs.length === 1 && mod.iface.domains.has(segs[0]!)) {
            outTypes.add(segs[0]!);
          } else {
            const impMod = resolveImportedModuleName(mod, segs);
            if (impMod !== null && impMod !== mod.iface.moduleName && !impMod.startsWith("Core.")) {
              outExternalFns.add(`${impMod}::${node.field.name}`);
            } else if (segs.length >= 2) {
              const parentMod = resolveImportedModuleName(mod, segs.slice(0, -1));
              if (parentMod !== null && parentMod !== mod.iface.moduleName && !parentMod.startsWith("Core.")) {
                const domName = segs[segs.length - 1]!;
                if (
                  outExternalTypes !== undefined &&
                  (node.field.name === "max" || node.field.name === "min" || node.field.name === "zero")
                ) {
                  outExternalTypes.add(`${parentMod}::${domName}`);
                } else {
                  outExternalFns.add(`${parentMod}::${domName}.${node.field.name}`);
                }
              }
            }
          }
        } else if (node.target.kind === "FieldExpr" && node.target.target.kind === "PathExpr") {
          // Qualified domain constant access: `Lib.D.max` / `Lib.D.min` / `Lib.D.zero`
          const modSegs = node.target.target.path.segments.map((s) => s.name);
          const domName = node.target.field.name;
          const parentMod = resolveImportedModuleName(mod, modSegs);
          if (parentMod !== null && !parentMod.startsWith("Core.")) {
            if (parentMod === mod.iface.moduleName) {
              outTypes.add(domName);
            } else if (
              outExternalTypes !== undefined &&
              (node.field.name === "max" || node.field.name === "min" || node.field.name === "zero")
            ) {
              outExternalTypes.add(`${parentMod}::${domName}`);
            } else {
              outExternalFns.add(`${parentMod}::${domName}.${node.field.name}`);
            }
          }
        }
        visit(node.target);
        return;
      }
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
      case "StructLitExpr": {
        const segs = node.path.segments;
        if (segs.length === 1) outTypes.add(segs[0]!.name);
        if (segs.length >= 2) {
          const parentMod = resolveImportedModuleName(mod, segs.slice(0, -1).map((s) => s.name));
          if (parentMod !== null && parentMod !== mod.iface.moduleName) {
            outExternalFns.add(`${parentMod}::${segs[segs.length - 1]!.name}`);
          }
        }
        if (node.spread !== null) visit(node.spread);
        for (const f of node.fields) visit(f.value);
        return;
      }
      case "LambdaExpr":
        visit(node.body);
        return;
      default:
        return;
    }
  };
  visit(expr);
}

function collectNominalNamesFromTy(
  ty: import("../../0a-kernel/src/patterns.ts").Ty,
  out: Set<string>,
  modName: string,
  outExternalTypes?: Set<string>,
): void {
  switch (ty.kind) {
    case "Domain":
    case "Opaque":
    case "Struct":
    case "Adt":
    case "Error":
      if (ty.moduleName === modName) {
        out.add(ty.name);
      } else if (outExternalTypes !== undefined) {
        outExternalTypes.add(`${ty.moduleName}::${ty.name}`);
      }
      if ("args" in ty) {
        for (const a of ty.args) collectNominalNamesFromTy(a, out, modName, outExternalTypes);
      }
      return;
    case "Array":
      collectNominalNamesFromTy(ty.element, out, modName, outExternalTypes);
      return;
    case "Tuple":
      for (const e of ty.elements) collectNominalNamesFromTy(e, out, modName, outExternalTypes);
      return;
    case "Record":
      for (const v of ty.fields.values()) collectNominalNamesFromTy(v, out, modName, outExternalTypes);
      return;
    case "Fn":
      for (const p of ty.params) collectNominalNamesFromTy(p, out, modName, outExternalTypes);
      collectNominalNamesFromTy(ty.returnType, out, modName, outExternalTypes);
      return;
    case "Secret":
      collectNominalNamesFromTy(ty.inner, out, modName, outExternalTypes);
      return;
    default:
      return;
  }
}

function formatNominalDefPart(mod: CheckedModule, tName: string): string | null {
  const dom = mod.iface.domains.get(tName);
  if (dom !== undefined) {
    const baseStr =
      dom.base.kind === "Decimal53" || dom.base.kind === "DecimalBig"
        ? `${dom.base.kind}(${dom.base.scale})`
        : dom.base.kind;
    const invs = dom.decl.invariants.map(canonicalizeExprAst).join("&&");
    return `domain:${tName}:${baseStr}:${dom.min}..=${dom.max}|inv:${invs}`;
  }
  const opq = mod.iface.opaques.get(tName);
  if (opq !== undefined) {
    const invs = opq.decl.invariants.map(canonicalizeExprAst).join("&&");
    return `opaque:${tName}(${opq.typeParams.join(",")})=${opq.baseType ? formatType(opq.baseType) : "<foreign>"}|inv:${invs}`;
  }
  const st = mod.iface.structs.get(tName);
  if (st !== undefined) {
    const fs = st.fieldOrder.map((fn) => `${fn}:${formatType(st.fields.get(fn)!)}`).join(",");
    const invs = st.decl.invariants.map(canonicalizeExprAst).join("&&");
    return `struct:${tName}(${st.typeParams.join(",")}){${fs}}|inv:${invs}`;
  }
  const adt = mod.iface.adts.get(tName);
  if (adt !== undefined) {
    const vs = [...adt.variants.entries()]
      .sort(([a], [b]) => compareStrings(a, b))
      .map(([vn, sh]) => {
        if (sh.kind === "Nullary") return vn;
        if (sh.kind === "Tuple") return `${vn}(${sh.types.map(formatType).join(",")})`;
        const fs = [...sh.fields.entries()]
          .sort(([a], [b]) => compareStrings(a, b))
          .map(([fk, fv]) => `${fk}:${formatType(fv)}`)
          .join(",");
        return `${vn}{${fs}}`;
      })
      .join("|");
    return `type:${adt.isOpen ? "open:" : ""}${tName}(${adt.typeParams.join(",")})=${vs}`;
  }
  const err = mod.iface.errors.get(tName);
  if (err !== undefined) {
    const vs = [...err.variants.entries()]
      .sort(([a], [b]) => compareStrings(a, b))
      .map(([vn, sh]) => {
        if (sh.kind === "Nullary") return vn;
        if (sh.kind === "Tuple") return `${vn}(${sh.types.map(formatType).join(",")})`;
        const fs = [...sh.fields.entries()]
          .sort(([a], [b]) => compareStrings(a, b))
          .map(([fk, fv]) => `${fk}:${formatType(fv)}`)
          .join(",");
        return `${vn}{${fs}}`;
      })
      .join("|");
    return `error:${tName}=${vs}`;
  }
  return null;
}

/**
 * R10 + A1 + A2: Computes canonical hash strings for the transitive closure of local helpers,
 * top-level `let` initializers, canonical nominal type defs/bounds/scales/fields/invariants,
 * and imported contract/invariant helper bindings (plus transitive defs when `moduleMap` is provided).
 */
function collectTransitiveContractDepParts(
  mod: CheckedModule,
  localFns: ReadonlyMap<string, FnDecl>,
  seedFns: Set<string>,
  seedExternalFns: Set<string>,
  seedTypes: Set<string>,
  seedExternalTypes: Set<string>,
  excludeFnName: string | null,
  moduleMap: ReadonlyMap<string, CheckedModule> | undefined,
  visitedExtFns: Set<string> = new Set(),
  visitedExtTypes: Set<string> = new Set(),
  initialLets?: Set<string>,
): string[] {
  const modName = mod.iface.moduleName;
  const localLets = new Map<string, import("../../0a-kernel/src/ast.ts").LetDecl>();
  for (const d of mod.module.decls) {
    if (d.kind === "LetDecl") localLets.set(d.name.name, d);
  }
  const seedLets = new Set<string>(initialLets);
  const visitedLets = new Set<string>();
  const visitedFns = new Set<string>();
  const visitedTypes = new Set<string>();
  const fnQueue = [...seedFns];
  const typeQueue = [...seedTypes];
  const letQueue: string[] = [];

  const enqueueDiscovered = (): void => {
    for (const f of seedFns) {
      if (!visitedFns.has(f)) fnQueue.push(f);
    }
    for (const t of seedTypes) {
      if (!visitedTypes.has(t)) typeQueue.push(t);
    }
    for (const l of seedLets) {
      if (localLets.has(l) && !visitedLets.has(l)) letQueue.push(l);
    }
  };
  enqueueDiscovered();

  while (fnQueue.length > 0 || typeQueue.length > 0 || letQueue.length > 0) {
    while (fnQueue.length > 0) {
      const name = fnQueue.pop()!;
      if (visitedFns.has(name)) continue;
      visitedFns.add(name);
      const decl = localFns.get(name);
      if (decl === undefined) continue;
      const sig = mod.fnSigs.get(decl);
      if (sig !== undefined) {
        for (const p of sig.params) collectNominalNamesFromTy(p.type, seedTypes, modName, seedExternalTypes);
        collectNominalNamesFromTy(sig.returnType, seedTypes, modName, seedExternalTypes);
        for (const e of sig.fails) collectNominalNamesFromTy(e, seedTypes, modName, seedExternalTypes);
      }
      for (const r of decl.requires) collectContractHelperRefs(r, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);
      for (const e of decl.ensures) collectContractHelperRefs(e, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);
      if (decl.decreases !== null) collectContractHelperRefs(decl.decreases, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);
      if (decl.body !== null) collectContractHelperRefs(decl.body, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);
      enqueueDiscovered();
    }
    while (letQueue.length > 0) {
      const lName = letQueue.pop()!;
      if (visitedLets.has(lName)) continue;
      visitedLets.add(lName);
      const lDecl = localLets.get(lName);
      if (lDecl === undefined) continue;
      const valIface = mod.iface.values.get(lName);
      if (valIface !== undefined) {
        collectNominalNamesFromTy(valIface.type, seedTypes, modName, seedExternalTypes);
      }
      collectContractHelperRefs(lDecl.value, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);
      enqueueDiscovered();
    }
    while (typeQueue.length > 0) {
      const tName = typeQueue.pop()!;
      if (visitedTypes.has(tName)) continue;
      visitedTypes.add(tName);
      const dom = mod.iface.domains.get(tName);
      if (dom !== undefined) {
        for (const inv of dom.decl.invariants) collectContractHelperRefs(inv, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);
      }
      const st = mod.iface.structs.get(tName);
      if (st !== undefined) {
        // A1: Recursively traverse ALL struct field types so `Box { value: Small }` reaches `Small`'s invariant!
        for (const ft of st.fields.values()) collectNominalNamesFromTy(ft, seedTypes, modName, seedExternalTypes);
        for (const inv of st.decl.invariants) collectContractHelperRefs(inv, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);
      }
      const adt = mod.iface.adts.get(tName);
      if (adt !== undefined) {
        // A1: Recursively traverse ALL ADT variant payloads!
        for (const sh of adt.variants.values()) {
          if (sh.kind === "Tuple") {
            for (const vt of sh.types) collectNominalNamesFromTy(vt, seedTypes, modName, seedExternalTypes);
          } else if (sh.kind === "Record") {
            for (const vt of sh.fields.values()) collectNominalNamesFromTy(vt, seedTypes, modName, seedExternalTypes);
          }
        }
      }
      const opq = mod.iface.opaques.get(tName);
      if (opq !== undefined) {
        // A1: Traverse opaque base type!
        if (opq.baseType !== null) collectNominalNamesFromTy(opq.baseType, seedTypes, modName, seedExternalTypes);
        for (const inv of opq.decl.invariants) collectContractHelperRefs(inv, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);
      }
      const err = mod.iface.errors.get(tName);
      if (err !== undefined) {
        for (const sh of err.variants.values()) {
          if (sh.kind === "Tuple") {
            for (const vt of sh.types) collectNominalNamesFromTy(vt, seedTypes, modName, seedExternalTypes);
          } else if (sh.kind === "Record") {
            for (const vt of sh.fields.values()) collectNominalNamesFromTy(vt, seedTypes, modName, seedExternalTypes);
          }
        }
      }
      enqueueDiscovered();
    }
  }

  if (excludeFnName !== null) visitedFns.delete(excludeFnName);

  const parts: string[] = [];
  for (const name of [...visitedFns].sort(compareStrings)) {
    const d = localFns.get(name)!;
    const s = mod.fnSigs.get(d);
    const sigStr =
      s !== undefined
        ? JSON.stringify({
            params: s.params.map((p) => [p.name, formatType(p.type)]),
            ret: formatType(s.returnType),
            fails: sortedUnique(s.fails.map((e) => `${e.moduleName}.${e.name}`)),
            uses: sortedUnique(s.uses),
          })
        : "";
    parts.push(
      `fn:${name}|sig:${sigStr}|req:${d.requires.map(canonicalizeExprAst).join("&&")}|ens:${d.ensures.map(canonicalizeExprAst).join("&&")}|body:${d.body ? canonicalizeExprAst(d.body) : "<no-body>"}`,
    );
  }
  for (const lName of [...visitedLets].sort(compareStrings)) {
    const lDecl = localLets.get(lName)!;
    const valIface = mod.iface.values.get(lName);
    const tyStr = valIface !== undefined ? formatType(valIface.type) : "";
    parts.push(`let:${lName}|ty:${tyStr}|val:${canonicalizeExprAst(lDecl.value)}`);
  }
  for (const tName of [...visitedTypes].sort(compareStrings)) {
    // Skip bare local `error` defs (already hashed in `typesHash`) so shrinking `fails { E } -> {}`
    // stays AUTO-APPROVED while nested `Domain`/`Struct`/`Opaque` payloads inside `E` remain hashed!
    if (mod.iface.errors.has(tName)) continue;
    const defPart = formatNominalDefPart(mod, tName);
    if (defPart !== null) parts.push(`ty:${defPart}`);
  }
  for (const ext of [...seedExternalFns].sort(compareStrings)) {
    const sep = ext.indexOf("::");
    const extModName = ext.slice(0, sep);
    const extMember = ext.slice(sep + 2);
    const extMod = moduleMap?.get(extModName);
    let extra = "";
    if (extMod !== undefined && !extMember.includes(".") && !visitedExtFns.has(ext)) {
      visitedExtFns.add(ext);
      const extLocalFns = new Map<string, FnDecl>();
      for (const d of extMod.module.decls) {
        if (d.kind === "FnDecl") extLocalFns.set(d.name.name, d);
      }
      const extFn = extLocalFns.get(extMember);
      if (extFn !== undefined) {
        const { sourceBodyHash, sourceContractsHash } = computeFnSourceHashes(extFn);
        extra = `|c:${sourceContractsHash}|b:${sourceBodyHash}`;
        // A2: Recurse transitively inside the imported module (`Lib.cap -> private lim` & nested types)!
        const subFns = new Set<string>([extMember]);
        const subExtFns = new Set<string>();
        const subTypes = new Set<string>();
        const subExtTypes = new Set<string>();
        const extSig = extMod.fnSigs.get(extFn);
        if (extSig !== undefined) {
          for (const p of extSig.params) collectNominalNamesFromTy(p.type, subTypes, extModName, subExtTypes);
          collectNominalNamesFromTy(extSig.returnType, subTypes, extModName, subExtTypes);
          for (const e of extSig.fails) collectNominalNamesFromTy(e, subTypes, extModName, subExtTypes);
        }
        const subParts = collectTransitiveContractDepParts(
          extMod,
          extLocalFns,
          subFns,
          subExtFns,
          subTypes,
          subExtTypes,
          extMember,
          moduleMap,
          visitedExtFns,
          visitedExtTypes,
        );
        if (subParts.length > 0) {
          extra += `|deps:${sha256Hex(subParts.join("\n"))}`;
        }
      } else {
        // Also resolve imported top-level `LetDecl` (e.g. `Lib.lim`) and recurse into its deps!
        const extLet = extMod.module.decls.find(
          (d): d is import("../../0a-kernel/src/ast.ts").LetDecl => d.kind === "LetDecl" && d.name.name === extMember,
        );
        if (extLet !== undefined) {
          const valIface = extMod.iface.values.get(extMember);
          const tyStr = valIface !== undefined ? formatType(valIface.type) : "";
          extra = `|let_ty:${tyStr}|let_val:${canonicalizeExprAst(extLet.value)}`;
          const subTypes = new Set<string>();
          const subExtTypes = new Set<string>();
          if (valIface !== undefined) {
            collectNominalNamesFromTy(valIface.type, subTypes, extModName, subExtTypes);
          }
          const subParts = collectTransitiveContractDepParts(
            extMod,
            extLocalFns,
            new Set<string>(),
            new Set<string>(),
            subTypes,
            subExtTypes,
            null,
            moduleMap,
            visitedExtFns,
            visitedExtTypes,
            new Set<string>([extMember]),
          );
          if (subParts.length > 0) {
            extra += `|deps:${sha256Hex(subParts.join("\n"))}`;
          }
        }
      }
    }
    parts.push(`ext:${ext}${extra}`);
  }
  for (const extTy of [...seedExternalTypes].sort(compareStrings)) {
    const sep = extTy.indexOf("::");
    const extModName = extTy.slice(0, sep);
    const extTypeName = extTy.slice(sep + 2);
    const extMod = moduleMap?.get(extModName);
    let extra = "";
    if (extMod !== undefined && !visitedExtTypes.has(extTy)) {
      visitedExtTypes.add(extTy);
      // A1: Recurse transitively into imported nominal type definitions & invariants (`Box { d: Lib.D }`)!
      const extLocalFns = new Map<string, FnDecl>();
      for (const d of extMod.module.decls) {
        if (d.kind === "FnDecl") extLocalFns.set(d.name.name, d);
      }
      const invTexts: string[] = [];
      const dom = extMod.iface.domains.get(extTypeName);
      if (dom !== undefined && dom.decl.invariants.length > 0) {
        invTexts.push(`dom:${dom.decl.invariants.map(canonicalizeExprAst).join("&&")}`);
      }
      const st = extMod.iface.structs.get(extTypeName);
      if (st !== undefined && st.decl.invariants.length > 0) {
        invTexts.push(`st:${st.decl.invariants.map(canonicalizeExprAst).join("&&")}`);
      }
      const opq = extMod.iface.opaques.get(extTypeName);
      if (opq !== undefined && opq.decl.invariants.length > 0) {
        invTexts.push(`opq:${opq.decl.invariants.map(canonicalizeExprAst).join("&&")}`);
      }
      const subParts = collectTransitiveContractDepParts(
        extMod,
        extLocalFns,
        new Set<string>(),
        new Set<string>(),
        new Set<string>([extTypeName]),
        new Set<string>(),
        null,
        moduleMap,
        visitedExtFns,
        visitedExtTypes,
      );
      if (invTexts.length > 0 || subParts.length > 0) {
        extra = `|inv:${sha256Hex([...invTexts, ...subParts].join("\n"))}`;
      }
    }
    parts.push(`ext_ty:${extTy}${extra}`);
  }
  return parts;
}

/**
 * R10 + A1 + A2: Hashes the transitive closure of ALL helper functions referenced in `requires`,
 * `ensures`, `decreases`, or invariants of types (and nested fields!) appearing in `fnDecl`'s
 * signature/contracts, plus canonical imported helper bindings.
 * Private helpers used ONLY in executable bodies are intentionally excluded (zero `--fix` churn!).
 */
function computeContractDepsHash(
  mod: CheckedModule,
  fnDecl: FnDecl,
  fnSig: FnSig,
  moduleMap: ReadonlyMap<string, CheckedModule> | undefined,
): string {
  const localFns = new Map<string, FnDecl>();
  for (const d of mod.module.decls) {
    if (d.kind === "FnDecl") localFns.set(d.name.name, d);
  }
  const modName = mod.iface.moduleName;
  const seedFns = new Set<string>();
  const seedExternalFns = new Set<string>();
  const seedTypes = new Set<string>();
  const seedExternalTypes = new Set<string>();
  const seedLets = new Set<string>();

  for (const p of fnSig.params) collectNominalNamesFromTy(p.type, seedTypes, modName, seedExternalTypes);
  collectNominalNamesFromTy(fnSig.returnType, seedTypes, modName, seedExternalTypes);
  for (const e of fnSig.fails) collectNominalNamesFromTy(e, seedTypes, modName, seedExternalTypes);
  for (const r of fnDecl.requires) collectContractHelperRefs(r, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);
  for (const e of fnDecl.ensures) collectContractHelperRefs(e, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);
  if (fnDecl.decreases !== null) collectContractHelperRefs(fnDecl.decreases, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);

  const parts = collectTransitiveContractDepParts(
    mod,
    localFns,
    seedFns,
    seedExternalFns,
    seedTypes,
    seedExternalTypes,
    fnDecl.name.name,
    moduleMap,
    new Set(),
    new Set(),
    seedLets,
  );
  return sha256Hex(parts.join("\n"));
}

function buildFunctionLock(
  mod: CheckedModule,
  fnDecl: FnDecl,
  fnSig: FnSig,
  report: FnVerificationReport | undefined,
  moduleReportStale: boolean,
  override: { readonly evidence: EvidenceStatus; readonly provedModuloDeps?: readonly string[] | undefined } | undefined,
  customSnapshot: string | undefined,
  moduleMap: ReadonlyMap<string, CheckedModule> | undefined,
): FunctionContractLock {
  const header = mod.module.header;
  const effRealm = effectiveRealm(header.realm);
  const isCompleteAnnotated = fnDecl.attrs.some((a) => a.name.name === "complete");
  const uncheckedExport = fnDecl.attrs.some((a) => a.name.name === "unchecked_export");
  const isRemote = fnDecl.modifier === "remote";
  const waivers = sortedUnique(fnDecl.unspecified.map((u) => u.name));

  const params = fnSig.params.map((p) => ({
    name: p.name,
    positional: p.positional,
    type: formatType(p.type),
  }));
  const returnType = formatType(fnSig.returnType);
  const fails = sortedUnique(fnSig.fails.map((e) => `${e.moduleName}.${e.name}`));
  const uses = sortedUnique(fnSig.uses);

  const reqCanon = fnDecl.requires.map(canonicalizeExprAst).join(" && ");
  const ensCanon = fnDecl.ensures.map(canonicalizeExprAst).join(" && ");
  const bodyCanon = fnDecl.body !== null ? canonicalizeExprAst(fnDecl.body) : "<no-body>";

  const sigCanon = JSON.stringify({
    name: fnSig.name,
    params,
    returnType,
    fails,
    uses,
    whereBounds: [...fnSig.whereBounds.entries()]
      .sort(([a], [b]) => compareStrings(a, b))
      .map(([k, v]) => [k, sortedUnique(v)]),
    isCommutative: fnSig.isCommutative,
  });

  const requiresHash = sha256Hex(reqCanon);
  const ensuresHash = sha256Hex(ensCanon);
  const signatureHash = sha256Hex(sigCanon);
  const bodyHash = sha256Hex(bodyCanon);
  const contractDepsHash = computeContractDepsHash(mod, fnDecl, fnSig, moduleMap);
  const contractHash = sha256Hex(
    JSON.stringify({
      signatureHash,
      requiresHash,
      ensuresHash,
      contractDepsHash,
      waivers,
      isCompleteAnnotated,
      realm: effRealm,
      isExport: fnDecl.isExport,
      isRemote,
      uncheckedExport,
      level: header.level,
    }),
  );

  // A5: Reject stale reports whose source hashes (or any private callee's hashes) do not match!
  const reportStale = moduleReportStale || isReportStaleForFn(fnDecl, report);
  const evidence = override?.evidence ?? (reportStale ? "Unchecked" : mapEvidenceStatus(report));
  const provedModuloDeps =
    evidence === "ProvedModulo" ? sortedUnique(override?.provedModuloDeps ?? []) : [];
  const determinacy = reportStale ? "Unknown" : mapDeterminacyStatus(report?.determinacy);

  const smtSnapshot =
    customSnapshot ??
    [
      `; fn ${mod.iface.moduleName}.${fnSig.name} (${header.level}, realm ${effRealm})`,
      `; params: ${params.map((p) => `${p.name}: ${p.type}`).join(", ")} -> ${returnType}`,
      `; fails: {${fails.join(", ")}} uses: {${uses.join(", ")}}`,
      `; requires: ${reqCanon || "true"}`,
      `; ensures: ${ensCanon || "true"}`,
    ].join("\n");

  return {
    name: fnSig.name,
    isPub: fnDecl.isPub,
    isExport: fnDecl.isExport,
    isRemote,
    isCompleteAnnotated,
    uncheckedExport,
    realm: effRealm,
    declaredRealm: header.realm,
    level: header.level,
    evidence,
    provedModuloDeps,
    determinacy,
    waivers,
    params,
    returnType,
    fails,
    uses,
    requiresHash,
    ensuresHash,
    signatureHash,
    bodyHash,
    contractHash,
    contractDepsHash,
    smtSnapshot,
  };
}

function hashModuleTypesAndInvariants(
  mod: CheckedModule,
  moduleMap: ReadonlyMap<string, CheckedModule> | undefined,
): {
  readonly typesHash: string;
  readonly invariantsHash: string;
} {
  const typeParts: string[] = [];
  const invParts: string[] = [];
  const localFns = new Map<string, FnDecl>();
  for (const d of mod.module.decls) {
    if (d.kind === "FnDecl") localFns.set(d.name.name, d);
  }
  const seedFns = new Set<string>();
  const seedExternalFns = new Set<string>();
  const seedTypes = new Set<string>();
  const seedExternalTypes = new Set<string>();
  const seedLets = new Set<string>();

  for (const [name, dom] of [...mod.iface.domains.entries()].sort(([a], [b]) => compareStrings(a, b))) {
    // R12: Include explicit Decimal53/DecimalBig scale so `Decimal53(2) 0.00..=1.00` != `Decimal53(1) 0.0..=10.0`!
    const baseStr =
      dom.base.kind === "Decimal53" || dom.base.kind === "DecimalBig"
        ? `${dom.base.kind}(${dom.base.scale})`
        : dom.base.kind;
    typeParts.push(`domain:${name}:${baseStr}:${dom.min}..=${dom.max}`);
    if (dom.decl.invariants.length > 0) {
      invParts.push(`domain:${name}:${dom.decl.invariants.map(canonicalizeExprAst).join("&&")}`);
      for (const inv of dom.decl.invariants) collectContractHelperRefs(inv, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);
    }
  }
  for (const [name, opq] of [...mod.iface.opaques.entries()].sort(([a], [b]) => compareStrings(a, b))) {
    typeParts.push(`opaque:${name}(${opq.typeParams.join(",")})=${opq.baseType ? formatType(opq.baseType) : "<foreign>"}`);
    if (opq.decl.invariants.length > 0) {
      invParts.push(`opaque:${name}:${opq.decl.invariants.map(canonicalizeExprAst).join("&&")}`);
      for (const inv of opq.decl.invariants) collectContractHelperRefs(inv, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);
    }
  }
  for (const [name, st] of [...mod.iface.structs.entries()].sort(([a], [b]) => compareStrings(a, b))) {
    const fs = st.fieldOrder.map((fn) => `${fn}:${formatType(st.fields.get(fn)!)}`).join(",");
    typeParts.push(`struct:${name}(${st.typeParams.join(",")}){${fs}}`);
    if (st.decl.invariants.length > 0) {
      invParts.push(`struct:${name}:${st.decl.invariants.map(canonicalizeExprAst).join("&&")}`);
      for (const inv of st.decl.invariants) collectContractHelperRefs(inv, mod, localFns, seedFns, seedExternalFns, seedTypes, seedLets, seedExternalTypes);
    }
  }
  // A1: Include transitive private/imported helper, LetDecl, and nominal type definitions referenced from any module invariant!
  if (seedFns.size > 0 || seedExternalFns.size > 0 || seedLets.size > 0 || seedExternalTypes.size > 0) {
    const depParts = collectTransitiveContractDepParts(
      mod,
      localFns,
      seedFns,
      seedExternalFns,
      seedTypes,
      seedExternalTypes,
      null,
      moduleMap,
      new Set(),
      new Set(),
      seedLets,
    );
    invParts.push(...depParts);
  }
  for (const [name, adt] of [...mod.iface.adts.entries()].sort(([a], [b]) => compareStrings(a, b))) {
    const vs = [...adt.variants.entries()]
      .sort(([a], [b]) => compareStrings(a, b))
      .map(([vn, sh]) => {
        if (sh.kind === "Nullary") return vn;
        if (sh.kind === "Tuple") return `${vn}(${sh.types.map(formatType).join(",")})`;
        const fs = [...sh.fields.entries()]
          .sort(([a], [b]) => compareStrings(a, b))
          .map(([fk, fv]) => `${fk}:${formatType(fv)}`)
          .join(",");
        return `${vn}{${fs}}`;
      })
      .join("|");
    typeParts.push(`type:${adt.isOpen ? "open:" : ""}${name}(${adt.typeParams.join(",")})=${vs}`);
  }
  for (const [name, err] of [...mod.iface.errors.entries()].sort(([a], [b]) => compareStrings(a, b))) {
    const vs = [...err.variants.entries()]
      .sort(([a], [b]) => compareStrings(a, b))
      .map(([vn, sh]) => {
        if (sh.kind === "Nullary") return vn;
        if (sh.kind === "Tuple") return `${vn}(${sh.types.map(formatType).join(",")})`;
        const fs = [...sh.fields.entries()]
          .sort(([a], [b]) => compareStrings(a, b))
          .map(([fk, fv]) => `${fk}:${formatType(fv)}`)
          .join(",");
        return `${vn}{${fs}}`;
      })
      .join("|");
    typeParts.push(`error:${name}=${vs}`);
  }

  return {
    typesHash: sha256Hex(typeParts.join("\n")),
    invariantsHash: sha256Hex(invParts.join("\n")),
  };
}

/** Builds a `ModuleContractLock` for a single checked module (excluding private helper `uses` churn). */
export function buildModuleLock(input: LockVerificationInput): ModuleContractLock {
  const { checkedModule, verificationReport, moduleMap, evidenceOverrides, smtSnapshots } = input;
  const header = checkedModule.module.header;
  const reportsByFn = new Map<string, FnVerificationReport>();
  if (verificationReport !== undefined) {
    for (const r of verificationReport.functions) {
      reportsByFn.set(r.fnName, r);
    }
  }

  const { typesHash, invariantsHash } = hashModuleTypesAndInvariants(checkedModule, moduleMap);
  const moduleReportStale = isModuleReportStale(checkedModule, verificationReport);
  const fnEntries: [string, FunctionContractLock][] = [];

  for (const decl of checkedModule.module.decls) {
    if (decl.kind !== "FnDecl") continue;
    // Exclude private helper functions from the public contract lockfile so private
    // `taut check --fix` capability propagation never churns `taut.contracts.lock` (SPEC §4.5.4)!
    if (!decl.isPub && !decl.isExport && decl.modifier !== "remote") continue;
    const sig = checkedModule.fnSigs.get(decl);
    if (sig === undefined) continue;
    const lock = buildFunctionLock(
      checkedModule,
      decl,
      sig,
      reportsByFn.get(decl.name.name),
      moduleReportStale,
      evidenceOverrides?.[decl.name.name],
      smtSnapshots?.[decl.name.name],
      moduleMap,
    );
    fnEntries.push([lock.name, lock]);
  }

  fnEntries.sort(([a], [b]) => compareStrings(a, b));
  const functions: Record<string, FunctionContractLock> = {};
  for (const [name, lock] of fnEntries) {
    functions[name] = lock;
  }

  return {
    moduleName: checkedModule.iface.moduleName,
    realm: effectiveRealm(header.realm),
    declaredRealm: header.realm,
    level: header.level,
    typesHash,
    invariantsHash,
    functions,
  };
}

/** Builds a full deterministic `ContractsLockfile` from one or more modules. */
export function buildLockfile(inputs: readonly LockVerificationInput[]): ContractsLockfile {
  const modLocks = inputs.map(buildModuleLock).sort((a, b) => compareStrings(a.moduleName, b.moduleName));
  const modules: Record<string, ModuleContractLock> = {};
  for (const m of modLocks) {
    modules[m.moduleName] = m;
  }
  return {
    schemaVersion: 1,
    modules,
  };
}

// ============================================================================
// Canonical Serialization & Parsing (100% Round-Trip Deterministic)
// ============================================================================

function canonicalizeJsonValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalizeJsonValue);
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort(compareStrings)) {
    out[key] = canonicalizeJsonValue(obj[key]);
  }
  return out;
}

/** Serializes a `ContractsLockfile` deterministically with sorted keys and trailing newline. */
export function serializeLockfile(lockfile: ContractsLockfile): string {
  return `${JSON.stringify(canonicalizeJsonValue(lockfile), null, 2)}\n`;
}

/** Computes a deterministic SHA-256 digest of the entire lockfile. */
export function hashLockfile(lockfile: ContractsLockfile): string {
  return sha256Hex(serializeLockfile(lockfile));
}

/** Parses and structurally validates a `taut.contracts.lock` JSON string. */
export function parseLockfile(raw: string): ContractsLockfile {
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid taut.contracts.lock: root must be a JSON object");
  }
  const root = parsed as Record<string, unknown>;
  if (root["schemaVersion"] !== 1) {
    throw new Error(`Unsupported taut.contracts.lock schemaVersion: ${String(root["schemaVersion"])}`);
  }
  if (root["modules"] === null || typeof root["modules"] !== "object" || Array.isArray(root["modules"])) {
    throw new Error("Invalid taut.contracts.lock: 'modules' must be an object");
  }
  return parsed as ContractsLockfile;
}
