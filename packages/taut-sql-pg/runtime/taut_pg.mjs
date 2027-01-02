// Async PostgreSQL Runtime (`packages/taut-sql-pg/runtime/taut_pg.mjs`).
// Zero npm deps; supports Bun (`bun:sqlite` / `Bun.SQL`), Node (`node:sqlite` / `pg`), and custom adapters.

import { createHash } from "node:crypto";
import { createRequire } from "node:module";

const TEXT_ENCODER = new TextEncoder();
const MAX_SAFE_BIG = 9007199254740991n;
const MIN_SAFE_BIG = -9007199254740991n;
const PG_INT64_MIN_BIG = -9223372036854775808n;
const PG_INT64_MAX_BIG = 9223372036854775807n;

export const PG_ERR = Object.freeze({
  Ok: 0,
  ReadOnlyViolation: 1,
  SyntaxError: 2,
  ConstraintViolation: 3,
  Decode: 4,
  NotFound: 5,
  MultipleRows: 6,
  TransactionError: 7,
  MigrationTampered: 8,
  MigrationMissing: 9,
  MigrationError: 10,
  DriverError: 11,
});

const sha256Hex = (input) => createHash("sha256").update(input).digest("hex");

// ---------------------------------------------------------------------------
// 1. Defense-in-Depth PostgreSQL Read Validator & `?` -> `$1..$N` Rewriter
// ---------------------------------------------------------------------------
const BANNED_PG_KEYWORDS = new Set([
  "insert", "update", "delete", "replace", "create", "drop", "alter", "truncate", "copy", "do",
  "call", "merge", "set", "reset", "lock", "grant", "revoke", "listen", "notify", "prepare",
  "execute", "deallocate", "cluster", "refresh", "begin", "commit", "rollback", "savepoint",
  "vacuum", "reindex", "analyze", "comment", "discard", "checkpoint", "reassign", "import",
  "load", "security",
]);

const BANNED_PG_FUNCTIONS = new Set([
  "nextval", "setval", "pg_notify",
  "pg_advisory_lock", "pg_advisory_lock_shared", "pg_advisory_xact_lock", "pg_advisory_xact_lock_shared",
  "pg_try_advisory_lock", "pg_try_advisory_lock_shared", "pg_try_advisory_xact_lock", "pg_try_advisory_xact_lock_shared",
  "pg_advisory_unlock", "pg_advisory_unlock_shared", "pg_advisory_unlock_all",
  "pg_logical_emit_message", "pg_sleep", "pg_sleep_for", "pg_sleep_until",
  "pg_terminate_backend", "pg_cancel_backend",
  "lo_import", "lo_export", "lo_create", "lo_unlink", "lo_from_bytea", "lo_put",
  "dblink", "dblink_exec", "dblink_connect", "dblink_send_query",
  "pg_file_write", "pg_file_unlink", "pg_file_rename", "pg_reload_conf", "pg_rotate_logfile", "set_config",
]);

const isWs = (c) => c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11;
const isAlpha = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isDigit = (c) => c >= 48 && c <= 57;
const isIdentStart = (c) => isAlpha(c) || c === 95 || c >= 128;
const isIdentCont = (c) => isAlpha(c) || isDigit(c) || c === 95 || c === 36 || c >= 128;
const isDollarTagCont = (c) => isAlpha(c) || isDigit(c) || c === 95 || c >= 128;

function parseDollarTagEnd(sql, start) {
  let j = start + 1;
  if (j >= sql.length) return -1;
  if (sql.charCodeAt(j) === 36) return j + 1;
  if (!isIdentStart(sql.charCodeAt(j))) return -1;
  for (j++; j < sql.length; j++) {
    const ch = sql.charCodeAt(j);
    if (ch === 36) return j + 1;
    if (!isDollarTagCont(ch)) return -1;
  }
  return -1;
}

function scanNestedBlockComment(sql, startAfterOpen) {
  let i = startAfterOpen;
  for (let depth = 1; depth > 0;) {
    if (i + 1 >= sql.length) return -1;
    const c0 = sql.charCodeAt(i), c1 = sql.charCodeAt(i + 1);
    if (c0 === 47 && c1 === 42) { depth++; i += 2; }
    else if (c0 === 42 && c1 === 47) { depth--; i += 2; }
    else i++;
  }
  return i;
}

function scanQuoted(sql, startAfterOpen, quoteCode, allowBackslash) {
  for (let i = startAfterOpen; i < sql.length;) {
    const c = sql.charCodeAt(i);
    if (allowBackslash && c === 92) {
      if (i + 1 >= sql.length) return -1;
      i += 2;
      continue;
    }
    if (c === quoteCode) {
      if (i + 1 < sql.length && sql.charCodeAt(i + 1) === quoteCode) { i += 2; continue; }
      return i + 1;
    }
    i++;
  }
  return -1;
}

export function validatePgReadLiteral(sql, requireLeadingReadKw = true) {
  if (typeof sql !== "string" || !sql.trim()) return "SqlAsync.read requires a non-empty SQL literal";
  if (sql.includes("${")) return "SqlAsync.read forbids raw interpolation '${...}'; use '?' bound parameters";
  if (sql.includes("\0")) return "SqlAsync.read forbids NUL bytes in SQL literal";

  let tokCount = 0, kw0 = "", kw1 = "", sawSelectOrValues = false;
  const recordTok = (tok) => {
    if (tokCount === 0) kw0 = tok;
    else if (tokCount === 1) kw1 = tok;
    tokCount++;
  };

  for (let i = 0; i < sql.length;) {
    const c = sql.charCodeAt(i);
    const next = i + 1 < sql.length ? sql.charCodeAt(i + 1) : -1;
    if (isWs(c)) { i++; continue; }
    if (c === 45 && next === 45) return "SqlAsync.read forbids '--' line comments";
    if (c === 47 && next === 42) {
      const end = scanNestedBlockComment(sql, i + 2);
      if (end < 0) return "SqlAsync.read forbids unclosed nested '/* ... */' block comment";
      i = end;
      continue;
    }
    if (c === 42 && next === 47) return "SqlAsync.read forbids unmatched '*/' block comment terminator";
    if (c === 59) return "SqlAsync.read forbids unquoted semicolon ';'";
    if ((c === 85 || c === 117) && next === 38) return "SqlAsync.read forbids U& Unicode-escaped identifiers and string literals";
    if ((c === 69 || c === 101) && next === 39) {
      const end = scanQuoted(sql, i + 2, 39, true);
      if (end < 0) return "SqlAsync.read forbids unclosed E'...' escape string literal";
      recordTok("<lit>");
      i = end;
      continue;
    }
    if (c === 39) {
      const end = scanQuoted(sql, i + 1, 39, false);
      if (end < 0) return "SqlAsync.read forbids unclosed single-quoted string literal";
      recordTok("<lit>");
      i = end;
      continue;
    }
    if (c === 34) {
      const end = scanQuoted(sql, i + 1, 34, false);
      if (end < 0) return "SqlAsync.read forbids unclosed double-quoted identifier";
      const low = sql.slice(i + 1, end - 1).replace(/""/g, '"').toLowerCase();
      if (BANNED_PG_FUNCTIONS.has(low)) return `SqlAsync.read forbids side-effecting Postgres function '${low}'`;
      recordTok("<ident>");
      i = end;
      continue;
    }
    if (c === 36) {
      const tagEnd = parseDollarTagEnd(sql, i);
      if (tagEnd >= 0) {
        const tag = sql.slice(i, tagEnd);
        const closePos = sql.indexOf(tag, tagEnd);
        if (closePos < 0) return "SqlAsync.read forbids unclosed dollar-quoted string literal";
        recordTok("<lit>");
        i = closePos + tag.length;
        continue;
      }
      i++;
      while (i < sql.length && isIdentCont(sql.charCodeAt(i))) i++;
      recordTok("<param>");
      continue;
    }
    if (isIdentStart(c)) {
      const start = i++;
      while (i < sql.length && isIdentCont(sql.charCodeAt(i))) i++;
      const tok = sql.slice(start, i).toLowerCase();
      if (BANNED_PG_KEYWORDS.has(tok)) return `SqlAsync.read forbids Postgres write/DDL/admin keyword '${tok}'`;
      if (BANNED_PG_FUNCTIONS.has(tok)) return `SqlAsync.read forbids side-effecting Postgres function '${tok}'`;
      if (tok === "select" || tok === "values") sawSelectOrValues = true;
      recordTok(tok);
      continue;
    }
    recordTok("<op>");
    i++;
  }
  if (tokCount === 0) return "SqlAsync.read requires at least one SQL token";
  if (!requireLeadingReadKw) return null;
  if (kw0 === "select" || kw0 === "values" || kw0 === "table") return null;
  if (kw0 === "with") return sawSelectOrValues ? null : "SqlAsync.read WITH query must be a read-only WITH ... SELECT/VALUES";
  if (kw0 === "explain") {
    return (kw1 === "select" || kw1 === "values" || kw1 === "table" || (kw1 === "with" && sawSelectOrValues))
      ? null
      : "SqlAsync.read EXPLAIN must target SELECT, VALUES, TABLE, or read-only WITH ... SELECT";
  }
  return "SqlAsync.read Postgres query must start with SELECT, VALUES, TABLE, EXPLAIN, or read-only WITH ... SELECT";
}

// `$1::jsonb`. Bun sends a text there as a JSON string, pg as JSON. Written `$1::text::jsonb`, both send JSON.
const JSON_CAST = /\s*::\s*jsonb?\b(?!\s*\[)/iy;
const JSON_CAST_CALL = /\s+as\s+jsonb?\s*\)/iy;

function isJsonCast(sql, at, before) {
  JSON_CAST.lastIndex = JSON_CAST_CALL.lastIndex = at;
  return JSON_CAST.test(sql) || (JSON_CAST_CALL.test(sql) && /\bcast\s*\(\s*$/i.test(before));
}

export function rewritePgPlaceholders(sql, jsonAsText = false) {
  let out = "", pnum = 0, sawDollarParam = false;
  for (let i = 0; i < sql.length;) {
    const c = sql.charCodeAt(i);
    const next = i + 1 < sql.length ? sql.charCodeAt(i + 1) : -1;
    if (c === 45 && next === 45) {
      const nl = sql.indexOf("\n", i + 2);
      const end = nl < 0 ? sql.length : nl + 1;
      out += sql.slice(i, end);
      i = end;
    } else if (c === 47 && next === 42) {
      const end = scanNestedBlockComment(sql, i + 2);
      if (end < 0) return { ok: false, error: "Unclosed nested '/* ... */' block comment" };
      out += sql.slice(i, end);
      i = end;
    } else if ((c === 69 || c === 101) && next === 39) {
      const end = scanQuoted(sql, i + 2, 39, true);
      if (end < 0) return { ok: false, error: "Unclosed E'...' escape string literal" };
      out += sql.slice(i, end);
      i = end;
    } else if (isIdentStart(c)) {
      const start = i++;
      while (i < sql.length && isIdentCont(sql.charCodeAt(i))) i++;
      out += sql.slice(start, i);
    } else if (c === 39 || c === 34) {
      const end = scanQuoted(sql, i + 1, c, false);
      if (end < 0) return { ok: false, error: c === 39 ? "Unclosed single-quoted string literal" : "Unclosed double-quoted identifier" };
      out += sql.slice(i, end);
      i = end;
    } else if (c === 36) {
      const tagEnd = parseDollarTagEnd(sql, i);
      if (tagEnd >= 0) {
        const tag = sql.slice(i, tagEnd);
        const closePos = sql.indexOf(tag, tagEnd);
        if (closePos < 0) return { ok: false, error: "Unclosed dollar-quoted string literal" };
        const end = closePos + tag.length;
        out += sql.slice(i, end);
        i = end;
      } else if (next >= 0 && isDigit(next)) {
        const start = i++;
        while (i < sql.length && isDigit(sql.charCodeAt(i))) i++;
        sawDollarParam = true;
        const cast = jsonAsText && isJsonCast(sql, i, out) ? "::text" : "";
        out += sql.slice(start, i) + cast;
      } else {
        out += "$";
        i++;
      }
    } else if (c === 63) {
      if (next === 63) { out += "?"; i += 2; }
      else {
        i++;
        const cast = jsonAsText && isJsonCast(sql, i, out) ? "::text" : "";
        out += `$${++pnum}${cast}`;
      }
    } else {
      out += sql[i++];
    }
  }
  if (sawDollarParam && pnum > 0) {
    return { ok: false, error: "Cannot mix positional '$n' parameters with canonical '?' placeholders" };
  }
  return { ok: true, sql: out, paramCount: pnum };
}

// ---------------------------------------------------------------------------
// 2. Parameter Binding & Lossless Row Values
// ---------------------------------------------------------------------------
const SQL_PARAM_TAGS = ["Null", "Int", "Float", "Text", "Bool", "Bytes", "JsonArray"];

function sqlParamTag(p) {
  if (!p || typeof p !== "object") return null;
  if (typeof p.tag === "string") return p.tag;
  return typeof p._tag === "number" && p._tag >= 0 && p._tag < SQL_PARAM_TAGS.length ? SQL_PARAM_TAGS[p._tag] : null;
}

const sqlParamPayload = (p) => (Object.hasOwn(p, "_0") ? p._0 : Object.hasOwn(p, "value") ? p.value : undefined);

function bytesToU8(b) {
  if (b instanceof Uint8Array) return b;
  if (b?._u8 instanceof Uint8Array) return b._u8;
  if (Array.isArray(b?.data)) return Uint8Array.from(b.data, (x) => x & 0xff);
  if (Array.isArray(b)) return Uint8Array.from(b, (x) => x & 0xff);
  throw new TypeError("Invalid Bytes parameter");
}

function convertParam(p, mode) {
  if (p == null) return null;
  const tag = sqlParamTag(p);
  if (!tag) return p;
  const v = sqlParamPayload(p);
  switch (tag) {
    case "Null": return null;
    case "Int":
      if (!Number.isSafeInteger(v)) throw new RangeError("SqlParam.Int outside safe integer range");
      return v;
    case "Float":
      if (typeof v !== "number" || !Number.isFinite(v)) throw new RangeError("SqlParam.Float must be finite");
      return v === 0 ? 0 : v;
    case "Text": return String(v);
    case "Bool": return mode === "sqlite" ? (v ? 1 : 0) : Boolean(v);
    case "Bytes": return mode === "json" ? Array.from(bytesToU8(v)) : bytesToU8(v);
    case "JsonArray": {
      const arr = Array.isArray(v) ? v.map((x) => convertParam(x, "json")) : [];
      return mode === "json" ? arr : JSON.stringify(arr);
    }
    default: throw new TypeError(`Unknown SqlParam tag '${tag}'`);
  }
}

// Which values of a list for Postgres are JSON. Bun needs them as objects, or a `jsonb` column gets a JSON string.
const jsonPositions = new WeakMap();

function bindParams(params, boolAsInt) {
  if (!Array.isArray(params) || params.length === 0) return [];
  const bound = params.map((p) => convertParam(p, boolAsInt ? "sqlite" : "pg"));
  const json = params.flatMap((p, i) => (p != null && sqlParamTag(p) === "JsonArray" ? [i] : []));
  if (json.length > 0) jsonPositions.set(bound, json);
  return bound;
}

function bunParams(params) {
  const json = jsonPositions.get(params);
  if (!json) return params;
  const out = [...params];
  for (const i of json) {
    const value = JSON.parse(params[i]);
    out[i] = { toJSON: () => value };
  }
  return out;
}

function checkSafeBigInt(bi, colName, rawText) {
  if (bi < MIN_SAFE_BIG || bi > MAX_SAFE_BIG) {
    throw new RangeError(`Postgres int8 column '${colName}' overflows JS safe integer range: ${rawText}`);
  }
  return Number(bi);
}

// A column value as `<Type>.schema` reads it. NaN and infinity stay as they are, so the schema refuses them.
function columnValue(v, colName = "", isInt8 = false, int8StringFallback = false) {
  if (v === null || v === undefined) return null;
  if (isInt8) {
    if (typeof v === "number") {
      if (!Number.isSafeInteger(v)) throw new RangeError(`Postgres int8 column '${colName}' overflows JS safe integer range: ${v}`);
      return v === 0 ? 0 : v;
    }
    if (typeof v === "bigint") return checkSafeBigInt(v, colName, v.toString(10));
    if (typeof v === "string" && /^-?\d+$/.test(v.trim())) return checkSafeBigInt(BigInt(v.trim()), colName, v);
    return v;
  }
  if (int8StringFallback && typeof v === "string" && /^-?(?:0|[1-9]\d{0,18})$/.test(v)) {
    const bi = BigInt(v);
    if (bi >= PG_INT64_MIN_BIG && bi <= PG_INT64_MAX_BIG) return checkSafeBigInt(bi, colName, v);
  }
  if (typeof v === "bigint") return checkSafeBigInt(v, colName, v.toString(10));
  return plainValue(v);
}

function plainValue(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return v === 0 ? 0 : v;
  if (typeof v === "string" || typeof v === "boolean") return v;
  if (v instanceof Uint8Array) return { data: Array.from(v) };
  if (ArrayBuffer.isView(v)) return { data: Array.from(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(plainValue);
  // The driver has parsed `json` and `jsonb` columns. Its own classes, such as an interval, are read by their JSON form.
  return Object.getPrototypeOf(v) === Object.prototype ? v : JSON.parse(JSON.stringify(v));
}

function extractInt8FieldSet(fields) {
  if (!Array.isArray(fields) || fields.length === 0) return null;
  let set = null;
  for (const f of fields) {
    if (f && Number(f.dataTypeID ?? f.type ?? 0) === 20 && typeof f.name === "string") {
      (set ??= new Set()).add(f.name);
    }
  }
  return set;
}

const UNSAFE_COLUMNS = new Set(["__proto__", "constructor", "prototype"]);

function plainRow(rawRow, int8Cols = null, int8StringFallback = false) {
  if (rawRow === null || typeof rawRow !== "object") return rawRow;
  const plain = {};
  for (const k of Object.keys(rawRow)) {
    if (!UNSAFE_COLUMNS.has(k)) plain[k] = columnValue(rawRow[k], k, int8Cols !== null && int8Cols.has(k), int8StringFallback);
  }
  return plain;
}

function resultRows(r) {
  const rows = Array.isArray(r?.rows) ? r.rows : [];
  const int8Cols = extractInt8FieldSet(r?.fields);
  const int8Fallback = Boolean(r?.int8StringFallback);
  return rows.map((row) => plainRow(row, int8Cols, int8Fallback));
}

const rowsOk = (rows) => ({ err_code: PG_ERR.Ok, message: "", detail_int: rows.length, rows });
// `SqlAsync.stream` counts `max_bytes` in bytes of the row's JSON text.
const streamRow = (row) => ({ err_code: PG_ERR.Ok, message: "", done: false, row, row_bytes: TEXT_ENCODER.encode(JSON.stringify(row)).byteLength });

const _PG_ABORT_ERR = Symbol("taut_pg_abort");

function raceWithSignal(signal, promise, onAbort = null) {
  if (!signal) return promise;
  const makeAbortErr = () => {
    try { onAbort?.(); } catch {}
    const err = new Error("Query aborted");
    err[_PG_ABORT_ERR] = true;
    return err;
  };
  if (signal.aborted) return Promise.reject(makeAbortErr());
  return new Promise((resolve, reject) => {
    let settled = false;
    const abortHandler = () => { if (!settled) { settled = true; reject(makeAbortErr()); } };
    signal.addEventListener("abort", abortHandler, { once: true });
    Promise.resolve(promise).then(
      (v) => { if (!settled) { settled = true; signal.removeEventListener("abort", abortHandler); resolve(v); } },
      (e) => { if (!settled) { settled = true; signal.removeEventListener("abort", abortHandler); reject(e); } },
    );
  });
}

function classifyPgError(err) {
  const msg = String(err?.message ?? err ?? "Unknown Postgres driver error");
  const code = String(err?.code ?? "");
  const low = msg.toLowerCase();
  if (err instanceof RangeError || low.includes("overflows js safe integer")) return { err_code: PG_ERR.Decode, message: msg };
  if (code === "25006" || /read[- ]?only/.test(low)) return { err_code: PG_ERR.ReadOnlyViolation, message: msg };
  if (code.startsWith("23") || /unique|constraint|foreign key|not null/.test(low)) return { err_code: PG_ERR.ConstraintViolation, message: msg };
  if (code.startsWith("42") || low.includes("syntax error") || low.includes("no such")) return { err_code: PG_ERR.SyntaxError, message: msg };
  if (code === "25P01" || code === "25P02" || code === "40001" || code === "40P01" || code === "40002") {
    return { err_code: PG_ERR.TransactionError, message: msg };
  }
  return { err_code: PG_ERR.DriverError, message: msg };
}

/** Returns true ONLY when PostgreSQL's SQLSTATE proves the transaction aborted and did NOT commit. */
function isDefiniteCommitAbortError(err) {
  const code = String(err?.code ?? "").toUpperCase();
  if (!code) return false;
  if (code.startsWith("23") || code.startsWith("22") || code.startsWith("42")) return true;
  return code === "25P01" || code === "25P02" || code === "25006" || code === "40001" || code === "40002" || code === "40P01";
}

// ---------------------------------------------------------------------------
// 3. Portable In-Memory SQLite Backend Loader & SimPg Wire Adapter
// ---------------------------------------------------------------------------
const _req = createRequire(import.meta.url);
let _sqliteLoader = null;

function wrapSimSqlite(db, cloneFn) {
  return {
    exec: (s) => db.exec(s),
    all: (s, args) => {
      const st = db.prepare(s);
      st.setReadBigInts?.(true);
      return st.all(...args);
    },
    run: (s, args) => Number(db.prepare(s).run(...args)?.changes ?? 0),
    clone: () => cloneFn(db),
    close: () => db.close(),
  };
}

function openSimSqliteDb() {
  if (!_sqliteLoader) {
    if (typeof globalThis.Bun !== "undefined") {
      const { Database } = _req("bun:sqlite");
      const cloneBun = (srcDb) => {
        const buf = srcDb.serialize();
        return wrapSimSqlite(buf?.length > 0 ? Database.deserialize(buf) : new Database(":memory:"), cloneBun);
      };
      _sqliteLoader = () => wrapSimSqlite(new Database(":memory:"), cloneBun);
    } else {
      const { DatabaseSync } = _req("node:sqlite");
      const cloneNode = (srcDb) => {
        const buf = srcDb.serialize();
        const copy = new DatabaseSync(":memory:");
        if (buf?.length > 0) copy.deserialize(buf);
        return wrapSimSqlite(copy, cloneNode);
      };
      _sqliteLoader = () => wrapSimSqlite(new DatabaseSync(":memory:"), cloneNode);
    }
  }
  return _sqliteLoader();
}

const pgMigrationDdlForSimSqlite = (sql) => String(sql)
  .replace(/\bBIGINT\s+GENERATED\s+(?:BY\s+DEFAULT|ALWAYS)\s+AS\s+IDENTITY\s+PRIMARY\s+KEY\b/gi, "INTEGER PRIMARY KEY AUTOINCREMENT")
  .replace(/\b(?:BIG)?SERIAL\s+PRIMARY\s+KEY\b/gi, "INTEGER PRIMARY KEY AUTOINCREMENT");

function pgDollarsToSqliteQ(pgSql) {
  let out = "";
  for (let i = 0; i < pgSql.length;) {
    const c = pgSql.charCodeAt(i);
    const next = i + 1 < pgSql.length ? pgSql.charCodeAt(i + 1) : -1;
    if (c === 45 && next === 45) {
      const nl = pgSql.indexOf("\n", i + 2);
      const end = nl < 0 ? pgSql.length : nl + 1;
      out += pgSql.slice(i, end);
      i = end;
    } else if (c === 47 && next === 42) {
      const end = scanNestedBlockComment(pgSql, i + 2);
      if (end < 0) { out += pgSql.slice(i); break; }
      out += pgSql.slice(i, end);
      i = end;
    } else if ((c === 69 || c === 101) && next === 39) {
      const end = scanQuoted(pgSql, i + 2, 39, true);
      if (end < 0) { out += pgSql.slice(i); break; }
      out += "'" + pgSql.slice(i + 2, end - 1).replace(/\\'/g, "''").replace(/\\\\/g, "\\") + "'";
      i = end;
    } else if (c === 39 || c === 34) {
      const end = scanQuoted(pgSql, i + 1, c, false);
      if (end < 0) { out += pgSql.slice(i); break; }
      out += pgSql.slice(i, end);
      i = end;
    } else if (c === 36) {
      const tagEnd = parseDollarTagEnd(pgSql, i);
      if (tagEnd >= 0) {
        const tag = pgSql.slice(i, tagEnd);
        const closePos = pgSql.indexOf(tag, tagEnd);
        if (closePos < 0) { out += pgSql.slice(i); break; }
        out += "'" + pgSql.slice(tagEnd, closePos).replace(/'/g, "''") + "'";
        i = closePos + tag.length;
      } else {
        let j = i + 1;
        while (j < pgSql.length && isDigit(pgSql.charCodeAt(j))) j++;
        if (j > i + 1) { out += "?"; i = j; }
        else { out += "$"; i++; }
      }
    } else {
      out += pgSql[i++];
    }
  }
  return out.replace(/\s+FOR\s+UPDATE(?:\s+SKIP\s+LOCKED|\s+NOWAIT)?\s*$/i, "");
}

const _simInstances = new Map();

function getOrCreateSimInstance(key) {
  const k = String(key || "default");
  let inst = _simInstances.get(k);
  if (!inst) {
    inst = {
      key: k, db: openSimSqliteDb(), maxSize: 8, acquireTimeoutMs: 5000,
      nextConnId: 1, nextTxId: 1, nextCursorId: 1,
      opening: 0, idle: [], leased: 0, quarantined: 0, waiters: [],
      totalBorrows: 0, totalTimeouts: 0, activeTxs: new Map(), cursors: new Map(), queryLog: [],
      commitDropArmed: false, commitDropApplyBefore: true, crashAfterStmts: -1, stmtCounter: 0, asyncYieldTicks: 1,
    };
    _simInstances.set(k, inst);
  }
  return inst;
}

function yieldTick(ticks = 1) {
  return new Promise((resolve) => {
    let left = Math.max(0, ticks | 0);
    if (left === 0) return resolve();
    const step = () => (--left <= 0 ? resolve() : setTimeout(step, 0));
    setTimeout(step, 0);
  });
}

async function simAcquireConn(inst) {
  if (inst.idle.length > 0) {
    const conn = inst.idle.pop();
    conn.state = "Leased";
    inst.leased++;
    inst.totalBorrows++;
    return { ok: true, conn };
  }
  if (inst.opening + inst.idle.length + inst.leased < inst.maxSize) {
    inst.opening++;
    await Promise.resolve();
    inst.opening--;
    const conn = { id: inst.nextConnId++, state: "Leased" };
    inst.leased++;
    inst.totalBorrows++;
    return { ok: true, conn };
  }
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const w = {
      done: false,
      grant(conn) {
        if (settled) return;
        settled = w.done = true;
        if (timer) clearTimeout(timer);
        conn.state = "Leased";
        inst.leased++;
        inst.totalBorrows++;
        resolve({ ok: true, conn });
      },
    };
    if (inst.acquireTimeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = w.done = true;
        inst.totalTimeouts++;
        resolve({ ok: false, error: "SimPg pool acquire timeout" });
      }, inst.acquireTimeoutMs);
    }
    inst.waiters.push(w);
  });
}

function simReleaseConn(inst, conn, quarantine = false) {
  if (!conn || conn.state === "Closed") return;
  inst.leased = Math.max(0, inst.leased - 1);
  if (quarantine) {
    conn.state = "Closed";
    inst.quarantined++;
    while (inst.waiters.length > 0) {
      const w = inst.waiters.shift();
      if (!w.done) { w.grant({ id: inst.nextConnId++, state: "Leased" }); return; }
    }
    return;
  }
  while (inst.waiters.length > 0) {
    const w = inst.waiters.shift();
    if (!w.done) { w.grant(conn); return; }
  }
  conn.state = "Idle";
  inst.idle.push(conn);
}

function checkSimCrash(inst) {
  inst.stmtCounter++;
  if (inst.crashAfterStmts > 0 && inst.stmtCounter >= inst.crashAfterStmts) {
    inst.crashAfterStmts = -1;
    return true;
  }
  return false;
}

function validateReadFragmentsAndQuery(sql, fragments) {
  if (Array.isArray(fragments)) {
    for (const f of fragments) {
      if (typeof f === "string" && f.trim()) {
        const ferr = validatePgReadLiteral(f, false);
        if (ferr) return ferr;
      }
    }
  }
  return validatePgReadLiteral(sql, true);
}

const rowsErr = (err_code, message) => ({ err_code, message, detail_int: 0, rows: [] });
const execErr = (err_code, message) => ({ err_code, message, changes: 0 });

function simExecRead(inst, targetDb, sql, fragments, params) {
  const verr = validateReadFragmentsAndQuery(sql, fragments);
  if (verr) return rowsErr(PG_ERR.ReadOnlyViolation, verr);
  const rw = rewritePgPlaceholders(sql);
  if (!rw.ok) return rowsErr(PG_ERR.SyntaxError, rw.error);
  const bound = bindParams(params, true);
  if (rw.paramCount !== bound.length) {
    return rowsErr(PG_ERR.SyntaxError, `Parameter count mismatch: SQL has ${rw.paramCount} placeholders, got ${bound.length} params`);
  }
  if (checkSimCrash(inst)) return rowsErr(PG_ERR.DriverError, "SimPg injected statement crash");
  inst.queryLog.push(rw.sql);
  let prevReadOnly = false;
  try {
    targetDb.exec("PRAGMA query_only = ON");
    prevReadOnly = true;
    return rowsOk(targetDb.all(pgDollarsToSqliteQ(rw.sql), bound).map((row) => plainRow(row)));
  } catch (e) {
    const mapped = classifyPgError(e);
    return rowsErr(mapped.err_code, mapped.message);
  } finally {
    if (prevReadOnly) { try { targetDb.exec("PRAGMA query_only = OFF"); } catch {} }
  }
}

function simExecWrite(inst, targetDb, sql, params, returningRows, txRecordOps = null) {
  const mkErr = returningRows ? rowsErr : execErr;
  const rw = rewritePgPlaceholders(sql);
  if (!rw.ok) return mkErr(PG_ERR.SyntaxError, rw.error);
  const bound = bindParams(params, true);
  if (rw.paramCount !== bound.length) {
    return mkErr(PG_ERR.SyntaxError, `Parameter count mismatch: SQL has ${rw.paramCount} placeholders, got ${bound.length} params`);
  }
  if (checkSimCrash(inst)) return mkErr(PG_ERR.DriverError, "SimPg injected statement crash");
  inst.queryLog.push(rw.sql);
  const localSql = pgDollarsToSqliteQ(rw.sql);
  try {
    if (returningRows) {
      const rows = targetDb.all(localSql, bound).map((row) => plainRow(row));
      txRecordOps?.push({ localSql, bound, returningRows: true, expectedRowCount: rows.length, expectedRowsJson: rows.map((row) => JSON.stringify(row)) });
      return rowsOk(rows);
    }
    const changes = targetDb.run(localSql, bound);
    txRecordOps?.push({ localSql, bound, returningRows: false, expectedChanges: changes });
    return { err_code: PG_ERR.Ok, message: "", changes };
  } catch (e) {
    const mapped = classifyPgError(e);
    return mkErr(mapped.err_code, mapped.message);
  }
}

function simApplyTxWriteOps(baseDb, writeOps) {
  if (!writeOps?.length) return;
  const serErr = (msg) => { const err = new Error(msg); err.code = "40001"; return err; };
  baseDb.exec("BEGIN IMMEDIATE");
  try {
    for (const op of writeOps) {
      if (op.returningRows) {
        const replayed = baseDb.all(op.localSql, op.bound);
        if (replayed.length !== op.expectedRowCount) {
          throw serErr(`could not serialize access due to concurrent update (RETURNING row count changed from ${op.expectedRowCount} to ${replayed.length})`);
        }
        if (Array.isArray(op.expectedRowsJson)) {
          for (let j = 0; j < replayed.length; j++) {
            if (JSON.stringify(plainRow(replayed[j])) !== op.expectedRowsJson[j]) {
              throw serErr(`could not serialize access due to concurrent update (RETURNING row ${j} diverged during commit replay)`);
            }
          }
        }
      } else {
        const changes = baseDb.run(op.localSql, op.bound);
        if (changes !== op.expectedChanges) {
          throw serErr(`could not serialize access due to concurrent update (affected row count changed from ${op.expectedChanges} to ${changes})`);
        }
      }
    }
    baseDb.exec("COMMIT");
  } catch (e) {
    try { baseDb.exec("ROLLBACK"); } catch {}
    throw e;
  }
}

// ---------------------------------------------------------------------------
// 4. Pluggable Real PostgreSQL Client Adapter Registry (`pg` / `bun:sql`)
// ---------------------------------------------------------------------------
const _liveAdapters = new Map();
const _managedPools = new Map();

export const registerPgAdapter = (name, adapter) => { _liveAdapters.set(String(name), adapter); };
export const unregisterPgAdapter = (name) => { _liveAdapters.delete(String(name)); };

function unwrapSecretText(v) {
  if (v !== null && typeof v === "object") {
    if (Object.hasOwn(v, "_secret")) return String(v._secret ?? "");
    if (Object.hasOwn(v, "_v")) return String(v._v ?? "");
    if (Object.hasOwn(v, "_tautSecret") && Object.hasOwn(v, "value")) return String(v.value ?? "");
  }
  return typeof v === "string" ? v : "";
}

export function redactPgUrl(input, rawUrl = "") {
  let out = String(input ?? "");
  if (rawUrl && typeof rawUrl === "string") {
    const redactedFull = rawUrl.replace(/([a-zA-Z][a-zA-Z0-9+.-]*):\/\/[^@\s/?#]+@/g, "$1://***@");
    if (out.includes(rawUrl)) out = out.split(rawUrl).join(redactedFull);
    try {
      const rawPass = new URL(rawUrl).password || "";
      let decPass = rawPass;
      if (rawPass) { try { decPass = decodeURIComponent(rawPass); } catch {} }
      for (const secretPart of [rawPass, decPass]) {
        if (secretPart.length >= 3 && out.includes(secretPart)) out = out.split(secretPart).join("***");
      }
    } catch {}
  }
  return out.replace(/:\/\/[^@\s/?#]+@/g, "://***@");
}

export async function pg_register_pool_from_url(key, urlSecret, maxConns) {
  const poolKey = typeof key === "string" ? key.trim() : "";
  if (!poolKey) return { err_code: 1, message: "PostgreSQL pool key must be non-empty" };
  const nConns = Number(maxConns);
  if (!Number.isSafeInteger(nConns) || nConns < 1 || nConns > 10000) {
    return { err_code: 1, message: "PostgreSQL pool max_conns must be an integer between 1 and 10000" };
  }
  const rawUrl = unwrapSecretText(urlSecret).trim();
  if (!rawUrl) return { err_code: 1, message: "PostgreSQL connection URL must be non-empty" };
  const safeUrl = redactPgUrl(rawUrl, rawUrl);
  if (!/^postgres(?:ql)?:\/\//i.test(rawUrl)) {
    return { err_code: 1, message: `Invalid PostgreSQL URL scheme (expected postgres:// or postgresql://): ${safeUrl}` };
  }
  try {
    if (!new URL(rawUrl).hostname) return { err_code: 1, message: `Invalid PostgreSQL URL (missing host): ${safeUrl}` };
  } catch (e) {
    return { err_code: 1, message: `Invalid PostgreSQL URL: ${redactPgUrl(e?.message ?? rawUrl, rawUrl)}` };
  }

  let adapter;
  if (typeof globalThis.Bun?.SQL === "function") {
    try {
      adapter = wrapBunSql(new globalThis.Bun.SQL({ url: rawUrl, max: nConns, connectionTimeout: 3 }));
    } catch (e) {
      return { err_code: 3, message: `Failed to initialize Bun.SQL pool for ${safeUrl}: ${redactPgUrl(e?.message ?? e, rawUrl)}` };
    }
  } else {
    let pgMod;
    try { pgMod = await import("pg"); }
    catch { return { err_code: 2, message: `Node PostgreSQL driver 'pg' is not installed (cannot open pool '${poolKey}' for ${safeUrl})` }; }
    const PoolCtor = pgMod?.Pool ?? pgMod?.default?.Pool;
    if (typeof PoolCtor !== "function") {
      return { err_code: 2, message: `Loaded 'pg' module does not export Pool constructor (pool '${poolKey}')` };
    }
    try {
      const pgPool = new PoolCtor({ connectionString: rawUrl, max: nConns, connectionTimeoutMillis: 3000, pipeline: true });
      pgPool.on?.("error", () => {});
      adapter = wrapNodePgPool(pgPool);
    } catch (e) {
      return { err_code: 3, message: `Failed to create pg.Pool for ${safeUrl}: ${redactPgUrl(e?.message ?? e, rawUrl)}` };
    }
  }

  let probeClient = null;
  try {
    probeClient = await adapter.connect();
    await probeClient.query("SELECT 1", []);
  } catch (e) {
    try { if (probeClient) await probeClient.release(true); } catch {}
    try { await adapter.end?.(); } catch {}
    return { err_code: 3, message: `PostgreSQL connection failed for ${safeUrl}: ${redactPgUrl(e?.message ?? e, rawUrl)}` };
  }
  try { if (probeClient) await probeClient.release(false); } catch {}

  const prev = _managedPools.get(poolKey);
  if (prev && prev !== adapter) { try { await prev.end?.(); } catch {} }
  _managedPools.set(poolKey, adapter);
  registerPgAdapter(poolKey, adapter);
  return { err_code: 0, message: "" };
}

export async function pg_close_registered_pool(key) {
  const poolKey = typeof key === "string" ? key.trim() : "";
  if (!poolKey) return;
  const target = _managedPools.get(poolKey) ?? _liveAdapters.get(poolKey);
  _managedPools.delete(poolKey);
  unregisterPgAdapter(poolKey);
  try { await target?.end?.(); } catch {}
}

const BEGIN_READ = "BEGIN TRANSACTION READ ONLY";

// A read in its own transaction. COMMIT is sent with the query, so the database is asked twice and not three times. When the
// query fails, its COMMIT rolls back. The query has to wait for BEGIN: after a BEGIN that failed, it would be free to write.
async function readTogether(begin, query, commit) {
  await begin();
  const [found, ended] = await Promise.allSettled([query, commit].map(async (send) => send()));
  for (const one of [found, ended]) if (one.status === "rejected") throw one.reason;
  return found.value;
}

export function wrapNodePgPool(pgPool) {
  return {
    async connect() {
      const client = await pgPool.connect();
      const plain = (r) => ({
        rows: Array.isArray(r?.rows) ? r.rows : [],
        rowCount: Number(r?.rowCount ?? 0),
        command: typeof r?.command === "string" ? r.command : undefined,
        fields: Array.isArray(r?.fields) ? r.fields : undefined,
      });
      return {
        query: async (sql, params) => plain(await client.query(sql, params)),
        // Older versions of `pg` cannot send a statement before the one before it is answered.
        queryRead: client.pipeline === true
          ? async (sql, params) => plain(await readTogether(() => client.query(BEGIN_READ), () => client.query(sql, params), () => client.query("COMMIT")))
          : undefined,
        release: (destroy = false) => client.release(destroy ? new Error("Quarantined connection") : undefined),
      };
    },
    end: async () => { await pgPool.end?.(); },
  };
}

export function wrapBunSql(bunSql) {
  return {
    async connect() {
      const reserved = typeof bunSql.reserve === "function" ? await bunSql.reserve() : bunSql;
      const plain = (rows) => {
        const arr = Array.isArray(rows) ? rows : [];
        const fields = Array.isArray(rows?.fields)
          ? rows.fields
          : Array.isArray(rows?.columns)
          ? rows.columns.map((c) => ({ name: c?.name, dataTypeID: Number(c?.dataTypeID ?? c?.type ?? 0) }))
          : undefined;
        return {
          rows: arr,
          rowCount: Number(rows?.count ?? arr.length),
          command: typeof rows?.command === "string" ? rows.command : undefined,
          fields,
          int8StringFallback: fields === undefined,
        };
      };
      return {
        query: async (sql, params) => plain(await reserved.unsafe(sql, bunParams(params))),
        // Bun only sends statements together when they are prepared, as those in a template are.
        queryRead: reserved !== bunSql && typeof reserved === "function"
          ? async (sql, params) => plain(await readTogether(() => reserved`BEGIN TRANSACTION READ ONLY`, () => reserved.unsafe(sql, bunParams(params)), () => reserved`COMMIT`))
          : undefined,
        async release(destroy = false) {
          if (destroy) {
            if (typeof reserved.close === "function") return reserved.close();
            if (typeof reserved.end === "function") return reserved.end();
            if (typeof reserved.destroy === "function") return reserved.destroy();
            if (reserved !== bunSql && typeof reserved.release === "function") {
              return reserved.release(new Error("Quarantined connection"));
            }
            return;
          }
          if (reserved !== bunSql && typeof reserved.release === "function") await reserved.release();
        },
      };
    },
    end: async () => { await bunSql.close?.(); },
  };
}

// ---------------------------------------------------------------------------
// 5. Driver Handle Registry (Unified FFI Surface for `TautPg.Driver`)
// ---------------------------------------------------------------------------
let _nextHandleId = 1;
const _handles = new Map();
let _pendingSimKey = "default";
let _pendingLiveAdapter = "default";

export const pg_configure_sim_key = (key) => { _pendingSimKey = String(key || "default"); };
export const pg_configure_live_adapter = (name) => { _pendingLiveAdapter = String(name || "default"); };

export function pg_open_sim_pending() {
  const id = _nextHandleId++;
  _handles.set(id, { kind: "sim", inst: getOrCreateSimInstance(_pendingSimKey || "default") });
  return { err_code: PG_ERR.Ok, handle_id: id, message: "" };
}

export function pg_open_live_pending() {
  const name = _pendingLiveAdapter || "default";
  const adapter = _liveAdapters.get(name);
  if (!adapter) return { err_code: PG_ERR.DriverError, handle_id: 0, message: `No LivePg adapter registered for '${name}'` };
  const id = _nextHandleId++;
  _handles.set(id, { kind: "live", adapter, nextTxId: 1, nextCursorId: 1, txs: new Map(), cursors: new Map() });
  return { err_code: PG_ERR.Ok, handle_id: id, message: "" };
}

export function pg_close_handle(handleId) {
  const h = _handles.get(handleId);
  if (!h) return;
  _handles.delete(handleId);
  if (h.kind === "sim") {
    for (const [, cur] of h.inst.cursors) if (cur.handleId === handleId) h.inst.cursors.delete(cur.id);
    for (const [tid, tx] of h.inst.activeTxs) {
      if (tx.handleId !== handleId) continue;
      tx.open = false;
      h.inst.activeTxs.delete(tid);
      try { tx.db?.close(); } catch {}
      simReleaseConn(h.inst, tx.conn, true);
    }
  } else {
    for (const [, tx] of h.txs) { try { tx.client.release(true); } catch {} }
    for (const [, cur] of h.cursors) { cur.closed = true; try { cur.client?.release(true); } catch {} }
    h.txs.clear();
    h.cursors.clear();
  }
}

async function withLiveClient(adapter, signal, mkErr, { rollbackOnErr = false, alwaysPoisonOnErr = false }, fn) {
  let client;
  let poisoned = false;
  let released = false;
  const releaseOnce = (destroy) => {
    if (released || !client) return;
    released = true;
    try {
      const p = client.release(destroy);
      p?.catch?.(() => {});
      return p;
    } catch {}
  };
  const onAbort = () => {
    poisoned = true;
    try { client?.cancel?.(); } catch {}
    releaseOnce(true);
  };
  try {
    const connP = Promise.resolve(adapter.connect());
    connP.then((c) => {
      if (signal?.aborted && !client && c) { try { Promise.resolve(c.release(true)).catch(() => {}); } catch {} }
    }, () => {});
    client = await raceWithSignal(signal, connP);
    if (signal?.aborted) return mkErr(PG_ERR.DriverError, "Query aborted");
    return await fn(client, onAbort);
  } catch (e) {
    if (e?.[_PG_ABORT_ERR]) { poisoned = true; return mkErr(PG_ERR.DriverError, "Query aborted"); }
    poisoned = alwaysPoisonOnErr || !isDefiniteCommitAbortError(e);
    if (rollbackOnErr && client && !released) { try { await client.query("ROLLBACK", []); } catch {} }
    const mapped = classifyPgError(e);
    return mkErr(mapped.err_code, mapped.message);
  } finally {
    try { await releaseOnce(poisoned); } catch {}
  }
}

async function runAutocommit(signal, handleId, sql, fragments, params, mode) {
  const isExec = mode === "exec";
  const mkErr = isExec ? execErr : rowsErr;
  if (signal?.aborted) return mkErr(PG_ERR.DriverError, "Query aborted");
  const h = _handles.get(handleId);
  if (!h) return mkErr(PG_ERR.DriverError, "Closed Postgres handle");

  if (h.kind === "sim") {
    const acq = await simAcquireConn(h.inst);
    if (!acq.ok) return mkErr(PG_ERR.DriverError, acq.error);
    try {
      await yieldTick(h.inst.asyncYieldTicks);
      return mode === "read"
        ? simExecRead(h.inst, h.inst.db, sql, fragments, params)
        : simExecWrite(h.inst, h.inst.db, sql, params, !isExec);
    } finally {
      simReleaseConn(h.inst, acq.conn, false);
    }
  }

  if (mode === "read") {
    const verr = validateReadFragmentsAndQuery(sql, fragments);
    if (verr) return rowsErr(PG_ERR.ReadOnlyViolation, verr);
  }
  const rw = rewritePgPlaceholders(sql, true);
  if (!rw.ok) return mkErr(PG_ERR.SyntaxError, rw.error);
  const bound = bindParams(params, false);
  if (mode === "read" && rw.paramCount !== bound.length) {
    return rowsErr(PG_ERR.SyntaxError, `Parameter count mismatch (${rw.paramCount} vs ${bound.length})`);
  }

  return withLiveClient(
    h.adapter, signal, mkErr,
    { rollbackOnErr: mode === "read", alwaysPoisonOnErr: mode === "read" },
    async (client, onAbort) => {
      if (mode === "read" && client.queryRead) return rowsOk(resultRows(await raceWithSignal(signal, client.queryRead(rw.sql, bound), onAbort)));
      if (mode === "read") await raceWithSignal(signal, client.query(BEGIN_READ, []), onAbort);
      const r = await raceWithSignal(signal, client.query(rw.sql, bound), onAbort);
      if (mode === "read") await raceWithSignal(signal, client.query("COMMIT", []), onAbort);
      if (isExec) return { err_code: PG_ERR.Ok, message: "", changes: Number(r?.rowCount ?? 0) };
      return rowsOk(resultRows(r));
    },
  );
}

export const pg_query_read = (signal, handleId, sql, fragments, params) => runAutocommit(signal, handleId, sql, fragments, params, "read");
export const pg_query_write = (signal, handleId, sql, params) => runAutocommit(signal, handleId, sql, null, params, "write");
export const pg_execute = (signal, handleId, sql, params) => runAutocommit(signal, handleId, sql, null, params, "exec");

export async function pg_begin_tx(signal, handleId, readOnly) {
  const mkErr = (err_code, message) => ({ err_code, message, conn_id: 0, tx_id: 0 });
  if (signal?.aborted) return mkErr(PG_ERR.DriverError, "Transaction begin aborted");
  const h = _handles.get(handleId);
  if (!h) return mkErr(PG_ERR.DriverError, "Closed Postgres handle");

  if (h.kind === "sim") {
    const acq = await simAcquireConn(h.inst);
    if (!acq.ok) return mkErr(PG_ERR.DriverError, acq.error);
    let txDb = null;
    try {
      await yieldTick(h.inst.asyncYieldTicks);
      if (signal?.aborted) { simReleaseConn(h.inst, acq.conn, false); return mkErr(PG_ERR.DriverError, "Transaction begin aborted"); }
      txDb = h.inst.db.clone();
      h.inst.queryLog.push("BEGIN");
      if (readOnly) h.inst.queryLog.push("SET TRANSACTION READ ONLY");
      const txId = h.inst.nextTxId++;
      h.inst.activeTxs.set(txId, { txId, handleId, conn: acq.conn, db: txDb, writeOps: [], readOnly: Boolean(readOnly), failed: false, open: true });
      return { err_code: PG_ERR.Ok, message: "", conn_id: acq.conn.id, tx_id: txId };
    } catch (e) {
      try { txDb?.close(); } catch {}
      simReleaseConn(h.inst, acq.conn, true);
      const mapped = classifyPgError(e);
      return mkErr(mapped.err_code, mapped.message);
    }
  }

  let client;
  let beganOnServer = false;
  try {
    client = await h.adapter.connect();
    if (signal?.aborted) { try { await client.release(false); } catch {} return mkErr(PG_ERR.DriverError, "Transaction begin aborted"); }
    await client.query(readOnly ? BEGIN_READ : "BEGIN", []);
    beganOnServer = true;
    if (signal?.aborted) {
      try { await client.query("ROLLBACK", []); } catch {}
      try { await client.release(true); } catch {}
      return mkErr(PG_ERR.DriverError, "Transaction begin aborted");
    }
    const txId = h.nextTxId++;
    h.txs.set(txId, { txId, client, readOnly: Boolean(readOnly), failed: false, open: true });
    return { err_code: PG_ERR.Ok, message: "", conn_id: txId, tx_id: txId };
  } catch (e) {
    if (beganOnServer) { try { await client.query("ROLLBACK", []); } catch {} }
    try { if (client) await client.release(true); } catch {}
    const mapped = classifyPgError(e);
    return mkErr(mapped.err_code, mapped.message);
  }
}

async function rollbackLiveTx(tx) {
  let poisoned = Boolean(tx.poisoned);
  if (!poisoned) {
    try { await tx.client.query("ROLLBACK", []); }
    catch { poisoned = true; }
  }
  if (!tx.released) {
    tx.released = true;
    try { await tx.client.release(poisoned); } catch {}
  }
}

export async function pg_commit_tx(handleId, _connId, txId) {
  const h = _handles.get(handleId);
  if (!h) return { status: 1, err_code: PG_ERR.TransactionError, message: "Closed Postgres handle" };
  if (h.kind === "sim") {
    const tx = h.inst.activeTxs.get(txId);
    if (!tx?.open) return { status: 1, err_code: PG_ERR.TransactionError, message: "Transaction already finalized" };
    tx.open = false;
    h.inst.activeTxs.delete(txId);
    await yieldTick(h.inst.asyncYieldTicks);
    if (tx.failed) {
      try { tx.db?.close(); } catch {}
      h.inst.queryLog.push("ROLLBACK");
      simReleaseConn(h.inst, tx.conn, false);
      return { status: 1, err_code: PG_ERR.TransactionError, message: "Transaction was aborted due to prior statement error and rolled back" };
    }
    if (h.inst.commitDropArmed) {
      const applyBefore = h.inst.commitDropApplyBefore;
      h.inst.commitDropArmed = false;
      try { if (applyBefore) simApplyTxWriteOps(h.inst.db, tx.writeOps); } catch {}
      try { tx.db?.close(); } catch {}
      h.inst.queryLog.push("COMMIT /* SOCKET_DROP -> CommitUnknown */");
      simReleaseConn(h.inst, tx.conn, true);
      return { status: 2, err_code: PG_ERR.Ok, message: "Socket dropped mid-COMMIT; commit outcome unknown" };
    }
    try {
      simApplyTxWriteOps(h.inst.db, tx.writeOps);
      try { tx.db?.close(); } catch {}
      h.inst.queryLog.push("COMMIT");
      simReleaseConn(h.inst, tx.conn, false);
      return { status: 0, err_code: PG_ERR.Ok, message: "" };
    } catch (e) {
      try { tx.db?.close(); } catch {}
      simReleaseConn(h.inst, tx.conn, true);
      const mapped = classifyPgError(e);
      return { status: 1, err_code: mapped.err_code, message: mapped.message };
    }
  }

  const tx = h.txs.get(txId);
  if (!tx?.open) return { status: 1, err_code: PG_ERR.TransactionError, message: "Transaction already finalized" };
  tx.open = false;
  h.txs.delete(txId);
  if (tx.failed) {
    await rollbackLiveTx(tx);
    return { status: 1, err_code: PG_ERR.TransactionError, message: "Transaction was aborted due to prior statement/decode error and rolled back" };
  }
  let rolledBackByServer = false;
  try {
    const r = await tx.client.query("COMMIT", []);
    if (typeof r?.command === "string" && r.command.toUpperCase() === "ROLLBACK") rolledBackByServer = true;
  } catch (e) {
    const definiteAbort = isDefiniteCommitAbortError(e);
    if (!tx.released) { tx.released = true; try { await tx.client.release(!definiteAbort); } catch {} }
    if (!definiteAbort) return { status: 2, err_code: PG_ERR.Ok, message: String(e?.message ?? "Commit outcome unknown") };
    const mapped = classifyPgError(e);
    return { status: 1, err_code: mapped.err_code, message: mapped.message };
  }
  if (!tx.released) { tx.released = true; try { await tx.client.release(false); } catch {} }
  return rolledBackByServer
    ? { status: 1, err_code: PG_ERR.TransactionError, message: "Transaction was aborted and rolled back by Postgres (COMMIT returned ROLLBACK)" }
    : { status: 0, err_code: PG_ERR.Ok, message: "" };
}

export async function pg_rollback_tx(handleId, _connId, txId) {
  const h = _handles.get(handleId);
  if (!h) return;
  if (h.kind === "sim") {
    const tx = h.inst.activeTxs.get(txId);
    if (!tx?.open) return;
    tx.open = false;
    h.inst.activeTxs.delete(txId);
    let quarantine = false;
    try { tx.db?.close(); h.inst.queryLog.push("ROLLBACK"); } catch { quarantine = true; }
    simReleaseConn(h.inst, tx.conn, quarantine);
    return;
  }
  const tx = h.txs.get(txId);
  if (!tx?.open) return;
  tx.open = false;
  h.txs.delete(txId);
  await rollbackLiveTx(tx);
}

async function runTxQuery(signal, handleId, txId, sql, fragments, params, mode) {
  const isExec = mode === "exec";
  const mkErr = isExec ? execErr : rowsErr;
  if (signal?.aborted) return mkErr(PG_ERR.DriverError, "Query aborted");
  const h = _handles.get(handleId);
  if (!h) return mkErr(PG_ERR.DriverError, "Closed Postgres handle");

  const tx = h.kind === "sim" ? h.inst.activeTxs.get(txId) : h.txs.get(txId);
  if (!tx?.open) return mkErr(PG_ERR.TransactionError, "Transaction is not active");
  if (mode !== "read" && tx.readOnly) {
    return mkErr(PG_ERR.ReadOnlyViolation, `cannot execute write ${isExec ? "statement" : "query"} in a read-only transaction`);
  }
  if (tx.failed) return mkErr(PG_ERR.TransactionError, "current transaction is aborted, commands ignored until end of transaction block");

  if (h.kind === "sim") {
    await yieldTick(h.inst.asyncYieldTicks);
    const res = mode === "read"
      ? simExecRead(h.inst, tx.db, sql, fragments, params)
      : simExecWrite(h.inst, tx.db, sql, params, !isExec, tx.writeOps);
    if (res.err_code !== PG_ERR.Ok && !(mode === "read" && res.err_code === PG_ERR.ReadOnlyViolation)) tx.failed = true;
    return res;
  }

  if (mode === "read") {
    const verr = validateReadFragmentsAndQuery(sql, fragments);
    if (verr) return rowsErr(PG_ERR.ReadOnlyViolation, verr);
  }
  const rw = rewritePgPlaceholders(sql, true);
  if (!rw.ok) return mkErr(PG_ERR.SyntaxError, rw.error);
  const onAbort = () => {
    tx.failed = tx.poisoned = true;
    try { tx.client?.cancel?.(); } catch {}
    if (!tx.released) { tx.released = true; try { Promise.resolve(tx.client.release(true)).catch(() => {}); } catch {} }
  };
  try {
    const r = await raceWithSignal(signal, tx.client.query(rw.sql, bindParams(params, false)), onAbort);
    if (isExec) return { err_code: PG_ERR.Ok, message: "", changes: Number(r?.rowCount ?? 0) };
    return rowsOk(resultRows(r));
  } catch (e) {
    tx.failed = true;
    if (e?.[_PG_ABORT_ERR]) return mkErr(PG_ERR.DriverError, "Query aborted");
    const mapped = classifyPgError(e);
    return mkErr(mapped.err_code, mapped.message);
  }
}

export const pg_tx_query_read = (signal, handleId, _connId, txId, sql, fragments, params) => runTxQuery(signal, handleId, txId, sql, fragments, params, "read");
export const pg_tx_query_write = (signal, handleId, _connId, txId, sql, params) => runTxQuery(signal, handleId, txId, sql, null, params, "write");
export const pg_tx_execute = (signal, handleId, _connId, txId, sql, params) => runTxQuery(signal, handleId, txId, sql, null, params, "exec");

async function closeLiveCursor(cur, poisoned = false) {
  if (!cur || cur.closed) return;
  cur.closed = true;
  if (!cur.client) return;
  try {
    if (!poisoned) {
      try { await cur.client.query(`CLOSE ${cur.cursorName}`, []); } catch {}
      try { await cur.client.query("COMMIT", []); } catch { poisoned = true; }
    } else {
      try { await cur.client.query("ROLLBACK", []); } catch {}
    }
  } finally {
    try { await cur.client.release(poisoned); } catch {}
    cur.client = null;
  }
}

export async function pg_open_stream(signal, handleId, sql, fragments, params, maxRows, maxBytes, idleTimeoutMs) {
  const mkErr = (err_code, message) => ({ err_code, message, cursor_id: 0 });
  if (signal?.aborted) return mkErr(PG_ERR.DriverError, "Stream open aborted");
  const h = _handles.get(handleId);
  if (!h) return mkErr(PG_ERR.DriverError, "Closed Postgres handle");
  if (maxRows <= 0 || maxBytes <= 0 || idleTimeoutMs < 0) return mkErr(PG_ERR.DriverError, "Invalid stream limits");

  if (h.kind === "sim") {
    const res = await pg_query_read(signal, handleId, sql, fragments, params);
    if (res.err_code !== PG_ERR.Ok) return mkErr(res.err_code, res.message);
    const cid = h.inst.nextCursorId++;
    h.inst.cursors.set(cid, { id: cid, kind: "sim", handleId, rows: res.rows, idx: 0, idleTimeoutMs, lastActivityAt: Date.now(), closed: false });
    return { err_code: PG_ERR.Ok, message: "", cursor_id: cid };
  }

  const verr = validateReadFragmentsAndQuery(sql, fragments);
  if (verr) return mkErr(PG_ERR.ReadOnlyViolation, verr);
  const rw = rewritePgPlaceholders(sql, true);
  if (!rw.ok) return mkErr(PG_ERR.SyntaxError, rw.error);
  const bound = bindParams(params, false);
  if (rw.paramCount !== bound.length) return mkErr(PG_ERR.SyntaxError, `Parameter count mismatch (${rw.paramCount} vs ${bound.length})`);

  let client, began = false, released = false;
  const releaseOnce = (destroy) => {
    if (released || !client) return;
    released = true;
    try { const p = client.release(destroy); p?.catch?.(() => {}); return p; } catch {}
  };
  const onAbort = () => { try { client?.cancel?.(); } catch {} releaseOnce(true); };
  try {
    const connP = Promise.resolve(h.adapter.connect());
    connP.then((c) => { if (signal?.aborted && !client && c) { try { Promise.resolve(c.release(true)).catch(() => {}); } catch {} } }, () => {});
    client = await raceWithSignal(signal, connP);
    if (signal?.aborted) { await releaseOnce(false); return mkErr(PG_ERR.DriverError, "Stream open aborted"); }
    await raceWithSignal(signal, client.query("BEGIN TRANSACTION READ ONLY", []), onAbort);
    began = true;
    const cid = h.nextCursorId++;
    const cursorName = `_taut_cur_${cid}`;
    await raceWithSignal(signal, client.query(`DECLARE ${cursorName} NO SCROLL CURSOR FOR ${rw.sql}`, bound), onAbort);
    h.cursors.set(cid, {
      id: cid, kind: "live", handleId, client, cursorName, maxRows, deliveredRows: 0,
      batchSize: Math.min(64, Math.max(1, maxRows + 1)), buffer: [], idx: 0, exhausted: false,
      idleTimeoutMs, lastActivityAt: Date.now(), closed: false,
    });
    return { err_code: PG_ERR.Ok, message: "", cursor_id: cid };
  } catch (e) {
    if (e?.[_PG_ABORT_ERR]) return mkErr(PG_ERR.DriverError, "Stream open aborted");
    if (began && !released) { try { await client.query("ROLLBACK", []); } catch {} }
    try { await releaseOnce(true); } catch {}
    const mapped = classifyPgError(e);
    return mkErr(mapped.err_code, mapped.message);
  }
}

export async function pg_stream_next(signal, handleId, cursorId) {
  const doneResp = (err_code = PG_ERR.Ok, message = "") => ({ err_code, message, done: true, row: null, row_bytes: 0 });
  if (signal?.aborted) return doneResp(PG_ERR.DriverError, "Stream aborted");
  const h = _handles.get(handleId);
  if (!h) return doneResp(PG_ERR.DriverError, "Closed Postgres handle");
  const map = h.kind === "sim" ? h.inst.cursors : h.cursors;
  const cur = map.get(cursorId);
  if (!cur || cur.closed) return doneResp();

  const now = Date.now();
  if (cur.idleTimeoutMs > 0 && now - cur.lastActivityAt > cur.idleTimeoutMs) {
    map.delete(cursorId);
    if (cur.kind === "live") await closeLiveCursor(cur, false);
    else cur.closed = true;
    return doneResp(PG_ERR.DriverError, "Postgres cursor idle timeout exceeded");
  }
  cur.lastActivityAt = now;

  if (cur.kind === "sim") {
    if (cur.idx >= cur.rows.length) { cur.closed = true; map.delete(cursorId); return doneResp(); }
    return streamRow(cur.rows[cur.idx++]);
  }

  try {
    if (cur.idx >= cur.buffer.length && !cur.exhausted) {
      const fetchN = Math.min(cur.batchSize, Math.max(1, cur.maxRows + 1 - cur.deliveredRows));
      const onAbort = () => {
        map.delete(cursorId);
        cur.closed = true;
        try { cur.client?.cancel?.(); } catch {}
        try { Promise.resolve(cur.client?.release(true)).catch(() => {}); } catch {}
        cur.client = null;
      };
      const r = await raceWithSignal(signal, cur.client.query(`FETCH ${fetchN} FROM ${cur.cursorName}`, []), onAbort);
      const rows = Array.isArray(r?.rows) ? r.rows : [];
      if (rows.length === 0) cur.exhausted = true;
      else { cur.buffer = resultRows(r); cur.idx = 0; }
    }
    if (cur.idx >= cur.buffer.length) { map.delete(cursorId); await closeLiveCursor(cur, false); return doneResp(); }
    const next = streamRow(cur.buffer[cur.idx++]);
    cur.deliveredRows++;
    return next;
  } catch (e) {
    map.delete(cursorId);
    if (e?.[_PG_ABORT_ERR]) return doneResp(PG_ERR.DriverError, "Stream aborted");
    await closeLiveCursor(cur, true);
    const mapped = classifyPgError(e);
    return doneResp(mapped.err_code, mapped.message);
  }
}

export async function pg_stream_close(handleId, cursorId) {
  const h = _handles.get(handleId);
  if (!h) return;
  const map = h.kind === "sim" ? h.inst.cursors : h.cursors;
  const cur = map.get(cursorId);
  if (!cur) return;
  map.delete(cursorId);
  if (cur.kind === "live") await closeLiveCursor(cur, false);
  else cur.closed = true;
}

async function runMigrationPlan(migrations, ops) {
  await ops.exec("CREATE TABLE IF NOT EXISTS _taut_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL, applied_at BIGINT NOT NULL)");
  const existing = await ops.listExisting();
  const byVer = new Map(existing.map((row) => [Number(row.version), { name: String(row.name), sha256: String(row.sha256) }]));
  const declared = new Set();
  let prevV = -1;

  for (const m of migrations) {
    const v = Number(m.version);
    if (!Number.isSafeInteger(v) || v <= prevV) {
      return { err_code: PG_ERR.MigrationError, message: `Migration versions must strictly increase (saw ${v} after ${prevV})`, detail_int: v };
    }
    prevV = v;
    declared.add(v);
    const hash = sha256Hex(String(m.sql));
    const applied = byVer.get(v);
    if (applied) {
      if (applied.sha256 !== hash) {
        return { err_code: PG_ERR.MigrationTampered, message: `Migration v${v} ('${m.name}') SHA-256 mismatch`, detail_int: v };
      }
      continue;
    }
    try {
      await ops.applyOne(v, String(m.name), String(m.sql), hash);
    } catch (e) {
      return { err_code: PG_ERR.MigrationError, message: String(e?.message ?? e), detail_int: v };
    }
  }
  for (const [v, info] of byVer) {
    if (!declared.has(v)) {
      return { err_code: PG_ERR.MigrationMissing, message: `Applied migration v${v} ('${info.name}') missing from list`, detail_int: v };
    }
  }
  return { err_code: PG_ERR.Ok, message: "", detail_int: 0 };
}

export async function pg_migrate(handleId, migrations) {
  const h = _handles.get(handleId);
  if (!h) return { err_code: PG_ERR.DriverError, message: "Closed Postgres handle", detail_int: 0 };
  if (!Array.isArray(migrations)) return { err_code: PG_ERR.MigrationError, message: "Expected migrations array", detail_int: 0 };

  if (h.kind === "sim") {
    try {
      return await runMigrationPlan(migrations, {
        exec: (s) => h.inst.db.exec(s),
        listExisting: () => h.inst.db.all("SELECT version, name, sha256 FROM _taut_migrations ORDER BY version ASC", []),
        applyOne: (v, name, sql, hash) => {
          h.inst.db.exec("BEGIN IMMEDIATE");
          try {
            h.inst.db.exec(pgMigrationDdlForSimSqlite(sql));
            h.inst.db.run("INSERT INTO _taut_migrations (version, name, sha256, applied_at) VALUES (?, ?, ?, ?)", [v, name, hash, Date.now()]);
            h.inst.db.exec("COMMIT");
          } catch (e) {
            try { h.inst.db.exec("ROLLBACK"); } catch {}
            throw e;
          }
        },
      });
    } catch (e) {
      return { err_code: PG_ERR.MigrationError, message: String(e?.message ?? e), detail_int: 0 };
    }
  }

  const PG_MIGRATION_ADVISORY_LOCK_KEY = 746175740001;
  let client, locked = false;
  try {
    client = await h.adapter.connect();
    await client.query(`SELECT pg_advisory_lock(${PG_MIGRATION_ADVISORY_LOCK_KEY})`, []);
    locked = true;
    return await runMigrationPlan(migrations, {
      exec: (s) => client.query(s, []),
      listExisting: async () => (await client.query("SELECT version, name, sha256 FROM _taut_migrations ORDER BY version ASC", [])).rows ?? [],
      applyOne: async (v, name, sql, hash) => {
        await client.query("BEGIN", []);
        try {
          await client.query(sql, []);
          await client.query("INSERT INTO _taut_migrations (version, name, sha256, applied_at) VALUES ($1, $2, $3, $4)", [v, name, hash, Date.now()]);
          await client.query("COMMIT", []);
        } catch (e) {
          try { await client.query("ROLLBACK", []); } catch {}
          throw e;
        }
      },
    });
  } catch (e) {
    return { err_code: PG_ERR.MigrationError, message: String(e?.message ?? e), detail_int: 0 };
  } finally {
    if (locked && client) { try { await client.query(`SELECT pg_advisory_unlock(${PG_MIGRATION_ADVISORY_LOCK_KEY})`, []); } catch {} }
    try { if (client) await client.release(false); } catch {}
  }
}

// ---------------------------------------------------------------------------
// 6. `SimPg` Inspection & Deterministic Fault-Injection Helpers
// ---------------------------------------------------------------------------
export function sim_pg_reset(key) {
  const k = String(key || "default");
  const prev = _simInstances.get(k);
  if (!prev) return;
  for (const [, tx] of prev.activeTxs) { try { tx.db?.close(); } catch {} }
  prev.activeTxs.clear();
  try { prev.db.close(); } catch {}
  _simInstances.delete(k);
}

export function sim_pg_inject_commit_drop(key, applyBeforeDrop) {
  const inst = getOrCreateSimInstance(key);
  inst.commitDropArmed = true;
  inst.commitDropApplyBefore = Boolean(applyBeforeDrop);
}

export function sim_pg_inject_statement_crash(key, afterNStmts) {
  const inst = getOrCreateSimInstance(key);
  inst.stmtCounter = 0;
  inst.crashAfterStmts = Number(afterNStmts);
}

export const sim_pg_query_log = (key) => getOrCreateSimInstance(key).queryLog.slice();
export const sim_pg_clear_query_log = (key) => { getOrCreateSimInstance(key).queryLog.length = 0; };

export function sim_pg_pool_stats(key) {
  const inst = getOrCreateSimInstance(key);
  return {
    opening: inst.opening,
    idle: inst.idle.length,
    leased: inst.leased,
    quarantined: inst.quarantined,
    waiters: inst.waiters.filter((w) => !w.done).length,
    total_borrows: inst.totalBorrows,
    total_timeouts: inst.totalTimeouts,
  };
}
