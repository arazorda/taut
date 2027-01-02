#!/usr/bin/env node
// OpenAPI 3.1 -> Plain Taut `.tt` + `Std.Http` Client Codegen (`packages/taut-import-openapi/import_openapi.mjs`).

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

const SAFE_INT_MIN = -9007199254740991;
const SAFE_INT_MAX = 9007199254740991;
const HTTP_METHODS = ["get", "post", "put", "patch", "delete"];
const KNOWN_STATUS = {
  400: "BadRequest", 401: "Unauthorized", 402: "PaymentRequired", 403: "Forbidden",
  404: "NotFound", 405: "MethodNotAllowed", 409: "Conflict", 410: "Gone",
  422: "UnprocessableEntity", 429: "RateLimited", 500: "InternalServerError",
  502: "BadGateway", 503: "ServiceUnavailable", 504: "GatewayTimeout",
};

const safeTypeIdent = (name) => (TAUT_RESERVED_TYPES.has(name) ? `${name}Dto` : name);
const splitWords = (raw) => String(raw || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);

function toPascalCase(raw, fallback = "Item") {
  const words = splitWords(raw);
  if (words.length === 0) return fallback;
  const out = words.map((w) => w[0].toUpperCase() + w.slice(1)).join("");
  return /^[0-9]/.test(out) ? `T${out}` : out;
}

function toSnakeCase(raw, fallback = "field") {
  const words = splitWords(raw);
  if (words.length === 0) return fallback;
  let out = words.map((w) => w.toLowerCase()).join("_");
  if (/^[0-9]/.test(out)) out = `f_${out}`;
  return TAUT_KEYWORDS.has(out) ? `${out}_` : out;
}

const toWireIdent = (k) => (/^[a-z_][A-Za-z0-9_]*$/.test(k) && !TAUT_KEYWORDS.has(k) ? k : toSnakeCase(k, "field"));
const escapeTautString = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t");
const clampInt = (n, fallback) => (typeof n === "number" && Number.isFinite(n) ? Math.max(SAFE_INT_MIN, Math.min(SAFE_INT_MAX, Math.trunc(n))) : fallback);

function formatDecimalLiteral(val, scale, isScaledInt = false) {
  const s = String(val ?? "0").trim().replace(/d$/, "");
  const sc = Math.max(0, Number(scale) || 0);
  if (sc === 0) return `${s.split(".")[0]}d`;
  const neg = s.startsWith("-");
  const body = neg ? s.slice(1) : s;
  if (isScaledInt && !body.includes(".") && /^\d+$/.test(body)) {
    const padded = body.padStart(sc + 1, "0");
    return `${neg ? "-" : ""}${padded.slice(0, -sc).replace(/^0+(?=\d)/, "")}.${padded.slice(-sc)}d`;
  }
  const [whole = "0", frac = ""] = body.split(".");
  return `${neg ? "-" : ""}${whole || "0"}.${frac.slice(0, sc).padEnd(sc, "0")}d`;
}

function statusVariantName(code, desc) {
  if (desc && /^[A-Z][A-Za-z0-9_]*$/.test(desc.trim())) return desc.trim();
  if (KNOWN_STATUS[code]) return KNOWN_STATUS[code];
  const cand = desc ? toPascalCase(desc, "") : "";
  return cand && cand.length <= 32 ? cand : `HttpStatus${code}`;
}

function buildSchemaNameMap(schemasObj) {
  const rawNames = Object.keys(schemasObj || {});
  const leafCounts = new Map();
  for (const raw of rawNames) {
    const pascal = toPascalCase(raw.includes(".") ? raw.slice(raw.lastIndexOf(".") + 1) : raw, "Type");
    leafCounts.set(pascal, (leafCounts.get(pascal) || 0) + 1);
  }
  const map = new Map();
  const used = new Set(TAUT_RESERVED_TYPES);
  for (const raw of rawNames) {
    const leaf = raw.includes(".") ? raw.slice(raw.lastIndexOf(".") + 1) : raw;
    let cand = toPascalCase(leaf, "Type");
    if ((leafCounts.get(cand) || 0) > 1) cand = toPascalCase(raw.replace(/\./g, "_"), "Type");
    cand = safeTypeIdent(cand);
    let finalName = cand;
    for (let i = 2; used.has(finalName); i++) finalName = `${cand}${i}`;
    used.add(finalName);
    map.set(raw, finalName);
  }
  return map;
}

const isNullSchema = (sch) => !!sch && typeof sch === "object" && (sch.type === "null" || (Array.isArray(sch.type) && sch.type.length === 1 && sch.type[0] === "null"));

function unwrapNullableSchema(sch) {
  if (!sch || typeof sch !== "object") return { nullable: false, inner: sch };
  if (Array.isArray(sch.type) && sch.type.includes("null")) {
    const nonNull = sch.type.filter((t) => t !== "null");
    if (nonNull.length === 1) return { nullable: true, inner: { ...sch, type: nonNull[0] } };
  }
  if (sch.nullable === true) {
    const { nullable: _, ...rest } = sch;
    return { nullable: true, inner: rest };
  }
  const union = Array.isArray(sch.anyOf) ? sch.anyOf : Array.isArray(sch.oneOf) ? sch.oneOf : null;
  if (union?.length === 2) {
    if (isNullSchema(union[0])) return { nullable: true, inner: union[1] };
    if (isNullSchema(union[1])) return { nullable: true, inner: union[0] };
  }
  return { nullable: false, inner: sch };
}

const isEmptySchema = (sch) => !sch || typeof sch !== "object" || Object.keys(sch).every((k) => k === "description" || k === "title" || k === "example");
// The arms of a type or error as `tautc openapi` describes them: `{ name, fields }`, `{ name, items }` or `{ name }`.
// A Taut error is sent as `{ kind: "Mod.Err.Variant", message, details }`, and any other variant as `{ tag, ... }`.
function taggedArm(arm) {
  if (typeof arm?.const === "string") return { name: arm.const };
  const props = arm?.type === "object" && arm.properties ? arm.properties : {};
  const { tag, kind, value, values, details } = props;
  if (typeof kind?.const === "string" && details) {
    return { name: kind.const.slice(kind.const.lastIndexOf(".") + 1), fields: details.properties, items: details.prefixItems };
  }
  if (typeof tag?.const !== "string") return null;
  const count = Object.keys(props).length;
  if (count === 1) return { name: tag.const };
  if (count === 2 && value) return { name: tag.const, items: [value] };
  if (count === 2 && Array.isArray(values?.prefixItems)) return { name: tag.const, items: values.prefixItems };
  const { tag: _, ...fields } = props;
  return { name: tag.const, fields };
}
function taggedArms(sch) {
  const arms = (Array.isArray(sch?.oneOf) && sch.oneOf.length > 0 ? sch.oneOf : [sch]).map(taggedArm);
  return arms.every(Boolean) ? arms : null;
}
const isTautError = (sch) => typeof (sch?.oneOf?.[0] ?? sch)?.properties?.kind?.const === "string";
// The payload of an `Option`.
function optionPayload(sch) {
  const arms = Array.isArray(sch?.oneOf) && sch.oneOf.length === 2 ? sch.oneOf.map(taggedArm) : [];
  return arms[0]?.name === "None" && arms[1]?.name === "Some" && arms[1].items?.length === 1 ? arms[1].items[0] : null;
}

export function generateOpenApiClient(specInput, options = {}) {
  const spec = typeof specInput === "string" ? JSON.parse(specInput) : specInput;
  if (!spec || typeof spec !== "object") throw new Error("OpenAPI spec must be a JSON object");
  const version = String(spec.openapi || "");
  if (!version.startsWith("3.")) throw new Error(`Unsupported OpenAPI version '${version}' (expected 3.x / 3.1.0)`);

  const moduleName = options.moduleName || `${spec.info?.title ? toPascalCase(spec.info.title, "Api") : "Api"}.Client`;
  const realm = options.realm || "shared";
  const compSchemas = spec.components?.schemas && typeof spec.components.schemas === "object" ? spec.components.schemas : {};
  const schemaNameMap = buildSchemaNameMap(compSchemas);
  const usedTypeNames = new Set([...TAUT_RESERVED_TYPES, ...schemaNameMap.values()]);

  function allocTypeName(hint) {
    const base = safeTypeIdent(toPascalCase(hint, "Dto"));
    let cand = base;
    for (let i = 2; usedTypeNames.has(cand); i++) cand = `${base}${i}`;
    usedTypeNames.add(cand);
    return cand;
  }

  const paths = spec.paths && typeof spec.paths === "object" ? spec.paths : {};
  const errorRefs = new Set();
  const statusVariants = new Map();

  for (const pathItem of Object.values(paths)) {
    if (!pathItem || typeof pathItem !== "object") continue;
    for (const m of HTTP_METHODS) {
      const responses = pathItem[m]?.responses;
      if (!responses || typeof responses !== "object") continue;
      for (const [codeStr, resp] of Object.entries(responses)) {
        const code = Number.parseInt(codeStr, 10);
        if (!Number.isFinite(code) || (code >= 200 && code < 300)) continue;
        if (!statusVariants.has(code)) statusVariants.set(code, statusVariantName(code, resp?.description));
        const body = resp?.content?.["application/json"]?.schema;
        const ref = body?.$ref ?? body?.properties?.error?.$ref;
        if (typeof ref === "string" && ref.startsWith("#/components/schemas/")) {
          errorRefs.add(ref.slice("#/components/schemas/".length));
        }
      }
    }
  }

  const seenVar = new Set();
  for (const [code, vname] of [...statusVariants.entries()].sort((a, b) => a[0] - b[0])) {
    const uniq = seenVar.has(vname) ? `${vname}_${code}` : vname;
    seenVar.add(uniq);
    statusVariants.set(code, uniq);
  }

  const flags = { option: false, text: false, decimal: false, opKey: false, http: false };
  const typeDecls = new Map();
  const liftedStructs = [];

  function resolveSchemaType(sch, hintName, deps) {
    if (isEmptySchema(sch)) return { type: "Unit", isEmpty: true };
    if (typeof sch.$ref === "string" && sch.$ref.startsWith("#/components/schemas/")) {
      const key = sch.$ref.slice("#/components/schemas/".length);
      if (schemaNameMap.has(key)) {
        const tname = schemaNameMap.get(key);
        deps?.add(tname);
        return { type: tname, isEmpty: false };
      }
    }
    const payload = optionPayload(sch);
    const { nullable, inner } = payload ? { nullable: true, inner: payload } : unwrapNullableSchema(sch);
    if (nullable) {
      flags.option = true;
      return { type: `Core.Option.Option(${resolveSchemaType(inner, hintName, deps).type})`, isEmpty: false };
    }
    if (inner["x-taut-secret"] === true && inner["x-taut-inner"]) return resolveSchemaType(inner["x-taut-inner"], hintName, deps);
    if (typeof inner["x-taut-decimal-scale"] === "number") {
      flags.decimal = true;
      return { type: `Decimal53(${inner["x-taut-decimal-scale"]})`, isEmpty: false };
    }
    if (Array.isArray(inner.prefixItems) && inner.prefixItems.length > 1) {
      return { type: `(${inner.prefixItems.map((item, i) => resolveSchemaType(item, `${hintName}${i + 1}`, deps).type).join(", ")})`, isEmpty: false };
    }
    if (inner.type === "array" || inner.items) {
      return { type: `Array(${resolveSchemaType(inner.items, `${hintName}Item`, deps).type})`, isEmpty: false };
    }
    const prim = { integer: "Int", number: "Float64", boolean: "Bool", string: "Text", null: "Unit" }[inner.type];
    if (prim) return { type: prim, isEmpty: false };
    if (inner.type === "object" && inner.properties && typeof inner.properties === "object") {
      const liftedName = allocTypeName(hintName);
      const liftedDeps = new Set();
      liftedStructs.push({ name: liftedName, deps: liftedDeps, lines: emitStructDecl(liftedName, inner, liftedDeps) });
      deps?.add(liftedName);
      return { type: liftedName, isEmpty: false };
    }
    return { type: "Text", isEmpty: false };
  }

  function emitStructDecl(typeName, sch, deps) {
    const entries = Object.entries(sch.properties && typeof sch.properties === "object" ? sch.properties : {});
    if (entries.length === 0) return [`pub struct ${typeName} {`, `  ok: Bool,`, `}`];
    const reqSet = new Set(Array.isArray(sch.required) ? sch.required : []);
    const lines = [`pub struct ${typeName} {`];
    for (const [propKey, propSch] of entries) {
      let fieldType = resolveSchemaType(propSch, `${typeName}${toPascalCase(propKey)}`, deps).type;
      if (!reqSet.has(propKey) && !fieldType.startsWith("Core.Option.Option(")) {
        flags.option = true;
        fieldType = `Core.Option.Option(${fieldType})`;
      }
      lines.push(`  ${toWireIdent(propKey)}: ${fieldType},`);
    }
    lines.push(`}`);
    return lines;
  }

  function emitComponentSchema(rawKey, sch) {
    const typeName = schemaNameMap.get(rawKey);
    const deps = new Set();

    if (typeof sch["x-taut-decimal-scale"] === "number") {
      flags.decimal = true;
      const sc = Math.max(0, Math.trunc(sch["x-taut-decimal-scale"]));
      const minLit = formatDecimalLiteral(sch["x-taut-minimum"] ?? "0", sc, sch["x-taut-minimum"] !== undefined);
      const maxLit = formatDecimalLiteral(sch["x-taut-maximum"] ?? "1000000", sc, sch["x-taut-maximum"] !== undefined);
      return typeDecls.set(typeName, { name: typeName, deps, lines: [`pub domain ${typeName} = Decimal53(${sc}) in ${minLit}..=${maxLit}`] });
    }
    if (sch.type === "integer" && (typeof sch.minimum === "number" || typeof sch.maximum === "number")) {
      return typeDecls.set(typeName, { name: typeName, deps, lines: [`pub domain ${typeName} = Int in ${clampInt(sch.minimum, SAFE_INT_MIN)}..=${clampInt(sch.maximum, SAFE_INT_MAX)}`] });
    }
    if (sch.type === "string" && Array.isArray(sch.enum) && sch.enum.length > 0) {
      const seenV = new Set();
      const lines = [`pub type ${typeName} =`];
      for (const rawVal of sch.enum) {
        let v = toPascalCase(String(rawVal), "Value");
        if (seenV.has(v)) v = `${v}_${seenV.size}`;
        seenV.add(v);
        lines.push(`  | ${v}`);
      }
      return typeDecls.set(typeName, { name: typeName, deps, lines });
    }
    if (sch["x-taut-opaque"] === true || (sch.type === "string" && (typeof sch.minLength === "number" || typeof sch.maxLength === "number"))) {
      const baseType = sch.type === "integer" ? "Int" : sch.type === "boolean" ? "Bool" : "Text";
      const inv = [];
      if (baseType === "Text") {
        if (typeof sch.minLength === "number" && sch.minLength >= 1) {
          flags.text = true;
          inv.push(sch.minLength === 1 && typeof sch.maxLength !== "number" ? "!Text.is_empty(self)" : `Text.utf16_len(self) >= ${Math.trunc(sch.minLength)}`);
        }
        if (typeof sch.maxLength === "number" && sch.maxLength >= 0) {
          flags.text = true;
          inv.push(`Text.utf16_len(self) <= ${Math.trunc(sch.maxLength)}`);
        }
      } else if (baseType === "Int") {
        if (typeof sch.minimum === "number") inv.push(`self >= ${clampInt(sch.minimum, 0)}`);
        if (typeof sch.maximum === "number") inv.push(`self <= ${clampInt(sch.maximum, SAFE_INT_MAX)}`);
      }
      const lines = [`@derive(Schema)`, `pub opaque type ${typeName} = ${baseType}`, ...(inv.length ? [`  invariant ${inv.join(" && ")}`] : [])];
      return typeDecls.set(typeName, { name: typeName, deps, lines });
    }
    const arms = sch.oneOf || isTautError(sch) ? taggedArms(sch) : null;
    if (arms) {
      const leaf = rawKey.includes(".") ? rawKey.slice(rawKey.lastIndexOf(".") + 1) : rawKey;
      const isError = isTautError(sch) || errorRefs.has(rawKey) || /(?:Err|Error)$/.test(leaf);
      const lines = [`${isError ? "pub error" : "pub type"} ${typeName} =`];
      const seenV = new Set();
      for (const { name, fields, items } of arms) {
        let vname = toPascalCase(name, "Variant");
        if (seenV.has(vname)) vname = `${vname}_${seenV.size}`;
        seenV.add(vname);
        const typeOf = (part, hint) => resolveSchemaType(part, `${typeName}${vname}${hint}`, deps).type;
        if (items?.length) lines.push(`  | ${vname}(${items.map((item, i) => typeOf(item, items.length > 1 ? String(i + 1) : "")).join(", ")})`);
        else if (fields && Object.keys(fields).length) lines.push(`  | ${vname} { ${Object.entries(fields).map(([k, f]) => `${toWireIdent(k)}: ${typeOf(f, toPascalCase(k))}`).join(", ")} }`);
        else lines.push(`  | ${vname}`);
      }
      return typeDecls.set(typeName, { name: typeName, deps, lines });
    }
    if (sch.type === "object" || sch.properties) {
      return typeDecls.set(typeName, { name: typeName, deps, lines: emitStructDecl(typeName, sch, deps) });
    }
    typeDecls.set(typeName, { name: typeName, deps, lines: [`@derive(Schema)`, `pub opaque type ${typeName} = ${resolveSchemaType(sch, typeName, deps).type}`] });
  }

  for (const [rawKey, sch] of Object.entries(compSchemas)) emitComponentSchema(rawKey, sch);

  let apiErrorName = options.errorTypeName || "ApiError";
  if (usedTypeNames.has(apiErrorName)) apiErrorName = allocTypeName(`${apiErrorName}Status`);
  else usedTypeNames.add(apiErrorName);
  const sortedStatusEntries = [...statusVariants.entries()].sort((a, b) => a[0] - b[0]);
  if (sortedStatusEntries.length === 0) sortedStatusEntries.push([400, "BadRequest"], [404, "NotFound"], [500, "InternalServerError"]);

  const opFns = [];
  const usedFnNames = new Set();

  for (const [pathTemplate, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== "object") continue;
    const sharedParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];

    for (const method of HTTP_METHODS) {
      const op = pathItem[method];
      if (!op || typeof op !== "object") continue;
      flags.http = flags.option = true;

      const rawOpId = typeof op.operationId === "string" && op.operationId.trim()
        ? (op.operationId.includes(".") ? op.operationId.slice(op.operationId.lastIndexOf(".") + 1) : op.operationId)
        : `${method}_${pathTemplate}`;
      const baseFn = toSnakeCase(rawOpId, "call_endpoint");
      let fnName = baseFn;
      for (let i = 2; usedFnNames.has(fnName); i++) fnName = `${baseFn}_${i}`;
      usedFnNames.add(fnName);

      const paramMeta = new Map();
      for (const p of [...sharedParams, ...(Array.isArray(op.parameters) ? op.parameters : [])]) {
        if (p && typeof p === "object" && typeof p.name === "string") paramMeta.set(`${p.in || "query"}:${p.name}`, p);
      }

      const fnParams = [{ name: "base_url", type: "Text" }];
      const urlParts = ["base_url"];
      const re = /\{([A-Za-z0-9_.-]+)\}|:([A-Za-z_][A-Za-z0-9_]*)/g;
      let last = 0;
      let m;
      while ((m = re.exec(pathTemplate)) !== null) {
        if (m.index > last) urlParts.push(`"${escapeTautString(pathTemplate.slice(last, m.index))}"`);
        const rawParam = m[1] || m[2];
        const ident = toSnakeCase(rawParam, "param");
        const pSch = paramMeta.get(`path:${rawParam}`)?.schema;
        const pType = pSch ? resolveSchemaType(pSch, `${toPascalCase(fnName)}${toPascalCase(rawParam)}`, null).type : "Text";
        fnParams.push({ name: ident, type: pType });
        urlParts.push(pType === "Text" ? ident : `Debug.show(${ident})`);
        last = re.lastIndex;
      }
      if (last < pathTemplate.length) urlParts.push(`"${escapeTautString(pathTemplate.slice(last))}"`);

      const reqBodySchema = op.requestBody?.content?.["application/json"]?.schema;
      let bodyType = null;
      if (method !== "get" && !isEmptySchema(reqBodySchema)) {
        const rb = resolveSchemaType(reqBodySchema, `${toPascalCase(fnName)}Body`, null);
        if (!rb.isEmpty && rb.type !== "Unit") { bodyType = rb.type; fnParams.push({ name: "body", type: bodyType }); }
      }

      const isNonIdemp = method === "post" ? op["x-taut-idempotent"] !== true : (method !== "get" && op["x-taut-idempotent"] === false);
      if (isNonIdemp) {
        flags.opKey = true;
        fnParams.push({ name: "idempotency_key", type: "Core.Option.Option(Std.Ui.OpKey.OpKey)" });
      }
      fnParams.push({ name: "headers", type: "Array((Text, Text))" }, { name: "timeout_ms", type: "Int" });

      const responses = op.responses && typeof op.responses === "object" ? op.responses : {};
      const okCode = Object.keys(responses).map((k) => Number.parseInt(k, 10)).filter((n) => Number.isFinite(n) && n >= 200 && n < 300).sort((a, b) => a - b)[0];
      const okSchema = okCode !== undefined ? responses[String(okCode)]?.content?.["application/json"]?.schema : null;
      const resolvedRet = !isEmptySchema(okSchema)
        ? resolveSchemaType(okSchema, `${toPascalCase(fnName)}Response`, null)
        : { type: "Std.Http.HttpResponse", isEmpty: true };

      const bodyExpr = bodyType ? `Core.Option.Option.Some(Std.Http.encode_json(schema: ${bodyType}.schema, value: body))` : "Core.Option.Option.None";
      const idempExpr = isNonIdemp ? "idempotency_key" : "Core.Option.Option.None";
      const fnLines = [`pub fn ${fnName}(`, ...fnParams.map((p) => `  ${p.name}: ${p.type},`)];

      if (resolvedRet.isEmpty || resolvedRet.type === "Unit") {
        fnLines.push(
          `) -> Outcome(Std.Http.HttpResponse, Std.Http.HttpError(${apiErrorName}))`,
          `  uses { Std.Http.HttpClient, Async }`,
          `= {`,
          `  let url = ${urlParts.join(" ++ ")}`,
          `  match Std.Http.request_raw(method: Std.Http.HttpMethod.${toPascalCase(method)}, url: url, headers: headers, body: ${bodyExpr}, idempotency_key: ${idempExpr}, timeout_ms: timeout_ms).await {`,
          `    Ok(resp) => if resp.status >= 200 && resp.status < 300 {`,
          `      Ok(resp)`,
          `    } else {`,
          `      match map_api_status(resp.status) {`,
          `        Core.Option.Option.Some(err) => Fail(Std.Http.HttpError.Status { code: resp.status, err: err }),`,
          `        Core.Option.Option.None => Fail(Std.Http.HttpError.UnexpectedStatus(resp.status)),`,
          `      }`,
          `    },`,
          `    Fail(err) => match err {`,
          `      Std.Http.HttpError.Transport(msg) => Fail(Std.Http.HttpError.Transport(msg)),`,
          `      Std.Http.HttpError.Timeout => Fail(Std.Http.HttpError.Timeout),`,
          `      Std.Http.HttpError.UnexpectedStatus(c) => Fail(Std.Http.HttpError.UnexpectedStatus(c)),`,
          `      Std.Http.HttpError.MalformedJson(msg) => Fail(Std.Http.HttpError.MalformedJson(msg)),`,
          `      Std.Http.HttpError.SchemaMismatch(msg) => Fail(Std.Http.HttpError.SchemaMismatch(msg)),`,
          `      Std.Http.HttpError.Status { code, .. } => Fail(Std.Http.HttpError.UnexpectedStatus(code)),`,
          `    },`,
          `  }`,
          `}`,
        );
      } else {
        const retType = resolvedRet.type;
        const schemaExpr = retType.startsWith("Array(") && retType.endsWith(")")
          ? `Array.schema(${retType.slice(6, -1)}.schema)`
          : retType.startsWith("Core.Option.Option(") && retType.endsWith(")")
          ? `Core.Option.Option.schema(${retType.slice(19, -1)}.schema)`
          : `${retType}.schema`;
        const call = method === "get"
          ? `Std.Http.get(url: url, headers: headers, timeout_ms: timeout_ms, decode: ${schemaExpr}, status_err: map_api_status).await`
          : `Std.Http.${method}(url: url, headers: headers, body: ${bodyExpr}, idempotency_key: ${idempExpr}, timeout_ms: timeout_ms, decode: ${schemaExpr}, status_err: map_api_status).await`;
        fnLines.push(
          `) -> Outcome(${retType}, Std.Http.HttpError(${apiErrorName}))`,
          `  uses { Std.Http.HttpClient, Async }`,
          `= {`,
          `  let url = ${urlParts.join(" ++ ")}`,
          `  ${call}`,
          `}`,
        );
      }
      opFns.push({ name: fnName, lines: fnLines });
    }
  }

  for (const ls of liftedStructs) if (!typeDecls.has(ls.name)) typeDecls.set(ls.name, ls);

  const orderedTypes = [];
  const visited = new Set();
  const visiting = new Set();
  const visitType = (name) => {
    if (visited.has(name) || visiting.has(name) || !typeDecls.has(name)) return;
    visiting.add(name);
    for (const d of typeDecls.get(name).deps) visitType(d);
    visiting.delete(name);
    visited.add(name);
    orderedTypes.push(typeDecls.get(name));
  };
  for (const name of typeDecls.keys()) visitType(name);

  const imports = [
    flags.decimal && "Core.Decimal",
    flags.option && "Core.Option",
    flags.http && "Core.Outcome",
    flags.text && "Core.Text",
    flags.http && "Std.Http",
    flags.opKey && "Std.Ui.OpKey",
  ].filter(Boolean);

  const out = [
    `-- Generated from OpenAPI ${version} by taut-import-openapi (Decision D4: plain .tt + Std.Http)`,
    `module ${moduleName}`,
    `realm ${realm}`,
    ...(imports.length ? ["", ...imports.map((i) => `import ${i}`)] : []),
  ];
  for (const decl of orderedTypes) out.push("", ...decl.lines);

  if (opFns.length > 0) {
    out.push("", `pub error ${apiErrorName} =`, ...sortedStatusEntries.map(([, v]) => `  | ${v}`), "", `fn map_api_status(`, `  code: Int,`, `) -> Core.Option.Option(${apiErrorName})`);
    sortedStatusEntries.forEach(([code, vname], i) => {
      out.push(`${i === 0 ? "= if" : "} else if"} code == ${code} {`, `  Core.Option.Option.Some(${apiErrorName}.${vname})`);
    });
    out.push(`} else {`, `  Core.Option.Option.None`, `}`);
    for (const fn of opFns) out.push("", ...fn.lines);
  }

  return { code: `${out.join("\n")}\n`, moduleName, schemas: orderedTypes.map((t) => t.name), operations: opFns.map((f) => f.name) };
}

if (typeof process !== "undefined" && process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) {
  const argv = process.argv.slice(2);
  let specPath = "", moduleName = "", realm = "shared", outPath = "";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--module" && i + 1 < argv.length) moduleName = argv[++i];
    else if (a === "--realm" && i + 1 < argv.length) realm = argv[++i];
    else if (a === "--out" && i + 1 < argv.length) outPath = argv[++i];
    else if (a === "--help" || a === "-h") {
      process.stderr.write("Usage: node packages/taut-import-openapi/import_openapi.mjs <openapi.json> [--module <Mod>] [--realm shared|client|server] [--out <file.tt>]\n");
      process.exit(0);
    } else if (!specPath) specPath = a;
  }
  if (!specPath) { process.stderr.write("Error: missing OpenAPI 3.1 JSON path\n"); process.exit(2); }
  const result = generateOpenApiClient(readFileSync(resolve(specPath), "utf8"), { moduleName: moduleName || undefined, realm });
  if (outPath) {
    const absOut = resolve(outPath);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, result.code, "utf8");
  } else process.stdout.write(result.code);
}
