// Strict TypeScript declarations for `_taut_coord.mjs` (`Std.Sync` Coordination Runtime).

export interface CoordScopeLike {
  readonly aborted?: boolean;
  readonly signal?: AbortSignal;
  readonly now?: number;
  onExit?(fn: () => void | Promise<void>): void;
  spawn?<T>(fn: (ctx: CoordScopeLike) => T | Promise<T>): CoordTaskLike<T>;
  withScope?<T>(fn: (ctx: CoordScopeLike) => T | Promise<T>): Promise<T>;
  sleep?(ms: number): Promise<void>;
  step?<T>(meta: { op?: string; key?: string; kind?: string }, fn: () => T | Promise<T>): Promise<T>;
  acquireRelease?<R, T>(
    acquire: (ctx: CoordScopeLike, signal: AbortSignal) => R | Promise<R>,
    release: (res: R, ctx: CoordScopeLike) => void | Promise<void>,
    use: (res: R, ctx: CoordScopeLike) => T | Promise<T>,
  ): Promise<T>;
}

export interface CoordTaskLike<T = unknown> {
  readonly id: number;
  join(): Promise<T>;
  cancel(reason?: unknown): void;
}

export interface CoordRuntimeStats {
  readonly handles: number;
  readonly waiters: number;
  readonly listeners: number;
  readonly fibers: number;
}

export declare function h_mk(sc: CoordScopeLike, kind: "", arg: number): number;
export declare function h_mk(sc: CoordScopeLike, kind: "d" | "l" | "s" | "u" | "f", arg: number): readonly [number, string];
export declare function h_get(id: number, kind: "s" | "f"): number;
export declare function h_get(id: number, kind: "u"): readonly [number, number, number];
export declare function h_get<T>(id: number, kind: "d" | "l"): readonly [0 | 1 | 2, T];
export declare function g_set<T>(id: number, open: boolean, val: T, once: boolean): boolean;
export declare function g_wait<T>(sig: AbortSignal | undefined, id: number): Promise<T>;
export declare function sem_run<T>(ctx: CoordScopeLike, id: number, count: number, tryOnly: false, body: (ctx: CoordScopeLike) => T | Promise<T>): Promise<T>;
export declare function sem_run<T>(ctx: CoordScopeLike, id: number, count: number, tryOnly: true, body: (ctx: CoordScopeLike) => T | Promise<T>): Promise<readonly [boolean, T]>;
export declare function race_run<A, B>(ctx: CoordScopeLike, pinId: number, tasks: readonly [(ctx: CoordScopeLike) => A | Promise<A>, (ctx: CoordScopeLike) => B | Promise<B>], firstOk: false): Promise<readonly [0 | 1, A, B]>;
export declare function race_run<A>(ctx: CoordScopeLike, pinId: number, tasks: ReadonlyArray<(ctx: CoordScopeLike) => unknown>, firstOk: true): Promise<readonly [boolean, A]>;
export declare function sup_run(ctx: CoordScopeLike, id: number, maxR: number, winMs: number, baseMs: number, maxMs: number, body: (ctx: CoordScopeLike, attempt: number) => unknown): Promise<number>;
export declare function fm_op<K>(ctx: CoordScopeLike, id: number, key: K, body: ((ctx: CoordScopeLike) => unknown) | undefined, op: 0 | 1 | 2): Promise<number>;
export declare function getCoordRuntimeStats(): CoordRuntimeStats;
