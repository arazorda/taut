// Synchronous SQLite behind `Std.Sql`: `bun:sqlite`, `node:sqlite` or the `SqlStorage` of a Durable Object. Only
// projects that use `Std.Sql` load it.

const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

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

/** A failure that Taut code receives as `SqlError`; `fields` are extra fields of the raw result. */
class SqlFailure extends Error {
  constructor(kind, message, fields) {
    super(message);
    this.kind = kind;
    this.fields = fields;
  }
}

/**
 * Runs a foreign call. The result is `{ err_code, message }` plus the fields of `empty`, overwritten by what `run`
 * returns. Any error becomes an error code: `kind`, or by default the one its SQLite message implies.
 */
function attempt(empty, run, kind) {
  try {
    return { err_code: 0, message: "", ...empty, ...run() };
  } catch (err) {
    if (err?._tautDefect) throw err;
    const code = SQL_ERR_CODE[err?.kind ?? kind ?? sqliteErrorKind(err)];
    return { ...empty, err_code: code, message: errorText(err), ...err?.fields };
  }
}

const errorText = (err) => String(err?.message ?? err);

function sqliteErrorKind(err) {
  const text = errorText(err);
  if (/readonly|read-only|query_only/i.test(text)) return "ReadOnlyViolation";
  if (/constraint|unique|foreign key|not null/i.test(text)) return "ConstraintViolation";
  return /syntax error|no such table|no such column/i.test(text) ? "SyntaxError" : "DriverError";
}

// ---------------------------------------------------------------------------
// SHA-256 (FIPS 180-4) for migrations: WebCrypto is asynchronous, and a Durable Object has no `node:crypto`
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

const rotr = (x, n) => (x >>> n) | (x << (32 - n));

export function sha256Hex(input) {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const padded = new Uint8Array(((bytes.length + 72) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setBigUint64(padded.length - 8, BigInt(bytes.length) * 8n);

  const hash = Uint32Array.of(
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  );
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i++) {
      const choice = (e & f) ^ (~e & g);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + choice + SHA256_K[i] + w[i]) | 0;
      const t2 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + majority;
      [a, b, c, d, e, f, g, h] = [(t1 + t2) | 0, a, b, c, (d + t1) | 0, e, f, g];
    }
    [a, b, c, d, e, f, g, h].forEach((word, i) => (hash[i] += word));
  }
  return Array.from(hash, (word) => word.toString(16).padStart(8, "0")).join("");
}

// ---------------------------------------------------------------------------
// SQL literal validator. The compiler applies the same rules (`l1_trust.blood`); a JS caller gets here without it.
// ---------------------------------------------------------------------------

const BANNED_READ_KEYWORDS = new Set([
  "insert", "update", "delete", "replace", "create", "drop", "alter", "pragma", "attach", "detach", "vacuum",
  "reindex", "begin", "commit", "rollback", "savepoint", "analyze", "trigger", "view",
]);
const BANNED_FUNCTIONS = new Set(["load_extension", "fts3_tokenizer", "sqlite_offset", "writefile"]);

// Every character belongs to exactly one match. An opening quote that matches as `stray` has no closing one.
const SQL_TOKEN = new RegExp([
  /[ \t\n\v\f\r]+|\/\*[^]*?\*\//,
  /(?<text>'[^']*(?:''[^']*)*')/,
  /(?<quoted>"[^"]*(?:""[^"]*)*"|`[^`]*(?:``[^`]*)*`|\[[^\]]*\])/,
  /(?<param>[:@$][A-Za-z0-9_\u0080-\uffff]*)/,
  /(?<word>[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)/,
  /(?<stray>--|\/\*|\*\/|['"`[\];])/,
  /(?<other>[^])/,
].map((part) => part.source).join("|"), "g");
const CALL_OR_END = /^(?:[ \t\n\v\f\r]|\/\*(?:[^*]|\*(?!\/))*\*\/)*(?:\(|$)/;

const STRAY_MESSAGES = {
  "--": "'--' line comments",
  "/*": "unclosed '/* ... */' block comment",
  "*/": "unmatched '*/' block comment terminator",
  "'": "unclosed single-quoted string literal",
  '"': "unclosed double-quoted identifier",
  "`": "unclosed backtick-quoted identifier",
  "[": "unclosed '[...]' bracket-quoted identifier",
  "]": "unmatched ']' bracket delimiter",
  ";": "unquoted semicolon ';'",
};

function invalidSqlText(sql, op) {
  if (sql.trim() === "") return `${op} requires a non-empty SQL literal`;
  if (sql.includes("${")) return `${op} forbids raw interpolation placeholders '\${...}'; use bound parameters`;
  return sql.includes("\0") ? `${op} forbids NUL bytes in SQL literal` : null;
}

/** Why `sql` may not be used in `Sql.read`, or null. Only a whole query has to start with a reading keyword. */
function readViolation(sql, isWholeQuery) {
  const invalid = invalidSqlText(sql, "Sql.read");
  if (invalid) return invalid;
  const lead = []; // the first four tokens; "" for anything but a word
  let hasRows = false;
  for (const { 0: token, index, groups } of sql.matchAll(SQL_TOKEN)) {
    if (groups.stray) return `Sql.read forbids ${STRAY_MESSAGES[token]}`;
    const word = groups.word?.toLowerCase();
    if (BANNED_READ_KEYWORDS.has(word)) return `Sql.read forbids write/DDL/admin SQL keyword '${word}'`;
    const name = word ?? groups.quoted?.slice(1, -1).toLowerCase();
    if (BANNED_FUNCTIONS.has(name) || (name === "edit" && CALL_OR_END.test(sql.slice(index + token.length)))) {
      return `Sql.read forbids side-effecting SQLite function '${name}'`;
    }
    hasRows ||= word === "select" || word === "values";
    if (lead.length < 4 && Object.values(groups).some(Boolean)) lead.push(word ?? "");
  }
  if (lead.length === 0) return "Sql.read requires at least one SQL token";
  if (!isWholeQuery) return null;

  const reads = (keyword) => keyword === "select" || keyword === "values" || (keyword === "with" && hasRows);
  const [keyword, next, plan, planned] = lead;
  if (reads(keyword)) return null;
  if (keyword === "with") return "Sql.read WITH query must be a read-only WITH ... SELECT/VALUES statement";
  if (keyword !== "explain") return "Sql.read query must start with SELECT, VALUES, EXPLAIN, or read-only WITH ... SELECT";
  return reads(next === "query" && plan === "plan" ? planned : next)
    ? null
    : "Sql.read EXPLAIN query must target SELECT, VALUES, or read-only WITH ... SELECT";
}

export const validateSqlReadFragment = (sql) => readViolation(sql, false);
export const validateSqlReadQuery = (sql) => readViolation(sql, true);

function assertReadable(sql, fragments) {
  let violation = null;
  for (const fragment of fragments) violation ??= readViolation(fragment, false);
  violation ??= readViolation(sql, true);
  if (violation) throw new SqlFailure("ReadOnlyViolation", violation);
}

function assertWritable(sql) {
  let violation = invalidSqlText(sql, "Sql.write");
  for (const [, unclosed] of sql.matchAll(/--[^\n]*|\/\*[^]*?\*\/|'[^']*'|"[^"]*"|`[^`]*`|\[[^\]]*\]|(\/\*|['"`[])/g)) {
    if (!unclosed) continue;
    const isQuote = unclosed !== "/*" && unclosed !== "[";
    violation ??= `Sql.write forbids ${isQuote ? "unclosed quoted literal/identifier" : STRAY_MESSAGES[unclosed]}`;
  }
  if (violation) throw new SqlFailure("SyntaxError", violation);
}

// ---------------------------------------------------------------------------
// `Sql.concat` and bound parameters
// ---------------------------------------------------------------------------

export const sql_concat_sql_parts = (parts) => parts.filter((part) => !part.is_empty).map((part) => part.sql).join(" ");
export const sql_concat_fragments = (parts) => parts.filter((part) => !part.is_empty).flatMap((part) => part.fragments);
export const sql_concat_params = (parts) => parts.filter((part) => !part.is_empty).flatMap((part) => part.params);

const PARAM_TAGS = ["Null", "Int", "Float", "Text", "Bool", "Bytes", "JsonArray"]; // the order of `Std.Sql.SqlParam`

/** The JS value of a `Std.Sql.SqlParam`; a JS host writes `{ tag, value }`, compiled code `{ _tag, _0 }`. */
function paramValue(param) {
  const tag = param.tag ?? PARAM_TAGS[param._tag];
  const value = param._0 ?? param.value;
  switch (tag) {
    case "Null":
      return null;
    case "Int":
    case "Text":
    case "Bool":
      return value;
    case "Float":
      if (!Number.isFinite(value)) throw new SqlFailure("Decode", "SqlParam.Float must be finite");
      return value || 0; // -0 has no SQLite representation
    case "Bytes":
      return value instanceof Uint8Array ? value : Uint8Array.from(value.data);
    case "JsonArray":
      return value.map(paramValue);
    default:
      throw new TypeError(`Unknown SqlParam '${tag}'`);
  }
}

function bindParam(param) {
  const value = paramValue(param);
  if (typeof value === "boolean") return Number(value);
  if (!Array.isArray(value)) return value;
  return JSON.stringify(value, (_key, item) => (item instanceof Uint8Array ? Array.from(item) : item));
}

// ---------------------------------------------------------------------------
// Row decoding through `<Type>.schema`
// ---------------------------------------------------------------------------

/** Converts a driver value to the wire form that schemas read. An integer outside the Int range stays a BigInt. */
function columnValue(value) {
  if (typeof value === "bigint") return value < MIN_SAFE_BIG || value > MAX_SAFE_BIG ? value : Number(value);
  if (value instanceof ArrayBuffer) return { data: Array.from(new Uint8Array(value)) };
  if (ArrayBuffer.isView(value)) return { data: Array.from(value) };
  return value === 0 ? 0 : (value ?? null);
}

// SQLite has no Bool and may store a BigInt as INTEGER. Column types are unknown here, so the decode error says which
// columns expect one.
function adaptToError(message, value, stored) {
  if (message === "Expected Bool" && (value === 0 || value === 1)) return value === 1;
  return message.includes("BigInt") && typeof stored === "bigint" ? String(stored) : value;
}

function decodeRow(stored, schema) {
  if (schema._mode === "config_decode") throw new SqlFailure("Decode", "ConfigSchema cannot be used as a SQL row schema");
  const columns = Object.keys(stored).filter((column) => !FORBIDDEN_KEYS.has(column));
  const row = {};
  for (const column of columns) row[column] = columnValue(stored[column]);

  let result = schema._decode(row);
  if (result.ok) return result.value;
  const [{ path, message }] = result.errors;
  if (columns.length === 1 && path.length === 0 && !message.startsWith("Expected object")) {
    // A scalar schema reads the only column, as in `Sql.one(q, Int.schema)` for `SELECT COUNT(*) FROM t`.
    const [column] = columns;
    result = schema._decode(adaptToError(message, row[column], stored[column]));
  } else {
    const adapted = { ...row };
    for (const { path: [column, ...rest], message: text } of result.errors) {
      if (rest.length === 0 && Object.hasOwn(row, column ?? "")) adapted[column] = adaptToError(text, row[column], stored[column]);
    }
    result = schema._decode(adapted);
  }
  if (result.ok) return result.value;
  throw new SqlFailure("Decode", result.errors.map((err) => describeDecodeError(err, row)).join("; "));
}

function describeDecodeError({ path, kind, message }, row) {
  const column = path.join(".");
  const value = row[column];
  if (typeof value === "bigint") return `Column '${column}' integer ${value} exceeds 53-bit safe Int range`;
  return `${column || "<row>"}: ${kind} — ${message}`;
}

// ---------------------------------------------------------------------------
// Drivers
// ---------------------------------------------------------------------------

function openNativeSqliteDriver(path) {
  const isBun = Boolean(globalThis.Bun);
  const sqlite = globalThis.process?.getBuiltinModule?.(isBun ? "bun:sqlite" : "node:sqlite");
  if (!sqlite) throw new Error("No SQLite on this host: Node 22.5+ or Bun is required, or a Durable Object binding");
  const db = isBun ? new sqlite.Database(path, { safeIntegers: true }) : new sqlite.DatabaseSync(path, { readBigInts: true });
  const prepare = (sql) => (isBun ? db.query(sql) : db.prepare(sql));
  return {
    execRaw: (sql) => void db.exec(sql),
    queryAll: (sql, bindings) => ({ rows: prepare(sql).all(...bindings), rowsWritten: 0 }),
    runWrite: (sql, bindings) => Number(prepare(sql).run(...bindings).changes),
    close: () => db.close(),
  };
}

function createDurableObjectDriver(sqlStorage) {
  return {
    isDurableObject: true,
    execRaw: (sql) => void sqlStorage.exec(sql).toArray(),
    queryAll(sql, bindings) {
      const cursor = sqlStorage.exec(sql, ...bindings);
      const rows = cursor.toArray(); // counts written rows while it runs
      return { rows, rowsWritten: cursor.rowsWritten };
    },
    runWrite(sql, bindings) {
      const cursor = sqlStorage.exec(sql, ...bindings);
      cursor.toArray();
      return cursor.rowsWritten;
    },
    close: () => sqlStorage._close?.(),
  };
}

/** A Durable Object `SqlStorage` over native SQLite, to run Durable Object code in tests. */
export function createDurableObjectSqlStorage(path = ":memory:") {
  const native = openNativeSqliteDriver(path);
  const cursor = (rows, rowsWritten) => ({
    columnNames: Object.keys(rows[0] ?? {}),
    rowsRead: rows.length,
    rowsWritten,
    toArray: () => rows,
    one() {
      if (rows.length !== 1) throw new Error(`Expected exactly 1 row, got ${rows.length}`);
      return rows[0];
    },
    raw: () => rows.map((row) => Object.values(row)).values(),
    [Symbol.iterator]: () => rows.values(),
  });
  return {
    exec(query, ...bindings) {
      const returnsRows = /^\s*(?:SELECT|VALUES|EXPLAIN|WITH|PRAGMA\s+\w+\s*$)|\bRETURNING\b/i.test(query);
      if (returnsRows) return cursor(native.queryAll(query, bindings).rows, 0);
      if (bindings.length > 0 || /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(query)) return cursor([], native.runWrite(query, bindings));
      native.execRaw(query);
      return cursor([], 0);
    },
    _close: () => native.close(),
  };
}

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

let _nextConnId = 1;
let _nextTxId = 1;
const _conns = new Map(); // id -> { id, driver, simKey, txStack }
const _doBindings = new Map(); // name -> SqlStorage

function openConnection(driver, simKey = null) {
  const conn = { id: _nextConnId++, driver, simKey, txStack: [], hasQueryOnly: true };
  _conns.set(conn.id, conn);
  return conn;
}

function getConn(connId) {
  const conn = _conns.get(connId);
  if (!conn) throw new SqlFailure("DriverError", "Database connection is closed");
  return conn;
}

export function registerDurableObjectBinding(name, sqlStorage) {
  _doBindings.set(name, sqlStorage);
}

export function unregisterDurableObjectBinding(name) {
  _doBindings.delete(name);
}

// `Std.Sql` layers take no arguments, so the configuration waits here for the layer that opens the connection.
let _filePath = "";
let _doBinding = "default";
let _simDbKey = "db:sim";

export function sql_configure_file_path(path) {
  _filePath = path;
}

export function sql_configure_do_binding(bindingName) {
  _doBinding = bindingName;
}

export function sql_configure_sim_key(dbKey) {
  _simDbKey = dbKey;
}

const openResult = (openDriver, simKey) => attempt({ conn_id: 0 }, () => ({ conn_id: openConnection(openDriver(), simKey).id }), "DriverError");

export const sql_open_memory = () => openResult(() => openNativeSqliteDriver(":memory:"));
export const sql_open_sim_pending = () => openResult(() => openNativeSqliteDriver(":memory:"), _simDbKey);

export const sql_open_file_pending = () => openResult(() => {
  if (_filePath.trim() === "") throw new Error("No SQLite file path configured (use Sql.with_file or Sql.configure_file_path)");
  return openNativeSqliteDriver(_filePath);
});

export const sql_open_do_pending = () => openResult(() => {
  const storage = _doBindings.get(_doBinding);
  if (!storage) throw new Error(`Durable Object SqlStorage binding '${_doBinding}' is not registered`);
  return createDurableObjectDriver(storage);
});

export function sql_close_conn(connId) {
  const conn = _conns.get(connId);
  if (!conn) return;
  if (conn.txStack.length > 0) rollbackTx(conn, conn.txStack[0].id);
  _conns.delete(connId);
  conn.driver.close();
}

// ---- Simulation record and fault injection ----

const _simSqlSteps = [];
let _faultInjector = null;
let _statementCount = 0;

export const getSimSqlSteps = () => _simSqlSteps.slice();

export function resetSimSqlSteps() {
  _simSqlSteps.length = 0;
}

/**
 * `fn({ index, kind, sql, txDepth })` runs before every statement. It returns null to go on, `{ fail, message }` for an
 * `SqlError` of that name, or `{ defect }` for an unexpected exception.
 */
export function setSqlFaultInjector(fn) {
  _faultInjector = fn;
  _statementCount = 0;
}

function injectFault(conn, kind, sql) {
  if (!_faultInjector) return;
  const index = _statementCount++;
  const fault = _faultInjector({ index, kind, sql, txDepth: conn.txStack.length });
  if (fault?.defect !== undefined) throw Object.assign(new Error(fault.defect), { _tautDefect: true, tag: "InjectedSqlDefect" });
  if (fault?.fail !== undefined) throw new SqlFailure(fault.fail, fault.message ?? `Injected ${fault.fail} at stmt #${index}`);
}

function recordSimStep(conn, kind, op, sql) {
  if (conn.simKey !== null) _simSqlSteps.push({ op, key: conn.simKey, kind, sql, txDepth: conn.txStack.length });
}

// ---------------------------------------------------------------------------
// Transactions, savepoints and `after_commit`
// ---------------------------------------------------------------------------

const _afterCommitDefects = [];
let _afterCommitDefectLogger = null;

export const getAfterCommitDefects = () => _afterCommitDefects.slice();

export function resetAfterCommitDefects() {
  _afterCommitDefects.length = 0;
}

/** Replaces `console.error` as the place where `after_commit` defects go. */
export function setAfterCommitDefectLogger(fn) {
  _afterCommitDefectLogger = fn;
}

function execTxStep(conn, op, sql) {
  recordSimStep(conn, "write", op, sql);
  conn.driver.execRaw(sql);
}

function beginTx(conn) {
  injectFault(conn, "write", "BEGIN");
  const id = _nextTxId++;
  const savepoint = conn.txStack.length > 0 ? `sp_${id}` : null;
  if (savepoint) execTxStep(conn, "tx_savepoint", `SAVEPOINT ${savepoint}`);
  else execTxStep(conn, "tx_begin", "BEGIN IMMEDIATE");
  conn.txStack.push({ id, savepoint, afterCommit: [] });
  return id;
}

function commitTx(conn, txId, commitCtx) {
  const { txStack } = conn;
  const frame = txStack.at(-1);
  if (!txStack.some((open) => open.id === txId)) throw new Error("Cannot commit inactive or unknown transaction");
  if (frame.id !== txId) throw new Error("Out-of-order transaction commit");
  const [op, sql] = frame.savepoint ? ["tx_release", `RELEASE SAVEPOINT ${frame.savepoint}`] : ["tx_commit", "COMMIT"];
  injectFault(conn, "write", sql);
  execTxStep(conn, op, sql);
  txStack.pop();
  // Callbacks of a savepoint wait for the outermost COMMIT.
  if (txStack.length > 0) txStack.at(-1).afterCommit.push(...frame.afterCommit);
  else for (const { cb, ctx } of frame.afterCommit) runAfterCommit(cb, ctx ?? commitCtx);
}

// The transaction is already committed, so a defect is reported and the remaining callbacks still run.
function runAfterCommit(cb, ctx) {
  try {
    cb(ctx);
  } catch (defect) {
    _afterCommitDefects.push(defect);
    if (_afterCommitDefectLogger) _afterCommitDefectLogger(defect);
    else console.error("[Std.Sql.after_commit] Unexpected defect after commit:", defect);
  }
}

/** Rolls back `txId` with everything nested in it. A transaction that has already ended is left alone. */
function rollbackTx(conn, txId) {
  const at = conn.txStack.findIndex((frame) => frame.id === txId);
  if (at < 0) return;
  const [{ savepoint }] = conn.txStack.splice(at);
  try {
    if (savepoint) {
      execTxStep(conn, "tx_rollback_sp", `ROLLBACK TO SAVEPOINT ${savepoint}`);
      conn.driver.execRaw(`RELEASE SAVEPOINT ${savepoint}`);
    } else {
      execTxStep(conn, "tx_rollback", "ROLLBACK");
    }
  } catch {} // SQLite has already rolled back after some errors, such as a full disk
}

export function sql_rollback_tx_if_open_direct(connId, txId) {
  const conn = _conns.get(connId);
  if (conn) rollbackTx(conn, txId);
}

// `Std.Sql.transaction` pushes the begun transaction, and the guard layer it then opens takes it.
const _pendingTxs = [];

export function sql_push_pending_tx(conn_id, tx_id) {
  _pendingTxs.push({ conn_id, tx_id });
}

export function sql_take_pending_tx() {
  return _pendingTxs.pop() ?? { conn_id: 0, tx_id: 0 };
}

// `raw_capture_ctx` receives the fiber context, which the foreign call right after it cannot.
let _capturedCtx = null;

export function sql_register_after_commit(connId, txId, cb) {
  const ctx = _capturedCtx?.txId === txId ? _capturedCtx.ctx : null;
  _capturedCtx = null;
  const conn = _conns.get(connId);
  if (!conn) return;
  const frame = conn.txStack.find((open) => open.id === txId);
  if (!frame) throw new Error("Std.Sql.after_commit called with an inactive or escaped transaction handle");
  frame.afterCommit.push({ cb, ctx });
}

// ---------------------------------------------------------------------------
// Migrations: applied in order, each in a transaction, and refused when an applied one changed or disappeared
// ---------------------------------------------------------------------------

function checkMigrations(migrations) {
  let previous = 0;
  for (const { version, name, sql } of migrations) {
    const fail = (message, detail_int = 0) => {
      throw new SqlFailure("MigrationError", message, { detail_int });
    };
    if (version < 1) fail(`Migration version must be >= 1, got ${version}`);
    if (version <= previous) fail(`Migrations must be strictly ordered by ascending version (saw ${version} after ${previous})`);
    if (name.trim() === "") fail(`Migration v${version} requires a non-empty name`, version);
    if (sql.trim() === "") fail(`Migration v${version} ('${name}') requires non-empty SQL`, version);
    previous = version;
  }
}

function checkApplied(applied, spec) {
  const version = Number(applied.version);
  const fail = (kind, message) => {
    throw new SqlFailure(kind, `${message}`, { detail_int: version });
  };
  if (!spec) fail("MigrationMissing", `Applied migration v${version} ('${applied.name}') is missing from startup migration list`);
  const hash = sha256Hex(spec.sql);
  if (hash !== applied.sha256) {
    fail("MigrationTampered", `Migration v${version} ('${applied.name}') SQL tampered: recorded sha256=${applied.sha256}, current sha256=${hash}`);
  }
  if (spec.name !== applied.name) {
    fail("MigrationTampered", `Migration v${version} name tampered: recorded '${applied.name}', current '${spec.name}'`);
  }
}

function migrate(conn, migrations) {
  checkMigrations(migrations);
  recordSimStep(conn, "write", "migrate_init", "CREATE TABLE IF NOT EXISTS _taut_migrations ...");
  conn.driver.execRaw(
    "CREATE TABLE IF NOT EXISTS _taut_migrations (version INTEGER PRIMARY KEY NOT NULL, name TEXT NOT NULL, sha256 TEXT NOT NULL, applied_at_ms INTEGER NOT NULL)",
  );
  const { rows } = conn.driver.queryAll("SELECT version, name, sha256 FROM _taut_migrations ORDER BY version ASC", []);
  const applied = new Set(rows.map((row) => Number(row.version)));
  for (const row of rows) checkApplied(row, migrations.find(({ version }) => version === Number(row.version)));

  for (const { version, name, sql } of migrations) {
    if (applied.has(version)) continue;
    let txId;
    try {
      txId = beginTx(conn);
      recordSimStep(conn, "write", "migrate_apply", sql);
      conn.driver.execRaw(sql);
      const insert = "INSERT INTO _taut_migrations (version, name, sha256, applied_at_ms) VALUES (?, ?, ?, ?)";
      conn.driver.runWrite(insert, [version, name, sha256Hex(sql), Date.now()]);
      commitTx(conn, txId, null);
    } catch (err) {
      rollbackTx(conn, txId);
      if (err?._tautDefect) throw err;
      throw new SqlFailure("MigrationError", `Migration v${version} ('${name}') failed: ${errorText(err)}`, { detail_int: version });
    }
  }
}

// ---------------------------------------------------------------------------
// The `Db` capability and queries
// ---------------------------------------------------------------------------

export function sql_make_db_cap(conn_id) {
  return Object.freeze({
    raw_conn_id: () => conn_id,
    raw_write_conn_id: () => conn_id,
    raw_capture_ctx(ctx, _tok, txId) {
      _capturedCtx = { txId, ctx };
    },
    raw_begin_tx: () => attempt({ tx_id: 0, conn_id }, () => ({ tx_id: beginTx(getConn(conn_id)) }), "TransactionError"),
    raw_commit_tx: (ctx, _tok, txId) => attempt({ detail_int: 0 }, () => commitTx(getConn(conn_id), txId, ctx), "TransactionError"),
    raw_rollback_tx_if_open: (_tok, txId) => sql_rollback_tx_if_open_direct(conn_id, txId),
    raw_execute: (_tok, sql, params) => attempt({ changes: 0 }, () => {
      const conn = getConn(conn_id);
      assertWritable(sql);
      injectFault(conn, "write", sql);
      const bindings = params.map(bindParam);
      recordSimStep(conn, "write", "execute", sql);
      return { changes: conn.driver.runWrite(sql, bindings) };
    }),
    raw_migrate: (_tok, migrations) => attempt({ detail_int: 0 }, () => migrate(getConn(conn_id), migrations), "MigrationError"),
  });
}

/** SQLite itself also refuses writes while `run` executes, in case the literal validator missed one. */
function withQueryOnly(conn, run) {
  if (!conn.hasQueryOnly) return run();
  try {
    conn.driver.execRaw("PRAGMA query_only = ON");
  } catch (err) {
    // Durable Objects may forbid the pragma; there `rowsWritten` reveals a write instead.
    if (!conn.driver.isDurableObject) throw err;
    conn.hasQueryOnly = false;
    return run();
  }
  try {
    return run();
  } finally {
    conn.driver.execRaw("PRAGMA query_only = OFF");
  }
}

// A foreign function cannot return generic rows next to an error, so `Std.Sql` takes them with a second call.
let _decodedRows = [];

function decodeRows(rows, schema) {
  return rows.map((row, i) => {
    try {
      return decodeRow(row, schema);
    } catch (err) {
      if (err instanceof SqlFailure) err.message = `Row ${i}: ${err.message}`;
      throw err;
    }
  });
}

function readRows(connId, sql, fragments, params, schema) {
  const conn = getConn(connId);
  assertReadable(sql, fragments);
  injectFault(conn, "read", sql);
  const bindings = params.map(bindParam);
  recordSimStep(conn, "read", "query_read", sql);
  const { rows, rowsWritten } = withQueryOnly(conn, () => conn.driver.queryAll(sql, bindings));
  if (rowsWritten > 0) throw new SqlFailure("ReadOnlyViolation", `Read-only query unexpectedly wrote ${rowsWritten} row(s)`);
  return decodeRows(rows, schema);
}

function takeDecoded(rows) {
  _decodedRows = rows;
  return { count: rows.length };
}

export function sql_query_read_all(connId, sql, fragments, params, schema) {
  return attempt({ count: 0 }, () => takeDecoded(readRows(connId, sql, fragments, params, schema)));
}

export function sql_query_write_all(connId, sql, params, schema) {
  return attempt({ count: 0 }, () => {
    const conn = getConn(connId);
    assertWritable(sql);
    injectFault(conn, "write", sql);
    const bindings = params.map(bindParam);
    recordSimStep(conn, "write", "query_write", sql);
    return takeDecoded(decodeRows(conn.driver.queryAll(sql, bindings).rows, schema));
  });
}

function readSingle(expected, args) {
  return attempt({ found: false, count: 0 }, () => {
    const rows = readRows(...args);
    if (rows.length > 1) throw new SqlFailure("MultipleRows", `Expected ${expected}, got ${rows.length}`, { count: rows.length });
    return { found: rows.length === 1, ...takeDecoded(rows) };
  });
}

export const sql_query_read_maybe_one = (...args) => readSingle("at most 1 row", args);

export function sql_query_read_one(...args) {
  const result = readSingle("1 row", args);
  if (result.err_code !== 0 || result.found) return result;
  return { ...result, err_code: SQL_ERR_CODE.NotFound, message: "Expected 1 row, got 0" };
}

export function sql_take_decoded_rows() {
  const rows = _decodedRows;
  _decodedRows = [];
  return rows;
}

export const sql_take_decoded_one = () => sql_take_decoded_rows()[0];

// ---------------------------------------------------------------------------
// Test access
// ---------------------------------------------------------------------------

/** Runs SQL past the literal validator, to prove that `PRAGMA query_only` alone stops a write. */
export function _testExecUnderQueryOnlyPragma(connId, sql) {
  return attempt({}, () => withQueryOnly(getConn(connId), () => getConn(connId).driver.execRaw(sql)));
}

/** Opens a native or a Durable Object connection, so one conformance suite covers both drivers. */
export function _testOpenDriverConnection(kind) {
  const isDurableObject = kind === "durable_object";
  return openConnection(isDurableObject ? createDurableObjectDriver(createDurableObjectSqlStorage()) : openNativeSqliteDriver(":memory:"));
}
