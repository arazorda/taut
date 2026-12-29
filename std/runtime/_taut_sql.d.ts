// Strict TypeScript declarations for `_taut_sql.mjs` (Portable SQLite Runtime — Phase 6F).

export declare const SQL_ERR_CODE: Readonly<{
  readonly Ok: 0;
  readonly ReadOnlyViolation: 1;
  readonly SyntaxError: 2;
  readonly ConstraintViolation: 3;
  readonly Decode: 4;
  readonly NotFound: 5;
  readonly MultipleRows: 6;
  readonly TransactionError: 7;
  readonly MigrationTampered: 8;
  readonly MigrationMissing: 9;
  readonly MigrationError: 10;
  readonly DriverError: 11;
}>;

export type SqlErrCode = (typeof SQL_ERR_CODE)[keyof typeof SQL_ERR_CODE];

export interface SqlValidationResult {
  readonly ok: boolean;
  readonly code: SqlErrCode;
  readonly message: string;
}

export interface SqlOpenResult {
  readonly err_code: number;
  readonly message: string;
  readonly conn_id: number;
}

export interface SqlQueryResult {
  readonly err_code: number;
  readonly message: string;
  readonly row_count?: number;
  readonly found?: boolean;
  readonly changes?: number;
  readonly last_insert_rowid?: number;
}

export interface SqlPendingTx {
  readonly conn_id: number;
  readonly tx_id: number;
}

export interface SqlSimStep {
  readonly op: string;
  readonly key: string;
  readonly sql?: string;
}

export interface SqlAfterCommitDefect {
  readonly conn_id: number;
  readonly tx_id: number;
  readonly error: unknown;
}

export interface DurableObjectSqlCursor {
  readonly columnNames: readonly string[];
  readonly rowsRead: number;
  readonly rowsWritten: number;
  toArray(): Record<string, unknown>[];
  one(): Record<string, unknown>;
  [Symbol.iterator](): Iterator<Record<string, unknown>>;
}

export interface DurableObjectSqlStorage {
  readonly databaseSize: number;
  exec(query: string, ...bindings: unknown[]): DurableObjectSqlCursor;
  close?(): void;
}

export interface SqlDbCap {
  raw_conn_id(tok: unknown): number;
  raw_is_sim(tok: unknown): boolean;
  raw_begin_tx(tok: unknown): SqlQueryResult;
  raw_commit_tx(tok: unknown, txId: number): SqlQueryResult;
  raw_rollback_tx(tok: unknown, txId: number): SqlQueryResult;
  raw_exec_ddl(tok: unknown, sql: string): SqlQueryResult;
  raw_exec_write(tok: unknown, sql: string, params: readonly unknown[]): SqlQueryResult;
  raw_query_all_json(tok: unknown, sql: string, params: readonly unknown[]): { readonly err_code: number; readonly message: string; readonly json: string };
}

export type SqliteEngineKind = "bun:sqlite" | "node:sqlite" | "durable-object" | "none";

export declare function sha256Hex(input: string | Uint8Array): string;
export declare function validateSqlReadLiteral(lit: string, requireLeadingReadKw?: boolean): SqlValidationResult;
export declare function validateSqlReadFragment(lit: string): SqlValidationResult;
export declare function validateSqlReadQuery(lit: string): SqlValidationResult;
export declare function validateSqlWriteLiteral(lit: string): SqlValidationResult;
export declare function sql_concat_sql_parts(parts: readonly string[]): string;
export declare function sql_concat_fragments(parts: readonly unknown[]): unknown[];
export declare function sql_concat_params(parts: readonly unknown[]): unknown[];
export declare function detectSqliteEngine(): SqliteEngineKind;
export declare function createDurableObjectSqlStorage(path?: string): DurableObjectSqlStorage;
export declare function sql_push_pending_tx(conn_id: number, tx_id: number): void;
export declare function sql_take_pending_tx(): SqlPendingTx | null;
export declare function registerDurableObjectBinding(name: string, sqlStorage: DurableObjectSqlStorage): void;
export declare function unregisterDurableObjectBinding(name: string): void;
export declare function setPendingFilePath(path: string): void;
export declare function setPendingDurableObjectBinding(name: string): void;
export declare function setPendingSimDbKey(dbKey: string): void;
export declare function getSimSqlSteps(): readonly SqlSimStep[];
export declare function resetSimSqlSteps(): void;
export declare function setSimSqlStepListener(fn: ((step: SqlSimStep) => void) | null): void;
export declare function setSqlFaultInjector(fn: ((op: string, info: unknown) => unknown) | null): void;
export declare function getAfterCommitDefects(): readonly SqlAfterCommitDefect[];
export declare function resetAfterCommitDefects(): void;
export declare function setAfterCommitDefectLogger(fn: ((defect: SqlAfterCommitDefect) => void) | null): void;
export declare function sql_open_memory(): SqlOpenResult;
export declare function sql_open_file_pending(): SqlOpenResult;
export declare function sql_open_do_pending(): SqlOpenResult;
export declare function sql_open_sim_pending(): SqlOpenResult;
export declare function sql_close_conn(conn_id: number): void;
export declare function sql_configure_file_path(path: string): void;
export declare function sql_configure_do_binding(binding_name: string): void;
export declare function sql_configure_sim_key(db_key: string): void;
export declare function sql_make_db_cap(conn_id: number): SqlDbCap;
export declare function sql_rollback_tx_if_open_direct(conn_id: number, tx_id: number): void;
export declare function sql_register_after_commit(conn_id: number, tx_id: number, cb: () => void): SqlQueryResult;
export declare function sql_query_read_all(
  conn_id: number,
  sql: string,
  fragments: readonly unknown[],
  params: readonly unknown[],
  row_schema: unknown,
): SqlQueryResult;
export declare function sql_query_write_all(
  conn_id: number,
  sql: string,
  params: readonly unknown[],
  row_schema: unknown,
): SqlQueryResult;
export declare function sql_take_decoded_rows<T = unknown>(): T[];
export declare function sql_query_read_maybe_one(
  conn_id: number,
  sql: string,
  fragments: readonly unknown[],
  params: readonly unknown[],
  row_schema: unknown,
): SqlQueryResult;
export declare function sql_query_read_one(
  conn_id: number,
  sql: string,
  fragments: readonly unknown[],
  params: readonly unknown[],
  row_schema: unknown,
): SqlQueryResult;
export declare function sql_take_decoded_one<T = unknown>(): T | null;
export declare function _testExecUnderQueryOnlyPragma(conn_id: number, sql: string): SqlQueryResult;
export declare function _testOpenDriverConnection(driverKind: string, opts?: Record<string, unknown>): SqlOpenResult;
