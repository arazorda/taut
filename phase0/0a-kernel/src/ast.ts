/**
 * Taut Phase 0A — AST Definitions, Span Tracking & Syntax Diagnostics.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §2, §3, §4, §7.
 */

export interface Position {
  /** 1-indexed line number. */
  readonly line: number;
  /** 1-indexed column number (UTF-16 code units). */
  readonly col: number;
  /** 0-indexed character offset in the source string. */
  readonly offset: number;
}

export interface Span {
  readonly start: Position;
  readonly end: Position;
}

export function mergeSpan(a: Span, b: Span): Span {
  return { start: a.start, end: b.end };
}

export function pointSpan(pos: Position): Span {
  return { start: pos, end: pos };
}

export type DiagnosticCode =
  | "UnexpectedChar"
  | "UnterminatedString"
  | "InvalidEscape"
  | "TripleQuotedStringForbidden"
  | "InvalidNumberLiteral"
  | "UnexpectedToken"
  | "ExpectedToken"
  | "InvalidAssuranceLevel"
  | "InvalidRealm"
  | "WildcardImportForbidden"
  | "ImportAliasForbidden"
  | "BarrelReexportForbidden"
  | "AngleBracketGenericsForbidden"
  | "MissingTypeAnnotation"
  | "InvalidDomainRange"
  | "HeadExprBraceForbidden"
  | "TrailingBlockOutsideView"
  | "ChainedComparisonForbidden"
  | "MissingTrailingComma"
  | "RestPatternNotLast"
  | "RestPatternTrailingComma"
  | "WildcardOnAdtForbidden"
  | "DuplicateClause"
  | "DuplicateRestSpread"
  | "InvalidStructUpdate";

export interface ParseDiagnostic {
  readonly code: DiagnosticCode;
  readonly message: string;
  readonly span: Span;
  readonly hint: string | null;
}

export class TautSyntaxError extends Error {
  readonly code: DiagnosticCode;
  readonly span: Span;
  readonly hint: string | null;

  constructor(code: DiagnosticCode, message: string, span: Span, hint: string | null = null) {
    const loc = `${span.start.line}:${span.start.col}`;
    const suffix = hint ? `\n  hint: ${hint}` : "";
    super(`[${code}] ${loc}: ${message}${suffix}`);
    this.name = "TautSyntaxError";
    this.code = code;
    this.span = span;
    this.hint = hint;
  }

  toDiagnostic(): ParseDiagnostic {
    return {
      code: this.code,
      message: this.message,
      span: this.span,
      hint: this.hint,
    };
  }
}

// ============================================================================
// Identifiers, Paths, Attributes & Module Header
// ============================================================================

export interface IdentNode {
  readonly name: string;
  readonly span: Span;
}

export interface PathNode {
  readonly segments: readonly IdentNode[];
  readonly span: Span;
}

export type AssuranceLevel = "L0" | "L1" | "L2" | "L3";
export type Realm = "shared" | "server" | "client";

export interface ModuleHeader {
  readonly name: PathNode;
  readonly level: AssuranceLevel;
  readonly levelSpan: Span;
  readonly realm: Realm | null;
  readonly realmSpan: Span | null;
  readonly span: Span;
}

export interface ImportDecl {
  readonly kind: "ImportDecl";
  readonly path: PathNode;
  readonly span: Span;
}

export interface Attribute {
  readonly kind: "Attribute";
  readonly name: IdentNode;
  readonly args: readonly Expr[];
  readonly span: Span;
}

export interface Module {
  readonly kind: "Module";
  readonly header: ModuleHeader;
  readonly imports: readonly ImportDecl[];
  readonly decls: readonly TopDecl[];
  readonly span: Span;
}

// ============================================================================
// Top-Level Declarations
// ============================================================================

export type TopDecl =
  | DomainDecl
  | OpaqueTypeDecl
  | StructDecl
  | AdtDecl
  | ErrorDecl
  | FnDecl
  | ViewDecl
  | LetDecl
  | ForeignNpmDecl
  | ForeignFnDecl
  | ForeignComponentDecl;

export interface DomainRange {
  readonly min: Expr;
  readonly max: Expr;
  readonly span: Span;
}

export interface DomainDecl {
  readonly kind: "DomainDecl";
  readonly attrs: readonly Attribute[];
  readonly isPub: boolean;
  readonly name: IdentNode;
  readonly baseType: TypeExpr;
  readonly range: DomainRange | null;
  readonly invariants: readonly Expr[];
  readonly span: Span;
}

export interface OpaqueTypeDecl {
  readonly kind: "OpaqueTypeDecl";
  readonly attrs: readonly Attribute[];
  readonly isPub: boolean;
  readonly isForeign: boolean;
  readonly name: IdentNode;
  readonly typeParams: readonly IdentNode[];
  readonly baseType: TypeExpr | null;
  readonly invariants: readonly Expr[];
  readonly span: Span;
}

export interface FieldDecl {
  readonly name: IdentNode;
  readonly type: TypeExpr;
  readonly span: Span;
}

export interface StructDecl {
  readonly kind: "StructDecl";
  readonly attrs: readonly Attribute[];
  readonly isPub: boolean;
  readonly name: IdentNode;
  readonly typeParams: readonly IdentNode[];
  readonly fields: readonly FieldDecl[];
  readonly invariants: readonly Expr[];
  readonly span: Span;
}

export type VariantPayload =
  | { readonly kind: "Tuple"; readonly types: readonly TypeExpr[]; readonly span: Span }
  | { readonly kind: "Record"; readonly fields: readonly FieldDecl[]; readonly span: Span };

export interface VariantDecl {
  readonly name: IdentNode;
  readonly payload: VariantPayload | null;
  readonly span: Span;
}

export interface AdtDecl {
  readonly kind: "AdtDecl";
  readonly attrs: readonly Attribute[];
  readonly isPub: boolean;
  readonly isOpen: boolean;
  readonly name: IdentNode;
  readonly typeParams: readonly IdentNode[];
  readonly variants: readonly VariantDecl[];
  readonly span: Span;
}

export interface ErrorDecl {
  readonly kind: "ErrorDecl";
  readonly attrs: readonly Attribute[];
  readonly isPub: boolean;
  readonly name: IdentNode;
  readonly variants: readonly VariantDecl[];
  readonly span: Span;
}

export interface FnParam {
  readonly name: IdentNode;
  readonly positional: boolean;
  readonly type: TypeExpr | null;
  readonly span: Span;
}

export interface WhereBound {
  readonly typeVar: IdentNode;
  readonly traits: readonly IdentNode[];
  readonly span: Span;
}

export interface FailsClause {
  readonly errors: readonly PathNode[];
  readonly isSetSyntax: boolean;
  readonly span: Span;
}

export interface UsesClause {
  readonly capabilities: readonly PathNode[];
  readonly span: Span;
}

export type FnModifierKind = "fn" | "spec" | "proof" | "remote";

export interface FnDecl {
  readonly kind: "FnDecl";
  readonly attrs: readonly Attribute[];
  readonly isPub: boolean;
  readonly isExport: boolean;
  readonly modifier: FnModifierKind;
  readonly name: IdentNode;
  readonly params: readonly FnParam[];
  readonly returnType: TypeExpr | null;
  readonly whereBounds: readonly WhereBound[];
  readonly fails: FailsClause | null;
  readonly uses: UsesClause | null;
  readonly requires: readonly Expr[];
  readonly ensures: readonly Expr[];
  readonly decreases: Expr | null;
  readonly unspecified: readonly IdentNode[];
  readonly body: Expr | null;
  readonly span: Span;
}

export interface ContentClause {
  readonly labels: readonly IdentNode[];
  readonly span: Span;
}

export interface ViewDecl {
  readonly kind: "ViewDecl";
  readonly attrs: readonly Attribute[];
  readonly isPub: boolean;
  readonly name: IdentNode;
  readonly params: readonly FnParam[];
  readonly returnType: TypeExpr;
  readonly content: ContentClause | null;
  readonly body: BlockExpr;
  readonly span: Span;
}

export interface LetDecl {
  readonly kind: "LetDecl";
  readonly attrs: readonly Attribute[];
  readonly isPub: boolean;
  readonly name: IdentNode;
  readonly type: TypeExpr | null;
  readonly value: Expr;
  readonly span: Span;
}

export interface ForeignNpmDecl {
  readonly kind: "ForeignNpmDecl";
  readonly attrs: readonly Attribute[];
  readonly packageName: string;
  readonly bindingName: IdentNode;
  readonly span: Span;
}

export interface ForeignClause {
  readonly name: IdentNode;
  readonly value: Expr;
  readonly span: Span;
}

export interface ForeignFnDecl {
  readonly kind: "ForeignFnDecl";
  readonly attrs: readonly Attribute[];
  readonly isPub: boolean;
  readonly target: PathNode;
  readonly params: readonly FnParam[];
  readonly returnType: TypeExpr;
  readonly fails: FailsClause | null;
  readonly uses: UsesClause | null;
  readonly clauses: readonly ForeignClause[];
  readonly span: Span;
}

export interface ForeignComponentDecl {
  readonly kind: "ForeignComponentDecl";
  readonly attrs: readonly Attribute[];
  readonly isPub: boolean;
  readonly name: IdentNode;
  readonly params: readonly FnParam[];
  readonly returnType: TypeExpr | null;
  readonly clauses: readonly ForeignClause[];
  readonly span: Span;
}

// ============================================================================
// Type Expressions
// ============================================================================

export type TypeArg = TypeExpr | IntTypeArg;

export interface IntTypeArg {
  readonly kind: "IntTypeArg";
  /** Safe JS number if within `MAX_SAFE_INT`, else `Number.POSITIVE_INFINITY` (never float64-rounded). */
  readonly value: number;
  /** Exact unsigned base-10 digits without `_`. */
  readonly digits: string;
  /** Exact arbitrary-precision BigInt value. */
  readonly bigintValue: bigint;
  readonly raw: string;
  readonly span: Span;
}

export type TypeExpr = NamedType | TypeVar | TupleType | FnType | RecordType;

export interface NamedType {
  readonly kind: "NamedType";
  readonly path: PathNode;
  readonly args: readonly TypeArg[];
  readonly span: Span;
}

export interface TypeVar {
  readonly kind: "TypeVar";
  readonly name: IdentNode;
  readonly span: Span;
}

export interface TupleType {
  readonly kind: "TupleType";
  readonly elements: readonly TypeExpr[];
  readonly span: Span;
}

export interface FnType {
  readonly kind: "FnType";
  readonly params: readonly TypeExpr[];
  readonly returnType: TypeExpr;
  readonly fails: FailsClause | null;
  readonly uses: UsesClause | null;
  readonly span: Span;
}

export interface RecordType {
  readonly kind: "RecordType";
  readonly fields: readonly FieldDecl[];
  readonly span: Span;
}

// ============================================================================
// Patterns
// ============================================================================

export type Pattern =
  | OrPat
  | WildcardPat
  | VarPat
  | LiteralPat
  | TuplePat
  | ConstructorPat
  | RecordPat;

export interface OrPat {
  readonly kind: "OrPat";
  readonly alternatives: readonly Pattern[];
  readonly span: Span;
}

export interface WildcardPat {
  readonly kind: "WildcardPat";
  readonly span: Span;
}

export interface VarPat {
  readonly kind: "VarPat";
  readonly name: IdentNode;
  readonly span: Span;
}

export type LiteralPatValue =
  | { readonly kind: "Int"; readonly raw: string; readonly negative: boolean }
  | { readonly kind: "Decimal"; readonly raw: string; readonly scale: number; readonly negative: boolean }
  | { readonly kind: "String"; readonly value: string }
  | { readonly kind: "Bool"; readonly value: boolean };

export interface LiteralPat {
  readonly kind: "LiteralPat";
  readonly literal: LiteralPatValue;
  readonly span: Span;
}

export interface TuplePat {
  readonly kind: "TuplePat";
  readonly elements: readonly Pattern[];
  readonly span: Span;
}

export interface FieldPat {
  readonly name: IdentNode;
  readonly pattern: Pattern;
  readonly shorthand: boolean;
  readonly span: Span;
}

export type ConstructorPatPayload =
  | { readonly kind: "Tuple"; readonly args: readonly Pattern[]; readonly span: Span }
  | {
      readonly kind: "Record";
      readonly fields: readonly FieldPat[];
      readonly hasRest: boolean;
      readonly restSpan: Span | null;
      readonly span: Span;
    };

export interface ConstructorPat {
  readonly kind: "ConstructorPat";
  readonly path: PathNode;
  readonly payload: ConstructorPatPayload | null;
  readonly span: Span;
}

export interface RecordPat {
  readonly kind: "RecordPat";
  readonly fields: readonly FieldPat[];
  readonly hasRest: boolean;
  readonly restSpan: Span | null;
  readonly span: Span;
}

// ============================================================================
// Statements & Expressions
// ============================================================================

export type Stmt = LetStmt | ExprStmt;

export interface LetStmt {
  readonly kind: "LetStmt";
  readonly pattern: Pattern;
  readonly type: TypeExpr | null;
  readonly value: Expr;
  readonly span: Span;
}

export interface ExprStmt {
  readonly kind: "ExprStmt";
  readonly expr: Expr;
  readonly span: Span;
}

export type UnaryOp = "!" | "-";

export type BinaryOp =
  | "||"
  | "&&"
  | "=="
  | "!="
  | "<"
  | "<="
  | ">"
  | ">="
  | "+"
  | "-"
  | "++"
  | "*"
  | "/"
  | "%";

export type CallArg = PositionalArg | NamedArg | FoldInvariantArg;

export interface PositionalArg {
  readonly kind: "PositionalArg";
  readonly value: Expr;
  readonly span: Span;
}

export interface NamedArg {
  readonly kind: "NamedArg";
  readonly label: IdentNode;
  readonly value: Expr;
  readonly span: Span;
}

export interface FoldInvariantArg {
  readonly kind: "FoldInvariantArg";
  readonly params: readonly IdentNode[];
  readonly body: Expr;
  readonly span: Span;
}

export interface FieldInit {
  readonly name: IdentNode;
  readonly value: Expr;
  readonly span: Span;
}

export interface MatchArm {
  readonly pattern: Pattern;
  readonly body: Expr;
  readonly span: Span;
}

export interface LambdaParam {
  readonly name: IdentNode;
  readonly type: TypeExpr | null;
  readonly span: Span;
}

export type Expr =
  | IntLitExpr
  | DecimalLitExpr
  | FloatLitExpr
  | StringLitExpr
  | MultilineStringLitExpr
  | BoolLitExpr
  | VarExpr
  | PathExpr
  | UnitExpr
  | ParenExpr
  | TupleExpr
  | ArrayExpr
  | RecordLitExpr
  | StructLitExpr
  | BlockExpr
  | UnaryExpr
  | BinaryExpr
  | PipeExpr
  | FieldExpr
  | TupleIndexExpr
  | CallExpr
  | IndexExpr
  | AwaitExpr
  | TryPropagateExpr
  | FailExpr
  | UnreachableExpr
  | IfExpr
  | MatchExpr
  | ForExpr
  | TryExpr
  | LambdaExpr;

export interface IntLitExpr {
  readonly kind: "IntLitExpr";
  /** Raw lexeme (may contain `_` separators). */
  readonly raw: string;
  /** Canonical base-10 digits without `_`. */
  readonly digits: string;
  readonly span: Span;
}

export interface DecimalLitExpr {
  readonly kind: "DecimalLitExpr";
  /** Raw lexeme including trailing `d` (e.g. `100_000_000_000.00d`). */
  readonly raw: string;
  /** Integer part digits without `_`. */
  readonly intPart: string;
  /** Fractional part digits without `_`. */
  readonly fracPart: string;
  /** Number of decimal places (scale = fracPart.length). */
  readonly scale: number;
  readonly span: Span;
}

export interface FloatLitExpr {
  readonly kind: "FloatLitExpr";
  readonly raw: string;
  readonly value: number;
  readonly span: Span;
}

export interface StringLitExpr {
  readonly kind: "StringLitExpr";
  readonly value: string;
  readonly raw: string;
  readonly span: Span;
}

export interface MultilineStringLitExpr {
  readonly kind: "MultilineStringLitExpr";
  /** Lines joined with `\n` (CRLF-normalized, raw without escape processing). */
  readonly value: string;
  readonly lines: readonly string[];
  readonly span: Span;
}

export interface BoolLitExpr {
  readonly kind: "BoolLitExpr";
  readonly value: boolean;
  readonly span: Span;
}

export interface VarExpr {
  readonly kind: "VarExpr";
  readonly name: string;
  readonly span: Span;
}

export interface PathExpr {
  readonly kind: "PathExpr";
  readonly path: PathNode;
  readonly span: Span;
}

export interface UnitExpr {
  readonly kind: "UnitExpr";
  readonly span: Span;
}

export interface ParenExpr {
  readonly kind: "ParenExpr";
  readonly inner: Expr;
  readonly span: Span;
}

export interface TupleExpr {
  readonly kind: "TupleExpr";
  readonly elements: readonly Expr[];
  readonly span: Span;
}

export interface ArrayExpr {
  readonly kind: "ArrayExpr";
  readonly elements: readonly Expr[];
  readonly span: Span;
}

export interface RecordLitExpr {
  readonly kind: "RecordLitExpr";
  readonly spread: Expr | null;
  readonly fields: readonly FieldInit[];
  readonly span: Span;
}

export interface StructLitExpr {
  readonly kind: "StructLitExpr";
  readonly path: PathNode;
  readonly spread: Expr | null;
  readonly fields: readonly FieldInit[];
  readonly span: Span;
}

export interface BlockExpr {
  readonly kind: "BlockExpr";
  readonly stmts: readonly Stmt[];
  readonly tail: Expr | null;
  readonly isViewBlock: boolean;
  readonly span: Span;
}

export interface UnaryExpr {
  readonly kind: "UnaryExpr";
  readonly op: UnaryOp;
  readonly operand: Expr;
  readonly span: Span;
}

export interface BinaryExpr {
  readonly kind: "BinaryExpr";
  readonly op: BinaryOp;
  readonly left: Expr;
  readonly right: Expr;
  readonly span: Span;
}

export interface PipeExpr {
  readonly kind: "PipeExpr";
  readonly left: Expr;
  readonly right: Expr;
  readonly span: Span;
}

export interface FieldExpr {
  readonly kind: "FieldExpr";
  readonly target: Expr;
  readonly field: IdentNode;
  readonly span: Span;
}

export interface TupleIndexExpr {
  readonly kind: "TupleIndexExpr";
  readonly target: Expr;
  readonly index: number;
  readonly indexSpan: Span;
  readonly span: Span;
}

export interface CallExpr {
  readonly kind: "CallExpr";
  readonly callee: Expr;
  readonly args: readonly CallArg[];
  readonly trailingBlock: BlockExpr | null;
  readonly span: Span;
}

export interface IndexExpr {
  readonly kind: "IndexExpr";
  readonly target: Expr;
  readonly index: Expr;
  readonly span: Span;
}

export interface AwaitExpr {
  readonly kind: "AwaitExpr";
  readonly target: Expr;
  readonly span: Span;
}

export interface TryPropagateExpr {
  readonly kind: "TryPropagateExpr";
  readonly target: Expr;
  readonly span: Span;
}

export interface FailExpr {
  readonly kind: "FailExpr";
  readonly error: Expr;
  readonly span: Span;
}

export interface UnreachableExpr {
  readonly kind: "UnreachableExpr";
  readonly span: Span;
}

export interface IfExpr {
  readonly kind: "IfExpr";
  readonly condition: Expr;
  readonly thenBranch: BlockExpr;
  readonly elseBranch: IfExpr | BlockExpr | null;
  readonly span: Span;
}

export interface MatchExpr {
  readonly kind: "MatchExpr";
  readonly scrutinee: Expr;
  readonly arms: readonly MatchArm[];
  readonly span: Span;
}

export interface ForExpr {
  readonly kind: "ForExpr";
  readonly pattern: Pattern;
  readonly iterable: Expr;
  readonly key: Expr | null;
  readonly body: BlockExpr;
  readonly span: Span;
}

export interface TryExpr {
  readonly kind: "TryExpr";
  readonly body: Expr;
  readonly arms: readonly MatchArm[];
  readonly span: Span;
}

export interface LambdaExpr {
  readonly kind: "LambdaExpr";
  readonly params: readonly LambdaParam[];
  readonly returnType: TypeExpr | null;
  readonly body: Expr;
  readonly span: Span;
}
