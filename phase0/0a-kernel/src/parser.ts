/**
 * Taut Phase 0A — Recursive-Descent & Precedence-Climbing Parser.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §2, §3, §4, §7.
 *
 * Enforces:
 * - Full span tracking (line/col/offset) on every AST node.
 * - Statement-termination rules (§2.2.2): same-line postfix `(`, `[`, trailing `{`;
 *   newline-leading `-` starts a new expression; block `if`/`match`/`for` ends statement.
 * - `HeadExpr` trailing-brace rule (§2.2.2): unparenthesized `if`, `match`, `for ... in`,
 *   and `key` heads reject both struct literals and trailing-block calls unless wrapped
 *   in `(...)` or `[...]`.
 * - Contextual keywords (`realm`, `view`, `remote`, `component`, `key`, `level`, etc.).
 * - Strict import hygiene (no wildcards, no `as` module aliases, no barrel re-exports).
 * - Mandatory trailing commas on multiline delimited lists (exempting pipe-prefixed
 *   ADT/error variants, view child blocks, and `{ .. }` rest patterns).
 * - Closed-ADT / error wildcard `_` (and catch-all var) rejection in executable code.
 */

import {
  type AdtDecl,
  type AssuranceLevel,
  type Attribute,
  type BinaryOp,
  type BlockExpr,
  type CallArg,
  type ContentClause,
  type DomainDecl,
  type DomainRange,
  type ErrorDecl,
  type Expr,
  type FailsClause,
  type FieldDecl,
  type FieldInit,
  type FieldPat,
  type FnDecl,
  type FnModifierKind,
  type FnParam,
  type ForeignClause,
  type ForeignComponentDecl,
  type ForeignFnDecl,
  type ForeignNpmDecl,
  type ForExpr,
  type IdentNode,
  type IfExpr,
  type ImportDecl,
  type LambdaParam,
  type LetDecl,
  type MatchArm,
  type MatchExpr,
  type Module,
  type ModuleHeader,
  type OpaqueTypeDecl,
  type ParseDiagnostic,
  type PathNode,
  type Pattern,
  type Realm,
  type Span,
  type Stmt,
  type StructDecl,
  type TopDecl,
  type TypeArg,
  type TypeExpr,
  type UsesClause,
  type VariantDecl,
  type VariantPayload,
  type ViewDecl,
  type WhereBound,
  TautSyntaxError,
  mergeSpan,
} from "./ast.ts";
import { type Token, type TokenKind, tokenize } from "./lexer.ts";

export interface ParseOptions {
  /**
   * How to handle mandatory trailing-comma violations on multiline delimited lists:
   * - `"error"` (default): throw `TautSyntaxError("MissingTrailingComma", ...)`.
   * - `"collect"`: record in `lints` without throwing (used by `parseModuleWithLints`).
   */
  readonly trailingCommaMode?: "error" | "collect";
}

export interface ParseResult {
  readonly module: Module;
  readonly lints: readonly ParseDiagnostic[];
}

export interface ParseExprOptions {
  readonly inContract?: boolean;
  readonly inViewChildBlock?: boolean;
  readonly trailingCommaMode?: "error" | "collect";
}

const VALID_LEVELS: ReadonlySet<string> = new Set(["L0", "L1", "L2", "L3"]);
const VALID_REALMS: ReadonlySet<string> = new Set(["shared", "server", "client"]);

const COMPARISON_TOKENS: ReadonlySet<TokenKind> = new Set([
  "EqEq",
  "BangEq",
  "Lt",
  "LtEq",
  "Gt",
  "GtEq",
]);

type HeadKind = "if" | "match" | "for-iter" | "for-key" | null;

const MAX_SAFE_INT_BIG = 9_007_199_254_740_991n;

const INFIX_OR_POSTFIX_CONTINUATION: ReadonlySet<TokenKind> = new Set([
  "EqEq",
  "BangEq",
  "Lt",
  "LtEq",
  "Gt",
  "GtEq",
  "AmpAmp",
  "PipePipe",
  "PipeGt",
  "Plus",
  "PlusPlus",
  "Star",
  "Slash",
  "Percent",
  "Dot",
  "Question",
]);

const HEAD_EXPR_STOP_TOKENS: ReadonlySet<TokenKind> = new Set([
  "EOF",
  "RBrace",
  "RParen",
  "RBracket",
  "Comma",
  "KwLet",
  "KwIf",
  "KwMatch",
  "KwFor",
  "KwElse",
  "KwTry",
  "KwCatch",
  "KwFail",
  "KwFn",
  "FatArrow",
]);

const HEAD_EXPR_INFIX_OPS: ReadonlySet<TokenKind> = new Set([
  "EqEq",
  "BangEq",
  "Lt",
  "LtEq",
  "Gt",
  "GtEq",
  "AmpAmp",
  "PipePipe",
  "PipeGt",
  "Plus",
  "PlusPlus",
  "Minus",
  "Star",
  "Slash",
  "Percent",
  "Dot",
]);

class Parser {
  private readonly tokens: readonly Token[];
  private readonly trailingCommaMode: "error" | "collect";
  private pos = 0;

  private headKind: HeadKind = null;
  private inContract = false;
  private inViewChildBlock = false;
  private inStmtStart = false;

  readonly lints: ParseDiagnostic[] = [];

  constructor(
    tokens: readonly Token[],
    options: {
      trailingCommaMode?: "error" | "collect";
      inContract?: boolean;
      inViewChildBlock?: boolean;
    } = {},
  ) {
    this.tokens = tokens;
    this.trailingCommaMode = options.trailingCommaMode ?? "error";
    this.inContract = options.inContract ?? false;
    this.inViewChildBlock = options.inViewChildBlock ?? false;
  }

  private get inHeadExpr(): boolean {
    return this.headKind !== null;
  }

  // ==========================================================================
  // Token Navigation Helpers
  // ==========================================================================

  private peek(offset = 0): Token {
    const idx = this.pos + offset;
    if (idx < 0) {
      return this.tokens[0]!;
    }
    if (idx >= this.tokens.length) {
      return this.tokens[this.tokens.length - 1]!;
    }
    return this.tokens[idx]!;
  }

  private prev(): Token {
    return this.tokens[Math.max(0, this.pos - 1)]!;
  }

  private isAtEnd(): boolean {
    return this.peek().kind === "EOF";
  }

  private check(kind: TokenKind, offset = 0): boolean {
    return this.peek(offset).kind === kind;
  }

  private isContextual(word: string, offset = 0): boolean {
    const tok = this.peek(offset);
    return tok.kind === "Ident" && tok.text === word;
  }

  private advance(): Token {
    const tok = this.peek();
    if (tok.kind !== "EOF") {
      this.pos += 1;
    }
    return tok;
  }

  private match(kind: TokenKind): Token | null {
    if (this.check(kind)) {
      return this.advance();
    }
    return null;
  }

  private expect(kind: TokenKind, description?: string): Token {
    const tok = this.peek();
    if (tok.kind === kind) {
      return this.advance();
    }
    const expected = description ?? kind;
    throw new TautSyntaxError(
      "ExpectedToken",
      `Expected ${expected}, found ${this.describeToken(tok)}`,
      tok.span,
    );
  }

  private expectContextual(word: string): Token {
    const tok = this.peek();
    if (tok.kind === "Ident" && tok.text === word) {
      return this.advance();
    }
    throw new TautSyntaxError(
      "ExpectedToken",
      `Expected '${word}', found ${this.describeToken(tok)}`,
      tok.span,
    );
  }

  private expectIdent(description = "identifier"): IdentNode {
    const tok = this.expect("Ident", description);
    return { name: tok.text, span: tok.span };
  }

  private expectParamIdent(description = "parameter name"): IdentNode {
    const tok = this.peek();
    if (tok.kind === "Ident" || tok.kind === "Underscore") {
      this.advance();
      return { name: tok.text, span: tok.span };
    }
    throw new TautSyntaxError(
      "ExpectedToken",
      `Expected ${description}, found ${this.describeToken(tok)}`,
      tok.span,
    );
  }

  private expectUpperIdent(description = "type or module name"): IdentNode {
    const tok = this.expect("UpperIdent", description);
    return { name: tok.text, span: tok.span };
  }

  private describeToken(tok: Token): string {
    if (tok.kind === "EOF") return "end of file";
    return `'${tok.text}' (${tok.kind})`;
  }

  private isSameLine(prevEndLine: number, nextTok: Token): boolean {
    return nextTok.span.start.line === prevEndLine;
  }

  /**
   * Scans from `startOffset` (which must point to `LBrace`) to find the offset
   * of the first token AFTER the matching `RBrace`, or -1 if unbalanced.
   */
  private offsetAfterBalancedBraces(startOffset: number): number {
    if (this.peek(startOffset).kind !== "LBrace") return -1;
    let depth = 0;
    let i = startOffset;
    while (true) {
      const tok = this.peek(i);
      if (tok.kind === "EOF") return -1;
      if (tok.kind === "LBrace") depth += 1;
      else if (tok.kind === "RBrace") {
        depth -= 1;
        if (depth === 0) return i + 1;
      }
      i += 1;
    }
  }

  private checkTrailingComma(
    context: string,
    openTok: Token,
    closeTok: Token,
    items: readonly { span: Span }[],
    hasTrailingComma: boolean,
    lastExpr: Expr | null = null,
  ): void {
    if (items.length === 0 || hasTrailingComma) return;
    const firstItem = items[0]!;
    const lastItem = items[items.length - 1]!;
    const isMultilineList =
      firstItem.span.start.line > openTok.span.end.line ||
      closeTok.span.start.line > lastItem.span.end.line ||
      (items.length >= 2 && lastItem.span.start.line > firstItem.span.start.line);
    if (!isMultilineList) return;

    let hint = `Add a trailing comma after the last item in this multiline ${context}.`;
    if (lastExpr !== null && lastExpr.kind === "MultilineStringLitExpr") {
      const lastLine = lastExpr.lines[lastExpr.lines.length - 1] ?? "";
      if (lastLine.trimEnd().endsWith(",")) {
        hint =
          "The trailing comma inside the `\\\\` line is literal string content; place the list's trailing comma on the following line.";
      }
    }

    const err = new TautSyntaxError(
      "MissingTrailingComma",
      `Missing mandatory trailing comma in multiline ${context}`,
      lastItem.span,
      hint,
    );
    if (this.trailingCommaMode === "collect") {
      this.lints.push(err.toDiagnostic());
    } else {
      throw err;
    }
  }

  private rejectAngleBracketGenericsIfPresent(): void {
    const tok = this.peek();
    if (tok.kind === "Lt" && this.isSameLine(this.prev().span.end.line, tok)) {
      throw new TautSyntaxError(
        "AngleBracketGenericsForbidden",
        "Angle-bracket generics `<T>` are forbidden in Taut",
        tok.span,
        "Use parentheses for parametric types, e.g. `Array(a)` or `Option(a)`.",
      );
    }
  }

  // ==========================================================================
  // Module Header & Imports
  // ==========================================================================

  parseModule(): Module {
    const header = this.parseModuleHeader();

    const imports: ImportDecl[] = [];
    while (this.check("KwImport") || (this.check("KwPub") && (this.check("KwImport", 1) || this.isContextual("use", 1)))) {
      if (this.check("KwPub")) {
        const pubTok = this.advance();
        const nextTok = this.advance();
        throw new TautSyntaxError(
          "BarrelReexportForbidden",
          `Barrel re-exports (\`pub ${nextTok.text}\`) are forbidden in Taut`,
          mergeSpan(pubTok.span, nextTok.span),
          "Import symbols directly from the module that declares them.",
        );
      }
      imports.push(this.parseImportDecl());
    }

    const decls: TopDecl[] = [];
    while (!this.isAtEnd()) {
      decls.push(this.parseTopDecl());
    }

    const endSpan =
      decls.length > 0
        ? decls[decls.length - 1]!.span
        : imports.length > 0
          ? imports[imports.length - 1]!.span
          : header.span;

    return {
      kind: "Module",
      header,
      imports,
      decls,
      span: mergeSpan(header.span, endSpan),
    };
  }

  private parseModuleHeader(): ModuleHeader {
    const modKw = this.expect("KwModule", "'module'");
    const name = this.parseUpperPath();

    const levelKw = this.expectContextual("level");
    const levelTok = this.expect("UpperIdent", "assurance level (L0, L1, L2, or L3)");
    if (!VALID_LEVELS.has(levelTok.text)) {
      throw new TautSyntaxError(
        "InvalidAssuranceLevel",
        `Invalid assurance level '${levelTok.text}'`,
        levelTok.span,
        "Module level must be one of `L0`, `L1`, `L2`, or `L3`.",
      );
    }
    const level = levelTok.text as AssuranceLevel;
    const levelSpan = mergeSpan(levelKw.span, levelTok.span);

    let realm: Realm | null = null;
    let realmSpan: Span | null = null;
    if (this.isContextual("realm")) {
      const realmKw = this.advance();
      const realmTok = this.expect("Ident", "realm ('shared', 'server', or 'client')");
      if (!VALID_REALMS.has(realmTok.text)) {
        throw new TautSyntaxError(
          "InvalidRealm",
          `Invalid module realm '${realmTok.text}'`,
          realmTok.span,
          "Module realm must be `shared`, `server`, or `client`.",
        );
      }
      realm = realmTok.text as Realm;
      realmSpan = mergeSpan(realmKw.span, realmTok.span);
    }

    return {
      name,
      level,
      levelSpan,
      realm,
      realmSpan,
      span: mergeSpan(modKw.span, realmSpan ?? levelSpan),
    };
  }

  private parseImportDecl(): ImportDecl {
    const kw = this.expect("KwImport", "'import'");
    const segments: IdentNode[] = [this.expectUpperIdent("module path segment")];

    while (this.check("Dot")) {
      const dotTok = this.advance();
      // Reject wildcard imports: `import Core.*` or `import Core.(*)`
      if (this.check("Star")) {
        const star = this.advance();
        throw new TautSyntaxError(
          "WildcardImportForbidden",
          "Wildcard imports (`.*`) are forbidden in Taut",
          mergeSpan(dotTok.span, star.span),
          "Import the module cleanly (`import Core.Text`) and qualify usages (`Text.is_empty`).",
        );
      }
      if (this.check("LParen") && this.check("Star", 1)) {
        const open = this.advance();
        const star = this.advance();
        throw new TautSyntaxError(
          "WildcardImportForbidden",
          "Wildcard imports (`(*)`) are forbidden in Taut",
          mergeSpan(open.span, star.span),
          "Import the module cleanly and use qualified references.",
        );
      }
      segments.push(this.expectUpperIdent("module path segment"));
    }

    // Reject `import Core.Text (*)` or `import Core.Text { ... }`
    if (this.check("LParen") && this.check("Star", 1) && this.isSameLine(segments[segments.length - 1]!.span.end.line, this.peek())) {
      const open = this.advance();
      const star = this.advance();
      throw new TautSyntaxError(
        "WildcardImportForbidden",
        "Wildcard imports are forbidden in Taut",
        mergeSpan(open.span, star.span),
      );
    }

    // Reject module import aliasing: `import Core.Text as T`
    if (this.check("KwAs") && this.isSameLine(segments[segments.length - 1]!.span.end.line, this.peek())) {
      const asTok = this.advance();
      const aliasTok = this.peek();
      const errSpan =
        aliasTok.kind === "UpperIdent" || aliasTok.kind === "Ident"
          ? mergeSpan(asTok.span, aliasTok.span)
          : asTok.span;
      throw new TautSyntaxError(
        "ImportAliasForbidden",
        "Module import aliasing (`as`) is forbidden in Taut",
        errSpan,
        "Disambiguate leaf-name collisions with the full module path instead.",
      );
    }

    const path: PathNode = {
      segments,
      span: mergeSpan(segments[0]!.span, segments[segments.length - 1]!.span),
    };

    return {
      kind: "ImportDecl",
      path,
      span: mergeSpan(kw.span, path.span),
    };
  }

  private parseUpperPath(): PathNode {
    const first = this.expectUpperIdent();
    const segments: IdentNode[] = [first];
    while (this.check("Dot") && this.check("UpperIdent", 1)) {
      this.advance(); // '.'
      segments.push(this.expectUpperIdent());
    }
    return {
      segments,
      span: mergeSpan(first.span, segments[segments.length - 1]!.span),
    };
  }

  // ==========================================================================
  // Attributes & Top-Level Declarations
  // ==========================================================================

  private parseAttributes(): Attribute[] {
    const attrs: Attribute[] = [];
    while (this.check("At")) {
      const atTok = this.advance();
      const name = this.expectIdent("attribute name");
      const args: Expr[] = [];
      let endSpan = name.span;
      if (this.check("LParen") && this.isSameLine(name.span.end.line, this.peek())) {
        const openParen = this.advance();
        let hasTrailingComma = false;
        while (!this.check("RParen") && !this.isAtEnd()) {
          hasTrailingComma = false;
          args.push(this.parseExpr());
          if (this.match("Comma")) {
            hasTrailingComma = true;
          } else {
            break;
          }
        }
        const closeParen = this.expect("RParen", "')'");
        this.checkTrailingComma(
          "attribute argument list",
          openParen,
          closeParen,
          args,
          hasTrailingComma,
          args[args.length - 1] ?? null,
        );
        endSpan = closeParen.span;
      }
      attrs.push({
        kind: "Attribute",
        name,
        args,
        span: mergeSpan(atTok.span, endSpan),
      });
    }
    return attrs;
  }

  private parseTopDecl(): TopDecl {
    const attrs = this.parseAttributes();
    const startSpan = attrs.length > 0 ? attrs[0]!.span : this.peek().span;

    const pubTok = this.match("KwPub");
    const isPub = pubTok !== null;

    // Reject `pub use` / `pub import` anywhere at top level
    if (isPub && (this.check("KwImport") || this.isContextual("use"))) {
      const badTok = this.advance();
      throw new TautSyntaxError(
        "BarrelReexportForbidden",
        `Barrel re-exports (\`pub ${badTok.text}\`) are forbidden in Taut`,
        mergeSpan(pubTok.span, badTok.span),
        "Import symbols directly from the module that declares them.",
      );
    }

    // `foreign ...`
    if (this.check("KwForeign")) {
      return this.parseForeignDecl(attrs, isPub, startSpan);
    }

    // `export ...`
    const exportTok = this.match("KwExport");
    const isExport = exportTok !== null;

    if (isExport) {
      if (this.isContextual("remote") && this.check("KwFn", 1)) {
        this.advance();
        return this.parseFnDecl(attrs, isPub, true, "remote", startSpan);
      }
      if (this.check("KwFn")) {
        return this.parseFnDecl(attrs, isPub, true, "fn", startSpan);
      }
      const tok = this.peek();
      throw new TautSyntaxError(
        "ExpectedToken",
        `Expected 'fn' after 'export', found ${this.describeToken(tok)}`,
        tok.span,
      );
    }

    // Contextual `remote fn`, `spec fn`, `proof fn`
    if (this.isContextual("remote") && this.check("KwFn", 1)) {
      this.advance();
      return this.parseFnDecl(attrs, isPub, false, "remote", startSpan);
    }
    if (this.isContextual("spec") && this.check("KwFn", 1)) {
      this.advance();
      return this.parseFnDecl(attrs, isPub, false, "spec", startSpan);
    }
    if (this.isContextual("proof") && this.check("KwFn", 1)) {
      this.advance();
      return this.parseFnDecl(attrs, isPub, false, "proof", startSpan);
    }

    if (this.check("KwFn")) {
      return this.parseFnDecl(attrs, isPub, false, "fn", startSpan);
    }

    // Contextual `view` at item start: `[pub] view <name>(...) -> ... = { ... }`
    if (this.isContextual("view")) {
      return this.parseViewDecl(attrs, isPub, startSpan);
    }

    if (this.check("KwDomain")) {
      return this.parseDomainDecl(attrs, isPub, startSpan);
    }

    if (this.check("KwOpaque")) {
      return this.parseOpaqueTypeDecl(attrs, isPub, startSpan);
    }

    if (this.check("KwStruct")) {
      return this.parseStructDecl(attrs, isPub, startSpan);
    }

    // Contextual `open type`
    if (this.isContextual("open") && this.check("KwType", 1)) {
      this.advance();
      return this.parseAdtDecl(attrs, isPub, true, startSpan);
    }

    if (this.check("KwType")) {
      return this.parseAdtDecl(attrs, isPub, false, startSpan);
    }

    if (this.check("KwError")) {
      return this.parseErrorDecl(attrs, isPub, startSpan);
    }

    if (this.check("KwLet")) {
      return this.parseLetDecl(attrs, isPub, startSpan);
    }

    const tok = this.peek();
    throw new TautSyntaxError(
      "UnexpectedToken",
      `Expected top-level declaration, found ${this.describeToken(tok)}`,
      tok.span,
    );
  }

  private parseDomainDecl(attrs: readonly Attribute[], isPub: boolean, startSpan: Span): DomainDecl {
    this.expect("KwDomain", "'domain'");
    const name = this.expectUpperIdent("domain name");
    this.expect("Eq", "'='");
    const baseType = this.parseType();

    let range: DomainRange | null = null;
    let endSpan = baseType.span;

    if (this.match("KwIn")) {
      const min = this.parseRangeBound();
      if (this.check("DotDot")) {
        const dd = this.advance();
        throw new TautSyntaxError(
          "InvalidDomainRange",
          "Domain range bounds must be inclusive (`..=`), not exclusive (`..`)",
          dd.span,
        );
      }
      this.expect("DotDotEq", "'..='");
      const max = this.parseRangeBound();
      range = { min, max, span: mergeSpan(min.span, max.span) };
      endSpan = max.span;
    }

    const invariants = this.parseInvariantClauses();
    if (invariants.length > 0) {
      endSpan = invariants[invariants.length - 1]!.span;
    }

    return {
      kind: "DomainDecl",
      attrs,
      isPub,
      name,
      baseType,
      range,
      invariants,
      span: mergeSpan(startSpan, endSpan),
    };
  }

  private parseRangeBound(): Expr {
    if (this.check("Minus")) {
      const minus = this.advance();
      const lit = this.parseRangeAtom();
      return {
        kind: "UnaryExpr",
        op: "-",
        operand: lit,
        span: mergeSpan(minus.span, lit.span),
      };
    }
    return this.parseRangeAtom();
  }

  private parseRangeAtom(): Expr {
    const tok = this.peek();
    if (tok.kind === "IntLit") {
      this.advance();
      return this.makeIntLit(tok);
    }
    if (tok.kind === "DecimalLit") {
      this.advance();
      return this.makeDecimalLit(tok);
    }
    throw new TautSyntaxError(
      "InvalidDomainRange",
      `Expected integer or decimal literal for domain bound, found ${this.describeToken(tok)}`,
      tok.span,
    );
  }

  private parseOpaqueTypeDecl(
    attrs: readonly Attribute[],
    isPub: boolean,
    startSpan: Span,
  ): OpaqueTypeDecl {
    this.expect("KwOpaque", "'opaque'");
    const isForeign = this.match("KwForeign") !== null;
    this.expect("KwType", "'type'");
    const name = this.expectUpperIdent("opaque type name");
    this.rejectAngleBracketGenericsIfPresent();
    const typeParams = this.parseOptionalTypeParams();

    let baseType: TypeExpr | null = null;
    let endSpan = name.span;

    if (this.match("Eq")) {
      baseType = this.parseType();
      endSpan = baseType.span;
    } else if (!isForeign) {
      const tok = this.peek();
      throw new TautSyntaxError(
        "ExpectedToken",
        `Expected '=' and representation type for opaque type '${name.name}', found ${this.describeToken(tok)}`,
        tok.span,
      );
    }

    const invariants = this.parseInvariantClauses();
    if (invariants.length > 0) {
      endSpan = invariants[invariants.length - 1]!.span;
    }

    return {
      kind: "OpaqueTypeDecl",
      attrs,
      isPub,
      isForeign,
      name,
      typeParams,
      baseType,
      invariants,
      span: mergeSpan(startSpan, endSpan),
    };
  }

  private parseStructDecl(attrs: readonly Attribute[], isPub: boolean, startSpan: Span): StructDecl {
    this.expect("KwStruct", "'struct'");
    const name = this.expectUpperIdent("struct name");
    this.rejectAngleBracketGenericsIfPresent();
    const typeParams = this.parseOptionalTypeParams();
    const { fields, span: bodySpan } = this.parseFieldDecls("struct field list");
    const invariants = this.parseInvariantClauses();
    const endSpan = invariants.length > 0 ? invariants[invariants.length - 1]!.span : bodySpan;

    return {
      kind: "StructDecl",
      attrs,
      isPub,
      name,
      typeParams,
      fields,
      invariants,
      span: mergeSpan(startSpan, endSpan),
    };
  }

  private parseFieldDecls(context: string): { fields: FieldDecl[]; span: Span } {
    const open = this.expect("LBrace", "'{'");
    const fields: FieldDecl[] = [];
    let hasTrailingComma = false;

    while (!this.check("RBrace") && !this.isAtEnd()) {
      hasTrailingComma = false;
      const fieldName = this.expectIdent("field name");
      this.expect("Colon", "':'");
      const fieldType = this.parseType();
      fields.push({
        name: fieldName,
        type: fieldType,
        span: mergeSpan(fieldName.span, fieldType.span),
      });
      if (this.match("Comma")) {
        hasTrailingComma = true;
      } else {
        break;
      }
    }

    const close = this.expect("RBrace", "'}'");
    this.checkTrailingComma(context, open, close, fields, hasTrailingComma);
    return { fields, span: mergeSpan(open.span, close.span) };
  }

  private parseOptionalTypeParams(): IdentNode[] {
    if (!this.check("LParen") || !this.isSameLine(this.prev().span.end.line, this.peek())) {
      return [];
    }
    const open = this.advance(); // '('
    const params: IdentNode[] = [];
    let hasTrailingComma = false;
    while (!this.check("RParen") && !this.isAtEnd()) {
      hasTrailingComma = false;
      params.push(this.expectIdent("type parameter"));
      if (this.match("Comma")) {
        hasTrailingComma = true;
      } else {
        break;
      }
    }
    const close = this.expect("RParen", "')'");
    this.checkTrailingComma("type parameter list", open, close, params, hasTrailingComma);
    return params;
  }

  private parseAdtDecl(
    attrs: readonly Attribute[],
    isPub: boolean,
    isOpen: boolean,
    startSpan: Span,
  ): AdtDecl {
    this.expect("KwType", "'type'");
    const name = this.expectUpperIdent("type name");
    this.rejectAngleBracketGenericsIfPresent();
    const typeParams = this.parseOptionalTypeParams();
    this.expect("Eq", "'='");
    const variants = this.parseVariantList();

    const endSpan = variants[variants.length - 1]!.span;
    return {
      kind: "AdtDecl",
      attrs,
      isPub,
      isOpen,
      name,
      typeParams,
      variants,
      span: mergeSpan(startSpan, endSpan),
    };
  }

  private parseErrorDecl(attrs: readonly Attribute[], isPub: boolean, startSpan: Span): ErrorDecl {
    this.expect("KwError", "'error'");
    const name = this.expectUpperIdent("error type name");
    this.expect("Eq", "'='");
    const variants = this.parseVariantList();
    const endSpan = variants[variants.length - 1]!.span;

    return {
      kind: "ErrorDecl",
      attrs,
      isPub,
      name,
      variants,
      span: mergeSpan(startSpan, endSpan),
    };
  }

  /** Pipe-prefixed ADT / error variant list (explicitly exempt from trailing commas). */
  private parseVariantList(): VariantDecl[] {
    const variants: VariantDecl[] = [];
    const leadingPipe = this.match("Pipe") !== null;
    variants.push(this.parseVariantDecl());

    while (this.match("Pipe")) {
      variants.push(this.parseVariantDecl());
    }

    if (!leadingPipe && variants.length === 0) {
      const tok = this.peek();
      throw new TautSyntaxError(
        "ExpectedToken",
        `Expected at least one variant, found ${this.describeToken(tok)}`,
        tok.span,
      );
    }
    return variants;
  }

  private parseVariantDecl(): VariantDecl {
    const name = this.expectUpperIdent("variant name");
    let payload: VariantPayload | null = null;
    let endSpan = name.span;

    if (this.check("LParen") && this.isSameLine(name.span.end.line, this.peek())) {
      const open = this.advance();
      const types: TypeExpr[] = [];
      let hasTrailingComma = false;
      while (!this.check("RParen") && !this.isAtEnd()) {
        hasTrailingComma = false;
        types.push(this.parseType());
        if (this.match("Comma")) {
          hasTrailingComma = true;
        } else {
          break;
        }
      }
      const close = this.expect("RParen", "')'");
      this.checkTrailingComma("variant tuple payload", open, close, types, hasTrailingComma);
      const span = mergeSpan(open.span, close.span);
      payload = { kind: "Tuple", types, span };
      endSpan = close.span;
    } else if (this.check("LBrace") && this.isSameLine(name.span.end.line, this.peek())) {
      const { fields, span } = this.parseFieldDecls("variant record payload");
      payload = { kind: "Record", fields, span };
      endSpan = span;
    }

    return {
      name,
      payload,
      span: mergeSpan(name.span, endSpan),
    };
  }

  private parseInvariantClauses(): Expr[] {
    const invariants: Expr[] = [];
    while (this.match("KwInvariant")) {
      invariants.push(this.parseContractExpr());
    }
    return invariants;
  }

  private parseFnDecl(
    attrs: readonly Attribute[],
    isPub: boolean,
    isExport: boolean,
    modifier: FnModifierKind,
    startSpan: Span,
  ): FnDecl {
    this.expect("KwFn", "'fn'");
    const name = this.expectIdent("function name");
    const params = this.parseFnParams(isPub || isExport);

    let returnType: TypeExpr | null = null;
    let endSpan = this.prev().span;

    if (this.match("Arrow")) {
      returnType = this.parseType();
      endSpan = returnType.span;
    } else if (isPub || isExport) {
      const tok = this.peek();
      throw new TautSyntaxError(
        "MissingTypeAnnotation",
        `Public function '${name.name}' requires an explicit '-> ReturnType' signature`,
        tok.span,
      );
    }

    const whereBounds: WhereBound[] = [];
    if (this.match("KwWhere")) {
      while (true) {
        const typeVar = this.expectIdent("type variable");
        this.expect("Colon", "':'");
        const traits: IdentNode[] = [this.expectUpperIdent("trait name")];
        while (this.match("Plus")) {
          traits.push(this.expectUpperIdent("trait name"));
        }
        const boundSpan = mergeSpan(typeVar.span, traits[traits.length - 1]!.span);
        whereBounds.push({ typeVar, traits, span: boundSpan });
        endSpan = boundSpan;
        if (!this.match("Comma")) break;
      }
    }

    let fails: FailsClause | null = null;
    let uses: UsesClause | null = null;
    const requires: Expr[] = [];
    const ensures: Expr[] = [];
    let decreases: Expr | null = null;
    const unspecified: IdentNode[] = [];

    while (true) {
      if (this.check("KwFails")) {
        if (fails !== null) {
          throw new TautSyntaxError(
            "DuplicateClause",
            "Duplicate `fails` clause in function signature",
            this.peek().span,
          );
        }
        fails = this.parseFailsClause();
        endSpan = fails.span;
      } else if (this.check("KwUses")) {
        if (uses !== null) {
          throw new TautSyntaxError(
            "DuplicateClause",
            "Duplicate `uses` clause in function signature",
            this.peek().span,
          );
        }
        uses = this.parseUsesClause();
        endSpan = uses.span;
      } else if (this.match("KwRequires")) {
        const req = this.parseContractExpr();
        requires.push(req);
        endSpan = req.span;
      } else if (this.match("KwEnsures")) {
        const ens = this.parseContractExpr();
        ensures.push(ens);
        endSpan = ens.span;
      } else if (this.check("KwDecreases")) {
        if (decreases !== null) {
          throw new TautSyntaxError(
            "DuplicateClause",
            "Duplicate `decreases` clause in function signature",
            this.peek().span,
          );
        }
        this.advance();
        decreases = this.parseContractExpr();
        endSpan = decreases.span;
      } else if (this.isContextual("unspecified")) {
        this.advance();
        const field = this.expectIdent("unspecified field name");
        unspecified.push(field);
        endSpan = field.span;
      } else {
        break;
      }
    }

    let body: Expr | null = null;
    if (this.match("Eq")) {
      body = this.parseExpr();
      endSpan = body.span;
    } else if (modifier !== "remote") {
      const tok = this.peek();
      throw new TautSyntaxError(
        "ExpectedToken",
        `Expected '=' and function body for '${name.name}', found ${this.describeToken(tok)}`,
        tok.span,
      );
    }

    return {
      kind: "FnDecl",
      attrs,
      isPub,
      isExport,
      modifier,
      name,
      params,
      returnType,
      whereBounds,
      fails,
      uses,
      requires,
      ensures,
      decreases,
      unspecified,
      body,
      span: mergeSpan(startSpan, endSpan),
    };
  }

  private parseFnParams(requireTypes: boolean): FnParam[] {
    const open = this.expect("LParen", "'('");
    const params: FnParam[] = [];
    let hasTrailingComma = false;

    while (!this.check("RParen") && !this.isAtEnd()) {
      hasTrailingComma = false;
      const underTok = this.match("Underscore");
      const positional = underTok !== null;
      const paramName = this.expectIdent("parameter name");
      const paramStart = underTok ? underTok.span : paramName.span;

      let paramType: TypeExpr | null = null;
      let paramEnd = paramName.span;
      if (this.match("Colon")) {
        paramType = this.parseType();
        paramEnd = paramType.span;
      } else if (requireTypes) {
        const tok = this.peek();
        throw new TautSyntaxError(
          "MissingTypeAnnotation",
          `Parameter '${paramName.name}' in public declaration requires an explicit type annotation`,
          tok.span,
        );
      }

      params.push({
        name: paramName,
        positional,
        type: paramType,
        span: mergeSpan(paramStart, paramEnd),
      });

      if (this.match("Comma")) {
        hasTrailingComma = true;
      } else {
        break;
      }
    }

    const close = this.expect("RParen", "')'");
    this.checkTrailingComma("parameter list", open, close, params, hasTrailingComma);
    return params;
  }

  private parseFailsClause(): FailsClause {
    const kw = this.expect("KwFails", "'fails'");
    if (this.check("LBrace")) {
      const open = this.advance();
      const errors: PathNode[] = [];
      let hasTrailingComma = false;
      while (!this.check("RBrace") && !this.isAtEnd()) {
        hasTrailingComma = false;
        errors.push(this.parseUpperPath());
        if (this.match("Comma")) {
          hasTrailingComma = true;
        } else {
          break;
        }
      }
      const close = this.expect("RBrace", "'}'");
      this.checkTrailingComma("fails error set", open, close, errors, hasTrailingComma);
      return {
        errors,
        isSetSyntax: true,
        span: mergeSpan(kw.span, close.span),
      };
    }

    const single = this.parseUpperPath();
    return {
      errors: [single],
      isSetSyntax: false,
      span: mergeSpan(kw.span, single.span),
    };
  }

  private parseUsesClause(): UsesClause {
    const kw = this.expect("KwUses", "'uses'");
    const open = this.expect("LBrace", "'{'");
    const capabilities: PathNode[] = [];
    let hasTrailingComma = false;

    while (!this.check("RBrace") && !this.isAtEnd()) {
      hasTrailingComma = false;
      capabilities.push(this.parseUpperPath());
      if (this.match("Comma")) {
        hasTrailingComma = true;
      } else {
        break;
      }
    }

    const close = this.expect("RBrace", "'}'");
    this.checkTrailingComma("uses capability set", open, close, capabilities, hasTrailingComma);
    return {
      capabilities,
      span: mergeSpan(kw.span, close.span),
    };
  }

  private parseViewDecl(attrs: readonly Attribute[], isPub: boolean, startSpan: Span): ViewDecl {
    this.expectContextual("view");
    const name = this.expectIdent("view name");
    const params = this.parseFnParams(true);
    this.expect("Arrow", "'->'");
    const returnType = this.parseType();

    let content: ContentClause | null = null;
    if (this.isContextual("content")) {
      const contentKw = this.advance();
      const open = this.expect("LBrace", "'{'");
      const labels: IdentNode[] = [];
      let hasTrailingComma = false;
      while (!this.check("RBrace") && !this.isAtEnd()) {
        hasTrailingComma = false;
        labels.push(this.expectUpperIdent("content model label"));
        if (this.match("Comma")) {
          hasTrailingComma = true;
        } else {
          break;
        }
      }
      const close = this.expect("RBrace", "'}'");
      this.checkTrailingComma("content label set", open, close, labels, hasTrailingComma);
      content = { labels, span: mergeSpan(contentKw.span, close.span) };
    }

    this.expect("Eq", "'='");
    const savedView = this.inViewChildBlock;
    this.inViewChildBlock = true;
    let body: BlockExpr;
    try {
      body = this.parseBlockExpr(true);
    } finally {
      this.inViewChildBlock = savedView;
    }

    return {
      kind: "ViewDecl",
      attrs,
      isPub,
      name,
      params,
      returnType,
      content,
      body,
      span: mergeSpan(startSpan, body.span),
    };
  }

  private parseLetDecl(attrs: readonly Attribute[], isPub: boolean, startSpan: Span): LetDecl {
    this.expect("KwLet", "'let'");
    const name = this.expectIdent("value name");
    let type: TypeExpr | null = null;
    if (this.match("Colon")) {
      type = this.parseType();
    } else if (isPub) {
      const tok = this.peek();
      throw new TautSyntaxError(
        "MissingTypeAnnotation",
        `Public value '${name.name}' requires an explicit type annotation`,
        tok.span,
      );
    }
    this.expect("Eq", "'='");
    const value = this.parseExpr();
    return {
      kind: "LetDecl",
      attrs,
      isPub,
      name,
      type,
      value,
      span: mergeSpan(startSpan, value.span),
    };
  }

  private parseForeignDecl(
    attrs: readonly Attribute[],
    isPub: boolean,
    startSpan: Span,
  ): ForeignNpmDecl | ForeignFnDecl | ForeignComponentDecl {
    this.expect("KwForeign", "'foreign'");

    // `foreign npm "pkg" as Name`
    if (this.isContextual("npm")) {
      this.advance();
      const pkgTok = this.expect("StringLit", "npm package string literal");
      this.expect("KwAs", "'as'");
      const bindingName = this.expectUpperIdent("package binding name");
      return {
        kind: "ForeignNpmDecl",
        attrs,
        packageName: pkgTok.stringValue ?? "",
        bindingName,
        span: mergeSpan(startSpan, bindingName.span),
      };
    }

    // Contextual `foreign component Name(...) ...`
    if (this.isContextual("component")) {
      this.advance();
      const name = this.expectUpperIdent("foreign component name");
      const params = this.parseFnParams(true);
      let returnType: TypeExpr | null = null;
      let endSpan = this.prev().span;
      if (this.match("Arrow")) {
        returnType = this.parseType();
        endSpan = returnType.span;
      }
      const clauses = this.parseForeignClauses();
      if (clauses.length > 0) {
        endSpan = clauses[clauses.length - 1]!.span;
      }
      return {
        kind: "ForeignComponentDecl",
        attrs,
        isPub,
        name,
        params,
        returnType,
        clauses,
        span: mergeSpan(startSpan, endSpan),
      };
    }

    // `foreign fn Pkg.func(...) -> Ret ...`
    if (this.match("KwFn")) {
      const segments: IdentNode[] = [];
      if (this.check("UpperIdent")) {
        segments.push(this.expectUpperIdent());
        while (this.match("Dot")) {
          if (this.check("UpperIdent")) {
            segments.push(this.expectUpperIdent());
          } else {
            segments.push(this.expectIdent("foreign function name"));
            break;
          }
        }
      } else {
        segments.push(this.expectIdent("foreign function name"));
      }
      const target: PathNode = {
        segments,
        span: mergeSpan(segments[0]!.span, segments[segments.length - 1]!.span),
      };
      const params = this.parseFnParams(true);
      this.expect("Arrow", "'->'");
      const returnType = this.parseType();

      let fails: FailsClause | null = null;
      let uses: UsesClause | null = null;
      const clauses: ForeignClause[] = [];
      let endSpan = returnType.span;

      while (true) {
        if (this.check("KwFails")) {
          if (fails !== null) {
            throw new TautSyntaxError(
              "DuplicateClause",
              "Duplicate `fails` clause in foreign function signature",
              this.peek().span,
            );
          }
          fails = this.parseFailsClause();
          endSpan = fails.span;
        } else if (this.check("KwUses")) {
          if (uses !== null) {
            throw new TautSyntaxError(
              "DuplicateClause",
              "Duplicate `uses` clause in foreign function signature",
              this.peek().span,
            );
          }
          uses = this.parseUsesClause();
          endSpan = uses.span;
        } else if (this.isForeignClauseKeyword()) {
          const clause = this.parseSingleForeignClause();
          clauses.push(clause);
          endSpan = clause.span;
        } else {
          break;
        }
      }

      return {
        kind: "ForeignFnDecl",
        attrs,
        isPub,
        target,
        params,
        returnType,
        fails,
        uses,
        clauses,
        span: mergeSpan(startSpan, endSpan),
      };
    }

    const tok = this.peek();
    throw new TautSyntaxError(
      "ExpectedToken",
      `Expected 'npm', 'fn', or 'component' after 'foreign', found ${this.describeToken(tok)}`,
      tok.span,
    );
  }

  private static readonly FOREIGN_CLAUSE_WORDS: ReadonlySet<string> = new Set([
    "via",
    "access",
    "idempotent",
    "cancel",
    "retains",
    "encode",
    "decode",
    "timeout",
    "from",
    "props",
    "events",
  ]);

  private isForeignClauseKeyword(): boolean {
    const tok = this.peek();
    return tok.kind === "Ident" && Parser.FOREIGN_CLAUSE_WORDS.has(tok.text);
  }

  private parseForeignClauses(): ForeignClause[] {
    const clauses: ForeignClause[] = [];
    while (this.isForeignClauseKeyword()) {
      clauses.push(this.parseSingleForeignClause());
    }
    return clauses;
  }

  private parseSingleForeignClause(): ForeignClause {
    const name = this.expectIdent("foreign clause name");
    const value = this.parseExpr();
    return {
      name,
      value,
      span: mergeSpan(name.span, value.span),
    };
  }

  // ==========================================================================
  // Types
  // ==========================================================================

  parseType(): TypeExpr {
    const tok = this.peek();

    // Function type: `fn(A, B) -> C [fails ...] [uses ...]`
    if (tok.kind === "KwFn") {
      const kw = this.advance();
      const open = this.expect("LParen", "'('");
      const params: TypeExpr[] = [];
      let hasTrailingComma = false;
      while (!this.check("RParen") && !this.isAtEnd()) {
        hasTrailingComma = false;
        params.push(this.parseType());
        if (this.match("Comma")) {
          hasTrailingComma = true;
        } else {
          break;
        }
      }
      const close = this.expect("RParen", "')'");
      this.checkTrailingComma("function type parameter list", open, close, params, hasTrailingComma);
      this.expect("Arrow", "'->'");
      const returnType = this.parseType();
      let endSpan = returnType.span;
      let fails: FailsClause | null = null;
      let uses: UsesClause | null = null;
      while (true) {
        if (this.check("KwFails")) {
          if (fails !== null) {
            throw new TautSyntaxError(
              "DuplicateClause",
              "Duplicate `fails` clause in function type",
              this.peek().span,
            );
          }
          fails = this.parseFailsClause();
          endSpan = fails.span;
        } else if (this.check("KwUses")) {
          if (uses !== null) {
            throw new TautSyntaxError(
              "DuplicateClause",
              "Duplicate `uses` clause in function type",
              this.peek().span,
            );
          }
          uses = this.parseUsesClause();
          endSpan = uses.span;
        } else {
          break;
        }
      }
      return {
        kind: "FnType",
        params,
        returnType,
        fails,
        uses,
        span: mergeSpan(kw.span, endSpan),
      };
    }

    // Tuple or Unit type: `()` or `(A, B)`
    if (tok.kind === "LParen") {
      const open = this.advance();
      const elements: TypeExpr[] = [];
      let hasTrailingComma = false;
      let sawComma = false;
      while (!this.check("RParen") && !this.isAtEnd()) {
        hasTrailingComma = false;
        elements.push(this.parseType());
        if (this.match("Comma")) {
          sawComma = true;
          hasTrailingComma = true;
        } else {
          break;
        }
      }
      const close = this.expect("RParen", "')'");
      if (sawComma) {
        this.checkTrailingComma("tuple type", open, close, elements, hasTrailingComma);
      }
      if (elements.length === 1 && !sawComma) {
        return elements[0]!;
      }
      return {
        kind: "TupleType",
        elements,
        span: mergeSpan(open.span, close.span),
      };
    }

    // Anonymous structural record type: `{ x: Int, y: Int }`
    if (tok.kind === "LBrace") {
      const { fields, span } = this.parseFieldDecls("record type");
      return {
        kind: "RecordType",
        fields,
        span,
      };
    }

    // Named / Qualified / Parametric type: `Account`, `Array(LineItem)`, `Decimal53(2)`
    if (tok.kind === "UpperIdent") {
      const path = this.parseUpperPath();
      this.rejectAngleBracketGenericsIfPresent();
      const args: TypeArg[] = [];
      let endSpan = path.span;
      if (this.check("LParen") && this.isSameLine(path.span.end.line, this.peek())) {
        const open = this.advance();
        let hasTrailingComma = false;
        while (!this.check("RParen") && !this.isAtEnd()) {
          hasTrailingComma = false;
          if (this.check("IntLit")) {
            const intTok = this.advance();
            const digits = intTok.text.replaceAll("_", "");
            const bigintValue = BigInt(digits);
            const value =
              bigintValue <= MAX_SAFE_INT_BIG ? Number(bigintValue) : Number.POSITIVE_INFINITY;
            args.push({
              kind: "IntTypeArg",
              value,
              digits,
              bigintValue,
              raw: intTok.text,
              span: intTok.span,
            });
          } else {
            args.push(this.parseType());
          }
          if (this.match("Comma")) {
            hasTrailingComma = true;
          } else {
            break;
          }
        }
        const close = this.expect("RParen", "')'");
        this.checkTrailingComma("type argument list", open, close, args, hasTrailingComma);
        endSpan = close.span;
      }
      return {
        kind: "NamedType",
        path,
        args,
        span: mergeSpan(path.span, endSpan),
      };
    }

    // Lowercase type variable: `a`, `k`, `m`
    if (tok.kind === "Ident") {
      const id = this.expectIdent("type variable");
      return {
        kind: "TypeVar",
        name: id,
        span: id.span,
      };
    }

    throw new TautSyntaxError(
      "ExpectedToken",
      `Expected type expression, found ${this.describeToken(tok)}`,
      tok.span,
    );
  }

  // ==========================================================================
  // Patterns
  // ==========================================================================

  parsePattern(): Pattern {
    const first = this.parseAtomicPattern();
    if (!this.check("Pipe")) {
      return first;
    }
    const alternatives: Pattern[] = [first];
    while (this.match("Pipe")) {
      alternatives.push(this.parseAtomicPattern());
    }
    return {
      kind: "OrPat",
      alternatives,
      span: mergeSpan(first.span, alternatives[alternatives.length - 1]!.span),
    };
  }

  private parseAtomicPattern(): Pattern {
    const tok = this.peek();

    if (tok.kind === "Underscore") {
      this.advance();
      return { kind: "WildcardPat", span: tok.span };
    }

    if (tok.kind === "KwTrue" || tok.kind === "KwFalse") {
      this.advance();
      return {
        kind: "LiteralPat",
        literal: { kind: "Bool", value: tok.kind === "KwTrue" },
        span: tok.span,
      };
    }

    if (tok.kind === "StringLit") {
      this.advance();
      return {
        kind: "LiteralPat",
        literal: { kind: "String", value: tok.stringValue ?? "" },
        span: tok.span,
      };
    }

    if (tok.kind === "IntLit") {
      this.advance();
      return {
        kind: "LiteralPat",
        literal: { kind: "Int", raw: tok.text, negative: false },
        span: tok.span,
      };
    }

    if (tok.kind === "DecimalLit") {
      this.advance();
      const dec = this.makeDecimalLit(tok);
      return {
        kind: "LiteralPat",
        literal: { kind: "Decimal", raw: tok.text, scale: dec.scale, negative: false },
        span: tok.span,
      };
    }

    if (tok.kind === "Minus") {
      const minus = this.advance();
      const num = this.peek();
      if (num.kind === "IntLit") {
        this.advance();
        return {
          kind: "LiteralPat",
          literal: { kind: "Int", raw: num.text, negative: true },
          span: mergeSpan(minus.span, num.span),
        };
      }
      if (num.kind === "DecimalLit") {
        this.advance();
        const dec = this.makeDecimalLit(num);
        return {
          kind: "LiteralPat",
          literal: { kind: "Decimal", raw: num.text, scale: dec.scale, negative: true },
          span: mergeSpan(minus.span, num.span),
        };
      }
      throw new TautSyntaxError(
        "ExpectedToken",
        `Expected numeric literal after '-' in pattern, found ${this.describeToken(num)}`,
        num.span,
      );
    }

    // Tuple / unit / parenthesized pattern
    if (tok.kind === "LParen") {
      const open = this.advance();
      const elements: Pattern[] = [];
      let hasTrailingComma = false;
      let sawComma = false;
      while (!this.check("RParen") && !this.isAtEnd()) {
        hasTrailingComma = false;
        elements.push(this.parsePattern());
        if (this.match("Comma")) {
          sawComma = true;
          hasTrailingComma = true;
        } else {
          break;
        }
      }
      const close = this.expect("RParen", "')'");
      if (sawComma) {
        this.checkTrailingComma("tuple pattern", open, close, elements, hasTrailingComma);
      }
      if (elements.length === 1 && !sawComma) {
        return elements[0]!;
      }
      return {
        kind: "TuplePat",
        elements,
        span: mergeSpan(open.span, close.span),
      };
    }

    // Anonymous record pattern: `{ x, y: z }` or `{ x, .. }`
    if (tok.kind === "LBrace") {
      const { fields, hasRest, restSpan, span } = this.parseRecordPatternBody("record pattern");
      return {
        kind: "RecordPat",
        fields,
        hasRest,
        restSpan,
        span,
      };
    }

    // Constructor pattern: `SameAccount`, `Ok((a, b))`, `AccountFrozen { id }`, `Variant { .. }`
    if (tok.kind === "UpperIdent") {
      const path = this.parseUpperPath();
      if (this.check("LParen") && this.isSameLine(path.span.end.line, this.peek())) {
        const open = this.advance();
        const args: Pattern[] = [];
        let hasTrailingComma = false;
        while (!this.check("RParen") && !this.isAtEnd()) {
          hasTrailingComma = false;
          args.push(this.parsePattern());
          if (this.match("Comma")) {
            hasTrailingComma = true;
          } else {
            break;
          }
        }
        const close = this.expect("RParen", "')'");
        this.checkTrailingComma("constructor pattern arguments", open, close, args, hasTrailingComma);
        const payloadSpan = mergeSpan(open.span, close.span);
        return {
          kind: "ConstructorPat",
          path,
          payload: { kind: "Tuple", args, span: payloadSpan },
          span: mergeSpan(path.span, close.span),
        };
      }
      if (this.check("LBrace") && this.isSameLine(path.span.end.line, this.peek())) {
        const { fields, hasRest, restSpan, span: payloadSpan } =
          this.parseRecordPatternBody("constructor record pattern");
        return {
          kind: "ConstructorPat",
          path,
          payload: { kind: "Record", fields, hasRest, restSpan, span: payloadSpan },
          span: mergeSpan(path.span, payloadSpan),
        };
      }
      return {
        kind: "ConstructorPat",
        path,
        payload: null,
        span: path.span,
      };
    }

    // Variable binding pattern
    if (tok.kind === "Ident") {
      const name = this.expectIdent("pattern variable");
      return {
        kind: "VarPat",
        name,
        span: name.span,
      };
    }

    throw new TautSyntaxError(
      "ExpectedToken",
      `Expected pattern, found ${this.describeToken(tok)}`,
      tok.span,
    );
  }

  private parseRecordPatternBody(context: string): {
    fields: FieldPat[];
    hasRest: boolean;
    restSpan: Span | null;
    span: Span;
  } {
    const open = this.expect("LBrace", "'{'");
    const fields: FieldPat[] = [];
    let hasRest = false;
    let restSpan: Span | null = null;
    let hasTrailingComma = false;

    while (!this.check("RBrace") && !this.isAtEnd()) {
      hasTrailingComma = false;

      if (this.check("DotDot")) {
        const dd = this.advance();
        hasRest = true;
        restSpan = dd.span;

        // SPEC §2.2.6: `..` must appear last with NO trailing comma!
        if (this.check("Comma")) {
          const comma = this.advance();
          if (!this.check("RBrace")) {
            throw new TautSyntaxError(
              "RestPatternNotLast",
              "Rest pattern `..` must appear last in a record pattern",
              dd.span,
              "Move `..` to the end with no trailing comma: `{ field, .. }`.",
            );
          }
          throw new TautSyntaxError(
            "RestPatternTrailingComma",
            "Rest pattern `..` must not be followed by a comma",
            comma.span,
            "Remove the comma after `..` (`SPEC.md` §2.2.6).",
          );
        }

        if (!this.check("RBrace")) {
          throw new TautSyntaxError(
            "RestPatternNotLast",
            "Rest pattern `..` must appear last in a record pattern",
            dd.span,
          );
        }
        break;
      }

      const fieldName = this.expectIdent("pattern field name");
      if (this.match("Colon")) {
        const pattern = this.parsePattern();
        fields.push({
          name: fieldName,
          pattern,
          shorthand: false,
          span: mergeSpan(fieldName.span, pattern.span),
        });
      } else {
        fields.push({
          name: fieldName,
          pattern: { kind: "VarPat", name: fieldName, span: fieldName.span },
          shorthand: true,
          span: fieldName.span,
        });
      }

      if (this.match("Comma")) {
        hasTrailingComma = true;
      } else {
        break;
      }
    }

    const close = this.expect("RBrace", "'}'");
    // When ending in `..`, trailing comma is explicitly forbidden, so exempt from trailing comma check.
    if (!hasRest) {
      this.checkTrailingComma(context, open, close, fields, hasTrailingComma);
    }
    return {
      fields,
      hasRest,
      restSpan,
      span: mergeSpan(open.span, close.span),
    };
  }

  /**
   * Scans forward from an infix/postfix continuation token after a `{ ... }` inside a `HeadExpr`
   * to determine whether another `{` body block follows for the enclosing `if`/`match`/`for` head
   * (e.g., `if f(x) { "a" } == y { "b" }`), as opposed to an operator continuing AFTER the
   * completed `match`/`if` expression (e.g., `match f(x) { A => 1 } + 1`).
   */
  private hasFollowingHeadBodyBrace(startOffset: number): boolean {
    let i = startOffset;
    let parenDepth = 0;
    let bracketDepth = 0;
    let prevTok = this.peek(startOffset - 1);

    while (true) {
      const tok = this.peek(i);
      if (tok.kind === "EOF") return false;

      if (parenDepth === 0 && bracketDepth === 0) {
        if (tok.kind === "LBrace") {
          // A `{` on a new line after a non-operator token is a separate sibling statement, not the head's body.
          if (!this.isSameLine(prevTok.span.end.line, tok) && !HEAD_EXPR_INFIX_OPS.has(prevTok.kind)) {
            return false;
          }
          return true;
        }
        if (HEAD_EXPR_STOP_TOKENS.has(tok.kind)) {
          return false;
        }
        if (this.headKind === "for-iter" && tok.kind === "Ident" && tok.text === "key") {
          return true;
        }
      }

      if (tok.kind === "LParen") parenDepth += 1;
      else if (tok.kind === "RParen") {
        if (parenDepth === 0) return false;
        parenDepth -= 1;
      } else if (tok.kind === "LBracket") bracketDepth += 1;
      else if (tok.kind === "RBracket") {
        if (bracketDepth === 0) return false;
        bracketDepth -= 1;
      }

      prevTok = tok;
      i += 1;
    }
  }

  /**
   * Checks whether the token at `afterOffset` (immediately following a closing `}`
   * at `afterOffset - 1`) indicates that `{ ... }` was an attempted struct literal
   * or trailing-block call inside a `HeadExpr` rather than the enclosing block body.
   */
  private isHeadBraceContinuation(afterOffset: number, isCallTarget: boolean): boolean {
    if (afterOffset <= 0) return false;
    // Trailing-block calls exist ONLY inside `view` child blocks (SPEC §2.2.2), so outside
    // `view` blocks a `{ ... }` following a call in a head is ALWAYS the `if`/`match`/`for` body.
    if (isCallTarget && !this.inViewChildBlock) {
      return false;
    }

    const closeBrace = this.peek(afterOffset - 1);
    const afterTok = this.peek(afterOffset);

    // Contextual `key` is ONLY a head continuation inside `for <pat> in <HeadExpr>` on the same line!
    if (
      this.headKind === "for-iter" &&
      afterTok.kind === "Ident" &&
      afterTok.text === "key" &&
      this.isSameLine(closeBrace.span.end.line, afterTok)
    ) {
      return true;
    }

    // Same-line `{` after `{ ... }`:
    // - Empty struct literal `Foo {} { ... }`: always forbidden in `HeadExpr`.
    // - Trailing-block call inside `view` child block (`if button(...) { "Pay" } { "Then" }`): forbidden.
    if (afterTok.kind === "LBrace" && this.isSameLine(closeBrace.span.end.line, afterTok)) {
      return true;
    }

    const isContinuationOp =
      INFIX_OR_POSTFIX_CONTINUATION.has(afterTok.kind) ||
      (afterTok.kind === "Minus" && this.isSameLine(closeBrace.span.end.line, afterTok));

    if (!isContinuationOp) {
      return false;
    }

    // For empty struct literal `Foo {} == x`, always forbidden in HeadExpr.
    if (!isCallTarget) {
      return true;
    }

    // Inside `view` child blocks, reject call trailing-block continuations when a head body `{` follows.
    return this.hasFollowingHeadBodyBrace(afterOffset);
  }

  // ==========================================================================
  // Expressions
  // ==========================================================================

  private parseContractExpr(): Expr {
    const savedContract = this.inContract;
    const savedHead = this.headKind;
    const savedView = this.inViewChildBlock;
    this.inContract = true;
    this.headKind = null;
    this.inViewChildBlock = false;
    try {
      return this.parseExpr();
    } finally {
      this.inContract = savedContract;
      this.headKind = savedHead;
      this.inViewChildBlock = savedView;
    }
  }

  private parseHeadExpr(kind: Exclude<HeadKind, null>): Expr {
    const savedHead = this.headKind;
    this.headKind = kind;
    try {
      return this.parseExpr();
    } finally {
      this.headKind = savedHead;
    }
  }

  parseExpr(): Expr {
    return this.parsePipeExpr();
  }

  private parsePipeExpr(): Expr {
    let left = this.parseOrExpr();
    while (this.match("PipeGt")) {
      const right = this.parseOrExpr();
      left = {
        kind: "PipeExpr",
        left,
        right,
        span: mergeSpan(left.span, right.span),
      };
    }
    return left;
  }

  private parseOrExpr(): Expr {
    let left = this.parseAndExpr();
    while (this.match("PipePipe")) {
      const right = this.parseAndExpr();
      left = {
        kind: "BinaryExpr",
        op: "||",
        left,
        right,
        span: mergeSpan(left.span, right.span),
      };
    }
    return left;
  }

  private parseAndExpr(): Expr {
    let left = this.parseComparisonExpr();
    while (this.match("AmpAmp")) {
      const right = this.parseComparisonExpr();
      left = {
        kind: "BinaryExpr",
        op: "&&",
        left,
        right,
        span: mergeSpan(left.span, right.span),
      };
    }
    return left;
  }

  private parseComparisonExpr(): Expr {
    const left = this.parseAdditiveExpr();
    const tok = this.peek();
    if (!COMPARISON_TOKENS.has(tok.kind)) {
      return left;
    }

    const op = this.tokenToComparisonOp(tok.kind);
    this.advance();
    const right = this.parseAdditiveExpr();

    if (COMPARISON_TOKENS.has(this.peek().kind)) {
      const chained = this.peek();
      throw new TautSyntaxError(
        "ChainedComparisonForbidden",
        `Chained comparison operator '${chained.text}' is not allowed`,
        chained.span,
        "Combine comparisons explicitly with `&&` (e.g., `a <= b && b <= c`).",
      );
    }

    return {
      kind: "BinaryExpr",
      op,
      left,
      right,
      span: mergeSpan(left.span, right.span),
    };
  }

  private tokenToComparisonOp(kind: TokenKind): BinaryOp {
    switch (kind) {
      case "EqEq":
        return "==";
      case "BangEq":
        return "!=";
      case "Lt":
        return "<";
      case "LtEq":
        return "<=";
      case "Gt":
        return ">";
      case "GtEq":
        return ">=";
      default:
        throw new Error(`Not a comparison token: ${kind}`);
    }
  }

  private parseAdditiveExpr(): Expr {
    let left = this.parseMultiplicativeExpr();
    while (true) {
      const tok = this.peek();
      if (tok.kind === "Plus") {
        this.advance();
        const right = this.parseMultiplicativeExpr();
        left = {
          kind: "BinaryExpr",
          op: "+",
          left,
          right,
          span: mergeSpan(left.span, right.span),
        };
      } else if (tok.kind === "PlusPlus") {
        this.advance();
        const right = this.parseMultiplicativeExpr();
        left = {
          kind: "BinaryExpr",
          op: "++",
          left,
          right,
          span: mergeSpan(left.span, right.span),
        };
      } else if (tok.kind === "Minus") {
        // SPEC §2.2.2: A line starting with `-` begins a new expression (unary `-`), NOT binary subtraction!
        if (!this.isSameLine(left.span.end.line, tok)) {
          break;
        }
        this.advance();
        const right = this.parseMultiplicativeExpr();
        left = {
          kind: "BinaryExpr",
          op: "-",
          left,
          right,
          span: mergeSpan(left.span, right.span),
        };
      } else {
        break;
      }
    }
    return left;
  }

  private parseMultiplicativeExpr(): Expr {
    let left = this.parseUnaryExpr();
    while (true) {
      const tok = this.peek();
      if (tok.kind === "Star" || tok.kind === "Slash" || tok.kind === "Percent") {
        this.advance();
        const op: BinaryOp = tok.kind === "Star" ? "*" : tok.kind === "Slash" ? "/" : "%";
        const right = this.parseUnaryExpr();
        left = {
          kind: "BinaryExpr",
          op,
          left,
          right,
          span: mergeSpan(left.span, right.span),
        };
      } else {
        break;
      }
    }
    return left;
  }

  private parseUnaryExpr(): Expr {
    const tok = this.peek();
    if (tok.kind === "Bang" || tok.kind === "Minus") {
      this.inStmtStart = false;
      this.advance();
      const op = tok.kind === "Bang" ? "!" : "-";
      const operand = this.parseUnaryExpr();
      return {
        kind: "UnaryExpr",
        op,
        operand,
        span: mergeSpan(tok.span, operand.span),
      };
    }
    return this.parsePostfixExpr();
  }

  private parsePostfixExpr(): Expr {
    const stmtStart = this.inStmtStart;
    this.inStmtStart = false;

    let expr = this.parsePrimaryExpr();
    // SPEC §2.2.2: A block-form `if`/`match`/`for` in statement position terminates
    // before `(` or `[` (even on the same line), while still permitting unambiguous
    // infix/postfix continuations (`.`, `?`, `|>`, binary ops except newline-leading `-`).
    let blockStmtTerminator =
      stmtStart &&
      (expr.kind === "IfExpr" || expr.kind === "MatchExpr" || expr.kind === "ForExpr");

    while (true) {
      const tok = this.peek();

      // Field access / tuple index / `.await` (may continue across lines)
      if (tok.kind === "Dot") {
        this.advance();
        blockStmtTerminator = false;
        const next = this.peek();
        if (next.kind === "Ident" && next.text === "await") {
          this.advance();
          expr = {
            kind: "AwaitExpr",
            target: expr,
            span: mergeSpan(expr.span, next.span),
          };
          continue;
        }
        if (next.kind === "IntLit") {
          this.advance();
          const idx = Number(next.text.replaceAll("_", ""));
          expr = {
            kind: "TupleIndexExpr",
            target: expr,
            index: idx,
            indexSpan: next.span,
            span: mergeSpan(expr.span, next.span),
          };
          continue;
        }
        // Chained tuple index like `pair.0.1` where `0.1` lexed as FloatLit
        if (next.kind === "FloatLit" && /^\d+\.\d+$/.test(next.text)) {
          this.advance();
          const dotIdx = next.text.indexOf(".");
          const firstStr = next.text.slice(0, dotIdx);
          const secondStr = next.text.slice(dotIdx + 1);
          const firstEnd = {
            line: next.span.start.line,
            col: next.span.start.col + firstStr.length,
            offset: next.span.start.offset + firstStr.length,
          };
          const secondStart = {
            line: next.span.start.line,
            col: next.span.start.col + firstStr.length + 1,
            offset: next.span.start.offset + firstStr.length + 1,
          };
          const firstSpan: Span = { start: next.span.start, end: firstEnd };
          const secondSpan: Span = { start: secondStart, end: next.span.end };
          const inner: Expr = {
            kind: "TupleIndexExpr",
            target: expr,
            index: Number(firstStr),
            indexSpan: firstSpan,
            span: mergeSpan(expr.span, firstSpan),
          };
          expr = {
            kind: "TupleIndexExpr",
            target: inner,
            index: Number(secondStr),
            indexSpan: secondSpan,
            span: mergeSpan(inner.span, secondSpan),
          };
          continue;
        }
        const field = this.expectIdent("field or member name");
        expr = {
          kind: "FieldExpr",
          target: expr,
          field,
          span: mergeSpan(expr.span, field.span),
        };
        continue;
      }

      // Postfix `?` error propagation
      if (tok.kind === "Question") {
        this.advance();
        blockStmtTerminator = false;
        expr = {
          kind: "TryPropagateExpr",
          target: expr,
          span: mergeSpan(expr.span, tok.span),
        };
        continue;
      }

      // Postfix call `expr(...)` — MUST start on the SAME line as `expr` (SPEC §2.2.2)
      if (tok.kind === "LParen") {
        if (blockStmtTerminator || !this.isSameLine(expr.span.end.line, tok)) {
          break;
        }
        expr = this.parseCallPostfix(expr);
        continue;
      }

      // Postfix index `expr[i]` — MUST start on the SAME line as `expr` (SPEC §2.2.2)
      if (tok.kind === "LBracket") {
        if (blockStmtTerminator || !this.isSameLine(expr.span.end.line, tok)) {
          break;
        }
        this.advance();
        const savedHead = this.headKind;
        this.headKind = null;
        let index: Expr;
        try {
          index = this.parseExpr();
        } finally {
          this.headKind = savedHead;
        }
        const close = this.expect("RBracket", "']'");
        expr = {
          kind: "IndexExpr",
          target: expr,
          index,
          span: mergeSpan(expr.span, close.span),
        };
        continue;
      }

      break;
    }

    return expr;
  }

  private parseCallPostfix(callee: Expr): Expr {
    const openParen = this.expect("LParen", "'('");
    const savedHead = this.headKind;
    const savedView = this.inViewChildBlock;
    this.headKind = null;
    this.inViewChildBlock = false;

    const args: CallArg[] = [];
    let hasTrailingComma = false;
    let lastExpr: Expr | null = null;
    let closeParen: Token;

    try {
      while (!this.check("RParen") && !this.isAtEnd()) {
        hasTrailingComma = false;
        lastExpr = null;

        // `Array.fold` inline ghost invariant clause: `invariant (i, acc) => <ContractExpr>`
        if (this.check("KwInvariant")) {
          const invKw = this.advance();
          const params = this.parseInvariantParamList();
          this.expect("FatArrow", "'=>'");
          const body = this.parseContractExpr();
          args.push({
            kind: "FoldInvariantArg",
            params,
            body,
            span: mergeSpan(invKw.span, body.span),
          });
        } else if (this.check("Ident") && this.check("Colon", 1)) {
          const label = this.expectIdent("argument label");
          this.advance(); // ':'
          const value = this.parseExpr();
          lastExpr = value;
          args.push({
            kind: "NamedArg",
            label,
            value,
            span: mergeSpan(label.span, value.span),
          });
        } else {
          const value = this.parseExpr();
          lastExpr = value;
          args.push({
            kind: "PositionalArg",
            value,
            span: value.span,
          });
        }

        if (this.match("Comma")) {
          hasTrailingComma = true;
        } else {
          break;
        }
      }
      closeParen = this.expect("RParen", "')'");
      this.checkTrailingComma("argument list", openParen, closeParen, args, hasTrailingComma, lastExpr);
    } finally {
      this.headKind = savedHead;
      this.inViewChildBlock = savedView;
    }

    let trailingBlock: BlockExpr | null = null;
    let endSpan = closeParen.span;

    // Check for same-line trailing `{ ... }` block after call
    if (this.check("LBrace") && this.isSameLine(closeParen.span.end.line, this.peek())) {
      if (this.inHeadExpr) {
        // Check if this `{ ... }` is actually a trailing-block call inside `HeadExpr`
        const afterOffset = this.offsetAfterBalancedBraces(0);
        if (this.isHeadBraceContinuation(afterOffset, true)) {
          throw new TautSyntaxError(
            "HeadExprBraceForbidden",
            "Trailing-block calls are forbidden in unparenthesized `if`/`match`/`for`/`key` heads",
            this.peek().span,
            "Wrap the head expression in `(...)` if a trailing block is intended.",
          );
        }
      } else if (this.inViewChildBlock) {
        trailingBlock = this.parseBlockExpr(true);
        endSpan = trailingBlock.span;
      } else {
        throw new TautSyntaxError(
          "TrailingBlockOutsideView",
          "Trailing-block calls are only allowed inside `view` child blocks",
          this.peek().span,
          "Pass blocks as normal expressions or move `{ ... }` onto a new line if it is a separate block.",
        );
      }
    }

    return {
      kind: "CallExpr",
      callee,
      args,
      trailingBlock,
      span: mergeSpan(callee.span, endSpan),
    };
  }

  private parseInvariantParamList(): IdentNode[] {
    if (this.check("LParen")) {
      const open = this.advance();
      const params: IdentNode[] = [];
      let hasTrailingComma = false;
      while (!this.check("RParen") && !this.isAtEnd()) {
        hasTrailingComma = false;
        params.push(this.expectParamIdent("invariant parameter"));
        if (this.match("Comma")) {
          hasTrailingComma = true;
        } else {
          break;
        }
      }
      const close = this.expect("RParen", "')'");
      this.checkTrailingComma("invariant parameter list", open, close, params, hasTrailingComma);
      return params;
    }
    return [this.expectParamIdent("invariant parameter")];
  }

  private parsePrimaryExpr(): Expr {
    const tok = this.peek();

    switch (tok.kind) {
      case "IntLit":
        this.advance();
        return this.makeIntLit(tok);

      case "DecimalLit":
        this.advance();
        return this.makeDecimalLit(tok);

      case "FloatLit":
        this.advance();
        return {
          kind: "FloatLitExpr",
          raw: tok.text,
          value: Number(tok.text.replaceAll("_", "")),
          span: tok.span,
        };

      case "StringLit":
        this.advance();
        return {
          kind: "StringLitExpr",
          value: tok.stringValue ?? "",
          raw: tok.text,
          span: tok.span,
        };

      case "MultilineStringLit":
        this.advance();
        return {
          kind: "MultilineStringLitExpr",
          value: tok.stringValue ?? "",
          lines: tok.multilineLines ?? [],
          span: tok.span,
        };

      case "KwTrue":
      case "KwFalse":
        this.advance();
        return {
          kind: "BoolLitExpr",
          value: tok.kind === "KwTrue",
          span: tok.span,
        };

      case "KwUnreachable":
        this.advance();
        return {
          kind: "UnreachableExpr",
          span: tok.span,
        };

      case "KwFail": {
        const kw = this.advance();
        const error = this.parseExpr();
        return {
          kind: "FailExpr",
          error,
          span: mergeSpan(kw.span, error.span),
        };
      }

      case "KwIf":
        return this.parseIfExpr();

      case "KwMatch":
        return this.parseMatchExpr();

      case "KwFor":
        return this.parseForExpr();

      case "KwTry":
        return this.parseTryExpr();

      case "KwFn":
        return this.parseLambdaExpr();

      case "LParen":
        return this.parseParenOrTupleExpr();

      case "LBracket":
        return this.parseArrayExpr();

      case "LBrace":
        return this.parseBlockOrRecordExpr();

      case "Ident":
        this.advance();
        return {
          kind: "VarExpr",
          name: tok.text,
          span: tok.span,
        };

      case "UpperIdent":
        return this.parseUpperPathOrStructLit();

      default:
        throw new TautSyntaxError(
          "UnexpectedToken",
          `Expected expression, found ${this.describeToken(tok)}`,
          tok.span,
        );
    }
  }

  private makeIntLit(tok: Token): Expr {
    return {
      kind: "IntLitExpr",
      raw: tok.text,
      digits: tok.text.replaceAll("_", ""),
      span: tok.span,
    };
  }

  private makeDecimalLit(tok: Token): {
    readonly kind: "DecimalLitExpr";
    readonly raw: string;
    readonly intPart: string;
    readonly fracPart: string;
    readonly scale: number;
    readonly span: Span;
  } {
    const withoutD = tok.text.slice(0, -1);
    const dotIdx = withoutD.indexOf(".");
    const intPart = withoutD.slice(0, dotIdx).replaceAll("_", "");
    const fracPart = withoutD.slice(dotIdx + 1).replaceAll("_", "");
    return {
      kind: "DecimalLitExpr",
      raw: tok.text,
      intPart,
      fracPart,
      scale: fracPart.length,
      span: tok.span,
    };
  }

  private parseUpperPathOrStructLit(): Expr {
    const path = this.parseUpperPath();

    // Check for same-line `{ ... }` struct literal or record update
    if (this.check("LBrace") && this.isSameLine(path.span.end.line, this.peek())) {
      if (this.inHeadExpr) {
        if (this.looksLikeStructLitInHead()) {
          throw new TautSyntaxError(
            "HeadExprBraceForbidden",
            `Struct literal \`${path.segments.map((s) => s.name).join(".")} { ... }\` is forbidden in unparenthesized \`if\`/\`match\`/\`for\`/\`key\` heads`,
            mergeSpan(path.span, this.peek().span),
            "Enclose the expression in `(...)` or `[...]`, e.g. `if (x == Foo { a: 1 }) { ... }`.",
          );
        }
        return {
          kind: "PathExpr",
          path,
          span: path.span,
        };
      }

      const { spread, fields, span: braceSpan } = this.parseStructOrRecordBraceBody(
        "struct literal",
      );
      return {
        kind: "StructLitExpr",
        path,
        spread,
        fields,
        span: mergeSpan(path.span, braceSpan),
      };
    }

    return {
      kind: "PathExpr",
      path,
      span: path.span,
    };
  }

  private looksLikeStructLitInHead(): boolean {
    if (!this.check("LBrace")) return false;
    const t1 = this.peek(1);
    // `Foo { ..base }` is unambiguously a struct update
    if (t1.kind === "DotDot") return true;
    // `Foo { field: value }` is unambiguously a struct literal
    if (t1.kind === "Ident" && this.peek(2).kind === "Colon") return true;
    // Empty `Foo {}` followed by same-line `{`/`-`, `key` (in `for`), or infix/postfix operator
    if (t1.kind === "RBrace" && this.isHeadBraceContinuation(2, false)) {
      return true;
    }
    return false;
  }

  private parseStructOrRecordBraceBody(context: string): {
    spread: Expr | null;
    fields: FieldInit[];
    span: Span;
  } {
    const open = this.expect("LBrace", "'{'");
    const savedHead = this.headKind;
    const savedView = this.inViewChildBlock;
    this.headKind = null;
    this.inViewChildBlock = false;

    let spread: Expr | null = null;
    const fields: FieldInit[] = [];
    const trackedItems: { span: Span }[] = [];
    let hasTrailingComma = false;
    let lastExpr: Expr | null = null;
    let close: Token;

    try {
      while (!this.check("RBrace") && !this.isAtEnd()) {
        hasTrailingComma = false;
        lastExpr = null;

        if (this.check("DotDot")) {
          const dd = this.advance();
          if (spread !== null) {
            throw new TautSyntaxError(
              "DuplicateRestSpread",
              "Record update may contain at most one `..base` spread",
              dd.span,
            );
          }
          if (fields.length > 0) {
            throw new TautSyntaxError(
              "InvalidStructUpdate",
              "Record update `..base` must appear first before overridden fields",
              dd.span,
              "Write `Struct { ..base, field: value }`.",
            );
          }
          const baseExpr = this.parseExpr();
          spread = baseExpr;
          lastExpr = baseExpr;
          trackedItems.push({ span: mergeSpan(dd.span, baseExpr.span) });
        } else {
          const fieldName = this.expectIdent("field name");
          this.expect("Colon", "':'");
          const value = this.parseExpr();
          const fieldSpan = mergeSpan(fieldName.span, value.span);
          fields.push({ name: fieldName, value, span: fieldSpan });
          trackedItems.push({ span: fieldSpan });
          lastExpr = value;
        }

        if (this.match("Comma")) {
          hasTrailingComma = true;
        } else {
          break;
        }
      }

      close = this.expect("RBrace", "'}'");
      this.checkTrailingComma(context, open, close, trackedItems, hasTrailingComma, lastExpr);
    } finally {
      this.headKind = savedHead;
      this.inViewChildBlock = savedView;
    }

    return {
      spread,
      fields,
      span: mergeSpan(open.span, close.span),
    };
  }

  private parseParenOrTupleExpr(): Expr {
    const open = this.expect("LParen", "'('");
    const savedHead = this.headKind;
    this.headKind = null;

    const elements: Expr[] = [];
    let hasTrailingComma = false;
    let sawComma = false;
    let close: Token;

    try {
      while (!this.check("RParen") && !this.isAtEnd()) {
        hasTrailingComma = false;
        elements.push(this.parseExpr());
        if (this.match("Comma")) {
          sawComma = true;
          hasTrailingComma = true;
        } else {
          break;
        }
      }
      close = this.expect("RParen", "')'");
      if (sawComma) {
        this.checkTrailingComma(
          "tuple expression",
          open,
          close,
          elements,
          hasTrailingComma,
          elements[elements.length - 1] ?? null,
        );
      }
    } finally {
      this.headKind = savedHead;
    }

    const span = mergeSpan(open.span, close.span);
    if (elements.length === 0) {
      return { kind: "UnitExpr", span };
    }
    if (elements.length === 1 && !sawComma) {
      return { kind: "ParenExpr", inner: elements[0]!, span };
    }
    return { kind: "TupleExpr", elements, span };
  }

  private parseArrayExpr(): Expr {
    const open = this.expect("LBracket", "'['");
    const savedHead = this.headKind;
    this.headKind = null;

    const elements: Expr[] = [];
    let hasTrailingComma = false;
    let close: Token;

    try {
      while (!this.check("RBracket") && !this.isAtEnd()) {
        hasTrailingComma = false;
        elements.push(this.parseExpr());
        if (this.match("Comma")) {
          hasTrailingComma = true;
        } else {
          break;
        }
      }
      close = this.expect("RBracket", "']'");
      this.checkTrailingComma(
        "array literal",
        open,
        close,
        elements,
        hasTrailingComma,
        elements[elements.length - 1] ?? null,
      );
    } finally {
      this.headKind = savedHead;
    }

    return {
      kind: "ArrayExpr",
      elements,
      span: mergeSpan(open.span, close.span),
    };
  }

  private parseBlockOrRecordExpr(): Expr {
    if (
      this.check("DotDot", 1) ||
      (this.check("Ident", 1) && this.check("Colon", 2))
    ) {
      const { spread, fields, span } = this.parseStructOrRecordBraceBody("record literal");
      return {
        kind: "RecordLitExpr",
        spread,
        fields,
        span,
      };
    }
    return this.parseBlockExpr(this.inViewChildBlock);
  }

  private parseBlockExpr(isViewBlock: boolean): BlockExpr {
    const open = this.expect("LBrace", "'{'");
    const savedHead = this.headKind;
    const savedView = this.inViewChildBlock;
    this.headKind = null;
    this.inViewChildBlock = isViewBlock;

    const rawStmts: Stmt[] = [];
    let close: Token;

    try {
      while (!this.check("RBrace") && !this.isAtEnd()) {
        rawStmts.push(this.parseStmt());
      }
      close = this.expect("RBrace", "'}'");
    } finally {
      this.headKind = savedHead;
      this.inViewChildBlock = savedView;
    }

    let tail: Expr | null = null;
    if (!isViewBlock && rawStmts.length > 0) {
      const last = rawStmts[rawStmts.length - 1]!;
      if (last.kind === "ExprStmt") {
        rawStmts.pop();
        tail = last.expr;
      }
    }

    return {
      kind: "BlockExpr",
      stmts: rawStmts,
      tail,
      isViewBlock,
      span: mergeSpan(open.span, close.span),
    };
  }

  private parseStmt(): Stmt {
    // `let <pat> [: <Type>] = <expr>`
    if (this.check("KwLet")) {
      const kw = this.advance();
      const pattern = this.parsePattern();
      let type: TypeExpr | null = null;
      if (this.match("Colon")) {
        type = this.parseType();
      }
      this.expect("Eq", "'='");
      const savedView = this.inViewChildBlock;
      this.inViewChildBlock = false;
      let value: Expr;
      try {
        value = this.parseExpr();
      } finally {
        this.inViewChildBlock = savedView;
      }
      return {
        kind: "LetStmt",
        pattern,
        type,
        value,
        span: mergeSpan(kw.span, value.span),
      };
    }

    // Parse expression in statement position (block-form `if`/`match`/`for` terminates
    // before `(`/`[`/`{`/newline `-`, while still allowing unambiguous continuations like `+`, `?`, `.field`, `|>`).
    const savedStmtStart = this.inStmtStart;
    this.inStmtStart = true;
    let expr: Expr;
    try {
      expr = this.parseExpr();
    } finally {
      this.inStmtStart = savedStmtStart;
    }
    return { kind: "ExprStmt", expr, span: expr.span };
  }

  private parseIfExpr(): IfExpr {
    const kw = this.expect("KwIf", "'if'");
    const condition = this.parseHeadExpr("if");
    const thenBranch = this.parseBlockExpr(this.inViewChildBlock);

    let elseBranch: IfExpr | BlockExpr | null = null;
    if (this.match("KwElse")) {
      if (this.check("KwIf")) {
        elseBranch = this.parseIfExpr();
      } else {
        elseBranch = this.parseBlockExpr(this.inViewChildBlock);
      }
    }

    const endSpan = elseBranch ? elseBranch.span : thenBranch.span;
    return {
      kind: "IfExpr",
      condition,
      thenBranch,
      elseBranch,
      span: mergeSpan(kw.span, endSpan),
    };
  }

  private parseMatchExpr(): MatchExpr {
    const kw = this.expect("KwMatch", "'match'");
    const scrutinee = this.parseHeadExpr("match");
    const { arms, span: bodySpan } = this.parseMatchBody();

    return {
      kind: "MatchExpr",
      scrutinee,
      arms,
      span: mergeSpan(kw.span, bodySpan),
    };
  }

  private parseMatchBody(): { arms: MatchArm[]; span: Span } {
    const open = this.expect("LBrace", "'{'");
    const savedHead = this.headKind;
    this.headKind = null;

    const arms: MatchArm[] = [];
    let hasTrailingComma = false;
    let lastBody: Expr | null = null;
    let close: Token;

    try {
      while (!this.check("RBrace") && !this.isAtEnd()) {
        hasTrailingComma = false;
        const pattern = this.parsePattern();
        this.expect("FatArrow", "'=>'");
        const body = this.parseExpr();
        lastBody = body;
        arms.push({
          pattern,
          body,
          span: mergeSpan(pattern.span, body.span),
        });
        if (this.match("Comma")) {
          hasTrailingComma = true;
        } else {
          break;
        }
      }
      close = this.expect("RBrace", "'}'");
      this.checkTrailingComma("match arm list", open, close, arms, hasTrailingComma, lastBody);
    } finally {
      this.headKind = savedHead;
    }

    return { arms, span: mergeSpan(open.span, close.span) };
  }

  private parseForExpr(): ForExpr {
    const kw = this.expect("KwFor", "'for'");
    const pattern = this.parsePattern();
    this.expect("KwIn", "'in'");
    const iterable = this.parseHeadExpr("for-iter");

    // Contextual `key` ONLY after `for <pat> in <HeadExpr>` (SPEC §2.2.2)
    let key: Expr | null = null;
    if (this.isContextual("key")) {
      this.advance();
      key = this.parseHeadExpr("for-key");
    }

    const body = this.parseBlockExpr(this.inViewChildBlock);

    return {
      kind: "ForExpr",
      pattern,
      iterable,
      key,
      body,
      span: mergeSpan(kw.span, body.span),
    };
  }

  private parseTryExpr(): Expr {
    const kw = this.expect("KwTry", "'try'");
    const body = this.parseExpr();
    this.expect("KwCatch", "'catch'");
    const { arms, span: catchSpan } = this.parseMatchBody();
    return {
      kind: "TryExpr",
      body,
      arms,
      span: mergeSpan(kw.span, catchSpan),
    };
  }

  private parseLambdaExpr(): Expr {
    const kw = this.expect("KwFn", "'fn'");
    const open = this.expect("LParen", "'('");
    const params: LambdaParam[] = [];
    let hasTrailingComma = false;

    while (!this.check("RParen") && !this.isAtEnd()) {
      hasTrailingComma = false;
      const name = this.expectParamIdent("lambda parameter");
      let type: TypeExpr | null = null;
      let endSpan = name.span;
      if (this.match("Colon")) {
        type = this.parseType();
        endSpan = type.span;
      }
      params.push({ name, type, span: mergeSpan(name.span, endSpan) });
      if (this.match("Comma")) {
        hasTrailingComma = true;
      } else {
        break;
      }
    }
    const close = this.expect("RParen", "')'");
    this.checkTrailingComma("lambda parameter list", open, close, params, hasTrailingComma);

    let returnType: TypeExpr | null = null;
    if (this.match("Arrow")) {
      returnType = this.parseType();
    }
    this.expect("FatArrow", "'=>'");
    const body = this.parseExpr();

    return {
      kind: "LambdaExpr",
      params,
      returnType,
      body,
      span: mergeSpan(kw.span, body.span),
    };
  }
  expectEof(): void {
    const tok = this.peek();
    if (tok.kind !== "EOF") {
      throw new TautSyntaxError(
        "UnexpectedToken",
        `Unexpected trailing token '${tok.text}' after expression`,
        tok.span,
      );
    }
  }
}

export function parseModule(source: string, options: ParseOptions = {}): Module {
  const tokens = tokenize(source);
  const parser = new Parser(tokens, {
    trailingCommaMode: options.trailingCommaMode ?? "error",
  });
  return parser.parseModule();
}

export function parseModuleWithLints(source: string): ParseResult {
  const tokens = tokenize(source);
  const parser = new Parser(tokens, {
    trailingCommaMode: "collect",
  });
  const module = parser.parseModule();
  return { module, lints: parser.lints };
}

export function parseExpr(source: string, options: ParseExprOptions = {}): Expr {
  const tokens = tokenize(source);
  const parser = new Parser(tokens, {
    trailingCommaMode: options.trailingCommaMode ?? "error",
    inContract: options.inContract ?? false,
    inViewChildBlock: options.inViewChildBlock ?? false,
  });
  const expr = parser.parseExpr();
  parser.expectEof();
  return expr;
}
