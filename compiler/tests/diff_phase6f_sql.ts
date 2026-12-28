/**
 * Taut Phase 6F — SQL & Mode-Safe Composed Queries (`Std.Sql` & `_taut_sql.mjs`)
 * Multi-Driver & Dual-Runtime Conformance Suite (`diff_phase6f_sql.ts`)
 *
 * Runs the EXACT SAME conformance suite across:
 *   - Bun (`bun:sqlite`)
 *   - Node 22+ (`node:sqlite` DatabaseSync)
 *   - File-backed SQLite (with cross-reopen persistence)
 *   - Faithful Cloudflare Durable Object `SqlStorage` adapter
 *   - `SimSql` (DPOR DB-keyed read/write step recording)
 *
 * Run under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_phase6f_sql.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6f_sql.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin) {
    const candidates = [
      resolve(__dirname, "../tautc"),
      resolve(__dirname, "../taut_driver"),
    ];
    for (const c of candidates) {
      if (existsSync(c)) {
        bin = c;
        break;
      }
    }
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

function runBin(bin: string, args: string[], input?: string, cwd?: string): CmdResult {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    input,
    cwd,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function createPinnedBaselineStd(baseTmp: string): string {
  const pinStd = join(baseTmp, "pin_std");
  mkdirSync(join(pinStd, "Core"), { recursive: true });
  mkdirSync(join(pinStd, "runtime"), { recursive: true });
  const manifest = JSON.parse(readFileSync(join(STD_DIR, "manifest.json"), "utf8")) as {
    files: Array<{ path: string }>;
  };
  cpSync(join(STD_DIR, "manifest.json"), join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(join(STD_DIR, entry.path), dst);
  }
  return pinStd;
}

function rewriteForSingleRoot(src: string): string {
  return src
    .replace(/@transparent\n/g, "")
    .replace(/\bCore\.(Bytes|Option|Time)\b/g, "P6fCore.$1")
    .replace(/\bStd\.(Sql|Log|Clock|Trace)\b/g, "P6fStd.$1");
}

function stageSqlStdlibInProject(projRoot: string): void {
  for (const f of ["Bytes", "Option", "Time"]) {
    const raw = readFileSync(join(STD_DIR, `Core/${f}.tt`), "utf8");
    writeProjFile(projRoot, `src/P6fCore/${f}.tt`, rewriteForSingleRoot(raw));
  }
  for (const f of ["Sql", "Log", "Clock", "Trace"]) {
    const raw = readFileSync(join(STD_DIR, `Std/${f}.tt`), "utf8");
    writeProjFile(projRoot, `src/P6fStd/${f}.tt`, rewriteForSingleRoot(raw));
  }
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== Phase 6F SQL Conformance Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  const baseTmp = mkTmp("taut_p6f_base_");
  const pinStd = createPinnedBaselineStd(baseTmp);

  try {
    // -------------------------------------------------------------------------
    // §1. `std/Std/Sql.tt` Parse, Fmt, Typecheck, 0 B Pure Overhead & Static Negatives
    // -------------------------------------------------------------------------
    {
      const sqlTt = join(STD_DIR, "Std/Sql.tt");
      const sqlMjs = join(STD_DIR, "runtime/_taut_sql.mjs");
      check(existsSync(sqlTt), "§1 missing std/Std/Sql.tt");
      check(existsSync(sqlMjs), "§1 missing std/runtime/_taut_sql.mjs");

      const parseRes = runBin(bin, ["--std-dir", pinStd, "__diff-parse", sqlTt]);
      check(parseRes.status === 0, `§1 parse failed for Std/Sql.tt: ${parseRes.stderr}`);

      const fmtRes = runBin(bin, ["fmt", "--check", sqlTt]);
      check(fmtRes.status === 0, `§1 fmt --check failed for Std/Sql.tt: ${fmtRes.stdout}${fmtRes.stderr}`);

      // Std/Sql.tt itself typechecks cleanly
      const chkProj = mkTmp("taut_p6f_chk_");
      stageSqlStdlibInProject(chkProj);
      const chkRes = runBin(bin, ["--std-dir", pinStd, "check", chkProj]);
      check(chkRes.status === 0, `§1 Std/Sql.tt typecheck failed: ${chkRes.stderr}`);

      // Non-SQL project imports 0 B of `_taut_sql.mjs`
      const pureProj = mkTmp("taut_p6f_pure_");
      const pureOut = join(pureProj, "out");
      writeProjFile(
        pureProj,
        "src/App/Pure.tt",
        `module App.Pure
level L3
realm shared
pub export fn sq(n: Int) -> Int
  requires n >= -1000 && n <= 1000
  ensures match outcome { Ok(r) => r == n * n, Fail(_) => false }
= n * n
`,
      );
      const bp = runBin(bin, ["--std-dir", pinStd, "build", "--js", "--no-cache", pureProj, "--out", pureOut]);
      check(bp.status === 0, `§1 pure build failed: ${bp.stderr}`);
      const pureJs = readFileSync(join(pureOut, "_internal/App.Pure.mjs"), "utf8");
      check(!pureJs.includes("_taut_sql.mjs"), "§1 pure project must NOT import _taut_sql.mjs (0 B overhead)");
      check(!existsSync(join(pureOut, "_taut_sql.mjs")), "§1 pure project must NOT emit _taut_sql.mjs");

      const expectCheckFail = (label: string, codeSnippet: string, expectSubstrs: string[]) => {
        const negProj = mkTmp("taut_p6f_neg_");
        stageSqlStdlibInProject(negProj);
        writeProjFile(negProj, "src/App/Neg.tt", codeSnippet);
        const r = runBin(bin, ["--std-dir", pinStd, "check", "--json", negProj]);
        const combined = `${r.stdout}\n${r.stderr}`;
        const matched = expectSubstrs.some((s) => combined.includes(s));
        check(
          r.status !== 0 && matched,
          `§1 negative '${label}' expected fail with ${JSON.stringify(expectSubstrs)}, got status=${r.status}: ${combined.slice(0, 400)}`,
        );
      };

      // 1a. Phantom mode mismatch: Sql(SqlWrite) passed to Sql.all
      expectCheckFail(
        "write-passed-to-all",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub struct Row { id: Int, }
pub fn bad() -> Array(Row) uses { P6fStd.Sql.Db } fails P6fStd.Sql.SqlError =
  P6fStd.Sql.all(q: P6fStd.Sql.write(sql: "DELETE FROM t", params: []), row: Row.schema)?
`,
        ["TypeMismatch", "SqlWrite"],
      );

      // 1b. Phantom mode mismatch: Sql(SqlRead) passed to Sql.execute
      expectCheckFail(
        "read-passed-to-execute",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub fn bad() -> Int uses { P6fStd.Sql.Db, Write } fails P6fStd.Sql.SqlError =
  P6fStd.Sql.execute(q: P6fStd.Sql.read(sql: "SELECT 1", params: []))?
`,
        ["TypeMismatch", "SqlRead"],
      );

      // 1c. Dynamic Text rejected in Sql.read (StaticText required)
      expectCheckFail(
        "dynamic-text-in-read",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub fn bad(user_sql: Text) -> P6fStd.Sql.Sql(P6fStd.Sql.SqlRead) =
  P6fStd.Sql.read(sql: user_sql, params: [])
`,
        ["TypeMismatch", "StaticText"],
      );

      // 1d. Dynamic Text rejected in Sql.write (StaticText required)
      expectCheckFail(
        "dynamic-text-in-write",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub fn bad(user_sql: Text) -> P6fStd.Sql.Sql(P6fStd.Sql.SqlWrite) =
  P6fStd.Sql.write(sql: user_sql, params: [])
`,
        ["TypeMismatch", "StaticText"],
      );

      // 1e. Missing Write capability on Sql.execute
      expectCheckFail(
        "execute-without-write",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub fn bad() -> Int uses { P6fStd.Sql.Db } fails P6fStd.Sql.SqlError =
  P6fStd.Sql.execute(q: P6fStd.Sql.write(sql: "DELETE FROM t", params: []))?
`,
        ["MissingCapability", "Write"],
      );

      // 1f. Missing Write capability on Sql.migrate
      expectCheckFail(
        "migrate-without-write",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub fn bad() -> Unit uses { P6fStd.Sql.Db } fails P6fStd.Sql.SqlError =
  P6fStd.Sql.migrate(migrations: [])?
`,
        ["MissingCapability", "Write"],
      );

      // 1g. Std-private raw cap Db ops inaccessible from user code!
      expectCheckFail(
        "std-private-db-raw-execute",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub fn bad() -> Unit uses { P6fStd.Sql.Db, Write } = {
  let _ = P6fStd.Sql.Db.raw_execute(sql: "DROP TABLE users", params: [])
  ()
}
`,
        ["PrivateSymbol", "ArityMismatch"],
      );
      expectCheckFail(
        "std-private-db-internal-token-sealed",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub fn bad() -> Int uses { P6fStd.Sql.Db } =
  P6fStd.Sql.Db.raw_conn_id(tok: P6fStd.Sql.DbInternalToken { seal: 1 })
`,
        ["PrivateSymbol", "UnknownStruct", "UnknownType", "UnknownConstructor"],
      );

      // 1h. Async callback rejected inside synchronous Sql.transaction (`uses sync e`)!
      expectCheckFail(
        "async-callback-in-transaction",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub fn bad() -> Int uses { P6fStd.Sql.Db, Write, Async } fails P6fStd.Sql.SqlError =
  P6fStd.Sql.transaction(body: fn(_tx) => {
    Scope.sleep(1).await
    42
  })?
`,
        ["AsyncCallbackForbiddenInSyncRow"],
      );

      // 1i. Async callback rejected inside Sql.after_commit (`uses sync e`)!
      expectCheckFail(
        "async-callback-in-after-commit",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub fn bad() -> Int uses { P6fStd.Sql.Db, Write, Async } fails P6fStd.Sql.SqlError =
  P6fStd.Sql.transaction(body: fn(tx) => {
    P6fStd.Sql.after_commit(tx: tx, f: fn() => Scope.sleep(1).await)
    1
  })?
`,
        ["AsyncCallbackForbiddenInSyncRow"],
      );

      // 1j. Overlapping error row (`SqlError`) rejected in Sql.transaction!
      expectCheckFail(
        "overlapping-sqlerror-in-transaction",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub fn bad() -> Int uses { P6fStd.Sql.Db, Write } fails P6fStd.Sql.SqlError =
  P6fStd.Sql.transaction(body: fn(_tx) => {
    P6fStd.Sql.execute(q: P6fStd.Sql.write(sql: "DELETE FROM t", params: []))?
  })?
`,
        ["OverlappingErrorRow"],
      );

      // 1k. FileDb & DurableObjectDb carry non-dischargeable Host (cannot pretend uses {})!
      expectCheckFail(
        "filedb-cannot-discharge-host",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub fn bad() -> Int fails P6fStd.Sql.SqlError =
  with_scoped_layer(P6fStd.Sql.FileDb, fn() => 1)?
`,
        ["UnhandledEffect", "Host"],
      );
      expectCheckFail(
        "dodb-cannot-discharge-host",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub fn bad() -> Int fails P6fStd.Sql.SqlError =
  with_scoped_layer(P6fStd.Sql.DurableObjectDb, fn() => 1)?
`,
        ["UnhandledEffect", "Host"],
      );

      // 1l. Sql(SqlRead) forbidden in `<Type>.schema` (opaque without @derive(Schema))
      expectCheckFail(
        "sql-opaque-forbidden-in-schema",
        `module App.Neg
level L1
realm server
import P6fStd.Sql
pub struct BadWire { q: P6fStd.Sql.Sql(P6fStd.Sql.SqlRead), }
pub fn bad() -> Schema(BadWire, Schema.DecodeError, Schema.EncodeError) = BadWire.schema
`,
        ["OpaqueMissingDeriveSchema", "SchemaForbiddenType"],
      );

      console.log(`  [§1] Std.Sql parse/fmt/check/0B-pure + 14 static mode/effect/privacy negatives (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Strict Lexically Balanced SQL Validator + SHA-256 Vectors (Direct Unit)
    // -------------------------------------------------------------------------
    const sqlRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_sql.mjs")).href);
    {
      // FIPS 180-4 SHA-256 test vectors
      check(
        sqlRt.sha256Hex("") === "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        "§2 sha256('') vector mismatch",
      );
      check(
        sqlRt.sha256Hex("abc") === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        "§2 sha256('abc') vector mismatch",
      );
      check(
        sqlRt.sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq") ===
          "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
        "§2 sha256(448-bit) vector mismatch",
      );

      const validQueries = [
        "SELECT id, name FROM users WHERE id = ?",
        "/* leading comment */ SELECT 'DELETE; -- ok' AS label, 'It''s fine' AS msg FROM users",
        "VALUES (1, 'a'), (2, 'b')",
        "EXPLAIN SELECT * FROM users",
        "EXPLAIN QUERY PLAN SELECT id FROM users WHERE active = 1",
        "WITH cte AS (SELECT id FROM users WHERE active = 1) SELECT id FROM cte",
        "EXPLAIN QUERY PLAN WITH cte AS (SELECT 1 AS x) SELECT x FROM cte",
        "SELECT id FROM users WHERE id IN (SELECT value FROM json_each(?))",
        'SELECT "col""name", `bt_col`, [br col] FROM users WHERE x = :delete',
        "SELECT edit FROM docs WHERE id = ?",
      ];
      for (const q of validQueries) {
        check(sqlRt.validateSqlReadQuery(q) === null, `§2 expected valid query: ${q}`);
      }

      for (const f of ["AND active = 1", "ORDER BY id DESC LIMIT ?", "WHERE label = 'DROP TABLE t'"]) {
        check(sqlRt.validateSqlReadFragment(f) === null, `§2 expected valid fragment: ${f}`);
      }

      const rejectedFragments = [
        "",
        "   \t\n ",
        "/* only comment */",
        "SELECT * FROM u WHERE id = ${id}",
        "SELECT 1\0",
        "SELECT '",
        "'; DELETE FROM users; --",
        "SELECT 'escaped '' still open",
        'SELECT "unclosed',
        "SELECT `unclosed",
        "SELECT [unclosed",
        "SELECT stray]",
        "SELECT 1 /* unclosed",
        "SELECT 1 */",
        "SELECT 1 -- comment",
        "-- leading\nSELECT 1",
        "SELECT 1; SELECT 2",
        "SELECT 1;",
        "INSERT INTO t VALUES (1)",
        "uPdAtE t SET a = 1",
        "DELETE FROM t",
        "REPLACE INTO t VALUES (1)",
        "CREATE TABLE t (x INT)",
        "DROP TABLE t",
        "ALTER TABLE t ADD COLUMN y INT",
        "PRAGMA query_only = OFF",
        "ATTACH DATABASE '/tmp/pwn.db' AS pwn",
        "DETACH DATABASE pwn",
        "VACUUM",
        "REINDEX",
        "BEGIN IMMEDIATE",
        "COMMIT",
        "ROLLBACK",
        "SAVEPOINT sp1",
        "ANALYZE",
        "SELECT 1 FROM trigger",
        "SELECT 1 FROM view",
        "WITH c AS (SELECT 1) DELETE FROM t",
        "WITH c AS (SELECT 1) UPDATE t SET x = 1",
        "WITH c AS (SELECT 1) INSERT INTO t VALUES (1)",
        "SELECT load_extension('evil.so')",
        "SELECT LoAd_ExTeNsIoN('evil.so')",
        'SELECT "load_extension"(\'evil.so\')',
        "SELECT `load_extension`('evil.so')",
        "SELECT [load_extension]('evil.so')",
        "SELECT fts3_tokenizer('simple')",
        "SELECT sqlite_offset(x) FROM t",
        "SELECT writefile('/tmp/x', 'y')",
        "SELECT edit(body, 'vi') FROM notes",
        "SELECT EDIT/*c*/(body, 'vi') FROM notes",
        "SELECT edit",
      ];
      for (const bad of rejectedFragments) {
        check(
          sqlRt.validateSqlReadFragment(bad) !== null,
          `§2 expected fragment rejection for: ${JSON.stringify(bad)}`,
        );
      }

      for (const badQ of ["AND active = 1", "DEL ETE FROM users", "(SELECT 1)", "EXPLAIN QUERY PLAN", "WITH c AS (1)"]) {
        check(sqlRt.validateSqlReadQuery(badQ) !== null, `§2 expected query rejection for: ${JSON.stringify(badQ)}`);
      }

      const pasted = sqlRt.sql_concat_sql_parts([
        { sql: "DEL", is_empty: false },
        { sql: "", is_empty: true },
        { sql: "ETE FROM users", is_empty: false },
      ]);
      check(
        pasted === "DEL ETE FROM users",
        `§2 expected space-inserted 'DEL ETE FROM users', got ${JSON.stringify(pasted)}`,
      );

      console.log(`  [§2] SHA-256 vectors + strict balanced SQL lexer & smuggling suite (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. Compiled End-to-End Taut SQL App (Layers, Migrations, Execute, Concat,
    //     When, SqlParam, SimSql + Real Compiler-Synthesized `<Type>.schema` Codecs!)
    // -------------------------------------------------------------------------
    const appProj = mkTmp("taut_p6f_app_");
    const appOut = join(appProj, "out");
    stageSqlStdlibInProject(appProj);

    writeProjFile(
      appProj,
      "src/App/SqlApp.tt",
      `module App.SqlApp
level L1
realm server

import Core.Array
import P6fCore.Bytes
import P6fCore.Option
import P6fStd.Sql

pub domain PositiveScore = Int in 1..=10000

pub struct UserRow {
  id: Int,
  name: Text,
  active: Bool,
  score: Float64,
  bio: P6fCore.Option.Option(Text),
  avatar: P6fCore.Bytes.Bytes,
}

pub struct IdNameRow {
  id: Int,
  name: Text,
}

pub struct BigIdRow {
  id: Int,
  big_val: BigInt,
}

pub struct SafeIntRow {
  id: Int,
  big_val: Int,
}

pub struct ScoreRow {
  score: PositiveScore,
}

pub struct ItemRow {
  id: Int,
  label: Text,
}

-- Expose real Taut-compiled <Type>.schema descriptors for §4 multi-driver lossless decoding!
pub fn user_schema() -> Schema(UserRow, Schema.DecodeError, Schema.EncodeError) = UserRow.schema
pub fn id_name_schema() -> Schema(IdNameRow, Schema.DecodeError, Schema.EncodeError) = IdNameRow.schema
pub fn big_id_schema() -> Schema(BigIdRow, Schema.DecodeError, Schema.EncodeError) = BigIdRow.schema
pub fn safe_int_schema() -> Schema(SafeIntRow, Schema.DecodeError, Schema.EncodeError) = SafeIntRow.schema
pub fn score_schema() -> Schema(ScoreRow, Schema.DecodeError, Schema.EncodeError) = ScoreRow.schema
pub fn item_schema() -> Schema(ItemRow, Schema.DecodeError, Schema.EncodeError) = ItemRow.schema
pub fn int_schema() -> Schema(Int, Schema.DecodeError, Schema.EncodeError) = Int.schema
pub fn bool_schema() -> Schema(Bool, Schema.DecodeError, Schema.EncodeError) = Bool.schema

fn base_migrations() -> Array(P6fStd.Sql.Migration) = [
  P6fStd.Sql.Migration {
    version: 1,
    name: "create_users",
    sql: "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL, score REAL NOT NULL, bio TEXT, avatar BLOB NOT NULL); CREATE INDEX idx_users_active ON users(active);",
  },
  P6fStd.Sql.Migration {
    version: 2,
    name: "create_items",
    sql: "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);",
  },
]

fn scenario_write_and_migrate_impl() -> (Int, Text, Text, Text) uses { P6fStd.Sql.Db, Write } fails P6fStd.Sql.SqlError = {
  P6fStd.Sql.migrate(migrations: base_migrations())?
  -- Idempotent second migrate call
  P6fStd.Sql.migrate(migrations: base_migrations())?

  let b1 = P6fCore.Bytes.from_array(data: [10, 20, 30, 255])
  let c1 = P6fStd.Sql.execute(
    q: P6fStd.Sql.write(
      sql: "INSERT INTO users (id, name, active, score, bio, avatar) VALUES (?, ?, ?, ?, ?, ?)",
      params: [
        P6fStd.Sql.SqlParam.Int(1),
        P6fStd.Sql.SqlParam.Text("Alice"),
        P6fStd.Sql.SqlParam.Bool(true),
        P6fStd.Sql.SqlParam.Float(98.5),
        P6fStd.Sql.SqlParam.Text("Facilitator"),
        P6fStd.Sql.SqlParam.Bytes(b1),
      ],
    ),
  )?
  let q_upd = P6fStd.Sql.concat(parts: [
    P6fStd.Sql.write(sql: "UPDATE users SET score = ?", params: [P6fStd.Sql.SqlParam.Float(99.5)]),
    P6fStd.Sql.when(cond: true, piece: P6fStd.Sql.write(sql: "WHERE id IN (SELECT value FROM json_each(?))", params: [P6fStd.Sql.SqlParam.JsonArray([P6fStd.Sql.SqlParam.Int(1)])])),
    P6fStd.Sql.when(cond: false, piece: P6fStd.Sql.write(sql: "AND id = 999", params: [])),
  ])
  let c2 = P6fStd.Sql.execute(q: q_upd)?

  -- Tampered SQL in v1 -> MigrationTampered(1)
  let tampered_sql = try {
    P6fStd.Sql.migrate(migrations: [
      P6fStd.Sql.Migration {
        version: 1,
        name: "create_users",
        sql: "CREATE TABLE users (id INTEGER PRIMARY KEY, hacked TEXT);",
      },
      P6fStd.Sql.Migration {
        version: 2,
        name: "create_items",
        sql: "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);",
      },
    ])?
    "unexpected_ok"
  } catch {
    P6fStd.Sql.SqlError.MigrationTampered(v, _) => if v == 1 { "MigrationTampered(1)" } else { "MigrationTampered(other)" },
    P6fStd.Sql.SqlError.ReadOnlyViolation(_) => "other",
    P6fStd.Sql.SqlError.SyntaxError(_) => "other",
    P6fStd.Sql.SqlError.ConstraintViolation(_) => "other",
    P6fStd.Sql.SqlError.Decode(_) => "other",
    P6fStd.Sql.SqlError.NotFound => "other",
    P6fStd.Sql.SqlError.MultipleRows(_) => "other",
    P6fStd.Sql.SqlError.TransactionError(_) => "other",
    P6fStd.Sql.SqlError.MigrationMissing(_, _) => "other",
    P6fStd.Sql.SqlError.MigrationError(_) => "other",
    P6fStd.Sql.SqlError.DriverError(_) => "other",
  }

  -- Tampered name in v2 -> MigrationTampered(2)
  let tampered_name = try {
    P6fStd.Sql.migrate(migrations: [
      P6fStd.Sql.Migration {
        version: 1,
        name: "create_users",
        sql: "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL, score REAL NOT NULL, bio TEXT, avatar BLOB NOT NULL); CREATE INDEX idx_users_active ON users(active);",
      },
      P6fStd.Sql.Migration {
        version: 2,
        name: "renamed_items",
        sql: "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);",
      },
    ])?
    "unexpected_ok"
  } catch {
    P6fStd.Sql.SqlError.MigrationTampered(v, _) => if v == 2 { "MigrationTampered(2)" } else { "MigrationTampered(other)" },
    P6fStd.Sql.SqlError.ReadOnlyViolation(_) => "other",
    P6fStd.Sql.SqlError.SyntaxError(_) => "other",
    P6fStd.Sql.SqlError.ConstraintViolation(_) => "other",
    P6fStd.Sql.SqlError.Decode(_) => "other",
    P6fStd.Sql.SqlError.NotFound => "other",
    P6fStd.Sql.SqlError.MultipleRows(_) => "other",
    P6fStd.Sql.SqlError.TransactionError(_) => "other",
    P6fStd.Sql.SqlError.MigrationMissing(_, _) => "other",
    P6fStd.Sql.SqlError.MigrationError(_) => "other",
    P6fStd.Sql.SqlError.DriverError(_) => "other",
  }

  -- Missing applied v2 -> MigrationMissing(2)
  let missing_v2 = try {
    P6fStd.Sql.migrate(migrations: [
      P6fStd.Sql.Migration {
        version: 1,
        name: "create_users",
        sql: "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL, score REAL NOT NULL, bio TEXT, avatar BLOB NOT NULL); CREATE INDEX idx_users_active ON users(active);",
      },
    ])?
    "unexpected_ok"
  } catch {
    P6fStd.Sql.SqlError.MigrationMissing(v, _) => if v == 2 { "MigrationMissing(2)" } else { "MigrationMissing(other)" },
    P6fStd.Sql.SqlError.ReadOnlyViolation(_) => "other",
    P6fStd.Sql.SqlError.SyntaxError(_) => "other",
    P6fStd.Sql.SqlError.ConstraintViolation(_) => "other",
    P6fStd.Sql.SqlError.Decode(_) => "other",
    P6fStd.Sql.SqlError.NotFound => "other",
    P6fStd.Sql.SqlError.MultipleRows(_) => "other",
    P6fStd.Sql.SqlError.TransactionError(_) => "other",
    P6fStd.Sql.SqlError.MigrationTampered(_, _) => "other",
    P6fStd.Sql.SqlError.MigrationError(_) => "other",
    P6fStd.Sql.SqlError.DriverError(_) => "other",
  }

  -- Appending v3 succeeds
  P6fStd.Sql.migrate(migrations: [
    P6fStd.Sql.Migration {
      version: 1,
      name: "create_users",
      sql: "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL, score REAL NOT NULL, bio TEXT, avatar BLOB NOT NULL); CREATE INDEX idx_users_active ON users(active);",
    },
    P6fStd.Sql.Migration {
      version: 2,
      name: "create_items",
      sql: "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);",
    },
    P6fStd.Sql.Migration {
      version: 3,
      name: "create_tags",
      sql: "CREATE TABLE tags (id INTEGER PRIMARY KEY, tag TEXT NOT NULL);",
    },
  ])?
  let c3 = P6fStd.Sql.execute(q: P6fStd.Sql.write(sql: "INSERT INTO tags (id, tag) VALUES (1, 'ok')", params: []))?
  (c1 + c2 + c3, tampered_sql, tampered_name, missing_v2)
}

pub export fn run_compiled_memory() -> (Int, Text, Text, Text) uses { Write } fails P6fStd.Sql.SqlError =
  with_scoped_layer(P6fStd.Sql.MemoryDb, fn() => scenario_write_and_migrate_impl()?)?

pub export fn run_compiled_file(path: Text) -> (Int, Text, Text, Text) uses { Host, Write } fails P6fStd.Sql.SqlError = {
  P6fStd.Sql.configure_file_path(path: path)
  with_scoped_layer(P6fStd.Sql.FileDb, fn() => scenario_write_and_migrate_impl()?)?
}

pub export fn run_compiled_file_reopen_update(path: Text) -> Int uses { Host, Write } fails P6fStd.Sql.SqlError = {
  P6fStd.Sql.configure_file_path(path: path)
  with_scoped_layer(P6fStd.Sql.FileDb, fn() => {
    -- Verify persisted v1..v3 migrations pass idempotency on reopened file & user row exists!
    P6fStd.Sql.migrate(migrations: [
      P6fStd.Sql.Migration {
        version: 1,
        name: "create_users",
        sql: "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL, score REAL NOT NULL, bio TEXT, avatar BLOB NOT NULL); CREATE INDEX idx_users_active ON users(active);",
      },
      P6fStd.Sql.Migration {
        version: 2,
        name: "create_items",
        sql: "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);",
      },
      P6fStd.Sql.Migration {
        version: 3,
        name: "create_tags",
        sql: "CREATE TABLE tags (id INTEGER PRIMARY KEY, tag TEXT NOT NULL);",
      },
    ])?
    P6fStd.Sql.execute(q: P6fStd.Sql.write(sql: "UPDATE users SET name = 'Alice Persisted' WHERE id = 1", params: []))?
  })?
}

pub export fn run_compiled_do(binding: Text) -> (Int, Text, Text, Text) uses { Host, Write } fails P6fStd.Sql.SqlError = {
  P6fStd.Sql.configure_durable_object(binding_name: binding)
  with_scoped_layer(P6fStd.Sql.DurableObjectDb, fn() => scenario_write_and_migrate_impl()?)?
}

pub export fn run_compiled_sim(db_key: Text) -> (Int, Text, Text, Text) uses { Write } fails P6fStd.Sql.SqlError = {
  P6fStd.Sql.configure_sim_key(db_key: db_key)
  with_scoped_layer(P6fStd.Sql.SimSql, fn() => scenario_write_and_migrate_impl()?)?
}
`,
    );

    const buildApp = runBin(bin, ["--std-dir", pinStd, "build", "--js", "--no-cache", appProj, "--out", appOut]);
    assert(buildApp.status === 0, `§3 app build failed:\n${buildApp.stdout}\n${buildApp.stderr}`);

    cpSync(join(STD_DIR, "runtime/_taut_sql.mjs"), join(appOut, "_taut_sql.mjs"));
    cpSync(join(STD_DIR, "runtime/_taut_services.mjs"), join(appOut, "_taut_services.mjs"));

    const appMod = await import(pathToFileURL(join(appOut, "App.SqlApp.mjs")).href);
    const appInternal = await import(pathToFileURL(join(appOut, "_internal/App.SqlApp.mjs")).href);
    const outSqlRt = await import(pathToFileURL(join(appOut, "_taut_sql.mjs")).href);

    // Sync SQL app MUST emit 0 B of `_taut_async.mjs`!
    check(!existsSync(join(appOut, "_taut_async.mjs")), "§3 sync SQL app must NOT emit _taut_async.mjs");

    const expectOk = <T>(res: { ok: boolean; value?: T; error?: unknown }, label: string): T => {
      check(res && res.ok === true, `${label}: expected ok, got ${JSON.stringify(res)}`);
      return res.value as T;
    };

    const expectedCompiled = [3, "MigrationTampered(1)", "MigrationTampered(2)", "MigrationMissing(2)"];
    {
      const rMem = expectOk<unknown[]>(appMod.run_compiled_memory(), "§3 compiled MemoryDb");
      check(JSON.stringify(rMem) === JSON.stringify(expectedCompiled), `§3 MemoryDb mismatch: ${JSON.stringify(rMem)}`);

      const dbPath = join(mkTmp("taut_p6f_filedb_"), "app.sqlite");
      const rFile = expectOk<unknown[]>(appMod.run_compiled_file(dbPath), "§3 compiled FileDb");
      check(JSON.stringify(rFile) === JSON.stringify(expectedCompiled), `§3 FileDb mismatch: ${JSON.stringify(rFile)}`);
      const rReopen = expectOk<number>(appMod.run_compiled_file_reopen_update(dbPath), "§3 compiled FileDb reopen");
      check(rReopen === 1, `§3 FileDb persistence across reopen expected 1 updated row, got ${rReopen}`);

      const doStorage = outSqlRt.createDurableObjectSqlStorage(":memory:");
      outSqlRt.registerDurableObjectBinding("compiled_do", doStorage);
      try {
        const rDo = expectOk<unknown[]>(appMod.run_compiled_do("compiled_do"), "§3 compiled DurableObjectDb");
        check(JSON.stringify(rDo) === JSON.stringify(expectedCompiled), `§3 DO mismatch: ${JSON.stringify(rDo)}`);
      } finally {
        outSqlRt.unregisterDurableObjectBinding("compiled_do");
      }

      outSqlRt.resetSimSqlSteps();
      const rSim = expectOk<unknown[]>(appMod.run_compiled_sim("db:room-42"), "§3 compiled SimSql");
      check(JSON.stringify(rSim) === JSON.stringify(expectedCompiled), `§3 SimSql mismatch: ${JSON.stringify(rSim)}`);
      const simSteps = outSqlRt.getSimSqlSteps() as Array<{ key: string; kind: string; op: string }>;
      check(simSteps.length >= 6, `§3 SimSql expected >=6 recorded steps, got ${simSteps.length}`);
      check(simSteps.every((s) => s.key === "db:room-42"), "§3 SimSql steps must carry DB conflict key");

      console.log(`  [§3] Compiled Taut Std.Sql app across MemoryDb, FileDb(+persist), DurableObjectDb & SimSql (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. Full Shared Multi-Driver Conformance Suite Using REAL Taut-Compiled
    //     `<Type>.schema` Codecs Across BOTH Native SQLite (`bun:sqlite` /
    //     `node:sqlite`) AND Cloudflare Durable Object `SqlStorage`!
    // -------------------------------------------------------------------------
    const schemas = {
      user: appInternal._fn$App_DSqlApp$user_schema$raw(),
      idName: appInternal._fn$App_DSqlApp$id_name_schema$raw(),
      bigId: appInternal._fn$App_DSqlApp$big_id_schema$raw(),
      safeInt: appInternal._fn$App_DSqlApp$safe_int_schema$raw(),
      score: appInternal._fn$App_DSqlApp$score_schema$raw(),
      item: appInternal._fn$App_DSqlApp$item_schema$raw(),
      int: appInternal._fn$App_DSqlApp$int_schema$raw(),
      bool: appInternal._fn$App_DSqlApp$bool_schema$raw(),
    };

    const P = {
      Null: () => ({ tag: "Null" }),
      Int: (v: number) => ({ tag: "Int", value: v }),
      Float: (v: number) => ({ tag: "Float", value: v }),
      Text: (v: string) => ({ tag: "Text", value: v }),
      Bool: (v: boolean) => ({ tag: "Bool", value: v }),
      Bytes: (arr: number[]) => ({ tag: "Bytes", value: { data: arr } }),
      JsonArray: (arr: unknown[]) => ({ tag: "JsonArray", value: arr }),
    };

    const nativeKind = engine === "Bun" ? "bun" : "node";
    const drivers: Array<{ label: string; open: () => { id: number; driver: { execRaw: (s: string) => void; runWrite: (s: string, b: unknown[]) => number; queryAll: (s: string, b: unknown[]) => { rows: Array<Record<string, unknown>> } } } }> = [
      { label: `${nativeKind}:sqlite`, open: () => outSqlRt._testOpenDriverConnection(nativeKind) },
      { label: "durable_object", open: () => outSqlRt._testOpenDriverConnection("durable_object") },
    ];

    const baseMigrations = [
      {
        version: 1,
        name: "create_users",
        sql: "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL, score REAL NOT NULL, bio TEXT, avatar BLOB NOT NULL);",
      },
      {
        version: 2,
        name: "create_items",
        sql: "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL);",
      },
    ];

    const SEAL = { seal: 1 };

    for (const drv of drivers) {
      // --- 4A. CRUD, Sql.concat, Sql.when, JsonArray, Bytes, Bool, Option, all/one/maybe_one/all_writing ---
      {
        const conn = drv.open();
        const cap = outSqlRt.sql_make_db_cap(conn.id);
        try {
          check(cap.raw_migrate(SEAL, baseMigrations).err_code === 0, `§4A ${drv.label} migrate`);
          check(cap.raw_migrate(SEAL, baseMigrations).err_code === 0, `§4A ${drv.label} migrate idempotent`);

          // INSERT ... RETURNING via `all_writing`
          const insMeta = outSqlRt.sql_query_write_all(
            conn.id,
            "INSERT INTO users (id, name, active, score, bio, avatar) VALUES (?, ?, ?, ?, ?, ?) RETURNING id, name",
            [P.Int(1), P.Text("Alice"), P.Bool(true), P.Float(98.5), P.Text("Facilitator"), P.Bytes([10, 20, 30, 255])],
            schemas.idName,
          );
          check(insMeta.err_code === 0 && insMeta.count === 1, `§4A ${drv.label} all_writing RETURNING failed: ${insMeta.message}`);
          const insRows = outSqlRt.sql_take_decoded_rows();
          check(insRows[0].id === 1 && insRows[0].name === "Alice", `§4A ${drv.label} RETURNING row mismatch`);

          check(
            cap.raw_execute(SEAL, "INSERT INTO users (id, name, active, score, bio, avatar) VALUES (?, ?, ?, ?, ?, ?)", [
              P.Int(2),
              P.Text("Bob"),
              P.Bool(false),
              P.Float(42.0),
              P.Null(),
              P.Bytes([1, 2]),
            ]).changes === 1,
            `§4A ${drv.label} insert Bob`,
          );
          check(
            cap.raw_execute(SEAL, "INSERT INTO users (id, name, active, score, bio, avatar) VALUES (?, ?, ?, ?, ?, ?)", [
              P.Int(3),
              P.Text("Carol"),
              P.Bool(true),
              P.Float(77.25),
              P.Text("Participant"),
              P.Bytes([9]),
            ]).changes === 1,
            `§4A ${drv.label} insert Carol`,
          );

          // Composed query with space-inserting concat + when + JsonArray IN clause
          const parts = [
            { sql: "SELECT id, name, active, score, bio, avatar FROM users WHERE 1 = 1", fragments: ["SELECT id, name, active, score, bio, avatar FROM users WHERE 1 = 1"], params: [], is_empty: false },
            { sql: "AND active = ?", fragments: ["AND active = ?"], params: [P.Bool(true)], is_empty: false },
            { sql: "", fragments: [], params: [], is_empty: true },
            { sql: "AND id IN (SELECT value FROM json_each(?)) ORDER BY id ASC", fragments: ["AND id IN (SELECT value FROM json_each(?)) ORDER BY id ASC"], params: [P.JsonArray([P.Int(1), P.Int(2), P.Int(3)])], is_empty: false },
          ];
          const qSql = outSqlRt.sql_concat_sql_parts(parts);
          const qFrags = outSqlRt.sql_concat_fragments(parts);
          const qParams = outSqlRt.sql_concat_params(parts);
          const allMeta = outSqlRt.sql_query_read_all(conn.id, qSql, qFrags, qParams, schemas.user);
          check(allMeta.err_code === 0 && allMeta.count === 2, `§4A ${drv.label} composed read failed: ${allMeta.message}`);
          const activeUsers = outSqlRt.sql_take_decoded_rows();
          check(
            activeUsers[0].name === "Alice" &&
              activeUsers[0].active === true &&
              activeUsers[0].score === 98.5 &&
              activeUsers[0].bio.tag === "Some" &&
              activeUsers[0].bio.value === "Facilitator" &&
              JSON.stringify(activeUsers[0].avatar.data) === JSON.stringify([10, 20, 30, 255]) &&
              activeUsers[1].name === "Carol",
            `§4A ${drv.label} decoded UserRow fields mismatch: ${JSON.stringify(activeUsers)}`,
          );

          // NULL bio -> Option.None
          const bobMeta = outSqlRt.sql_query_read_one(
            conn.id,
            "SELECT id, name, active, score, bio, avatar FROM users WHERE id = ?",
            ["SELECT id, name, active, score, bio, avatar FROM users WHERE id = ?"],
            [P.Int(2)],
            schemas.user,
          );
          check(bobMeta.err_code === 0 && bobMeta.found === true, `§4A ${drv.label} one(Bob)`);
          const bob = outSqlRt.sql_take_decoded_one();
          check(bob.active === false && bob.bio.tag === "None", `§4A ${drv.label} Bob NULL bio must decode as None`);

          // maybe_one: 0 -> found=false, 1 -> found=true, >1 -> MultipleRows
          const m0 = outSqlRt.sql_query_read_maybe_one(conn.id, "SELECT id, name FROM users WHERE id = 999", ["SELECT id, name FROM users WHERE id = 999"], [], schemas.idName);
          check(m0.err_code === 0 && m0.found === false, `§4A ${drv.label} maybe_one 0 rows`);
          const m2 = outSqlRt.sql_query_read_maybe_one(conn.id, "SELECT id, name FROM users", ["SELECT id, name FROM users"], [], schemas.idName);
          check(m2.err_code === outSqlRt.SQL_ERR_CODE.MultipleRows && m2.count === 3, `§4A ${drv.label} maybe_one >1 rows`);

          // one: 0 -> NotFound, >1 -> MultipleRows
          const o0 = outSqlRt.sql_query_read_one(conn.id, "SELECT id, name FROM users WHERE id = 999", ["SELECT id, name FROM users WHERE id = 999"], [], schemas.idName);
          check(o0.err_code === outSqlRt.SQL_ERR_CODE.NotFound, `§4A ${drv.label} one() NotFound`);
          const o2 = outSqlRt.sql_query_read_one(conn.id, "SELECT id, name FROM users", ["SELECT id, name FROM users"], [], schemas.idName);
          check(o2.err_code === outSqlRt.SQL_ERR_CODE.MultipleRows && o2.count === 3, `§4A ${drv.label} one() MultipleRows`);

          // Scalar Int.schema convenience (`SELECT COUNT(*)`)
          const cntMeta = outSqlRt.sql_query_read_one(conn.id, "SELECT COUNT(*) FROM users", ["SELECT COUNT(*) FROM users"], [], schemas.int);
          check(cntMeta.err_code === 0 && outSqlRt.sql_take_decoded_one() === 3, `§4A ${drv.label} scalar Int.schema COUNT(*)`);
        } finally {
          outSqlRt.sql_close_conn(conn.id);
        }
      }

      // --- 4B. Runtime Smuggling Rejection + Independent `PRAGMA query_only = ON` Defense-in-Depth ---
      {
        const conn = drv.open();
        const cap = outSqlRt.sql_make_db_cap(conn.id);
        try {
          cap.raw_migrate(SEAL, baseMigrations);
          cap.raw_execute(SEAL, "INSERT INTO items (id, label) VALUES (1, 'keep')", []);

          const attacks: Array<[string, string[]]> = [
            ["DELETE FROM items", ["DELETE FROM items"]],
            ["PRAGMA query_only = OFF", ["PRAGMA query_only = OFF"]],
            ["ATTACH DATABASE ':memory:' AS x", ["ATTACH DATABASE ':memory:' AS x"]],
            ["VACUUM", ["VACUUM"]],
            ["WITH c AS (SELECT 1) DELETE FROM items", ["WITH c AS (SELECT 1) DELETE FROM items"]],
            ["SELECT id, label FROM items; DELETE FROM items", ["SELECT id, label FROM items; DELETE FROM items"]],
            ["SELECT load_extension('evil.so')", ["SELECT load_extension('evil.so')"]],
            ["SELECT ' '; DELETE FROM items; --", ["SELECT '", "'; DELETE FROM items; --"]],
            ["SELECT ' DELETE' AS label", ["SELECT '", "DELETE' AS label"]],
            ["DEL ETE FROM items", ["DEL", "ETE FROM items"]],
            ["SELECT 1 -- comment", ["SELECT 1 -- comment"]],
            ["SELECT 1 /* unclosed", ["SELECT 1 /* unclosed"]],
          ];
          for (const [sql, frags] of attacks) {
            const res = outSqlRt.sql_query_read_all(conn.id, sql, frags, [], schemas.item);
            check(
              res.err_code === outSqlRt.SQL_ERR_CODE.ReadOnlyViolation,
              `§4B ${drv.label} attack '${sql}' must fail with ReadOnlyViolation, got ${JSON.stringify(res)}`,
            );
          }

          // Direct SQLite C-engine `PRAGMA query_only = ON` check (bypassing JS lexer!)
          const roRes = outSqlRt._testExecUnderQueryOnlyPragma(conn.id, "INSERT INTO items (id, label) VALUES (99, 'pwn')");
          check(
            roRes.err_code === outSqlRt.SQL_ERR_CODE.ReadOnlyViolation,
            `§4B ${drv.label} PRAGMA query_only = ON must reject INSERT at SQLite engine level, got ${JSON.stringify(roRes)}`,
          );
          // PRAGMA query_only = OFF restored in finally -> subsequent write succeeds!
          check(cap.raw_execute(SEAL, "INSERT INTO items (id, label) VALUES (2, 'after_ro')", []).changes === 1, `§4B ${drv.label} write after query_only restore`);

          // PRAGMA query_only = ON works INSIDE an active BEGIN IMMEDIATE transaction too!
          conn.driver.execRaw("BEGIN IMMEDIATE");
          conn.driver.runWrite("INSERT INTO items (id, label) VALUES (3, 'in_tx')", []);
          const roInTx = outSqlRt._testExecUnderQueryOnlyPragma(conn.id, "DELETE FROM items");
          check(roInTx.err_code === outSqlRt.SQL_ERR_CODE.ReadOnlyViolation, `§4B ${drv.label} PRAGMA query_only inside tx`);
          conn.driver.runWrite("INSERT INTO items (id, label) VALUES (4, 'after_ro_in_tx')", []);
          conn.driver.execRaw("COMMIT");

          const cntMeta = outSqlRt.sql_query_read_one(conn.id, "SELECT COUNT(*) FROM items", ["SELECT COUNT(*) FROM items"], [], schemas.int);
          check(cntMeta.err_code === 0 && outSqlRt.sql_take_decoded_one() === 4, `§4B ${drv.label} expected 4 intact rows`);
        } finally {
          outSqlRt.sql_close_conn(conn.id);
        }
      }

      // --- 4C. Lossless Row Decoding via Real Taut-Compiled `<Type>.schema` ---
      {
        const conn = drv.open();
        const cap = outSqlRt.sql_make_db_cap(conn.id);
        try {
          cap.raw_execute(SEAL, "CREATE TABLE dec_test (id INTEGER, big_val INTEGER, neg_big INTEGER, name TEXT, flag INTEGER)", []);
          cap.raw_execute(SEAL, "INSERT INTO dec_test VALUES (1, 9007199254740993, -9007199254740993, 'ok', 2)", []);
          cap.raw_execute(SEAL, "INSERT INTO dec_test VALUES (2, -5, 50, 'neg', 1)", []);

          // Missing column -> Decode
          const rMiss = outSqlRt.sql_query_read_one(conn.id, "SELECT id FROM dec_test WHERE id = 1", ["SELECT id FROM dec_test WHERE id = 1"], [], schemas.idName);
          check(rMiss.err_code === outSqlRt.SQL_ERR_CODE.Decode, `§4C ${drv.label} missing column -> Decode`);

          // Extra unknown column -> Decode
          const rExtra = outSqlRt.sql_query_read_one(conn.id, "SELECT id, name, flag FROM dec_test WHERE id = 1", ["SELECT id, name, flag FROM dec_test WHERE id = 1"], [], schemas.idName);
          check(rExtra.err_code === outSqlRt.SQL_ERR_CODE.Decode, `§4C ${drv.label} extra column -> Decode`);

          // Wrong column type (TEXT in Int) -> Decode
          const rType = outSqlRt.sql_query_read_one(conn.id, "SELECT name AS id, name FROM dec_test WHERE id = 1", ["SELECT name AS id, name FROM dec_test WHERE id = 1"], [], schemas.idName);
          check(rType.err_code === outSqlRt.SQL_ERR_CODE.Decode, `§4C ${drv.label} type mismatch -> Decode`);

          // > 2^53-1 integer (9007199254740993) into Int -> Decode (NEVER silent precision loss!)
          const rUnsafePos = outSqlRt.sql_query_read_one(conn.id, "SELECT id, big_val FROM dec_test WHERE id = 1", ["SELECT id, big_val FROM dec_test WHERE id = 1"], [], schemas.safeInt);
          check(
            rUnsafePos.err_code === outSqlRt.SQL_ERR_CODE.Decode && rUnsafePos.message.includes("9007199254740993"),
            `§4C ${drv.label} >2^53-1 Int must return Decode, got ${JSON.stringify(rUnsafePos)}`,
          );

          // < -(2^53-1) integer (-9007199254740993) into Int -> Decode!
          const rUnsafeNeg = outSqlRt.sql_query_read_one(conn.id, "SELECT id, neg_big AS big_val FROM dec_test WHERE id = 1", ["SELECT id, neg_big AS big_val FROM dec_test WHERE id = 1"], [], schemas.safeInt);
          check(rUnsafeNeg.err_code === outSqlRt.SQL_ERR_CODE.Decode, `§4C ${drv.label} <-(2^53-1) Int must return Decode`);

          // Exact same 9007199254740993 into BigInt field -> lossless BigInt!
          const rBig = outSqlRt.sql_query_read_one(conn.id, "SELECT id, big_val FROM dec_test WHERE id = 1", ["SELECT id, big_val FROM dec_test WHERE id = 1"], [], schemas.bigId);
          check(rBig.err_code === 0, `§4C ${drv.label} BigInt lossless decode failed: ${rBig.message}`);
          const bigRow = outSqlRt.sql_take_decoded_one();
          check(bigRow.big_val === 9007199254740993n, `§4C ${drv.label} BigInt exact value mismatch: ${bigRow.big_val}`);

          // Domain invariant violation (-5 into PositiveScore 1..=10000) -> Decode!
          const rInv = outSqlRt.sql_query_read_one(conn.id, "SELECT big_val AS score FROM dec_test WHERE id = 2", ["SELECT big_val AS score FROM dec_test WHERE id = 2"], [], schemas.score);
          check(rInv.err_code === outSqlRt.SQL_ERR_CODE.Decode, `§4C ${drv.label} domain invariant violation -> Decode`);

          // Valid domain value (50 into PositiveScore 1..=10000) -> Ok!
          const rInvOk = outSqlRt.sql_query_read_one(conn.id, "SELECT neg_big AS score FROM dec_test WHERE id = 2", ["SELECT neg_big AS score FROM dec_test WHERE id = 2"], [], schemas.score);
          check(rInvOk.err_code === 0 && outSqlRt.sql_take_decoded_one().score === 50, `§4C ${drv.label} valid domain decode`);

          // Invalid Bool integer (2 instead of 0/1) -> Decode!
          const rBadBool = outSqlRt.sql_query_read_one(conn.id, "SELECT flag FROM dec_test WHERE id = 1", ["SELECT flag FROM dec_test WHERE id = 1"], [], schemas.bool);
          check(rBadBool.err_code === outSqlRt.SQL_ERR_CODE.Decode, `§4C ${drv.label} invalid Bool 2 -> Decode`);
        } finally {
          outSqlRt.sql_close_conn(conn.id);
        }
      }

      // --- 4D. Nested SAVEPOINTs, FIFO `after_commit` Promotion/Drop, `_ctx` Capture & Defect Isolation ---
      {
        const conn = drv.open();
        const cap = outSqlRt.sql_make_db_cap(conn.id);
        try {
          cap.raw_migrate(SEAL, baseMigrations);
          const fired: string[] = [];
          const fakeCtx = Object.freeze({ caps: Object.freeze({ "Std.Trace.Trace": { tag: "trace-span-77" } }) });

          const outer = cap.raw_begin_tx(SEAL);
          check(outer.err_code === 0, `§4D ${drv.label} outer begin`);
          cap.raw_execute(SEAL, "INSERT INTO items (id, label) VALUES (1, 'outer_a')", []);
          cap.raw_capture_ctx(fakeCtx, SEAL, outer.tx_id);
          outSqlRt.sql_register_after_commit(conn.id, outer.tx_id, (ctx: { caps: Record<string, { tag: string }> }) => {
            fired.push(`outer1:${ctx.caps["Std.Trace.Trace"].tag}`);
          });

          // Inner #1 rolls back -> row 2 gone, callback DROPPED
          const inner1 = cap.raw_begin_tx(SEAL);
          cap.raw_execute(SEAL, "INSERT INTO items (id, label) VALUES (2, 'inner_rolled_back')", []);
          outSqlRt.sql_register_after_commit(conn.id, inner1.tx_id, () => fired.push("MUST_NOT_RUN"));
          cap.raw_rollback_tx_if_open(SEAL, inner1.tx_id);

          // Inner #2 commits -> releases savepoint & PROMOTES callback to outer (not fired yet!)
          const inner2 = cap.raw_begin_tx(SEAL);
          cap.raw_execute(SEAL, "INSERT INTO items (id, label) VALUES (3, 'inner_committed')", []);
          cap.raw_capture_ctx(fakeCtx, SEAL, inner2.tx_id);
          outSqlRt.sql_register_after_commit(conn.id, inner2.tx_id, (ctx: { caps: Record<string, { tag: string }> }) => {
            fired.push(`inner_promoted:${ctx.caps["Std.Trace.Trace"].tag}`);
          });
          check(cap.raw_commit_tx(fakeCtx, SEAL, inner2.tx_id).err_code === 0, `§4D ${drv.label} inner2 release`);
          check(fired.length === 0, `§4D ${drv.label} promoted callback must NOT fire before outer COMMIT`);

          outSqlRt.sql_register_after_commit(conn.id, outer.tx_id, () => fired.push("outer2"));
          check(cap.raw_commit_tx(fakeCtx, SEAL, outer.tx_id).err_code === 0, `§4D ${drv.label} outer commit`);
          check(
            JSON.stringify(fired) === JSON.stringify(["outer1:trace-span-77", "inner_promoted:trace-span-77", "outer2"]),
            `§4D ${drv.label} FIFO + _ctx after_commit mismatch: ${JSON.stringify(fired)}`,
          );

          // Verify DB has rows 1 and 3 only (row 2 rolled back)
          const rAll = outSqlRt.sql_query_read_all(conn.id, "SELECT id, label FROM items ORDER BY id ASC", ["SELECT id, label FROM items ORDER BY id ASC"], [], schemas.item);
          check(rAll.err_code === 0, `§4D ${drv.label} read items`);
          const labels = outSqlRt.sql_take_decoded_rows().map((r: { label: string }) => r.label);
          check(JSON.stringify(labels) === JSON.stringify(["outer_a", "inner_committed"]), `§4D ${drv.label} nested savepoint rows: ${JSON.stringify(labels)}`);

          // Outer rollback drops promoted inner callbacks too!
          const dropped: string[] = [];
          const o2 = cap.raw_begin_tx(SEAL);
          cap.raw_execute(SEAL, "INSERT INTO items (id, label) VALUES (10, 'o2')", []);
          outSqlRt.sql_register_after_commit(conn.id, o2.tx_id, () => dropped.push("o2"));
          const i2 = cap.raw_begin_tx(SEAL);
          cap.raw_execute(SEAL, "INSERT INTO items (id, label) VALUES (11, 'i2')", []);
          outSqlRt.sql_register_after_commit(conn.id, i2.tx_id, () => dropped.push("i2"));
          cap.raw_commit_tx(fakeCtx, SEAL, i2.tx_id); // promoted to o2
          cap.raw_rollback_tx_if_open(SEAL, o2.tx_id); // rolls back BOTH & drops BOTH callbacks
          check(dropped.length === 0, `§4D ${drv.label} outer rollback must drop promoted callbacks`);

          // Escaped/closed tx handle rejected on after_commit!
          let escapedRejected = false;
          try {
            outSqlRt.sql_register_after_commit(conn.id, o2.tx_id, () => {});
          } catch {
            escapedRejected = true;
          }
          check(escapedRejected, `§4D ${drv.label} closed/escaped tx handle must be rejected by after_commit`);

          // Unexpected Defect inside after_commit: logged, tx stays COMMITTED, remaining callbacks STILL run!
          outSqlRt.resetAfterCommitDefects();
          outSqlRt.setAfterCommitDefectLogger(() => {});
          const defectOrder: string[] = [];
          const o3 = cap.raw_begin_tx(SEAL);
          cap.raw_execute(SEAL, "INSERT INTO items (id, label) VALUES (20, 'survives_defect')", []);
          outSqlRt.sql_register_after_commit(conn.id, o3.tx_id, () => {
            defectOrder.push("cb1");
            throw new Error("boom_after_commit");
          });
          outSqlRt.sql_register_after_commit(conn.id, o3.tx_id, () => defectOrder.push("cb2"));
          check(cap.raw_commit_tx(fakeCtx, SEAL, o3.tx_id).err_code === 0, `§4D ${drv.label} defect tx commit`);
          outSqlRt.setAfterCommitDefectLogger(null);
          check(JSON.stringify(defectOrder) === JSON.stringify(["cb1", "cb2"]), `§4D ${drv.label} cb2 must still run after cb1 defect`);
          check(outSqlRt.getAfterCommitDefects().length === 1, `§4D ${drv.label} defect must be logged`);
          const survived = outSqlRt.sql_query_read_one(conn.id, "SELECT COUNT(*) FROM items WHERE id = 20", ["SELECT COUNT(*) FROM items WHERE id = 20"], [], schemas.int);
          check(survived.err_code === 0 && outSqlRt.sql_take_decoded_one() === 1, `§4D ${drv.label} committed row must NOT roll back on after_commit defect`);
        } finally {
          outSqlRt.sql_close_conn(conn.id);
        }
      }

      // --- 4E. Exhaustive Per-Statement Fault Injection Inside Transaction (Fail + Defect) ---
      {
        const runTxWorkload = (conn: { id: number }, cap: ReturnType<typeof outSqlRt.sql_make_db_cap>) => {
          let hookFired = false;
          const b = cap.raw_begin_tx(SEAL);
          if (b.err_code !== 0) return { committed: false, hookFired };
          let committed = false;
          try {
            const e1 = cap.raw_execute(SEAL, "INSERT INTO items (id, label) VALUES (1, 's1')", []);
            if (e1.err_code !== 0) return { committed: false, hookFired };
            const e2 = cap.raw_execute(SEAL, "INSERT INTO items (id, label) VALUES (2, 's2')", []);
            if (e2.err_code !== 0) return { committed: false, hookFired };
            const e3 = cap.raw_execute(SEAL, "UPDATE items SET label = 's2_upd' WHERE id = 2", []);
            if (e3.err_code !== 0) return { committed: false, hookFired };
            outSqlRt.sql_register_after_commit(conn.id, b.tx_id, () => {
              hookFired = true;
            });
            const cm = cap.raw_commit_tx(null, SEAL, b.tx_id);
            if (cm.err_code !== 0) return { committed: false, hookFired };
            committed = true;
            return { committed, hookFired };
          } finally {
            if (!committed) cap.raw_rollback_tx_if_open(SEAL, b.tx_id);
          }
        };

        // Baseline: 5 statements inside tx (BEGIN, INS1, INS2, UPD, COMMIT)
        for (const faultKind of ["fail", "defect"] as const) {
          for (let failAt = 0; failAt < 5; failAt++) {
            const conn = drv.open();
            const cap = outSqlRt.sql_make_db_cap(conn.id);
            try {
              cap.raw_migrate(SEAL, baseMigrations);
              outSqlRt.setSqlFaultInjector(({ index }: { index: number }) => {
                if (index !== failAt) return null;
                return faultKind === "fail"
                  ? { fail: "DriverError", message: `fail_at_${index}` }
                  : { defect: `defect_at_${index}` };
              });
              let threw = false;
              let res = { committed: false, hookFired: false };
              try {
                res = runTxWorkload(conn, cap);
              } catch {
                threw = true;
              }
              outSqlRt.setSqlFaultInjector(null);
              if (faultKind === "defect") {
                check(threw, `§4E ${drv.label} defect@${failAt} must throw`);
              }
              check(!res.committed && !res.hookFired, `§4E ${drv.label} ${faultKind}@${failAt} must not commit or fire after_commit`);
              const cntMeta = outSqlRt.sql_query_read_one(conn.id, "SELECT COUNT(*) FROM items", ["SELECT COUNT(*) FROM items"], [], schemas.int);
              check(
                cntMeta.err_code === 0 && outSqlRt.sql_take_decoded_one() === 0,
                `§4E ${drv.label} ${faultKind}@${failAt} must leave 0 rows (atomic rollback)`,
              );
            } finally {
              outSqlRt.setSqlFaultInjector(null);
              outSqlRt.sql_close_conn(conn.id);
            }
          }
        }
      }

      // --- 4F. Migration Rollback on Invalid DDL (Must Not Record Failed Version) ---
      {
        const conn = drv.open();
        const cap = outSqlRt.sql_make_db_cap(conn.id);
        try {
          check(cap.raw_migrate(SEAL, baseMigrations).err_code === 0, `§4F ${drv.label} initial migrate`);
          const badMig = cap.raw_migrate(SEAL, [
            ...baseMigrations,
            { version: 3, name: "broken_ddl", sql: "CREATE TABLE partial_ok (x INT); THIS IS INVALID SQL;" },
          ]);
          check(badMig.err_code === outSqlRt.SQL_ERR_CODE.MigrationError, `§4F ${drv.label} invalid migration must fail`);
          const mCnt = outSqlRt.sql_query_read_one(conn.id, "SELECT COUNT(*) FROM _taut_migrations", ["SELECT COUNT(*) FROM _taut_migrations"], [], schemas.int);
          check(mCnt.err_code === 0 && outSqlRt.sql_take_decoded_one() === 2, `§4F ${drv.label} failed migration v3 must NOT be recorded`);
        } finally {
          outSqlRt.sql_close_conn(conn.id);
        }
      }

      console.log(`  [§4] Full conformance suite (CRUD, smuggling+PRAGMA query_only, lossless decode, nested SAVEPOINT+after_commit, per-stmt fault injection, migrations) on ${drv.label} (${engine}): OK`);
    }

    console.log(`\n=== Phase 6F SQL Summary (${engine}): ${passed} passed, ${failed} failed ===`);
    if (failed > 0) process.exit(1);
  } finally {
    for (const d of tmpDirs) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }
}

main().catch((err) => {
  console.error("FATAL:", err);
  process.exit(1);
});
