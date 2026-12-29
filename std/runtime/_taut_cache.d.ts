// Strict TypeScript declarations for `_taut_cache.mjs` (`Std.Cache` Singleflight Runtime).

export interface CacheScopeLike {
  readonly aborted?: boolean;
  readonly signal?: AbortSignal;
  readonly now?: number;
  readonly caps?: Readonly<Record<string, unknown>>;
  readonly scope?: { readonly r?: unknown };
  withCaps?(caps: Readonly<Record<string, unknown>>): CacheScopeLike;
  onExit?(fn: () => void | Promise<void>): void;
  spawn?<T>(fn: (ctx: CacheScopeLike) => T | Promise<T>): CacheTaskLike<T>;
  step?<T>(meta: { op?: string; key?: string; kind?: string }, fn: () => T | Promise<T>): Promise<T>;
}

export interface CacheTaskLike<T = unknown> {
  readonly id: number;
  join(): Promise<T>;
  cancel(reason?: unknown): void;
}

export type CacheOutcome<V, E> =
  | { readonly ok: true; readonly value: V }
  | { readonly ok: false; readonly error: E };

export type CacheGetRawResult<V, E> =
  | readonly [0, V]
  | readonly [1]
  | readonly [2]
  | readonly [3, undefined, CacheOutcome<V, E>];

export type CacheStatsTuple = readonly [
  hits: number,
  misses: number,
  inflight: number,
  entries: number,
  evictions: number,
  loads: number,
  loadFailures: number,
  cancelledLoads: number,
];

export interface CacheRuntimeStats {
  readonly handles: number;
  readonly waiters: number;
  readonly listeners: number;
  readonly inflight: number;
}

export declare function c_mk<K, V, E>(
  sc: CacheScopeLike,
  maxEntries: number,
  ttlMs: number,
  negativeTtlMs: number,
  maxInflight: number,
  sync: false,
  keyOf: ((key: K) => string) | undefined,
  loader: (ctx: CacheScopeLike, key: K) => CacheOutcome<V, E> | Promise<CacheOutcome<V, E>>,
): readonly [number, string];

export declare function c_mk<K, V, E>(
  sc: CacheScopeLike,
  maxEntries: number,
  ttlMs: number,
  negativeTtlMs: number,
  maxInflight: number,
  sync: true,
  keyOf: ((key: K) => string) | undefined,
  loader: (key: K) => CacheOutcome<V, E>,
): readonly [number, string];

export declare function c_caps(
  id: number,
  capCtx: CacheScopeLike | undefined,
): void;

export declare function c_get<K, V, E>(
  ctx: CacheScopeLike,
  id: number,
  key: K,
): Promise<CacheGetRawResult<V, E>>;

export declare function c_peek<K, V>(
  id: number,
  key: K,
): readonly [true, V] | readonly [false];

export declare function c_set<K, V>(
  id: number,
  key: K,
  val: V,
): void;

export declare function c_inv<K>(
  id: number,
  key: K,
): boolean;

export declare function c_inv_all(
  id: number,
): void;

export declare function c_stats(
  id: number,
): CacheStatsTuple;

export declare function getCacheRuntimeStats(): CacheRuntimeStats;
