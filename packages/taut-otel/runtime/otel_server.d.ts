export declare const SPAN_KIND: Readonly<{
  UNSPECIFIED: 0;
  INTERNAL: 1;
  SERVER: 2;
  CLIENT: 3;
  PRODUCER: 4;
  CONSUMER: 5;
}>;

export declare const STATUS_CODE: Readonly<{
  UNSET: 0;
  OK: 1;
  ERROR: 2;
}>;

export declare const SEVERITY: Readonly<{
  DEBUG: 5;
  INFO: 9;
  WARN: 13;
  ERROR: 17;
}>;

export declare const AGGREGATION_TEMPORALITY: Readonly<{
  DELTA: 1;
  CUMULATIVE: 2;
}>;

export declare const DEFAULT_HISTOGRAM_BOUNDS: readonly number[];

export type SecretHeaderValue = string | { _secret: string } | { _tautSecret: true; value: string };

export type OtlpAnyValue =
  | { stringValue: string }
  | { boolValue: boolean }
  | { intValue: string }
  | { doubleValue: number }
  | { arrayValue: { values: OtlpAnyValue[] } };

export interface OtlpKeyValue {
  key: string;
  value: OtlpAnyValue;
}

export type AttributeInput =
  | Record<string, unknown>
  | Array<{ key: string; value: OtlpAnyValue | SecretHeaderValue } | { tag: "Str" | "Int" | "Float" | "Bool"; _0: string; _1: unknown }>
  | null
  | undefined;

export interface ServerExporterOptions {
  endpoint?: string;
  tracesUrl?: string;
  metricsUrl?: string;
  logsUrl?: string;
  serviceName?: string;
  serviceVersion?: string;
  environment?: string;
  lockSha256?: string;
  buildId?: string;
  resourceAttrs?: AttributeInput;
  scopeName?: string;
  scopeVersion?: string;
  headers?: Record<string, SecretHeaderValue>;
  authHeader?: SecretHeaderValue;
  authHeaderName?: string;
  maxBatchSize?: number;
  maxQueueSize?: number;
  maxSeriesPerMetric?: number;
  gzip?: boolean;
  gzipThresholdBytes?: number;
  timeoutMs?: number;
  maxRetryAfterMs?: number;
  flushIntervalMs?: number;
  durableObject?: boolean;
  disableIdleTimer?: boolean;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  now?: () => number;
  mono?: () => number;
}

export interface ServerExporterStats {
  exportedSpans: number;
  exportedMetrics: number;
  exportedLogs: number;
  droppedSpans: number;
  droppedMetrics: number;
  droppedLogs: number;
  cardinalityOverflow: number;
  partialRejected: number;
  gzippedBatches: number;
  failedBatches: number;
  retryAfterDelays: number;
  queuedSpans: number;
  queuedLogs: number;
  hasIdleTimer: boolean;
}

export interface FlushResult {
  ok: boolean;
  timedOut: boolean;
  stats: ServerExporterStats;
}

export interface WorkersExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface ServerSpanHandle {
  traceId: string;
  spanId: string;
  parentSpanId: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  attributes: OtlpKeyValue[];
  events: Array<{ timeUnixNano: string; name: string; attributes: OtlpKeyValue[] }>;
  links: unknown[];
  ended: boolean;
}

export interface ServerExporter {
  startSpan(
    name: string,
    opts?: {
      traceId?: string;
      spanId?: string;
      parentSpanId?: string;
      parent?: { traceId?: string; spanId?: string };
      kind?: number;
      attributes?: AttributeInput;
      links?: unknown[];
    },
  ): ServerSpanHandle;
  addSpanEvent(handle: ServerSpanHandle, name: string, attrs?: AttributeInput): void;
  endSpan(handle: ServerSpanHandle, status?: { code?: 0 | 1 | 2; message?: string }): boolean;
  recordSpan(span: Record<string, unknown>): boolean;
  withSpan<T>(
    name: string,
    opts: Parameters<ServerExporter["startSpan"]>[1] | undefined,
    fn: (handle: ServerSpanHandle) => T,
  ): T;
  counterInc(name: string, delta?: number, attrs?: AttributeInput): boolean;
  gaugeSet(name: string, value: number, attrs?: AttributeInput): boolean;
  histogramObserve(name: string, value: number, attrs?: AttributeInput, bounds?: readonly number[]): boolean;
  registerScraper(
    fn: (api: {
      counterInc: ServerExporter["counterInc"];
      gaugeSet: ServerExporter["gaugeSet"];
      histogramObserve: ServerExporter["histogramObserve"];
    }) => void,
  ): void;
  recordLog(
    level: "DEBUG" | "INFO" | "WARN" | "ERROR" | string,
    message: string,
    attrs?: AttributeInput,
    traceCtx?: { traceId?: string; spanId?: string } | null,
  ): boolean;
  flush(): void;
  flushAsync(deadlineMs?: number): Promise<FlushResult>;
  waitUntilFlush(ctx: WorkersExecutionContext | null | undefined, deadlineMs?: number): Promise<FlushResult>;
  createWorkersDefer(ctx: WorkersExecutionContext | null | undefined, deadlineMs?: number): () => Promise<FlushResult>;
  shutdown(deadlineMs?: number): Promise<FlushResult>;
  hasIdleTimer(): boolean;
  stats(): ServerExporterStats;
}

export declare function toUnixNanoString(epochMs?: number | bigint | string, deltaMs?: number): string;
export declare function encodeAttributes(input: AttributeInput, max?: number): OtlpKeyValue[];
export declare function createServerExporter(opts?: ServerExporterOptions): ServerExporter;
