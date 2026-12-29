#!/usr/bin/env node
/**
 * GraphQL SDL + Typed Query/Mutation -> Plain Taut `.tt` + `Std.Http` Client Codegen
 * (`packages/taut-import-openapi/import_graphql.mjs`)
 *
 * Implements RFC-0001 §6.2 & Decision D4:
 *   - Parses GraphQL SDL schema (`type`, `input`, `enum`, `scalar`, `interface`, `union`,
 *     non-null `!`, lists `[T]`) + typed GraphQL query/mutation documents
 *   - Generates idiomatic, `tautc fmt --check` & `tautc check`-clean `.tt` modules preserving
 *     GraphQL **partial data + field errors** cleanly as:
 *       `pub struct GqlResponse(a) { data: Option(a), errors: Array(GqlFieldError) }`
 *     over `Std.Http.post` (with `idempotency_key: Core.Option.Option(Std.Ui.OpKey.OpKey)`
 *     on mutations)!
 *   - ZERO `foreign remote fn` syntax! ZERO external npm dependencies!
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);

// Exact hard keywords from `compiler/pkg/taut_syntax/src/token.blood`.
const TAUT_KEYWORDS = new Set([
  "module", "import", "pub", "export", "fn", "let", "if", "else", "match", "for",
  "in", "try", "catch", "fail", "struct", "type", "error", "domain", "opaque",
  "true", "false", "unreachable", "requires", "ensures", "invariant", "decreases",
  "fails", "uses", "where", "foreign", "as",
]);

const TAUT_RESERVED_TYPES = new Set([
  "Int", "Int32", "WrapInt32", "BigInt", "Float64", "FiniteFloat", "Bool", "Text",
  "StaticText", "Unit", "Never", "Bytes", "Decimal53", "DecimalBig", "Array", "Map",
  "Set", "Option", "Outcome", "Task", "Schema", "Secret", "View", "Sub", "Scope",
  "Async", "Host", "Write", "NonIdempotent", "Stream", "Sql", "ConfigSchema",
]);

function safeTypeIdent(name) {
  return TAUT_RESERVED_TYPES.has(name) ? `${name}Dto` : name;
}

function splitWords(raw) {
  return String(raw || "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function toPascalCase(raw, fallback = "Item") {
  const words = splitWords(raw);
  if (words.length === 0) return fallback;
  let out = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
  if (/^[0-9]/.test(out)) out = `G${out}`;
  return out;
}

function toSnakeCase(raw, fallback = "op") {
  const words = splitWords(raw);
  if (words.length === 0) return fallback;
  let out = words.map((w) => w.toLowerCase()).join("_");
  if (/^[0-9]/.test(out)) out = `g_${out}`;
  if (TAUT_KEYWORDS.has(out)) out = `${out}_`;
  return out;
}

function toWireFieldIdent(name) {
  if (/^[a-z_][A-Za-z0-9_]*$/.test(name) && !TAUT_KEYWORDS.has(name)) return name;
  return toSnakeCase(name, "field");
}

function escapeTautString(s) {
  return String(s ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

// =============================================================================
// Minimal Zero-Dependency GraphQL Lexer & Recursive-Descent Parser
// =============================================================================

function tokenizeGraphql(source) {
  const tokens = [];
  const src = String(source || "");
  let i = 0;
  const n = src.length;

  while (i < n) {
    const ch = src[i];
    // Whitespace & insignificant commas
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === ",") {
      i++;
      continue;
    }
    // Line comments `# ...`
    if (ch === "#") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    // Spread `...`
    if (ch === "." && src.slice(i, i + 3) === "...") {
      tokens.push({ kind: "punct", value: "...", start: i, end: i + 3 });
      i += 3;
      continue;
    }
    // Block string `""" ... """`
    if (ch === '"' && src.slice(i, i + 3) === '"""') {
      const start = i;
      i += 3;
      let val = "";
      while (i < n && src.slice(i, i + 3) !== '"""') {
        if (src[i] === "\\" && src.slice(i, i + 4) === '\\"""') {
          val += '"""';
          i += 4;
        } else {
          val += src[i++];
        }
      }
      i = Math.min(n, i + 3);
      tokens.push({ kind: "string", value: val, start, end: i });
      continue;
    }
    // Single-line string `"..."`
    if (ch === '"') {
      const start = i;
      i++;
      let val = "";
      while (i < n && src[i] !== '"') {
        if (src[i] === "\\" && i + 1 < n) {
          i++;
          const esc = src[i++];
          if (esc === "n") val += "\n";
          else if (esc === "r") val += "\r";
          else if (esc === "t") val += "\t";
          else val += esc;
        } else {
          val += src[i++];
        }
      }
      if (i < n && src[i] === '"') i++;
      tokens.push({ kind: "string", value: val, start, end: i });
      continue;
    }
    // Punctuators
    if ("!$:=(@)[]{|}&".includes(ch)) {
      tokens.push({ kind: "punct", value: ch, start: i, end: i + 1 });
      i++;
      continue;
    }
    // Name
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[A-Za-z0-9_]/.test(src[i])) i++;
      tokens.push({ kind: "name", value: src.slice(start, i), start, end: i });
      continue;
    }
    // Number
    if (ch === "-" || /[0-9]/.test(ch)) {
      const start = i;
      i++;
      while (i < n && /[0-9.eE+-]/.test(src[i])) i++;
      tokens.push({ kind: "number", value: src.slice(start, i), start, end: i });
      continue;
    }
    throw new Error(`Unexpected character '${ch}' in GraphQL input at offset ${i}`);
  }
  tokens.push({ kind: "eof", value: "", start: n, end: n });
  return tokens;
}

function makeCursor(tokens) {
  let pos = 0;
  return {
    peek(offset = 0) {
      return tokens[Math.min(pos + offset, tokens.length - 1)];
    },
    next() {
      const tok = tokens[Math.min(pos, tokens.length - 1)];
      if (pos < tokens.length - 1) pos++;
      return tok;
    },
    isPunct(v) {
      const t = this.peek();
      return t.kind === "punct" && t.value === v;
    },
    isName(v) {
      const t = this.peek();
      return t.kind === "name" && (v === undefined || t.value === v);
    },
    expectPunct(v) {
      const t = this.next();
      if (t.kind !== "punct" || t.value !== v) {
        throw new Error(`Expected '${v}' in GraphQL, got '${t.value || t.kind}'`);
      }
      return t;
    },
    expectName() {
      const t = this.next();
      if (t.kind !== "name") {
        throw new Error(`Expected GraphQL identifier, got '${t.value || t.kind}'`);
      }
      return t.value;
    },
    skipDescription() {
      if (this.peek().kind === "string") this.next();
    },
    skipValue() {
      const t = this.peek();
      if (t.kind === "punct" && t.value === "$") {
        this.next();
        this.expectName();
        return;
      }
      if (t.kind === "punct" && t.value === "[") {
        this.next();
        while (!this.isPunct("]") && this.peek().kind !== "eof") this.skipValue();
        this.expectPunct("]");
        return;
      }
      if (t.kind === "punct" && t.value === "{") {
        this.next();
        while (!this.isPunct("}") && this.peek().kind !== "eof") {
          this.expectName();
          this.expectPunct(":");
          this.skipValue();
        }
        this.expectPunct("}");
        return;
      }
      this.next();
    },
    skipDirectives() {
      while (this.isPunct("@")) {
        this.next();
        this.expectName();
        if (this.isPunct("(")) {
          this.next();
          while (!this.isPunct(")") && this.peek().kind !== "eof") {
            this.expectName();
            this.expectPunct(":");
            this.skipValue();
          }
          this.expectPunct(")");
        }
      }
    },
    parseTypeRef() {
      let ref;
      if (this.isPunct("[")) {
        this.next();
        const elem = this.parseTypeRef();
        this.expectPunct("]");
        ref = { kind: "list", elem, nonNull: false };
      } else {
        const name = this.expectName();
        ref = { kind: "named", name, nonNull: false };
      }
      if (this.isPunct("!")) {
        this.next();
        ref.nonNull = true;
      }
      return ref;
    },
  };
}

/**
 * Parses GraphQL SDL schema into structured types, inputs, enums, scalars, and root names.
 */
export function parseGraphqlSchema(sdlText) {
  const tokens = tokenizeGraphql(sdlText);
  const c = makeCursor(tokens);
  const schema = {
    queryType: "Query",
    mutationType: "Mutation",
    objects: new Map(), // name -> Map<fieldName, { name, args, type }>
    inputs: new Map(),  // name -> Array<{ name, type }>
    enums: new Map(),   // name -> Array<string>
    scalars: new Set(), // custom scalar names
  };

  while (c.peek().kind !== "eof") {
    c.skipDescription();
    if (c.peek().kind === "eof") break;
    const kw = c.expectName();

    if (kw === "schema") {
      c.skipDirectives();
      c.expectPunct("{");
      while (!c.isPunct("}") && c.peek().kind !== "eof") {
        const opKind = c.expectName();
        c.expectPunct(":");
        const target = c.expectName();
        if (opKind === "query") schema.queryType = target;
        else if (opKind === "mutation") schema.mutationType = target;
      }
      c.expectPunct("}");
      continue;
    }

    if (kw === "scalar") {
      const name = c.expectName();
      c.skipDirectives();
      schema.scalars.add(name);
      continue;
    }

    if (kw === "enum") {
      const name = c.expectName();
      c.skipDirectives();
      c.expectPunct("{");
      const vals = [];
      while (!c.isPunct("}") && c.peek().kind !== "eof") {
        c.skipDescription();
        if (c.isPunct("}")) break;
        const v = c.expectName();
        c.skipDirectives();
        vals.push(v);
      }
      c.expectPunct("}");
      schema.enums.set(name, vals);
      continue;
    }

    if (kw === "union") {
      const name = c.expectName();
      c.skipDirectives();
      if (c.isPunct("=")) {
        c.next();
        if (c.isPunct("|")) c.next();
        c.expectName();
        while (c.isPunct("|")) {
          c.next();
          c.expectName();
        }
      }
      schema.scalars.add(name);
      continue;
    }

    if (kw === "input") {
      const name = c.expectName();
      c.skipDirectives();
      c.expectPunct("{");
      const fields = [];
      while (!c.isPunct("}") && c.peek().kind !== "eof") {
        c.skipDescription();
        if (c.isPunct("}")) break;
        const fname = c.expectName();
        c.expectPunct(":");
        const ftype = c.parseTypeRef();
        if (c.isPunct("=")) {
          c.next();
          c.skipValue();
        }
        c.skipDirectives();
        fields.push({ name: fname, type: ftype });
      }
      c.expectPunct("}");
      schema.inputs.set(name, fields);
      continue;
    }

    if (kw === "type" || kw === "interface") {
      const name = c.expectName();
      if (c.isName("implements")) {
        c.next();
        if (c.isPunct("&")) c.next();
        c.expectName();
        while (c.isPunct("&")) {
          c.next();
          c.expectName();
        }
      }
      c.skipDirectives();
      const fieldMap = new Map();
      if (c.isPunct("{")) {
        c.next();
        while (!c.isPunct("}") && c.peek().kind !== "eof") {
          c.skipDescription();
          if (c.isPunct("}")) break;
          const fname = c.expectName();
          const args = [];
          if (c.isPunct("(")) {
            c.next();
            while (!c.isPunct(")") && c.peek().kind !== "eof") {
              c.skipDescription();
              if (c.isPunct(")")) break;
              const aname = c.expectName();
              c.expectPunct(":");
              const atype = c.parseTypeRef();
              if (c.isPunct("=")) {
                c.next();
                c.skipValue();
              }
              c.skipDirectives();
              args.push({ name: aname, type: atype });
            }
            c.expectPunct(")");
          }
          c.expectPunct(":");
          const ftype = c.parseTypeRef();
          c.skipDirectives();
          fieldMap.set(fname, { name: fname, args, type: ftype });
        }
        c.expectPunct("}");
      }
      schema.objects.set(name, fieldMap);
      continue;
    }

    throw new Error(`Unsupported GraphQL SDL keyword '${kw}'`);
  }

  return schema;
}

/**
 * Parses one or more GraphQL query/mutation operations from a document string.
 */
export function parseGraphqlDocument(docText) {
  const src = String(docText || "");
  const tokens = tokenizeGraphql(src);
  const c = makeCursor(tokens);
  const operations = [];

  function parseSelectionSet() {
    c.expectPunct("{");
    const selections = [];
    while (!c.isPunct("}") && c.peek().kind !== "eof") {
      if (c.isPunct("...")) {
        // Inline fragment / spread: skip header and merge nested fields if present
        c.next();
        if (c.isName("on")) {
          c.next();
          c.expectName();
          c.skipDirectives();
          selections.push(...parseSelectionSet().selections);
        } else {
          c.expectName();
          c.skipDirectives();
        }
        continue;
      }
      const firstName = c.expectName();
      let alias = null;
      let fieldName = firstName;
      if (c.isPunct(":")) {
        c.next();
        alias = firstName;
        fieldName = c.expectName();
      }
      if (c.isPunct("(")) {
        c.next();
        while (!c.isPunct(")") && c.peek().kind !== "eof") {
          c.expectName();
          c.expectPunct(":");
          c.skipValue();
        }
        c.expectPunct(")");
      }
      c.skipDirectives();
      let subSelections = null;
      if (c.isPunct("{")) {
        subSelections = parseSelectionSet().selections;
      }
      selections.push({
        alias: alias || fieldName,
        fieldName,
        selections: subSelections,
      });
    }
    const closeTok = c.expectPunct("}");
    return { selections, endOffset: closeTok.end };
  }

  let anonIdx = 1;
  while (c.peek().kind !== "eof") {
    const startTok = c.peek();
    let kind = "query";
    let name = `Operation${anonIdx}`;
    const variables = [];

    if (c.isName("query") || c.isName("mutation")) {
      kind = c.next().value;
      if (c.peek().kind === "name") {
        name = c.next().value;
      } else {
        name = `${kind === "mutation" ? "Mutation" : "Query"}${anonIdx++}`;
      }
      if (c.isPunct("(")) {
        c.next();
        while (!c.isPunct(")") && c.peek().kind !== "eof") {
          c.expectPunct("$");
          const vname = c.expectName();
          c.expectPunct(":");
          const vtype = c.parseTypeRef();
          if (c.isPunct("=")) {
            c.next();
            c.skipValue();
          }
          c.skipDirectives();
          variables.push({ name: vname, type: vtype });
        }
        c.expectPunct(")");
      }
      c.skipDirectives();
    } else if (!c.isPunct("{")) {
      throw new Error(`Expected 'query', 'mutation', or '{' in GraphQL document, got '${startTok.value}'`);
    }

    const body = parseSelectionSet();
    const rawQuery = src.slice(startTok.start, body.endOffset).replace(/\s+/g, " ").trim();
    operations.push({
      kind,
      name,
      variables,
      selections: body.selections,
      rawQuery,
    });
  }

  return operations;
}

/**
 * Generates an idiomatic, `tautc fmt --check` & `tautc check`-clean `.tt` module
 * from a GraphQL SDL schema and typed query/mutation documents.
 *
 * Preserves GraphQL partial data + field errors cleanly as:
 *   `pub struct GqlResponse(a) { data: Option(a), errors: Array(GqlFieldError) }`
 * over `Std.Http.post`.
 *
 * @param {{ schema: string, documents: string | string[], moduleName?: string, realm?: string }} input
 * @returns {{ code: string, moduleName: string, operations: string[], types: string[] }}
 */
export function generateGraphqlClient(input) {
  const { schema: sdlText, documents, moduleName = "Graphql.Client", realm = "shared" } = input || {};
  if (typeof sdlText !== "string" || !sdlText.trim()) {
    throw new Error("generateGraphqlClient requires non-empty GraphQL SDL 'schema'");
  }
  const docList = Array.isArray(documents) ? documents : [documents || ""];
  const parsedSchema = parseGraphqlSchema(sdlText);
  const operations = [];
  for (const doc of docList) {
    if (typeof doc === "string" && doc.trim()) {
      operations.push(...parseGraphqlDocument(doc));
    }
  }

  const usedTypeNames = new Set([
    ...TAUT_RESERVED_TYPES,
    "GqlLocation",
    "GqlFieldError",
    "GqlResponse",
    "GqlHttpError",
  ]);

  function allocTypeName(hint) {
    const base = safeTypeIdent(toPascalCase(hint, "GqlType"));
    let cand = base;
    let i = 2;
    while (usedTypeNames.has(cand)) cand = `${base}${i++}`;
    usedTypeNames.add(cand);
    return cand;
  }

  const scalarMap = new Map([
    ["ID", "Text"],
    ["String", "Text"],
    ["Int", "Int"],
    ["Float", "Float64"],
    ["Boolean", "Bool"],
  ]);

  // Custom scalars -> `@derive(Schema) pub opaque type <Name> = Text`
  const customScalarDecls = [];
  const customScalarNames = new Map();
  for (const sc of parsedSchema.scalars) {
    if (scalarMap.has(sc)) continue;
    const tname = allocTypeName(sc);
    customScalarNames.set(sc, tname);
    customScalarDecls.push({
      name: tname,
      lines: [`@derive(Schema)`, `pub opaque type ${tname} = Text`],
    });
  }

  // GraphQL enums -> unit ADTs
  const enumDecls = [];
  const enumNames = new Map();
  for (const [ename, vals] of parsedSchema.enums.entries()) {
    const tname = allocTypeName(ename);
    enumNames.set(ename, tname);
    const lines = [`pub type ${tname} =`];
    for (const v of vals) {
      lines.push(`  | ${toPascalCase(v, "Val")}`);
    }
    enumDecls.push({ name: tname, lines });
  }

  // GraphQL input objects -> `pub struct`
  const inputNames = new Map();
  for (const iname of parsedSchema.inputs.keys()) {
    inputNames.set(iname, allocTypeName(iname));
  }

  function mapInputOrScalarTypeRef(ref) {
    let base;
    if (ref.kind === "list") {
      base = `Array(${mapInputOrScalarTypeRef(ref.elem)})`;
    } else if (scalarMap.has(ref.name)) {
      base = scalarMap.get(ref.name);
    } else if (customScalarNames.has(ref.name)) {
      base = customScalarNames.get(ref.name);
    } else if (enumNames.has(ref.name)) {
      base = enumNames.get(ref.name);
    } else if (inputNames.has(ref.name)) {
      base = inputNames.get(ref.name);
    } else {
      base = "Text";
    }
    return ref.nonNull ? base : `Option(${base})`;
  }

  const inputDecls = [];
  for (const [iname, fields] of parsedSchema.inputs.entries()) {
    const tname = inputNames.get(iname);
    const lines = [`pub struct ${tname} {`];
    for (const f of fields) {
      lines.push(`  ${toWireFieldIdent(f.name)}: ${mapInputOrScalarTypeRef(f.type)},`);
    }
    lines.push(`}`);
    inputDecls.push({ name: tname, lines });
  }

  // Selection-set structs & operation functions
  const opStructDecls = [];
  const opFnDecls = [];
  let hasMutation = false;

  function unwrapNamedType(ref) {
    let cur = ref;
    while (cur && cur.kind === "list") cur = cur.elem;
    return cur?.name || "String";
  }

  function emitSelectionStruct(structName, parentGqlTypeName, selections) {
    const objFields = parsedSchema.objects.get(parentGqlTypeName);
    if (!objFields) {
      throw new Error(`Unknown GraphQL object type '${parentGqlTypeName}' referenced in selection`);
    }

    const structFields = [];
    for (const sel of selections) {
      if (sel.fieldName === "__typename") {
        structFields.push({ name: toWireFieldIdent(sel.alias), type: "Text" });
        continue;
      }
      const fdef = objFields.get(sel.fieldName);
      if (!fdef) {
        throw new Error(`Unknown field '${sel.fieldName}' on GraphQL type '${parentGqlTypeName}'`);
      }

      const resolveFieldType = (ref) => {
        let inner;
        if (ref.kind === "list") {
          inner = `Array(${resolveFieldType(ref.elem)})`;
        } else if (sel.selections && parsedSchema.objects.has(ref.name)) {
          const childStructName = allocTypeName(`${structName}${toPascalCase(sel.alias)}`);
          emitSelectionStruct(childStructName, ref.name, sel.selections);
          inner = childStructName;
        } else {
          inner = mapInputOrScalarTypeRef({ ...ref, nonNull: true });
        }
        return ref.nonNull ? inner : `Option(${inner})`;
      };

      structFields.push({
        name: toWireFieldIdent(sel.alias),
        type: resolveFieldType(fdef.type),
      });
    }

    const lines = [`pub struct ${structName} {`];
    for (const sf of structFields) {
      lines.push(`  ${sf.name}: ${sf.type},`);
    }
    lines.push(`}`);
    opStructDecls.push({ name: structName, lines });
  }

  for (const op of operations) {
    const isMut = op.kind === "mutation";
    if (isMut) hasMutation = true;
    const rootTypeName = isMut ? parsedSchema.mutationType : parsedSchema.queryType;
    const opPascal = toPascalCase(op.name, isMut ? "Mutation" : "Query");
    const opSnake = toSnakeCase(op.name, isMut ? "mutation" : "query");

    const dataStructName = allocTypeName(`${opPascal}Data`);
    emitSelectionStruct(dataStructName, rootTypeName, op.selections);

    let varsStructName = null;
    if (op.variables.length > 0) {
      varsStructName = allocTypeName(`${opPascal}Variables`);
      const vlines = [`pub struct ${varsStructName} {`];
      for (const v of op.variables) {
        vlines.push(`  ${toWireFieldIdent(v.name)}: ${mapInputOrScalarTypeRef(v.type)},`);
      }
      vlines.push(`}`);
      opStructDecls.push({ name: varsStructName, lines: vlines });
    }

    const reqStructName = allocTypeName(`${opPascal}Request`);
    const rlines = [
      `pub struct ${reqStructName} {`,
      `  query: Text,`,
      `  operationName: Text,`,
    ];
    if (varsStructName) {
      rlines.push(`  variables: ${varsStructName},`);
    }
    rlines.push(`}`);
    opStructDecls.push({ name: reqStructName, lines: rlines });

    // Pure decoder helper for raw JSON responses (preserves partial `data` + `errors`!)
    const decodeFnLines = [
      `pub fn decode_${opSnake}_response(`,
      `  raw: Text,`,
      `) -> Outcome(GqlResponse(${dataStructName}), Std.Http.HttpError(Never))`,
      `= Std.Http.decode_json(schema: GqlResponse.schema(${dataStructName}.schema), raw: raw)`,
    ];
    opFnDecls.push({ name: `decode_${opSnake}_response`, lines: decodeFnLines });

    // HTTP client function over `Std.Http.post`
    const callFnLines = [`pub fn ${opSnake}(`, `  endpoint: Text,`];
    if (varsStructName) {
      callFnLines.push(`  variables: ${varsStructName},`);
    }
    if (isMut) {
      callFnLines.push(`  idempotency_key: Core.Option.Option(Std.Ui.OpKey.OpKey),`);
    }
    callFnLines.push(`  headers: Array((Text, Text)),`);
    callFnLines.push(`  timeout_ms: Int,`);
    callFnLines.push(`) -> Outcome(GqlResponse(${dataStructName}), Std.Http.HttpError(GqlHttpError))`);
    callFnLines.push(`  uses { Std.Http.HttpClient, Async }`);
    callFnLines.push(`= {`);
    const reqCtorFields = varsStructName
      ? `query: "${escapeTautString(op.rawQuery)}", operationName: "${escapeTautString(op.name)}", variables: variables`
      : `query: "${escapeTautString(op.rawQuery)}", operationName: "${escapeTautString(op.name)}"`;
    callFnLines.push(`  let payload = ${reqStructName} { ${reqCtorFields} }`);
    callFnLines.push(`  let body_json = Std.Http.encode_json(schema: ${reqStructName}.schema, value: payload)`);
    const idempArg = isMut ? "idempotency_key" : "Core.Option.Option.None";
    callFnLines.push(
      `  Std.Http.post(url: endpoint, headers: headers, body: Core.Option.Option.Some(body_json), idempotency_key: ${idempArg}, timeout_ms: timeout_ms, decode: GqlResponse.schema(${dataStructName}.schema), status_err: map_gql_status).await`,
    );
    callFnLines.push(`}`);
    opFnDecls.push({ name: opSnake, lines: callFnLines });
  }

  const imports = ["Core.Option", "Core.Outcome", "Std.Http"];
  if (hasMutation) imports.push("Std.Ui.OpKey");

  const out = [];
  out.push(`-- Generated from GraphQL SDL + operations by taut-import-openapi (Decision D4: plain .tt + Std.Http)`);
  out.push(`module ${moduleName}`);
  out.push(`level L1`);
  out.push(`realm ${realm}`);
  out.push("");
  for (const imp of imports) {
    out.push(`import ${imp}`);
  }

  // Standard GraphQL partial-data + field-errors envelope
  out.push("");
  out.push(`pub struct GqlLocation {`);
  out.push(`  line: Int,`);
  out.push(`  column: Int,`);
  out.push(`}`);

  out.push("");
  out.push(`pub struct GqlFieldError {`);
  out.push(`  message: Text,`);
  out.push(`  path: Array(Text),`);
  out.push(`  locations: Array(GqlLocation),`);
  out.push(`}`);

  out.push("");
  out.push(`pub struct GqlResponse(a) {`);
  out.push(`  data: Option(a),`);
  out.push(`  errors: Array(GqlFieldError),`);
  out.push(`}`);

  out.push("");
  out.push(`pub error GqlHttpError =`);
  out.push(`  | BadRequest`);
  out.push(`  | Unauthorized`);
  out.push(`  | Forbidden`);
  out.push(`  | RateLimited`);
  out.push(`  | ServerError`);

  for (const d of [...customScalarDecls, ...enumDecls, ...inputDecls, ...opStructDecls]) {
    out.push("");
    out.push(...d.lines);
  }

  out.push("");
  out.push(`fn map_gql_status(`);
  out.push(`  code: Int,`);
  out.push(`) -> Core.Option.Option(GqlHttpError)`);
  out.push(`= if code == 400 {`);
  out.push(`  Core.Option.Option.Some(GqlHttpError.BadRequest)`);
  out.push(`} else if code == 401 {`);
  out.push(`  Core.Option.Option.Some(GqlHttpError.Unauthorized)`);
  out.push(`} else if code == 403 {`);
  out.push(`  Core.Option.Option.Some(GqlHttpError.Forbidden)`);
  out.push(`} else if code == 429 {`);
  out.push(`  Core.Option.Option.Some(GqlHttpError.RateLimited)`);
  out.push(`} else if code >= 500 {`);
  out.push(`  Core.Option.Option.Some(GqlHttpError.ServerError)`);
  out.push(`} else {`);
  out.push(`  Core.Option.Option.None`);
  out.push(`}`);

  for (const fn of opFnDecls) {
    out.push("");
    out.push(...fn.lines);
  }

  return {
    code: `${out.join("\n")}\n`,
    moduleName,
    operations: operations.map((o) => toSnakeCase(o.name)),
    types: [
      "GqlLocation",
      "GqlFieldError",
      "GqlResponse",
      "GqlHttpError",
      ...customScalarDecls.map((d) => d.name),
      ...enumDecls.map((d) => d.name),
      ...inputDecls.map((d) => d.name),
      ...opStructDecls.map((d) => d.name),
    ],
  };
}

function parseCliArgs(argv) {
  let schemaPath = "";
  const docPaths = [];
  let moduleName = "Graphql.Client";
  let realm = "shared";
  let outPath = "";

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--schema" && i + 1 < argv.length) schemaPath = argv[++i];
    else if (a === "--query" && i + 1 < argv.length) docPaths.push(argv[++i]);
    else if (a === "--module" && i + 1 < argv.length) moduleName = argv[++i];
    else if (a === "--realm" && i + 1 < argv.length) realm = argv[++i];
    else if (a === "--out" && i + 1 < argv.length) outPath = argv[++i];
    else if (a === "--help" || a === "-h") {
      process.stderr.write(
        "Usage: node packages/taut-import-openapi/import_graphql.mjs --schema <schema.graphql> --query <ops.graphql> [--module <Mod>] [--realm shared|client|server] [--out <file.tt>]\n",
      );
      process.exit(0);
    } else if (!schemaPath) {
      schemaPath = a;
    } else {
      docPaths.push(a);
    }
  }
  return { schemaPath, docPaths, moduleName, realm, outPath };
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(__filename);

if (isMain) {
  const { schemaPath, docPaths, moduleName, realm, outPath } = parseCliArgs(process.argv.slice(2));
  if (!schemaPath || docPaths.length === 0) {
    process.stderr.write("Error: requires --schema <schema.graphql> and at least one --query <ops.graphql>\n");
    process.exit(2);
  }
  const schema = readFileSync(resolve(schemaPath), "utf8");
  const documents = docPaths.map((p) => readFileSync(resolve(p), "utf8"));
  const result = generateGraphqlClient({ schema, documents, moduleName, realm });
  if (outPath) {
    const absOut = resolve(outPath);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, result.code, "utf8");
  } else {
    process.stdout.write(result.code);
  }
}
