export interface PgAdapterClient {
  /** Runs a query in its own read-only transaction. Absent when the driver cannot send COMMIT along with the query. */
  queryRead?: PgAdapterClient["query"];
  query(
    sql: string,
    params: unknown[],
  ): Promise<{
    rows: Record<string, unknown>[];
    rowCount?: number;
    command?: string;
    fields?: Array<{ name: string; dataTypeID?: number }>;
  }>;
  release(destroy?: boolean): void | Promise<void>;
}

export interface PgAdapter {
  connect(): Promise<PgAdapterClient>;
  end?(): Promise<void>;
}

export function validatePgReadLiteral(sql: string, requireLeadingReadKw?: boolean): string | null;
export function rewritePgPlaceholders(sql: string, jsonAsText?: boolean): { ok: true; sql: string; paramCount: number } | { ok: false; error: string };
export function registerPgAdapter(name: string, adapter: PgAdapter): void;
export function unregisterPgAdapter(name: string): void;
export function wrapNodePgPool(pgPool: unknown): PgAdapter;
export function wrapBunSql(bunSql: unknown): PgAdapter;
export function sim_pg_reset(key: string): void;
export function sim_pg_inject_commit_drop(key: string, applyBeforeDrop: boolean): void;
export function sim_pg_inject_statement_crash(key: string, afterNStmts: number): void;
export function sim_pg_query_log(key: string): string[];
export function sim_pg_clear_query_log(key: string): void;
export function sim_pg_pool_stats(key: string): {
  opening: number;
  idle: number;
  leased: number;
  quarantined: number;
  waiters: number;
  total_borrows: number;
  total_timeouts: number;
};
