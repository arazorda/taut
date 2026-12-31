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

export declare const MAX_KEEPALIVE_BYTES: 49152;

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
  | OtlpKeyValue[]
  | Array<{ tag: "Str" | "Int" | "Float" | "Bool"; _0: string; _1: unknown }>
  | null
  | undefined;

export interface SpanStatusInput {
  code?: 0 | 1 | 2;
  message?: string;
}

export interface ClientSpanHandle {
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

export interface ClientExporterOptions {
  endpoint?: string;
  tracesUrl?: string;
  logsUrl?: string;
  statusUrl?: string;
  headers?: Record<string, string>;
  serviceName?: string;
  serviceVersion?: string;
  resourceAttrs?: AttributeInput;
  scopeName?: string;
  scopeVersion?: string;
  maxBatchSize?: number;
  maxQueueSize?: number;
  maxKeepaliveBytes?: number;
  timeoutMs?: number;
  maxRetryAfterMs?: number;
  flushIntervalMs?: number;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  document?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener"> | null;
  now?: () => number;
  mono?: () => number;
}

export interface ClientExporterStats {
  exportedSpans: number;
  exportedLogs: number;
  droppedSpans: number;
  droppedLogs: number;
  partialRejected: number;
  keepaliveChunks: number;
  failedBatches: number;
  retryAfterDelays: number;
  queuedSpans: number;
  queuedLogs: number;
}

export interface ClientExporter {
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
  ): ClientSpanHandle;
  addSpanEvent(handle: ClientSpanHandle, name: string, attrs?: AttributeInput): void;
  endSpan(handle: ClientSpanHandle, status?: SpanStatusInput): boolean;
  recordSpan(span: Record<string, unknown>): boolean;
  withSpan<T>(
    name: string,
    opts: Parameters<ClientExporter["startSpan"]>[1] | undefined,
    fn: (handle: ClientSpanHandle) => T,
  ): T;
  recordLog(
    level: "DEBUG" | "INFO" | "WARN" | "ERROR" | string,
    message: string,
    attrs?: AttributeInput,
    traceCtx?: { traceId?: string; spanId?: string } | null,
  ): boolean;
  flush(opts?: { keepalive?: boolean }): Promise<void>;
  checkStatus(): Promise<{ accepting: boolean }>;
  stats(): ClientExporterStats;
  dispose(): void;
}

export declare function toUnixNanoString(epochMs?: number | bigint | string, deltaMs?: number): string;
export declare function encodeClientAttributes(input: AttributeInput, max?: number): OtlpKeyValue[];
export declare function encodeTracePayload(
  spans: unknown[],
  resourceAttrs?: AttributeInput,
  scope?: { name: string; version?: string },
): { resourceSpans: Array<{ resource: { attributes: OtlpKeyValue[] }; scopeSpans: Array<{ scope: { name: string; version?: string }; spans: unknown[] }> }> };
export declare function encodeLogPayload(
  logRecords: unknown[],
  resourceAttrs?: AttributeInput,
  scope?: { name: string; version?: string },
): { resourceLogs: Array<{ resource: { attributes: OtlpKeyValue[] }; scopeLogs: Array<{ scope: { name: string; version?: string }; logRecords: unknown[] }> }> };
export declare function chunkKeepalivePayload<T>(
  items: T[],
  wrap: (batch: T[]) => unknown,
  maxBytes?: number,
): { chunks: string[]; dropped: number };
export declare function createClientExporter(opts?: ClientExporterOptions): ClientExporter;
