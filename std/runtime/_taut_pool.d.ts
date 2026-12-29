export interface RawPoolCreate {
  err_code: number;
  id: number;
  message: string;
}

export interface RawPoolStats {
  opening: number;
  idle: number;
  leased: number;
  quarantined: number;
  waiters: number;
  total_borrows: number;
  total_timeouts: number;
}

export function pool_make<A>(
  scope: unknown,
  minSize: number,
  maxSize: number,
  idleTtlMs: number,
  acquireTimeoutMs: number,
  openFn: (ctx: unknown) => Promise<{ ok: boolean; value?: A; error?: string }>,
  validateFn: (ctx: unknown, item: A) => Promise<boolean>,
  destroyFn: (ctx: unknown, item: A) => Promise<void>,
): Promise<RawPoolCreate>;

export function pool_with_resource<A, B>(
  borrowerScope: unknown,
  poolId: number,
  useFn: (ctx: unknown, item: A) => Promise<B> | B,
  failFn: (code: number, msg: string) => B,
): Promise<B>;

export function pool_stats(poolId: number): RawPoolStats;
export function pool_close(poolId: number): Promise<void>;
export function pool_is_closed(poolId: number): boolean;
