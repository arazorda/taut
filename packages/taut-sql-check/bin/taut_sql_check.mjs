#!/usr/bin/env node
/**
 * Taut Tier-2 Package — Honest External SQLite DDL & Query Verifier (`taut-sql-check`)
 *
 * Zero npm dependencies; 0 B `libsqlite3` in `tautc`!
 * Runs identically on BOTH Bun (`bun:sqlite`) and Node 22+ (`node:sqlite`).
 *
 * Consumes a query manifest JSON:
 *   {
 *     "migrations": [{ "version": 1, "name": "...", "sql": "..." }],
 *     "queries": [{
 *       "id": "...",
 *       "mode": "read" | "write",
 *       "sql": "SELECT ...",
 *       "params": ["Int", "Text"],
 *       "when_branches": [{ "name": "...", "sql": "AND ...", "params": ["Text"] }],
 *       "row_schema": {
 *         "col": { "type": "Int" | "Text" | "Float64" | "Bool" | "Bytes" | "BigInt", "nullable": false }
 *       }
 *     }]
 *   }
 *
 * Verifies against a fresh `:memory:` SQLite database:
 *   1. Migration application & strictly increasing version ordering.
 *   2. Real SQLite `PREPARE` on EVERY enumerated `Sql.when` branch variant.
 *   3. Exact `?` parameter counts (SQL lexer + prepared statement metadata).
 *   4. Column names & declared affinities against `row_schema` + `PRAGMA table_info`.
 *   5. Honest reporting of dynamic-type expressions, nullable columns, and
 *      outer-join (`LEFT`/`RIGHT`/`FULL JOIN`) nullability uncertainty:
 *        status: "Verified" | "PartialNullability" | "Error"
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const _req = createRequire(import.meta.url);

function openMemorySqlite() {
  if (typeof globalThis.Bun !== "undefined") {
    const { Database } = _req("bun:sqlite");
    const db = new Database(":memory:");
    return {
      engine: `bun:sqlite (${globalThis.Bun.version})`,
      exec: (s) => db.exec(s),
      all: (s) => db.prepare(s).all(),
      prepareInspect: (s) => {
        const stmt = db.prepare(s);
        const names = Array.isArray(stmt.columnNames) ? stmt.columnNames : [];
        const decls = Array.isArray(stmt.declaredTypes) ? stmt.declaredTypes : [];
        const columns = names.map((name, idx) => ({
          name,
          table: null,
          column: null,
          type: decls[idx] ?? null,
        }));
        const paramsCount = typeof stmt.paramsCount === "number" ? stmt.paramsCount : null;
        return { columns, paramsCount };
      },
      close: () => db.close(),
    };
  }
  const { DatabaseSync } = _req("node:sqlite");
  const db = new DatabaseSync(":memory:");
  return {
    engine: `node:sqlite (${process.version})`,
    exec: (s) => db.exec(s),
    all: (s) => db.prepare(s).all(),
    prepareInspect: (s) => {
      const stmt = db.prepare(s);
      const rawCols = typeof stmt.columns === "function" ? stmt.columns() : [];
      const columns = rawCols.map((c) => ({
        name: c.name,
        table: c.table ?? null,
        column: c.column ?? null,
        type: c.type ?? null,
      }));
      return { columns, paramsCount: null };
    },
    close: () => db.close(),
  };
}

// ---------------------------------------------------------------------------
// SQL Lexical Helpers (Placeholders, Outer-Join & Table/Alias Extraction)
// ---------------------------------------------------------------------------

export function countSqlPlaceholders(sql) {
  const n = sql.length;
  let count = 0;
  let i = 0;
  while (i < n) {
    const c = sql.charCodeAt(i);
    // Line comment `--`
    if (c === 45 && i + 1 < n && sql.charCodeAt(i + 1) === 45) {
      while (i < n && sql.charCodeAt(i) !== 10) i++;
      continue;
    }
    // Block comment `/* ... */`
    if (c === 47 && i + 1 < n && sql.charCodeAt(i + 1) === 42) {
      i += 2;
      while (i + 1 < n && !(sql.charCodeAt(i) === 42 && sql.charCodeAt(i + 1) === 47)) i++;
      i = Math.min(n, i + 2);
      continue;
    }
    // Single, double, backtick quotes
    if (c === 39 || c === 34 || c === 96) {
      const q = c;
      i++;
      while (i < n) {
        if (sql.charCodeAt(i) === q) {
          if (i + 1 < n && sql.charCodeAt(i + 1) === q) { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    // Bracket identifier `[...]`
    if (c === 91) {
      i++;
      while (i < n && sql.charCodeAt(i) !== 93) i++;
      i++;
      continue;
    }
    if (c === 63) count++;
    i++;
  }
  return count;
}

function stripSqlStringsAndComments(sql) {
  const n = sql.length;
  let out = "";
  let i = 0;
  while (i < n) {
    const c = sql.charCodeAt(i);
    if (c === 45 && i + 1 < n && sql.charCodeAt(i + 1) === 45) {
      while (i < n && sql.charCodeAt(i) !== 10) i++;
      out += " ";
      continue;
    }
    if (c === 47 && i + 1 < n && sql.charCodeAt(i + 1) === 42) {
      i += 2;
      while (i + 1 < n && !(sql.charCodeAt(i) === 42 && sql.charCodeAt(i + 1) === 47)) i++;
      i = Math.min(n, i + 2);
      out += " ";
      continue;
    }
    if (c === 39) {
      i++;
      while (i < n) {
        if (sql.charCodeAt(i) === 39) {
          if (i + 1 < n && sql.charCodeAt(i + 1) === 39) { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      out += " '' ";
      continue;
    }
    out += sql[i++];
  }
  return out;
}

function extractSelectProjections(cleanSql) {
  // Locate the main top-level SELECT ... FROM clause (skipping leading WITH CTEs)
  const n = cleanSql.length;
  let depth = 0;
  let i = 0;
  let selectStart = -1;
  let fromStart = -1;
  const wordAt = (pos) => {
    let j = pos;
    while (j < n && /[A-Za-z0-9_]/.test(cleanSql[j])) j++;
    return { word: cleanSql.slice(pos, j).toLowerCase(), end: j };
  };
  while (i < n) {
    const ch = cleanSql[i];
    if (ch === "(") { depth++; i++; continue; }
    if (ch === ")") { depth = Math.max(0, depth - 1); i++; continue; }
    if (depth === 0 && /[A-Za-z_]/.test(ch)) {
      const { word, end } = wordAt(i);
      if (word === "select" && selectStart < 0) {
        selectStart = end;
      } else if (word === "from" && selectStart >= 0) {
        fromStart = i;
        break;
      } else if ((word === "union" || word === "intersect" || word === "except") && selectStart >= 0) {
        fromStart = i;
        break;
      }
      i = end;
      continue;
    }
    i++;
  }
  if (selectStart < 0) return null;
  let listStr = cleanSql.slice(selectStart, fromStart >= 0 ? fromStart : n).trim();
  listStr = listStr.replace(/^(?:distinct|all)\b\s*/i, "");
  // Split on top-level commas
  const items = [];
  let cur = "";
  depth = 0;
  for (let k = 0; k < listStr.length; k++) {
    const ch = listStr[k];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      items.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim().length > 0) items.push(cur.trim());
  return items.map((item) => {
    if (item === "*") return { kind: "star", qualifier: null };
    const qStar = item.match(/^["`[]?([A-Za-z_][A-Za-z0-9_]*)["`\]]?\.\*$/);
    if (qStar) return { kind: "star", qualifier: qStar[1].toLowerCase() };
    // Simple column reference with optional table/alias qualifier and optional alias:
    //   col | tbl.col | col AS alias | tbl.col AS alias | col alias | tbl.col alias
    const simple = item.match(
      /^(?:["`[]?([A-Za-z_][A-Za-z0-9_]*)["`\]]?\.)?["`[]?([A-Za-z_][A-Za-z0-9_]*)["`\]]?(?:\s+(?:as\s+)?["`[]?([A-Za-z_][A-Za-z0-9_]*)["`\]]?)?$/i,
    );
    if (simple) {
      return {
        kind: "col",
        qualifier: simple[1] ? simple[1].toLowerCase() : null,
        column: simple[2].toLowerCase(),
        alias: simple[3] ? simple[3].toLowerCase() : simple[2].toLowerCase(),
      };
    }
    return { kind: "expr" };
  });
}

function detectQueryJoinsAndTables(sql) {
  const clean = stripSqlStringsAndComments(sql);
  const outerJoinTables = new Set();
  const referencedTables = new Set();
  const aliasToTable = new Map();
  const seenTablesAndAliases = [];

  // Detect any subquery outer joins (e.g. `LEFT JOIN (SELECT ...) sub`)
  const hasLeftJoin = /\bleft\s+(?:outer\s+)?join\b/i.test(clean);
  const hasRightJoin = /\bright\s+(?:outer\s+)?join\b/i.test(clean);
  const hasFullJoin = /\bfull\s+(?:outer\s+)?join\b/i.test(clean);
  const hasSubqueryOuterJoin = /\b(?:left|right|full)\s+(?:outer\s+)?join\s*\(/i.test(clean);
  const hasUnion = /\b(?:union|intersect|except)\b/i.test(clean);

  // Match FROM/JOIN <table_name> [AS] [alias] (also track `JOIN (` subqueries)
  const re = /\b(from|(?:left|right|full)\s+(?:outer\s+)?join|(?:inner\s+|cross\s+|natural\s+)?join)\s+(?:(\()|["`[]?([A-Za-z_][A-Za-z0-9_]*)["`\]]?(?:\s+(?:as\s+)?["`[]?([A-Za-z_][A-Za-z0-9_]*)["`\]]?)?)/gi;
  const kwSkip = new Set(["on", "where", "group", "order", "limit", "join", "left", "right", "full", "inner", "outer", "cross", "union", "set", "values"]);
  let m;
  let hasAnyOuterJoin = hasLeftJoin || hasRightJoin || hasFullJoin;
  while ((m = re.exec(clean)) !== null) {
    const clause = m[1].toLowerCase().replace(/\s+/g, " ");
    const isSubq = Boolean(m[2]);
    const tbl = m[3] ? m[3].toLowerCase() : null;
    const rawAlias = m[4] ? m[4].toLowerCase() : null;
    const alias = rawAlias && !kwSkip.has(rawAlias) ? rawAlias : null;

    if (clause.startsWith("right ") || clause.startsWith("full ")) {
      hasAnyOuterJoin = true;
      // Left-hand side tables seen so far can become NULL!
      for (const prev of seenTablesAndAliases) outerJoinTables.add(prev);
    }
    if (!isSubq && tbl) {
      referencedTables.add(tbl);
      seenTablesAndAliases.push(tbl);
      if (alias) {
        aliasToTable.set(alias, tbl);
        seenTablesAndAliases.push(alias);
      }
      if (clause.startsWith("left ") || clause.startsWith("full ")) {
        hasAnyOuterJoin = true;
        outerJoinTables.add(tbl);
        if (alias) outerJoinTables.add(alias);
      }
    } else if (isSubq && (clause.startsWith("left ") || clause.startsWith("right ") || clause.startsWith("full "))) {
      hasAnyOuterJoin = true;
      // Scan the parenthesized subquery body and mark every table referenced inside
      // as outer-joined (so flattened node:sqlite origin attribution `table="orders"`
      // is still caught as nullable!).
      let depth = 1;
      let pos = re.lastIndex;
      while (pos < clean.length && depth > 0) {
        if (clean[pos] === "(") depth++;
        else if (clean[pos] === ")") depth--;
        pos++;
      }
      const subBody = clean.slice(re.lastIndex, Math.max(re.lastIndex, pos - 1));
      const subTblRe = /\b(?:from|join)\s+["`[]?([A-Za-z_][A-Za-z0-9_]*)["`\]]?/gi;
      let sm;
      while ((sm = subTblRe.exec(subBody)) !== null) {
        outerJoinTables.add(sm[1].toLowerCase());
      }
      const afterSub = clean.slice(pos).match(/^\s*(?:as\s+)?["`[]?([A-Za-z_][A-Za-z0-9_]*)["`\]]?/i);
      if (afterSub && !kwSkip.has(afterSub[1].toLowerCase())) {
        outerJoinTables.add(afterSub[1].toLowerCase());
      }
    }
  }
  if (hasFullJoin) {
    for (const prev of seenTablesAndAliases) outerJoinTables.add(prev);
  }
  const projections = extractSelectProjections(clean);
  return {
    hasAnyOuterJoin,
    hasRightJoin,
    hasFullJoin,
    hasSubqueryOuterJoin,
    hasUnion,
    outerJoinTables,
    referencedTables,
    aliasToTable,
    projections,
  };
}

function normalizeAffinity(declaredType) {
  if (!declaredType || typeof declaredType !== "string" || declaredType.trim() === "") {
    return "DYNAMIC";
  }
  const up = declaredType.toUpperCase();
  if (up.includes("BOOL")) return "BOOL";
  if (up.includes("INT")) return "INTEGER";
  if (up.includes("CHAR") || up.includes("CLOB") || up.includes("TEXT")) return "TEXT";
  if (up.includes("BLOB") || up.includes("BYTEA") || up.includes("BINARY")) return "BLOB";
  if (up.includes("REAL") || up.includes("FLOA") || up.includes("DOUB")) return "REAL";
  if (up.includes("NUM") || up.includes("DEC")) return "NUMERIC";
  return "DYNAMIC";
}

export function checkAffinityCompatible(schemaType, declaredType) {
  const aff = normalizeAffinity(declaredType);
  if (aff === "DYNAMIC") {
    return { compatible: true, isDynamic: true };
  }
  switch (schemaType) {
    case "Int":
    case "Int32":
    case "BigInt":
      return { compatible: aff === "INTEGER" || aff === "NUMERIC", isDynamic: false };
    case "Float64":
      return { compatible: aff === "REAL" || aff === "INTEGER" || aff === "NUMERIC", isDynamic: false };
    case "Decimal":
      return { compatible: aff === "NUMERIC" || aff === "TEXT" || aff === "INTEGER" || aff === "REAL", isDynamic: false };
    case "Text":
      return { compatible: aff === "TEXT", isDynamic: false };
    case "Bool":
      return { compatible: aff === "BOOL" || aff === "INTEGER", isDynamic: false };
    case "Bytes":
      return { compatible: aff === "BLOB", isDynamic: false };
    default:
      return { compatible: true, isDynamic: true };
  }
}

function combineStatus(a, b) {
  if (a === "Error" || b === "Error") return "Error";
  if (a === "PartialNullability" || b === "PartialNullability") return "PartialNullability";
  return "Verified";
}

/**
 * Enumerates `Sql.when` branch variants (`2^k`, capped at `maxVariants`), OR
 * consumes pre-enumerated `query.variants` emitted by `tautc check --emit-sql-manifest`.
 */
export function enumerateWhenVariants(query, maxVariants = 64) {
  // 1. Pre-enumerated `variants: [{ sql, param_count, branch_bits }]` from `tautc check --emit-sql-manifest`
  if (Array.isArray(query?.variants) && query.variants.length > 0) {
    const truncated = Boolean(query.truncated) || query.variants.length > maxVariants;
    const slice = query.variants.slice(0, maxVariants);
    const fallbackParamCount = Number.isSafeInteger(query.param_count)
      ? query.param_count
      : (Array.isArray(query.params) ? query.params.length : 0);
    const variants = slice.map((v, idx) => {
      const branchBits = typeof v?.branch_bits === "string" ? v.branch_bits : "";
      const mask = Number.isSafeInteger(v?.mask)
        ? v.mask
        : (branchBits.length > 0 && /^[01]+$/.test(branchBits) ? parseInt(branchBits, 2) : idx);
      const activeNames = Array.isArray(v?.active_branches)
        ? v.active_branches
        : (branchBits.length > 0
            ? [...branchBits].map((ch, bi) => (ch === "1" ? `when_${bi}` : null)).filter(Boolean)
            : []);
      const expectedParamCount = Number.isSafeInteger(v?.param_count)
        ? v.param_count
        : (Array.isArray(v?.params) ? v.params.length : fallbackParamCount);
      return {
        mask,
        branch_bits: branchBits,
        active_branches: activeNames,
        sql: String(v?.sql ?? "").trim(),
        params: Array.isArray(v?.params) ? v.params : [],
        expected_param_count: expectedParamCount,
      };
    });
    return { variants, truncated, totalPossible: query.variants.length };
  }

  // 2. Declarative `when_branches: [{ name, sql, params | param_count }]`
  const branches = Array.isArray(query?.when_branches) ? query.when_branches : [];
  const k = branches.length;
  const fullCount = k <= 20 ? 1 << k : maxVariants + 1;
  const truncated = fullCount > maxVariants;
  const count = truncated ? maxVariants : fullCount;
  const baseSql = String(query?.sql ?? "").trim();
  const baseParams = Array.isArray(query?.params) ? query.params : [];
  const baseParamCount = Array.isArray(query?.params)
    ? query.params.length
    : (Number.isSafeInteger(query?.param_count) ? query.param_count : 0);
  const variants = [];

  for (let mask = 0; mask < count; mask++) {
    const parts = [];
    if (baseSql.length > 0) parts.push(baseSql);
    const activeNames = [];
    const params = baseParams.slice();
    let expectedParamCount = baseParamCount;
    for (let b = 0; b < k; b++) {
      if ((mask & (1 << b)) !== 0) {
        const br = branches[b];
        const bsql = String(br?.sql ?? "").trim();
        if (bsql.length > 0) parts.push(bsql);
        activeNames.push(String(br?.name ?? `branch_${b}`));
        if (Array.isArray(br?.params)) {
          for (const p of br.params) params.push(p);
          expectedParamCount += br.params.length;
        } else if (Number.isSafeInteger(br?.param_count)) {
          expectedParamCount += br.param_count;
        }
      }
    }
    variants.push({
      mask,
      active_branches: activeNames,
      sql: parts.join(" "),
      params,
      expected_param_count: expectedParamCount,
    });
  }
  return { variants, truncated, totalPossible: fullCount };
}

function normalizeRowSchemaColumns(q) {
  if (Array.isArray(q?.row_columns) && q.row_columns.length > 0) {
    const cols = q.row_columns
      .map((c) => ({
        name: String(c?.name ?? ""),
        type: String(c?.type ?? "Any"),
        nullable: Boolean(c?.nullable),
      }))
      .filter((c) => c.name.length > 0);
    return cols.length > 0 ? cols : null;
  }
  if (q?.row_schema && typeof q.row_schema === "object" && !Array.isArray(q.row_schema)) {
    if (Array.isArray(q.row_schema.columns)) {
      const cols = q.row_schema.columns
        .map((c) => ({
          name: String(c?.name ?? ""),
          type: String(c?.type ?? "Any"),
          nullable: Boolean(c?.nullable),
        }))
        .filter((c) => c.name.length > 0);
      return cols.length > 0 ? cols : null;
    }
    const cols = [];
    for (const [fieldName, specRaw] of Object.entries(q.row_schema)) {
      const spec = typeof specRaw === "string" ? { type: specRaw, nullable: false } : specRaw;
      cols.push({
        name: fieldName,
        type: String(spec?.type ?? "Any"),
        nullable: Boolean(spec?.nullable),
      });
    }
    return cols.length > 0 ? cols : null;
  }
  return null;
}

function deriveQueryId(q) {
  if (q?.id != null && String(q.id).length > 0) return String(q.id);
  const mod = q?.module != null ? String(q.module) : "";
  const fn = q?.fn != null ? String(q.fn) : "";
  if (mod && fn) return `${mod}.${fn}`;
  if (fn) return fn;
  if (mod) return mod;
  return "anonymous_query";
}

function introspectTables(db) {
  const tableRows = db.all(
    "SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'",
  );
  const tables = new Map();
  for (const r of tableRows) {
    const tname = String(r.name);
    const tblSql = String(r.sql ?? "");
    const withoutRowid = /\bwithout\s+rowid\b/i.test(tblSql);
    const safeIdent = tname.replace(/"/g, '""');
    const info = db.all(`PRAGMA table_info("${safeIdent}")`);
    let pkCount = 0;
    for (const c of info) {
      if (Number(c.pk) > 0) pkCount++;
    }
    const cols = new Map();
    for (const c of info) {
      const colType = c.type ? String(c.type) : "";
      // In SQLite, ONLY a single-column `INTEGER PRIMARY KEY` on a rowid table is
      // implicitly NOT NULL. `TEXT PRIMARY KEY` (or composite PK) allows NULL
      // unless `NOT NULL` is explicitly specified!
      const isRowidIntPk =
        !withoutRowid &&
        pkCount === 1 &&
        Number(c.pk) === 1 &&
        colType.trim().toUpperCase() === "INTEGER";
      cols.set(String(c.name).toLowerCase(), {
        name: String(c.name),
        type: colType,
        notNull: Number(c.notnull) === 1 || isRowidIntPk,
        pk: Number(c.pk) > 0,
      });
    }
    tables.set(tname.toLowerCase(), cols);
  }
  return tables;
}

function resolveColumnMeta(colEntry, colIdx, tables, queryMeta) {
  // Default conservatively to PartialNullability when UNION/subquery outer join obscures origin
  if (queryMeta.hasUnion) {
    return {
      foundTableMeta: false,
      tableName: null,
      notNull: false,
      declaredType: colEntry.type || null,
    };
  }
  // 1. Direct table/column attribution from node:sqlite `stmt.columns()`
  if (colEntry.table && colEntry.column) {
    const tblLow = colEntry.table.toLowerCase();
    const colLow = colEntry.column.toLowerCase();
    const t = tables.get(tblLow);
    if (t) {
      const c = t.get(colLow);
      if (c) {
        return {
          foundTableMeta: true,
          tableName: tblLow,
          notNull: c.notNull,
          declaredType: colEntry.type || c.type || null,
        };
      }
    }
  }
  // 2. Honest projection-aware attribution for bun:sqlite (where `.table`/`.column` are null).
  //    Never blindly match an alias name like `b AS a` against column `a`!
  if (queryMeta.hasSubqueryOuterJoin || !Array.isArray(queryMeta.projections)) {
    return {
      foundTableMeta: false,
      tableName: null,
      notNull: false,
      declaredType: colEntry.type || null,
    };
  }
  // Handle single-table `SELECT *` with no outer joins
  if (
    queryMeta.projections.length === 1 &&
    queryMeta.projections[0].kind === "star" &&
    !queryMeta.hasAnyOuterJoin &&
    queryMeta.referencedTables.size === 1
  ) {
    const onlyTbl = [...queryMeta.referencedTables][0];
    const t = tables.get(onlyTbl);
    const colLow = colEntry.name.toLowerCase();
    if (t && t.has(colLow)) {
      const m = t.get(colLow);
      return {
        foundTableMeta: true,
        tableName: onlyTbl,
        notNull: m.notNull,
        declaredType: colEntry.type || m.type || null,
      };
    }
  }
  const proj = queryMeta.projections[colIdx];
  if (!proj || proj.kind !== "col") {
    return {
      foundTableMeta: false,
      tableName: null,
      notNull: false,
      declaredType: colEntry.type || null,
    };
  }
  // Resolve source column (e.g., for `SELECT b AS a FROM t`, `proj.column` is `b`, NOT `a`!)
  const srcCol = proj.column;
  if (proj.qualifier) {
    const resolvedTbl = queryMeta.aliasToTable.get(proj.qualifier) ?? proj.qualifier;
    const t = tables.get(resolvedTbl);
    if (t && t.has(srcCol)) {
      const m = t.get(srcCol);
      return {
        foundTableMeta: true,
        tableName: resolvedTbl,
        notNull: m.notNull,
        declaredType: colEntry.type || m.type || null,
      };
    }
    return {
      foundTableMeta: false,
      tableName: null,
      notNull: false,
      declaredType: colEntry.type || null,
    };
  }
  const matches = [];
  for (const tblName of queryMeta.referencedTables) {
    const t = tables.get(tblName);
    if (t && t.has(srcCol)) {
      matches.push({ tableName: tblName, meta: t.get(srcCol) });
    }
  }
  if (matches.length === 1) {
    return {
      foundTableMeta: true,
      tableName: matches[0].tableName,
      notNull: matches[0].meta.notNull,
      declaredType: colEntry.type || matches[0].meta.type || null,
    };
  }
  return {
    foundTableMeta: false,
    tableName: null,
    notNull: false,
    declaredType: colEntry.type || null,
  };
}

const BANNED_SQLITE_READ_KEYWORDS = new Set([
  "insert", "update", "delete", "replace", "create", "drop", "alter",
  "pragma", "attach", "detach", "vacuum", "reindex", "begin", "commit",
  "rollback", "savepoint", "analyze", "trigger", "view",
]);

function validateReadOnlySql(sql) {
  const clean = stripSqlStringsAndComments(sql);
  if (clean.includes(";")) return "Read-only query forbids unquoted semicolon ';'";
  const toks = clean.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
  if (toks.length === 0) return "Read-only query requires at least one SQL token";
  const first = toks[0].toLowerCase();
  for (const t of toks) {
    const low = t.toLowerCase();
    if (BANNED_SQLITE_READ_KEYWORDS.has(low)) {
      return `Read-only query forbids write/DDL/admin keyword '${low}'`;
    }
  }
  if (first !== "select" && first !== "values" && first !== "with" && first !== "explain") {
    return `Read-only query must start with SELECT, VALUES, WITH, or EXPLAIN (got '${first}')`;
  }
  return null;
}

/**
 * Verifies a SQL query manifest JSON against a real `:memory:` SQLite database.
 */
export function verifySqlManifest(manifest, opts = {}) {
  const maxVariants = Number.isInteger(opts.maxVariants) && opts.maxVariants > 0 ? opts.maxVariants : 64;
  const db = openMemorySqlite();
  const migrationErrors = [];
  let migrationsApplied = 0;

  try {
    const migrations = Array.isArray(manifest?.migrations) ? manifest.migrations : [];
    let prevVersion = -1;
    for (const m of migrations) {
      const ver = Number(m?.version);
      const name = String(m?.name ?? `v${ver}`);
      const sql = String(m?.sql ?? "");
      if (!Number.isSafeInteger(ver) || ver <= prevVersion) {
        migrationErrors.push({
          version: ver,
          name,
          message: `Migration versions must strictly increase (got ${ver} after ${prevVersion})`,
        });
        break;
      }
      prevVersion = ver;
      try {
        db.exec(sql);
        migrationsApplied++;
      } catch (e) {
        migrationErrors.push({
          version: ver,
          name,
          message: `Migration v${ver} ('${name}') failed: ${String(e?.message ?? e)}`,
        });
        break;
      }
    }

    if (migrationErrors.length > 0) {
      return {
        ok: false,
        status: "Error",
        engine: db.engine,
        migrations_applied: migrationsApplied,
        migration_errors: migrationErrors,
        queries: [],
        summary: { verified: 0, partial_nullability: 0, errors: migrationErrors.length, total_variants: 0 },
      };
    }

    const tables = introspectTables(db);
    const queries = Array.isArray(manifest?.queries) ? manifest.queries : [];
    const queryReports = [];
    let overallStatus = "Verified";
    let countVerified = 0;
    let countPartial = 0;
    let countErrors = 0;
    let totalVariants = 0;

    for (const q of queries) {
      const qid = deriveQueryId(q);
      const mode = String(q?.mode ?? "read");
      const enforceReadOnly = mode === "read" || mode === "stream";
      const rowCols = normalizeRowSchemaColumns(q);
      const { variants, truncated } = enumerateWhenVariants(q, maxVariants);
      const variantReports = [];
      let qStatus = "Verified";

      for (const v of variants) {
        totalVariants++;
        let vStatus = "Verified";
        const errors = [];
        const uncertainties = [];
        const queryMeta = detectQueryJoinsAndTables(v.sql);

        if (truncated) {
          vStatus = combineStatus(vStatus, "PartialNullability");
          uncertainties.push(`Sql.when branch enumeration truncated at ${maxVariants} variants`);
        }

        // Enforce read-only guard on read queries (lexical + PRAGMA query_only = ON)
        let prepared = null;
        if (enforceReadOnly) {
          const roErr = validateReadOnlySql(v.sql);
          if (roErr) {
            vStatus = "Error";
            errors.push(`ReadOnlyViolation: ${roErr}`);
          }
        }
        let setQueryOnly = false;
        if (vStatus !== "Error") {
          try {
            if (enforceReadOnly) {
              db.exec("PRAGMA query_only = ON");
              setQueryOnly = true;
            }
            prepared = db.prepareInspect(v.sql);
          } catch (e) {
            vStatus = "Error";
            errors.push(`PREPARE failed: ${String(e?.message ?? e)}`);
          } finally {
            if (setQueryOnly) {
              try { db.exec("PRAGMA query_only = OFF"); } catch {}
            }
          }
        }

        if (prepared) {
          // 1. Parameter count verification (lexer count + bun:sqlite paramsCount when available)
          const lexParams = countSqlPlaceholders(v.sql);
          const actualParams = prepared.paramsCount !== null ? prepared.paramsCount : lexParams;
          const expectedParams = Number.isSafeInteger(v.expected_param_count)
            ? v.expected_param_count
            : (Array.isArray(v.params) ? v.params.length : 0);
          if (actualParams !== expectedParams) {
            vStatus = "Error";
            errors.push(`Parameter count mismatch: SQL expects ${actualParams}, manifest declares ${expectedParams}`);
          }

          // 2. Column name, declared affinity, and honest nullability/dynamic-type check
          if (rowCols) {
            const actualColsByName = new Map();
            for (let ci = 0; ci < prepared.columns.length; ci++) {
              const c = prepared.columns[ci];
              actualColsByName.set(c.name, { col: c, idx: ci });
            }
            for (const spec of rowCols) {
              const fieldName = spec.name;
              const expectedType = spec.type;
              const schemaNullable = spec.nullable;
              const entry = actualColsByName.get(fieldName);

              if (!entry) {
                vStatus = "Error";
                errors.push(`Missing column '${fieldName}' required by row_schema (available: [${prepared.columns.map((c) => c.name).join(", ")}])`);
                continue;
              }
              const actualCol = entry.col;
              const meta = resolveColumnMeta(actualCol, entry.idx, tables, queryMeta);
              const affCheck = checkAffinityCompatible(expectedType, meta.declaredType);
              if (!affCheck.compatible) {
                vStatus = "Error";
                errors.push(`Type mismatch on column '${fieldName}': row_schema expects ${expectedType}, SQLite declared '${meta.declaredType}'`);
                continue;
              }

              const isOuterJoinedCol =
                queryMeta.hasAnyOuterJoin &&
                (!meta.tableName || queryMeta.outerJoinTables.has(meta.tableName));

              if (affCheck.isDynamic) {
                vStatus = combineStatus(vStatus, "PartialNullability");
                uncertainties.push(`Column '${fieldName}' has dynamic/untyped SQLite expression or affinity (runtime schema decode required)`);
              } else if (!schemaNullable && isOuterJoinedCol) {
                vStatus = combineStatus(vStatus, "PartialNullability");
                uncertainties.push(`Non-nullable field '${fieldName}' may be NULL due to outer JOIN`);
              } else if (!schemaNullable && (!meta.foundTableMeta || !meta.notNull)) {
                vStatus = combineStatus(vStatus, "PartialNullability");
                uncertainties.push(`Non-nullable field '${fieldName}' is backed by nullable or unattributed SQLite column`);
              }
            }
          }
        }

        qStatus = combineStatus(qStatus, vStatus);
        variantReports.push({
          mask: v.mask,
          active_branches: v.active_branches,
          sql: v.sql,
          status: vStatus,
          errors,
          uncertainties,
        });
      }

      overallStatus = combineStatus(overallStatus, qStatus);
      if (qStatus === "Verified") countVerified++;
      else if (qStatus === "PartialNullability") countPartial++;
      else countErrors++;

      queryReports.push({
        id: qid,
        mode,
        status: qStatus,
        variants_checked: variantReports.length,
        truncated,
        variants: variantReports,
      });
    }

    return {
      ok: overallStatus !== "Error",
      status: overallStatus,
      engine: db.engine,
      migrations_applied: migrationsApplied,
      migration_errors: [],
      queries: queryReports,
      summary: {
        verified: countVerified,
        partial_nullability: countPartial,
        errors: countErrors,
        total_variants: totalVariants,
      },
    };
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Standalone CLI Entrypoint
// ---------------------------------------------------------------------------
const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  let manifestPath = "";
  let strict = false;
  let emitJson = true;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--strict") strict = true;
    else if (args[i] === "--json") emitJson = true;
    else if (args[i] === "-" && !manifestPath) manifestPath = "-";
    else if (!args[i].startsWith("--") && !manifestPath) manifestPath = args[i];
  }
  if (!manifestPath) {
    console.error("Usage: taut_sql_check.mjs <manifest.json | -> [--json] [--strict]");
    process.exit(2);
  }
  const rawManifest = manifestPath === "-" ? readFileSync(0, "utf8") : readFileSync(resolve(manifestPath), "utf8");
  const manifest = JSON.parse(rawManifest);
  const report = verifySqlManifest(manifest);
  if (emitJson) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  }
  const exitCode =
    report.status === "Error" || (strict && report.status === "PartialNullability") ? 1 : 0;
  process.exit(exitCode);
}
