/**
 * Taut Phase 0A — Lexer with Exact Span Tracking (line/col/offset).
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §2.2, §3.2.
 *
 * Contextual keywords (`realm`, `view`, `remote`, `component`, `key`, `level`, etc.)
 * are intentionally lexed as ordinary `Ident` tokens and disambiguated by the parser.
 */

import { type Position, type Span, TautSyntaxError } from "./ast.ts";

export type KeywordKind =
  | "KwModule"
  | "KwImport"
  | "KwPub"
  | "KwExport"
  | "KwFn"
  | "KwLet"
  | "KwIf"
  | "KwElse"
  | "KwMatch"
  | "KwFor"
  | "KwIn"
  | "KwTry"
  | "KwCatch"
  | "KwFail"
  | "KwStruct"
  | "KwType"
  | "KwError"
  | "KwDomain"
  | "KwOpaque"
  | "KwTrue"
  | "KwFalse"
  | "KwUnreachable"
  | "KwRequires"
  | "KwEnsures"
  | "KwInvariant"
  | "KwDecreases"
  | "KwFails"
  | "KwUses"
  | "KwWhere"
  | "KwForeign"
  | "KwAs";

export type TokenKind =
  | KeywordKind
  | "Ident"
  | "UpperIdent"
  | "Underscore"
  | "IntLit"
  | "DecimalLit"
  | "FloatLit"
  | "StringLit"
  | "MultilineStringLit"
  | "LParen"
  | "RParen"
  | "LBrace"
  | "RBrace"
  | "LBracket"
  | "RBracket"
  | "Comma"
  | "Colon"
  | "Dot"
  | "DotDot"
  | "DotDotEq"
  | "Arrow"
  | "FatArrow"
  | "PipeGt"
  | "PipePipe"
  | "Pipe"
  | "AmpAmp"
  | "EqEq"
  | "Eq"
  | "BangEq"
  | "Bang"
  | "LtEq"
  | "Lt"
  | "GtEq"
  | "Gt"
  | "PlusPlus"
  | "Plus"
  | "Minus"
  | "Star"
  | "Slash"
  | "Percent"
  | "Question"
  | "At"
  | "EOF";

export interface Token {
  readonly kind: TokenKind;
  /** Raw source text for this token (for strings, see `stringValue` / `multilineLines`). */
  readonly text: string;
  readonly span: Span;
  /** Decoded string value for `StringLit` and `MultilineStringLit`. */
  readonly stringValue?: string;
  /** Individual raw lines for `MultilineStringLit`. */
  readonly multilineLines?: readonly string[];
}

const HARD_KEYWORDS: ReadonlyMap<string, KeywordKind> = new Map<string, KeywordKind>([
  ["module", "KwModule"],
  ["import", "KwImport"],
  ["pub", "KwPub"],
  ["export", "KwExport"],
  ["fn", "KwFn"],
  ["let", "KwLet"],
  ["if", "KwIf"],
  ["else", "KwElse"],
  ["match", "KwMatch"],
  ["for", "KwFor"],
  ["in", "KwIn"],
  ["try", "KwTry"],
  ["catch", "KwCatch"],
  ["fail", "KwFail"],
  ["struct", "KwStruct"],
  ["type", "KwType"],
  ["error", "KwError"],
  ["domain", "KwDomain"],
  ["opaque", "KwOpaque"],
  ["true", "KwTrue"],
  ["false", "KwFalse"],
  ["unreachable", "KwUnreachable"],
  ["requires", "KwRequires"],
  ["ensures", "KwEnsures"],
  ["invariant", "KwInvariant"],
  ["decreases", "KwDecreases"],
  ["fails", "KwFails"],
  ["uses", "KwUses"],
  ["where", "KwWhere"],
  ["foreign", "KwForeign"],
  ["as", "KwAs"],
]);

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isHexDigit(ch: string): boolean {
  return (
    (ch >= "0" && ch <= "9") ||
    (ch >= "a" && ch <= "f") ||
    (ch >= "A" && ch <= "F")
  );
}

function isIdentStart(ch: string): boolean {
  return (
    (ch >= "a" && ch <= "z") ||
    (ch >= "A" && ch <= "Z") ||
    ch === "_"
  );
}

function isIdentContinue(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

function isUpperAscii(ch: string): boolean {
  return ch >= "A" && ch <= "Z";
}

class Lexer {
  private readonly src: string;
  private offset = 0;
  private line = 1;
  private col = 1;

  constructor(src: string) {
    this.src = src;
  }

  private pos(): Position {
    return { line: this.line, col: this.col, offset: this.offset };
  }

  private isAtEnd(): boolean {
    return this.offset >= this.src.length;
  }

  private peek(lookahead = 0): string {
    const idx = this.offset + lookahead;
    return idx < this.src.length ? (this.src[idx] ?? "") : "";
  }

  private advance(): string {
    const ch = this.src[this.offset] ?? "";
    this.offset += 1;
    if (ch === "\r") {
      if (this.src[this.offset] === "\n") {
        this.offset += 1;
      }
      this.line += 1;
      this.col = 1;
      return "\n";
    }
    if (ch === "\n") {
      this.line += 1;
      this.col = 1;
      return "\n";
    }
    this.col += 1;
    return ch;
  }

  private skipWhitespaceAndComments(): void {
    while (!this.isAtEnd()) {
      const ch = this.peek();
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        this.advance();
        continue;
      }
      if (ch === "-" && this.peek(1) === "-") {
        while (!this.isAtEnd() && this.peek() !== "\n" && this.peek() !== "\r") {
          this.advance();
        }
        continue;
      }
      break;
    }
  }

  tokenize(): Token[] {
    const tokens: Token[] = [];
    while (true) {
      this.skipWhitespaceAndComments();
      if (this.isAtEnd()) {
        const p = this.pos();
        tokens.push({ kind: "EOF", text: "", span: { start: p, end: p } });
        return tokens;
      }
      tokens.push(this.nextToken());
    }
  }

  private nextToken(): Token {
    const start = this.pos();
    const ch = this.peek();

    // Zig-style `\\` line-prefixed multiline strings
    if (ch === "\\" && this.peek(1) === "\\") {
      return this.lexMultilineString(start);
    }

    // String literals (and explicit rejection of `"""` triple quotes)
    if (ch === '"') {
      return this.lexString(start);
    }

    // Numeric literals (Int, Decimal53/DecimalBig `...d`, Float)
    if (isDigit(ch)) {
      return this.lexNumber(start);
    }

    // Identifiers, UpperIdents, Underscore, and Hard Keywords
    if (isIdentStart(ch)) {
      return this.lexIdentOrKeyword(start);
    }

    // Punctuation and multi-char operators
    return this.lexPunctOrOp(start);
  }

  private lexMultilineString(start: Position): Token {
    const lines: string[] = [];
    let endPos = start;

    while (true) {
      // Consume leading `\\`
      this.advance();
      this.advance();

      const lineStartOffset = this.offset;
      while (!this.isAtEnd() && this.peek() !== "\n" && this.peek() !== "\r") {
        const ch = this.peek();
        const code = ch.charCodeAt(0);
        if (code >= 0xd800 && code <= 0xdbff) {
          const nextCode = this.peek(1).charCodeAt(0);
          if (nextCode >= 0xdc00 && nextCode <= 0xdfff) {
            this.advance();
            this.advance();
            continue;
          }
          const badStart = this.pos();
          this.advance();
          throw new TautSyntaxError(
            "InvalidEscape",
            "Unpaired high UTF-16 surrogate in multiline string literal",
            { start: badStart, end: this.pos() },
          );
        }
        if (code >= 0xdc00 && code <= 0xdfff) {
          const badStart = this.pos();
          this.advance();
          throw new TautSyntaxError(
            "InvalidEscape",
            "Unpaired low UTF-16 surrogate in multiline string literal",
            { start: badStart, end: this.pos() },
          );
        }
        this.advance();
      }
      const lineContent = this.src.slice(lineStartOffset, this.offset);
      lines.push(lineContent);
      endPos = this.pos();

      // Check if another `\\` line immediately follows on the very next line
      // (only horizontal whitespace allowed before the next `\\`; a blank line terminates).
      if (this.isAtEnd()) break;

      const savedOffset = this.offset;
      const savedLine = this.line;
      const savedCol = this.col;

      // Consume exactly one newline
      if (this.peek() === "\r" || this.peek() === "\n") {
        this.advance();
      } else {
        break;
      }

      // Skip horizontal whitespace only
      while (!this.isAtEnd() && (this.peek() === " " || this.peek() === "\t")) {
        this.advance();
      }

      if (this.peek() === "\\" && this.peek(1) === "\\") {
        continue;
      }

      // Not followed by another `\\` line: rewind to end of previous `\\` line
      this.offset = savedOffset;
      this.line = savedLine;
      this.col = savedCol;
      break;
    }

    const raw = this.src.slice(start.offset, endPos.offset);
    return {
      kind: "MultilineStringLit",
      text: raw,
      stringValue: lines.join("\n"),
      multilineLines: lines,
      span: { start, end: endPos },
    };
  }

  private lexString(start: Position): Token {
    // Reject `"""` triple-quoted strings explicitly (SPEC §2.2.2)
    if (this.peek() === '"' && this.peek(1) === '"' && this.peek(2) === '"') {
      this.advance();
      this.advance();
      this.advance();
      throw new TautSyntaxError(
        "TripleQuotedStringForbidden",
        'Triple-quoted strings (`"""..."""`) are forbidden in Taut',
        { start, end: this.pos() },
        "Use Zig-style `\\\\` line-prefixed multiline strings instead.",
      );
    }

    // Opening quote
    this.advance();
    let value = "";

    while (!this.isAtEnd()) {
      const ch = this.peek();
      if (ch === '"') {
        this.advance();
        const end = this.pos();
        return {
          kind: "StringLit",
          text: this.src.slice(start.offset, end.offset),
          stringValue: value,
          span: { start, end },
        };
      }
      if (ch === "\n" || ch === "\r") {
        throw new TautSyntaxError(
          "UnterminatedString",
          "Unterminated single-line string literal (newlines are not allowed inside `\"...\"`)",
          { start, end: this.pos() },
          "Use Zig-style `\\\\` line-prefixed multiline strings for multiline text.",
        );
      }
      if (ch === "\\") {
        const escStart = this.pos();
        this.advance();
        if (this.isAtEnd()) {
          throw new TautSyntaxError(
            "UnterminatedString",
            "Unterminated escape sequence in string literal",
            { start: escStart, end: this.pos() },
          );
        }
        const esc = this.advance();
        switch (esc) {
          case '"':
            value += '"';
            break;
          case "\\":
            value += "\\";
            break;
          case "n":
            value += "\n";
            break;
          case "r":
            value += "\r";
            break;
          case "t":
            value += "\t";
            break;
          case "0":
            value += "\0";
            break;
          case "u": {
            if (this.peek() !== "{") {
              throw new TautSyntaxError(
                "InvalidEscape",
                "Expected `{` after `\\u` in Unicode escape",
                { start: escStart, end: this.pos() },
              );
            }
            this.advance(); // '{'
            let hex = "";
            while (!this.isAtEnd() && this.peek() !== "}") {
              const h = this.peek();
              if (!isHexDigit(h)) {
                throw new TautSyntaxError(
                  "InvalidEscape",
                  `Invalid hex digit '${h}' in Unicode escape`,
                  { start: escStart, end: this.pos() },
                );
              }
              hex += this.advance();
            }
            if (this.peek() !== "}") {
              throw new TautSyntaxError(
                "InvalidEscape",
                "Unterminated `\\u{...}` Unicode escape",
                { start: escStart, end: this.pos() },
              );
            }
            this.advance(); // '}'
            if (hex.length === 0 || hex.length > 6) {
              throw new TautSyntaxError(
                "InvalidEscape",
                `Unicode escape \\u{${hex}} must have 1 to 6 hex digits`,
                { start: escStart, end: this.pos() },
              );
            }
            const cp = Number.parseInt(hex, 16);
            if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
              throw new TautSyntaxError(
                "InvalidEscape",
                `Unicode escape \\u{${hex}} is not a valid Unicode scalar value (surrogates are forbidden in Text)`,
                { start: escStart, end: this.pos() },
              );
            }
            value += String.fromCodePoint(cp);
            break;
          }
          default:
            throw new TautSyntaxError(
              "InvalidEscape",
              `Unknown string escape sequence '\\${esc}'`,
              { start: escStart, end: this.pos() },
            );
        }
        continue;
      }

      // Reject raw lone UTF-16 surrogates in Text literals (SPEC §3.3) with non-empty [start, end) span
      const code = ch.charCodeAt(0);
      if (code >= 0xd800 && code <= 0xdbff) {
        const nextCode = this.peek(1).charCodeAt(0);
        if (nextCode >= 0xdc00 && nextCode <= 0xdfff) {
          value += this.advance();
          value += this.advance();
          continue;
        }
        const badStart = this.pos();
        this.advance();
        throw new TautSyntaxError(
          "InvalidEscape",
          "Unpaired high UTF-16 surrogate in string literal",
          { start: badStart, end: this.pos() },
        );
      }
      if (code >= 0xdc00 && code <= 0xdfff) {
        const badStart = this.pos();
        this.advance();
        throw new TautSyntaxError(
          "InvalidEscape",
          "Unpaired low UTF-16 surrogate in string literal",
          { start: badStart, end: this.pos() },
        );
      }

      value += this.advance();
    }

    throw new TautSyntaxError(
      "UnterminatedString",
      "Unterminated string literal at end of file",
      { start, end: this.pos() },
    );
  }

  private consumeDigits(start: Position): string {
    let raw = "";
    let prevUnderscore = false;
    while (!this.isAtEnd()) {
      const ch = this.peek();
      if (isDigit(ch)) {
        raw += this.advance();
        prevUnderscore = false;
      } else if (ch === "_") {
        if (prevUnderscore) {
          throw new TautSyntaxError(
            "InvalidNumberLiteral",
            "Consecutive underscores are not allowed in numeric literals",
            { start, end: this.pos() },
          );
        }
        raw += this.advance();
        prevUnderscore = true;
      } else {
        break;
      }
    }
    if (prevUnderscore) {
      throw new TautSyntaxError(
        "InvalidNumberLiteral",
        "Trailing underscore is not allowed in numeric literals",
        { start, end: this.pos() },
      );
    }
    return raw;
  }

  private lexNumber(start: Position): Token {
    const intPart = this.consumeDigits(start);

    // Check for fractional part: `.` followed by a digit (NEVER consume `..` or `..=`!)
    if (this.peek() === "." && isDigit(this.peek(1))) {
      this.advance(); // '.'
      const fracPart = this.consumeDigits(start);

      if (this.peek() === "d") {
        this.advance(); // 'd'
        if (isIdentContinue(this.peek())) {
          throw new TautSyntaxError(
            "InvalidNumberLiteral",
            "Unexpected identifier characters after decimal literal suffix `d`",
            { start, end: this.pos() },
          );
        }
        const end = this.pos();
        return {
          kind: "DecimalLit",
          text: `${intPart}.${fracPart}d`,
          span: { start, end },
        };
      }

      // Optional exponent for Float64 literal
      if (this.peek() === "e" || this.peek() === "E") {
        this.advance();
        if (this.peek() === "+" || this.peek() === "-") {
          this.advance();
        }
        if (!isDigit(this.peek())) {
          throw new TautSyntaxError(
            "InvalidNumberLiteral",
            "Expected exponent digits in floating-point literal",
            { start, end: this.pos() },
          );
        }
        this.consumeDigits(start);
      }

      if (isIdentContinue(this.peek())) {
        throw new TautSyntaxError(
          "InvalidNumberLiteral",
          "Invalid suffix on floating-point literal",
          { start, end: this.pos() },
        );
      }

      const end = this.pos();
      return {
        kind: "FloatLit",
        text: this.src.slice(start.offset, end.offset),
        span: { start, end },
      };
    }

    // Reject integer literal immediately followed by `d` (missing fractional scale digits) or junk suffix
    if (isIdentStart(this.peek())) {
      const badStart = this.pos();
      while (isIdentContinue(this.peek())) {
        this.advance();
      }
      const suffix = this.src.slice(badStart.offset, this.pos().offset);
      const hint =
        suffix === "d"
          ? "Decimal literals require explicit fractional scale digits (e.g., `0.00d`)."
          : null;
      throw new TautSyntaxError(
        "InvalidNumberLiteral",
        `Invalid numeric literal suffix '${suffix}'`,
        { start, end: this.pos() },
        hint,
      );
    }

    const end = this.pos();
    return {
      kind: "IntLit",
      text: intPart,
      span: { start, end },
    };
  }

  private lexIdentOrKeyword(start: Position): Token {
    while (!this.isAtEnd() && isIdentContinue(this.peek())) {
      this.advance();
    }
    const end = this.pos();
    const text = this.src.slice(start.offset, end.offset);

    if (text === "_") {
      return { kind: "Underscore", text, span: { start, end } };
    }

    const kw = HARD_KEYWORDS.get(text);
    if (kw !== undefined) {
      return { kind: kw, text, span: { start, end } };
    }

    if (isUpperAscii(text[0] ?? "")) {
      return { kind: "UpperIdent", text, span: { start, end } };
    }

    return { kind: "Ident", text, span: { start, end } };
  }

  private lexPunctOrOp(start: Position): Token {
    const ch = this.advance();
    const next = this.peek();

    const make = (kind: TokenKind): Token => {
      const end = this.pos();
      return { kind, text: this.src.slice(start.offset, end.offset), span: { start, end } };
    };

    switch (ch) {
      case "(":
        return make("LParen");
      case ")":
        return make("RParen");
      case "{":
        return make("LBrace");
      case "}":
        return make("RBrace");
      case "[":
        return make("LBracket");
      case "]":
        return make("RBracket");
      case ",":
        return make("Comma");
      case ":":
        return make("Colon");
      case "*":
        return make("Star");
      case "/":
        return make("Slash");
      case "%":
        return make("Percent");
      case "?":
        return make("Question");
      case "@":
        return make("At");
      case ".":
        if (next === ".") {
          this.advance();
          if (this.peek() === "=") {
            this.advance();
            return make("DotDotEq");
          }
          return make("DotDot");
        }
        return make("Dot");
      case "-":
        if (next === ">") {
          this.advance();
          return make("Arrow");
        }
        return make("Minus");
      case "=":
        if (next === "=") {
          this.advance();
          return make("EqEq");
        }
        if (next === ">") {
          this.advance();
          return make("FatArrow");
        }
        return make("Eq");
      case "!":
        if (next === "=") {
          this.advance();
          return make("BangEq");
        }
        return make("Bang");
      case "<":
        if (next === "=") {
          this.advance();
          return make("LtEq");
        }
        return make("Lt");
      case ">":
        if (next === "=") {
          this.advance();
          return make("GtEq");
        }
        return make("Gt");
      case "+":
        if (next === "+") {
          this.advance();
          return make("PlusPlus");
        }
        return make("Plus");
      case "|":
        if (next === ">") {
          this.advance();
          return make("PipeGt");
        }
        if (next === "|") {
          this.advance();
          return make("PipePipe");
        }
        return make("Pipe");
      case "&":
        if (next === "&") {
          this.advance();
          return make("AmpAmp");
        }
        throw new TautSyntaxError(
          "UnexpectedChar",
          "Unexpected `&` (did you mean `&&`?)",
          { start, end: this.pos() },
        );
      default:
        throw new TautSyntaxError(
          "UnexpectedChar",
          `Unexpected character '${ch}'`,
          { start, end: this.pos() },
        );
    }
  }
}

export function tokenize(source: string): Token[] {
  return new Lexer(source).tokenize();
}
