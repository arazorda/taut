#!/usr/bin/env node
/**
 * OpenAPI 3.1 -> Plain Taut `.tt` + `Std.Http` Client Codegen
 * (`packages/taut-import-openapi/import_openapi.mjs`)
 *
 * Implements RFC-0001 §6.2 & Decision D4:
 *   - Parses any OpenAPI 3.1 JSON spec (including specs emitted directly by `tautc __openapi`!)
 *   - Generates idiomatic, `tautc fmt --check` & `tautc check`-clean `.tt` modules containing:
 *       * `pub domain`s for bounded integers and scaled decimals
 *       * `@derive(Schema) pub opaque type`s for bounded strings / nominal opaques
 *       * `pub struct`s for object schemas (including lifted nested inline objects)
 *       * `pub type` ADTs for string enums & tagged `oneOf` unions
 *       * `pub error` ADTs for error schemas & non-2xx HTTP status mappings
 *       * Typed `Std.Http` client functions (`get` / `post` / `put` / `patch` / `delete`)
 *         with `idempotency_key: Core.Option.Option(Std.Ui.OpKey.OpKey)` on non-idempotent POSTs,
 *         exhaustive `Std.Http.HttpError(<ApiError>)`, and `timeout_ms: Int`
 *   - ZERO `foreign remote fn` syntax! ZERO external npm dependencies!
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);

// Exact hard keywords from `compiler/pkg/taut_syntax/src/token.blood` (contextual words like
// `status`, `auth`, `http`, `view`, `app`, `level` are valid struct field names on the wire).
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

const SAFE_INT_MIN = -9007199254740991;
const SAFE_INT_MAX = 9007199254740991;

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
  let out = words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join("");
  if (/^[0-9]/.test(out)) out = `T${out}`;
  return out;
}

function toSnakeCase(raw, fallback = "field") {
  const words = splitWords(raw);
  if (words.length === 0) return fallback;
  let out = words.map((w) => w.toLowerCase()).join("_");
  if (/^[0-9]/.test(out)) out = `f_${out}`;
  if (TAUT_KEYWORDS.has(out)) out = `${out}_`;
  return out;
}

function escapeTautString(s) {
  return String(s ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

function formatDecimalLiteral(val, scale, isScaledInt = false) {
  const s = String(val ?? "0").trim().replace(/d$/, "");
  const sc = Math.max(0, Number(scale) || 0);
  if (sc === 0) {
    return `${s.split(".")[0]}d`;
  }
  const neg = s.startsWith("-");
  const body = neg ? s.slice(1) : s;
  if (isScaledInt && !body.includes(".") && /^\d+$/.test(body)) {
    const padded = body.padStart(sc + 1, "0");
    const whole = padded.slice(0, padded.length - sc).replace(/^0+(?=\d)/, "");
    const frac = padded.slice(padded.length - sc);
    return `${neg ? "-" : ""}${whole}.${frac}d`;
  }
  const parts = body.split(".");
  const whole = parts[0] || "0";
  const frac = (parts[1] || "").slice(0, sc).padEnd(sc, "0");
  return `${neg ? "-" : ""}${whole}.${frac}d`;
}

function clampInt(n, fallback) {
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  const t = Math.trunc(n);
  if (t < SAFE_INT_MIN) return SAFE_INT_MIN;
  if (t > SAFE_INT_MAX) return SAFE_INT_MAX;
  return t;
}

function statusVariantName(code, desc) {
  const known = {
    400: "BadRequest",
    401: "Unauthorized",
    402: "PaymentRequired",
    403: "Forbidden",
    404: "NotFound",
    405: "MethodNotAllowed",
    409: "Conflict",
    410: "Gone",
    422: "UnprocessableEntity",
    429: "RateLimited",
    500: "InternalServerError",
    502: "BadGateway",
    503: "ServiceUnavailable",
    504: "GatewayTimeout",
  };
  if (desc && /^[A-Z][A-Za-z0-9_]*$/.test(desc.trim())) {
    return desc.trim();
  }
  if (known[code]) return known[code];
  if (desc) {
    const cand = toPascalCase(desc, "");
    if (cand && cand.length <= 32) return cand;
  }
  return `HttpStatus${code}`;
}

/**
 * Normalizes a component schema key (including dotted `tautc __openapi` keys like
 * `"Tasks.Api.Task"`) to a unique Taut UpperIdent type name.
 */
function buildSchemaNameMap(schemasObj) {
  const rawNames = Object.keys(schemasObj || {});
  const leafCounts = new Map();
  for (const raw of rawNames) {
    const leaf = raw.includes(".") ? raw.slice(raw.lastIndexOf(".") + 1) : raw;
    const pascal = toPascalCase(leaf, "Type");
    leafCounts.set(pascal, (leafCounts.get(pascal) || 0) + 1);
  }
  const map = new Map();
  const used = new Set(TAUT_RESERVED_TYPES);
  for (const raw of rawNames) {
    const leaf = raw.includes(".") ? raw.slice(raw.lastIndexOf(".") + 1) : raw;
    let cand = toPascalCase(leaf, "Type");
    if ((leafCounts.get(cand) || 0) > 1) {
      cand = toPascalCase(raw.replace(/\./g, "_"), "Type");
    }
    cand = safeTypeIdent(cand);
    let finalName = cand;
    let suffix = 2;
    while (used.has(finalName)) {
      finalName = `${cand}${suffix++}`;
    }
    used.add(finalName);
    map.set(raw, finalName);
  }
  return map;
}

function isNullSchema(sch) {
  if (!sch || typeof sch !== "object") return false;
  if (sch.type === "null") return true;
  if (Array.isArray(sch.type) && sch.type.length === 1 && sch.type[0] === "null") return true;
  return false;
}

function unwrapNullableSchema(sch) {
  if (!sch || typeof sch !== "object") return { nullable: false, inner: sch };
  if (Array.isArray(sch.type) && sch.type.includes("null")) {
    const nonNull = sch.type.filter((t) => t !== "null");
    if (nonNull.length === 1) {
      return { nullable: true, inner: { ...sch, type: nonNull[0] } };
    }
  }
  if (sch.nullable === true) {
    const copy = { ...sch };
    delete copy.nullable;
    return { nullable: true, inner: copy };
  }
  const union = Array.isArray(sch.anyOf) ? sch.anyOf : Array.isArray(sch.oneOf) ? sch.oneOf : null;
  if (union && union.length === 2) {
    if (isNullSchema(union[0])) return { nullable: true, inner: union[1] };
    if (isNullSchema(union[1])) return { nullable: true, inner: union[0] };
  }
  return { nullable: false, inner: sch };
}

function isEmptySchema(sch) {
  if (!sch || typeof sch !== "object") return true;
  const keys = Object.keys(sch).filter((k) => k !== "description" && k !== "title" && k !== "example");
  return keys.length === 0;
}

function isTaggedOneOf(sch) {
  if (!sch || !Array.isArray(sch.oneOf) || sch.oneOf.length === 0) return false;
  return sch.oneOf.every((arm) => {
    if (!arm || typeof arm !== "object") return false;
    if (typeof arm.const === "string") return true;
    if (arm.type === "object" && arm.properties && arm.properties.tag && typeof arm.properties.tag.const === "string") {
      return true;
    }
    return false;
  });
}

function isErrorSchemaKey(rawKey, errorRefs) {
  if (errorRefs.has(rawKey)) return true;
  const leaf = rawKey.includes(".") ? rawKey.slice(rawKey.lastIndexOf(".") + 1) : rawKey;
  return /(?:Err|Error)$/.test(leaf);
}

/**
 * Generates an idiomatic, `tautc fmt --check` & `tautc check`-clean `.tt` module
 * from an OpenAPI 3.1 JSON spec object or JSON string.
 *
 * @param {string | object} specInput - OpenAPI 3.1 JSON string or parsed object
 * @param {object} [options]
 * @param {string} [options.moduleName] - Taut module name (e.g. `"Pets.Client"`)
 * @param {"shared" | "client" | "server"} [options.realm] - Module realm (default `"shared"`)
 * @param {string} [options.errorTypeName] - Name of generated HTTP error ADT (default `"ApiError"`)
 * @returns {{ code: string, moduleName: string, schemas: string[], operations: string[] }}
 */
export function generateOpenApiClient(specInput, options = {}) {
  const spec = typeof specInput === "string" ? JSON.parse(specInput) : specInput;
  if (!spec || typeof spec !== "object") {
    throw new Error("OpenAPI spec must be a JSON object");
  }
  const version = String(spec.openapi || "");
  if (!version.startsWith("3.")) {
    throw new Error(`Unsupported OpenAPI version '${version}' (expected 3.x / 3.1.0)`);
  }

  const infoTitle = spec.info?.title ? toPascalCase(spec.info.title, "Api") : "Api";
  const moduleName = options.moduleName || `${infoTitle}.Client`;
  const realm = options.realm || "shared";

  const compSchemas = spec.components?.schemas && typeof spec.components.schemas === "object"
    ? spec.components.schemas
    : {};
  const schemaNameMap = buildSchemaNameMap(compSchemas);
  const usedTypeNames = new Set([...TAUT_RESERVED_TYPES, ...schemaNameMap.values()]);

  function allocTypeName(hint) {
    const base = safeTypeIdent(toPascalCase(hint, "Dto"));
    let cand = base;
    let i = 2;
    while (usedTypeNames.has(cand)) {
      cand = `${base}${i++}`;
    }
    usedTypeNames.add(cand);
    return cand;
  }

  const paths = spec.paths && typeof spec.paths === "object" ? spec.paths : {};

  // Track which component schemas are referenced as error responses.
  const errorRefs = new Set();
  const statusVariants = new Map(); // code -> variantName

  const HTTP_METHODS = ["get", "post", "put", "patch", "delete"];
  for (const [, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== "object") continue;
    for (const m of HTTP_METHODS) {
      const op = pathItem[m];
      if (!op || typeof op !== "object") continue;
      const responses = op.responses && typeof op.responses === "object" ? op.responses : {};
      for (const [codeStr, resp] of Object.entries(responses)) {
        const code = Number.parseInt(codeStr, 10);
        if (!Number.isFinite(code) || (code >= 200 && code < 300)) continue;
        if (!statusVariants.has(code)) {
          statusVariants.set(code, statusVariantName(code, resp?.description));
        }
        const ref = resp?.content?.["application/json"]?.schema?.$ref;
        if (typeof ref === "string" && ref.startsWith("#/components/schemas/")) {
          errorRefs.add(ref.slice("#/components/schemas/".length));
        }
      }
    }
  }

  // Ensure unique variant names across all status codes.
  {
    const seenVar = new Set();
    for (const [code, vname] of [...statusVariants.entries()].sort((a, b) => a[0] - b[0])) {
      let uniq = vname;
      if (seenVar.has(uniq)) uniq = `${vname}_${code}`;
      seenVar.add(uniq);
      statusVariants.set(code, uniq);
    }
  }

  let needsCoreOption = false;
  let needsCoreText = false;
  let needsCoreDecimal = false;
  let needsOpKey = false;
  let needsHttp = false;

  // Collected declarations: { name, deps: Set<string>, lines: string[] }
  const typeDecls = new Map();
  const liftedStructs = [];

  function resolveRefKey(ref) {
    const prefix = "#/components/schemas/";
    if (typeof ref === "string" && ref.startsWith(prefix)) {
      return ref.slice(prefix.length);
    }
    return null;
  }

  function resolveSchemaType(sch, hintName, deps) {
    if (!sch || typeof sch !== "object" || isEmptySchema(sch)) {
      return { type: "Unit", isEmpty: true };
    }

    if (typeof sch.$ref === "string") {
      const key = resolveRefKey(sch.$ref);
      if (key && schemaNameMap.has(key)) {
        const tname = schemaNameMap.get(key);
        if (deps) deps.add(tname);
        return { type: tname, isEmpty: false };
      }
    }

    const { nullable, inner } = unwrapNullableSchema(sch);
    if (nullable) {
      needsCoreOption = true;
      const resolved = resolveSchemaType(inner, hintName, deps);
      return { type: `Core.Option.Option(${resolved.type})`, isEmpty: false };
    }

    if (inner["x-taut-secret"] === true && inner["x-taut-inner"]) {
      return resolveSchemaType(inner["x-taut-inner"], hintName, deps);
    }

    if (typeof inner["x-taut-decimal-scale"] === "number") {
      needsCoreDecimal = true;
      return { type: `Decimal53(${inner["x-taut-decimal-scale"]})`, isEmpty: false };
    }

    if (inner.type === "array" || inner.items) {
      const elem = resolveSchemaType(inner.items, `${hintName}Item`, deps);
      return { type: `Array(${elem.type})`, isEmpty: false };
    }

    if (inner.type === "integer") return { type: "Int", isEmpty: false };
    if (inner.type === "number") return { type: "Float64", isEmpty: false };
    if (inner.type === "boolean") return { type: "Bool", isEmpty: false };
    if (inner.type === "string") return { type: "Text", isEmpty: false };
    if (inner.type === "null") return { type: "Unit", isEmpty: false };

    if (inner.type === "object" && inner.properties && typeof inner.properties === "object") {
      const liftedName = allocTypeName(hintName);
      const liftedDeps = new Set();
      const lines = emitStructDecl(liftedName, inner, liftedDeps);
      liftedStructs.push({ name: liftedName, deps: liftedDeps, lines });
      if (deps) deps.add(liftedName);
      return { type: liftedName, isEmpty: false };
    }

    return { type: "Text", isEmpty: false };
  }

  function emitStructDecl(typeName, sch, deps) {
    const props = sch.properties && typeof sch.properties === "object" ? sch.properties : {};
    const requiredSet = new Set(Array.isArray(sch.required) ? sch.required : []);
    const entries = Object.entries(props);
    if (entries.length === 0) {
      return [`pub struct ${typeName} {`, `  ok: Bool,`, `}`];
    }
    const lines = [`pub struct ${typeName} {`];
    for (const [propKey, propSch] of entries) {
      const fieldName = toSnakeCase(propKey, "field");
      // Keep exact wire key name when it is already a valid Taut lower_ident so `<Type>.schema` matches JSON keys.
      const wireIdent = /^[a-z_][A-Za-z0-9_]*$/.test(propKey) && !TAUT_KEYWORDS.has(propKey)
        ? propKey
        : fieldName;
      const isReq = requiredSet.has(propKey);
      const resolved = resolveSchemaType(propSch, `${typeName}${toPascalCase(propKey)}`, deps);
      let fieldType = resolved.type;
      if (!isReq && !fieldType.startsWith("Core.Option.Option(")) {
        needsCoreOption = true;
        fieldType = `Core.Option.Option(${fieldType})`;
      }
      lines.push(`  ${wireIdent}: ${fieldType},`);
    }
    lines.push(`}`);
    return lines;
  }

  function emitComponentSchema(rawKey, sch) {
    const typeName = schemaNameMap.get(rawKey);
    const deps = new Set();

    // 1. Scaled decimal domain (`x-taut-decimal-scale`)
    if (typeof sch["x-taut-decimal-scale"] === "number") {
      needsCoreDecimal = true;
      const sc = Math.max(0, Math.trunc(sch["x-taut-decimal-scale"]));
      const hasMin = sch["x-taut-minimum"] !== undefined;
      const hasMax = sch["x-taut-maximum"] !== undefined;
      const minLit = formatDecimalLiteral(sch["x-taut-minimum"] ?? "0", sc, hasMin);
      const maxLit = formatDecimalLiteral(sch["x-taut-maximum"] ?? "1000000", sc, hasMax);
      typeDecls.set(typeName, {
        name: typeName,
        deps,
        lines: [`pub domain ${typeName} = Decimal53(${sc}) in ${minLit}..=${maxLit}`],
      });
      return;
    }

    // 2. Bounded integer domain (`type: "integer"` with `minimum`/`maximum`)
    if (
      sch.type === "integer" &&
      (typeof sch.minimum === "number" || typeof sch.maximum === "number")
    ) {
      const lo = clampInt(sch.minimum, SAFE_INT_MIN);
      const hi = clampInt(sch.maximum, SAFE_INT_MAX);
      typeDecls.set(typeName, {
        name: typeName,
        deps,
        lines: [`pub domain ${typeName} = Int in ${lo}..=${hi}`],
      });
      return;
    }

    // 3. String enum -> unit ADT
    if (sch.type === "string" && Array.isArray(sch.enum) && sch.enum.length > 0) {
      const lines = [`pub type ${typeName} =`];
      const seenV = new Set();
      for (const rawVal of sch.enum) {
        let v = toPascalCase(String(rawVal), "Value");
        if (seenV.has(v)) v = `${v}_${seenV.size}`;
        seenV.add(v);
        lines.push(`  | ${v}`);
      }
      typeDecls.set(typeName, { name: typeName, deps, lines });
      return;
    }

    // 4. Bounded string or explicit `x-taut-opaque` -> `@derive(Schema) pub opaque type`
    if (
      sch["x-taut-opaque"] === true ||
      (sch.type === "string" &&
        (typeof sch.minLength === "number" || typeof sch.maxLength === "number"))
    ) {
      const baseType =
        sch.type === "integer"
          ? "Int"
          : sch.type === "boolean"
            ? "Bool"
            : "Text";
      const invParts = [];
      if (baseType === "Text") {
        if (typeof sch.minLength === "number" && sch.minLength >= 1) {
          needsCoreText = true;
          if (sch.minLength === 1 && typeof sch.maxLength !== "number") {
            invParts.push("!Text.is_empty(self)");
          } else {
            invParts.push(`Text.utf16_len(self) >= ${Math.trunc(sch.minLength)}`);
          }
        }
        if (typeof sch.maxLength === "number" && sch.maxLength >= 0) {
          needsCoreText = true;
          invParts.push(`Text.utf16_len(self) <= ${Math.trunc(sch.maxLength)}`);
        }
      } else if (baseType === "Int") {
        if (typeof sch.minimum === "number") invParts.push(`self >= ${clampInt(sch.minimum, 0)}`);
        if (typeof sch.maximum === "number") invParts.push(`self <= ${clampInt(sch.maximum, SAFE_INT_MAX)}`);
      }
      const lines = [`@derive(Schema)`, `pub opaque type ${typeName} = ${baseType}`];
      if (invParts.length > 0) {
        lines.push(`  invariant ${invParts.join(" && ")}`);
      }
      typeDecls.set(typeName, { name: typeName, deps, lines });
      return;
    }

    // 5. Tagged `oneOf` union or error ADT
    if (isTaggedOneOf(sch)) {
      const isErr = isErrorSchemaKey(rawKey, errorRefs);
      const kw = isErr ? "pub error" : "pub type";
      const lines = [`${kw} ${typeName} =`];
      const seenV = new Set();
      for (const arm of sch.oneOf) {
        const rawTag = typeof arm.const === "string" ? arm.const : arm.properties.tag.const;
        let vname = toPascalCase(rawTag, "Variant");
        if (seenV.has(vname)) vname = `${vname}_${seenV.size}`;
        seenV.add(vname);
        if (typeof arm.const === "string") {
          lines.push(`  | ${vname}`);
          continue;
        }
        const props = arm.properties || {};
        const otherKeys = Object.keys(props).filter((k) => k !== "tag");
        if (otherKeys.length === 0) {
          lines.push(`  | ${vname}`);
        } else if (otherKeys.length === 1 && otherKeys[0] === "value") {
          const valTy = resolveSchemaType(props.value, `${typeName}${vname}`, deps).type;
          lines.push(`  | ${vname}(${valTy})`);
        } else {
          const flds = otherKeys.map((k) => {
            const wireIdent = /^[a-z_][A-Za-z0-9_]*$/.test(k) && !TAUT_KEYWORDS.has(k) ? k : toSnakeCase(k);
            const fty = resolveSchemaType(props[k], `${typeName}${vname}${toPascalCase(k)}`, deps).type;
            return `${wireIdent}: ${fty}`;
          });
          lines.push(`  | ${vname} { ${flds.join(", ")} }`);
        }
      }
      typeDecls.set(typeName, { name: typeName, deps, lines });
      return;
    }

    // 6. Object struct
    if (sch.type === "object" || sch.properties) {
      const lines = emitStructDecl(typeName, sch, deps);
      typeDecls.set(typeName, { name: typeName, deps, lines });
      return;
    }

    // 7. Plain primitive alias -> `@derive(Schema) pub opaque type`
    const resolved = resolveSchemaType(sch, typeName, deps);
    typeDecls.set(typeName, {
      name: typeName,
      deps,
      lines: [`@derive(Schema)`, `pub opaque type ${typeName} = ${resolved.type}`],
    });
  }

  for (const [rawKey, sch] of Object.entries(compSchemas)) {
    emitComponentSchema(rawKey, sch);
  }
  for (const ls of liftedStructs) {
    if (!typeDecls.has(ls.name)) {
      typeDecls.set(ls.name, ls);
    }
  }

  // Generate unified HTTP API Error ADT for non-2xx status codes.
  let apiErrorName = options.errorTypeName || "ApiError";
  if (usedTypeNames.has(apiErrorName)) {
    apiErrorName = allocTypeName(`${apiErrorName}Status`);
  } else {
    usedTypeNames.add(apiErrorName);
  }
  const sortedStatusEntries = [...statusVariants.entries()].sort((a, b) => a[0] - b[0]);
  if (sortedStatusEntries.length === 0) {
    sortedStatusEntries.push([400, "BadRequest"], [404, "NotFound"], [500, "InternalServerError"]);
  }

  // Process path operations into typed Std.Http functions.
  const opFns = [];
  const usedFnNames = new Set();

  function allocFnName(hint) {
    const base = toSnakeCase(hint, "call_endpoint");
    let cand = base;
    let i = 2;
    while (usedFnNames.has(cand)) {
      cand = `${base}_${i++}`;
    }
    usedFnNames.add(cand);
    return cand;
  }

  function extractPathSegments(pathTemplate) {
    // Supports BOTH standard OpenAPI `{param}` AND tautc `:param` segments!
    const segments = [];
    const paramNames = [];
    const re = /\{([A-Za-z0-9_.-]+)\}|:([A-Za-z_][A-Za-z0-9_]*)/g;
    let last = 0;
    let m;
    while ((m = re.exec(pathTemplate)) !== null) {
      if (m.index > last) {
        segments.push({ kind: "lit", value: pathTemplate.slice(last, m.index) });
      }
      const rawParam = m[1] || m[2];
      const ident = toSnakeCase(rawParam, "param");
      segments.push({ kind: "param", raw: rawParam, ident });
      paramNames.push({ raw: rawParam, ident });
      last = re.lastIndex;
    }
    if (last < pathTemplate.length) {
      segments.push({ kind: "lit", value: pathTemplate.slice(last) });
    }
    return { segments, paramNames };
  }

  for (const [pathTemplate, pathItem] of Object.entries(paths)) {
    if (!pathItem || typeof pathItem !== "object") continue;
    const sharedParams = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];

    for (const method of HTTP_METHODS) {
      const op = pathItem[method];
      if (!op || typeof op !== "object") continue;

      needsHttp = true;
      needsCoreOption = true;

      const rawOpId =
        typeof op.operationId === "string" && op.operationId.trim()
          ? op.operationId.includes(".")
            ? op.operationId.slice(op.operationId.lastIndexOf(".") + 1)
            : op.operationId
          : `${method}_${pathTemplate}`;
      const fnName = allocFnName(rawOpId);

      const allParams = [...sharedParams, ...(Array.isArray(op.parameters) ? op.parameters : [])];
      const paramMeta = new Map();
      for (const p of allParams) {
        if (p && typeof p === "object" && typeof p.name === "string") {
          paramMeta.set(`${p.in || "query"}:${p.name}`, p);
        }
      }

      const { segments, paramNames } = extractPathSegments(pathTemplate);
      const fnParams = [{ name: "base_url", type: "Text" }];
      const pathParamTypes = new Map();

      for (const pp of paramNames) {
        const meta = paramMeta.get(`path:${pp.raw}`);
        const pSch = meta?.schema;
        let pType = "Text";
        if (pSch) {
          const r = resolveSchemaType(pSch, `${toPascalCase(fnName)}${toPascalCase(pp.raw)}`, null);
          pType = r.type;
        }
        pathParamTypes.set(pp.ident, pType);
        fnParams.push({ name: pp.ident, type: pType });
      }

      // Request body (for post/put/patch/delete)
      const reqBodySchema = op.requestBody?.content?.["application/json"]?.schema;
      let bodyType = null;
      if (method !== "get" && reqBodySchema && !isEmptySchema(reqBodySchema)) {
        const resolvedBody = resolveSchemaType(reqBodySchema, `${toPascalCase(fnName)}Body`, null);
        if (!resolvedBody.isEmpty && resolvedBody.type !== "Unit") {
          bodyType = resolvedBody.type;
          fnParams.push({ name: "body", type: bodyType });
        }
      }

      // Non-idempotent POST (and non-idempotent mutating methods) require `idempotency_key: Option(OpKey)`
      const isNonIdemp =
        method === "post"
          ? op["x-taut-idempotent"] !== true
          : method === "put" || method === "patch" || method === "delete"
            ? op["x-taut-idempotent"] === false
            : false;
      if (isNonIdemp) {
        needsOpKey = true;
        fnParams.push({ name: "idempotency_key", type: "Core.Option.Option(Std.Ui.OpKey.OpKey)" });
      }

      fnParams.push({ name: "headers", type: "Array((Text, Text))" });
      fnParams.push({ name: "timeout_ms", type: "Int" });

      // Success response (first 2xx code)
      const responses = op.responses && typeof op.responses === "object" ? op.responses : {};
      const okCodes = Object.keys(responses)
        .map((k) => Number.parseInt(k, 10))
        .filter((n) => Number.isFinite(n) && n >= 200 && n < 300)
        .sort((a, b) => a - b);
      const okResp = okCodes.length > 0 ? responses[String(okCodes[0])] : null;
      const okSchema = okResp?.content?.["application/json"]?.schema;
      const resolvedRet =
        okSchema && !isEmptySchema(okSchema)
          ? resolveSchemaType(okSchema, `${toPascalCase(fnName)}Response`, null)
          : { type: "Std.Http.HttpResponse", isEmpty: true };

      // Build URL concatenation expression
      const urlParts = ["base_url"];
      for (const seg of segments) {
        if (seg.kind === "lit") {
          urlParts.push(`"${escapeTautString(seg.value)}"`);
        } else {
          const pty = pathParamTypes.get(seg.ident) || "Text";
          if (pty === "Text") {
            urlParts.push(seg.ident);
          } else {
            urlParts.push(`Debug.show(${seg.ident})`);
          }
        }
      }
      const urlExpr = urlParts.join(" ++ ");

      // Build body expression
      const bodyExpr = bodyType
        ? `Core.Option.Option.Some(Std.Http.encode_json(schema: ${bodyType}.schema, value: body))`
        : "Core.Option.Option.None";
      const idempExpr = isNonIdemp ? "idempotency_key" : "Core.Option.Option.None";

      const fnLines = [];
      fnLines.push(`pub fn ${fnName}(`);
      for (const p of fnParams) {
        fnLines.push(`  ${p.name}: ${p.type},`);
      }
      if (resolvedRet.isEmpty || resolvedRet.type === "Unit") {
        fnLines.push(`) -> Outcome(Std.Http.HttpResponse, Std.Http.HttpError(${apiErrorName}))`);
        fnLines.push(`  uses { Std.Http.HttpClient, Async }`);
        const methodEnum = `Std.Http.HttpMethod.${toPascalCase(method)}`;
        fnLines.push(`= {`);
        fnLines.push(`  let url = ${urlExpr}`);
        fnLines.push(
          `  match Std.Http.request_raw(method: ${methodEnum}, url: url, headers: headers, body: ${bodyExpr}, idempotency_key: ${idempExpr}, timeout_ms: timeout_ms).await {`,
        );
        fnLines.push(`    Ok(resp) => if resp.status >= 200 && resp.status < 300 {`);
        fnLines.push(`      Ok(resp)`);
        fnLines.push(`    } else {`);
        fnLines.push(`      match map_api_status(resp.status) {`);
        fnLines.push(`        Core.Option.Option.Some(err) => Fail(Std.Http.HttpError.Status { code: resp.status, err: err }),`);
        fnLines.push(`        Core.Option.Option.None => Fail(Std.Http.HttpError.UnexpectedStatus(resp.status)),`);
        fnLines.push(`      }`);
        fnLines.push(`    },`);
        fnLines.push(`    Fail(err) => match err {`);
        fnLines.push(`      Std.Http.HttpError.Transport(msg) => Fail(Std.Http.HttpError.Transport(msg)),`);
        fnLines.push(`      Std.Http.HttpError.Timeout => Fail(Std.Http.HttpError.Timeout),`);
        fnLines.push(`      Std.Http.HttpError.UnexpectedStatus(c) => Fail(Std.Http.HttpError.UnexpectedStatus(c)),`);
        fnLines.push(`      Std.Http.HttpError.MalformedJson(msg) => Fail(Std.Http.HttpError.MalformedJson(msg)),`);
        fnLines.push(`      Std.Http.HttpError.SchemaMismatch(msg) => Fail(Std.Http.HttpError.SchemaMismatch(msg)),`);
        fnLines.push(`      Std.Http.HttpError.Status { code, .. } => Fail(Std.Http.HttpError.UnexpectedStatus(code)),`);
        fnLines.push(`    },`);
        fnLines.push(`  }`);
        fnLines.push(`}`);
      } else {
        const retType = resolvedRet.type;
        let schemaExpr;
        if (retType.startsWith("Array(") && retType.endsWith(")")) {
          const innerTy = retType.slice("Array(".length, -1);
          schemaExpr = `Array.schema(${innerTy}.schema)`;
        } else if (retType.startsWith("Core.Option.Option(") && retType.endsWith(")")) {
          const innerTy = retType.slice("Core.Option.Option(".length, -1);
          schemaExpr = `Core.Option.Option.schema(${innerTy}.schema)`;
        } else {
          schemaExpr = `${retType}.schema`;
        }
        fnLines.push(`) -> Outcome(${retType}, Std.Http.HttpError(${apiErrorName}))`);
        fnLines.push(`  uses { Std.Http.HttpClient, Async }`);
        fnLines.push(`= {`);
        fnLines.push(`  let url = ${urlExpr}`);
        if (method === "get") {
          fnLines.push(
            `  Std.Http.get(url: url, headers: headers, timeout_ms: timeout_ms, decode: ${schemaExpr}, status_err: map_api_status).await`,
          );
        } else {
          fnLines.push(
            `  Std.Http.${method}(url: url, headers: headers, body: ${bodyExpr}, idempotency_key: ${idempExpr}, timeout_ms: timeout_ms, decode: ${schemaExpr}, status_err: map_api_status).await`,
          );
        }
        fnLines.push(`}`);
      }

      opFns.push({ name: fnName, lines: fnLines });
    }
  }

  // Also add any newly lifted structs created during path parsing.
  for (const ls of liftedStructs) {
    if (!typeDecls.has(ls.name)) {
      typeDecls.set(ls.name, ls);
    }
  }

  // Topological sort of type declarations (preserving declaration order on ties).
  const orderedTypes = [];
  const visited = new Set();
  const visiting = new Set();
  function visitType(name) {
    if (visited.has(name) || visiting.has(name)) return;
    const decl = typeDecls.get(name);
    if (!decl) return;
    visiting.add(name);
    for (const d of decl.deps) {
      if (typeDecls.has(d)) visitType(d);
    }
    visiting.delete(name);
    visited.add(name);
    orderedTypes.push(decl);
  }
  for (const name of typeDecls.keys()) {
    visitType(name);
  }

  // Build imports list
  const imports = [];
  if (needsCoreDecimal) imports.push("Core.Decimal");
  if (needsCoreOption) imports.push("Core.Option");
  if (needsHttp) imports.push("Core.Outcome");
  if (needsCoreText) imports.push("Core.Text");
  if (needsHttp) imports.push("Std.Http");
  if (needsOpKey) imports.push("Std.Ui.OpKey");

  // Assemble final `.tt` source matching `tautc fmt` canonical style!
  const out = [];
  out.push(`-- Generated from OpenAPI ${version} by taut-import-openapi (Decision D4: plain .tt + Std.Http)`);
  out.push(`module ${moduleName}`);
  out.push(`level L1`);
  out.push(`realm ${realm}`);

  if (imports.length > 0) {
    out.push("");
    for (const imp of imports) {
      out.push(`import ${imp}`);
    }
  }

  for (const decl of orderedTypes) {
    out.push("");
    out.push(...decl.lines);
  }

  // Emit `pub error <apiErrorName>` and `map_api_status` when operations exist
  if (opFns.length > 0) {
    out.push("");
    out.push(`pub error ${apiErrorName} =`);
    for (const [, vname] of sortedStatusEntries) {
      out.push(`  | ${vname}`);
    }

    out.push("");
    out.push(`fn map_api_status(`);
    out.push(`  code: Int,`);
    out.push(`) -> Core.Option.Option(${apiErrorName})`);
    for (let i = 0; i < sortedStatusEntries.length; i++) {
      const [code, vname] = sortedStatusEntries[i];
      const prefix = i === 0 ? "= if" : "} else if";
      out.push(`${prefix} code == ${code} {`);
      out.push(`  Core.Option.Option.Some(${apiErrorName}.${vname})`);
    }
    out.push(`} else {`);
    out.push(`  Core.Option.Option.None`);
    out.push(`}`);

    for (const fn of opFns) {
      out.push("");
      out.push(...fn.lines);
    }
  }

  return {
    code: `${out.join("\n")}\n`,
    moduleName,
    schemas: orderedTypes.map((t) => t.name),
    operations: opFns.map((f) => f.name),
  };
}

function parseCliArgs(argv) {
  let specPath = "";
  let moduleName = "";
  let realm = "shared";
  let outPath = "";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--module" && i + 1 < argv.length) moduleName = argv[++i];
    else if (a === "--realm" && i + 1 < argv.length) realm = argv[++i];
    else if (a === "--out" && i + 1 < argv.length) outPath = argv[++i];
    else if (a === "--help" || a === "-h") {
      process.stderr.write(
        "Usage: node packages/taut-import-openapi/import_openapi.mjs <openapi.json> [--module <Mod>] [--realm shared|client|server] [--out <file.tt>]\n",
      );
      process.exit(0);
    } else if (!specPath) {
      specPath = a;
    }
  }
  return { specPath, moduleName, realm, outPath };
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(__filename);

if (isMain) {
  const { specPath, moduleName, realm, outPath } = parseCliArgs(process.argv.slice(2));
  if (!specPath) {
    process.stderr.write("Error: missing OpenAPI 3.1 JSON path\n");
    process.exit(2);
  }
  const raw = readFileSync(resolve(specPath), "utf8");
  const result = generateOpenApiClient(raw, {
    moduleName: moduleName || undefined,
    realm,
  });
  if (outPath) {
    const absOut = resolve(outPath);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, result.code, "utf8");
  } else {
    process.stdout.write(result.code);
  }
}
