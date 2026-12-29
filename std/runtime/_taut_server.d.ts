// Strict TypeScript declarations for `_taut_server.mjs` (`Std.Server` Production Lifecycle Runtime).

export interface ParsedTraceparent {
  readonly valid: boolean;
  readonly version: string;
  readonly traceId: string;
  readonly parentId: string;
  readonly flags: string;
  readonly sampled: boolean;
}

export type RemoteParentPolicyOpt = 0 | 1 | "link_only" | "trust_continue";
export type SamplerPolicyOpt = 0 | 1 | 2 | "off" | "ratio" | "trusted_parent";

export interface IngressSamplerOpts {
  readonly remotePolicy?: RemoteParentPolicyOpt;
  readonly samplerKind?: SamplerPolicyOpt;
  readonly ratioPermille?: number;
  readonly maxPerSec?: number;
  readonly burst?: number;
  readonly nowMs?: () => number;
  readonly randPermille?: () => number;
}

export interface IngressTraceResult {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string;
  readonly hasParent: boolean;
  readonly hasLink: boolean;
  readonly linkTraceId: string;
  readonly linkSpanId: string;
  readonly linkFlags: string;
  readonly tracestate: string;
  readonly sampled: boolean;
  readonly remoteValid: boolean;
  readonly traceparent: string;
}

export interface SamplerStats {
  readonly total: number;
  readonly sampled: number;
  readonly rateLimitedDrops: number;
  readonly tokensRemaining: number;
}

export interface IngressSampler {
  extract(traceparentRaw: string, tracestateRaw?: string, nowOverride?: number): IngressTraceResult;
  stats(): SamplerStats;
}

export interface ExecutionContextLike {
  waitUntil?(promise: Promise<unknown>): void;
}

export interface DeferContextLike {
  waitUntil?(promise: Promise<unknown>): void;
  readonly executionCtx?: ExecutionContextLike | null;
}

export interface ServerRequestContext {
  readonly executionCtx: ExecutionContextLike | null;
  defer(fn: () => unknown | Promise<unknown>): "waitUntil" | "drain";
  readonly trace: IngressTraceResult | null;
}

export interface ProbeResponse {
  readonly status: 200 | 503;
  readonly body: string;
}

export interface ShutdownReport {
  readonly ok: true;
  readonly exitCode: 0;
  readonly drainTimedOut: boolean;
  readonly remainingInFlight: number;
  readonly teardownErrors: number;
  readonly flushTimedOut: boolean;
  readonly flushErrorsSwallowed: number;
}

export interface ServerLifecycleStats {
  readonly state: 0 | 1 | 2;
  readonly inFlight: number;
  readonly deferredCount: number;
  readonly totalRequests: number;
  readonly shedRequests: number;
}

export interface ServerLifecycleOpts {
  readonly drainTimeoutMs?: number;
  readonly flushTimeoutMs?: number;
  readonly teardownTimeoutMs?: number;
  readonly maxInFlight?: number;
}

export interface ServerLifecycle {
  healthz(): ProbeResponse;
  readyz(): ProbeResponse;
  beginRequest(): boolean;
  endRequest(): void;
  onTeardown(fn: (ctx?: unknown) => void | Promise<void>, ctx?: unknown): number;
  onTelemetryFlush(fn: (ctx?: unknown) => void | Promise<void>, ctx?: unknown): number;
  revokeHook(hookId: number): void;
  defer(reqCtx: DeferContextLike | null | undefined, fn: () => unknown | Promise<unknown>): "waitUntil" | "drain";
  installSignalHandlers(): boolean;
  uninstallSignalHandlers(): void;
  shutdown(): Promise<ShutdownReport>;
  stats(): ServerLifecycleStats;
  wrapFetch(
    handler: (req: Request, ctx: ServerRequestContext) => Response | Promise<Response>,
    ingressOpts?: IngressSamplerOpts,
  ): (req: Request, executionCtx?: ExecutionContextLike | null) => Promise<Response>;
}

export declare function parseTraceparent(raw: string): ParsedTraceparent;
export declare function sanitizeTracestate(raw: string): string;
export declare function createIngressSampler(opts?: IngressSamplerOpts): IngressSampler;
export declare function createServerLifecycle(opts?: ServerLifecycleOpts): ServerLifecycle;
export declare function deferTask(
  reqCtx: DeferContextLike | null | undefined,
  fn: () => unknown | Promise<unknown>,
  serverId?: number,
): "waitUntil" | "drain" | "detached";

export declare function h_mk(
  kind: 0 | 1,
  a?: number,
  b?: number,
  c?: number,
  d?: number,
  e?: number,
): number;
export declare function h_op(
  id: number,
  method: string,
  a?: unknown,
  b?: unknown,
  c?: unknown,
): unknown;
export declare function h_sd(id: number): Promise<ShutdownReport>;
