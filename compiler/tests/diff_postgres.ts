// taut-sql-pg: SQL guards, transactions, streams, driver adapters and the transactional outbox.
// Under Bun the outbox and the integer limits also run against a real server when Postgres is installed.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assert, check, ENGINE, mkTmp, parseBin, run, runCases, TESTS_DIR, writeFiles } from "./helpers/harness.ts";

const bin = parseBin();
const app = join(TESTS_DIR, "fixtures/postgres");
const dist = mkTmp();
const built = run(bin, ["build", "--js", app, "--out", dist]);
assert(built.status === 0, `build failed: ${built.stdout}${built.stderr}`);
const load = async (file: string): Promise<unknown> => import(pathToFileURL(join(dist, file)).href);

type Failure = { ok: false; error: { kind: string; details: unknown } };
type Result<T> = { ok: true; value: T } | Failure;
type Commit<T> = { tag: "Committed"; value: T } | { tag: "RolledBack"; value: string } | { tag: "CommitUnknown" };
type Op<A extends unknown[], T> = (target: string, ...args: A) => Promise<Result<T>>;
interface Item { id: number; label: string }

const pg = await load("App.Pg.mjs") as {
  validate(sql: string): Result<{ ok: boolean }>;
  rewrite(sql: string): Result<{ ok: true; value: [string, number] } | { ok: false }>;
  migrate: Op<[], void>;
  insert: Op<[ids: number[]], void>;
  add_docs: Op<[text: string], void>;
  items: Op<[], Item[]>;
  wide: Op<[], object[]>;
  lookup: Op<[ids: number[]], Item[]>;
  read_raw: Op<[sql: string], number[]>;
  update: Op<[id: number, to: string, holdMs: number, refuse: boolean], Commit<number>>;
  insert_returning: Op<[id: number], Commit<number>>;
  update_read_only: Op<[], Commit<number>>;
  nested_transaction: Op<[], Commit<number>>;
  pool_query_in_transaction: Op<[], Commit<number>>;
  stream: Op<[maxRows: number, maxBytes: number, take: number, idleMs: number, pauseMs: number], [rows: number, failures: unknown[]]>;
  update_with_timeout: Op<[ms: number], Commit<number>>;
};
const driver = await load("taut_pg.mjs") as typeof import("../../packages/taut-sql-pg/runtime/taut_pg.mjs");

/** The value of a success, or the short name of the failure. */
function outcome<T>(r: Result<T>): T | string {
  return r.ok ? r.value : r.error.kind.split(".").at(-1)!;
}

function same(actual: unknown, expected: unknown, message: string): void {
  const [a, e] = [JSON.stringify(actual), JSON.stringify(expected)];
  check(a === e, `${message}: expected ${e}, got ${a}`);
}

const manifest = `[package]
name = "guard"
version = "0.1.0"

[dependencies]
taut-sql-pg = { path = "${join(TESTS_DIR, "../../packages/taut-sql-pg")}", version = "0.1.0" }
`;
const guards = [
  { id: "server SQL in client code", code: "Realm", source: "realm client\nimport Std.SqlAsync\npub fn x() -> Int = 1\n" },
  {
    id: "a live server without Host",
    code: "MissingCapability",
    source: `realm server
import Std.Sql
import TautPg.Driver
pub fn x() -> Int fails Std.Sql.SqlError uses { Async } = TautPg.Driver.with_live_pg(adapter_name: "a", body: fn() => 1).await?\n`,
  },
  {
    id: "a write without Write",
    code: "MissingCapability",
    source: `realm server
import Std.Sql
import Std.SqlAsync
pub fn x() -> Int fails Std.Sql.SqlError uses { Std.SqlAsync.AsyncDb, Async } =
  Std.SqlAsync.execute(q: Std.SqlAsync.write(sql: "DELETE FROM t", params: [])).await?\n`,
  },
];
await runCases(guards, ({ code, source }) => {
  const dir = mkTmp();
  writeFiles(dir, { "taut.toml": manifest, "src/G/Main.tt": `module G.Main\n${source}` });
  const r = run(bin, ["check", "--json", dir]);
  assert(r.status !== 0 && r.stdout.includes(code), `expected ${code}, got exit ${r.status}: ${r.stdout}${r.stderr}`);
});

// The Taut validator and the driver's own guard must agree on every literal.
const readable = [
  "SELECT $$hello; TRUNCATE users; DROP TABLE x$$ AS a",
  "SELECT $tag$DELETE FROM users; nextval('seq')$tag$ AS a",
  "SELECT /* outer /* inner DELETE */ still comment */ id FROM users WHERE id = ?",
  "SELECT E'it\\'s a \\'safe\\' string; DROP TABLE x' FROM users",
  "WITH cte AS (SELECT id FROM users) SELECT id FROM cte",
  "VALUES (1, 2)",
  "TABLE users",
  "EXPLAIN SELECT id FROM users",
];
const forbidden = [
  "TRUNCATE users", "COPY users TO '/tmp/x'", "DO $$ BEGIN DELETE FROM users; END $$", "CALL my_proc()",
  "MERGE INTO users USING src ON users.id = src.id WHEN MATCHED THEN DELETE", "SET statement_timeout = 0", "RESET ALL",
  "LOCK TABLE users IN ACCESS EXCLUSIVE MODE", "GRANT ALL ON users TO public", "REVOKE ALL ON users FROM public",
  "LISTEN chan", "NOTIFY chan, 'msg'", "PREPARE p AS SELECT 1", "EXECUTE p", "DEALLOCATE p", "CLUSTER users",
  "REFRESH MATERIALIZED VIEW mv",
  ...[
    "nextval('s')", "\"nextval\"('s')", "U&\"\\006eextval\"('s')", "setval('s', 100)", "set_config('work_mem', '1GB', false)",
    "pg_notify('ch', 'x')", "pg_advisory_lock(1)", "pg_advisory_lock_shared(1)", "pg_advisory_xact_lock_shared(1)",
    "pg_logical_emit_message(true, 'p', 'msg')", "pg_sleep(10)", "pg_reload_conf()", "pg_rotate_logfile()",
    "pg_terminate_backend(123)", "pg_cancel_backend(123)", "lo_import('/etc/passwd')", "lo_export(1, '/tmp/out')",
    "dblink('conn', 'DELETE FROM u')", "dblink_exec('conn', 'DELETE FROM u')",
  ].map(call => `SELECT ${call}`),
  "SELECT u&'test'", "SELECT $$unclosed", "SELECT $tag$unclosed", "SELECT /* outer /* unclosed */ 1", "SELECT E'unclosed \\'",
  "SELECT 1; DROP TABLE users", "SELECT 1 -- comment",
];
for (const [sqls, allowed] of [[readable, true], [forbidden, false]] as const) {
  for (const sql of sqls) {
    const r = pg.validate(sql);
    check(r.ok && r.value.ok === allowed, `Taut validator: '${sql}' must be ${allowed ? "allowed" : "rejected"}`);
    check((driver.validatePgReadLiteral(sql, true) === null) === allowed, `driver guard: '${sql}' must be ${allowed ? "allowed" : "rejected"}`);
  }
}

const placeholders = [
  {
    sql: "SELECT '?', $$?$$, $tag$?$tag$, E'\\'?\\'', /* a /* ? */ */ a FROM t WHERE x = ? AND y = ?",
    expected: "SELECT '?', $$?$$, $tag$?$tag$, E'\\'?\\'', /* a /* ? */ */ a FROM t WHERE x = $1 AND y = $2",
    count: 2,
  },
  {
    sql: "SELECT a$b$ FROM t WHERE name LIKE'\\' AND data ?? 'k' AND id = ?",
    expected: "SELECT a$b$ FROM t WHERE name LIKE'\\' AND data ? 'k' AND id = $1",
    count: 1,
  },
];
for (const { sql, expected, count } of placeholders) {
  same(outcome(pg.rewrite(sql)), { ok: true, value: [expected, count] }, "Taut placeholders");
  same(driver.rewritePgPlaceholders(sql), { ok: true, sql: expected, paramCount: count }, "driver placeholders");
}
// A parameter that is cast to JSON goes through text, so that Bun and pg both send JSON and not a JSON string.
for (const [sql, expected] of [
  ["SELECT ?::jsonb, ? :: JSON, CAST(? AS jsonb), cast( $$?::jsonb$$ as jsonb)", "SELECT $1::text::jsonb, $2::text :: JSON, CAST($3::text AS jsonb), cast( $$?::jsonb$$ as jsonb)"],
  ["SELECT ?::jsonb[], ?::jsonpath, ?::int, ? AS json, '?::json'", "SELECT $1::jsonb[], $2::jsonpath, $3::int, $4 AS json, '?::json'"],
  ["SELECT $1::json, $12::text::jsonb", "SELECT $1::text::json, $12::text::jsonb"],
]) {
  const r = driver.rewritePgPlaceholders(sql, true);
  check(r.ok && r.sql === expected, `JSON parameters: ${JSON.stringify(r)}`);
}
const mixed = "SELECT * FROM t WHERE a = $1 AND b = ?";
const mixedResult = pg.rewrite(mixed);
check(mixedResult.ok && !mixedResult.value.ok && !driver.rewritePgPlaceholders(mixed).ok, "'$1' and '?' must not mix");

async function seeded(target: string, rows: number): Promise<string> {
  same(outcome(await pg.migrate(target)), undefined, `migrate ${target}`);
  same(outcome(await pg.insert(target, Array.from({ length: rows }, (_, i) => i + 1))), undefined, `insert into ${target}`);
  return target;
}

{
  const db = await seeded("concurrent", 50);
  const ids = Array.from({ length: 1000 }, (_, i) => (i % 50) + 1);
  same(outcome(await pg.lookup(db, ids)), ids.map(id => ({ id, label: `item_${id}` })), "1000 concurrent reads each get their own row");
  const joined = driver.sim_pg_query_log(db).find(sql => sql.includes("AND label"));
  check(joined?.includes("id = $1") && joined.includes("label = $2") && !joined.includes("id = $3"), `composed query numbering: ${joined}`);
}
{
  const db = await seeded("transactions", 3);
  same(outcome(await pg.update(db, 1, "new", 0, false)), { tag: "Committed", value: 1 }, "commit");
  same(outcome(await pg.update(db, 2, "new", 0, true)), { tag: "RolledBack", value: "refused" }, "refused transaction");
  same(outcome(await pg.nested_transaction(db)), "TransactionError", "nested transaction");
  same(outcome(await pg.pool_query_in_transaction(db)), "TransactionError", "pool query inside a transaction");
  same(outcome(await pg.update_read_only(db)), "ReadOnlyViolation", "write in a read transaction");
  same(outcome(await pg.read_raw(db, "SELECT nextval('s')")), "ReadOnlyViolation", "side effect in a read");
  driver.sim_pg_inject_commit_drop(db, true);
  same(outcome(await pg.update(db, 3, "new", 0, false)), { tag: "CommitUnknown" }, "connection lost during COMMIT");
  same(driver.sim_pg_pool_stats(db).quarantined, 1, "the lost connection is quarantined");
  const expected = [{ id: 1, label: "new" }, { id: 2, label: "item_2" }, { id: 3, label: "new" }];
  same(outcome(await pg.items(db)), expected, "rows after the transactions");
}
{
  const db = await seeded("isolation", 1);
  const [refused] = await Promise.all([pg.update(db, 1, "new", 30, true), pg.insert(db, [2])]);
  same(outcome(refused), { tag: "RolledBack", value: "refused" }, "refused transaction beside another write");
  same(outcome(await pg.items(db)), [{ id: 1, label: "item_1" }, { id: 2, label: "item_2" }], "a rollback keeps the other write");
  const both = await Promise.all([pg.update(db, 1, "a", 20, false), pg.update(db, 1, "b", 20, false)]);
  same(both.map(outcome), [{ tag: "Committed", value: 1 }, "TransactionError"], "conflicting updates");
}
{
  const db = await seeded("streams", 30);
  same(outcome(await pg.stream(db, 40, 10_000, 40, 5000, 0)), [30, []], "a stream within its limits");
  const limits: Array<[string, [number, number, number, number, number]]> = [
    ["max_rows", [3, 10_000, 40, 5000, 0]],
    ["max_bytes", [40, 40, 40, 5000, 0]],
    ["idle", [40, 10_000, 40, 30, 90]],
  ];
  for (const [limit, args] of limits) {
    const r = await pg.stream(db, ...args);
    check(r.ok && r.value[0] < 30 && JSON.stringify(r.value[1]).includes(limit), `stream limit ${limit}: ${JSON.stringify(r)}`);
  }
}

interface Reply { rows?: object[]; command?: string; fields?: Array<{ name: string; dataTypeID: number }> }

/** Registers a node-postgres pool whose server answers with `reply`. */
function fakeServer(reply: (sql: string) => Reply | Promise<Reply>, onRelease = () => {}) {
  const log: string[] = [];
  const destroyed: boolean[] = [];
  const target = `live_${Math.random()}`;
  driver.registerPgAdapter(target, driver.wrapNodePgPool({
    connect: async () => ({
      query: async (sql: string) => {
        log.push(sql);
        const { rows = [], ...rest } = await reply(sql);
        return { rows, rowCount: Math.max(rows.length, 1), ...rest };
      },
      release: (error?: unknown) => {
        destroyed.push(Boolean(error));
        onRelease();
      },
    }),
  }));
  return { target, log, destroyed };
}

function failWith(code: string): never {
  throw Object.assign(new Error("connection failure"), { code });
}

const commits = [
  { id: "a reset connection", reply: () => failWith("ECONNRESET"), expected: { tag: "CommitUnknown" } },
  { id: "transaction resolution unknown", reply: () => failWith("08007"), expected: { tag: "CommitUnknown" } },
  { id: "serialization failure", reply: () => failWith("40001"), expected: "TransactionError" },
  { id: "a server that rolled back instead", reply: () => ({ command: "ROLLBACK" }), expected: "TransactionError" },
  {
    id: "a pool that fails after COMMIT",
    reply: () => ({ command: "COMMIT" }),
    release: () => { throw new Error("cleanup"); },
    expected: { tag: "Committed", value: 1 },
  },
];
for (const c of commits) {
  const server = fakeServer(sql => sql === "COMMIT" ? c.reply() : {}, c.release);
  same(outcome(await pg.update(server.target, 1, "new", 0, false)), c.expected, `COMMIT answered by ${c.id}`);
  check(server.log.includes("UPDATE items SET label = $1 WHERE id = $2 AND label = $3"), `placeholders sent to the server: ${server.log}`);
  if (c.id === "a reset connection") same(server.destroyed, [true], "a reset connection is destroyed");
}

const UNSAFE = "9007199254740992";
{
  const row = (id: string): Reply => ({ rows: [{ id, label: "7" }], fields: [{ name: "id", dataTypeID: 20 }, { name: "label", dataTypeID: 25 }] });
  const safe = fakeServer(sql => sql.startsWith("SELECT") ? row("42") : {});
  same(outcome(await pg.items(safe.target)), [{ id: 42, label: "7" }], "BIGINT text is a number and TEXT stays text");
  check(safe.log.some(sql => sql.includes("READ ONLY")), `reads run in a read-only transaction: ${safe.log}`);
  const unsafe = fakeServer(sql => sql.startsWith("INSERT") ? row(UNSAFE) : {});
  same(outcome(await pg.insert_returning(unsafe.target, 1)), "Decode", "a BIGINT outside the safe range");
  check(unsafe.log.includes("ROLLBACK") && !unsafe.log.includes("COMMIT"), `an undecodable row rolls back: ${unsafe.log}`);
}
// A read sends its COMMIT along, but only once its transaction is open.
{
  const read = async (answer: (sql: string) => unknown) => {
    const log: string[] = [];
    const client = { pipeline: true, release() {}, query: (sql: string) => { log.push(sql); return answer(sql) as Promise<unknown>; } };
    const { queryRead } = await driver.wrapNodePgPool({ connect: async () => client }).connect();
    const got = await queryRead!("SELECT 1", []).then((r: { rows: unknown[] }) => r.rows, (e: Error) => e.message);
    return [got, log];
  };
  const fine = async () => ({ rows: [1] });
  const refuse = async (sql: string) => { throw new Error(`no ${sql}`); };
  const begin = "BEGIN TRANSACTION READ ONLY";
  same(await read(fine), [[1], [begin, "SELECT 1", "COMMIT"]], "a read in its own transaction");
  same(await read(refuse), [`no ${begin}`, [begin]], "a transaction that does not open");
  same(await read((sql) => sql.startsWith("SELECT") ? refuse(sql) : fine()), ["no SELECT 1", [begin, "SELECT 1", "COMMIT"]], "a query that fails");
  same(await read((sql) => { if (sql.startsWith("SELECT")) throw new Error("not sent"); return fine(); }), ["not sent", [begin, "SELECT 1", "COMMIT"]], "a query that the driver refuses");
}
// Rows reach the schema as the driver made them, without JSON text in between.
const AT = "2026-01-02T03:04:05.000Z";
const filled = { id: 1, note: "n", score: 1.5, done: true, big: 7, raw: { data: [0, 255] }, tags: ["a", "b"], at: AT, doc: { status: { tag: "Closed", value: 2 }, count: 2, note: "d" } };
const empty = { ...filled, id: 2, note: null, score: null, done: null, big: null, raw: { data: [] }, tags: [], doc: { status: { tag: "Open" }, count: 0, note: null } };
const option = (value: unknown) => value === null ? { tag: "None" } : { tag: "Some", value };
/** `row` as an exported function returns it to JavaScript. */
const shown = (row: typeof filled | typeof empty) => ({
  ...row, note: option(row.note), score: option(row.score), done: option(row.done), big: option(row.big), doc: { ...row.doc, note: option(row.doc.note) },
});
{
  const fields = [{ name: "id", dataTypeID: 20 }, { name: "big", dataTypeID: 20 }];
  const stored = { ...filled, id: "1", big: "7", raw: Buffer.from([0, 255]), at: new Date(AT) };
  const answer = (row: object) => fakeServer(sql => sql.startsWith("SELECT") ? { rows: [row], fields } : {});
  same(outcome(await pg.wide(answer(stored).target)), [shown(filled)], "a row with every column set");
  same(outcome(await pg.wide(answer({ ...stored, ...empty, id: "2", raw: Buffer.alloc(0) }).target)), [shown(empty)], "a row with every nullable column NULL");
  const refused: Array<[string, object]> = [
    ["NaN in a nullable column", { score: NaN }],
    ["infinity in a nullable column", { score: Infinity }],
    ["NULL in a required column", { at: null }],
    ["a document that breaks its invariant", { doc: { ...filled.doc, count: 3 } }],
    ["a nullable BIGINT outside the safe range", { big: UNSAFE }],
  ];
  for (const [id, change] of refused) same(outcome(await pg.wide(answer({ ...stored, ...change }).target)), "Decode", id);
}
// The wait for BEGIN cannot be cut short, but its transaction must not stay open.
for (const { slow, ms, destroyed } of [{ slow: "BEGIN", ms: 60, destroyed: false }, { slow: "UPDATE", ms: 1500, destroyed: true }]) {
  const server = fakeServer(sql => sql.startsWith(slow) ? new Promise(resolve => setTimeout(resolve, ms, {})) : {});
  const start = performance.now();
  const error = await pg.update_with_timeout(server.target, 30).catch((e: unknown) => e);
  const elapsed = performance.now() - start;
  check(error instanceof Error && elapsed < 1000, `a timeout during ${slow} must end the call at once, took ${elapsed} ms: ${String(error)}`);
  same(server.destroyed, [destroyed], `connections destroyed by a timeout during ${slow}`);
  check((destroyed || server.log.includes("ROLLBACK")) && !server.log.includes("COMMIT"), `a timeout during ${slow}: ${server.log}`);
}
{
  let sent = 0;
  const server = fakeServer((sql) => {
    const count = Number(/^FETCH (\d+)/.exec(sql)?.[1] ?? 0);
    return { rows: Array.from({ length: count }, () => ({ id: ++sent, label: "row" })) };
  });
  const r = await pg.stream(server.target, 3, 10_000, 1, 5000, 0);
  check(r.ok && r.value[0] === 1 && sent <= 4, `a stream must not fetch past max_rows: sent ${sent}, ${JSON.stringify(r)}`);
  check(server.log.some(sql => sql.startsWith("CLOSE ")), `an abandoned cursor is closed: ${server.log}`);
}
{
  const server = fakeServer(() => ({}));
  same(outcome(await pg.migrate(server.target)), undefined, "live migration");
  const steps = server.log.join("\n");
  check(/pg_advisory_lock\([^]*CREATE TABLE items[^]*pg_advisory_unlock\(/.test(steps), `migrations hold the advisory lock: ${steps}`);
}
{
  let closed = false;
  const withTypes = { count: 1, command: "SELECT", columns: [{ name: "id", type: 20 }, { name: "label", type: 25 }] };
  const answers = [
    { rows: Object.assign([{ id: "42", label: "7" }], withTypes), expected: [{ id: 42, label: "7" }] },
    { rows: Object.assign([{ id: UNSAFE, label: "7" }], withTypes), expected: "Decode" },
    { rows: [{ id: "42", label: "01234" }], expected: [{ id: 42, label: "01234" }] },
    { rows: [{ id: UNSAFE, label: "a" }], expected: "Decode" },
  ];
  for (const { rows, expected } of answers) {
    const connection = {
      unsafe: async (sql: string) => sql.startsWith("SELECT") ? rows : [],
      release: async () => {},
      close: async () => { closed = true; },
    };
    const adapter = driver.wrapBunSql({ reserve: async () => connection });
    driver.registerPgAdapter("live_bun", adapter);
    same(outcome(await pg.items("live_bun")), expected, `Bun.SQL rows ${JSON.stringify(rows)}`);
    closed = false;
    await (await adapter.connect()).release(true);
    check(closed, "a quarantined Bun.SQL connection must be closed");
  }
}

interface Row { id: number; trace_ctx: { tag: "Some"; value: string } | { tag: "None" }; attempts: number; fencing_token: number }
type Outbox = {
  migrate: Op<[], void>;
  order: Op<[refuse: boolean], unknown>;
  enqueue: Op<[maxRetries: number, nowMs: number], unknown>;
  counts: Op<[], [orders: number, events: number]>;
  claim: Op<[worker: string, afterMs: number], Row[]>;
  ack: Op<[id: number, worker: string, token: number, afterMs: number], string>;
  reject: Op<[id: number, worker: string, token: number, afterMs: number], unknown>;
  dedup: Op<[], string>;
  dead_letters: Op<[], Array<{ outbox_id: number; attempts: number; last_error: string }>>;
};
const outboxModule = await load("App.Outbox.mjs") as Record<string, Outbox[keyof Outbox]> & { pg_dedup_refused: Op<[], Commit<number>> };
const operations = ["migrate", "order", "enqueue", "counts", "claim", "ack", "reject", "dedup", "dead_letters"] as const;
const outboxOn = (engine: "pg" | "sqlite") =>
  Object.fromEntries(operations.map(name => [name, outboxModule[`${engine}_${name}`]])) as Outbox;

/** One order with three events: delivered after a crash, poisoned, and lost by every worker. Times are ms after the enqueue. */
async function outboxScenario(engine: "pg" | "sqlite", db: string): Promise<void> {
  const box = outboxOn(engine);
  const expect = async (actual: Promise<Result<unknown>>, expected: unknown, message: string) =>
    same(outcome(await actual), expected, `outbox on ${db}: ${message}`);
  const claim = async (worker: string, afterMs: number): Promise<Row[]> => {
    const r = await box.claim(db, worker, afterMs);
    assert(r.ok, `outbox on ${db}: claim failed: ${JSON.stringify(r)}`);
    return r.value;
  };
  await expect(box.migrate(db), undefined, "migrate");
  await box.order(db, true);
  await expect(box.counts(db), [0, 0], "a refused order leaves no events");
  // A real sequence does not reuse the numbers of a refused transaction.
  const [a, b, c] = db.startsWith("live") ? [4, 5, 6] : [1, 2, 3];
  await expect(box.order(db, false), engine === "pg" ? { tag: "Committed", value: [a, b, c] } : [a, b, c], "order with three events");
  await expect(box.order(db, false), engine === "pg" ? "ConstraintViolation" : "Aborted", "the same order again");
  for (const [retries, now] of [[0, 1], [21, 1], [1, -1]] as const) {
    await expect(box.enqueue(db, retries, now), engine === "pg" ? "DriverError" : "Aborted", `retry limit ${retries} at ${now}`);
  }
  await expect(box.counts(db), [1, 3], "rejected writes leave no events");

  const first = await claim("w", 0);
  const traces = [[a, { tag: "Some", value: "00-trace-01" }], [b, { tag: "None" }], [c, { tag: "None" }]];
  same(first.map(r => [r.id, r.trace_ctx]), traces, `first claim on ${db}`);
  same(await claim("other", 500), [], `leased events on ${db} are not claimed twice`);
  if (engine === "pg") await expect(outboxModule.pg_dedup_refused(db), { tag: "RolledBack", value: "refused" }, "refused delivery");
  await expect(box.dedup(db), "ProcessOnce", "first delivery");
  await expect(box.ack(db, a, "w", first[0]!.fencing_token, 1500), "AckRejectedStaleLease", "ack after the lease");

  // The same worker name claims again, so only the fencing token tells the claims apart.
  const second = await claim("w", 1500);
  same(second.map(r => [r.id, r.attempts]), [[a, 2], [b, 2], [c, 2]], `reclaim on ${db}`);
  await expect(box.dedup(db), "AlreadyProcessed", "second delivery");
  await expect(box.ack(db, a, "w", first[0]!.fencing_token, 1510), "AckRejectedStaleLease", "ack with the old token");
  await expect(box.reject(db, b, "w", first[1]!.fencing_token, 1510), { tag: "FailureIgnored" }, "failure with the old token");
  await expect(box.ack(db, a, "other", second[0]!.fencing_token, 1510), "AckRejectedStaleLease", "ack by another worker");
  await expect(box.ack(db, a, "w", second[0]!.fencing_token, 1520), "AckAccepted", "ack");
  const retry = { tag: "ScheduleRetry", next_attempts: 2, available_at_ms: 1798540801800 };
  await expect(box.reject(db, b, "w", second[1]!.fencing_token, 1600), retry, "failure");

  same(await claim("w", 1700), [], `backoff on ${db}`);
  const third = await claim("w", 2600);
  same(third.map(r => [r.id, r.attempts]), [[b, 3]], `the last retry on ${db}`);
  await expect(box.reject(db, b, "w", third[0]!.fencing_token, 2700), { tag: "MoveToDlq", final_attempts: 3 }, "last failure");
  const dead = await box.dead_letters(db);
  same(dead.ok && dead.value.map(r => [r.outbox_id, r.attempts]), [[c, 2], [b, 3]], `dead letters on ${db}`);
  same(await claim("w", 1_000_000), [], `nothing is left on ${db}`);
}
await outboxScenario("sqlite", join(mkTmp(), "outbox.db"));
await outboxScenario("pg", "outbox");
{
  const db = "outbox_crash";
  const box = outboxOn("pg");
  await box.migrate(db);
  driver.sim_pg_inject_statement_crash(db, 2);
  same(outcome(await box.order(db, false)), "DriverError", "connection lost between two statements");
  same(outcome(await box.counts(db)), [0, 0], "a half-sent order leaves nothing");
}

const missing = ["initdb", "pg_ctl"].filter(tool => spawnSync("which", [tool]).status !== 0);
if (missing.length) check(process.env.TAUT_REQUIRE_POSTGRES !== "1", `Postgres is required but ${missing} is missing`);
else if (ENGINE === "bun") {
  const data = mkTmp("taut_pg_");
  const socket = mkTmp("taut_pg_socket_");
  const init = run("initdb", ["-D", data, "--auth=trust", "--no-locale", "--encoding=UTF8", "-U", "postgres", "--no-sync"]);
  assert(init.status === 0, `initdb: ${init.stderr}`);
  const started = run("pg_ctl", ["-D", data, "-w", "-l", join(data, "log"), "-o", `-k ${socket} -h '' -p 54398 -F`, "start"]);
  try {
    assert(started.status === 0, `pg_ctl: ${started.stdout}${started.stderr}`);
    const { SQL } = await import("bun");
    const connect = (database: string) => new SQL({ path: `${socket}/.s.PGSQL.54398`, username: "postgres", database });
    const sql = connect("postgres");
    driver.registerPgAdapter("live_server", driver.wrapBunSql(sql));
    try {
      await sql.unsafe("CREATE DATABASE outbox");
      const outbox = connect("outbox");
      driver.registerPgAdapter("live_outbox", driver.wrapBunSql(outbox));
      await outboxScenario("pg", "live_outbox");
      await outbox.close();
      const migrations = await Promise.all([pg.migrate("live_server"), pg.migrate("live_server")]);
      same(migrations.map(outcome), [undefined, undefined], "two processes may migrate one server at once");
      const id = Number.MAX_SAFE_INTEGER;
      await pg.insert("live_server", [id]);
      same(outcome(await pg.items("live_server")), [{ id, label: `item_${id}` }], "largest safe BIGINT");
      await sql.unsafe(`INSERT INTO items VALUES (${UNSAFE}, 'unsafe')`);
      same(outcome(await pg.items("live_server")), "Decode", "BIGINT outside the safe range");
      await sql.unsafe("CREATE TABLE wide (id BIGINT, note TEXT, score FLOAT8, done BOOL, big BIGINT, raw BYTEA, tags TEXT[], at TIMESTAMPTZ, doc JSONB)");
      const values = (row: typeof filled | typeof empty) => [row.id, row.note, row.score, row.done, row.big, Buffer.from(row.raw.data), `{${row.tags}}`, row.at, JSON.stringify(row.doc)];
      for (const row of [filled, empty]) await sql.unsafe("INSERT INTO wide VALUES ($1, $2, $3, $4, $5, $6, $7::text[], $8, ($9::text)::jsonb)", values(row));
      same(outcome(await pg.wide("live_server")), [shown(filled), shown(empty)], "columns of every kind");
      await sql.unsafe("CREATE TABLE docs (id INT GENERATED ALWAYS AS IDENTITY, doc JSONB, note JSON, raw TEXT)");
      await pg.add_docs("live_server", '{"a":[1,"?"]}');
      same((await sql.unsafe("SELECT jsonb_typeof(doc) AS doc, json_typeof(note) AS note, raw FROM docs ORDER BY id")).map((row: Record<string, string>) => [row.doc, row.note, row.raw]),
        [["object", "object", '{"a":[1,"?"]}'], ["array", "array", '[1,"x",["y"]]']], "JSON parameters are JSON in Postgres");
      await sql.unsafe("UPDATE wide SET score = 'NaN'");
      same(outcome(await pg.wide("live_server")), "Decode", "a stored NaN");
    } finally {
      await sql.close();
    }
  } finally {
    run("pg_ctl", ["-D", data, "-m", "immediate", "stop"]);
  }
}
