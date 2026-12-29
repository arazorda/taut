// Strict TypeScript declarations for `_taut_sim.mjs` (Deterministic DPOR Simulation Runtime).

import type {
  ExitCauseRaw,
  ForeignCallSpec,
  RetryPolicy,
  SpawnedTask,
  TautBox,
} from "./_taut_async";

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
  suppressed?: unknown[];
  constructor(message?: string);
}

export declare class TautTransientFail extends Error {
  readonly _tautFail: 1;
  readonly _t: 1;
  suppressed?: unknown[];
  constructor(message?: string);
}

export interface SimStepMeta {
  readonly op?: string;
  readonly key?: string;
  readonly kind?: "read" | "write" | "wake" | "io" | "foreign" | "spawn";
  readonly faultable?: boolean | number;
}

export interface SimTraceEvent {
  readonly step: number;
  readonly fiber: number;
  readonly op: string;
  readonly key?: string;
  readonly kind: string;
  readonly time: number;
  readonly fault?: "TransientFail" | "Timeout" | "Interrupt" | "Defect";
}

export interface RunSimulationOptions {
  readonly seed?: number;
  readonly maxSchedules?: number;
  readonly dpor?: boolean;
  readonly shrink?: boolean;
  readonly injectFaults?: boolean;
}

export type RunSimulationResult =
  | {
      readonly ok: true;
      readonly seed: number;
      readonly schedulesExplored: number;
    }
  | {
      readonly ok: false;
      readonly seed: number;
      readonly schedulesExplored: number;
      readonly failure: string | null;
      readonly error: unknown;
      readonly originalSwitches: number;
      readonly shrunkSwitches: number;
      readonly faults: Readonly<Record<number, string>>;
      readonly trace: readonly SimTraceEvent[];
    };

export declare function _tautBox<T>(val: T): TautBox<T>;
export declare function _tautUnbox<T>(val: T | TautBox<T>): T;
export declare function _ctxExtend<C extends object, P extends object>(ctx: C, patch: P): C & P;

export declare class SimFiberContext {
  S: unknown;
  f: unknown;
  scope: unknown;
  caps: Readonly<Record<string, unknown>> | undefined;
  tel: unknown;
  sim: unknown;
  constructor(
    scheduler: unknown,
    fiber?: unknown,
    scope?: unknown,
    caps?: Readonly<Record<string, unknown>>,
    tel?: unknown,
    sim?: unknown,
  );
  withCaps(caps: Readonly<Record<string, unknown>>): SimFiberContext;
  readonly now: number;
  readonly aborted: boolean;
  readonly signal: AbortSignal;
  step<T>(fn: (() => T | Promise<T>) | Promise<T>): Promise<T>;
  step<T>(meta: SimStepMeta, fn: (() => T | Promise<T>) | T): Promise<T>;
  acquireRelease<R, T>(
    acquire: (ctx: SimFiberContext, signal: AbortSignal) => R | Promise<R>,
    release: (resource: R, ctx: SimFiberContext) => void | Promise<void>,
    use: (resource: R, ctx: SimFiberContext) => T | Promise<T>,
  ): Promise<T>;
  onAbort(fn: () => void | Promise<void>, ctx?: SimFiberContext): void;
  onExit(fn: () => void | Promise<void>, ctx?: SimFiberContext): void;
  onExitCause(fn: (cause: ExitCauseRaw) => void | Promise<void>, ctx?: SimFiberContext): void;
  fork<T>(fn: (ctx: SimFiberContext) => T | Promise<T>): SpawnedTask<T>;
  spawn<T>(fn: (ctx: SimFiberContext) => T | Promise<T>): SpawnedTask<T>;
  spawn<T>(
    scopeOrCtx: SimFiberContext | unknown,
    fn: (ctx: SimFiberContext) => T | Promise<T>,
  ): SpawnedTask<T>;
  withScope<T>(body: (ctx: SimFiberContext) => T | Promise<T>): Promise<T>;
  sleep(ms: number): Promise<void>;
  timeout<T>(ms: number, body: (ctx: SimFiberContext) => T | Promise<T>): Promise<T>;
  callForeign<T = unknown>(
    spec: ForeignCallSpec<T> | null | undefined,
    fn: (...args: unknown[]) => unknown,
    ...args: unknown[]
  ): Promise<T>;
  mapSeqAsync<A, B>(
    xs: readonly A[],
    fn: (item: A, index: number, ctx: SimFiberContext) => B | Promise<B>,
  ): Promise<B[]>;
  mapParAsync<A, B>(
    xs: readonly A[],
    concurrency: number,
    fn: (item: A, index: number, ctx: SimFiberContext) => B | Promise<B>,
  ): Promise<B[]>;
  scheduleRetry<T>(
    policyOrMaxAttempts: number | RetryPolicy,
    fn: (attempt: number, ctx: SimFiberContext) => T | Promise<T>,
  ): Promise<T>;
}

export declare function runSimulation(
  testFn: (ctx: SimFiberContext) => unknown | Promise<unknown>,
  opts?: RunSimulationOptions,
): Promise<RunSimulationResult>;
