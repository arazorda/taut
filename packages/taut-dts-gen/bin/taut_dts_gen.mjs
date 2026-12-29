#!/usr/bin/env node
/**
 * Taut Tier-2 CLI & Library — `taut-dts-gen` (`bin/taut_dts_gen.mjs`)
 *
 * Zero npm dependencies. Parses Taut `.tt` source files (exported `pub struct`,
 * `pub type` records/sum ADTs/aliases, `pub error`, `pub opaque type`, `pub domain`,
 * `pub fn` / `pub export fn`, and `schema` declarations) and emits strict,
 * zero-`any` TypeScript `.d.ts` definitions matching Taut's exact JS runtime ABI.
 */

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TS_RESERVED = new Set([
  "any", "as", "asserts", "async", "await", "bigint", "boolean", "break",
  "case", "catch", "class", "const", "continue", "debugger", "declare",
  "default", "delete", "do", "else", "enum", "export", "extends", "false",
  "finally", "for", "from", "function", "get", "if", "implements", "import",
  "in", "infer", "instanceof", "interface", "is", "keyof", "let", "module",
  "namespace", "never", "new", "null", "number", "object", "of", "override",
  "package", "private", "protected", "public", "readonly", "require", "return",
  "satisfies", "set", "static", "string", "super", "switch", "symbol", "this",
  "throw", "true", "try", "type", "typeof", "undefined", "unique", "unknown",
  "using", "var", "void", "while", "with", "yield",
]);

const SIMPLE_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

// ===========================================================================
// 1. Lexer (handles `--` line comments, nested `{- ... -}` block comments, strings)
// ===========================================================================

export function tokenizeTaut(src) {
  const tokens = [];
  let i = 0;
  let line = 1;
  const n = src.length;

  while (i < n) {
    const ch = src[i];
    if (ch === "\n") {
      line++;
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      i++;
      continue;
    }
    // Line comment `-- ...`
    if (ch === "-" && src[i + 1] === "-") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    // Block comment `{- ... -}` (supports nesting)
    if (ch === "{" && src[i + 1] === "-") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (src[i] === "\n") line++;
        if (src[i] === "{" && src[i + 1] === "-") {
          depth++;
          i += 2;
        } else if (src[i] === "-" && src[i + 1] === "}") {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      continue;
    }
    // String literal
    if (ch === '"') {
      let s = '"';
      i++;
      while (i < n) {
        const c = src[i++];
        if (c === "\n") line++;
        s += c;
        if (c === "\\" && i < n) {
          s += src[i++];
        } else if (c === '"') {
          break;
        }
      }
      tokens.push({ kind: "str", text: s, line });
      continue;
    }
    // Two-char punctuation
    const two = src.slice(i, i + 2);
    if (
      two === "->" || two === "=>" || two === "==" || two === "!=" ||
      two === "<=" || two === ">=" || two === "&&" || two === "||" ||
      two === "++" || two === ".."
    ) {
      tokens.push({ kind: "punct", text: two, line });
      i += 2;
      continue;
    }
    // Single-char punctuation
    if ("(){}[],.:;|=@?<>+-*/!%".includes(ch)) {
      tokens.push({ kind: "punct", text: ch, line });
      i++;
      continue;
    }
    // Number literal
    if (ch >= "0" && ch <= "9") {
      let j = i;
      while (j < n && ((src[j] >= "0" && src[j] <= "9") || src[j] === "_" || src[j] === ".")) j++;
      tokens.push({ kind: "num", text: src.slice(i, j), line });
      i = j;
      continue;
    }
    // Identifier / keyword
    if ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_") {
      let j = i;
      while (
        j < n &&
        ((src[j] >= "A" && src[j] <= "Z") ||
          (src[j] >= "a" && src[j] <= "z") ||
          (src[j] >= "0" && src[j] <= "9") ||
          src[j] === "_")
      ) {
        j++;
      }
      tokens.push({ kind: "ident", text: src.slice(i, j), line });
      i = j;
      continue;
    }
    i++;
  }
  return tokens;
}

// ===========================================================================
// 2. Recursive-Descent Declaration Parser
// ===========================================================================

const TOP_LEVEL_STARTERS = new Set([
  "module", "level", "realm", "import", "pub", "fn", "struct", "type",
  "error", "opaque", "domain", "cap", "layer", "foreign", "schema",
  "machine", "app", "widget", "auth", "remote", "proof", "spec", "let",
  "const", "test", "law", "@",
]);

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }

  peek(offset = 0) {
    return this.tokens[this.pos + offset] ?? null;
  }

  eof() {
    return this.pos >= this.tokens.length;
  }

  next() {
    return this.tokens[this.pos++] ?? null;
  }

  matchText(text) {
    if (this.peek()?.text === text) {
      this.pos++;
      return true;
    }
    return false;
  }

  expectText(text) {
    const t = this.next();
    if (!t || t.text !== text) {
      throw new Error(`Expected '${text}', got '${t?.text ?? "EOF"}' at line ${t?.line ?? "?"}`);
    }
    return t;
  }

  readQualifiedIdent() {
    const first = this.next();
    if (!first || first.kind !== "ident") return "";
    let out = first.text;
    while (this.peek()?.text === "." && this.peek(1)?.kind === "ident") {
      this.next();
      out += "." + this.next().text;
    }
    return out;
  }

  skipBalanced(open, close) {
    if (!this.matchText(open)) return;
    let depth = 1;
    while (!this.eof() && depth > 0) {
      const t = this.next();
      if (t.text === open) depth++;
      else if (t.text === close) depth--;
    }
  }

  skipAttributes() {
    while (this.peek()?.text === "@") {
      this.next();
      if (this.peek()?.kind === "ident") this.next();
      if (this.peek()?.text === "(") this.skipBalanced("(", ")");
    }
  }

  isTopLevelDeclAt(offset = 0) {
    const t = this.peek(offset);
    if (!t) return true;
    if (t.text === "@") return true;
    if (t.kind !== "ident") return false;
    const prev = this.tokens[this.pos + offset - 1];
    const isLineStart = !prev || prev.line < t.line;
    if (!isLineStart) return false;
    return TOP_LEVEL_STARTERS.has(t.text);
  }

  skipToNextDecl() {
    let paren = 0;
    let brace = 0;
    let bracket = 0;
    while (!this.eof()) {
      if (paren === 0 && brace === 0 && bracket === 0 && this.isTopLevelDeclAt(0)) {
        break;
      }
      const t = this.next();
      if (t.text === "(") paren++;
      else if (t.text === ")") paren = Math.max(0, paren - 1);
      else if (t.text === "{") brace++;
      else if (t.text === "}") brace = Math.max(0, brace - 1);
      else if (t.text === "[") bracket++;
      else if (t.text === "]") bracket = Math.max(0, bracket - 1);
    }
  }

  parseTypeParams() {
    const params = [];
    if (!this.matchText("(")) return params;
    while (!this.eof() && this.peek()?.text !== ")") {
      const t = this.next();
      if (t?.kind === "ident") params.push(t.text);
      this.matchText(",");
    }
    this.matchText(")");
    return params;
  }

  parseTypeExpr() {
    const t = this.peek();
    if (!t) return { kind: "named", name: "Unit", args: [] };

    // Function type: `fn(A, B) -> R [fails E] [uses { ... }]`
    if (t.kind === "ident" && t.text === "fn" && this.peek(1)?.text === "(") {
      this.next();
      this.expectText("(");
      const params = [];
      while (!this.eof() && this.peek()?.text !== ")") {
        // Optional `name:` label in fn type
        if (this.peek()?.kind === "ident" && this.peek(1)?.text === ":") {
          const pname = this.next().text;
          this.next();
          params.push({ name: pname, type: this.parseTypeExpr() });
        } else {
          params.push({ name: "", type: this.parseTypeExpr() });
        }
        this.matchText(",");
      }
      this.matchText(")");
      let ret = { kind: "named", name: "Unit", args: [] };
      if (this.matchText("->")) {
        ret = this.parseTypeExpr();
      }
      let isAsync = false;
      let failsType = null;
      while (this.peek()?.text === "fails" || this.peek()?.text === "uses") {
        if (this.matchText("fails")) {
          if (this.peek()?.text === "{") {
            this.skipBalanced("{", "}");
          } else {
            failsType = this.parseTypeExpr();
          }
        } else if (this.matchText("uses")) {
          if (this.matchText("sync")) {
            if (this.peek()?.kind === "ident") this.next();
          } else if (this.peek()?.text === "{") {
            const caps = this.parseBraceIdents();
            if (caps.includes("Async")) isAsync = true;
          } else if (this.peek()?.kind === "ident") {
            const rowVar = this.next().text;
            if (rowVar === "Async") isAsync = true;
            if (this.matchText("without") && this.peek()?.text === "{") {
              this.skipBalanced("{", "}");
            }
          }
        }
      }
      return { kind: "fn", params, ret, isAsync, failsType };
    }

    // Tuple type `(A, B)` or grouped `(A)` or unit `()`
    if (t.text === "(") {
      this.next();
      if (this.matchText(")")) return { kind: "named", name: "Unit", args: [] };
      const elems = [];
      while (!this.eof() && this.peek()?.text !== ")") {
        elems.push(this.parseTypeExpr());
        this.matchText(",");
      }
      this.matchText(")");
      if (elems.length === 1) return elems[0];
      return { kind: "tuple", elems };
    }

    // Structural record type `{ a: A, b: B }`
    if (t.text === "{") {
      const fields = this.parseRecordFields();
      return { kind: "record", fields };
    }

    // Named / qualified type with optional type args `Foo(A, B)`
    if (t.kind === "ident") {
      const name = this.readQualifiedIdent();
      const args = [];
      if (this.peek()?.text === "(") {
        this.next();
        while (!this.eof() && this.peek()?.text !== ")") {
          if (this.peek()?.kind === "num") {
            args.push({ kind: "num", value: this.next().text });
          } else {
            args.push(this.parseTypeExpr());
          }
          this.matchText(",");
        }
        this.matchText(")");
      }
      return { kind: "named", name, args };
    }

    this.next();
    return { kind: "named", name: "unknown", args: [] };
  }

  parseRecordFields() {
    const fields = [];
    if (!this.matchText("{")) return fields;
    while (!this.eof() && this.peek()?.text !== "}") {
      const nameTok = this.next();
      if (!nameTok) break;
      if (this.matchText(":")) {
        const type = this.parseTypeExpr();
        fields.push({ name: nameTok.text, type });
      }
      this.matchText(",");
    }
    this.matchText("}");
    return fields;
  }

  parseBraceIdents() {
    const out = [];
    if (!this.matchText("{")) return out;
    while (!this.eof() && this.peek()?.text !== "}") {
      const id = this.readQualifiedIdent();
      if (id) out.push(id);
      else this.next();
      this.matchText(",");
    }
    this.matchText("}");
    return out;
  }

  parseVariants() {
    const variants = [];
    while (this.matchText("|")) {
      const vTok = this.next();
      if (!vTok || vTok.kind !== "ident") break;
      if (this.peek()?.text === "(") {
        this.next();
        const tupleTypes = [];
        while (!this.eof() && this.peek()?.text !== ")") {
          tupleTypes.push(this.parseTypeExpr());
          this.matchText(",");
        }
        this.matchText(")");
        variants.push({ name: vTok.text, shape: tupleTypes.length === 1 ? "single" : "multi", tupleTypes });
      } else if (this.peek()?.text === "{") {
        const fields = this.parseRecordFields();
        variants.push({ name: vTok.text, shape: "record", fields });
      } else {
        variants.push({ name: vTok.text, shape: "unit" });
      }
    }
    return variants;
  }

  parseFnDecl(isExport) {
    const nameTok = this.next();
    if (!nameTok || nameTok.kind !== "ident") {
      this.skipToNextDecl();
      return null;
    }
    const name = nameTok.text;
    const params = [];
    if (this.matchText("(")) {
      while (!this.eof() && this.peek()?.text !== ")") {
        let paramName = "";
        if (this.peek()?.text === "_") {
          this.next();
          if (this.peek()?.kind === "ident" && this.peek(1)?.text === ":") {
            paramName = this.next().text;
            this.next();
          } else {
            this.matchText(":");
          }
        } else if (this.peek()?.kind === "ident" && this.peek(1)?.text === ":") {
          paramName = this.next().text;
          this.next();
        }
        const type = this.parseTypeExpr();
        params.push({ name: paramName, type });
        this.matchText(",");
      }
      this.matchText(")");
    }
    let ret = { kind: "named", name: "Unit", args: [] };
    if (this.matchText("->")) {
      ret = this.parseTypeExpr();
    }

    let isAsync = false;
    let failsType = null;

    // Parse clauses before `=`
    while (!this.eof() && this.peek()?.text !== "=" && !this.isTopLevelDeclAt(0)) {
      const kw = this.peek()?.text;
      if (kw === "fails") {
        this.next();
        if (this.peek()?.text === "{") {
          this.skipBalanced("{", "}");
        } else {
          failsType = this.parseTypeExpr();
        }
      } else if (kw === "uses") {
        this.next();
        if (this.matchText("sync")) {
          if (this.peek()?.kind === "ident") this.next();
        } else if (this.peek()?.text === "{") {
          const caps = this.parseBraceIdents();
          if (caps.some((c) => c === "Async" || c.endsWith(".Async"))) isAsync = true;
        } else if (this.peek()?.kind === "ident") {
          const rv = this.next().text;
          if (rv === "Async") isAsync = true;
          if (this.matchText("without") && this.peek()?.text === "{") {
            this.skipBalanced("{", "}");
          }
        }
      } else if (kw === "requires" || kw === "ensures" || kw === "decreases") {
        this.next();
        // Skip contract expression until next clause or `=`
        let p = 0, b = 0, k = 0;
        while (!this.eof()) {
          const cur = this.peek();
          if (
            p === 0 && b === 0 && k === 0 &&
            (cur.text === "=" || cur.text === "requires" || cur.text === "ensures" || cur.text === "decreases" || cur.text === "fails" || cur.text === "uses")
          ) {
            break;
          }
          const t = this.next();
          if (t.text === "(") p++;
          else if (t.text === ")") p = Math.max(0, p - 1);
          else if (t.text === "{") b++;
          else if (t.text === "}") b = Math.max(0, b - 1);
          else if (t.text === "[") k++;
          else if (t.text === "]") k = Math.max(0, k - 1);
        }
      } else {
        this.next();
      }
    }
    this.skipToNextDecl();
    return { kind: "fn", name, isExport, params, ret, isAsync, failsType };
  }

  parseModule() {
    const mod = {
      name: "",
      level: "L1",
      realm: "shared",
      imports: [],
      decls: [],
    };

    while (!this.eof()) {
      this.skipAttributes();
      if (this.eof()) break;
      const t = this.peek();

      if (t.kind === "ident" && t.text === "module") {
        this.next();
        mod.name = this.readQualifiedIdent();
        continue;
      }
      if (t.kind === "ident" && t.text === "level") {
        this.next();
        mod.level = this.next()?.text ?? "L1";
        continue;
      }
      if (t.kind === "ident" && t.text === "realm") {
        this.next();
        mod.realm = this.next()?.text ?? "shared";
        continue;
      }
      if (t.kind === "ident" && t.text === "import") {
        this.next();
        const imp = this.readQualifiedIdent();
        if (imp) mod.imports.push(imp);
        this.skipToNextDecl();
        continue;
      }

      const isPub = t.kind === "ident" && t.text === "pub";
      if (!isPub) {
        // Also recognize top-level `schema Name = ...` declarations
        if (t.kind === "ident" && t.text === "schema") {
          this.next();
          const sname = this.next()?.text ?? "";
          let target = sname;
          if (this.matchText(":") || this.matchText("=")) {
            const first = this.peek();
            if (first?.kind === "ident") target = this.readQualifiedIdent();
          }
          mod.decls.push({ kind: "schema", name: sname, target });
          this.skipToNextDecl();
          continue;
        }
        this.next();
        this.skipToNextDecl();
        continue;
      }

      this.next(); // consume `pub`
      let isExport = false;
      if (this.peek()?.text === "export") {
        isExport = true;
        this.next();
      }

      const kw = this.peek()?.text;
      if (kw === "struct") {
        this.next();
        const name = this.next()?.text ?? "";
        const typeParams = this.parseTypeParams();
        const fields = this.parseRecordFields();
        mod.decls.push({ kind: "struct", name, typeParams, fields });
        this.skipToNextDecl();
      } else if (kw === "type") {
        this.next();
        const name = this.next()?.text ?? "";
        const typeParams = this.parseTypeParams();
        if (this.matchText("=")) {
          if (this.peek()?.text === "|") {
            const variants = this.parseVariants();
            mod.decls.push({ kind: "adt", name, typeParams, variants });
          } else {
            const rhs = this.parseTypeExpr();
            mod.decls.push({ kind: "alias", name, typeParams, rhs });
          }
        }
        this.skipToNextDecl();
      } else if (kw === "error") {
        this.next();
        const name = this.next()?.text ?? "";
        const typeParams = this.parseTypeParams();
        if (this.matchText("=")) {
          const variants = this.parseVariants();
          mod.decls.push({ kind: "error", name, typeParams, variants });
        }
        this.skipToNextDecl();
      } else if (kw === "opaque") {
        this.next();
        this.matchText("type");
        const name = this.next()?.text ?? "";
        const typeParams = this.parseTypeParams();
        let baseType = { kind: "named", name: "unknown", args: [] };
        if (this.matchText("=")) {
          baseType = this.parseTypeExpr();
        }
        mod.decls.push({ kind: "opaque", name, typeParams, baseType });
        this.skipToNextDecl();
      } else if (kw === "domain") {
        this.next();
        const name = this.next()?.text ?? "";
        let baseType = { kind: "named", name: "Int", args: [] };
        if (this.matchText("=")) {
          baseType = this.parseTypeExpr();
        }
        mod.decls.push({ kind: "domain", name, baseType });
        this.skipToNextDecl();
      } else if (kw === "schema") {
        this.next();
        const sname = this.next()?.text ?? "";
        let target = { kind: "named", name: sname, args: [] };
        if (this.matchText("=") || this.matchText(":")) {
          target = this.parseTypeExpr();
        }
        mod.decls.push({ kind: "schema", name: sname, target });
        this.skipToNextDecl();
      } else if (kw === "fn") {
        this.next();
        const fnDecl = this.parseFnDecl(isExport);
        if (fnDecl) mod.decls.push(fnDecl);
      } else if (kw === "let" || kw === "const") {
        this.next();
        const vname = this.next()?.text ?? "";
        if (this.matchText(":")) {
          const ty = this.parseTypeExpr();
          if (ty.kind === "named" && (ty.name === "Schema" || ty.name.endsWith(".Schema")) && ty.args.length === 1) {
            mod.decls.push({ kind: "schema", name: vname, target: ty.args[0] });
          } else {
            mod.decls.push({ kind: "const", name: vname, type: ty });
          }
        }
        this.skipToNextDecl();
      } else {
        this.next();
        this.skipToNextDecl();
      }
    }

    return mod;
  }
}

export function parseTautSource(src) {
  return new Parser(tokenizeTaut(src)).parseModule();
}

// ===========================================================================
// 3. Strict TypeScript `.d.ts` Emitter (`0` `any`, Exact Taut JS Runtime ABI)
// ===========================================================================

function escParam(name, idx) {
  if (!name || name === "_") return `_p${idx}`;
  if (TS_RESERVED.has(name)) return `${name}_`;
  if (!SIMPLE_IDENT_RE.test(name)) return `_p${idx}`;
  return name;
}

function escProp(name) {
  if (SIMPLE_IDENT_RE.test(name) && name !== "__proto__" && name !== "constructor") {
    return name;
  }
  return JSON.stringify(name);
}

function sanitizeExternalName(qname) {
  return qname.replace(/[^A-Za-z0-9_]/g, "_");
}

function collectFreeTypeVars(ty, definedTypes, out) {
  if (!ty) return;
  if (ty.kind === "named") {
    const simple = ty.name;
    if (
      !simple.includes(".") &&
      simple.length > 0 &&
      simple[0] >= "a" &&
      simple[0] <= "z" &&
      !definedTypes.has(simple) &&
      !["unknown", "never", "undefined", "string", "number", "boolean", "bigint"].includes(simple)
    ) {
      out.add(simple);
    }
    for (const a of ty.args ?? []) collectFreeTypeVars(a, definedTypes, out);
  } else if (ty.kind === "tuple") {
    for (const e of ty.elems) collectFreeTypeVars(e, definedTypes, out);
  } else if (ty.kind === "record") {
    for (const f of ty.fields) collectFreeTypeVars(f.type, definedTypes, out);
  } else if (ty.kind === "fn") {
    for (const p of ty.params) collectFreeTypeVars(p.type, definedTypes, out);
    collectFreeTypeVars(ty.ret, definedTypes, out);
    if (ty.failsType) collectFreeTypeVars(ty.failsType, definedTypes, out);
  }
}

export function generateDts(src, options = {}) {
  const intMode = options.intMode === "bigint" ? "bigint" : "number";
  const mod = parseTautSource(src);

  const localTypes = new Set();
  for (const d of mod.decls) {
    if (["struct", "adt", "alias", "error", "opaque", "domain"].includes(d.kind)) {
      localTypes.add(d.name);
    }
  }

  const externalTypes = new Set();
  const usedHelpers = {
    outcome: false,
    option: false,
    boundaryError: false,
    schema: false,
    scope: false,
    task: false,
  };

  function emitType(ty, boundVars, isOutput = true) {
    if (!ty) return "unknown";
    if (ty.kind === "num") return ty.value;
    if (ty.kind === "tuple") {
      if (ty.elems.length === 0) return "readonly []";
      return `readonly [${ty.elems.map((e) => emitType(e, boundVars, isOutput)).join(", ")}]`;
    }
    if (ty.kind === "record") {
      if (ty.fields.length === 0) return "{ readonly [x: string]: never }";
      return `{ ${ty.fields.map((f) => `readonly ${escProp(f.name)}: ${emitType(f.type, boundVars, isOutput)}`).join("; ")} }`;
    }
    if (ty.kind === "fn") {
      const ps = ty.params.map((p, idx) => `${escParam(p.name, idx)}: ${emitType(p.type, boundVars, !isOutput)}`);
      let retTs = emitType(ty.ret, boundVars, isOutput);
      if (ty.failsType) {
        usedHelpers.outcome = true;
        retTs = `TautOutcome<${retTs}, ${emitType(ty.failsType, boundVars, isOutput)}>`;
      }
      if (ty.isAsync) retTs = `Promise<${retTs}>`;
      return `(${ps.join(", ")}) => ${retTs}`;
    }

    const name = ty.name;
    const tail = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
    const args = ty.args ?? [];

    if (boundVars.has(name)) return name;

    // Built-in primitives
    if (name === "Int") return intMode;
    if (name === "BigInt") return "bigint";
    if (name === "Int32" || name === "WrapInt32" || name === "Float64" || name === "FiniteFloat") return "number";
    if (name === "Bool") return "boolean";
    if (name === "Text" || name === "StaticText") return "string";
    if (name === "Unit") return "undefined";
    if (name === "Never") return "never";
    if (name === "Bytes" || name === "Core.Bytes.Bytes") return "Uint8Array";
    if (name === "Decimal53" && args.length === 1) return `string & { readonly __tautDec53: ${args[0].value ?? "number"} }`;
    if (name === "DecimalBig" && args.length === 1) return `string & { readonly __tautDecBig: ${args[0].value ?? "number"} }`;
    if (name === "Secret" && args.length === 1) return isOutput ? '"[REDACTED]"' : emitType(args[0], boundVars, false);

    // Built-in generic containers
    if (name === "Array" && args.length === 1) {
      return `readonly (${emitType(args[0], boundVars, isOutput)})[]`;
    }
    if ((name === "Option" || name === "Core.Option.Option") && args.length === 1) {
      usedHelpers.option = true;
      return `TautOption<${emitType(args[0], boundVars, isOutput)}>`;
    }
    if ((name === "Outcome" || name === "Core.Outcome.Outcome") && args.length === 2) {
      usedHelpers.outcome = true;
      return `TautOutcome<${emitType(args[0], boundVars, isOutput)}, ${emitType(args[1], boundVars, isOutput)}>`;
    }
    if ((name === "Map" || name === "Core.Map.Map") && args.length === 2) {
      return `ReadonlyMap<${emitType(args[0], boundVars, isOutput)}, ${emitType(args[1], boundVars, isOutput)}>`;
    }
    if ((name === "Set" || name === "Core.Set.Set") && args.length === 1) {
      return `ReadonlySet<${emitType(args[0], boundVars, isOutput)}>`;
    }
    if (name === "Schema" && args.length === 1) {
      usedHelpers.schema = true;
      return `TautSchema<${emitType(args[0], boundVars, isOutput)}>`;
    }
    if (name === "Scope") {
      usedHelpers.scope = true;
      return "TautScope";
    }
    if (name === "Task" && args.length === 1) {
      usedHelpers.task = true;
      return `TautTask<${emitType(args[0], boundVars, isOutput)}>`;
    }

    // Local declared types (either unqualified or qualified with current module name)
    if (localTypes.has(name) || (mod.name && name === `${mod.name}.${tail}` && localTypes.has(tail))) {
      const localName = localTypes.has(name) ? name : tail;
      if (args.length === 0) return localName;
      return `${localName}<${args.map((a) => emitType(a, boundVars, isOutput)).join(", ")}>`;
    }

    // External referenced type -> emit clean opaque external alias so `.d.ts` compiles standalone!
    const ext = sanitizeExternalName(name);
    externalTypes.add(ext);
    if (args.length === 0) return ext;
    return `${ext}`;
  }

  function emitVariants(variants, boundVars) {
    return variants
      .map((v) => {
        const tagLit = JSON.stringify(v.name);
        if (v.shape === "unit") {
          return `  | { readonly tag: ${tagLit} }`;
        }
        if (v.shape === "single") {
          return `  | { readonly tag: ${tagLit}; readonly value: ${emitType(v.tupleTypes[0], boundVars, true)} }`;
        }
        if (v.shape === "multi") {
          const ts = v.tupleTypes.map((t) => emitType(t, boundVars, true)).join(", ");
          return `  | { readonly tag: ${tagLit}; readonly values: readonly [${ts}] }`;
        }
        const fs = v.fields
          .map((f) => {
            const fk = f.name === "tag" ? "$tag" : f.name;
            return `readonly ${escProp(fk)}: ${emitType(f.type, boundVars, true)}`;
          })
          .join("; ");
        return fs ? `  | { readonly tag: ${tagLit}; ${fs} }` : `  | { readonly tag: ${tagLit} }`;
      })
      .join("\n");
  }

  const bodyChunks = [];

  for (const d of mod.decls) {
    if (d.kind === "struct") {
      const bound = new Set(d.typeParams);
      const tps = d.typeParams.length > 0 ? `<${d.typeParams.join(", ")}>` : "";
      if (d.fields.length === 0) {
        bodyChunks.push(`export type ${d.name}${tps} = { readonly [x: string]: never };`);
      } else {
        const lines = d.fields.map(
          (f) => `  readonly ${escProp(f.name)}: ${emitType(f.type, bound, true)};`,
        );
        bodyChunks.push(`export interface ${d.name}${tps} {\n${lines.join("\n")}\n}`);
      }
    } else if (d.kind === "adt") {
      const bound = new Set(d.typeParams);
      const tps = d.typeParams.length > 0 ? `<${d.typeParams.join(", ")}>` : "";
      if (d.variants.length === 0) {
        bodyChunks.push(`export type ${d.name}${tps} = never;`);
      } else {
        bodyChunks.push(`export type ${d.name}${tps} =\n${emitVariants(d.variants, bound)};`);
      }
    } else if (d.kind === "error") {
      const bound = new Set(d.typeParams);
      const tps = d.typeParams.length > 0 ? `<${d.typeParams.join(", ")}>` : "";
      if (d.variants.length === 0) {
        bodyChunks.push(`export type ${d.name}${tps} = never;`);
      } else {
        const prefix = mod.name ? `${mod.name}.${d.name}.` : `${d.name}.`;
        const errUnion = d.variants
          .map((v) => {
            const kindLit = JSON.stringify(`${prefix}${v.name}`);
            if (v.shape === "unit") {
              return `  | { readonly kind: ${kindLit}; readonly message: string; readonly details: { readonly [x: string]: never } }`;
            }
            if (v.shape === "single") {
              return `  | { readonly kind: ${kindLit}; readonly message: string; readonly details: { readonly value: ${emitType(v.tupleTypes[0], bound, true)} } }`;
            }
            if (v.shape === "multi") {
              const ts = v.tupleTypes.map((t) => emitType(t, bound, true)).join(", ");
              return `  | { readonly kind: ${kindLit}; readonly message: string; readonly details: { readonly values: readonly [${ts}] } }`;
            }
            const fs = v.fields
              .map((f) => `readonly ${escProp(f.name)}: ${emitType(f.type, bound, true)}`)
              .join("; ");
            return `  | { readonly kind: ${kindLit}; readonly message: string; readonly details: { ${fs} } }`;
          })
          .join("\n");
        bodyChunks.push(`export type ${d.name}${tps} =\n${errUnion};`);
      }
    } else if (d.kind === "alias") {
      const bound = new Set(d.typeParams);
      const tps = d.typeParams.length > 0 ? `<${d.typeParams.join(", ")}>` : "";
      bodyChunks.push(`export type ${d.name}${tps} = ${emitType(d.rhs, bound, true)};`);
    } else if (d.kind === "opaque" || d.kind === "domain") {
      const bound = new Set(d.typeParams ?? []);
      const tps = (d.typeParams ?? []).length > 0 ? `<${d.typeParams.join(", ")}>` : "";
      const brand = JSON.stringify(mod.name ? `${mod.name}.${d.name}` : d.name);
      const baseTs = emitType(d.baseType, bound, true);
      bodyChunks.push(`export type ${d.name}${tps} = ${baseTs} & { readonly __tautBrand: ${brand} };`);
    } else if (d.kind === "schema") {
      usedHelpers.schema = true;
      const targetTs =
        typeof d.target === "string"
          ? localTypes.has(d.target)
            ? d.target
            : sanitizeExternalName(d.target)
          : emitType(d.target, new Set(), true);
      if (typeof d.target === "string" && !localTypes.has(d.target)) {
        externalTypes.add(sanitizeExternalName(d.target));
      }
      bodyChunks.push(`export declare const ${d.name}: TautSchema<${targetTs}>;`);
    } else if (d.kind === "const") {
      bodyChunks.push(`export declare const ${d.name}: ${emitType(d.type, new Set(), true)};`);
    } else if (d.kind === "fn") {
      const freeVars = new Set();
      for (const p of d.params) collectFreeTypeVars(p.type, localTypes, freeVars);
      collectFreeTypeVars(d.ret, localTypes, freeVars);
      if (d.failsType) collectFreeTypeVars(d.failsType, localTypes, freeVars);
      // Exclude `r` region parameter from Scope(r) when it doesn't appear anywhere else
      const usedVars = new Set();
      const collectNonScopeVars = (ty) => {
        if (!ty) return;
        if (ty.kind === "named") {
          if (ty.name === "Scope") return;
          if (freeVars.has(ty.name)) usedVars.add(ty.name);
          for (const a of ty.args ?? []) collectNonScopeVars(a);
        } else if (ty.kind === "tuple") {
          for (const e of ty.elems) collectNonScopeVars(e);
        } else if (ty.kind === "record") {
          for (const f of ty.fields) collectNonScopeVars(f.type);
        } else if (ty.kind === "fn") {
          for (const p of ty.params) collectNonScopeVars(p.type);
          collectNonScopeVars(ty.ret);
          if (ty.failsType) collectNonScopeVars(ty.failsType);
        }
      };
      for (const p of d.params) collectNonScopeVars(p.type);
      collectNonScopeVars(d.ret);
      if (d.failsType) collectNonScopeVars(d.failsType);

      const tpsArr = Array.from(usedVars);
      const tps = tpsArr.length > 0 ? `<${tpsArr.join(", ")}>` : "";
      const ps = d.params.map((p, idx) => `${escParam(p.name, idx)}: ${emitType(p.type, usedVars, false)}`);
      let retTs = emitType(d.ret, usedVars, true);

      if (d.isExport) {
        usedHelpers.outcome = true;
        usedHelpers.boundaryError = true;
        if (d.failsType) {
          const errTs = emitType(d.failsType, usedVars, true);
          retTs = `TautOutcome<${retTs}, ${errTs} | TautBoundaryError>`;
        } else {
          retTs = `TautOutcome<${retTs}, TautBoundaryError>`;
        }
      } else if (d.failsType) {
        usedHelpers.outcome = true;
        const errTs = emitType(d.failsType, usedVars, true);
        retTs = `TautOutcome<${retTs}, ${errTs}>`;
      }

      if (d.isAsync) {
        retTs = `Promise<${retTs}>`;
      }

      const fnIdent = TS_RESERVED.has(d.name) ? `${d.name}_` : d.name;
      if (fnIdent !== d.name) {
        bodyChunks.push(`declare function ${fnIdent}${tps}(${ps.join(", ")}): ${retTs};\nexport { ${fnIdent} as ${d.name} };`);
      } else {
        bodyChunks.push(`export declare function ${d.name}${tps}(${ps.join(", ")}): ${retTs};`);
      }
    }
  }

  const headerLines = [
    `// Generated by taut-dts-gen — DO NOT EDIT`,
    `// Module: ${mod.name || "<anonymous>"} (level ${mod.level}, realm ${mod.realm}, int-mode ${intMode})`,
    "",
  ];

  if (usedHelpers.boundaryError) {
    headerLines.push(
      `export type TautBoundaryErrorKind =`,
      `  | "Taut.Boundary.TypeError"`,
      `  | "Taut.Boundary.Overflow"`,
      `  | "Taut.Boundary.InvariantViolation"`,
      `  | "Taut.Boundary.PreconditionViolation";`,
      ``,
      `export interface TautBoundaryError {`,
      `  readonly kind: TautBoundaryErrorKind | string;`,
      `  readonly message: string;`,
      `  readonly details?: { readonly path: string; readonly expected?: string; readonly redacted?: boolean };`,
      `}`,
      ``,
    );
  }

  if (usedHelpers.schema) usedHelpers.outcome = true;

  if (usedHelpers.outcome) {
    headerLines.push(
      `export type TautOutcome<T, E> =`,
      `  | { readonly ok: true; readonly value: T }`,
      `  | { readonly ok: false; readonly error: E };`,
      ``,
    );
  }

  if (usedHelpers.option) {
    headerLines.push(
      `export type TautOption<T> =`,
      `  | { readonly tag: "None" }`,
      `  | { readonly tag: "Some"; readonly value: T };`,
      ``,
    );
  }

  if (usedHelpers.schema) {
    headerLines.push(
      `export interface TautSchema<T> {`,
      `  readonly _tautSchema: string;`,
      `  readonly _decode?: (raw: unknown) => TautOutcome<T, unknown>;`,
      `  readonly _encode?: (val: T) => unknown;`,
      `  readonly __tautType?: T;`,
      `}`,
      ``,
    );
  }

  if (usedHelpers.scope) {
    headerLines.push(
      `export interface TautScope {`,
      `  readonly aborted: boolean;`,
      `}`,
      ``,
    );
  }

  if (usedHelpers.task) {
    headerLines.push(
      `export interface TautTask<T> {`,
      `  readonly id: number;`,
      `  join(): Promise<T>;`,
      `  cancel(reason?: unknown): void;`,
      `}`,
      ``,
    );
  }

  for (const ext of Array.from(externalTypes).sort()) {
    headerLines.push(`export type ${ext} = unknown;`);
  }
  if (externalTypes.size > 0) headerLines.push("");

  return headerLines.join("\n") + bodyChunks.join("\n\n") + "\n";
}

// ===========================================================================
// 4. CLI Entry Point
// ===========================================================================

function collectTtFiles(targetPath) {
  const st = statSync(targetPath);
  if (st.isFile()) return [targetPath];
  const out = [];
  const walk = (dir) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile() && ent.name.endsWith(".tt")) out.push(p);
    }
  };
  walk(targetPath);
  return out.sort();
}

export function runCli(argv) {
  let inputPath = "";
  let outPath = "";
  let intMode = "number";

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out" || a === "-o") {
      outPath = argv[++i] ?? "";
    } else if (a === "--int-mode") {
      intMode = argv[++i] ?? "number";
    } else if (a.startsWith("--int-mode=")) {
      intMode = a.slice("--int-mode=".length);
    } else if (a === "--help" || a === "-h") {
      process.stdout.write(
        "Usage: taut_dts_gen.mjs <file.tt|dir> [--out <file.d.ts|dir>] [--int-mode number|bigint]\n",
      );
      return 0;
    } else if (!a.startsWith("-") && !inputPath) {
      inputPath = a;
    }
  }

  if (!inputPath) {
    process.stderr.write("taut-dts-gen: missing input .tt file or directory\n");
    return 2;
  }
  if (intMode !== "number" && intMode !== "bigint") {
    process.stderr.write(`taut-dts-gen: invalid --int-mode '${intMode}' (expected 'number' or 'bigint')\n`);
    return 2;
  }

  const absIn = resolve(inputPath);
  const files = collectTtFiles(absIn);
  if (files.length === 0) {
    process.stderr.write(`taut-dts-gen: no .tt files found at ${absIn}\n`);
    return 1;
  }

  if (files.length === 1 && (!outPath || outPath.endsWith(".d.ts"))) {
    const dts = generateDts(readFileSync(files[0], "utf8"), { intMode });
    if (outPath) {
      const absOut = resolve(outPath);
      mkdirSync(dirname(absOut), { recursive: true });
      writeFileSync(absOut, dts, "utf8");
    } else {
      process.stdout.write(dts);
    }
    return 0;
  }

  const absOutDir = resolve(outPath || "dist-dts");
  mkdirSync(absOutDir, { recursive: true });
  for (const f of files) {
    const dts = generateDts(readFileSync(f, "utf8"), { intMode });
    const mod = parseTautSource(readFileSync(f, "utf8"));
    const outName = (mod.name || basename(f, ".tt")) + ".d.ts";
    writeFileSync(join(absOutDir, outName), dts, "utf8");
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
