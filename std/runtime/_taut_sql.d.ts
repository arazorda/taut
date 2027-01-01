// Declarations for `_taut_sql.mjs`, the SQLite runtime of `Std.Sql`.

export declare const SQL_ERR_CODE: Readonly<{
  Ok: 0;
  ReadOnlyViolation: 1;
  SyntaxError: 2;
  ConstraintViolation: 3;
  Decode: 4;
  NotFound: 5;
  MultipleRows: 6;
  TransactionError: 7;
  MigrationTampered: 8;
  MigrationMissing: 9;
  MigrationError: 10;
  DriverError: 11;
}>;
export type SqlErrCode = (typeof SQL_ERR_CODE)[keyof typeof SQL_ERR_CODE];

/** `err_code` 0 means success; otherwise the fields next to `message` are empty. */
export interface SqlStatus {
  readonly err_code: SqlErrCode;
  readonly message: string;
}
export type SqlOpenResult = SqlStatus & { readonly conn_id: number };
export type SqlTxResult = SqlStatus & { readonly tx_id: number; readonly conn_id: number };
export type SqlExecuteResult = SqlStatus & { readonly changes: number };
/** `detail_int` is the version of the migration that failed, or 0. */
export type SqlDetailResult = SqlStatus & { readonly detail_int: number };
export type SqlRowsResult = SqlStatus & { readonly count: number };
export type SqlOneResult = SqlRowsResult & { readonly found: boolean };

/** Compiled code passes `{ _tag, _0 }` with the index of the constructor; a JS host writes `{ tag, value }`. */
export type SqlParam =
  | { readonly _tag: number; readonly _0?: unknown }
  | { readonly tag: "Null" }
  | { readonly tag: "Int" | "Float"; readonly value: number }
  | { readonly tag: "Text"; readonly value: string }
  | { readonly tag: "Bool"; readonly value: boolean }
  | { readonly tag: "Bytes"; readonly value: Uint8Array | { readonly data: ArrayLike<number> } }
  | { readonly tag: "JsonArray"; readonly value: readonly SqlParam[] };
export interface SqlPart {
  readonly sql: string;
  readonly fragments: readonly string[];
  readonly params: readonly SqlParam[];
  readonly is_empty: boolean;
}
export interface SqlMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}
export interface SqlRowSchema {
  _decode(row: unknown):
    | { readonly ok: true; readonly value: unknown }
    | {
        readonly ok: false;
        readonly errors: readonly { readonly path: readonly string[]; readonly kind: string; readonly message: string }[];
      };
}

/** The `Db` capability; the first argument seals it to `Std.Sql`. */
export interface SqlDbCap {
  raw_conn_id(tok: unknown): number;
  raw_write_conn_id(tok: unknown): number;
  raw_capture_ctx(ctx: unknown, tok: unknown, txId: number): void;
  raw_begin_tx(tok: unknown): SqlTxResult;
  raw_commit_tx(ctx: unknown, tok: unknown, txId: number): SqlDetailResult;
  raw_rollback_tx_if_open(tok: unknown, txId: number): void;
  raw_execute(tok: unknown, sql: string, params: readonly SqlParam[]): SqlExecuteResult;
  raw_migrate(tok: unknown, migrations: readonly SqlMigration[]): SqlDetailResult;
}

/** The part of a Durable Object's `ctx.storage.sql` that the driver uses. */
export interface DurableObjectSqlStorage {
  exec(query: string, ...bindings: unknown[]): DurableObjectSqlCursor;
}
export interface DurableObjectSqlCursor {
  readonly rowsWritten: number;
  toArray(): Record<string, unknown>[];
}

export interface SqlSimStep {
  readonly op: string;
  readonly key: string;
  readonly kind: "read" | "write";
  readonly sql: string;
  readonly txDepth: number;
}
export interface SqlStatement {
  readonly index: number;
  readonly kind: "read" | "write";
  readonly sql: string;
  readonly txDepth: number;
}
export type SqlFault =
  | { readonly fail: Exclude<keyof typeof SQL_ERR_CODE, "Ok">; readonly message?: string }
  | { readonly defect: string };

export declare function sha256Hex(input: string | Uint8Array): string;

/** Why the text may not be used in `Sql.read`, or null. */
export declare function validateSqlReadFragment(sql: string): string | null;
export declare function validateSqlReadQuery(sql: string): string | null;

export declare function sql_concat_sql_parts(parts: readonly SqlPart[]): string;
export declare function sql_concat_fragments(parts: readonly SqlPart[]): string[];
export declare function sql_concat_params(parts: readonly SqlPart[]): SqlParam[];

export declare function registerDurableObjectBinding(name: string, sqlStorage: DurableObjectSqlStorage): void;
export declare function unregisterDurableObjectBinding(name: string): void;
export declare function sql_configure_file_path(path: string): void;
export declare function sql_configure_do_binding(bindingName: string): void;
export declare function sql_configure_sim_key(dbKey: string): void;
export declare function sql_open_memory(): SqlOpenResult;
export declare function sql_open_file_pending(): SqlOpenResult;
export declare function sql_open_do_pending(): SqlOpenResult;
export declare function sql_open_sim_pending(): SqlOpenResult;
export declare function sql_close_conn(connId: number): void;
export declare function sql_make_db_cap(connId: number): SqlDbCap;

export declare function sql_push_pending_tx(connId: number, txId: number): void;
export declare function sql_take_pending_tx(): { readonly conn_id: number; readonly tx_id: number };
export declare function sql_rollback_tx_if_open_direct(connId: number, txId: number): void;
export declare function sql_register_after_commit(connId: number, txId: number, cb: (ctx: unknown) => void): void;
export declare function getAfterCommitDefects(): unknown[];
export declare function resetAfterCommitDefects(): void;
export declare function setAfterCommitDefectLogger(fn: ((defect: unknown) => void) | null): void;

type ReadArgs = [connId: number, sql: string, fragments: readonly string[], params: readonly SqlParam[], schema: SqlRowSchema];
export declare function sql_query_read_all(...args: ReadArgs): SqlRowsResult;
export declare function sql_query_read_maybe_one(...args: ReadArgs): SqlOneResult;
export declare function sql_query_read_one(...args: ReadArgs): SqlOneResult;
export declare function sql_query_write_all(
  connId: number,
  sql: string,
  params: readonly SqlParam[],
  schema: SqlRowSchema,
): SqlRowsResult;
/** The rows of the last successful query. They can be taken once. */
export declare function sql_take_decoded_rows(): unknown[];
export declare function sql_take_decoded_one(): unknown;

export declare function getSimSqlSteps(): SqlSimStep[];
export declare function resetSimSqlSteps(): void;
export declare function setSqlFaultInjector(fn: ((statement: SqlStatement) => SqlFault | null) | null): void;
export declare function createDurableObjectSqlStorage(path?: string): DurableObjectSqlStorage;
export declare function _testExecUnderQueryOnlyPragma(connId: number, sql: string): SqlStatus;
export declare function _testOpenDriverConnection(kind: string): { readonly id: number };
