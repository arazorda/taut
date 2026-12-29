// Strict TypeScript declarations for `_taut_batch.mjs` (`Std.Batch`).

export interface RawBatchResult<V, E> {
  readonly s: number;
  readonly i: unknown;
  readonly m: string;
}

export declare function mk<K, V, E>(
  scope: unknown,
  maxBatchSize: number,
  flushDelayMs: number,
  resolveBatch: (ctx: unknown, keys: readonly K[]) => Promise<readonly unknown[]>,
): number;

export declare function req<K, V, E>(
  signal: AbortSignal | undefined,
  id: number,
  key: K,
): Promise<RawBatchResult<V, E>>;

export declare function cls(id: number): void;
export declare function closed(id: number): boolean;
export declare function stats(id: number): readonly number[];
export declare function rtStats(): readonly [number, number, number, number];
