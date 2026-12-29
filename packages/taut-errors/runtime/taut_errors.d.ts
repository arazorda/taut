export declare const SECRET_REDACTED: "Secret(<redacted>)";
export declare const SENSITIVE_HEADERS: ReadonlySet<string>;

export declare const EXIT_CAUSE_KIND: Readonly<{
  Succeeded: "Succeeded";
  ExpectedFail: "ExpectedFail";
  InterruptedCaller: "InterruptedCaller";
  InterruptedDeadline: "InterruptedDeadline";
  Defect: "Defect";
}>;

export type ExitCauseKindValue = (typeof EXIT_CAUSE_KIND)[keyof typeof EXIT_CAUSE_KIND];
export type SecretLike = string | { _secret: string } | { _tautSecret: true; value: string };

export interface SourceMapSegment {
  genCol: number;
  srcIdx: number;
  srcLine: number;
  srcCol: number;
  nameIdx: number;
}

export interface ParsedSourceMapV3 {
  readonly version: 3;
  readonly file: string;
  readonly sourceRoot: string;
  readonly sources: string[];
  readonly sourcesContent: Array<string | null>;
  readonly names: string[];
  readonly lines: SourceMapSegment[][];
}

export interface ResolvedSourcePosition {
  source: string;
  line: number;
  column: number;
  name: string | null;
  contextLine: string | null;
}

export interface ParsedStackFrame {
  fn: string;
  file: string;
  line: number;
  column: number;
  raw: string;
}

export interface ResolvedStackFrame extends ParsedStackFrame {
  mapped: boolean;
  sourceFile?: string;
  sourceLine?: number;
  sourceColumn?: number;
  sourceName?: string;
  contextLine?: string | null;
  generatedFile?: string;
  generatedLine?: number;
  generatedColumn?: number;
}

export interface SourceMapRegistry {
  register(fileKey: string, mapOrJson: string | Record<string, unknown> | ParsedSourceMapV3): ParsedSourceMapV3;
  findMap(filePath: string): ParsedSourceMapV3 | null;
  resolveFrame(frame: ParsedStackFrame): ResolvedStackFrame;
  resolveStack(stackString: string, maxFrames?: number): ResolvedStackFrame[];
  size(): number;
}

export interface CauseEventFrame {
  fn: string;
  file: string;
  line: number;
  column: number;
  mapped: boolean;
  generated_file?: string;
  generated_line?: number;
  generated_column?: number;
  context_line?: string;
}

export interface CauseEvent {
  event_id: string;
  timestamp: string;
  level: string;
  service: string;
  environment: string;
  release: string;
  trace_id: string;
  span_id: string;
  exit_cause: { kind: ExitCauseKindValue; code?: string; tag?: string; interrupt?: string };
  cause: {
    kind: ExitCauseKindValue;
    type: string;
    message: string;
    suppressed: Array<{ type: string; message: string }>;
  };
  exception: {
    type: string;
    value: string;
    frames: CauseEventFrame[];
  };
  request?: {
    method: string;
    url: string;
    headers: Record<string, string>;
  };
  breadcrumbs?: Array<Record<string, unknown>>;
  tags: Record<string, unknown>;
  extra: Record<string, unknown>;
}

export interface ClientSafeError {
  readonly error: "InternalServerError";
  readonly event_id: string;
  readonly trace_id: string;
}

export interface BuildCauseOptions {
  serviceName?: string;
  environment?: string;
  release?: string;
  secretValues?: SecretLike[];
  sensitiveHeaders?: string[];
  sourceMaps?: SourceMapRegistry | null;
  maxFrames?: number;
  maxBreadcrumbs?: number;
  stripUrlQuery?: boolean;
  stripUrlFragment?: boolean;
  now?: () => number;
}

export interface ErrorReporterOptions extends BuildCauseOptions {
  endpoint?: string;
  dsn?: string;
  format?: "sentry" | "webhook";
  maxQueueSize?: number;
  timeoutMs?: number;
  autoFlush?: boolean;
  headers?: Record<string, SecretLike>;
  authHeader?: SecretLike;
  authHeaderName?: string;
  fetch?: typeof globalThis.fetch;
}

export interface ErrorReporterStats {
  captured: number;
  exported: number;
  droppedFull: number;
  failedExports: number;
  skippedSucceeded: number;
  queued: number;
  closed: boolean;
}

export interface ErrorReporter {
  capture(input: Record<string, unknown> | CauseEvent): { accepted: boolean; reason: string; event: CauseEvent | null };
  captureExitCause(
    exitCause: Record<string, unknown>,
    ctx?: Record<string, unknown>,
  ): { accepted: boolean; reason: string; event: CauseEvent | null };
  flushAsync(deadlineMs?: number): Promise<{ ok: boolean; timedOut: boolean; stats: ErrorReporterStats }>;
  shutdown(deadlineMs?: number): Promise<{ ok: boolean; timedOut: boolean; stats: ErrorReporterStats }>;
  stats(): ErrorReporterStats;
}

export declare function encodeVlq(value: number): string;
export declare function decodeVlq(str: string, index?: number): { value: number; nextIndex: number };
export declare function parseSourceMapV3(mapOrJson: string | Record<string, unknown>): ParsedSourceMapV3;
export declare function resolveSourcePosition(
  parsedMap: ParsedSourceMapV3,
  genLine1Based: number,
  genCol1Based?: number,
): ResolvedSourcePosition | null;
export declare function parseStackFrames(stackString: string, maxFrames?: number): ParsedStackFrame[];
export declare function createSourceMapRegistry(): SourceMapRegistry;
export declare function redactString(input: string, secretValues?: SecretLike[]): string;
export declare function sanitizeUrl(
  rawUrl: unknown,
  secretValues?: SecretLike[],
  opts?: { stripUrlQuery?: boolean; stripUrlFragment?: boolean },
): string;
export declare function redactSecrets<T = unknown>(value: T, secretValues?: SecretLike[], maxDepth?: number): unknown;
export declare function redactEventPayload<T extends Record<string, unknown>>(
  event: T,
  secretValues?: SecretLike[],
  opts?: BuildCauseOptions,
): T;
export declare function scrubHttpHeaders(
  headers: Headers | Record<string, unknown> | null | undefined,
  extraSensitive?: string[],
  secretValues?: SecretLike[],
  opts?: { stripUrlQuery?: boolean; stripUrlFragment?: boolean },
): Record<string, string>;
export declare function buildCauseEvent(input?: Record<string, unknown>, opts?: BuildCauseOptions): CauseEvent;
export declare function toClientSafeError(event: CauseEvent | null | undefined): ClientSafeError;
export declare function formatSentryEnvelope(
  event: CauseEvent,
  opts?: { dsn?: string; secretValues?: SecretLike[]; stripUrlQuery?: boolean; stripUrlFragment?: boolean },
): string;
export declare function formatWebhookPayload(
  event: CauseEvent,
  opts?: { secretValues?: SecretLike[]; stripUrlQuery?: boolean; stripUrlFragment?: boolean },
): string;
export declare function createErrorReporter(opts?: ErrorReporterOptions): ErrorReporter;
