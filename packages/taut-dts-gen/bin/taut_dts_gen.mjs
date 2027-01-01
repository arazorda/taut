#!/usr/bin/env node
// Taut Tier-2 CLI & Library — `taut-dts-gen` (`bin/taut_dts_gen.mjs`).
// Zero npm dependencies. Parses Taut `.tt` declarations and emits strict, zero-`any` `.d.ts` definitions.

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TS_RESERVED = new Set([
  "any", "as", "asserts", "async", "await", "bigint", "boolean", "break", "case", "catch", "class",
  "const", "continue", "debugger", "declare", "default", "delete", "do", "else", "enum", "export",
  "extends", "false", "finally", "for", "from", "function", "get", "if", "implements", "import",
  "in", "infer", "instanceof", "interface", "is", "keyof", "let", "module", "namespace", "never",
  "new", "null", "number", "object", "of", "override", "package", "private", "protected", "public",
  "readonly", "require", "return", "satisfies", "set", "static", "string", "super", "switch",
  "symbol", "this", "throw", "true", "try", "type", "typeof", "undefined", "unique", "unknown",
  "using", "var", "void", "while", "with", "yield",
]);

const SIMPLE_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const TWO_CHAR_PUNCT = new Set(["->", "=>", "==", "!=", "<=", ">=", "&&", "||", "++", ".."]);
const TOP_LEVEL_STARTERS = new Set([
  "module", "level", "realm", "import", "pub", "fn", "struct", "type", "error", "opaque", "domain",
  "cap", "layer", "foreign", "schema", "machine", "app", "widget", "auth", "remote", "proof",
  "spec", "let", "const", "test", "law", "@",
]);

export function tokenizeTaut(src) {
  const tokens = [];
  let i = 0;
  let line = 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\n") { line++; i++; continue; }
    if (ch === " " || ch === "\t" || ch === "\r") { i++; continue; }
    if (ch === "-" && src[i + 1] === "-") {
      i += 2;
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "{" && src[i + 1] === "-") {
      let depth = 1;
      i += 2;
      while (i < src.length && depth > 0) {
        if (src[i] === "\n") line++;
        if (src[i] === "{" && src[i + 1] === "-") { depth++; i += 2; }
        else if (src[i] === "-" && src[i + 1] === "}") { depth--; i += 2; }
        else i++;
      }
      continue;
    }
    if (ch === '"') {
      let s = '"';
      i++;
      while (i < src.length) {
        const c = src[i++];
        if (c === "\n") line++;
        s += c;
        if (c === "\\" && i < src.length) s += src[i++];
        else if (c === '"') break;
      }
      tokens.push({ kind: "str", text: s, line });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (TWO_CHAR_PUNCT.has(two)) { tokens.push({ kind: "punct", text: two, line }); i += 2; continue; }
    if ("(){}[],.:;|=@?<>+-*/!%".includes(ch)) { tokens.push({ kind: "punct", text: ch, line }); i++; continue; }
    if (ch >= "0" && ch <= "9") {
      let j = i;
      while (j < src.length && ((src[j] >= "0" && src[j] <= "9") || src[j] === "_" || src[j] === ".")) j++;
      tokens.push({ kind: "num", text: src.slice(i, j), line });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      tokens.push({ kind: "ident", text: src.slice(i, j), line });
      i = j;
      continue;
    }
    i++;
  }
  return tokens;
}

class Parser {
  constructor(tokens) {
    this.tokens = tokens;
    this.pos = 0;
  }
  peek(o = 0) { return this.tokens[this.pos + o] ?? null; }
  eof() { return this.pos >= this.tokens.length; }
  next() { return this.tokens[this.pos++] ?? null; }
  match(text) { if (this.peek()?.text === text) { this.pos++; return true; } return false; }
  expect(text) {
    const t = this.next();
    if (!t || t.text !== text) throw new Error(`Expected '${text}', got '${t?.text ?? "EOF"}' at line ${t?.line ?? "?"}`);
    return t;
  }
  readQualifiedIdent() {
    const first = this.next();
    if (first?.kind !== "ident") return "";
    let out = first.text;
    while (this.peek()?.text === "." && this.peek(1)?.kind === "ident") { this.next(); out += "." + this.next().text; }
    return out;
  }
  skipBalanced(open, close) {
    if (!this.match(open)) return;
    for (let depth = 1; !this.eof() && depth > 0;) {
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
  isTopLevelDeclAt(o = 0) {
    const t = this.peek(o);
    if (!t || t.text === "@") return true;
    if (t.kind !== "ident") return false;
    const prev = this.tokens[this.pos + o - 1];
    return (!prev || prev.line < t.line) && TOP_LEVEL_STARTERS.has(t.text);
  }
  skipUntil(stopFn) {
    let p = 0, b = 0, k = 0;
    while (!this.eof()) {
      if (p === 0 && b === 0 && k === 0 && stopFn(this.peek())) break;
      const t = this.next();
      if (t.text === "(") p++; else if (t.text === ")") p = Math.max(0, p - 1);
      else if (t.text === "{") b++; else if (t.text === "}") b = Math.max(0, b - 1);
      else if (t.text === "[") k++; else if (t.text === "]") k = Math.max(0, k - 1);
    }
  }
  skipToNextDecl() { this.skipUntil(() => this.isTopLevelDeclAt(0)); }

  parseTypeParams() {
    const params = [];
    if (!this.match("(")) return params;
    while (!this.eof() && this.peek()?.text !== ")") {
      const t = this.next();
      if (t?.kind === "ident") params.push(t.text);
      this.match(",");
    }
    this.match(")");
    return params;
  }

  parseEffectClauses(allowContracts) {
    let isAsync = false;
    let failsType = null;
    const stopSet = new Set(["=", "requires", "ensures", "decreases", "fails", "uses"]);
    while (!this.eof()) {
      const kw = this.peek()?.text;
      if (kw === "fails") {
        this.next();
        if (this.peek()?.text === "{") this.skipBalanced("{", "}");
        else failsType = this.parseTypeExpr();
      } else if (kw === "uses") {
        this.next();
        if (this.match("sync")) { if (this.peek()?.kind === "ident") this.next(); }
        else if (this.peek()?.text === "{") {
          if (this.parseBraceIdents().some((c) => c === "Async" || c.endsWith(".Async"))) isAsync = true;
        } else if (this.peek()?.kind === "ident") {
          if (this.next().text === "Async") isAsync = true;
          if (this.match("without") && this.peek()?.text === "{") this.skipBalanced("{", "}");
        }
      } else if (allowContracts && (kw === "requires" || kw === "ensures" || kw === "decreases")) {
        this.next();
        this.skipUntil((cur) => stopSet.has(cur.text));
      } else if (allowContracts && kw !== "=" && !this.isTopLevelDeclAt(0)) {
        this.next();
      } else break;
    }
    return { isAsync, failsType };
  }

  parseTypeExpr() {
    const t = this.peek();
    if (!t) return { kind: "named", name: "Unit", args: [] };

    if (t.kind === "ident" && t.text === "fn" && this.peek(1)?.text === "(") {
      this.next();
      this.expect("(");
      const params = [];
      while (!this.eof() && this.peek()?.text !== ")") {
        const name = this.peek()?.kind === "ident" && this.peek(1)?.text === ":" ? (this.next().text, this.next(), this.tokens[this.pos - 2].text) : "";
        params.push({ name, type: this.parseTypeExpr() });
        this.match(",");
      }
      this.match(")");
      const ret = this.match("->") ? this.parseTypeExpr() : { kind: "named", name: "Unit", args: [] };
      const { isAsync, failsType } = this.parseEffectClauses(false);
      return { kind: "fn", params, ret, isAsync, failsType };
    }

    if (t.text === "(") {
      this.next();
      if (this.match(")")) return { kind: "named", name: "Unit", args: [] };
      const elems = [];
      while (!this.eof() && this.peek()?.text !== ")") { elems.push(this.parseTypeExpr()); this.match(","); }
      this.match(")");
      return elems.length === 1 ? elems[0] : { kind: "tuple", elems };
    }

    if (t.text === "{") return { kind: "record", fields: this.parseRecordFields() };

    if (t.kind === "ident") {
      const name = this.readQualifiedIdent();
      const args = [];
      if (this.match("(")) {
        while (!this.eof() && this.peek()?.text !== ")") {
          args.push(this.peek()?.kind === "num" ? { kind: "num", value: this.next().text } : this.parseTypeExpr());
          this.match(",");
        }
        this.match(")");
      }
      return { kind: "named", name, args };
    }

    this.next();
    return { kind: "named", name: "unknown", args: [] };
  }

  parseRecordFields() {
    const fields = [];
    if (!this.match("{")) return fields;
    while (!this.eof() && this.peek()?.text !== "}") {
      const nameTok = this.next();
      if (!nameTok) break;
      if (this.match(":")) fields.push({ name: nameTok.text, type: this.parseTypeExpr() });
      this.match(",");
    }
    this.match("}");
    return fields;
  }

  parseBraceIdents() {
    const out = [];
    if (!this.match("{")) return out;
    while (!this.eof() && this.peek()?.text !== "}") {
      const id = this.readQualifiedIdent();
      if (id) out.push(id); else this.next();
      this.match(",");
    }
    this.match("}");
    return out;
  }

  parseVariants() {
    const variants = [];
    while (this.match("|")) {
      const vTok = this.next();
      if (vTok?.kind !== "ident") break;
      if (this.match("(")) {
        const tupleTypes = [];
        while (!this.eof() && this.peek()?.text !== ")") { tupleTypes.push(this.parseTypeExpr()); this.match(","); }
        this.match(")");
        variants.push({ name: vTok.text, shape: tupleTypes.length === 1 ? "single" : "multi", tupleTypes });
      } else if (this.peek()?.text === "{") {
        variants.push({ name: vTok.text, shape: "record", fields: this.parseRecordFields() });
      } else {
        variants.push({ name: vTok.text, shape: "unit" });
      }
    }
    return variants;
  }

  parseFnDecl(isExport) {
    const nameTok = this.next();
    if (nameTok?.kind !== "ident") { this.skipToNextDecl(); return null; }
    const params = [];
    if (this.match("(")) {
      while (!this.eof() && this.peek()?.text !== ")") {
        let paramName = "";
        if (this.match("_")) {
          if (this.peek()?.kind === "ident" && this.peek(1)?.text === ":") { paramName = this.next().text; this.next(); }
          else this.match(":");
        } else if (this.peek()?.kind === "ident" && this.peek(1)?.text === ":") {
          paramName = this.next().text;
          this.next();
        }
        params.push({ name: paramName, type: this.parseTypeExpr() });
        this.match(",");
      }
      this.match(")");
    }
    const ret = this.match("->") ? this.parseTypeExpr() : { kind: "named", name: "Unit", args: [] };
    const { isAsync, failsType } = this.parseEffectClauses(true);
    this.skipToNextDecl();
    return { kind: "fn", name: nameTok.text, isExport, params, ret, isAsync, failsType };
  }

  parseModule() {
    const mod = { name: "", realm: "shared", imports: [], decls: [] };
    while (!this.eof()) {
      this.skipAttributes();
      if (this.eof()) break;
      const t = this.peek();

      if (t.kind === "ident" && t.text === "module") { this.next(); mod.name = this.readQualifiedIdent(); continue; }
      if (t.kind === "ident" && t.text === "realm") { this.next(); mod.realm = this.next()?.text ?? "shared"; continue; }
      if (t.kind === "ident" && t.text === "import") {
        this.next();
        const imp = this.readQualifiedIdent();
        if (imp) mod.imports.push(imp);
        this.skipToNextDecl();
        continue;
      }

      if (t.kind !== "ident" || t.text !== "pub") {
        if (t.kind === "ident" && t.text === "schema") {
          this.next();
          const name = this.next()?.text ?? "";
          let target = name;
          if ((this.match(":") || this.match("=")) && this.peek()?.kind === "ident") target = this.readQualifiedIdent();
          mod.decls.push({ kind: "schema", name, target });
        } else this.next();
        this.skipToNextDecl();
        continue;
      }

      this.next(); // `pub`
      const isExport = this.match("export");
      const kw = this.peek()?.text;

      if (kw === "struct") {
        this.next();
        mod.decls.push({ kind: "struct", name: this.next()?.text ?? "", typeParams: this.parseTypeParams(), fields: this.parseRecordFields() });
      } else if (kw === "type") {
        this.next();
        const name = this.next()?.text ?? "";
        const typeParams = this.parseTypeParams();
        if (this.match("=")) {
          mod.decls.push(this.peek()?.text === "|"
            ? { kind: "adt", name, typeParams, variants: this.parseVariants() }
            : { kind: "alias", name, typeParams, rhs: this.parseTypeExpr() });
        }
      } else if (kw === "error") {
        this.next();
        const name = this.next()?.text ?? "";
        const typeParams = this.parseTypeParams();
        if (this.match("=")) mod.decls.push({ kind: "error", name, typeParams, variants: this.parseVariants() });
      } else if (kw === "opaque") {
        this.next();
        this.match("type");
        const name = this.next()?.text ?? "";
        const typeParams = this.parseTypeParams();
        const baseType = this.match("=") ? this.parseTypeExpr() : { kind: "named", name: "unknown", args: [] };
        mod.decls.push({ kind: "opaque", name, typeParams, baseType });
      } else if (kw === "domain") {
        this.next();
        const name = this.next()?.text ?? "";
        const baseType = this.match("=") ? this.parseTypeExpr() : { kind: "named", name: "Int", args: [] };
        mod.decls.push({ kind: "domain", name, baseType });
      } else if (kw === "schema") {
        this.next();
        const name = this.next()?.text ?? "";
        const target = this.match("=") || this.match(":") ? this.parseTypeExpr() : { kind: "named", name, args: [] };
        mod.decls.push({ kind: "schema", name, target });
      } else if (kw === "fn") {
        this.next();
        const fnDecl = this.parseFnDecl(isExport);
        if (fnDecl) mod.decls.push(fnDecl);
        continue;
      } else if (kw === "let" || kw === "const") {
        this.next();
        const name = this.next()?.text ?? "";
        if (this.match(":")) {
          const ty = this.parseTypeExpr();
          if (ty.kind === "named" && (ty.name === "Schema" || ty.name.endsWith(".Schema")) && ty.args.length === 1) {
            mod.decls.push({ kind: "schema", name, target: ty.args[0] });
          } else {
            mod.decls.push({ kind: "const", name, type: ty });
          }
        }
      } else {
        this.next();
      }
      this.skipToNextDecl();
    }
    return mod;
  }
}

export const parseTautSource = (src) => new Parser(tokenizeTaut(src)).parseModule();

const escParam = (name, idx) => (!name || name === "_" || !SIMPLE_IDENT_RE.test(name) ? `_p${idx}` : TS_RESERVED.has(name) ? `${name}_` : name);
const escProp = (name) => (SIMPLE_IDENT_RE.test(name) && name !== "__proto__" && name !== "constructor" ? name : JSON.stringify(name));
const sanitizeExternalName = (qname) => qname.replace(/[^A-Za-z0-9_]/g, "_");
const TS_PRIM_LOWER = new Set(["unknown", "never", "undefined", "string", "number", "boolean", "bigint"]);

function collectFreeTypeVars(ty, definedTypes, out) {
  if (!ty) return;
  if (ty.kind === "named") {
    if (ty.name === "Scope") return; // Exclude region param `r` of Scope(r) unless used elsewhere
    if (!ty.name.includes(".") && ty.name[0] >= "a" && ty.name[0] <= "z" && !definedTypes.has(ty.name) && !TS_PRIM_LOWER.has(ty.name)) {
      out.add(ty.name);
    }
    for (const a of ty.args ?? []) collectFreeTypeVars(a, definedTypes, out);
  } else if (ty.kind === "tuple") {
    for (const e of ty.elems) collectFreeTypeVars(e, definedTypes, out);
  } else if (ty.kind === "record") {
    for (const f of ty.fields) collectFreeTypeVars(f.type, definedTypes, out);
  } else if (ty.kind === "fn") {
    for (const p of ty.params) collectFreeTypeVars(p.type, definedTypes, out);
    collectFreeTypeVars(ty.ret, definedTypes, out);
    collectFreeTypeVars(ty.failsType, definedTypes, out);
  }
}

export function generateDts(src, options = {}) {
  const intMode = options.intMode === "bigint" ? "bigint" : "number";
  const mod = parseTautSource(src);
  const localTypes = new Set(mod.decls.filter((d) => ["struct", "adt", "alias", "error", "opaque", "domain"].includes(d.kind)).map((d) => d.name));
  const externalTypes = new Set();
  const used = { outcome: false, option: false, boundaryError: false, schema: false, scope: false, task: false };

  const BUILTIN_PRIMS = {
    Int: intMode, BigInt: "bigint", Int32: "number", WrapInt32: "number", Float64: "number",
    FiniteFloat: "number", Bool: "boolean", Text: "string", StaticText: "string", Unit: "undefined",
    Never: "never", Bytes: "Uint8Array", "Core.Bytes.Bytes": "Uint8Array",
  };

  function emitType(ty, bound, isOut = true) {
    if (!ty) return "unknown";
    if (ty.kind === "num") return ty.value;
    if (ty.kind === "tuple") return ty.elems.length === 0 ? "readonly []" : `readonly [${ty.elems.map((e) => emitType(e, bound, isOut)).join(", ")}]`;
    if (ty.kind === "record") {
      return ty.fields.length === 0
        ? "{ readonly [x: string]: never }"
        : `{ ${ty.fields.map((f) => `readonly ${escProp(f.name)}: ${emitType(f.type, bound, isOut)}`).join("; ")} }`;
    }
    if (ty.kind === "fn") {
      const ps = ty.params.map((p, idx) => `${escParam(p.name, idx)}: ${emitType(p.type, bound, !isOut)}`);
      let retTs = emitType(ty.ret, bound, isOut);
      if (ty.failsType) { used.outcome = true; retTs = `TautOutcome<${retTs}, ${emitType(ty.failsType, bound, isOut)}>`; }
      return `(${ps.join(", ")}) => ${ty.isAsync ? `Promise<${retTs}>` : retTs}`;
    }

    const { name, args = [] } = ty;
    if (bound.has(name)) return name;
    if (name in BUILTIN_PRIMS) return BUILTIN_PRIMS[name];
    if (name === "Decimal53" && args.length === 1) return `string & { readonly __tautDec53: ${args[0].value ?? "number"} }`;
    if (name === "DecimalBig" && args.length === 1) return `string & { readonly __tautDecBig: ${args[0].value ?? "number"} }`;
    if (name === "Secret" && args.length === 1) return isOut ? '"[REDACTED]"' : emitType(args[0], bound, false);
    if (name === "Array" && args.length === 1) return `readonly (${emitType(args[0], bound, isOut)})[]`;
    if ((name === "Option" || name === "Core.Option.Option") && args.length === 1) { used.option = true; return `TautOption<${emitType(args[0], bound, isOut)}>`; }
    if ((name === "Outcome" || name === "Core.Outcome.Outcome") && args.length === 2) { used.outcome = true; return `TautOutcome<${emitType(args[0], bound, isOut)}, ${emitType(args[1], bound, isOut)}>`; }
    if ((name === "Map" || name === "Core.Map.Map") && args.length === 2) return `ReadonlyMap<${emitType(args[0], bound, isOut)}, ${emitType(args[1], bound, isOut)}>`;
    if ((name === "Set" || name === "Core.Set.Set") && args.length === 1) return `ReadonlySet<${emitType(args[0], bound, isOut)}>`;
    if (name === "Schema" && args.length === 1) { used.schema = true; return `TautSchema<${emitType(args[0], bound, isOut)}>`; }
    if (name === "Scope") { used.scope = true; return "TautScope"; }
    if (name === "Task" && args.length === 1) { used.task = true; return `TautTask<${emitType(args[0], bound, isOut)}>`; }

    const tail = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
    if (localTypes.has(name) || (mod.name && name === `${mod.name}.${tail}` && localTypes.has(tail))) {
      const localName = localTypes.has(name) ? name : tail;
      return args.length === 0 ? localName : `${localName}<${args.map((a) => emitType(a, bound, isOut)).join(", ")}>`;
    }
    const ext = sanitizeExternalName(name);
    externalTypes.add(ext);
    return ext;
  }

  function emitVariantPayload(v, bound, renameTag) {
    if (v.shape === "unit") return "";
    if (v.shape === "single") return `readonly value: ${emitType(v.tupleTypes[0], bound, true)}`;
    if (v.shape === "multi") return `readonly values: readonly [${v.tupleTypes.map((t) => emitType(t, bound, true)).join(", ")}]`;
    return v.fields.map((f) => `readonly ${escProp(renameTag && f.name === "tag" ? "$tag" : f.name)}: ${emitType(f.type, bound, true)}`).join("; ");
  }

  const bodyChunks = [];
  for (const d of mod.decls) {
    const bound = new Set(d.typeParams ?? []);
    const tps = (d.typeParams ?? []).length > 0 ? `<${d.typeParams.join(", ")}>` : "";

    if (d.kind === "struct") {
      bodyChunks.push(d.fields.length === 0
        ? `export type ${d.name}${tps} = { readonly [x: string]: never };`
        : `export interface ${d.name}${tps} {\n${d.fields.map((f) => `  readonly ${escProp(f.name)}: ${emitType(f.type, bound, true)};`).join("\n")}\n}`);
    } else if (d.kind === "adt") {
      const union = d.variants.map((v) => {
        const pay = emitVariantPayload(v, bound, true);
        return `  | { readonly tag: ${JSON.stringify(v.name)}${pay ? `; ${pay}` : ""} }`;
      }).join("\n");
      bodyChunks.push(d.variants.length === 0 ? `export type ${d.name}${tps} = never;` : `export type ${d.name}${tps} =\n${union};`);
    } else if (d.kind === "error") {
      const prefix = mod.name ? `${mod.name}.${d.name}.` : `${d.name}.`;
      const union = d.variants.map((v) => {
        const pay = emitVariantPayload(v, bound, false);
        const details = pay ? `{ ${pay} }` : "{ readonly [x: string]: never }";
        return `  | { readonly kind: ${JSON.stringify(prefix + v.name)}; readonly message: string; readonly details: ${details} }`;
      }).join("\n");
      bodyChunks.push(d.variants.length === 0 ? `export type ${d.name}${tps} = never;` : `export type ${d.name}${tps} =\n${union};`);
    } else if (d.kind === "alias") {
      bodyChunks.push(`export type ${d.name}${tps} = ${emitType(d.rhs, bound, true)};`);
    } else if (d.kind === "opaque" || d.kind === "domain") {
      const brand = JSON.stringify(mod.name ? `${mod.name}.${d.name}` : d.name);
      bodyChunks.push(`export type ${d.name}${tps} = ${emitType(d.baseType, bound, true)} & { readonly __tautBrand: ${brand} };`);
    } else if (d.kind === "schema") {
      used.schema = true;
      let targetTs;
      if (typeof d.target === "string") {
        targetTs = localTypes.has(d.target) ? d.target : sanitizeExternalName(d.target);
        if (!localTypes.has(d.target)) externalTypes.add(targetTs);
      } else targetTs = emitType(d.target, new Set(), true);
      bodyChunks.push(`export declare const ${d.name}: TautSchema<${targetTs}>;`);
    } else if (d.kind === "const") {
      bodyChunks.push(`export declare const ${d.name}: ${emitType(d.type, new Set(), true)};`);
    } else if (d.kind === "fn") {
      const usedVars = new Set();
      for (const p of d.params) collectFreeTypeVars(p.type, localTypes, usedVars);
      collectFreeTypeVars(d.ret, localTypes, usedVars);
      collectFreeTypeVars(d.failsType, localTypes, usedVars);
      const fnTps = usedVars.size > 0 ? `<${Array.from(usedVars).join(", ")}>` : "";
      const ps = d.params.map((p, idx) => `${escParam(p.name, idx)}: ${emitType(p.type, usedVars, false)}`);
      let retTs = emitType(d.ret, usedVars, true);
      if (d.isExport) {
        used.outcome = used.boundaryError = true;
        retTs = `TautOutcome<${retTs}, ${d.failsType ? `${emitType(d.failsType, usedVars, true)} | ` : ""}TautBoundaryError>`;
      } else if (d.failsType) {
        used.outcome = true;
        retTs = `TautOutcome<${retTs}, ${emitType(d.failsType, usedVars, true)}>`;
      }
      if (d.isAsync) retTs = `Promise<${retTs}>`;
      const fnIdent = TS_RESERVED.has(d.name) ? `${d.name}_` : d.name;
      bodyChunks.push(fnIdent !== d.name
        ? `declare function ${fnIdent}${fnTps}(${ps.join(", ")}): ${retTs};\nexport { ${fnIdent} as ${d.name} };`
        : `export declare function ${d.name}${fnTps}(${ps.join(", ")}): ${retTs};`);
    }
  }

  if (used.schema) used.outcome = true;
  const header = [
    `// Generated by taut-dts-gen — DO NOT EDIT`,
    `// Module: ${mod.name || "<anonymous>"} (realm ${mod.realm}, int-mode ${intMode})`,
    "",
  ];
  if (used.boundaryError) {
    header.push(
      `export type TautBoundaryErrorKind =\n  | "Taut.Boundary.TypeError"\n  | "Taut.Boundary.Overflow"\n  | "Taut.Boundary.InvariantViolation"\n  | "Taut.Boundary.PreconditionViolation";\n`,
      `export interface TautBoundaryError {\n  readonly kind: TautBoundaryErrorKind | string;\n  readonly message: string;\n  readonly details?: { readonly path: string; readonly expected?: string; readonly redacted?: boolean };\n}\n`,
    );
  }
  if (used.outcome) header.push(`export type TautOutcome<T, E> =\n  | { readonly ok: true; readonly value: T }\n  | { readonly ok: false; readonly error: E };\n`);
  if (used.option) header.push(`export type TautOption<T> =\n  | { readonly tag: "None" }\n  | { readonly tag: "Some"; readonly value: T };\n`);
  if (used.schema) header.push(`export interface TautSchema<T> {\n  readonly _tautSchema: string;\n  readonly _decode?: (raw: unknown) => TautOutcome<T, unknown>;\n  readonly _encode?: (val: T) => unknown;\n  readonly __tautType?: T;\n}\n`);
  if (used.scope) header.push(`export interface TautScope {\n  readonly aborted: boolean;\n}\n`);
  if (used.task) header.push(`export interface TautTask<T> {\n  readonly id: number;\n  join(): Promise<T>;\n  cancel(reason?: unknown): void;\n}\n`);
  for (const ext of Array.from(externalTypes).sort()) header.push(`export type ${ext} = unknown;`);
  if (externalTypes.size > 0) header.push("");

  return header.join("\n") + bodyChunks.join("\n\n") + "\n";
}

function collectTtFiles(targetPath) {
  if (statSync(targetPath).isFile()) return [targetPath];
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
  let inputPath = "", outPath = "", intMode = "number";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out" || a === "-o") outPath = argv[++i] ?? "";
    else if (a === "--int-mode") intMode = argv[++i] ?? "number";
    else if (a.startsWith("--int-mode=")) intMode = a.slice("--int-mode=".length);
    else if (a === "--help" || a === "-h") {
      process.stdout.write("Usage: taut_dts_gen.mjs <file.tt|dir> [--out <file.d.ts|dir>] [--int-mode number|bigint]\n");
      return 0;
    } else if (!a.startsWith("-") && !inputPath) inputPath = a;
  }
  if (!inputPath) { process.stderr.write("taut-dts-gen: missing input .tt file or directory\n"); return 2; }
  if (intMode !== "number" && intMode !== "bigint") {
    process.stderr.write(`taut-dts-gen: invalid --int-mode '${intMode}' (expected 'number' or 'bigint')\n`);
    return 2;
  }
  const files = collectTtFiles(resolve(inputPath));
  if (files.length === 0) { process.stderr.write(`taut-dts-gen: no .tt files found at ${resolve(inputPath)}\n`); return 1; }

  if (files.length === 1 && (!outPath || outPath.endsWith(".d.ts"))) {
    const dts = generateDts(readFileSync(files[0], "utf8"), { intMode });
    if (outPath) {
      const absOut = resolve(outPath);
      mkdirSync(dirname(absOut), { recursive: true });
      writeFileSync(absOut, dts, "utf8");
    } else process.stdout.write(dts);
    return 0;
  }

  const absOutDir = resolve(outPath || "dist-dts");
  mkdirSync(absOutDir, { recursive: true });
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    const dts = generateDts(src, { intMode });
    const outName = (parseTautSource(src).name || basename(f, ".tt")) + ".d.ts";
    writeFileSync(join(absOutDir, outName), dts, "utf8");
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runCli(process.argv.slice(2));
}
