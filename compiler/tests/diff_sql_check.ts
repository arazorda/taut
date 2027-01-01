// taut-sql-check: queries checked against migrations, with honest reports about nullability.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, mkTmp, REPO_ROOT, run, runCases } from "./helpers/harness.ts";

type Status = "Verified" | "PartialNullability" | "Error";
interface Column { type: string; nullable: boolean }
interface Report {
  ok: boolean;
  status: Status;
  queries: Array<{ status: Status; variants: Array<{ status: Status; errors: string[]; uncertainties: string[] }> }>;
}
const checker = join(REPO_ROOT, "packages/taut-sql-check/bin/taut_sql_check.mjs");
const { verifySqlManifest } = await import(checker) as { verifySqlManifest: (manifest: object) => Report };

const migrations = [
  { version: 1, name: "users", sql: "CREATE TABLE users (id INTEGER PRIMARY KEY NOT NULL, email TEXT NOT NULL, bio TEXT);" },
  { version: 2, name: "orders", sql: "CREATE TABLE orders (id INTEGER PRIMARY KEY NOT NULL, user_id INTEGER NOT NULL, status TEXT NOT NULL);" },
  { version: 3, name: "codes", sql: "CREATE TABLE codes (code TEXT PRIMARY KEY);" },
];
const int: Column = { type: "Int", nullable: false };
const text: Column = { type: "Text", nullable: false };

interface Query {
  id: string;
  sql: string;
  row?: Record<string, Column>;
  params?: string[];
  branches?: Array<{ name: string; sql: string; params: string[] }>;
  /** The status of each `when` variant. */
  expected: Status[];
  message?: string;
}
const joined = "ON orders.user_id = users.id";
const queries: Query[] = [
  {
    id: "every combination of optional parts",
    sql: "SELECT id, email, bio FROM users WHERE id = ?",
    row: { id: int, email: text, bio: { type: "Text", nullable: true } },
    params: ["Int"],
    branches: [{ name: "email", sql: "AND email = ?", params: ["Text"] }, { name: "limit", sql: "LIMIT ?", params: ["Int"] }],
    expected: ["Verified", "Verified", "Verified", "Verified"],
  },
  { id: "the kept side of a LEFT JOIN", sql: `SELECT users.id FROM users LEFT JOIN orders ${joined}`, row: { id: int }, expected: ["Verified"] },
  ...([
    ["a nullable column", "SELECT bio AS value FROM users"],
    ["a TEXT primary key", "SELECT code AS value FROM codes"],
    ["an aliased LEFT JOIN", "SELECT o.status AS value FROM users u LEFT JOIN orders o ON o.user_id = u.id"],
    ["an unaliased LEFT JOIN", `SELECT orders.status AS value FROM users LEFT JOIN orders ${joined}`],
    ["a schema-qualified LEFT JOIN", "SELECT o.status AS value FROM main.users u LEFT JOIN main.orders o ON o.user_id = u.id"],
    ["the left side of a RIGHT JOIN", `SELECT users.email AS value FROM users RIGHT JOIN orders ${joined}`],
    ["a FULL JOIN", `SELECT users.email AS value FROM users FULL JOIN orders ${joined}`],
    ["a LEFT JOIN of a subquery", "SELECT s.status AS value FROM users u LEFT JOIN (SELECT user_id, status FROM orders) s ON s.user_id = u.id"],
    ["a LEFT JOIN in a CTE", `WITH j AS (SELECT orders.status FROM users LEFT JOIN orders ${joined}) SELECT status AS value FROM j`],
    ["a scalar subquery", "SELECT (SELECT o.status FROM orders o WHERE o.user_id = u.id LIMIT 1) AS value FROM users u"],
  ] as const).map(([id, sql]): Query => ({ id, sql, row: { value: text }, expected: ["PartialNullability"] })),
  { id: "an expression", sql: "SELECT (id + 1) AS next FROM users", row: { next: int }, expected: ["PartialNullability"], message: "dynamic" },
  { id: "a missing column", sql: "SELECT id FROM users", row: { ghost: text }, expected: ["Error"], message: "Missing column" },
  { id: "a wrong column type", sql: "SELECT email FROM users", row: { email: int }, expected: ["Error"], message: "Type mismatch" },
  { id: "too few parameters", sql: "SELECT id FROM users WHERE id = ?", row: { id: int }, expected: ["Error"], message: "Parameter count mismatch" },
  {
    id: "one broken optional part",
    sql: "SELECT id FROM users WHERE 1 = 1",
    row: { id: int },
    branches: [{ name: "ghost", sql: "AND ghost = ?", params: ["Int"] }],
    expected: ["Verified", "Error"],
  },
  { id: "a write in a read", sql: "DELETE FROM users WHERE id = ?", params: ["Int"], expected: ["Error"] },
];
const manifestOf = ({ id, sql, row, params = [], branches = [] }: Query): object =>
  ({ migrations, queries: [{ id, mode: "read", sql, params, when_branches: branches, row_schema: row }] });

await runCases(queries, (q) => {
  const report = verifySqlManifest(manifestOf(q));
  const { variants } = report.queries[0]!;
  const statuses = variants.map(v => v.status);
  if (statuses.join() !== q.expected.join() || report.ok !== !q.expected.includes("Error")) {
    throw new Error(`expected ${q.expected}, got ${JSON.stringify(report)}`);
  }
  const messages = variants.flatMap(v => [...v.errors, ...v.uncertainties]).join("\n");
  if (!messages.includes(q.message ?? "")) throw new Error(`expected "${q.message}" in: ${messages}`);
});

const partial = join(mkTmp(), "manifest.json");
writeFileSync(partial, JSON.stringify(manifestOf(queries.find(q => q.id === "a nullable column")!)));
for (const [flags, exit] of [[[], 0], [["--strict"], 1]] as const) {
  const r = run(process.execPath, [checker, partial, "--json", ...flags]);
  check(r.status === exit && JSON.parse(r.stdout).status === "PartialNullability", `CLI ${flags}: exit ${r.status} ${r.stdout}${r.stderr}`);
}
