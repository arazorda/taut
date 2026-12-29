// Taut Tier-2 Package — Async PostgreSQL Runtime (`runtime/taut_pg.mjs`)
// Zero npm dependencies! Works identically on Bun (`bun:sqlite` for SimPg) and
// Node 22+ (`node:sqlite` for SimPg), plus a pluggable real Postgres client
// adapter interface (`registerPgAdapter`, `wrapNodePgPool`, `wrapBunSql`).
//
// Security & Concurrency Guarantees:
// - ZERO module-global row stash (`_lastDecodedRows` does not exist!): every
//   query returns a fresh per-request `{ err_code, message, detail_int, rows_json }`.
// - Defense-in-depth Postgres read-validator mirroring `TautPg.Validator`:
//   handles `$$...$$` / `$tag$...$tag$`, nested `/* /* */ */`, `E'...'`,
//   and bans Postgres write/DDL/admin/session keywords & side-effecting functions.
// - Canonical `?` -> `$1, $2, ...` rewriter skipping strings, dollar-quotes,
//   identifiers, and nested block comments.
// - Explicit 3-way commit outcome (`0=Committed`, `1=Error/RolledBack`, `2=CommitUnknown`).
// - `SET TRANSACTION READ ONLY` enforced on read transactions.
// - Bounded cursors with `max_rows`, `max_bytes`, and `idle_timeout_ms`.

import { createRequire } from "node:module";

const TEXT_ENCODER = new TextEncoder();
const MAX_SAFE_BIG = 9007199254740991n;
const MIN_SAFE_BIG = -9007199254740991n;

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

// ---------------------------------------------------------------------------
// 1. Synchronous Pure-JS SHA-256 (for tamper-checked `_taut_migrations`)
// ---------------------------------------------------------------------------
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Hex(input) {
  const bytes = typeof input === "string" ? TEXT_ENCODER.encode(input) : input;
  const len = bytes.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(paddedLen - 8, bitLenHi, false);
  dv.setUint32(paddedLen - 4, bitLenLo, false);
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((x) => x.toString(16).padStart(8, "0")).join("");
}

// ---------------------------------------------------------------------------
// 2. Defense-in-Depth PostgreSQL Read Validator & `?` -> `$1..$N` Rewriter
// ---------------------------------------------------------------------------
const BANNED_PG_KEYWORDS = new Set([
  "insert", "update", "delete", "replace", "create", "drop", "alter",
  "truncate", "copy", "do", "call", "merge", "set", "reset", "lock",
  "grant", "revoke", "listen", "notify", "prepare", "execute", "deallocate",
  "cluster", "refresh", "begin", "commit", "rollback", "savepoint",
  "vacuum", "reindex", "analyze", "comment", "discard", "checkpoint",
  "reassign", "import", "load", "security",
]);

const BANNED_PG_FUNCTIONS = new Set([
  "nextval", "setval",
  "pg_notify",
  "pg_advisory_lock", "pg_advisory_lock_shared",
  "pg_advisory_xact_lock", "pg_advisory_xact_lock_shared",
  "pg_try_advisory_lock", "pg_try_advisory_lock_shared",
  "pg_try_advisory_xact_lock", "pg_try_advisory_xact_lock_shared",
  "pg_advisory_unlock", "pg_advisory_unlock_shared", "pg_advisory_unlock_all",
  "pg_logical_emit_message",
  "pg_sleep", "pg_sleep_for", "pg_sleep_until",
  "pg_terminate_backend", "pg_cancel_backend",
  "lo_import", "lo_export", "lo_create", "lo_unlink", "lo_from_bytea", "lo_put",
  "dblink", "dblink_exec", "dblink_connect", "dblink_send_query",
  "pg_file_write", "pg_file_unlink", "pg_file_rename",
  "pg_reload_conf", "pg_rotate_logfile", "set_config",
]);

const isWs = (c) => c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11;
const isAlpha = (c) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isDigit = (c) => c >= 48 && c <= 57;
const isIdentStart = (c) => isAlpha(c) || c === 95 || c >= 128;
const isIdentCont = (c) => isAlpha(c) || isDigit(c) || c === 95 || c === 36 || c >= 128;
const isDollarTagStart = (c) => isAlpha(c) || c === 95 || c >= 128;
const isDollarTagCont = (c) => isAlpha(c) || isDigit(c) || c === 95 || c >= 128;

function parseDollarTagEnd(sql, start) {
  const n = sql.length;
  let j = start + 1;
  if (j >= n) return -1;
  if (sql.charCodeAt(j) === 36) return j + 1;
  if (!isDollarTagStart(sql.charCodeAt(j))) return -1;
  j++;
  while (j < n) {
    const ch = sql.charCodeAt(j);
    if (ch === 36) return j + 1;
    if (!isDollarTagCont(ch)) return -1;
    j++;
  }
  return -1;
}

function scanNestedBlockComment(sql, startAfterOpen) {
  const n = sql.length;
  let i = startAfterOpen;
  let depth = 1;
  while (depth > 0) {
    if (i + 1 >= n) return -1;
    const c0 = sql.charCodeAt(i);
    const c1 = sql.charCodeAt(i + 1);
    if (c0 === 47 && c1 === 42) {
      depth++;
      i += 2;
    } else if (c0 === 42 && c1 === 47) {
      depth--;
      i += 2;
    } else {
      i++;
    }
  }
  return i;
}

function scanEscapeString(sql, startAfterOpen) {
  const n = sql.length;
  let i = startAfterOpen;
  while (i < n) {
    const c = sql.charCodeAt(i);
    if (c === 92) {
      if (i + 1 >= n) return -1;
      i += 2;
      continue;
    }
    if (c === 39) {
      if (i + 1 < n && sql.charCodeAt(i + 1) === 39) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return -1;
}

function scanSingleQuote(sql, startAfterOpen) {
  const n = sql.length;
  let i = startAfterOpen;
  while (i < n) {
    if (sql.charCodeAt(i) === 39) {
      if (i + 1 < n && sql.charCodeAt(i + 1) === 39) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return -1;
}

export function validatePgReadLiteral(sql, requireLeadingReadKw = true) {
  if (typeof sql !== "string" || sql.trim().length === 0) {
    return "SqlAsync.read requires a non-empty SQL literal";
  }
  if (sql.includes("${")) {
    return "SqlAsync.read forbids raw interpolation '${...}'; use '?' bound parameters";
  }
  const n = sql.length;
  for (let k = 0; k < n; k++) {
    if (sql.charCodeAt(k) === 0) {
      return "SqlAsync.read forbids NUL bytes in SQL literal";
    }
  }
  let tokCount = 0;
  let kw0 = "";
  let kw1 = "";
  let sawSelectOrValues = false;
  let i = 0;
  while (i < n) {
    const c = sql.charCodeAt(i);
    if (isWs(c)) { i++; continue; }
    if (c === 45 && i + 1 < n && sql.charCodeAt(i + 1) === 45) {
      return "SqlAsync.read forbids '--' line comments";
    }
    if (c === 47 && i + 1 < n && sql.charCodeAt(i + 1) === 42) {
      const end = scanNestedBlockComment(sql, i + 2);
      if (end < 0) return "SqlAsync.read forbids unclosed nested '/* ... */' block comment";
      i = end;
      continue;
    }
    if (c === 42 && i + 1 < n && sql.charCodeAt(i + 1) === 47) {
      return "SqlAsync.read forbids unmatched '*/' block comment terminator";
    }
    if (c === 59) {
      return "SqlAsync.read forbids unquoted semicolon ';'";
    }
    if ((c === 85 || c === 117) && i + 1 < n && sql.charCodeAt(i + 1) === 38) {
      return "SqlAsync.read forbids U& Unicode-escaped identifiers and string literals";
    }
    if ((c === 69 || c === 101) && i + 1 < n && sql.charCodeAt(i + 1) === 39) {
      const end = scanEscapeString(sql, i + 2);
      if (end < 0) return "SqlAsync.read forbids unclosed E'...' escape string literal";
      if (tokCount === 0) kw0 = "<lit>";
      tokCount++;
      i = end;
      continue;
    }
    if (c === 39) {
      const end = scanSingleQuote(sql, i + 1);
      if (end < 0) return "SqlAsync.read forbids unclosed single-quoted string literal";
      if (tokCount === 0) kw0 = "<lit>";
      tokCount++;
      i = end;
      continue;
    }
    if (c === 34) {
      i++;
      let ident = "";
      let closed = false;
      while (i < n) {
        if (sql.charCodeAt(i) === 34) {
          if (i + 1 < n && sql.charCodeAt(i + 1) === 34) {
            ident += '"';
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        ident += sql[i++];
      }
      if (!closed) return "SqlAsync.read forbids unclosed double-quoted identifier";
      const low = ident.toLowerCase();
      if (BANNED_PG_FUNCTIONS.has(low)) {
        return `SqlAsync.read forbids side-effecting Postgres function '${low}'`;
      }
      if (tokCount === 0) kw0 = "<ident>";
      tokCount++;
      continue;
    }
    if (c === 36) {
      const tagEnd = parseDollarTagEnd(sql, i);
      if (tagEnd >= 0) {
        const tag = sql.slice(i, tagEnd);
        const closePos = sql.indexOf(tag, tagEnd);
        if (closePos < 0) return "SqlAsync.read forbids unclosed dollar-quoted string literal";
        if (tokCount === 0) kw0 = "<lit>";
        tokCount++;
        i = closePos + tag.length;
        continue;
      }
      i++;
      while (i < n && isIdentCont(sql.charCodeAt(i))) i++;
      if (tokCount === 0) kw0 = "<param>";
      tokCount++;
      continue;
    }
    if (isIdentStart(c)) {
      const start = i;
      i++;
      while (i < n && isIdentCont(sql.charCodeAt(i))) i++;
      const tok = sql.slice(start, i).toLowerCase();
      if (BANNED_PG_KEYWORDS.has(tok)) {
        return `SqlAsync.read forbids Postgres write/DDL/admin keyword '${tok}'`;
      }
      if (BANNED_PG_FUNCTIONS.has(tok)) {
        return `SqlAsync.read forbids side-effecting Postgres function '${tok}'`;
      }
      if (tok === "select" || tok === "values") sawSelectOrValues = true;
      if (tokCount === 0) kw0 = tok;
      else if (tokCount === 1) kw1 = tok;
      tokCount++;
      continue;
    }
    if (tokCount === 0) kw0 = "<op>";
    tokCount++;
    i++;
  }
  if (tokCount === 0) return "SqlAsync.read requires at least one SQL token";
  if (requireLeadingReadKw) {
    if (kw0 === "select" || kw0 === "values" || kw0 === "table") return null;
    if (kw0 === "with") {
      return sawSelectOrValues ? null : "SqlAsync.read WITH query must be a read-only WITH ... SELECT/VALUES";
    }
    if (kw0 === "explain") {
      const ok = kw1 === "select" || kw1 === "values" || kw1 === "table" || (kw1 === "with" && sawSelectOrValues);
      return ok ? null : "SqlAsync.read EXPLAIN must target SELECT, VALUES, TABLE, or read-only WITH ... SELECT";
    }
    return "SqlAsync.read Postgres query must start with SELECT, VALUES, TABLE, EXPLAIN, or read-only WITH ... SELECT";
  }
  return null;
}

export function rewritePgPlaceholders(sql) {
  const n = sql.length;
  let out = "";
  let pnum = 0;
  let sawDollarParam = false;
  let i = 0;
  while (i < n) {
    const c = sql.charCodeAt(i);
    if (c === 45 && i + 1 < n && sql.charCodeAt(i + 1) === 45) {
      const start = i;
      i += 2;
      while (i < n && sql.charCodeAt(i) !== 10) i++;
      if (i < n) i++;
      out += sql.slice(start, i);
      continue;
    }
    if (c === 47 && i + 1 < n && sql.charCodeAt(i + 1) === 42) {
      const end = scanNestedBlockComment(sql, i + 2);
      if (end < 0) return { ok: false, error: "Unclosed nested '/* ... */' block comment" };
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if ((c === 69 || c === 101) && i + 1 < n && sql.charCodeAt(i + 1) === 39) {
      const end = scanEscapeString(sql, i + 2);
      if (end < 0) return { ok: false, error: "Unclosed E'...' escape string literal" };
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if (isIdentStart(c)) {
      const start = i;
      i++;
      while (i < n && isIdentCont(sql.charCodeAt(i))) i++;
      out += sql.slice(start, i);
      continue;
    }
    if (c === 39) {
      const end = scanSingleQuote(sql, i + 1);
      if (end < 0) return { ok: false, error: "Unclosed single-quoted string literal" };
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if (c === 34) {
      const start = i;
      i++;
      let closed = false;
      while (i < n) {
        if (sql.charCodeAt(i) === 34) {
          if (i + 1 < n && sql.charCodeAt(i + 1) === 34) { i += 2; continue; }
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return { ok: false, error: "Unclosed double-quoted identifier" };
      out += sql.slice(start, i);
      continue;
    }
    if (c === 36) {
      const tagEnd = parseDollarTagEnd(sql, i);
      if (tagEnd >= 0) {
        const tag = sql.slice(i, tagEnd);
        const closePos = sql.indexOf(tag, tagEnd);
        if (closePos < 0) return { ok: false, error: "Unclosed dollar-quoted string literal" };
        const end = closePos + tag.length;
        out += sql.slice(i, end);
        i = end;
        continue;
      }
      if (i + 1 < n && isDigit(sql.charCodeAt(i + 1))) {
        const start = i;
        i++;
        while (i < n && isDigit(sql.charCodeAt(i))) i++;
        sawDollarParam = true;
        out += sql.slice(start, i);
        continue;
      }
      out += "$";
      i++;
      continue;
    }
    if (c === 63) {
      if (i + 1 < n && sql.charCodeAt(i + 1) === 63) {
        out += "?";
        i += 2;
        continue;
      }
      pnum++;
      out += `$${pnum}`;
      i++;
      continue;
    }
    out += sql[i++];
  }
  if (sawDollarParam && pnum > 0) {
    return { ok: false, error: "Cannot mix positional '$n' parameters with canonical '?' placeholders" };
  }
  return { ok: true, sql: out, paramCount: pnum };
}

// ---------------------------------------------------------------------------
// 3. Parameter Binding & Lossless Row -> JSON Serialization
// ---------------------------------------------------------------------------
const SQL_PARAM_TAGS = ["Null", "Int", "Float", "Text", "Bool", "Bytes", "JsonArray"];

function sqlParamTag(p) {
  if (!p || typeof p !== "object") return null;
  if (typeof p.tag === "string") return p.tag;
  if (typeof p._tag === "number" && p._tag >= 0 && p._tag < SQL_PARAM_TAGS.length) {
    return SQL_PARAM_TAGS[p._tag];
  }
  return null;
}

function sqlParamPayload(p) {
  if (Object.hasOwn(p, "_0")) return p._0;
  if (Object.hasOwn(p, "value")) return p.value;
  return undefined;
}

function bytesToU8(b) {
  if (b instanceof Uint8Array) return b;
  if (b && b._u8 instanceof Uint8Array) return b._u8;
  if (b && Array.isArray(b.data)) return Uint8Array.from(b.data, (x) => x & 0xff);
  if (Array.isArray(b)) return Uint8Array.from(b, (x) => x & 0xff);
  throw new TypeError("Invalid Bytes parameter");
}

function paramToJsonVal(p) {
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
    case "Bool": return Boolean(v);
    case "Bytes": return Array.from(bytesToU8(v));
    case "JsonArray": return Array.isArray(v) ? v.map(paramToJsonVal) : [];
    default: throw new TypeError(`Unknown SqlParam tag '${tag}'`);
  }
}

function bindParams(params, boolAsInt) {
  if (!Array.isArray(params) || params.length === 0) return [];
  const out = new Array(params.length);
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if (p == null) { out[i] = null; continue; }
    const tag = sqlParamTag(p);
    if (!tag) { out[i] = p; continue; }
    const v = sqlParamPayload(p);
    switch (tag) {
      case "Null": out[i] = null; break;
      case "Int":
        if (!Number.isSafeInteger(v)) throw new RangeError("SqlParam.Int outside safe integer range");
        out[i] = v;
        break;
      case "Float":
        if (typeof v !== "number" || !Number.isFinite(v)) throw new RangeError("SqlParam.Float must be finite");
        out[i] = v === 0 ? 0 : v;
        break;
      case "Text": out[i] = String(v); break;
      case "Bool": out[i] = boolAsInt ? (v ? 1 : 0) : Boolean(v); break;
      case "Bytes": out[i] = bytesToU8(v); break;
      case "JsonArray": out[i] = JSON.stringify(Array.isArray(v) ? v.map(paramToJsonVal) : []); break;
      default: throw new TypeError(`Unknown SqlParam tag '${tag}'`);
    }
  }
  return out;
}

function normalizeInt8Val(raw, colName) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    if (!Number.isSafeInteger(raw)) {
      throw new RangeError(`Postgres int8 column '${colName}' overflows JS safe integer range: ${raw}`);
    }
    return raw === 0 ? 0 : raw;
  }
  if (typeof raw === "bigint") {
    if (raw < MIN_SAFE_BIG || raw > MAX_SAFE_BIG) {
      throw new RangeError(`Postgres int8 column '${colName}' overflows JS safe integer range: ${raw.toString(10)}`);
    }
    return Number(raw);
  }
  if (typeof raw === "string" && /^-?\d+$/.test(raw.trim())) {
    const bi = BigInt(raw.trim());
    if (bi < MIN_SAFE_BIG || bi > MAX_SAFE_BIG) {
      throw new RangeError(`Postgres int8 column '${colName}' overflows JS safe integer range: ${raw}`);
    }
    return Number(bi);
  }
  return raw;
}

const PG_INT64_MIN_BIG = -9223372036854775808n;
const PG_INT64_MAX_BIG = 9223372036854775807n;

function normalizeForJson(v, colName = "", isInt8 = false, int8StringFallback = false) {
  if (v === null || v === undefined) return null;
  if (isInt8) return normalizeInt8Val(v, colName);
  if (int8StringFallback && typeof v === "string" && /^-?(?:0|[1-9]\d{0,18})$/.test(v)) {
    const bi = BigInt(v);
    if (bi >= PG_INT64_MIN_BIG && bi <= PG_INT64_MAX_BIG) {
      if (bi < MIN_SAFE_BIG || bi > MAX_SAFE_BIG) {
        throw new RangeError(`Postgres int8 column '${colName}' overflows JS safe integer range: ${v}`);
      }
      return Number(bi);
    }
  }
  if (typeof v === "bigint") {
    if (v < MIN_SAFE_BIG || v > MAX_SAFE_BIG) {
      throw new RangeError(`Postgres int8 column '${colName}' overflows JS safe integer range: ${v.toString(10)}`);
    }
    return Number(v);
  }
  if (typeof v === "number") return v === 0 ? 0 : v;
  if (typeof v === "string" || typeof v === "boolean") return v;
  if (v instanceof Uint8Array) return { data: Array.from(v) };
  if (ArrayBuffer.isView(v)) return { data: Array.from(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
  if (v instanceof Date) return v.toISOString();
  return v;
}

function extractInt8FieldSet(fields) {
  if (!Array.isArray(fields) || fields.length === 0) return null;
  let set = null;
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    const oid = Number(f?.dataTypeID ?? f?.type ?? 0);
    if (f && oid === 20 && typeof f.name === "string") {
      if (!set) set = new Set();
      set.add(f.name);
    }
  }
  return set;
}

function rowToJson(rawRow, int8Cols = null, int8StringFallback = false) {
  if (rawRow === null || typeof rawRow !== "object") return JSON.stringify(rawRow);
  const plain = {};
  for (const k of Object.keys(rawRow)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    plain[k] = normalizeForJson(rawRow[k], k, Boolean(int8Cols && int8Cols.has(k)), int8StringFallback);
  }
  return JSON.stringify(plain);
}

const _PG_ABORT_ERR = Symbol("taut_pg_abort");

function raceWithSignal(signal, promise, onAbort = null) {
  if (!signal) return promise;
  if (signal.aborted) {
    try { if (onAbort) onAbort(); } catch {}
    const err = new Error("Query aborted");
    err[_PG_ABORT_ERR] = true;
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const abortHandler = () => {
      if (settled) return;
      settled = true;
      try { if (onAbort) onAbort(); } catch {}
      const err = new Error("Query aborted");
      err[_PG_ABORT_ERR] = true;
      reject(err);
    };
    signal.addEventListener("abort", abortHandler, { once: true });
    Promise.resolve(promise).then(
      (v) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abortHandler);
        resolve(v);
      },
      (e) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", abortHandler);
        reject(e);
      },
    );
  });
}

function classifyPgError(err) {
  const msg = String(err?.message ?? err ?? "Unknown Postgres driver error");
  const code = String(err?.code ?? "");
  const low = msg.toLowerCase();
  if (err instanceof RangeError || low.includes("overflows js safe integer")) {
    return { err_code: PG_ERR.Decode, message: msg };
  }
  if (
    code === "25006" ||
    low.includes("read-only") ||
    low.includes("readonly") ||
    low.includes("read only") ||
    low.includes("attempt to write a readonly")
  ) {
    return { err_code: PG_ERR.ReadOnlyViolation, message: msg };
  }
  if (
    code.startsWith("23") ||
    low.includes("unique") ||
    low.includes("constraint") ||
    low.includes("foreign key") ||
    low.includes("not null")
  ) {
    return { err_code: PG_ERR.ConstraintViolation, message: msg };
  }
  if (code.startsWith("42") || low.includes("syntax error") || low.includes("no such")) {
    return { err_code: PG_ERR.SyntaxError, message: msg };
  }
  if (code === "25P01" || code === "25P02" || code === "40001" || code === "40P01" || code === "40002") {
    return { err_code: PG_ERR.TransactionError, message: msg };
  }
  return { err_code: PG_ERR.DriverError, message: msg };
}

/**
 * Fail-closed COMMIT error classification:
 * Returns `true` ONLY when PostgreSQL returned an explicit SQLSTATE proving
 * the transaction definitely aborted and did NOT commit (e.g. `25P02`, `40001`,
 * `40P01`, `23*`, `22*`, `42*`).
 * All other failures — including `08007`, `40003`, `57P01`/`57P02`, network
 * errors, connection-closed, timeouts, and missing SQLSTATE — return `false`
 * so `pg_commit_tx` fails closed with `CommitUnknown` (`status: 2`).
 */
function isDefiniteCommitAbortError(err) {
  const code = String(err?.code ?? "").toUpperCase();
  if (!code) return false;
  if (code.startsWith("23") || code.startsWith("22") || code.startsWith("42")) return true;
  return (
    code === "25P01" ||
    code === "25P02" ||
    code === "25006" ||
    code === "40001" ||
    code === "40002" ||
    code === "40P01"
  );
}

// ---------------------------------------------------------------------------
// 4. Portable In-Memory SQLite Backend Loader (for `SimPg` wire emulation)
// ---------------------------------------------------------------------------
const _req = createRequire(import.meta.url);
let _sqliteLoader = null;

function wrapSimSqlite(db, cloneFn) {
  return {
    exec: (s) => db.exec(s),
    all: (s, args) => {
      const st = db.prepare(s);
      if (typeof st.setReadBigInts === "function") st.setReadBigInts(true);
      return st.all(...args);
    },
    run: (s, args) => {
      const r = db.prepare(s).run(...args);
      return Number(r?.changes ?? 0);
    },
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
        const copy = buf && buf.length > 0 ? Database.deserialize(buf) : new Database(":memory:");
        return wrapSimSqlite(copy, cloneBun);
      };
      _sqliteLoader = () => wrapSimSqlite(new Database(":memory:"), cloneBun);
    } else {
      const { DatabaseSync } = _req("node:sqlite");
      const cloneNode = (srcDb) => {
        const buf = srcDb.serialize();
        const copy = new DatabaseSync(":memory:");
        if (buf && buf.length > 0) copy.deserialize(buf);
        return wrapSimSqlite(copy, cloneNode);
      };
      _sqliteLoader = () => wrapSimSqlite(new DatabaseSync(":memory:"), cloneNode);
    }
  }
  return _sqliteLoader();
}

function pgMigrationDdlForSimSqlite(sql) {
  return String(sql)
    .replace(/\bBIGINT\s+GENERATED\s+(?:BY\s+DEFAULT|ALWAYS)\s+AS\s+IDENTITY\s+PRIMARY\s+KEY\b/gi, "INTEGER PRIMARY KEY AUTOINCREMENT")
    .replace(/\bBIGSERIAL\s+PRIMARY\s+KEY\b/gi, "INTEGER PRIMARY KEY AUTOINCREMENT")
    .replace(/\bSERIAL\s+PRIMARY\s+KEY\b/gi, "INTEGER PRIMARY KEY AUTOINCREMENT");
}

// Translates `$1, $2, ...` back to SQLite `?` ONLY for the in-process `SimPg`
// local execution engine, AFTER recording the genuine `$1, $2, ...` Postgres
// wire query in `sim.queryLog`!
function pgDollarsToSqliteQ(pgSql) {
  const n = pgSql.length;
  let out = "";
  let i = 0;
  while (i < n) {
    const c = pgSql.charCodeAt(i);
    if (c === 45 && i + 1 < n && pgSql.charCodeAt(i + 1) === 45) {
      const start = i;
      i += 2;
      while (i < n && pgSql.charCodeAt(i) !== 10) i++;
      if (i < n) i++;
      out += pgSql.slice(start, i);
      continue;
    }
    if (c === 47 && i + 1 < n && pgSql.charCodeAt(i + 1) === 42) {
      const end = scanNestedBlockComment(pgSql, i + 2);
      if (end < 0) { out += pgSql.slice(i); break; }
      out += pgSql.slice(i, end);
      i = end;
      continue;
    }
    if ((c === 69 || c === 101) && i + 1 < n && pgSql.charCodeAt(i + 1) === 39) {
      const end = scanEscapeString(pgSql, i + 2);
      if (end < 0) { out += pgSql.slice(i); break; }
      // Convert E'...' into standard SQL single-quoted string for local SQLite sim
      const body = pgSql.slice(i + 2, end - 1).replace(/\\'/g, "''").replace(/\\\\/g, "\\");
      out += "'" + body + "'";
      i = end;
      continue;
    }
    if (c === 39) {
      const end = scanSingleQuote(pgSql, i + 1);
      if (end < 0) { out += pgSql.slice(i); break; }
      out += pgSql.slice(i, end);
      i = end;
      continue;
    }
    if (c === 34) {
      const start = i;
      i++;
      while (i < n) {
        if (pgSql.charCodeAt(i) === 34) {
          if (i + 1 < n && pgSql.charCodeAt(i + 1) === 34) { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      out += pgSql.slice(start, i);
      continue;
    }
    if (c === 36) {
      const tagEnd = parseDollarTagEnd(pgSql, i);
      if (tagEnd >= 0) {
        const tag = pgSql.slice(i, tagEnd);
        const closePos = pgSql.indexOf(tag, tagEnd);
        if (closePos < 0) { out += pgSql.slice(i); break; }
        const body = pgSql.slice(tagEnd, closePos).replace(/'/g, "''");
        out += "'" + body + "'";
        i = closePos + tag.length;
        continue;
      }
      let j = i + 1;
      while (j < n && isDigit(pgSql.charCodeAt(j))) j++;
      if (j > i + 1) {
        out += "?";
        i = j;
        continue;
      }
    }
    out += pgSql[i++];
  }
  return out.replace(/\s+FOR\s+UPDATE(?:\s+SKIP\s+LOCKED|\s+NOWAIT)?\s*$/i, "");
}

// ---------------------------------------------------------------------------
// 5. In-Process `SimPg` Wire Adapter (Pooled Connections, Fault Injection)
// ---------------------------------------------------------------------------
const _simInstances = new Map();

function getOrCreateSimInstance(key) {
  const k = String(key || "default");
  let inst = _simInstances.get(k);
  if (!inst) {
    inst = {
      key: k,
      db: openSimSqliteDb(),
      maxSize: 8,
      acquireTimeoutMs: 5000,
      nextConnId: 1,
      nextTxId: 1,
      nextCursorId: 1,
      opening: 0,
      idle: [],
      leased: 0,
      quarantined: 0,
      waiters: [],
      totalBorrows: 0,
      totalTimeouts: 0,
      activeTxs: new Map(),
      cursors: new Map(),
      queryLog: [],
      // Fault injectors
      commitDropArmed: false,
      commitDropApplyBefore: true,
      crashAfterStmts: -1,
      stmtCounter: 0,
      asyncYieldTicks: 1,
    };
    _simInstances.set(k, inst);
  }
  return inst;
}

function yieldTick(ticks = 1) {
  return new Promise((resolve) => {
    let left = Math.max(0, ticks | 0);
    if (left === 0) return resolve();
    const step = () => {
      left--;
      if (left <= 0) resolve();
      else setTimeout(step, 0);
    };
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
  return await new Promise((resolve) => {
    let settled = false;
    let timer = null;
    const w = {
      done: false,
      grant: (conn) => {
        if (settled) return;
        settled = true;
        w.done = true;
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
        settled = true;
        w.done = true;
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
    conn.state = "Quarantined";
    inst.quarantined++;
    conn.state = "Closed";
    // Wake next waiter by opening a fresh replacement connection
    while (inst.waiters.length > 0) {
      const w = inst.waiters.shift();
      if (!w.done) {
        w.grant({ id: inst.nextConnId++, state: "Leased" });
        return;
      }
    }
    return;
  }
  while (inst.waiters.length > 0) {
    const w = inst.waiters.shift();
    if (!w.done) {
      w.grant(conn);
      return;
    }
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
    for (let i = 0; i < fragments.length; i++) {
      const f = fragments[i];
      if (typeof f === "string" && f.trim().length > 0) {
        const ferr = validatePgReadLiteral(f, false);
        if (ferr) return ferr;
      }
    }
  }
  return validatePgReadLiteral(sql, true);
}

function simExecRead(inst, targetDb, sql, fragments, params) {
  const verr = validateReadFragmentsAndQuery(sql, fragments);
  if (verr) return { err_code: PG_ERR.ReadOnlyViolation, message: verr, detail_int: 0, rows_json: [] };
  const rw = rewritePgPlaceholders(sql);
  if (!rw.ok) return { err_code: PG_ERR.SyntaxError, message: rw.error, detail_int: 0, rows_json: [] };
  const bound = bindParams(params, true);
  if (rw.paramCount !== bound.length) {
    return {
      err_code: PG_ERR.SyntaxError,
      message: `Parameter count mismatch: SQL has ${rw.paramCount} placeholders, got ${bound.length} params`,
      detail_int: 0,
      rows_json: [],
    };
  }
  if (checkSimCrash(inst)) {
    return { err_code: PG_ERR.DriverError, message: "SimPg injected statement crash", detail_int: 0, rows_json: [] };
  }
  inst.queryLog.push(rw.sql);
  const localSql = pgDollarsToSqliteQ(rw.sql);
  let prevReadOnly = false;
  try {
    targetDb.exec("PRAGMA query_only = ON");
    prevReadOnly = true;
    const rawRows = targetDb.all(localSql, bound);
    const rows_json = new Array(rawRows.length);
    for (let i = 0; i < rawRows.length; i++) rows_json[i] = rowToJson(rawRows[i]);
    return { err_code: PG_ERR.Ok, message: "", detail_int: rows_json.length, rows_json };
  } catch (e) {
    const mapped = classifyPgError(e);
    return { err_code: mapped.err_code, message: mapped.message, detail_int: 0, rows_json: [] };
  } finally {
    if (prevReadOnly) {
      try { targetDb.exec("PRAGMA query_only = OFF"); } catch {}
    }
  }
}

function simExecWrite(inst, targetDb, sql, params, returningRows, txRecordOps = null) {
  const rw = rewritePgPlaceholders(sql);
  if (!rw.ok) {
    return returningRows
      ? { err_code: PG_ERR.SyntaxError, message: rw.error, detail_int: 0, rows_json: [] }
      : { err_code: PG_ERR.SyntaxError, message: rw.error, changes: 0 };
  }
  const bound = bindParams(params, true);
  if (rw.paramCount !== bound.length) {
    const msg = `Parameter count mismatch: SQL has ${rw.paramCount} placeholders, got ${bound.length} params`;
    return returningRows
      ? { err_code: PG_ERR.SyntaxError, message: msg, detail_int: 0, rows_json: [] }
      : { err_code: PG_ERR.SyntaxError, message: msg, changes: 0 };
  }
  if (checkSimCrash(inst)) {
    const msg = "SimPg injected statement crash";
    return returningRows
      ? { err_code: PG_ERR.DriverError, message: msg, detail_int: 0, rows_json: [] }
      : { err_code: PG_ERR.DriverError, message: msg, changes: 0 };
  }
  inst.queryLog.push(rw.sql);
  const localSql = pgDollarsToSqliteQ(rw.sql);
  try {
    if (returningRows) {
      const rawRows = targetDb.all(localSql, bound);
      const rows_json = new Array(rawRows.length);
      for (let i = 0; i < rawRows.length; i++) rows_json[i] = rowToJson(rawRows[i]);
      if (txRecordOps) {
        txRecordOps.push({
          localSql,
          bound,
          returningRows: true,
          expectedRowCount: rows_json.length,
          expectedRowsJson: rows_json,
        });
      }
      return { err_code: PG_ERR.Ok, message: "", detail_int: rows_json.length, rows_json };
    }
    const changes = targetDb.run(localSql, bound);
    if (txRecordOps) txRecordOps.push({ localSql, bound, returningRows: false, expectedChanges: changes });
    return { err_code: PG_ERR.Ok, message: "", changes };
  } catch (e) {
    const mapped = classifyPgError(e);
    return returningRows
      ? { err_code: mapped.err_code, message: mapped.message, detail_int: 0, rows_json: [] }
      : { err_code: mapped.err_code, message: mapped.message, changes: 0 };
  }
}

function simApplyTxWriteOps(baseDb, writeOps) {
  if (!writeOps || writeOps.length === 0) return;
  baseDb.exec("BEGIN IMMEDIATE");
  try {
    for (let i = 0; i < writeOps.length; i++) {
      const op = writeOps[i];
      if (op.returningRows) {
        const replayed = baseDb.all(op.localSql, op.bound);
        if (replayed.length !== op.expectedRowCount) {
          const err = new Error(
            `could not serialize access due to concurrent update (RETURNING row count changed from ${op.expectedRowCount} to ${replayed.length})`,
          );
          err.code = "40001";
          throw err;
        }
        if (Array.isArray(op.expectedRowsJson)) {
          for (let j = 0; j < replayed.length; j++) {
            const actualJson = rowToJson(replayed[j]);
            if (actualJson !== op.expectedRowsJson[j]) {
              const err = new Error(
                `could not serialize access due to concurrent update (RETURNING row ${j} diverged during commit replay)`,
              );
              err.code = "40001";
              throw err;
            }
          }
        }
      } else {
        const changes = baseDb.run(op.localSql, op.bound);
        if (changes !== op.expectedChanges) {
          const err = new Error(
            `could not serialize access due to concurrent update (affected row count changed from ${op.expectedChanges} to ${changes})`,
          );
          err.code = "40001";
          throw err;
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
// 6. Pluggable Real PostgreSQL Client Adapter Registry (`pg` / `bun:sql`)
// ---------------------------------------------------------------------------
const _liveAdapters = new Map();

/**
 * Registers a live PostgreSQL client adapter under `name`.
 * Adapter contract:
 *   {
 *     connect: async () => ({
 *       query: async (pgSql: string, params: unknown[]) => ({ rows: any[], rowCount?: number }),
 *       release: (destroy?: boolean) => void | Promise<void>,
 *     }),
 *     end?: async () => void,
 *   }
 */
export function registerPgAdapter(name, adapter) {
  _liveAdapters.set(String(name), adapter);
}

export function unregisterPgAdapter(name) {
  _liveAdapters.delete(String(name));
}

function unwrapSecretText(v) {
  if (v !== null && typeof v === "object") {
    if (Object.hasOwn(v, "_secret")) return String(v._secret ?? "");
    if (Object.hasOwn(v, "_v")) return String(v._v ?? "");
    if (Object.hasOwn(v, "_tautSecret") && Object.hasOwn(v, "value")) return String(v.value ?? "");
  }
  return typeof v === "string" ? v : "";
}

/**
 * Redacts credentials (`://user:pass@` -> `://***@`) and raw/decoded password
 * substrings from any error or URL string so PostgreSQL secrets never leak.
 */
export function redactPgUrl(input, rawUrl = "") {
  let out = String(input ?? "");
  if (rawUrl && typeof rawUrl === "string") {
    const redactedFull = rawUrl.replace(/([a-zA-Z][a-zA-Z0-9+.-]*):\/\/[^@\s/?#]+@/g, "$1://***@");
    if (out.includes(rawUrl)) {
      out = out.split(rawUrl).join(redactedFull);
    }
    try {
      const parsed = new URL(rawUrl);
      const rawPass = parsed.password || "";
      let decPass = "";
      if (rawPass) {
        try {
          decPass = decodeURIComponent(rawPass);
        } catch {
          decPass = rawPass;
        }
      }
      for (const secretPart of [rawPass, decPass]) {
        if (secretPart && secretPart.length >= 3 && out.includes(secretPart)) {
          out = out.split(secretPart).join("***");
        }
      }
    } catch {
      // Malformed URL — regex redaction below still scrubs any `://userinfo@`
    }
  }
  out = out.replace(/:\/\/[^@\s/?#]+@/g, "://***@");
  return out;
}

const _managedPools = new Map();

/**
 * Pure-`.tt` FFI entrypoint backing `TautPg.Driver.register_pool_from_url`.
 * Unwraps `Secret(Text)` safely, auto-detects `Bun.SQL` on Bun or dynamically
 * imports `pg` (`Pool`) on Node, validates connectivity, registers via
 * `registerPgAdapter(key, adapter)`, and redacts credentials in all errors.
 *
 * Returns `{ err_code, message }`:
 *   0 = Ok
 *   1 = InvalidConfig
 *   2 = DriverUnavailable
 *   3 = ConnectionFailed
 */
export async function pg_register_pool_from_url(key, urlSecret, maxConns) {
  const poolKey = typeof key === "string" ? key.trim() : "";
  if (!poolKey) {
    return { err_code: 1, message: "PostgreSQL pool key must be non-empty" };
  }
  const nConns = Number(maxConns);
  if (!Number.isSafeInteger(nConns) || nConns < 1 || nConns > 10000) {
    return { err_code: 1, message: "PostgreSQL pool max_conns must be an integer between 1 and 10000" };
  }
  const rawUrl = unwrapSecretText(urlSecret).trim();
  if (!rawUrl) {
    return { err_code: 1, message: "PostgreSQL connection URL must be non-empty" };
  }
  const lowerUrl = rawUrl.toLowerCase();
  if (!lowerUrl.startsWith("postgres://") && !lowerUrl.startsWith("postgresql://")) {
    return {
      err_code: 1,
      message: `Invalid PostgreSQL URL scheme (expected postgres:// or postgresql://): ${redactPgUrl(rawUrl, rawUrl)}`,
    };
  }
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.hostname) {
      return {
        err_code: 1,
        message: `Invalid PostgreSQL URL (missing host): ${redactPgUrl(rawUrl, rawUrl)}`,
      };
    }
  } catch (e) {
    return {
      err_code: 1,
      message: `Invalid PostgreSQL URL: ${redactPgUrl(e?.message ?? rawUrl, rawUrl)}`,
    };
  }

  let adapter = null;
  if (typeof globalThis.Bun?.SQL === "function") {
    try {
      const bunSql = new globalThis.Bun.SQL({
        url: rawUrl,
        max: nConns,
        connectionTimeout: 3,
      });
      adapter = wrapBunSql(bunSql);
    } catch (e) {
      return {
        err_code: 3,
        message: `Failed to initialize Bun.SQL pool for ${redactPgUrl(rawUrl, rawUrl)}: ${redactPgUrl(e?.message ?? e, rawUrl)}`,
      };
    }
  } else {
    let pgMod = null;
    try {
      pgMod = await import("pg");
    } catch {
      return {
        err_code: 2,
        message: `Node PostgreSQL driver 'pg' is not installed (cannot open pool '${poolKey}' for ${redactPgUrl(rawUrl, rawUrl)})`,
      };
    }
    const PoolCtor = pgMod?.Pool ?? pgMod?.default?.Pool;
    if (typeof PoolCtor !== "function") {
      return {
        err_code: 2,
        message: `Loaded 'pg' module does not export Pool constructor (pool '${poolKey}')`,
      };
    }
    try {
      const pgPool = new PoolCtor({
        connectionString: rawUrl,
        max: nConns,
        connectionTimeoutMillis: 3000,
      });
      if (typeof pgPool.on === "function") {
        pgPool.on("error", () => {
          // Prevent unhandled pool error events from crashing the process
        });
      }
      adapter = wrapNodePgPool(pgPool);
    } catch (e) {
      return {
        err_code: 3,
        message: `Failed to create pg.Pool for ${redactPgUrl(rawUrl, rawUrl)}: ${redactPgUrl(e?.message ?? e, rawUrl)}`,
      };
    }
  }

  // Probe connectivity fail-closed before registering under `poolKey`.
  let probeClient = null;
  try {
    probeClient = await adapter.connect();
    await probeClient.query("SELECT 1", []);
  } catch (e) {
    try {
      if (probeClient) await probeClient.release(true);
    } catch {}
    try {
      await adapter.end?.();
    } catch {}
    return {
      err_code: 3,
      message: `PostgreSQL connection failed for ${redactPgUrl(rawUrl, rawUrl)}: ${redactPgUrl(e?.message ?? e, rawUrl)}`,
    };
  }
  try {
    if (probeClient) await probeClient.release(false);
  } catch {}

  const prev = _managedPools.get(poolKey);
  if (prev && prev !== adapter) {
    try {
      await prev.end?.();
    } catch {}
  }
  _managedPools.set(poolKey, adapter);
  registerPgAdapter(poolKey, adapter);
  return { err_code: 0, message: "" };
}

/**
 * Pure-`.tt` FFI entrypoint backing `TautPg.Driver.close_registered_pool`.
 * Unregisters `key` and cleanly closes the underlying pool/adapter if present.
 */
export async function pg_close_registered_pool(key) {
  const poolKey = typeof key === "string" ? key.trim() : "";
  if (!poolKey) return;
  const managed = _managedPools.get(poolKey);
  _managedPools.delete(poolKey);
  const existing = _liveAdapters.get(poolKey);
  unregisterPgAdapter(poolKey);
  const target = managed ?? existing;
  if (target && typeof target.end === "function") {
    try {
      await target.end();
    } catch {
      // ignore teardown errors
    }
  }
}

/** Zero-dep wrapper for `node-postgres` (`pg.Pool`). */
export function wrapNodePgPool(pgPool) {
  return {
    async connect() {
      const client = await pgPool.connect();
      return {
        async query(sql, params) {
          const r = await client.query(sql, params);
          return {
            rows: Array.isArray(r?.rows) ? r.rows : [],
            rowCount: Number(r?.rowCount ?? 0),
            command: typeof r?.command === "string" ? r.command : undefined,
            fields: Array.isArray(r?.fields) ? r.fields : undefined,
          };
        },
        release(destroy = false) {
          client.release(destroy ? new Error("Quarantined connection") : undefined);
        },
      };
    },
    async end() {
      if (typeof pgPool.end === "function") await pgPool.end();
    },
  };
}

/** Zero-dep wrapper for `bun:sql` (`SQL`). */
export function wrapBunSql(bunSql) {
  return {
    async connect() {
      const reserved = typeof bunSql.reserve === "function" ? await bunSql.reserve() : bunSql;
      return {
        async query(sql, params) {
          const rows = await reserved.unsafe(sql, params);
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
        },
        async release(destroy = false) {
          if (destroy) {
            if (typeof reserved.close === "function") { await reserved.close(); return; }
            if (typeof reserved.end === "function") { await reserved.end(); return; }
            if (typeof reserved.destroy === "function") { await reserved.destroy(); return; }
            if (reserved !== bunSql && typeof reserved.release === "function") {
              await reserved.release(new Error("Quarantined connection"));
            }
            return;
          }
          if (reserved !== bunSql && typeof reserved.release === "function") await reserved.release();
        },
      };
    },
    async end() {
      if (typeof bunSql.close === "function") await bunSql.close();
    },
  };
}

// ---------------------------------------------------------------------------
// 7. Driver Handle Registry (Unified FFI Surface for `TautPg.Driver`)
// ---------------------------------------------------------------------------
let _nextHandleId = 1;
const _handles = new Map();
let _pendingSimKey = "default";
let _pendingLiveAdapter = "default";

export function pg_configure_sim_key(key) {
  _pendingSimKey = String(key || "default");
}

export function pg_configure_live_adapter(name) {
  _pendingLiveAdapter = String(name || "default");
}

export function pg_open_sim_pending() {
  const key = _pendingSimKey || "default";
  const inst = getOrCreateSimInstance(key);
  const id = _nextHandleId++;
  _handles.set(id, { kind: "sim", inst });
  return { err_code: PG_ERR.Ok, handle_id: id, message: "" };
}

export function pg_open_live_pending() {
  const name = _pendingLiveAdapter || "default";
  const adapter = _liveAdapters.get(name);
  if (!adapter) {
    return { err_code: PG_ERR.DriverError, handle_id: 0, message: `No LivePg adapter registered for '${name}'` };
  }
  const id = _nextHandleId++;
  _handles.set(id, {
    kind: "live",
    adapter,
    nextTxId: 1,
    nextCursorId: 1,
    txs: new Map(),
    cursors: new Map(),
  });
  return { err_code: PG_ERR.Ok, handle_id: id, message: "" };
}

export function pg_close_handle(handleId) {
  const h = _handles.get(handleId);
  if (!h) return;
  _handles.delete(handleId);
  if (h.kind === "sim") {
    for (const [, cur] of h.inst.cursors) {
      if (cur.handleId === handleId) h.inst.cursors.delete(cur.id);
    }
    for (const [tid, tx] of h.inst.activeTxs) {
      if (tx.handleId === handleId) {
        tx.open = false;
        h.inst.activeTxs.delete(tid);
        try { tx.db?.close(); } catch {}
        simReleaseConn(h.inst, tx.conn, true);
      }
    }
  } else if (h.kind === "live") {
    for (const [, tx] of h.txs) {
      try { tx.client.release(true); } catch {}
    }
    for (const [, cur] of h.cursors) {
      cur.closed = true;
      try { cur.client?.release(true); } catch {}
    }
    h.txs.clear();
    h.cursors.clear();
  }
}

export async function pg_query_read(signal, handleId, sql, fragments, params) {
  if (signal?.aborted) return { err_code: PG_ERR.DriverError, message: "Query aborted", detail_int: 0, rows_json: [] };
  const h = _handles.get(handleId);
  if (!h) return { err_code: PG_ERR.DriverError, message: "Closed Postgres handle", detail_int: 0, rows_json: [] };
  if (h.kind === "sim") {
    const acq = await simAcquireConn(h.inst);
    if (!acq.ok) return { err_code: PG_ERR.DriverError, message: acq.error, detail_int: 0, rows_json: [] };
    try {
      await yieldTick(h.inst.asyncYieldTicks);
      return simExecRead(h.inst, h.inst.db, sql, fragments, params);
    } finally {
      simReleaseConn(h.inst, acq.conn, false);
    }
  }
  // LivePg adapter path
  const verr = validateReadFragmentsAndQuery(sql, fragments);
  if (verr) return { err_code: PG_ERR.ReadOnlyViolation, message: verr, detail_int: 0, rows_json: [] };
  const rw = rewritePgPlaceholders(sql);
  if (!rw.ok) return { err_code: PG_ERR.SyntaxError, message: rw.error, detail_int: 0, rows_json: [] };
  const bound = bindParams(params, false);
  if (rw.paramCount !== bound.length) {
    return { err_code: PG_ERR.SyntaxError, message: `Parameter count mismatch (${rw.paramCount} vs ${bound.length})`, detail_int: 0, rows_json: [] };
  }
  let client;
  let poisoned = false;
  let released = false;
  const releaseOnce = (destroy) => {
    if (released || !client) return;
    released = true;
    try {
      const p = client.release(destroy);
      if (p && typeof p.catch === "function") p.catch(() => {});
      return p;
    } catch {}
  };
  const onAbort = () => {
    poisoned = true;
    try { client?.cancel?.(); } catch {}
    releaseOnce(true);
  };
  try {
    const connP = Promise.resolve(h.adapter.connect());
    connP.then((c) => {
      if (signal?.aborted && !client && c) {
        try { Promise.resolve(c.release(true)).catch(() => {}); } catch {}
      }
    }, () => {});
    client = await raceWithSignal(signal, connP);
    if (signal?.aborted) {
      return { err_code: PG_ERR.DriverError, message: "Query aborted", detail_int: 0, rows_json: [] };
    }
    await raceWithSignal(signal, client.query("BEGIN TRANSACTION READ ONLY", []), onAbort);
    const r = await raceWithSignal(signal, client.query(rw.sql, bound), onAbort);
    await raceWithSignal(signal, client.query("COMMIT", []), onAbort);
    const rows = Array.isArray(r?.rows) ? r.rows : [];
    const int8Cols = extractInt8FieldSet(r?.fields);
    const int8Fallback = Boolean(r?.int8StringFallback);
    return { err_code: PG_ERR.Ok, message: "", detail_int: rows.length, rows_json: rows.map((row) => rowToJson(row, int8Cols, int8Fallback)) };
  } catch (e) {
    poisoned = true;
    if (e?.[_PG_ABORT_ERR]) {
      return { err_code: PG_ERR.DriverError, message: "Query aborted", detail_int: 0, rows_json: [] };
    }
    try { if (client && !released) await client.query("ROLLBACK", []); } catch {}
    const mapped = classifyPgError(e);
    return { err_code: mapped.err_code, message: mapped.message, detail_int: 0, rows_json: [] };
  } finally {
    try { await releaseOnce(poisoned); } catch {}
  }
}

export async function pg_query_write(signal, handleId, sql, params) {
  if (signal?.aborted) return { err_code: PG_ERR.DriverError, message: "Query aborted", detail_int: 0, rows_json: [] };
  const h = _handles.get(handleId);
  if (!h) return { err_code: PG_ERR.DriverError, message: "Closed Postgres handle", detail_int: 0, rows_json: [] };
  if (h.kind === "sim") {
    const acq = await simAcquireConn(h.inst);
    if (!acq.ok) return { err_code: PG_ERR.DriverError, message: acq.error, detail_int: 0, rows_json: [] };
    try {
      await yieldTick(h.inst.asyncYieldTicks);
      return simExecWrite(h.inst, h.inst.db, sql, params, true);
    } finally {
      simReleaseConn(h.inst, acq.conn, false);
    }
  }
  const rw = rewritePgPlaceholders(sql);
  if (!rw.ok) return { err_code: PG_ERR.SyntaxError, message: rw.error, detail_int: 0, rows_json: [] };
  const bound = bindParams(params, false);
  let client;
  let poisoned = false;
  let released = false;
  const releaseOnce = (destroy) => {
    if (released || !client) return;
    released = true;
    try {
      const p = client.release(destroy);
      if (p && typeof p.catch === "function") p.catch(() => {});
      return p;
    } catch {}
  };
  const onAbort = () => {
    poisoned = true;
    try { client?.cancel?.(); } catch {}
    releaseOnce(true);
  };
  try {
    const connP = Promise.resolve(h.adapter.connect());
    connP.then((c) => {
      if (signal?.aborted && !client && c) {
        try { Promise.resolve(c.release(true)).catch(() => {}); } catch {}
      }
    }, () => {});
    client = await raceWithSignal(signal, connP);
    if (signal?.aborted) {
      return { err_code: PG_ERR.DriverError, message: "Query aborted", detail_int: 0, rows_json: [] };
    }
    const r = await raceWithSignal(signal, client.query(rw.sql, bound), onAbort);
    const rows = Array.isArray(r?.rows) ? r.rows : [];
    const int8Cols = extractInt8FieldSet(r?.fields);
    const int8Fallback = Boolean(r?.int8StringFallback);
    return { err_code: PG_ERR.Ok, message: "", detail_int: rows.length, rows_json: rows.map((row) => rowToJson(row, int8Cols, int8Fallback)) };
  } catch (e) {
    if (e?.[_PG_ABORT_ERR]) {
      poisoned = true;
      return { err_code: PG_ERR.DriverError, message: "Query aborted", detail_int: 0, rows_json: [] };
    }
    poisoned = !isDefiniteCommitAbortError(e);
    const mapped = classifyPgError(e);
    return { err_code: mapped.err_code, message: mapped.message, detail_int: 0, rows_json: [] };
  } finally {
    try { await releaseOnce(poisoned); } catch {}
  }
}

export async function pg_execute(signal, handleId, sql, params) {
  if (signal?.aborted) return { err_code: PG_ERR.DriverError, message: "Query aborted", changes: 0 };
  const h = _handles.get(handleId);
  if (!h) return { err_code: PG_ERR.DriverError, message: "Closed Postgres handle", changes: 0 };
  if (h.kind === "sim") {
    const acq = await simAcquireConn(h.inst);
    if (!acq.ok) return { err_code: PG_ERR.DriverError, message: acq.error, changes: 0 };
    try {
      await yieldTick(h.inst.asyncYieldTicks);
      return simExecWrite(h.inst, h.inst.db, sql, params, false);
    } finally {
      simReleaseConn(h.inst, acq.conn, false);
    }
  }
  const rw = rewritePgPlaceholders(sql);
  if (!rw.ok) return { err_code: PG_ERR.SyntaxError, message: rw.error, changes: 0 };
  const bound = bindParams(params, false);
  let client;
  let poisoned = false;
  let released = false;
  const releaseOnce = (destroy) => {
    if (released || !client) return;
    released = true;
    try {
      const p = client.release(destroy);
      if (p && typeof p.catch === "function") p.catch(() => {});
      return p;
    } catch {}
  };
  const onAbort = () => {
    poisoned = true;
    try { client?.cancel?.(); } catch {}
    releaseOnce(true);
  };
  try {
    const connP = Promise.resolve(h.adapter.connect());
    connP.then((c) => {
      if (signal?.aborted && !client && c) {
        try { Promise.resolve(c.release(true)).catch(() => {}); } catch {}
      }
    }, () => {});
    client = await raceWithSignal(signal, connP);
    if (signal?.aborted) {
      return { err_code: PG_ERR.DriverError, message: "Query aborted", changes: 0 };
    }
    const r = await raceWithSignal(signal, client.query(rw.sql, bound), onAbort);
    return { err_code: PG_ERR.Ok, message: "", changes: Number(r?.rowCount ?? 0) };
  } catch (e) {
    if (e?.[_PG_ABORT_ERR]) {
      poisoned = true;
      return { err_code: PG_ERR.DriverError, message: "Query aborted", changes: 0 };
    }
    poisoned = !isDefiniteCommitAbortError(e);
    const mapped = classifyPgError(e);
    return { err_code: mapped.err_code, message: mapped.message, changes: 0 };
  } finally {
    try { await releaseOnce(poisoned); } catch {}
  }
}

export async function pg_begin_tx(signal, handleId, readOnly) {
  if (signal?.aborted) return { err_code: PG_ERR.DriverError, message: "Transaction begin aborted", conn_id: 0, tx_id: 0 };
  const h = _handles.get(handleId);
  if (!h) return { err_code: PG_ERR.DriverError, message: "Closed Postgres handle", conn_id: 0, tx_id: 0 };
  if (h.kind === "sim") {
    const acq = await simAcquireConn(h.inst);
    if (!acq.ok) return { err_code: PG_ERR.DriverError, message: acq.error, conn_id: 0, tx_id: 0 };
    let txDb = null;
    try {
      await yieldTick(h.inst.asyncYieldTicks);
      if (signal?.aborted) {
        simReleaseConn(h.inst, acq.conn, false);
        return { err_code: PG_ERR.DriverError, message: "Transaction begin aborted", conn_id: 0, tx_id: 0 };
      }
      // Isolate transaction state in a private SQLite snapshot so auto-committed
      // outside queries (`pg_execute`/`pg_query_write`) never share this tx or
      // get rolled back by `pg_rollback_tx`.
      txDb = h.inst.db.clone();
      h.inst.queryLog.push("BEGIN");
      if (readOnly) {
        h.inst.queryLog.push("SET TRANSACTION READ ONLY");
      }
      const txId = h.inst.nextTxId++;
      h.inst.activeTxs.set(txId, {
        txId,
        handleId,
        conn: acq.conn,
        db: txDb,
        writeOps: [],
        readOnly: Boolean(readOnly),
        failed: false,
        open: true,
      });
      return { err_code: PG_ERR.Ok, message: "", conn_id: acq.conn.id, tx_id: txId };
    } catch (e) {
      try { txDb?.close(); } catch {}
      simReleaseConn(h.inst, acq.conn, true);
      const mapped = classifyPgError(e);
      return { err_code: mapped.err_code, message: mapped.message, conn_id: 0, tx_id: 0 };
    }
  }
  let client;
  let beganOnServer = false;
  try {
    client = await h.adapter.connect();
    if (signal?.aborted) {
      try { await client.release(false); } catch {}
      return { err_code: PG_ERR.DriverError, message: "Transaction begin aborted", conn_id: 0, tx_id: 0 };
    }
    await client.query("BEGIN", []);
    beganOnServer = true;
    if (readOnly) await client.query("SET TRANSACTION READ ONLY", []);
    if (signal?.aborted) {
      try { await client.query("ROLLBACK", []); } catch {}
      try { await client.release(true); } catch {}
      return { err_code: PG_ERR.DriverError, message: "Transaction begin aborted", conn_id: 0, tx_id: 0 };
    }
    const txId = h.nextTxId++;
    h.txs.set(txId, { txId, client, readOnly: Boolean(readOnly), failed: false, open: true });
    return { err_code: PG_ERR.Ok, message: "", conn_id: txId, tx_id: txId };
  } catch (e) {
    if (beganOnServer) {
      try { await client.query("ROLLBACK", []); } catch {}
    }
    try { if (client) await client.release(true); } catch {}
    const mapped = classifyPgError(e);
    return { err_code: mapped.err_code, message: mapped.message, conn_id: 0, tx_id: 0 };
  }
}

export async function pg_commit_tx(handleId, _connId, txId) {
  const h = _handles.get(handleId);
  if (!h) return { status: 1, err_code: PG_ERR.TransactionError, message: "Closed Postgres handle" };
  if (h.kind === "sim") {
    const tx = h.inst.activeTxs.get(txId);
    if (!tx || !tx.open) {
      return { status: 1, err_code: PG_ERR.TransactionError, message: "Transaction already finalized" };
    }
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
      try {
        if (applyBefore) simApplyTxWriteOps(h.inst.db, tx.writeOps);
      } catch {}
      try { tx.db?.close(); } catch {}
      h.inst.queryLog.push("COMMIT /* SOCKET_DROP -> CommitUnknown */");
      // Quarantine and destroy connection — never recycle after mid-COMMIT socket kill!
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
  if (!tx || !tx.open) return { status: 1, err_code: PG_ERR.TransactionError, message: "Transaction already finalized" };
  tx.open = false;
  h.txs.delete(txId);
  // If any prior statement, bind, decode, or abort failed locally, NEVER send
  // COMMIT (the server tx may still be open and COMMIT would persist writes!).
  if (tx.failed) {
    let poisoned = Boolean(tx.poisoned);
    if (!poisoned) {
      try {
        await tx.client.query("ROLLBACK", []);
      } catch {
        poisoned = true;
      }
    }
    if (!tx.released) {
      tx.released = true;
      try { await tx.client.release(poisoned); } catch {}
    }
    return {
      status: 1,
      err_code: PG_ERR.TransactionError,
      message: "Transaction was aborted due to prior statement/decode error and rolled back",
    };
  }
  let rolledBackByServer = false;
  try {
    const r = await tx.client.query("COMMIT", []);
    const cmd = typeof r?.command === "string" ? r.command.toUpperCase() : "";
    // Postgres answers `COMMIT` on an aborted transaction with command tag `ROLLBACK`!
    if (cmd === "ROLLBACK") rolledBackByServer = true;
  } catch (e) {
    const definiteAbort = isDefiniteCommitAbortError(e);
    if (!tx.released) {
      tx.released = true;
      try { await tx.client.release(!definiteAbort); } catch {}
    }
    if (!definiteAbort) {
      return { status: 2, err_code: PG_ERR.Ok, message: String(e?.message ?? "Commit outcome unknown") };
    }
    const mapped = classifyPgError(e);
    return { status: 1, err_code: mapped.err_code, message: mapped.message };
  }
  // Authoritative COMMIT / ROLLBACK outcome already received from Postgres;
  // never let a post-COMMIT release/cleanup error overwrite `Committed`!
  if (!tx.released) {
    tx.released = true;
    try { await tx.client.release(false); } catch {}
  }
  if (rolledBackByServer) {
    return { status: 1, err_code: PG_ERR.TransactionError, message: "Transaction was aborted and rolled back by Postgres (COMMIT returned ROLLBACK)" };
  }
  return { status: 0, err_code: PG_ERR.Ok, message: "" };
}

export async function pg_rollback_tx(handleId, _connId, txId) {
  const h = _handles.get(handleId);
  if (!h) return;
  if (h.kind === "sim") {
    const tx = h.inst.activeTxs.get(txId);
    if (!tx || !tx.open) return;
    tx.open = false;
    h.inst.activeTxs.delete(txId);
    let quarantine = false;
    try {
      tx.db?.close();
      h.inst.queryLog.push("ROLLBACK");
    } catch {
      quarantine = true;
    }
    simReleaseConn(h.inst, tx.conn, quarantine);
    return;
  }
  const tx = h.txs.get(txId);
  if (!tx || !tx.open) return;
  tx.open = false;
  h.txs.delete(txId);
  let poisoned = Boolean(tx.poisoned);
  if (!poisoned) {
    try {
      await tx.client.query("ROLLBACK", []);
    } catch {
      poisoned = true;
    }
  }
  if (!tx.released) {
    tx.released = true;
    try { await tx.client.release(poisoned); } catch {}
  }
}

export async function pg_tx_query_read(signal, handleId, _connId, txId, sql, fragments, params) {
  if (signal?.aborted) return { err_code: PG_ERR.DriverError, message: "Query aborted", detail_int: 0, rows_json: [] };
  const h = _handles.get(handleId);
  if (!h) return { err_code: PG_ERR.DriverError, message: "Closed Postgres handle", detail_int: 0, rows_json: [] };
  if (h.kind === "sim") {
    const tx = h.inst.activeTxs.get(txId);
    if (!tx || !tx.open) return { err_code: PG_ERR.TransactionError, message: "Transaction is not active", detail_int: 0, rows_json: [] };
    if (tx.failed) return { err_code: PG_ERR.TransactionError, message: "current transaction is aborted, commands ignored until end of transaction block", detail_int: 0, rows_json: [] };
    await yieldTick(h.inst.asyncYieldTicks);
    const res = simExecRead(h.inst, tx.db, sql, fragments, params);
    if (res.err_code !== PG_ERR.Ok && res.err_code !== PG_ERR.ReadOnlyViolation) tx.failed = true;
    return res;
  }
  const tx = h.txs.get(txId);
  if (!tx || !tx.open) return { err_code: PG_ERR.TransactionError, message: "Transaction is not active", detail_int: 0, rows_json: [] };
  if (tx.failed) return { err_code: PG_ERR.TransactionError, message: "current transaction is aborted, commands ignored until end of transaction block", detail_int: 0, rows_json: [] };
  const verr = validateReadFragmentsAndQuery(sql, fragments);
  if (verr) return { err_code: PG_ERR.ReadOnlyViolation, message: verr, detail_int: 0, rows_json: [] };
  const rw = rewritePgPlaceholders(sql);
  if (!rw.ok) return { err_code: PG_ERR.SyntaxError, message: rw.error, detail_int: 0, rows_json: [] };
  const onAbort = () => {
    tx.failed = true;
    tx.poisoned = true;
    try { tx.client?.cancel?.(); } catch {}
    if (!tx.released) {
      tx.released = true;
      try { Promise.resolve(tx.client.release(true)).catch(() => {}); } catch {}
    }
  };
  try {
    const r = await raceWithSignal(signal, tx.client.query(rw.sql, bindParams(params, false)), onAbort);
    const rows = Array.isArray(r?.rows) ? r.rows : [];
    const int8Cols = extractInt8FieldSet(r?.fields);
    const int8Fallback = Boolean(r?.int8StringFallback);
    return { err_code: PG_ERR.Ok, message: "", detail_int: rows.length, rows_json: rows.map((row) => rowToJson(row, int8Cols, int8Fallback)) };
  } catch (e) {
    tx.failed = true;
    if (e?.[_PG_ABORT_ERR]) {
      return { err_code: PG_ERR.DriverError, message: "Query aborted", detail_int: 0, rows_json: [] };
    }
    const mapped = classifyPgError(e);
    return { err_code: mapped.err_code, message: mapped.message, detail_int: 0, rows_json: [] };
  }
}

export async function pg_tx_query_write(signal, handleId, _connId, txId, sql, params) {
  if (signal?.aborted) return { err_code: PG_ERR.DriverError, message: "Query aborted", detail_int: 0, rows_json: [] };
  const h = _handles.get(handleId);
  if (!h) return { err_code: PG_ERR.DriverError, message: "Closed Postgres handle", detail_int: 0, rows_json: [] };
  if (h.kind === "sim") {
    const tx = h.inst.activeTxs.get(txId);
    if (!tx || !tx.open) return { err_code: PG_ERR.TransactionError, message: "Transaction is not active", detail_int: 0, rows_json: [] };
    if (tx.readOnly) {
      return { err_code: PG_ERR.ReadOnlyViolation, message: "cannot execute write query in a read-only transaction (SET TRANSACTION READ ONLY)", detail_int: 0, rows_json: [] };
    }
    if (tx.failed) return { err_code: PG_ERR.TransactionError, message: "current transaction is aborted, commands ignored until end of transaction block", detail_int: 0, rows_json: [] };
    await yieldTick(h.inst.asyncYieldTicks);
    const res = simExecWrite(h.inst, tx.db, sql, params, true, tx.writeOps);
    if (res.err_code !== PG_ERR.Ok) tx.failed = true;
    return res;
  }
  const tx = h.txs.get(txId);
  if (!tx || !tx.open) return { err_code: PG_ERR.TransactionError, message: "Transaction is not active", detail_int: 0, rows_json: [] };
  if (tx.readOnly) {
    return { err_code: PG_ERR.ReadOnlyViolation, message: "cannot execute write query in a read-only transaction", detail_int: 0, rows_json: [] };
  }
  if (tx.failed) return { err_code: PG_ERR.TransactionError, message: "current transaction is aborted, commands ignored until end of transaction block", detail_int: 0, rows_json: [] };
  const rw = rewritePgPlaceholders(sql);
  if (!rw.ok) return { err_code: PG_ERR.SyntaxError, message: rw.error, detail_int: 0, rows_json: [] };
  const onAbort = () => {
    tx.failed = true;
    tx.poisoned = true;
    try { tx.client?.cancel?.(); } catch {}
    if (!tx.released) {
      tx.released = true;
      try { Promise.resolve(tx.client.release(true)).catch(() => {}); } catch {}
    }
  };
  try {
    const r = await raceWithSignal(signal, tx.client.query(rw.sql, bindParams(params, false)), onAbort);
    const rows = Array.isArray(r?.rows) ? r.rows : [];
    const int8Cols = extractInt8FieldSet(r?.fields);
    const int8Fallback = Boolean(r?.int8StringFallback);
    return { err_code: PG_ERR.Ok, message: "", detail_int: rows.length, rows_json: rows.map((row) => rowToJson(row, int8Cols, int8Fallback)) };
  } catch (e) {
    tx.failed = true;
    if (e?.[_PG_ABORT_ERR]) {
      return { err_code: PG_ERR.DriverError, message: "Query aborted", detail_int: 0, rows_json: [] };
    }
    const mapped = classifyPgError(e);
    return { err_code: mapped.err_code, message: mapped.message, detail_int: 0, rows_json: [] };
  }
}

export async function pg_tx_execute(signal, handleId, _connId, txId, sql, params) {
  if (signal?.aborted) return { err_code: PG_ERR.DriverError, message: "Query aborted", changes: 0 };
  const h = _handles.get(handleId);
  if (!h) return { err_code: PG_ERR.DriverError, message: "Closed Postgres handle", changes: 0 };
  if (h.kind === "sim") {
    const tx = h.inst.activeTxs.get(txId);
    if (!tx || !tx.open) return { err_code: PG_ERR.TransactionError, message: "Transaction is not active", changes: 0 };
    if (tx.readOnly) {
      return { err_code: PG_ERR.ReadOnlyViolation, message: "cannot execute write statement in a read-only transaction (SET TRANSACTION READ ONLY)", changes: 0 };
    }
    if (tx.failed) return { err_code: PG_ERR.TransactionError, message: "current transaction is aborted, commands ignored until end of transaction block", changes: 0 };
    await yieldTick(h.inst.asyncYieldTicks);
    const res = simExecWrite(h.inst, tx.db, sql, params, false, tx.writeOps);
    if (res.err_code !== PG_ERR.Ok) tx.failed = true;
    return res;
  }
  const tx = h.txs.get(txId);
  if (!tx || !tx.open) return { err_code: PG_ERR.TransactionError, message: "Transaction is not active", changes: 0 };
  if (tx.readOnly) {
    return { err_code: PG_ERR.ReadOnlyViolation, message: "cannot execute write statement in a read-only transaction", changes: 0 };
  }
  if (tx.failed) return { err_code: PG_ERR.TransactionError, message: "current transaction is aborted, commands ignored until end of transaction block", changes: 0 };
  const rw = rewritePgPlaceholders(sql);
  if (!rw.ok) return { err_code: PG_ERR.SyntaxError, message: rw.error, changes: 0 };
  const onAbort = () => {
    tx.failed = true;
    tx.poisoned = true;
    try { tx.client?.cancel?.(); } catch {}
    if (!tx.released) {
      tx.released = true;
      try { Promise.resolve(tx.client.release(true)).catch(() => {}); } catch {}
    }
  };
  try {
    const r = await raceWithSignal(signal, tx.client.query(rw.sql, bindParams(params, false)), onAbort);
    return { err_code: PG_ERR.Ok, message: "", changes: Number(r?.rowCount ?? 0) };
  } catch (e) {
    tx.failed = true;
    if (e?.[_PG_ABORT_ERR]) {
      return { err_code: PG_ERR.DriverError, message: "Query aborted", changes: 0 };
    }
    const mapped = classifyPgError(e);
    return { err_code: mapped.err_code, message: mapped.message, changes: 0 };
  }
}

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
  if (signal?.aborted) return { err_code: PG_ERR.DriverError, message: "Stream open aborted", cursor_id: 0 };
  const h = _handles.get(handleId);
  if (!h) return { err_code: PG_ERR.DriverError, message: "Closed Postgres handle", cursor_id: 0 };
  if (maxRows <= 0 || maxBytes <= 0 || idleTimeoutMs < 0) {
    return { err_code: PG_ERR.DriverError, message: "Invalid stream limits", cursor_id: 0 };
  }
  if (h.kind === "sim") {
    const res = await pg_query_read(signal, handleId, sql, fragments, params);
    if (res.err_code !== PG_ERR.Ok) {
      return { err_code: res.err_code, message: res.message, cursor_id: 0 };
    }
    const cid = h.inst.nextCursorId++;
    const cur = {
      id: cid,
      kind: "sim",
      handleId,
      rows: res.rows_json,
      idx: 0,
      idleTimeoutMs,
      lastActivityAt: Date.now(),
      closed: false,
    };
    h.inst.cursors.set(cid, cur);
    return { err_code: PG_ERR.Ok, message: "", cursor_id: cid };
  }
  // LivePg: real server-side cursor (`DECLARE ... NO SCROLL CURSOR` + bounded `FETCH`)
  // so `max_rows` / `max_bytes` are enforced BEFORE buffering large result sets!
  const verr = validateReadFragmentsAndQuery(sql, fragments);
  if (verr) return { err_code: PG_ERR.ReadOnlyViolation, message: verr, cursor_id: 0 };
  const rw = rewritePgPlaceholders(sql);
  if (!rw.ok) return { err_code: PG_ERR.SyntaxError, message: rw.error, cursor_id: 0 };
  const bound = bindParams(params, false);
  if (rw.paramCount !== bound.length) {
    return { err_code: PG_ERR.SyntaxError, message: `Parameter count mismatch (${rw.paramCount} vs ${bound.length})`, cursor_id: 0 };
  }
  let client;
  let began = false;
  let released = false;
  const releaseOnce = (destroy) => {
    if (released || !client) return;
    released = true;
    try {
      const p = client.release(destroy);
      if (p && typeof p.catch === "function") p.catch(() => {});
      return p;
    } catch {}
  };
  const onAbort = () => {
    try { client?.cancel?.(); } catch {}
    releaseOnce(true);
  };
  try {
    const connP = Promise.resolve(h.adapter.connect());
    connP.then((c) => {
      if (signal?.aborted && !client && c) {
        try { Promise.resolve(c.release(true)).catch(() => {}); } catch {}
      }
    }, () => {});
    client = await raceWithSignal(signal, connP);
    if (signal?.aborted) {
      await releaseOnce(false);
      return { err_code: PG_ERR.DriverError, message: "Stream open aborted", cursor_id: 0 };
    }
    await raceWithSignal(signal, client.query("BEGIN TRANSACTION READ ONLY", []), onAbort);
    began = true;
    const cid = h.nextCursorId++;
    const cursorName = `_taut_cur_${cid}`;
    await raceWithSignal(signal, client.query(`DECLARE ${cursorName} NO SCROLL CURSOR FOR ${rw.sql}`, bound), onAbort);
    const cur = {
      id: cid,
      kind: "live",
      handleId,
      client,
      cursorName,
      maxRows,
      deliveredRows: 0,
      batchSize: Math.min(64, Math.max(1, maxRows + 1)),
      buffer: [],
      idx: 0,
      exhausted: false,
      idleTimeoutMs,
      lastActivityAt: Date.now(),
      closed: false,
    };
    h.cursors.set(cid, cur);
    return { err_code: PG_ERR.Ok, message: "", cursor_id: cid };
  } catch (e) {
    if (e?.[_PG_ABORT_ERR]) {
      return { err_code: PG_ERR.DriverError, message: "Stream open aborted", cursor_id: 0 };
    }
    if (began && !released) {
      try { await client.query("ROLLBACK", []); } catch {}
    }
    try { await releaseOnce(true); } catch {}
    const mapped = classifyPgError(e);
    return { err_code: mapped.err_code, message: mapped.message, cursor_id: 0 };
  }
}

export async function pg_stream_next(signal, handleId, cursorId) {
  if (signal?.aborted) return { err_code: PG_ERR.DriverError, message: "Stream aborted", done: true, row_json: "", row_bytes: 0 };
  const h = _handles.get(handleId);
  if (!h) return { err_code: PG_ERR.DriverError, message: "Closed Postgres handle", done: true, row_json: "", row_bytes: 0 };
  const map = h.kind === "sim" ? h.inst.cursors : h.cursors;
  const cur = map.get(cursorId);
  if (!cur || cur.closed) {
    return { err_code: PG_ERR.Ok, message: "", done: true, row_json: "", row_bytes: 0 };
  }
  const now = Date.now();
  if (cur.idleTimeoutMs > 0 && now - cur.lastActivityAt > cur.idleTimeoutMs) {
    map.delete(cursorId);
    if (cur.kind === "live") await closeLiveCursor(cur, false);
    else cur.closed = true;
    return { err_code: PG_ERR.DriverError, message: "Postgres cursor idle timeout exceeded", done: true, row_json: "", row_bytes: 0 };
  }
  cur.lastActivityAt = now;
  if (cur.kind === "sim") {
    if (cur.idx >= cur.rows.length) {
      cur.closed = true;
      map.delete(cursorId);
      return { err_code: PG_ERR.Ok, message: "", done: true, row_json: "", row_bytes: 0 };
    }
    const rowJson = cur.rows[cur.idx++];
    const rowBytes = TEXT_ENCODER.encode(rowJson).byteLength;
    return { err_code: PG_ERR.Ok, message: "", done: false, row_json: rowJson, row_bytes: rowBytes };
  }
  // LivePg bounded server-side `FETCH`
  try {
    if (cur.idx >= cur.buffer.length && !cur.exhausted) {
      const remaining = Math.max(1, cur.maxRows + 1 - cur.deliveredRows);
      const fetchN = Math.min(cur.batchSize, remaining);
      const onAbort = () => {
        map.delete(cursorId);
        cur.closed = true;
        try { cur.client?.cancel?.(); } catch {}
        try { Promise.resolve(cur.client?.release(true)).catch(() => {}); } catch {}
        cur.client = null;
      };
      const r = await raceWithSignal(signal, cur.client.query(`FETCH ${fetchN} FROM ${cur.cursorName}`, []), onAbort);
      const rows = Array.isArray(r?.rows) ? r.rows : [];
      if (rows.length === 0) {
        cur.exhausted = true;
      } else {
        const int8Cols = extractInt8FieldSet(r?.fields);
        const int8Fallback = Boolean(r?.int8StringFallback);
        cur.buffer = rows.map((row) => rowToJson(row, int8Cols, int8Fallback));
        cur.idx = 0;
      }
    }
    if (cur.idx >= cur.buffer.length) {
      map.delete(cursorId);
      await closeLiveCursor(cur, false);
      return { err_code: PG_ERR.Ok, message: "", done: true, row_json: "", row_bytes: 0 };
    }
    const rowJson = cur.buffer[cur.idx++];
    cur.deliveredRows++;
    const rowBytes = TEXT_ENCODER.encode(rowJson).byteLength;
    return { err_code: PG_ERR.Ok, message: "", done: false, row_json: rowJson, row_bytes: rowBytes };
  } catch (e) {
    map.delete(cursorId);
    if (e?.[_PG_ABORT_ERR]) {
      return { err_code: PG_ERR.DriverError, message: "Stream aborted", done: true, row_json: "", row_bytes: 0 };
    }
    await closeLiveCursor(cur, true);
    const mapped = classifyPgError(e);
    return { err_code: mapped.err_code, message: mapped.message, done: true, row_json: "", row_bytes: 0 };
  }
}

export async function pg_stream_close(handleId, cursorId) {
  const h = _handles.get(handleId);
  if (!h) return;
  const map = h.kind === "sim" ? h.inst.cursors : h.cursors;
  const cur = map.get(cursorId);
  if (cur) {
    map.delete(cursorId);
    if (cur.kind === "live") await closeLiveCursor(cur, false);
    else cur.closed = true;
  }
}

export async function pg_migrate(handleId, migrations) {
  const h = _handles.get(handleId);
  if (!h) return { err_code: PG_ERR.DriverError, message: "Closed Postgres handle", detail_int: 0 };
  if (!Array.isArray(migrations)) {
    return { err_code: PG_ERR.MigrationError, message: "Expected migrations array", detail_int: 0 };
  }
  const createSql =
    "CREATE TABLE IF NOT EXISTS _taut_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL, applied_at BIGINT NOT NULL)";
  if (h.kind === "sim") {
    try {
      h.inst.db.exec(createSql);
      const existing = h.inst.db.all("SELECT version, name, sha256 FROM _taut_migrations ORDER BY version ASC", []);
      const byVer = new Map();
      for (const row of existing) byVer.set(Number(row.version), { name: String(row.name), sha256: String(row.sha256) });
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
        h.inst.db.exec("BEGIN IMMEDIATE");
        try {
          h.inst.db.exec(pgMigrationDdlForSimSqlite(String(m.sql)));
          h.inst.db.run(
            "INSERT INTO _taut_migrations (version, name, sha256, applied_at) VALUES (?, ?, ?, ?)",
            [v, String(m.name), hash, Date.now()],
          );
          h.inst.db.exec("COMMIT");
        } catch (e) {
          try { h.inst.db.exec("ROLLBACK"); } catch {}
          return { err_code: PG_ERR.MigrationError, message: String(e?.message ?? e), detail_int: v };
        }
      }
      for (const [v, info] of byVer) {
        if (!declared.has(v)) {
          return { err_code: PG_ERR.MigrationMissing, message: `Applied migration v${v} ('${info.name}') missing from list`, detail_int: v };
        }
      }
      return { err_code: PG_ERR.Ok, message: "", detail_int: 0 };
    } catch (e) {
      return { err_code: PG_ERR.MigrationError, message: String(e?.message ?? e), detail_int: 0 };
    }
  }
  // LivePg migrations (serialized via Postgres session advisory lock)
  const PG_MIGRATION_ADVISORY_LOCK_KEY = 746175740001;
  let client;
  let locked = false;
  try {
    client = await h.adapter.connect();
    await client.query(`SELECT pg_advisory_lock(${PG_MIGRATION_ADVISORY_LOCK_KEY})`, []);
    locked = true;
    await client.query(createSql, []);
    const res = await client.query("SELECT version, name, sha256 FROM _taut_migrations ORDER BY version ASC", []);
    const byVer = new Map();
    for (const row of res.rows ?? []) byVer.set(Number(row.version), { name: String(row.name), sha256: String(row.sha256) });
    const declared = new Set();
    let prevV = -1;
    for (const m of migrations) {
      const v = Number(m.version);
      if (!Number.isSafeInteger(v) || v <= prevV) {
        return { err_code: PG_ERR.MigrationError, message: `Migration versions must strictly increase`, detail_int: v };
      }
      prevV = v;
      declared.add(v);
      const hash = sha256Hex(String(m.sql));
      const applied = byVer.get(v);
      if (applied) {
        if (applied.sha256 !== hash) return { err_code: PG_ERR.MigrationTampered, message: `Migration v${v} SHA-256 mismatch`, detail_int: v };
        continue;
      }
      await client.query("BEGIN", []);
      try {
        await client.query(String(m.sql), []);
        await client.query("INSERT INTO _taut_migrations (version, name, sha256, applied_at) VALUES ($1, $2, $3, $4)", [v, String(m.name), hash, Date.now()]);
        await client.query("COMMIT", []);
      } catch (e) {
        try { await client.query("ROLLBACK", []); } catch {}
        return { err_code: PG_ERR.MigrationError, message: String(e?.message ?? e), detail_int: v };
      }
    }
    for (const [v, info] of byVer) {
      if (!declared.has(v)) return { err_code: PG_ERR.MigrationMissing, message: `Applied migration v${v} ('${info.name}') missing`, detail_int: v };
    }
    return { err_code: PG_ERR.Ok, message: "", detail_int: 0 };
  } catch (e) {
    return { err_code: PG_ERR.MigrationError, message: String(e?.message ?? e), detail_int: 0 };
  } finally {
    if (locked && client) {
      try { await client.query(`SELECT pg_advisory_unlock(${PG_MIGRATION_ADVISORY_LOCK_KEY})`, []); } catch {}
    }
    try { if (client) await client.release(false); } catch {}
  }
}

// ---------------------------------------------------------------------------
// 8. `SimPg` Inspection & Deterministic Fault-Injection Helpers
// ---------------------------------------------------------------------------
export function sim_pg_reset(key) {
  const k = String(key || "default");
  const prev = _simInstances.get(k);
  if (prev) {
    for (const [, tx] of prev.activeTxs) {
      try { tx.db?.close(); } catch {}
    }
    prev.activeTxs.clear();
    try { prev.db.close(); } catch {}
    _simInstances.delete(k);
  }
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

export function sim_pg_query_log(key) {
  const inst = getOrCreateSimInstance(key);
  return inst.queryLog.slice();
}

export function sim_pg_clear_query_log(key) {
  const inst = getOrCreateSimInstance(key);
  inst.queryLog.length = 0;
}

export function sim_pg_pool_stats(key) {
  const inst = getOrCreateSimInstance(key);
  let w = 0;
  for (let i = 0; i < inst.waiters.length; i++) if (!inst.waiters[i].done) w++;
  return {
    opening: inst.opening,
    idle: inst.idle.length,
    leased: inst.leased,
    quarantined: inst.quarantined,
    waiters: w,
    total_borrows: inst.totalBorrows,
    total_timeouts: inst.totalTimeouts,
  };
}
