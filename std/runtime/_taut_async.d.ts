// Strict TypeScript declarations for `_taut_async.mjs` (Structured Concurrency Runtime).

export declare class TautDefect extends Error {
  readonly _tautDefect: 1;
  readonly _t: 1;
  readonly tag: string;
  suppressed?: unknown[];
  constructor(tag?: string, message?: string);
}

export declare class TautTimeoutError extends Error {
  readonly _tautTimeout: 1;
  readonly _t: 1;
  suppressed?: unknown[];
  constructor(message?: string);
}

export declare class TautInterruptError extends Error {
  readonly _tautInterrupt: 1;
  readonly _t: 1;
  readonly cause?: Error;
  suppressed?: unknown[];
  constructor(message?: string);
}

export declare class TautTransientFail extends Error {
  readonly _tautFail: 1;
  readonly _t: 1;
  suppressed?: unknown[];
  constructor(message?: string);
}

export interface TautBox<T = unknown> {
  readonly v: T;
  readonly then: undefined;
}

export interface FiberScope {
  readonly ac: AbortController;
  readonly ab?: 1;
  readonly r?: unknown;
  on(fn: (reason?: unknown) => void): void;
  abort(reason?: unknown): void;
}

export interface SpawnedTask<T = unknown> {
  readonly id: number;
  join(): Promise<T>;
  cancel(reason?: unknown): void;
}

export interface ForeignCallSpec<T = unknown> {
  readonly cancel?: "abort" | "none";
  readonly passSignal?: boolean;
  readonly timeout?: number | null;
  readonly grace?: number;
  readonly box?: boolean;
  encode?(arg: unknown): unknown;
  decode?(val: unknown): T;
}

export interface RetryPolicy {
  readonly maxAttempts?: number;
  readonly delayMs?: number;
  readonly factor?: number;
  readonly maxDelayMs?: number;
}

export interface RunAsyncOptions {
  readonly signal?: AbortSignal | null;
}

export type ExitCauseRaw =
  | { readonly _tag: 0 }
  | { readonly _tag: 1; readonly _0: string }
  | { readonly _tag: 2; readonly _0: number }
  | { readonly _tag: 3; readonly _0: string };

export declare function _tautBox<T>(val: T): TautBox<T>;
export declare function _tautUnbox<T>(val: T | TautBox<T>): T;
export declare function _ctxExtend<C extends object, P extends object>(ctx: C, patch: P): C & P;

export declare class FiberContext {
  scope: FiberScope;
  caps: Readonly<Record<string, unknown>> | undefined;
  tel: unknown;
  sim: unknown;
  constructor(
    scope?: FiberScope,
    caps?: Readonly<Record<string, unknown>>,
    tel?: unknown,
    sim?: unknown,
  );
  withCaps(caps: Readonly<Record<string, unknown>>): FiberContext;
  readonly now: number;
  readonly aborted: boolean;
  readonly signal: AbortSignal;
  step<T>(fn: (() => T | Promise<T>) | Promise<T>): Promise<T>;
  step<T>(meta: Record<string, unknown>, fn: (() => T | Promise<T>) | T): Promise<T>;
  acquireRelease<R, T>(
    acquire: (ctx: FiberContext, signal: AbortSignal) => R | Promise<R>,
    release: (resource: R, ctx: FiberContext) => void | Promise<void>,
    use: (resource: R, ctx: FiberContext) => T | Promise<T>,
  ): Promise<T>;
  onAbort(fn: () => void | Promise<void>, ctx?: FiberContext): void;
  onExit(fn: () => void | Promise<void>, ctx?: FiberContext): void;
  onExitCause(fn: (cause: ExitCauseRaw) => void | Promise<void>, ctx?: FiberContext): void;
  fork<T>(fn: (ctx: FiberContext) => T | Promise<T>): SpawnedTask<T>;
  spawn<T>(fn: (ctx: FiberContext) => T | Promise<T>): SpawnedTask<T>;
  spawn<T>(
    scopeOrCtx: FiberContext | FiberScope,
    fn: (ctx: FiberContext) => T | Promise<T>,
  ): SpawnedTask<T>;
  withScope<T>(body: (ctx: FiberContext) => T | Promise<T>): Promise<T>;
  sleep(ms: number): Promise<void>;
  timeout<T>(ms: number, body: (ctx: FiberContext) => T | Promise<T>): Promise<T>;
  callForeign<T = unknown>(
    spec: ForeignCallSpec<T> | null | undefined,
    fn: (...args: unknown[]) => unknown,
    ...args: unknown[]
  ): Promise<T>;
  mapSeqAsync<A, B>(
    xs: readonly A[],
    fn: (item: A, index: number, ctx: FiberContext) => B | Promise<B>,
  ): Promise<B[]>;
  mapParAsync<A, B>(
    xs: readonly A[],
    concurrency: number,
    fn: (item: A, index: number, ctx: FiberContext) => B | Promise<B>,
  ): Promise<B[]>;
  scheduleRetry<T>(
    policyOrMaxAttempts: number | RetryPolicy,
    fn: (attempt: number, ctx: FiberContext) => T | Promise<T>,
  ): Promise<T>;
}

export declare function runAsync<T>(
  body: (ctx: FiberContext) => T | Promise<T>,
  opts?: RunAsyncOptions,
): Promise<T>;
