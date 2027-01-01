#!/usr/bin/env node
// GraphQL SDL + Typed Query/Mutation -> Plain Taut `.tt` + `Std.Http` Client Codegen
// (`packages/taut-import-openapi/import_graphql.mjs`).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);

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

const safeTypeIdent = (name) => (TAUT_RESERVED_TYPES.has(name) ? `${name}Dto` : name);
const splitWords = (raw) => String(raw || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);

function toPascalCase(raw, fallback = "Item") {
  const words = splitWords(raw);
  if (words.length === 0) return fallback;
  const out = words.map((w) => w[0].toUpperCase() + w.slice(1)).join("");
  return /^[0-9]/.test(out) ? `G${out}` : out;
}

function toSnakeCase(raw, fallback = "op") {
  const words = splitWords(raw);
  if (words.length === 0) return fallback;
  let out = words.map((w) => w.toLowerCase()).join("_");
  if (/^[0-9]/.test(out)) out = `g_${out}`;
  return TAUT_KEYWORDS.has(out) ? `${out}_` : out;
}

const toWireFieldIdent = (name) => (/^[a-z_][A-Za-z0-9_]*$/.test(name) && !TAUT_KEYWORDS.has(name) ? name : toSnakeCase(name, "field"));
const escapeTautString = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t");

function tokenizeGraphql(source) {
  const tokens = [];
  const src = String(source || "");
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === ",") { i++; continue; }
    if (ch === "#") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (src.startsWith("...", i)) { tokens.push({ kind: "punct", value: "...", start: i, end: i + 3 }); i += 3; continue; }
    if (src.startsWith('"""', i)) {
      const start = i;
      i += 3;
      let val = "";
      while (i < src.length && !src.startsWith('"""', i)) {
        if (src.startsWith('\\"""', i)) { val += '"""'; i += 4; }
        else val += src[i++];
      }
      i = Math.min(src.length, i + 3);
      tokens.push({ kind: "string", value: val, start, end: i });
      continue;
    }
    if (ch === '"') {
      const start = i++;
      let val = "";
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\" && i + 1 < src.length) {
          const esc = src[++i];
          val += esc === "n" ? "\n" : esc === "r" ? "\r" : esc === "t" ? "\t" : esc;
          i++;
        } else val += src[i++];
      }
      if (i < src.length && src[i] === '"') i++;
      tokens.push({ kind: "string", value: val, start, end: i });
      continue;
    }
    if ("!$:=(@)[]{|}&".includes(ch)) { tokens.push({ kind: "punct", value: ch, start: i, end: i + 1 }); i++; continue; }
    if (/[A-Za-z_]/.test(ch)) {
      const start = i++;
      while (i < src.length && /[A-Za-z0-9_]/.test(src[i])) i++;
      tokens.push({ kind: "name", value: src.slice(start, i), start, end: i });
      continue;
    }
    if (ch === "-" || /[0-9]/.test(ch)) {
      const start = i++;
      while (i < src.length && /[0-9.eE+-]/.test(src[i])) i++;
      tokens.push({ kind: "number", value: src.slice(start, i), start, end: i });
      continue;
    }
    throw new Error(`Unexpected character '${ch}' in GraphQL input at offset ${i}`);
  }
  tokens.push({ kind: "eof", value: "", start: src.length, end: src.length });
  return tokens;
}

function makeCursor(tokens) {
  let pos = 0;
  const peek = (o = 0) => tokens[Math.min(pos + o, tokens.length - 1)];
  const next = () => { const t = peek(); if (pos < tokens.length - 1) pos++; return t; };
  const isPunct = (v) => peek().kind === "punct" && peek().value === v;
  const isName = (v) => peek().kind === "name" && (v === undefined || peek().value === v);
  const expectPunct = (v) => { const t = next(); if (t.kind !== "punct" || t.value !== v) throw new Error(`Expected '${v}' in GraphQL, got '${t.value || t.kind}'`); return t; };
  const expectName = () => { const t = next(); if (t.kind !== "name") throw new Error(`Expected GraphQL identifier, got '${t.value || t.kind}'`); return t.value; };
  const skipDescription = () => { if (peek().kind === "string") next(); };
  const skipValue = () => {
    if (isPunct("$")) { next(); expectName(); return; }
    if (isPunct("[")) { next(); while (!isPunct("]") && peek().kind !== "eof") skipValue(); expectPunct("]"); return; }
    if (isPunct("{")) { next(); while (!isPunct("}") && peek().kind !== "eof") { expectName(); expectPunct(":"); skipValue(); } expectPunct("}"); return; }
    next();
  };
  const skipDirectives = () => {
    while (isPunct("@")) {
      next(); expectName();
      if (isPunct("(")) { next(); while (!isPunct(")") && peek().kind !== "eof") { expectName(); expectPunct(":"); skipValue(); } expectPunct(")"); }
    }
  };
  const parseTypeRef = () => {
    let ref;
    if (isPunct("[")) { next(); const elem = parseTypeRef(); expectPunct("]"); ref = { kind: "list", elem, nonNull: false }; }
    else ref = { kind: "named", name: expectName(), nonNull: false };
    if (isPunct("!")) { next(); ref.nonNull = true; }
    return ref;
  };
  return { peek, next, isPunct, isName, expectPunct, expectName, skipDescription, skipValue, skipDirectives, parseTypeRef };
}

export function parseGraphqlSchema(sdlText) {
  const c = makeCursor(tokenizeGraphql(sdlText));
  const schema = { queryType: "Query", mutationType: "Mutation", objects: new Map(), inputs: new Map(), enums: new Map(), scalars: new Set() };

  const parseNamedTyped = () => {
    const name = c.expectName();
    c.expectPunct(":");
    const type = c.parseTypeRef();
    if (c.isPunct("=")) { c.next(); c.skipValue(); }
    c.skipDirectives();
    return { name, type };
  };

  while (c.peek().kind !== "eof") {
    c.skipDescription();
    if (c.peek().kind === "eof") break;
    const kw = c.expectName();

    if (kw === "schema") {
      c.skipDirectives(); c.expectPunct("{");
      while (!c.isPunct("}") && c.peek().kind !== "eof") {
        const opKind = c.expectName(); c.expectPunct(":"); const target = c.expectName();
        if (opKind === "query") schema.queryType = target;
        else if (opKind === "mutation") schema.mutationType = target;
      }
      c.expectPunct("}");
    } else if (kw === "scalar") {
      schema.scalars.add(c.expectName()); c.skipDirectives();
    } else if (kw === "enum") {
      const name = c.expectName(); c.skipDirectives(); c.expectPunct("{");
      const vals = [];
      while (!c.isPunct("}") && c.peek().kind !== "eof") {
        c.skipDescription(); if (c.isPunct("}")) break;
        vals.push(c.expectName()); c.skipDirectives();
      }
      c.expectPunct("}");
      schema.enums.set(name, vals);
    } else if (kw === "union") {
      const name = c.expectName(); c.skipDirectives();
      if (c.isPunct("=")) { c.next(); if (c.isPunct("|")) c.next(); c.expectName(); while (c.isPunct("|")) { c.next(); c.expectName(); } }
      schema.scalars.add(name);
    } else if (kw === "input") {
      const name = c.expectName(); c.skipDirectives(); c.expectPunct("{");
      const fields = [];
      while (!c.isPunct("}") && c.peek().kind !== "eof") {
        c.skipDescription(); if (c.isPunct("}")) break;
        fields.push(parseNamedTyped());
      }
      c.expectPunct("}");
      schema.inputs.set(name, fields);
    } else if (kw === "type" || kw === "interface") {
      const name = c.expectName();
      if (c.isName("implements")) { c.next(); if (c.isPunct("&")) c.next(); c.expectName(); while (c.isPunct("&")) { c.next(); c.expectName(); } }
      c.skipDirectives();
      const fieldMap = new Map();
      if (c.isPunct("{")) {
        c.next();
        while (!c.isPunct("}") && c.peek().kind !== "eof") {
          c.skipDescription(); if (c.isPunct("}")) break;
          const fname = c.expectName();
          const args = [];
          if (c.isPunct("(")) {
            c.next();
            while (!c.isPunct(")") && c.peek().kind !== "eof") {
              c.skipDescription(); if (c.isPunct(")")) break;
              args.push(parseNamedTyped());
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
    } else {
      throw new Error(`Unsupported GraphQL SDL keyword '${kw}'`);
    }
  }
  return schema;
}

export function parseGraphqlDocument(docText) {
  const src = String(docText || "");
  const c = makeCursor(tokenizeGraphql(src));
  const operations = [];

  function parseSelectionSet() {
    c.expectPunct("{");
    const selections = [];
    while (!c.isPunct("}") && c.peek().kind !== "eof") {
      if (c.isPunct("...")) {
        c.next();
        if (c.isName("on")) { c.next(); c.expectName(); c.skipDirectives(); selections.push(...parseSelectionSet().selections); }
        else { c.expectName(); c.skipDirectives(); }
        continue;
      }
      const firstName = c.expectName();
      const alias = c.isPunct(":") ? (c.next(), firstName) : null;
      const fieldName = alias ? c.expectName() : firstName;
      if (c.isPunct("(")) {
        c.next();
        while (!c.isPunct(")") && c.peek().kind !== "eof") { c.expectName(); c.expectPunct(":"); c.skipValue(); }
        c.expectPunct(")");
      }
      c.skipDirectives();
      selections.push({ alias: alias || fieldName, fieldName, selections: c.isPunct("{") ? parseSelectionSet().selections : null });
    }
    return { selections, endOffset: c.expectPunct("}").end };
  }

  let anonIdx = 1;
  while (c.peek().kind !== "eof") {
    const startTok = c.peek();
    let kind = "query";
    let name = `Operation${anonIdx}`;
    const variables = [];

    if (c.isName("query") || c.isName("mutation")) {
      kind = c.next().value;
      name = c.peek().kind === "name" ? c.next().value : `${kind === "mutation" ? "Mutation" : "Query"}${anonIdx++}`;
      if (c.isPunct("(")) {
        c.next();
        while (!c.isPunct(")") && c.peek().kind !== "eof") {
          c.expectPunct("$");
          const vname = c.expectName(); c.expectPunct(":"); const vtype = c.parseTypeRef();
          if (c.isPunct("=")) { c.next(); c.skipValue(); }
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
    operations.push({ kind, name, variables, selections: body.selections, rawQuery: src.slice(startTok.start, body.endOffset).replace(/\s+/g, " ").trim() });
  }
  return operations;
}

export function generateGraphqlClient(input) {
  const { schema: sdlText, documents, moduleName = "Graphql.Client", realm = "shared" } = input || {};
  if (typeof sdlText !== "string" || !sdlText.trim()) throw new Error("generateGraphqlClient requires non-empty GraphQL SDL 'schema'");
  const parsedSchema = parseGraphqlSchema(sdlText);
  const operations = (Array.isArray(documents) ? documents : [documents || ""])
    .filter((d) => typeof d === "string" && d.trim())
    .flatMap((d) => parseGraphqlDocument(d));

  const usedTypeNames = new Set([...TAUT_RESERVED_TYPES, "GqlLocation", "GqlFieldError", "GqlResponse", "GqlHttpError"]);
  const allocTypeName = (hint) => {
    const base = safeTypeIdent(toPascalCase(hint, "GqlType"));
    let cand = base;
    for (let i = 2; usedTypeNames.has(cand); i++) cand = `${base}${i}`;
    usedTypeNames.add(cand);
    return cand;
  };

  const scalarMap = new Map([["ID", "Text"], ["String", "Text"], ["Int", "Int"], ["Float", "Float64"], ["Boolean", "Bool"]]);
  const customScalarNames = new Map();
  const customScalarDecls = [];
  for (const sc of parsedSchema.scalars) {
    if (scalarMap.has(sc)) continue;
    const tname = allocTypeName(sc);
    customScalarNames.set(sc, tname);
    customScalarDecls.push({ name: tname, lines: [`@derive(Schema)`, `pub opaque type ${tname} = Text`] });
  }

  const enumNames = new Map();
  const enumDecls = [...parsedSchema.enums.entries()].map(([ename, vals]) => {
    const tname = allocTypeName(ename);
    enumNames.set(ename, tname);
    return { name: tname, lines: [`pub type ${tname} =`, ...vals.map((v) => `  | ${toPascalCase(v, "Val")}`)] };
  });

  const inputNames = new Map([...parsedSchema.inputs.keys()].map((iname) => [iname, allocTypeName(iname)]));

  function mapTypeRef(ref) {
    const base = ref.kind === "list"
      ? `Array(${mapTypeRef(ref.elem)})`
      : scalarMap.get(ref.name) || customScalarNames.get(ref.name) || enumNames.get(ref.name) || inputNames.get(ref.name) || "Text";
    return ref.nonNull ? base : `Option(${base})`;
  }

  const inputDecls = [...parsedSchema.inputs.entries()].map(([iname, fields]) => ({
    name: inputNames.get(iname),
    lines: [`pub struct ${inputNames.get(iname)} {`, ...fields.map((f) => `  ${toWireFieldIdent(f.name)}: ${mapTypeRef(f.type)},`), `}`],
  }));

  const opStructDecls = [];
  const opFnDecls = [];
  let hasMutation = false;

  function emitSelectionStruct(structName, parentGqlTypeName, selections) {
    const objFields = parsedSchema.objects.get(parentGqlTypeName);
    if (!objFields) throw new Error(`Unknown GraphQL object type '${parentGqlTypeName}' referenced in selection`);
    const lines = [`pub struct ${structName} {`];
    for (const sel of selections) {
      if (sel.fieldName === "__typename") { lines.push(`  ${toWireFieldIdent(sel.alias)}: Text,`); continue; }
      const fdef = objFields.get(sel.fieldName);
      if (!fdef) throw new Error(`Unknown field '${sel.fieldName}' on GraphQL type '${parentGqlTypeName}'`);
      const resolveFieldType = (ref) => {
        let inner;
        if (ref.kind === "list") inner = `Array(${resolveFieldType(ref.elem)})`;
        else if (sel.selections && parsedSchema.objects.has(ref.name)) {
          inner = allocTypeName(`${structName}${toPascalCase(sel.alias)}`);
          emitSelectionStruct(inner, ref.name, sel.selections);
        } else inner = mapTypeRef({ ...ref, nonNull: true });
        return ref.nonNull ? inner : `Option(${inner})`;
      };
      lines.push(`  ${toWireFieldIdent(sel.alias)}: ${resolveFieldType(fdef.type)},`);
    }
    lines.push(`}`);
    opStructDecls.push({ name: structName, lines });
  }

  for (const op of operations) {
    const isMut = op.kind === "mutation";
    if (isMut) hasMutation = true;
    const opPascal = toPascalCase(op.name, isMut ? "Mutation" : "Query");
    const opSnake = toSnakeCase(op.name, isMut ? "mutation" : "query");
    const dataStructName = allocTypeName(`${opPascal}Data`);
    emitSelectionStruct(dataStructName, isMut ? parsedSchema.mutationType : parsedSchema.queryType, op.selections);

    let varsStructName = null;
    if (op.variables.length > 0) {
      varsStructName = allocTypeName(`${opPascal}Variables`);
      opStructDecls.push({
        name: varsStructName,
        lines: [`pub struct ${varsStructName} {`, ...op.variables.map((v) => `  ${toWireFieldIdent(v.name)}: ${mapTypeRef(v.type)},`), `}`],
      });
    }

    const reqStructName = allocTypeName(`${opPascal}Request`);
    opStructDecls.push({
      name: reqStructName,
      lines: [`pub struct ${reqStructName} {`, `  query: Text,`, `  operationName: Text,`, ...(varsStructName ? [`  variables: ${varsStructName},`] : []), `}`],
    });

    opFnDecls.push({
      name: `decode_${opSnake}_response`,
      lines: [
        `pub fn decode_${opSnake}_response(`,
        `  raw: Text,`,
        `) -> Outcome(GqlResponse(${dataStructName}), Std.Http.HttpError(Never))`,
        `= Std.Http.decode_json(schema: GqlResponse.schema(${dataStructName}.schema), raw: raw)`,
      ],
    });

    const reqFields = `query: "${escapeTautString(op.rawQuery)}", operationName: "${escapeTautString(op.name)}"${varsStructName ? ", variables: variables" : ""}`;
    opFnDecls.push({
      name: opSnake,
      lines: [
        `pub fn ${opSnake}(`,
        `  endpoint: Text,`,
        ...(varsStructName ? [`  variables: ${varsStructName},`] : []),
        ...(isMut ? [`  idempotency_key: Core.Option.Option(Std.Ui.OpKey.OpKey),`] : []),
        `  headers: Array((Text, Text)),`,
        `  timeout_ms: Int,`,
        `) -> Outcome(GqlResponse(${dataStructName}), Std.Http.HttpError(GqlHttpError))`,
        `  uses { Std.Http.HttpClient, Async }`,
        `= {`,
        `  let payload = ${reqStructName} { ${reqFields} }`,
        `  let body_json = Std.Http.encode_json(schema: ${reqStructName}.schema, value: payload)`,
        `  Std.Http.post(url: endpoint, headers: headers, body: Core.Option.Option.Some(body_json), idempotency_key: ${isMut ? "idempotency_key" : "Core.Option.Option.None"}, timeout_ms: timeout_ms, decode: GqlResponse.schema(${dataStructName}.schema), status_err: map_gql_status).await`,
        `}`,
      ],
    });
  }

  const imports = ["Core.Option", "Core.Outcome", "Std.Http", ...(hasMutation ? ["Std.Ui.OpKey"] : [])];
  const allDecls = [...customScalarDecls, ...enumDecls, ...inputDecls, ...opStructDecls];
  const out = [
    `-- Generated from GraphQL SDL + operations by taut-import-openapi (Decision D4: plain .tt + Std.Http)`,
    `module ${moduleName}`,
    `realm ${realm}`,
    "",
    ...imports.map((i) => `import ${i}`),
    "",
    `pub struct GqlLocation {\n  line: Int,\n  column: Int,\n}`,
    "",
    `pub struct GqlFieldError {\n  message: Text,\n  path: Array(Text),\n  locations: Array(GqlLocation),\n}`,
    "",
    `pub struct GqlResponse(a) {\n  data: Option(a),\n  errors: Array(GqlFieldError),\n}`,
    "",
    `pub error GqlHttpError =\n  | BadRequest\n  | Unauthorized\n  | Forbidden\n  | RateLimited\n  | ServerError`,
    ...allDecls.flatMap((d) => ["", ...d.lines]),
    "",
    `fn map_gql_status(\n  code: Int,\n) -> Core.Option.Option(GqlHttpError)\n= if code == 400 {\n  Core.Option.Option.Some(GqlHttpError.BadRequest)\n} else if code == 401 {\n  Core.Option.Option.Some(GqlHttpError.Unauthorized)\n} else if code == 403 {\n  Core.Option.Option.Some(GqlHttpError.Forbidden)\n} else if code == 429 {\n  Core.Option.Option.Some(GqlHttpError.RateLimited)\n} else if code >= 500 {\n  Core.Option.Option.Some(GqlHttpError.ServerError)\n} else {\n  Core.Option.Option.None\n}`,
    ...opFnDecls.flatMap((fn) => ["", ...fn.lines]),
  ];

  return {
    code: `${out.join("\n")}\n`,
    moduleName,
    operations: operations.map((o) => toSnakeCase(o.name)),
    types: ["GqlLocation", "GqlFieldError", "GqlResponse", "GqlHttpError", ...allDecls.map((d) => d.name)],
  };
}

if (typeof process !== "undefined" && process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
  const argv = process.argv.slice(2);
  let schemaPath = "", moduleName = "Graphql.Client", realm = "shared", outPath = "";
  const docPaths = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--schema" && i + 1 < argv.length) schemaPath = argv[++i];
    else if (a === "--query" && i + 1 < argv.length) docPaths.push(argv[++i]);
    else if (a === "--module" && i + 1 < argv.length) moduleName = argv[++i];
    else if (a === "--realm" && i + 1 < argv.length) realm = argv[++i];
    else if (a === "--out" && i + 1 < argv.length) outPath = argv[++i];
    else if (a === "--help" || a === "-h") {
      process.stderr.write("Usage: node packages/taut-import-openapi/import_graphql.mjs --schema <schema.graphql> --query <ops.graphql> [--module <Mod>] [--realm shared|client|server] [--out <file.tt>]\n");
      process.exit(0);
    } else if (!schemaPath) schemaPath = a;
    else docPaths.push(a);
  }
  if (!schemaPath || docPaths.length === 0) {
    process.stderr.write("Error: requires --schema <schema.graphql> and at least one --query <ops.graphql>\n");
    process.exit(2);
  }
  const result = generateGraphqlClient({
    schema: readFileSync(resolve(schemaPath), "utf8"),
    documents: docPaths.map((p) => readFileSync(resolve(p), "utf8")),
    moduleName,
    realm,
  });
  if (outPath) {
    const absOut = resolve(outPath);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, result.code, "utf8");
  } else process.stdout.write(result.code);
}
