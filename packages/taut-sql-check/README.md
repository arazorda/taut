# `taut-sql-check` — Honest External SQLite DDL & Query Verifier

Zero-dependency (`0` npm deps, `0 B` `libsqlite3` in `tautc`) external CLI and
programmatic verifier for Taut SQLite query manifests.

## What It Verifies Honestly
1. **Migrations:** Applies `migrations[]` in order against a fresh `:memory:` SQLite database (`bun:sqlite` on Bun, `node:sqlite` on Node 22+).
2. **`Sql.when` Branch Enumeration:** Enumerates all `2^k` combinations of `when_branches[]` (capped honestly with explicit `truncated` flagging) and runs real SQLite `PREPARE` on every variant.
3. **Parameters & Schema:** Checks `?` parameter counts, column existence, and declared SQLite type affinities against `row_schema`.
4. **Honest Uncertainty Reporting (`Verified | PartialNullability | Error`):** Never fabricates false certainty on SQLite dynamic expressions, nullable columns mapped to non-nullable schema fields, or `LEFT`/`RIGHT`/`FULL JOIN` outer-join nullability.

## Usage
```bash
bun run packages/taut-sql-check/bin/taut_sql_check.mjs manifest.json --json
node packages/taut-sql-check/bin/taut_sql_check.mjs manifest.json --json --strict
```
