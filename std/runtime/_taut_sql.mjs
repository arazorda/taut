// Taut Standard Library — Portable SQLite Runtime (`_taut_sql.mjs`)
// Phase 6F: Zero-dependency portable drivers for Bun (`bun:sqlite`), Node 22+
// (`node:sqlite` DatabaseSync), and Cloudflare Durable Object `SqlStorage`.
// Imported ONLY by projects using `Std.Sql` (0 B for non-SQL projects).

const MAX_SAFE = 9007199254740991;
const MIN_SAFE = -9007199254740991;
const MAX_SAFE_BIG = 9007199254740991n;
const MIN_SAFE_BIG = -9007199254740991n;
const TEXT_ENCODER = new TextEncoder();

export const SQL_ERR_CODE = Object.freeze({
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
// 1. Synchronous Pure-JS SHA-256 (FIPS 180-4) — Zero Dependencies, Portable
//    across Bun, Node, and Cloudflare Workers / Durable Objects.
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

export function sha256Hex(input) {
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

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((x) => x.toString(16).padStart(8, "0"))
    .join("");
}

// ---------------------------------------------------------------------------
// 2. Strict Lexically Balanced SQL Validator (1-to-1 mirror of `l1_trust.blood`)
// ---------------------------------------------------------------------------

const BANNED_SQL_READ_KEYWORDS = new Set([
  "insert",
  "update",
  "delete",
  "replace",
  "create",
  "drop",
  "alter",
  "pragma",
  "attach",
  "detach",
  "vacuum",
  "reindex",
  "begin",
  "commit",
  "rollback",
  "savepoint",
  "analyze",
  "trigger",
  "view",
]);

const ALWAYS_BANNED_SQL_FNS = new Set([
  "load_extension",
  "fts3_tokenizer",
  "sqlite_offset",
  "writefile",
]);

function isSqlWs(c) {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11;
}

function isAsciiAlpha(c) {
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

function isSqlIdentStart(c) {
  return isAsciiAlpha(c) || c === 95 || c >= 128;
}

function isSqlIdentCont(c) {
  return isAsciiAlpha(c) || (c >= 48 && c <= 57) || c === 95 || c >= 128;
}

function skipSqlWsAndBlockComments(lit, start) {
  const n = lit.length;
  let j = start;
  while (j < n) {
    const c = lit.charCodeAt(j);
    if (isSqlWs(c)) {
      j++;
      continue;
    }
    if (c === 47 && j + 1 < n && lit.charCodeAt(j + 1) === 42) {
      j += 2;
      let closed = false;
      while (j + 1 < n) {
        if (lit.charCodeAt(j) === 42 && lit.charCodeAt(j + 1) === 47) {
          j += 2;
          closed = true;
          break;
        }
        j++;
      }
      if (!closed) return -1;
      continue;
    }
    break;
  }
  return j;
}

function followedByLParenOrEof(lit, afterPos) {
  const next = skipSqlWsAndBlockComments(lit, afterPos);
  if (next < 0) return true;
  return next >= lit.length || lit.charCodeAt(next) === 40;
}

function checkBannedIdentFn(lower, lit, afterPos) {
  if (ALWAYS_BANNED_SQL_FNS.has(lower)) {
    return `Sql.read forbids side-effecting SQLite function '${lower}'`;
  }
  if (lower === "edit" && followedByLParenOrEof(lit, afterPos)) {
    return "Sql.read forbids side-effecting SQLite function 'edit'";
  }
  return null;
}

export function validateSqlReadLiteral(lit, requireLeadingReadKw = true) {
  if (typeof lit !== "string" || lit.trim().length === 0) {
    return "Sql.read requires a non-empty SQL literal";
  }
  if (lit.includes("${")) {
    return "Sql.read forbids raw interpolation placeholders '${...}'; use bound parameters";
  }
  const n = lit.length;
  for (let k = 0; k < n; k++) {
    if (lit.charCodeAt(k) === 0) {
      return "Sql.read forbids NUL bytes in SQL literal";
    }
  }

  let tokCount = 0;
  let kw0 = "";
  let kw1 = "";
  let kw2 = "";
  let kw3 = "";
  let sawSelectOrValues = false;

  let i = 0;
  while (i < n) {
    const c = lit.charCodeAt(i);
    if (isSqlWs(c)) {
      i++;
      continue;
    }
    // Line comment `--` forbidden
    if (c === 45 && i + 1 < n && lit.charCodeAt(i + 1) === 45) {
      return "Sql.read forbids '--' line comments";
    }
    // Block comment `/* ... */`
    if (c === 47 && i + 1 < n && lit.charCodeAt(i + 1) === 42) {
      i += 2;
      let closed = false;
      while (i + 1 < n) {
        if (lit.charCodeAt(i) === 42 && lit.charCodeAt(i + 1) === 47) {
          i += 2;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return "Sql.read forbids unclosed '/* ... */' block comment";
      continue;
    }
    // Stray unmatched `*/`
    if (c === 42 && i + 1 < n && lit.charCodeAt(i + 1) === 47) {
      return "Sql.read forbids unmatched '*/' block comment terminator";
    }
    // Single-quoted string `'...'` with `''` escape
    if (c === 39) {
      i++;
      let closed = false;
      while (i < n) {
        if (lit.charCodeAt(i) === 39) {
          if (i + 1 < n && lit.charCodeAt(i + 1) === 39) {
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return "Sql.read forbids unclosed single-quoted string literal";
      if (tokCount === 0) kw0 = "<lit>";
      tokCount++;
      continue;
    }
    // Double-quoted identifier `"..."` with `""` escape
    if (c === 34) {
      i++;
      let ident = "";
      let closed = false;
      while (i < n) {
        const ch = lit.charCodeAt(i);
        if (ch === 34) {
          if (i + 1 < n && lit.charCodeAt(i + 1) === 34) {
            ident += '"';
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        ident += lit[i];
        i++;
      }
      if (!closed) return "Sql.read forbids unclosed double-quoted identifier";
      const fnErr = checkBannedIdentFn(ident.toLowerCase(), lit, i);
      if (fnErr) return fnErr;
      if (tokCount === 0) kw0 = "<ident>";
      tokCount++;
      continue;
    }
    // Backtick-quoted identifier `` `...` `` with `` `` `` escape
    if (c === 96) {
      i++;
      let ident = "";
      let closed = false;
      while (i < n) {
        const ch = lit.charCodeAt(i);
        if (ch === 96) {
          if (i + 1 < n && lit.charCodeAt(i + 1) === 96) {
            ident += "`";
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        ident += lit[i];
        i++;
      }
      if (!closed) return "Sql.read forbids unclosed backtick-quoted identifier";
      const fnErr = checkBannedIdentFn(ident.toLowerCase(), lit, i);
      if (fnErr) return fnErr;
      if (tokCount === 0) kw0 = "<ident>";
      tokCount++;
      continue;
    }
    // Bracket-quoted identifier `[...]`
    if (c === 91) {
      i++;
      let ident = "";
      let closed = false;
      while (i < n) {
        const ch = lit.charCodeAt(i);
        if (ch === 93) {
          i++;
          closed = true;
          break;
        }
        ident += lit[i];
        i++;
      }
      if (!closed) return "Sql.read forbids unclosed '[...]' bracket-quoted identifier";
      const fnErr = checkBannedIdentFn(ident.toLowerCase(), lit, i);
      if (fnErr) return fnErr;
      if (tokCount === 0) kw0 = "<ident>";
      tokCount++;
      continue;
    }
    // Stray `]`
    if (c === 93) {
      return "Sql.read forbids unmatched ']' bracket delimiter";
    }
    // Unquoted semicolon `;`
    if (c === 59) {
      return "Sql.read forbids unquoted semicolon ';'";
    }
    // Bind parameters `:name`, `@name`, `$name`
    if (c === 58 || c === 64 || c === 36) {
      i++;
      while (i < n && isSqlIdentCont(lit.charCodeAt(i))) i++;
      if (tokCount === 0) kw0 = "<param>";
      tokCount++;
      continue;
    }
    // Unquoted identifier / keyword
    if (isSqlIdentStart(c)) {
      const start = i;
      while (i < n && isSqlIdentCont(lit.charCodeAt(i))) i++;
      const tok = lit.slice(start, i).toLowerCase();
      if (BANNED_SQL_READ_KEYWORDS.has(tok)) {
        return `Sql.read forbids write/DDL/admin SQL keyword '${tok}'`;
      }
      const fnErr = checkBannedIdentFn(tok, lit, i);
      if (fnErr) return fnErr;
      if (tok === "select" || tok === "values") sawSelectOrValues = true;
      if (tokCount === 0) kw0 = tok;
      else if (tokCount === 1) kw1 = tok;
      else if (tokCount === 2) kw2 = tok;
      else if (tokCount === 3) kw3 = tok;
      tokCount++;
      continue;
    }
    if (tokCount === 0) kw0 = "<other>";
    tokCount++;
    i++;
  }

  if (tokCount === 0) {
    return "Sql.read requires at least one SQL token";
  }

  if (requireLeadingReadKw) {
    if (kw0 === "select" || kw0 === "values") return null;
    if (kw0 === "with") {
      if (!sawSelectOrValues) {
        return "Sql.read WITH query must be a read-only WITH ... SELECT/VALUES statement";
      }
      return null;
    }
    if (kw0 === "explain") {
      const targetOk =
        kw1 === "select" ||
        kw1 === "values" ||
        (kw1 === "with" && sawSelectOrValues) ||
        (kw1 === "query" &&
          kw2 === "plan" &&
          (kw3 === "select" || kw3 === "values" || (kw3 === "with" && sawSelectOrValues)));
      if (!targetOk) {
        return "Sql.read EXPLAIN query must target SELECT, VALUES, or read-only WITH ... SELECT";
      }
      return null;
    }
    return "Sql.read query must start with SELECT, VALUES, EXPLAIN, or read-only WITH ... SELECT";
  }
  return null;
}

export function validateSqlReadFragment(lit) {
  return validateSqlReadLiteral(lit, false);
}

export function validateSqlReadQuery(lit) {
  return validateSqlReadLiteral(lit, true);
}

export function validateSqlWriteLiteral(lit) {
  if (typeof lit !== "string" || lit.trim().length === 0) {
    return "Sql.write requires a non-empty SQL literal";
  }
  if (lit.includes("${")) {
    return "Sql.write forbids raw interpolation placeholders '${...}'; use bound parameters";
  }
  const n = lit.length;
  let i = 0;
  while (i < n) {
    const c = lit.charCodeAt(i);
    if (c === 0) return "Sql.write forbids NUL bytes in SQL literal";
    if (c === 45 && i + 1 < n && lit.charCodeAt(i + 1) === 45) {
      while (i < n && lit.charCodeAt(i) !== 10) i++;
      continue;
    }
    if (c === 47 && i + 1 < n && lit.charCodeAt(i + 1) === 42) {
      i += 2;
      let closed = false;
      while (i + 1 < n) {
        if (lit.charCodeAt(i) === 42 && lit.charCodeAt(i + 1) === 47) {
          i += 2;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return "Sql.write forbids unclosed '/* ... */' block comment";
      continue;
    }
    if (c === 39 || c === 34 || c === 96) {
      const q = c;
      i++;
      let closed = false;
      while (i < n) {
        if (lit.charCodeAt(i) === q) {
          if (i + 1 < n && lit.charCodeAt(i + 1) === q) {
            i += 2;
            continue;
          }
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return "Sql.write forbids unclosed quoted literal/identifier";
      continue;
    }
    if (c === 91) {
      i++;
      let closed = false;
      while (i < n) {
        if (lit.charCodeAt(i) === 93) {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) return "Sql.write forbids unclosed '[...]' bracket-quoted identifier";
      continue;
    }
    i++;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 3. Space-Inserting `Sql.concat` & Parameter Conversion
// ---------------------------------------------------------------------------

export function sql_concat_sql_parts(parts) {
  if (!Array.isArray(parts)) return "";
  const nonEmpty = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p && !p.is_empty && typeof p.sql === "string" && p.sql.length > 0) {
      nonEmpty.push(p.sql);
    }
  }
  return nonEmpty.join(" ");
}

export function sql_concat_fragments(parts) {
  const out = [];
  if (!Array.isArray(parts)) return out;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p || p.is_empty) continue;
    if (Array.isArray(p.fragments) && p.fragments.length > 0) {
      for (let j = 0; j < p.fragments.length; j++) out.push(p.fragments[j]);
    } else if (typeof p.sql === "string" && p.sql.length > 0) {
      out.push(p.sql);
    }
  }
  return out;
}

export function sql_concat_params(parts) {
  const out = [];
  if (!Array.isArray(parts)) return out;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p || p.is_empty || !Array.isArray(p.params)) continue;
    for (let j = 0; j < p.params.length; j++) out.push(p.params[j]);
  }
  return out;
}

function bytesToUint8Array(b) {
  if (b instanceof Uint8Array) return b;
  if (b && typeof b === "object" && Array.isArray(b.data)) {
    const u8 = new Uint8Array(b.data.length);
    for (let i = 0; i < b.data.length; i++) u8[i] = b.data[i] & 0xff;
    return u8;
  }
  if (Array.isArray(b)) {
    const u8 = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) u8[i] = b[i] & 0xff;
    return u8;
  }
  throw new TypeError("Invalid Bytes parameter");
}

const SQL_PARAM_NUM_TAGS = ["Null", "Int", "Float", "Text", "Bool", "Bytes", "JsonArray"];

function sqlParamTag(p) {
  if (p === null || p === undefined || typeof p !== "object") return null;
  if (typeof p.tag === "string") return p.tag;
  if (typeof p._tag === "number" && p._tag >= 0 && p._tag < SQL_PARAM_NUM_TAGS.length) {
    return SQL_PARAM_NUM_TAGS[p._tag];
  }
  return null;
}

function sqlParamPayload(p) {
  if (Object.hasOwn(p, "_0")) return p._0;
  if (Object.hasOwn(p, "value")) return p.value;
  return undefined;
}

function sqlParamToJsonValue(param) {
  if (param === null || param === undefined) return null;
  const tag = sqlParamTag(param);
  if (tag === null) return param;
  const v = sqlParamPayload(param);
  switch (tag) {
    case "Null":
      return null;
    case "Int":
      if (!Number.isSafeInteger(v)) {
        throw new RangeError("SqlParam.Int outside 53-bit safe integer range");
      }
      return v;
    case "Float":
      if (typeof v !== "number" || !Number.isFinite(v)) {
        throw new RangeError("SqlParam.Float must be finite");
      }
      return v === 0 ? 0 : v;
    case "Text":
      return String(v);
    case "Bool":
      return Boolean(v);
    case "Bytes": {
      const u8 = bytesToUint8Array(v);
      return Array.from(u8);
    }
    case "JsonArray":
      return Array.isArray(v) ? v.map(sqlParamToJsonValue) : [];
    default:
      throw new TypeError(`Unknown SqlParam tag '${tag}'`);
  }
}

function bindSqlParams(params) {
  if (!Array.isArray(params) || params.length === 0) return [];
  const out = new Array(params.length);
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if (p === null || p === undefined) {
      out[i] = null;
      continue;
    }
    const tag = sqlParamTag(p);
    if (tag === null) {
      out[i] = p;
      continue;
    }
    const v = sqlParamPayload(p);
    switch (tag) {
      case "Null":
        out[i] = null;
        break;
      case "Int":
        if (!Number.isSafeInteger(v)) {
          throw new RangeError("SqlParam.Int outside 53-bit safe integer range");
        }
        out[i] = v;
        break;
      case "Float":
        if (typeof v !== "number" || !Number.isFinite(v)) {
          throw new RangeError("SqlParam.Float must be finite");
        }
        out[i] = v === 0 ? 0 : v;
        break;
      case "Text":
        out[i] = String(v);
        break;
      case "Bool":
        out[i] = v ? 1 : 0;
        break;
      case "Bytes":
        out[i] = bytesToUint8Array(v);
        break;
      case "JsonArray":
        out[i] = JSON.stringify(Array.isArray(v) ? v.map(sqlParamToJsonValue) : []);
        break;
      default:
        throw new TypeError(`Unknown SqlParam tag '${tag}'`);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 4. Lossless Row Decoding via `<Type>.schema`
// ---------------------------------------------------------------------------

function normalizeRowValue(val, colName, outBigIntCols) {
  if (val === null || val === undefined) return null;
  if (typeof val === "bigint") {
    if (val < MIN_SAFE_BIG || val > MAX_SAFE_BIG) {
      outBigIntCols.set(colName, val);
      return val; // Keep BigInt intact — NEVER silently truncate to lossy Number!
    }
    outBigIntCols.set(colName, val);
    return Number(val);
  }
  if (typeof val === "number") {
    return val === 0 ? 0 : val;
  }
  if (typeof val === "string" || typeof val === "boolean") {
    return val;
  }
  if (val instanceof Uint8Array) {
    const data = new Array(val.length);
    for (let i = 0; i < val.length; i++) data[i] = val[i];
    return { data };
  }
  if (val instanceof ArrayBuffer) {
    const u8 = new Uint8Array(val);
    const data = new Array(u8.length);
    for (let i = 0; i < u8.length; i++) data[i] = u8[i];
    return { data };
  }
  if (ArrayBuffer.isView(val)) {
    const u8 = new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
    const data = new Array(u8.length);
    for (let i = 0; i < u8.length; i++) data[i] = u8[i];
    return { data };
  }
  return val;
}

function formatDecodeErrors(errors, bigIntCols) {
  if (!Array.isArray(errors) || errors.length === 0) return "Row decode failed";
  return errors
    .map((e) => {
      const pathArr = Array.isArray(e?.path) ? e.path : [];
      const col = pathArr.length > 0 ? pathArr.join(".") : "<row>";
      if (pathArr.length === 1 && bigIntCols.has(pathArr[0])) {
        const bv = bigIntCols.get(pathArr[0]);
        if (bv < MIN_SAFE_BIG || bv > MAX_SAFE_BIG) {
          return `Column '${col}' integer ${bv.toString(10)} exceeds 53-bit safe Int range`;
        }
      }
      return `${col}: ${e?.kind ?? "DecodeError"} — ${e?.message ?? "invalid value"}`;
    })
    .join("; ");
}

function decodeRowWithSchema(rawRow, schema) {
  if (!schema || typeof schema !== "object" || typeof schema._decode !== "function") {
    return { ok: false, message: "Invalid row schema (expected Taut <Type>.schema)" };
  }
  if (schema._mode === "config_decode") {
    return { ok: false, message: "ConfigSchema cannot be used as a SQL row schema" };
  }
  if (rawRow === null || typeof rawRow !== "object") {
    return { ok: false, message: "SQLite driver returned non-object row" };
  }

  const keys = Object.keys(rawRow);
  const plain = {};
  const bigIntCols = new Map();
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    plain[k] = normalizeRowValue(rawRow[k], k, bigIntCols);
  }

  let res = schema._decode(plain);
  if (res && res.ok === true) {
    return { ok: true, value: res.value };
  }

  // Handle SQLite-native representations that differ from JSON wire types without any precision loss:
  // (a) SQLite stores Bool as INTEGER 0 or 1; if schema specifically expects Bool at col `c` and
  //     the column is strictly integer 0 or 1, coerce 0 -> false, 1 -> true.
  // (b) Taut `BigInt` wire schema expects canonical base-10 string; if schema specifically expects
  //     BigInt at col `c` and SQLite returned an INTEGER (BigInt), format losslessly as decimal string.
  const firstErrs = Array.isArray(res?.errors) ? res.errors : [];
  let adapted = false;
  const patched = { ...plain };
  for (let i = 0; i < firstErrs.length; i++) {
    const err = firstErrs[i];
    const p = Array.isArray(err?.path) ? err.path : [];
    if (p.length !== 1) continue;
    const col = p[0];
    if (!Object.hasOwn(patched, col)) continue;
    const msg = String(err?.message ?? "");
    const val = patched[col];
    if (msg === "Expected Bool") {
      if (val === 0 || val === 0n) {
        patched[col] = false;
        adapted = true;
      } else if (val === 1 || val === 1n) {
        patched[col] = true;
        adapted = true;
      }
    } else if (msg.includes("BigInt") && bigIntCols.has(col)) {
      patched[col] = bigIntCols.get(col).toString(10);
      adapted = true;
    }
  }
  if (adapted) {
    res = schema._decode(patched);
    if (res && res.ok === true) {
      return { ok: true, value: res.value };
    }
  }

  // Single-column scalar convenience (e.g. `Sql.one(q, Int.schema)` for `SELECT COUNT(*) FROM t`):
  // ONLY when the row has exactly 1 column AND root error is NOT "Expected object".
  if (
    keys.length === 1 &&
    firstErrs.length > 0 &&
    Array.isArray(firstErrs[0]?.path) &&
    firstErrs[0].path.length === 0 &&
    !String(firstErrs[0]?.message ?? "").startsWith("Expected object")
  ) {
    const onlyCol = keys[0];
    let scalarVal = plain[onlyCol];
    const rootMsg = String(firstErrs[0]?.message ?? "");
    if (rootMsg === "Expected Bool" && (scalarVal === 0 || scalarVal === 1)) {
      scalarVal = scalarVal === 1;
    } else if (rootMsg.includes("BigInt") && bigIntCols.has(onlyCol)) {
      scalarVal = bigIntCols.get(onlyCol).toString(10);
    }
    const sRes = schema._decode(scalarVal);
    if (sRes && sRes.ok === true) {
      return { ok: true, value: sRes.value };
    }
    return { ok: false, message: formatDecodeErrors(sRes?.errors ?? firstErrs, bigIntCols) };
  }

  return { ok: false, message: formatDecodeErrors(res?.errors ?? firstErrs, bigIntCols) };
}

// ---------------------------------------------------------------------------
// 5. Portable SQLite Driver Loader (Bun `bun:sqlite`, Node `node:sqlite`, DO `SqlStorage`)
// ---------------------------------------------------------------------------

let _cachedBunSqlite = null;
let _cachedNodeSqlite = null;

function loadBunSqliteSync() {
  if (_cachedBunSqlite) return _cachedBunSqlite;
  let req = null;
  if (typeof globalThis.process?.getBuiltinModule === "function") {
    const modBuiltin = globalThis.process.getBuiltinModule("module");
    if (modBuiltin && typeof modBuiltin.createRequire === "function") {
      req = modBuiltin.createRequire(import.meta.url);
    }
  }
  if (!req && typeof globalThis.require === "function") {
    req = globalThis.require;
  }
  if (!req) {
    throw new Error("Unable to load 'bun:sqlite' synchronously in this runtime");
  }
  _cachedBunSqlite = req("bun:sqlite");
  return _cachedBunSqlite;
}

function loadNodeSqliteSync() {
  if (_cachedNodeSqlite) return _cachedNodeSqlite;
  if (typeof globalThis.process?.getBuiltinModule === "function") {
    const m = globalThis.process.getBuiltinModule("node:sqlite");
    if (m && typeof m.DatabaseSync === "function") {
      _cachedNodeSqlite = m;
      return _cachedNodeSqlite;
    }
  }
  if (typeof globalThis.require === "function") {
    _cachedNodeSqlite = globalThis.require("node:sqlite");
    return _cachedNodeSqlite;
  }
  throw new Error("Unable to load 'node:sqlite' (requires Node 22.5+ with DatabaseSync)");
}

export function detectSqliteEngine() {
  if (typeof globalThis.Bun !== "undefined") return "bun";
  if (typeof globalThis.process !== "undefined" && globalThis.process?.versions?.node) return "node";
  return "durable_object";
}

function openNativeSqliteDriver(path) {
  const engine = detectSqliteEngine();
  if (engine === "bun") {
    const { Database } = loadBunSqliteSync();
    const db = new Database(path, { safeIntegers: true });
    return {
      kind: "bun",
      supportsQueryOnlyPragma: true,
      execRaw(sql) {
        db.exec(sql);
      },
      queryAll(sql, bindings) {
        const stmt = db.query(sql);
        const rows = bindings.length > 0 ? stmt.all(...bindings) : stmt.all();
        return { rows: Array.isArray(rows) ? rows : [], rowsWritten: 0 };
      },
      runWrite(sql, bindings) {
        const stmt = db.query(sql);
        const info = bindings.length > 0 ? stmt.run(...bindings) : stmt.run();
        return Number(info?.changes ?? 0);
      },
      close() {
        try {
          db.close();
        } catch {
          // ignore close errors
        }
      },
    };
  }
  if (engine === "node") {
    const { DatabaseSync } = loadNodeSqliteSync();
    const db = new DatabaseSync(path, { readBigInts: true });
    return {
      kind: "node",
      supportsQueryOnlyPragma: true,
      execRaw(sql) {
        db.exec(sql);
      },
      queryAll(sql, bindings) {
        const stmt = db.prepare(sql);
        const rows = bindings.length > 0 ? stmt.all(...bindings) : stmt.all();
        return { rows: Array.isArray(rows) ? rows : [], rowsWritten: 0 };
      },
      runWrite(sql, bindings) {
        const stmt = db.prepare(sql);
        const info = bindings.length > 0 ? stmt.run(...bindings) : stmt.run();
        return Number(info?.changes ?? 0);
      },
      close() {
        try {
          db.close();
        } catch {
          // ignore close errors
        }
      },
    };
  }
  throw new Error("Native SQLite file/memory driver unavailable on this host; use Durable Object binding");
}

function createDurableObjectDriver(sqlStorage) {
  if (!sqlStorage || typeof sqlStorage.exec !== "function") {
    throw new Error("Durable Object SqlStorage must expose exec(query, ...bindings)");
  }
  return {
    kind: "durable_object",
    supportsQueryOnlyPragma: true,
    execRaw(sql) {
      const cur = sqlStorage.exec(sql);
      if (cur && typeof cur.toArray === "function") cur.toArray();
    },
    queryAll(sql, bindings) {
      const cur = bindings.length > 0 ? sqlStorage.exec(sql, ...bindings) : sqlStorage.exec(sql);
      const rows = cur
        ? typeof cur.toArray === "function"
          ? cur.toArray()
          : Array.from(cur)
        : [];
      const rowsWritten = typeof cur?.rowsWritten === "number" ? cur.rowsWritten : 0;
      return { rows, rowsWritten };
    },
    runWrite(sql, bindings) {
      const cur = bindings.length > 0 ? sqlStorage.exec(sql, ...bindings) : sqlStorage.exec(sql);
      if (cur && typeof cur.toArray === "function") cur.toArray();
      if (typeof cur?.rowsWritten === "number") return cur.rowsWritten;
      const chCur = sqlStorage.exec("SELECT changes() AS c");
      const chRows = typeof chCur?.toArray === "function" ? chCur.toArray() : Array.from(chCur ?? []);
      if (chRows.length > 0 && chRows[0] && chRows[0].c !== undefined) {
        return Number(chRows[0].c);
      }
      return 0;
    },
    close() {
      if (typeof sqlStorage._close === "function") {
        try {
          sqlStorage._close();
        } catch {
          // ignore
        }
      }
    },
  };
}

/**
 * Faithful Cloudflare Durable Object `SqlStorage` adapter backed by real SQLite
 * (`bun:sqlite` on Bun, `node:sqlite` on Node) for conformance & local testing.
 * Implements `exec(query, ...bindings)` returning a cursor with `.toArray()`, `.one()`,
 * `.raw()`, `[Symbol.iterator]()`, `.columnNames`, `.rowsRead`, and `.rowsWritten`.
 */
export function createDurableObjectSqlStorage(path = ":memory:") {
  const inner = openNativeSqliteDriver(path);
  let closed = false;
  return {
    exec(query, ...bindings) {
      if (closed) throw new Error("Durable Object SqlStorage is closed");
      const trimmed = String(query).trim();
      const firstWord = trimmed.replace(/^\/\*[\s\S]*?\*\/\s*/g, "").split(/[\s(;,]+/, 1)[0].toUpperCase();
      const isMultiStmt =
        trimmed.includes(";") &&
        trimmed
          .replace(/'(?:''|[^'])*'/g, "")
          .replace(/--[^\n]*/g, "")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/;\s*$/, "")
          .includes(";");
      if (
        isMultiStmt ||
        firstWord === "BEGIN" ||
        firstWord === "COMMIT" ||
        firstWord === "ROLLBACK" ||
        firstWord === "SAVEPOINT" ||
        firstWord === "RELEASE" ||
        firstWord === "PRAGMA" ||
        firstWord === "CREATE" ||
        firstWord === "DROP" ||
        firstWord === "ALTER" ||
        firstWord === "VACUUM" ||
        firstWord === "REINDEX" ||
        firstWord === "ATTACH" ||
        firstWord === "DETACH"
      ) {
        if (bindings.length === 0 && (isMultiStmt || firstWord !== "PRAGMA" || trimmed.includes("="))) {
          inner.execRaw(trimmed);
          return makeDoCursor([], 0, 0);
        }
      }
      const returnsRows =
        firstWord === "SELECT" ||
        firstWord === "VALUES" ||
        firstWord === "EXPLAIN" ||
        firstWord === "WITH" ||
        firstWord === "PRAGMA" ||
        /\bRETURNING\b/i.test(trimmed);
      if (returnsRows) {
        const { rows } = inner.queryAll(trimmed, bindings);
        const rw =
          firstWord === "INSERT" || firstWord === "UPDATE" || firstWord === "DELETE" || firstWord === "REPLACE"
            ? rows.length
            : 0;
        return makeDoCursor(rows, rows.length, rw);
      }
      const changes = inner.runWrite(trimmed, bindings);
      return makeDoCursor([], 0, changes);
    },
    _close() {
      if (!closed) {
        closed = true;
        inner.close();
      }
    },
  };
}

function makeDoCursor(rows, rowsRead, rowsWritten) {
  const plainRows = rows.map((r) => {
    const o = {};
    for (const k of Object.keys(r)) o[k] = r[k];
    return o;
  });
  const columnNames = plainRows.length > 0 ? Object.keys(plainRows[0]) : [];
  let idx = 0;
  return {
    columnNames,
    rowsRead,
    rowsWritten,
    toArray() {
      return plainRows.slice();
    },
    one() {
      if (plainRows.length !== 1) {
        throw new Error(`Expected exactly 1 row, got ${plainRows.length}`);
      }
      return plainRows[0];
    },
    *raw() {
      for (const r of plainRows) {
        yield columnNames.map((c) => r[c]);
      }
    },
    [Symbol.iterator]() {
      return {
        next() {
          if (idx < plainRows.length) {
            return { done: false, value: plainRows[idx++] };
          }
          return { done: true, value: undefined };
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 6. Connection Registry, Simulation DPOR Recording, Fault Injection & State
// ---------------------------------------------------------------------------

let _nextConnId = 1;
let _nextTxId = 1;
const _conns = new Map(); // connId -> { id, driver, isSim, dbKey, txStack, nextSp, queryOnlyDepth, closed }
const _txIndex = new Map(); // txId -> { connId, frame }
const _doBindings = new Map(); // name -> SqlStorage

let _pendingFilePath = "";
let _pendingDoBinding = "default";
let _pendingSimDbKey = "db:sim";
let _lastDecodedRows = [];
let _lastDecodedOne = undefined;
let _pendingCapturedCtx = null;
const _pendingTxGuardStack = [];

export function sql_push_pending_tx(conn_id, tx_id) {
  _pendingTxGuardStack.push({ conn_id, tx_id });
}

export function sql_take_pending_tx() {
  if (_pendingTxGuardStack.length === 0) return { conn_id: 0, tx_id: 0 };
  return _pendingTxGuardStack.pop();
}

// Simulation & test hooks
const _simSqlSteps = [];
let _simStepListener = null;
let _faultInjector = null;
let _stmtCounter = 0;
const _afterCommitDefects = [];
let _afterCommitDefectLogger = null;

export function registerDurableObjectBinding(name, sqlStorage) {
  _doBindings.set(String(name), sqlStorage);
}

export function unregisterDurableObjectBinding(name) {
  _doBindings.delete(String(name));
}

export function setPendingFilePath(path) {
  _pendingFilePath = String(path ?? "");
}

export function setPendingDurableObjectBinding(name) {
  _pendingDoBinding = String(name ?? "default");
}

export function setPendingSimDbKey(dbKey) {
  _pendingSimDbKey = String(dbKey ?? "db:sim");
}

export function getSimSqlSteps() {
  return _simSqlSteps.slice();
}

export function resetSimSqlSteps() {
  _simSqlSteps.length = 0;
}

export function setSimSqlStepListener(fn) {
  _simStepListener = typeof fn === "function" ? fn : null;
}

/**
 * Sets a deterministic fault injector invoked before every SQL statement execution.
 * `fn({ index, kind, sql, txDepth })` may return:
 *   - `null` / `undefined`: proceed normally
 *   - `{ fail: "DriverError" | "ConstraintViolation" | "TransactionError", message?: string }`: inject SqlError
 *   - `{ defect: string }`: throw an unexpected JS Defect Error
 */
export function setSqlFaultInjector(fn) {
  _faultInjector = typeof fn === "function" ? fn : null;
  _stmtCounter = 0;
}

export function getAfterCommitDefects() {
  return _afterCommitDefects.slice();
}

export function resetAfterCommitDefects() {
  _afterCommitDefects.length = 0;
}

export function setAfterCommitDefectLogger(fn) {
  _afterCommitDefectLogger = typeof fn === "function" ? fn : null;
}

function recordSimStep(conn, kind, op, sql) {
  if (!conn.isSim && !_simStepListener) return;
  const step = {
    op,
    key: conn.dbKey,
    kind,
    sql,
    txDepth: conn.txStack.length,
  };
  if (conn.isSim) _simSqlSteps.push(step);
  if (_simStepListener) _simStepListener(step);
}

function maybeInjectFault(conn, kind, sql) {
  if (!_faultInjector) return null;
  const idx = _stmtCounter++;
  const res = _faultInjector({ index: idx, kind, sql, txDepth: conn.txStack.length });
  if (!res) return null;
  if (res.defect !== undefined) {
    const err = new Error(String(res.defect));
    err._tautDefect = true;
    err.tag = "InjectedSqlDefect";
    throw err;
  }
  if (res.fail !== undefined) {
    const code = SQL_ERR_CODE[res.fail] ?? SQL_ERR_CODE.DriverError;
    return { err_code: code, message: String(res.message ?? `Injected ${res.fail} at stmt #${idx}`) };
  }
  return null;
}

function classifySqliteError(err) {
  const msg = String(err?.message ?? err ?? "SQLite error");
  const lower = msg.toLowerCase();
  if (lower.includes("readonly") || lower.includes("read-only") || lower.includes("query_only")) {
    return { err_code: SQL_ERR_CODE.ReadOnlyViolation, message: msg };
  }
  if (
    lower.includes("constraint") ||
    lower.includes("unique") ||
    lower.includes("foreign key") ||
    lower.includes("not null") ||
    lower.includes("check constraint")
  ) {
    return { err_code: SQL_ERR_CODE.ConstraintViolation, message: msg };
  }
  if (lower.includes("syntax error") || lower.includes("no such table") || lower.includes("no such column")) {
    return { err_code: SQL_ERR_CODE.SyntaxError, message: msg };
  }
  return { err_code: SQL_ERR_CODE.DriverError, message: msg };
}

function registerConnection(driver, isSim, dbKey) {
  const id = _nextConnId++;
  const conn = {
    id,
    driver,
    isSim: Boolean(isSim),
    dbKey: String(dbKey || `db:${id}`),
    txStack: [],
    nextSp: 1,
    queryOnlyDepth: 0,
    closed: false,
  };
  _conns.set(id, conn);
  return conn;
}

function getActiveConn(connId) {
  const conn = _conns.get(connId);
  if (!conn || conn.closed) return null;
  return conn;
}

function withReadOnlyGuard(conn, fn) {
  const shouldToggle = conn.driver.supportsQueryOnlyPragma && conn.queryOnlyDepth === 0;
  let pragmaEnabled = false;
  if (shouldToggle) {
    try {
      conn.driver.execRaw("PRAGMA query_only = ON");
      pragmaEnabled = true;
    } catch (e) {
      if (conn.driver.kind !== "durable_object") throw e;
      conn.driver.supportsQueryOnlyPragma = false;
    }
  }
  conn.queryOnlyDepth++;
  try {
    return fn();
  } finally {
    conn.queryOnlyDepth--;
    if (pragmaEnabled) {
      try {
        conn.driver.execRaw("PRAGMA query_only = OFF");
      } catch {
        // ignore if connection closed
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 7. Transaction, Savepoint & `after_commit` Engine
// ---------------------------------------------------------------------------

function beginTxOnConn(conn) {
  const inj = maybeInjectFault(conn, "write", "BEGIN");
  if (inj) return { err_code: inj.err_code, message: inj.message, tx_id: 0, conn_id: conn.id };

  const depth = conn.txStack.length;
  let spName = null;
  try {
    if (depth === 0) {
      recordSimStep(conn, "write", "tx_begin", "BEGIN IMMEDIATE");
      conn.driver.execRaw("BEGIN IMMEDIATE");
    } else {
      spName = `sp_${conn.nextSp++}`;
      recordSimStep(conn, "write", "tx_savepoint", `SAVEPOINT ${spName}`);
      conn.driver.execRaw(`SAVEPOINT ${spName}`);
    }
  } catch (e) {
    return { err_code: SQL_ERR_CODE.TransactionError, message: String(e?.message ?? e), tx_id: 0, conn_id: conn.id };
  }

  const txId = _nextTxId++;
  const frame = {
    id: txId,
    depth,
    savepointName: spName,
    afterCommit: [],
    closed: false,
  };
  conn.txStack.push(frame);
  _txIndex.set(txId, { connId: conn.id, frame });
  return { err_code: 0, message: "", tx_id: txId, conn_id: conn.id };
}

function commitTxOnConn(conn, txId, commitCtx) {
  const entry = _txIndex.get(txId);
  if (!entry || entry.connId !== conn.id || entry.frame.closed) {
    return { err_code: SQL_ERR_CODE.TransactionError, message: "Cannot commit inactive or unknown transaction", detail_int: 0 };
  }
  const top = conn.txStack[conn.txStack.length - 1];
  if (!top || top.id !== txId) {
    return { err_code: SQL_ERR_CODE.TransactionError, message: "Out-of-order transaction commit", detail_int: 0 };
  }

  const inj = maybeInjectFault(conn, "write", top.savepointName ? `RELEASE SAVEPOINT ${top.savepointName}` : "COMMIT");
  if (inj) {
    return { err_code: inj.err_code, message: inj.message, detail_int: 0 };
  }

  const frame = top;
  try {
    if (frame.savepointName !== null) {
      recordSimStep(conn, "write", "tx_release", `RELEASE SAVEPOINT ${frame.savepointName}`);
      conn.driver.execRaw(`RELEASE SAVEPOINT ${frame.savepointName}`);
    } else {
      recordSimStep(conn, "write", "tx_commit", "COMMIT");
      conn.driver.execRaw("COMMIT");
    }
  } catch (e) {
    return { err_code: SQL_ERR_CODE.TransactionError, message: String(e?.message ?? e), detail_int: 0 };
  }

  frame.closed = true;
  conn.txStack.pop();
  _txIndex.delete(txId);

  if (conn.txStack.length > 0) {
    // Nested savepoint released: promote after_commit callbacks in FIFO order to parent frame.
    const parent = conn.txStack[conn.txStack.length - 1];
    for (let i = 0; i < frame.afterCommit.length; i++) {
      parent.afterCommit.push(frame.afterCommit[i]);
    }
    frame.afterCommit.length = 0;
  } else {
    // Top-level COMMIT succeeded: execute all after_commit callbacks synchronously in FIFO order.
    // Unexpected Defects are logged without rolling back the committed transaction.
    const cbs = frame.afterCommit.splice(0);
    for (let i = 0; i < cbs.length; i++) {
      const { cb, ctx } = cbs[i];
      try {
        if (typeof cb === "function") {
          if (cb.length >= 1) {
            cb(ctx ?? commitCtx);
          } else {
            cb();
          }
        }
      } catch (defect) {
        _afterCommitDefects.push(defect);
        if (_afterCommitDefectLogger) {
          try {
            _afterCommitDefectLogger(defect);
          } catch {
            // logger failure must not propagate
          }
        } else {
          console.error("[Std.Sql.after_commit] Unexpected defect after commit:", defect);
        }
      }
    }
  }
  return { err_code: 0, message: "", detail_int: 0 };
}

function rollbackTxIfOpenOnConn(conn, txId) {
  const entry = _txIndex.get(txId);
  if (!entry || entry.connId !== conn.id || entry.frame.closed) return;
  const frame = entry.frame;
  frame.closed = true;
  frame.afterCommit.length = 0;
  _txIndex.delete(txId);

  // Pop this frame (and any leaked inner frames, dropping their callbacks)
  const idx = conn.txStack.lastIndexOf(frame);
  if (idx >= 0) {
    for (let j = conn.txStack.length - 1; j > idx; j--) {
      const inner = conn.txStack[j];
      inner.closed = true;
      inner.afterCommit.length = 0;
      _txIndex.delete(inner.id);
    }
    conn.txStack.length = idx;
  }

  try {
    if (frame.savepointName !== null) {
      recordSimStep(conn, "write", "tx_rollback_sp", `ROLLBACK TO SAVEPOINT ${frame.savepointName}`);
      conn.driver.execRaw(`ROLLBACK TO SAVEPOINT ${frame.savepointName}`);
      conn.driver.execRaw(`RELEASE SAVEPOINT ${frame.savepointName}`);
    } else {
      recordSimStep(conn, "write", "tx_rollback", "ROLLBACK");
      conn.driver.execRaw("ROLLBACK");
    }
  } catch {
    // Ignore rollback failure on already-aborted/closed connection
  }
}

// ---------------------------------------------------------------------------
// 8. Migrations (`_taut_migrations` + SHA-256 Tamper / Missing Refusal)
// ---------------------------------------------------------------------------

function runMigrationsOnConn(conn, migrations) {
  if (!Array.isArray(migrations)) {
    return { err_code: SQL_ERR_CODE.MigrationError, message: "Migrations must be an array", detail_int: 0 };
  }

  // Validate ordering & fields first
  const byVersion = new Map();
  let prevVer = 0;
  for (let i = 0; i < migrations.length; i++) {
    const m = migrations[i];
    if (!m || typeof m !== "object") {
      return { err_code: SQL_ERR_CODE.MigrationError, message: `Invalid migration entry at index ${i}`, detail_int: 0 };
    }
    const ver = m.version;
    const name = String(m.name ?? "");
    const sql = String(m.sql ?? "");
    if (!Number.isSafeInteger(ver) || ver < 1) {
      return { err_code: SQL_ERR_CODE.MigrationError, message: `Migration version must be >= 1, got ${ver}`, detail_int: 0 };
    }
    if (ver <= prevVer) {
      return { err_code: SQL_ERR_CODE.MigrationError, message: `Migrations must be strictly ordered by ascending version (saw ${ver} after ${prevVer})`, detail_int: 0 };
    }
    if (name.trim().length === 0) {
      return { err_code: SQL_ERR_CODE.MigrationError, message: `Migration v${ver} requires a non-empty name`, detail_int: ver };
    }
    if (sql.trim().length === 0) {
      return { err_code: SQL_ERR_CODE.MigrationError, message: `Migration v${ver} ('${name}') requires non-empty SQL`, detail_int: ver };
    }
    prevVer = ver;
    byVersion.set(ver, { version: ver, name, sql, hash: sha256Hex(sql) });
  }

  try {
    recordSimStep(conn, "write", "migrate_init", "CREATE TABLE IF NOT EXISTS _taut_migrations ...");
    conn.driver.execRaw(
      "CREATE TABLE IF NOT EXISTS _taut_migrations (version INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, sha256 TEXT NOT NULL, applied_at_ms INTEGER NOT NULL)",
    );
  } catch (e) {
    return { err_code: SQL_ERR_CODE.MigrationError, message: `Failed to create _taut_migrations: ${e?.message ?? e}`, detail_int: 0 };
  }

  let appliedRows;
  try {
    const res = conn.driver.queryAll("SELECT version, name, sha256 FROM _taut_migrations ORDER BY version ASC", []);
    appliedRows = res.rows;
  } catch (e) {
    return { err_code: SQL_ERR_CODE.MigrationError, message: `Failed to read _taut_migrations: ${e?.message ?? e}`, detail_int: 0 };
  }

  const appliedVersions = new Set();
  for (let i = 0; i < appliedRows.length; i++) {
    const row = appliedRows[i];
    const v = typeof row.version === "bigint" ? Number(row.version) : Number(row.version);
    const appliedName = String(row.name ?? "");
    const appliedHash = String(row.sha256 ?? "");
    appliedVersions.add(v);

    const spec = byVersion.get(v);
    if (!spec) {
      return {
        err_code: SQL_ERR_CODE.MigrationMissing,
        message: `Applied migration v${v} ('${appliedName}') is missing from startup migration list`,
        detail_int: v,
      };
    }
    if (spec.hash !== appliedHash) {
      return {
        err_code: SQL_ERR_CODE.MigrationTampered,
        message: `Migration v${v} ('${appliedName}') SQL tampered: recorded sha256=${appliedHash}, current sha256=${spec.hash}`,
        detail_int: v,
      };
    }
    if (spec.name !== appliedName) {
      return {
        err_code: SQL_ERR_CODE.MigrationTampered,
        message: `Migration v${v} name tampered: recorded '${appliedName}', current '${spec.name}'`,
        detail_int: v,
      };
    }
  }

  for (const spec of byVersion.values()) {
    if (appliedVersions.has(spec.version)) continue;
    const txRes = beginTxOnConn(conn);
    if (txRes.err_code !== 0) {
      return { err_code: SQL_ERR_CODE.MigrationError, message: `Migration v${spec.version} tx begin failed: ${txRes.message}`, detail_int: spec.version };
    }
    try {
      recordSimStep(conn, "write", "migrate_apply", spec.sql);
      conn.driver.execRaw(spec.sql);
      conn.driver.runWrite(
        "INSERT INTO _taut_migrations (version, name, sha256, applied_at_ms) VALUES (?, ?, ?, ?)",
        [spec.version, spec.name, spec.hash, Date.now()],
      );
      const cRes = commitTxOnConn(conn, txRes.tx_id, null);
      if (cRes.err_code !== 0) {
        rollbackTxIfOpenOnConn(conn, txRes.tx_id);
        return { err_code: SQL_ERR_CODE.MigrationError, message: `Migration v${spec.version} commit failed: ${cRes.message}`, detail_int: spec.version };
      }
    } catch (e) {
      rollbackTxIfOpenOnConn(conn, txRes.tx_id);
      return { err_code: SQL_ERR_CODE.MigrationError, message: `Migration v${spec.version} ('${spec.name}') failed: ${e?.message ?? e}`, detail_int: spec.version };
    }
  }

  return { err_code: 0, message: "", detail_int: 0 };
}

// ---------------------------------------------------------------------------
// 9. FFI Exports Called by `std/Std/Sql.tt`
// ---------------------------------------------------------------------------

export function sql_open_memory() {
  try {
    const drv = openNativeSqliteDriver(":memory:");
    const conn = registerConnection(drv, false, `db:mem:${drv.kind}`);
    return { err_code: 0, message: "", conn_id: conn.id };
  } catch (e) {
    return { err_code: SQL_ERR_CODE.DriverError, message: String(e?.message ?? e), conn_id: 0 };
  }
}

export function sql_open_file_pending() {
  if (!_pendingFilePath || _pendingFilePath.trim().length === 0) {
    return { err_code: SQL_ERR_CODE.DriverError, message: "No SQLite file path configured (use Sql.with_file or Sql.configure_file_path)", conn_id: 0 };
  }
  try {
    const path = _pendingFilePath;
    const drv = openNativeSqliteDriver(path);
    const conn = registerConnection(drv, false, `db:file:${path}`);
    return { err_code: 0, message: "", conn_id: conn.id };
  } catch (e) {
    return { err_code: SQL_ERR_CODE.DriverError, message: String(e?.message ?? e), conn_id: 0 };
  }
}

export function sql_open_do_pending() {
  const storage = _doBindings.get(_pendingDoBinding);
  if (!storage) {
    return {
      err_code: SQL_ERR_CODE.DriverError,
      message: `Durable Object SqlStorage binding '${_pendingDoBinding}' is not registered`,
      conn_id: 0,
    };
  }
  try {
    const drv = createDurableObjectDriver(storage);
    const conn = registerConnection(drv, false, `db:do:${_pendingDoBinding}`);
    return { err_code: 0, message: "", conn_id: conn.id };
  } catch (e) {
    return { err_code: SQL_ERR_CODE.DriverError, message: String(e?.message ?? e), conn_id: 0 };
  }
}

export function sql_open_sim_pending() {
  try {
    const drv = openNativeSqliteDriver(":memory:");
    const conn = registerConnection(drv, true, _pendingSimDbKey || "db:sim");
    return { err_code: 0, message: "", conn_id: conn.id };
  } catch (e) {
    return { err_code: SQL_ERR_CODE.DriverError, message: String(e?.message ?? e), conn_id: 0 };
  }
}

export function sql_close_conn(conn_id) {
  const conn = _conns.get(conn_id);
  if (!conn || conn.closed) return;
  // Roll back any unclosed transactions cleanly
  while (conn.txStack.length > 0) {
    const top = conn.txStack[conn.txStack.length - 1];
    rollbackTxIfOpenOnConn(conn, top.id);
  }
  conn.closed = true;
  conn.driver.close();
  _conns.delete(conn_id);
}

export function sql_configure_file_path(path) {
  _pendingFilePath = String(path ?? "");
}

export function sql_configure_do_binding(binding_name) {
  _pendingDoBinding = String(binding_name ?? "default");
}

export function sql_configure_sim_key(db_key) {
  _pendingSimDbKey = String(db_key ?? "db:sim");
}

export function sql_make_db_cap(conn_id) {
  return Object.freeze({
    raw_conn_id(_tok) {
      return conn_id;
    },
    raw_write_conn_id(_tok) {
      return conn_id;
    },
    raw_capture_ctx(_ctx, _tok, tx_id) {
      _pendingCapturedCtx = { txId: tx_id, ctx: _ctx };
    },
    raw_begin_tx(_tok) {
      const conn = getActiveConn(conn_id);
      if (!conn) return { err_code: SQL_ERR_CODE.DriverError, message: "Database connection is closed", tx_id: 0, conn_id };
      return beginTxOnConn(conn);
    },
    raw_commit_tx(_ctx, _tok, tx_id) {
      const conn = getActiveConn(conn_id);
      if (!conn) return { err_code: SQL_ERR_CODE.DriverError, message: "Database connection is closed", detail_int: 0 };
      return commitTxOnConn(conn, tx_id, _ctx);
    },
    raw_rollback_tx_if_open(_tok, tx_id) {
      const conn = getActiveConn(conn_id);
      if (!conn) return;
      rollbackTxIfOpenOnConn(conn, tx_id);
    },
    raw_execute(_tok, sql, params) {
      const conn = getActiveConn(conn_id);
      if (!conn) return { err_code: SQL_ERR_CODE.DriverError, message: "Database connection is closed", changes: 0 };
      const wErr = validateSqlWriteLiteral(sql);
      if (wErr) return { err_code: SQL_ERR_CODE.SyntaxError, message: wErr, changes: 0 };
      const inj = maybeInjectFault(conn, "write", sql);
      if (inj) return { err_code: inj.err_code, message: inj.message, changes: 0 };
      let bindings;
      try {
        bindings = bindSqlParams(params);
      } catch (e) {
        return { err_code: SQL_ERR_CODE.Decode, message: String(e?.message ?? e), changes: 0 };
      }
      try {
        recordSimStep(conn, "write", "execute", sql);
        const changes = conn.driver.runWrite(sql, bindings);
        return { err_code: 0, message: "", changes };
      } catch (e) {
        const cls = classifySqliteError(e);
        return { err_code: cls.err_code, message: cls.message, changes: 0 };
      }
    },
    raw_migrate(_tok, migrations) {
      const conn = getActiveConn(conn_id);
      if (!conn) return { err_code: SQL_ERR_CODE.DriverError, message: "Database connection is closed", detail_int: 0 };
      return runMigrationsOnConn(conn, migrations);
    },
  });
}

export function sql_rollback_tx_if_open_direct(conn_id, tx_id) {
  const conn = getActiveConn(conn_id);
  if (!conn) return;
  rollbackTxIfOpenOnConn(conn, tx_id);
}

export function sql_register_after_commit(conn_id, tx_id, cb) {
  const cap = _pendingCapturedCtx;
  _pendingCapturedCtx = null;
  const capturedCtx = cap && cap.txId === tx_id ? cap.ctx : null;
  const conn = getActiveConn(conn_id);
  if (!conn) return;
  const entry = _txIndex.get(tx_id);
  if (!entry || entry.connId !== conn.id || entry.frame.closed) {
    throw new Error("Std.Sql.after_commit called with an inactive or escaped transaction handle");
  }
  entry.frame.afterCommit.push({ cb, ctx: capturedCtx });
}

function validateReadQueryAndFragments(sql, fragments) {
  if (Array.isArray(fragments) && fragments.length > 0) {
    for (let i = 0; i < fragments.length; i++) {
      const fErr = validateSqlReadFragment(fragments[i]);
      if (fErr) return fErr;
    }
  }
  return validateSqlReadQuery(sql);
}

export function sql_query_read_all(conn_id, sql, fragments, params, row_schema) {
  _lastDecodedRows = [];
  const conn = getActiveConn(conn_id);
  if (!conn) return { err_code: SQL_ERR_CODE.DriverError, message: "Database connection is closed", count: 0 };

  const roErr = validateReadQueryAndFragments(sql, fragments);
  if (roErr) {
    return { err_code: SQL_ERR_CODE.ReadOnlyViolation, message: roErr, count: 0 };
  }

  const inj = maybeInjectFault(conn, "read", sql);
  if (inj) return { err_code: inj.err_code, message: inj.message, count: 0 };

  let bindings;
  try {
    bindings = bindSqlParams(params);
  } catch (e) {
    return { err_code: SQL_ERR_CODE.Decode, message: String(e?.message ?? e), count: 0 };
  }

  let rawRows;
  try {
    recordSimStep(conn, "read", "query_read", sql);
    const qRes = withReadOnlyGuard(conn, () => conn.driver.queryAll(sql, bindings));
    if (qRes.rowsWritten > 0) {
      return {
        err_code: SQL_ERR_CODE.ReadOnlyViolation,
        message: `Read-only query unexpectedly wrote ${qRes.rowsWritten} row(s)`,
        count: 0,
      };
    }
    rawRows = qRes.rows;
  } catch (e) {
    const cls = classifySqliteError(e);
    return { err_code: cls.err_code, message: cls.message, count: 0 };
  }

  const decoded = new Array(rawRows.length);
  for (let i = 0; i < rawRows.length; i++) {
    const d = decodeRowWithSchema(rawRows[i], row_schema);
    if (!d.ok) {
      return { err_code: SQL_ERR_CODE.Decode, message: `Row ${i}: ${d.message}`, count: 0 };
    }
    decoded[i] = d.value;
  }
  _lastDecodedRows = decoded;
  return { err_code: 0, message: "", count: decoded.length };
}

export function sql_query_write_all(conn_id, sql, params, row_schema) {
  _lastDecodedRows = [];
  const conn = getActiveConn(conn_id);
  if (!conn) return { err_code: SQL_ERR_CODE.DriverError, message: "Database connection is closed", count: 0 };

  const wErr = validateSqlWriteLiteral(sql);
  if (wErr) return { err_code: SQL_ERR_CODE.SyntaxError, message: wErr, count: 0 };

  const inj = maybeInjectFault(conn, "write", sql);
  if (inj) return { err_code: inj.err_code, message: inj.message, count: 0 };

  let bindings;
  try {
    bindings = bindSqlParams(params);
  } catch (e) {
    return { err_code: SQL_ERR_CODE.Decode, message: String(e?.message ?? e), count: 0 };
  }

  let rawRows;
  try {
    recordSimStep(conn, "write", "query_write", sql);
    const qRes = conn.driver.queryAll(sql, bindings);
    rawRows = qRes.rows;
  } catch (e) {
    const cls = classifySqliteError(e);
    return { err_code: cls.err_code, message: cls.message, count: 0 };
  }

  const decoded = new Array(rawRows.length);
  for (let i = 0; i < rawRows.length; i++) {
    const d = decodeRowWithSchema(rawRows[i], row_schema);
    if (!d.ok) {
      return { err_code: SQL_ERR_CODE.Decode, message: `Row ${i}: ${d.message}`, count: 0 };
    }
    decoded[i] = d.value;
  }
  _lastDecodedRows = decoded;
  return { err_code: 0, message: "", count: decoded.length };
}

export function sql_take_decoded_rows() {
  const out = _lastDecodedRows;
  _lastDecodedRows = [];
  return out;
}

export function sql_query_read_maybe_one(conn_id, sql, fragments, params, row_schema) {
  _lastDecodedOne = undefined;
  const meta = sql_query_read_all(conn_id, sql, fragments, params, row_schema);
  if (meta.err_code !== 0) {
    return { err_code: meta.err_code, message: meta.message, found: false, count: 0 };
  }
  const rows = sql_take_decoded_rows();
  if (rows.length === 0) {
    return { err_code: 0, message: "", found: false, count: 0 };
  }
  if (rows.length > 1) {
    return {
      err_code: SQL_ERR_CODE.MultipleRows,
      message: `Expected at most 1 row, got ${rows.length}`,
      found: false,
      count: rows.length,
    };
  }
  _lastDecodedOne = rows[0];
  return { err_code: 0, message: "", found: true, count: 1 };
}

export function sql_query_read_one(conn_id, sql, fragments, params, row_schema) {
  _lastDecodedOne = undefined;
  const meta = sql_query_read_all(conn_id, sql, fragments, params, row_schema);
  if (meta.err_code !== 0) {
    return { err_code: meta.err_code, message: meta.message, found: false, count: 0 };
  }
  const rows = sql_take_decoded_rows();
  if (rows.length === 0) {
    return { err_code: SQL_ERR_CODE.NotFound, message: "Expected 1 row, got 0", found: false, count: 0 };
  }
  if (rows.length > 1) {
    return {
      err_code: SQL_ERR_CODE.MultipleRows,
      message: `Expected 1 row, got ${rows.length}`,
      found: false,
      count: rows.length,
    };
  }
  _lastDecodedOne = rows[0];
  return { err_code: 0, message: "", found: true, count: 1 };
}

export function sql_take_decoded_one() {
  const out = _lastDecodedOne;
  _lastDecodedOne = undefined;
  return out;
}

/**
 * Direct defense-in-depth test helper: executes a raw SQL string under `PRAGMA query_only = ON`
 * (bypassing the JS lexical validator) so tests can independently prove the SQLite C engine
 * itself rejects writes under `PRAGMA query_only = ON` and restores `OFF` in `finally`.
 */
export function _testExecUnderQueryOnlyPragma(conn_id, sql) {
  const conn = getActiveConn(conn_id);
  if (!conn) return { err_code: SQL_ERR_CODE.DriverError, message: "Connection closed" };
  try {
    withReadOnlyGuard(conn, () => {
      conn.driver.execRaw(sql);
    });
    return { err_code: 0, message: "" };
  } catch (e) {
    return classifySqliteError(e);
  }
}

/**
 * Direct helper for opening a connection with an explicit driver kind (`"bun" | "node" | "durable_object"`)
 * in tests so the exact same conformance suite can target native SQLite AND Durable Object `SqlStorage`.
 */
export function _testOpenDriverConnection(driverKind, opts = {}) {
  if (driverKind === "durable_object") {
    const storage = opts.storage ?? createDurableObjectSqlStorage(opts.path ?? ":memory:");
    const drv = createDurableObjectDriver(storage);
    return registerConnection(drv, Boolean(opts.isSim), opts.dbKey ?? "db:do:test");
  }
  const drv = openNativeSqliteDriver(opts.path ?? ":memory:");
  return registerConnection(drv, Boolean(opts.isSim), opts.dbKey ?? `db:${driverKind}:test`);
}
