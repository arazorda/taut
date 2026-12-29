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

function detectQueryJoinsAndTables(sql) {
  const clean = stripSqlStringsAndComments(sql);
  const outerJoinTables = new Set();
  const referencedTables = new Set();
  const aliasToTable = new Map();

  // Match FROM/JOIN <table_name> [AS] [alias]
  const re = /\b(from|(?:left|right|full)\s+(?:outer\s+)?join|(?:inner\s+|cross\s+|natural\s+)?join)\s+["`[]?([A-Za-z_][A-Za-z0-9_]*)["`\]]?(?:\s+(?:as\s+)?["`[]?([A-Za-z_][A-Za-z0-9_]*)["`\]]?)?/gi;
  const kwSkip = new Set(["on", "where", "group", "order", "limit", "join", "left", "right", "full", "inner", "outer", "cross", "union", "set", "values"]);
  let m;
  let hasAnyOuterJoin = false;
  while ((m = re.exec(clean)) !== null) {
    const clause = m[1].toLowerCase().replace(/\s+/g, " ");
    const tbl = m[2].toLowerCase();
    const rawAlias = m[3] ? m[3].toLowerCase() : null;
    referencedTables.add(tbl);
    if (rawAlias && !kwSkip.has(rawAlias)) {
      aliasToTable.set(rawAlias, tbl);
    }
    if (clause.startsWith("left ") || clause.startsWith("right ") || clause.startsWith("full ")) {
      hasAnyOuterJoin = true;
      outerJoinTables.add(tbl);
      if (rawAlias && !kwSkip.has(rawAlias)) outerJoinTables.add(rawAlias);
    }
  }
  return { hasAnyOuterJoin, outerJoinTables, referencedTables, aliasToTable };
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
 * Enumerates `Sql.when` branch variants (`2^k`, capped at `maxVariants`).
 */
export function enumerateWhenVariants(query, maxVariants = 64) {
  const branches = Array.isArray(query.when_branches) ? query.when_branches : [];
  const k = branches.length;
  const fullCount = k <= 20 ? 1 << k : maxVariants + 1;
  const truncated = fullCount > maxVariants;
  const count = truncated ? maxVariants : fullCount;
  const baseSql = String(query.sql ?? "").trim();
  const baseParams = Array.isArray(query.params) ? query.params : [];
  const variants = [];

  for (let mask = 0; mask < count; mask++) {
    const parts = [];
    if (baseSql.length > 0) parts.push(baseSql);
    const activeNames = [];
    const params = baseParams.slice();
    for (let b = 0; b < k; b++) {
      if ((mask & (1 << b)) !== 0) {
        const br = branches[b];
        const bsql = String(br?.sql ?? "").trim();
        if (bsql.length > 0) parts.push(bsql);
        activeNames.push(String(br?.name ?? `branch_${b}`));
        if (Array.isArray(br?.params)) {
          for (const p of br.params) params.push(p);
        }
      }
    }
    variants.push({
      mask,
      active_branches: activeNames,
      sql: parts.join(" "),
      params,
    });
  }
  return { variants, truncated, totalPossible: fullCount };
}

function introspectTables(db) {
  const tableRows = db.all(
    "SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'",
  );
  const tables = new Map();
  for (const r of tableRows) {
    const tname = String(r.name);
    const safeIdent = tname.replace(/"/g, '""');
    const info = db.all(`PRAGMA table_info("${safeIdent}")`);
    const cols = new Map();
    for (const c of info) {
      cols.set(String(c.name).toLowerCase(), {
        name: String(c.name),
        type: c.type ? String(c.type) : "",
        notNull: Number(c.notnull) === 1 || Number(c.pk) > 0,
        pk: Number(c.pk) > 0,
      });
    }
    tables.set(tname.toLowerCase(), cols);
  }
  return tables;
}

function resolveColumnMeta(colEntry, tables, queryMeta) {
  // 1. Direct table/column attribution from node:sqlite `stmt.columns()`
  if (colEntry.table && colEntry.column) {
    const t = tables.get(colEntry.table.toLowerCase());
    if (t) {
      const c = t.get(colEntry.column.toLowerCase());
      if (c) {
        return {
          foundTableMeta: true,
          tableName: colEntry.table.toLowerCase(),
          notNull: c.notNull,
          declaredType: colEntry.type || c.type || null,
        };
      }
    }
  }
  // 2. Fallback attribution across referenced tables (for bun:sqlite where `.table` is null)
  const colLow = colEntry.name.toLowerCase();
  const matches = [];
  for (const tblName of queryMeta.referencedTables) {
    const t = tables.get(tblName);
    if (t && t.has(colLow)) {
      matches.push({ tableName: tblName, meta: t.get(colLow) });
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
      const qid = String(q?.id ?? "anonymous_query");
      const mode = String(q?.mode ?? "read");
      const rowSchema = q?.row_schema && typeof q.row_schema === "object" ? q.row_schema : null;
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
        if (mode === "read") {
          const roErr = validateReadOnlySql(v.sql);
          if (roErr) {
            vStatus = "Error";
            errors.push(`ReadOnlyViolation: ${roErr}`);
          }
        }
        let setQueryOnly = false;
        if (vStatus !== "Error") {
          try {
            if (mode === "read") {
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
          const expectedParams = v.params.length;
          if (actualParams !== expectedParams) {
            vStatus = "Error";
            errors.push(`Parameter count mismatch: SQL expects ${actualParams}, manifest declares ${expectedParams}`);
          }

          // 2. Column name, declared affinity, and honest nullability/dynamic-type check
          if (rowSchema) {
            const actualColsByName = new Map();
            for (const c of prepared.columns) {
              actualColsByName.set(c.name, c);
            }
            for (const [fieldName, specRaw] of Object.entries(rowSchema)) {
              const spec = typeof specRaw === "string" ? { type: specRaw, nullable: false } : specRaw;
              const expectedType = String(spec?.type ?? "Any");
              const schemaNullable = Boolean(spec?.nullable);
              const actualCol = actualColsByName.get(fieldName);

              if (!actualCol) {
                vStatus = "Error";
                errors.push(`Missing column '${fieldName}' required by row_schema (available: [${prepared.columns.map((c) => c.name).join(", ")}])`);
                continue;
              }

              const meta = resolveColumnMeta(actualCol, tables, queryMeta);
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
    else if (!args[i].startsWith("--") && !manifestPath) manifestPath = args[i];
  }
  if (!manifestPath) {
    console.error("Usage: taut_sql_check.mjs <manifest.json> [--json] [--strict]");
    process.exit(2);
  }
  const manifest = JSON.parse(readFileSync(resolve(manifestPath), "utf8"));
  const report = verifySqlManifest(manifest);
  if (emitJson) {
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  }
  const exitCode =
    report.status === "Error" || (strict && report.status === "PartialNullability") ? 1 : 0;
  process.exit(exitCode);
}
