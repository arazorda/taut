// Strict TypeScript declarations for `_taut_services.mjs`
// (Clock, Random, Config, Logging, Tracing, Metrics, Crypto & Sim Service Runtime).

type LogLevel = "debug" | "info" | "warn" | "error" | "off";

/** `Core.Bytes.Bytes` as Taut represents it. */
interface TautBytes {
  readonly data: readonly number[];
}
type BytesInput = Uint8Array | string | readonly number[] | TautBytes;

/** A Taut `LogField` / `TraceAttr`, or its plain form for JS hosts. */
type Field = { readonly _0: string; readonly _1: unknown } | { readonly key: string; readonly value: unknown };
type Attrs = Readonly<Record<string, unknown>>;
interface MetricLabel {
  readonly key: string;
  readonly value: string | { readonly _tautSecret: true; readonly value: unknown } | { readonly _secret: true; readonly value: unknown };
}

export declare const DEFAULT_HISTOGRAM_BOUNDS: readonly number[];

// ---- Sinks shared by logs, spans and metrics ----

type Awaitable<T> = T | Promise<T>;

export interface TelemetrySink<Item> {
  export?(item: Item): Awaitable<unknown>;
  flush_async?(deadlineMs?: number): Awaitable<unknown>;
  flushAsync?(deadlineMs?: number): Awaitable<unknown>;
}

interface SinkOptions<Item, Sink> {
  /** `sink` wins over `exporter`. */
  readonly sink?: ((item: Item) => Awaitable<unknown>) | Sink | null;
  readonly exporter?: ((item: Item) => Awaitable<unknown>) | Sink | null;
  readonly flush_async?: ((deadlineMs?: number) => Awaitable<unknown>) | null;
}

export interface QueueStats {
  readonly exported_count: number;
  readonly dropped_count: number;
  readonly buffered_count: number;
  readonly in_flight: boolean;
}

export interface FlushResult {
  readonly ok: boolean;
  readonly timedOut: boolean;
}

export type QueueFlushResult = FlushResult & Pick<QueueStats, "exported_count" | "dropped_count">;

export interface TelemetryFlushResult extends FlushResult {
  readonly trace: QueueFlushResult;
  readonly metrics: FlushResult & { readonly stats: MetricsStats };
  readonly logs: QueueFlushResult;
}

export declare function flushTelemetryAsync(deadlineMs?: number): Promise<TelemetryFlushResult>;

// ---- Simulation environment ----

export interface SimEnvOptions {
  readonly seed?: number;
  readonly startMs?: number;
  readonly config?: Readonly<Record<string, string>>;
  readonly metrics?: MetricsOptions;
  readonly logMinLevel?: LogLevel;
}

export interface SimEnv {
  readonly clock: { readonly nowMs: number; readonly monoMs: number };
  readonly config: Readonly<Record<string, string>>;
  readonly logs: readonly LogRecord[];
  readonly spans: readonly SpanRecord[];
}

export declare function createSimEnv(opts?: SimEnvOptions): SimEnv;
export declare function attachSimEnv(ctx: object, optsOrEnv?: SimEnvOptions | SimEnv): SimEnv;
export declare function getSimEnv(ctxOrEnv?: unknown): SimEnv;
export declare function bindSimContext(simCtx: unknown): () => void;
export declare function resetAllSimServices(opts?: SimEnvOptions, ctxOrEnv?: unknown): void;

// ---- Clock ----

export declare function setSimClock(epochMs: number, monoMs?: number, ctxOrEnv?: unknown): void;
export declare function advanceSimClock(deltaMs: number, ctxOrEnv?: unknown): void;
export declare function live_clock_now(): number;
export declare function live_clock_monotonic(): number;
export declare function sim_clock_now(ctx?: unknown): number;
export declare function sim_clock_monotonic(ctx?: unknown): number;

// ---- Random and UUID ----

interface RawValue<T> {
  readonly err_code: number;
  readonly value: T;
}
interface RawBytes {
  readonly err_code: number;
  readonly bytes: TautBytes;
}

export declare function resetSimRandom(seed?: number, ctxOrEnv?: unknown): void;
export declare function live_random_bytes_raw(n: number): RawBytes;
export declare function live_random_int_range_raw(lo: number, hi: number): RawValue<number>;
export declare function sim_random_bytes_raw(n: number, ctx?: unknown): RawBytes;
export declare function sim_random_int_range_raw(lo: number, hi: number, ctx?: unknown): RawValue<number>;
export declare function format_uuid_v4_raw(rand16: BytesInput): RawValue<string>;
export declare function format_uuid_v7_raw(epochMs: number, rand10: BytesInput): RawValue<string>;

// ---- Config ----

export interface ConfigError {
  readonly path: string;
  readonly kind: string;
  readonly message: string;
}

export declare function setLiveEnv(envObj: Readonly<Record<string, string | undefined>> | null): void;
export declare function setSimConfig(record: Readonly<Record<string, string>>, ctxOrEnv?: unknown): void;
export declare function live_config_snapshot(): string;
export declare function sim_config_snapshot(ctx?: unknown): string;
export declare function config_validate_raw(schema: unknown, rawJson: string, envMode: boolean): {
  readonly err_code: number;
  readonly errors: readonly ConfigError[];
};
export declare function config_extract_ok<T = unknown>(): T;

// ---- Telemetry context ----

export interface TelSpanContext {
  readonly trace_id: string;
  readonly span_id: string;
  readonly trace_flags?: number;
}

export declare function withTelFields<T>(ctx: unknown, fields: readonly Field[], fn: (ctx: unknown) => T): T;
export declare function withSuppressedTracing<T>(ctx: unknown, fn: (ctx: unknown) => T): T;
export declare function createTelSpanContext(ctx: unknown, spanCtx: TelSpanContext | null): unknown;
export declare function isTracingSuppressed(ctx?: unknown): boolean;
export declare function trace_bind_scope_span(scope: object, handle: SpanHandle): void;
export declare function trace_bind_scope_suppressed(scope: object): void;

// ---- Logging ----

export interface LogRecord {
  readonly timestamp_ms: number;
  readonly level: LogLevel;
  readonly message: string;
  readonly fields: Attrs;
  readonly trace_id?: string;
  readonly span_id?: string;
}

interface OtlpLogSink {
  recordLog(level: string, message: string, fields: Attrs, span?: { traceId: string; spanId: string }): unknown;
}

export interface LoggingOptions extends SinkOptions<LogRecord, TelemetrySink<LogRecord> | OtlpLogSink> {
  readonly minLevel?: LogLevel;
  readonly maxBuffer?: number;
  readonly writer?: ((line: string, record: LogRecord) => void) | null;
}

interface LogFrame {
  readonly id: number;
  readonly fields: readonly Field[];
}

export declare function log_stage_frame(fields: readonly Field[]): LogFrame;
export declare function log_take_staged_frame(): LogFrame | null;
export declare function log_push_active_frame(frame: LogFrame): number;
export declare function log_pop_active_frame(token: number): void;
export declare function log_cleanup_frame(frame: LogFrame): void;
export declare function log_eval_fields_thunk(thunk: () => readonly Field[]): readonly Field[];
export declare function configureLogging(opts?: LoggingOptions): void;
export declare function resetLiveLogging(opts?: LoggingOptions): void;
export declare function getLogStats(): QueueStats;
export declare function flushLogsAsync(deadlineMs?: number): Promise<QueueFlushResult>;
export declare function setLiveLogLevel(level: LogLevel): void;
export declare function getSimLogs(ctxOrEnv?: unknown): readonly LogRecord[];
export declare function resetSimLogs(ctxOrEnv?: unknown): void;
export declare function live_log_enabled(level: LogLevel): boolean;
export declare function sim_log_enabled(level: LogLevel, ctx?: unknown): boolean;
export declare function live_log_emit(level: LogLevel, message: string, fields?: readonly Field[], ctx?: unknown): void;
export declare function sim_log_emit(level: LogLevel, message: string, fields?: readonly Field[], ctx?: unknown): void;

// ---- Tracing ----

export interface SpanHandle {
  readonly tracer_id: number;
  readonly trace_id: string;
  readonly span_id: string;
}

export interface SpanRecord {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | null;
  readonly name: string;
  readonly kind: number;
  readonly kindName: string;
  readonly links: readonly { readonly traceId: string; readonly spanId: string }[];
  readonly attrs: Attrs;
  readonly events: readonly { readonly name: string; readonly attrs: Attrs; readonly timestamp_ms: number }[];
  readonly startMs: number;
  readonly endMs: number;
  readonly durationMs: number;
  readonly status: string;
  readonly otlpStatus: { readonly code: number; readonly message?: string };
  readonly outcome: "succeeded" | "failed" | "interrupted" | "defect";
  readonly closed: boolean;
}

interface OtlpSpanSink {
  recordSpan(span: Attrs): unknown;
}

export interface TracingOptions extends SinkOptions<SpanRecord, TelemetrySink<SpanRecord> | OtlpSpanSink> {
  readonly maxBuffer?: number;
}

/** Opaque: created by a tracer layer and passed back to every operation. */
type Tracer = object;

export declare function trace_parse_traceparent_ctx(raw: string): Required<TelSpanContext> & { readonly valid: boolean };
export declare function trace_format_traceparent_with_flags(trace_id: string, span_id: string, trace_flags: number): string;
export declare function trace_format_traceparent_str(trace_id: string, span_id: string): string;
export declare function trace_format_traceparent(trace_id: string, span_id: string): { readonly _tag: 0 } | { readonly _tag: 1; readonly _0: string };
export declare function trace_push_span_opts(kind: number, links: readonly TelSpanContext[]): number;
export declare function trace_pop_span_opts(token: number): void;
export declare function trace_push_parent_hint(trace_id: string, span_id: string): number;
export declare function trace_pop_parent_hint(token: number): void;
export declare function trace_stage_exit_cause(guard: number, kind: number, outcomeCode: number, detail: string): void;
export declare function trace_clear_staged_exit_cause(): void;
export declare function trace_set_active_attr(trace_id: string, span_id: string, attr: Field): void;
export declare function configureTracing(opts?: TracingOptions): void;
export declare function resetLiveTracing(opts?: TracingOptions): void;
export declare function live_trace_flush(): void;
export declare function live_trace_flush_async(deadlineMs?: number): Promise<QueueFlushResult>;
export declare function getTraceStats(): QueueStats;
export declare function getSimSpans(ctxOrEnv?: unknown): readonly SpanRecord[];
export declare function resetSimTraces(seed?: number, ctxOrEnv?: unknown): void;
export declare function spanTimesToUnixNanoStrings(span: Pick<SpanRecord, "startMs" | "durationMs">): {
  readonly startTimeUnixNano: string;
  readonly endTimeUnixNano: string;
};
export declare function trace_create_live_tracer_state(): Tracer;
export declare function trace_create_sim_tracer_state(ctx?: unknown): Tracer;
export declare function trace_start_span_owned(tracer: Tracer, name: string, attrs: readonly Field[], ctx?: unknown): SpanHandle;
export declare function trace_end_span_owned(tracer: Tracer, handle: SpanHandle, is_ok: boolean, err_msg: string): void;
export declare function trace_record_event_owned(tracer: Tracer, handle: SpanHandle, name: string, attrs: readonly Field[]): void;
export declare function trace_begin_active_span_opts(handle: SpanHandle, kind: number): number;
export declare function trace_take_active_guard(): number;
export declare function trace_guard_handle(guard: number): SpanHandle;
export declare function trace_guard_kind(guard: number): number;
export declare function trace_claim_guard_close(guard: number): boolean;
export declare function trace_pop_active_span_ctx(guard: number): void;
export declare function trace_create_live_tracer(): number;
export declare function trace_start_root(tracer_id: number, name: string, attrs: readonly Field[]): SpanHandle;
export declare function trace_take_pending_handle(): SpanHandle;
export declare function trace_end_span_raw(handle: SpanHandle, is_ok: boolean, err_msg: string): void;

// ---- Metrics ----

export interface MetricsStats {
  readonly exported_count: number;
  readonly dropped_count: number;
  readonly cardinality_overflow_count: number;
}

interface HistogramState {
  readonly count: number;
  readonly sum: number;
  readonly min: number;
  readonly max: number;
  readonly bounds: readonly number[];
  readonly counts: Uint32Array;
}

export type MetricSample = Series & { readonly timestamp_ms: number } & (
  | { readonly kind: "counter" | "gauge"; readonly value: number }
  | ({ readonly kind: "histogram" } & HistogramState)
  | { readonly kind: "histogram"; readonly value: number }
);

export interface MetricsOptions extends SinkOptions<readonly MetricSample[], TelemetrySink<readonly MetricSample[]>> {
  readonly maxCardinality?: number;
  readonly maxBufferSize?: number;
  readonly histogramBounds?: readonly number[];
}

export interface MetricsByKey {
  readonly counters: Readonly<Record<string, number>>;
  readonly gauges: Readonly<Record<string, number>>;
  readonly histograms: Readonly<Record<string, HistogramState>>;
  readonly queueLength: number;
  readonly stats: MetricsStats;
}

interface Series {
  readonly name: string;
  readonly labels: string;
}

export interface MetricsSnapshot {
  readonly counters: readonly (Series & { readonly value: number })[];
  readonly gauges: readonly (Series & { readonly value: number })[];
  readonly histograms: readonly (Series & Omit<HistogramState, "counts"> & { readonly counts: readonly number[]; readonly cumulative: true })[];
  readonly stats: MetricsStats;
}

type RecordMetric = (name: string, value: number, labels?: readonly MetricLabel[], ctx?: unknown) => void;

export declare function resetSimMetrics(opts?: MetricsOptions, ctxOrEnv?: unknown): void;
export declare function resetLiveMetrics(opts?: MetricsOptions): void;
export declare function getSimMetrics(ctxOrEnv?: unknown): MetricsByKey;
export declare function getLiveMetrics(): MetricsByKey;
export declare function metrics_make_dynamic_label(key: string, value: string): MetricLabel;
export declare function metrics_take_last_snapshot(providerStats: MetricsStats): MetricsSnapshot;
export declare function live_metrics_get_stats(): MetricsStats;
export declare const live_metrics_counter_inc: RecordMetric;
export declare const live_metrics_gauge_set: RecordMetric;
export declare const live_metrics_histogram_observe: RecordMetric;
export declare function live_metrics_flush(): void;
export declare function sim_metrics_get_stats(ctx?: unknown): MetricsStats;
export declare const sim_metrics_counter_inc: RecordMetric;
export declare const sim_metrics_gauge_set: RecordMetric;
export declare const sim_metrics_histogram_observe: RecordMetric;
export declare function sim_metrics_flush(ctx?: unknown): void;

// ---- Crypto, JWT and JWKS ----

export interface JwtVerifyOptions {
  readonly allowed_algs: readonly ("HS256" | "RS256")[];
  readonly expected_iss: string;
  readonly expected_aud: string;
  readonly clock_skew_seconds: number;
}

export interface JwtClaims {
  readonly sub: string;
  readonly iss: string;
  readonly aud: string;
  readonly exp: number;
  readonly nbf: number;
  readonly iat: number;
  readonly jti: string;
  readonly payload_json: string;
}

/** `err_code` 0 means verified; the claims are empty for every other code. */
export interface JwtVerifyResult {
  readonly err_code: number;
  readonly claims: JwtClaims;
}

type VerifyJwt<Key extends unknown[]> = (
  ...args: [token: string, ...key: Key, opts: JwtVerifyOptions, now_epoch_ms: number]
) => Promise<JwtVerifyResult>;

export interface RsaKeyPairResult {
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
  readonly publicJwk: JsonWebKey & { readonly kid: string };
  readonly publicJwkJson: string;
  readonly kid: string;
}

export declare function crypto_base64url_encode(data: BytesInput): string;
export declare function crypto_base64url_decode_raw(raw: string): RawBytes;
export declare function crypto_equal_constant_time(a: BytesInput, b: BytesInput): boolean;
export declare function setSimJwks(url: string, jwksObj: unknown, ctxOrEnv?: unknown): void;
export declare function clearJwksCache(ctxOrEnv?: unknown): void;
/** Fetches of the simulated JWKS registry since the last `clearJwksCache`. */
export declare function getJwksFetchCount(ctxOrEnv?: unknown): number;
export declare function live_crypto_sha256(data: BytesInput): Promise<TautBytes>;
export declare function live_crypto_hmac_sha256(key: BytesInput, data: BytesInput): Promise<TautBytes>;
export declare function live_crypto_jwt_sign_hs256_raw(secret: BytesInput, payload_json: string): Promise<RawValue<string>>;
export declare const live_crypto_jwt_verify_hs256_raw: VerifyJwt<[secret: BytesInput]>;
export declare const live_crypto_jwt_verify_rs256_jwk_raw: VerifyJwt<[public_jwk_json: string]>;
export declare const live_crypto_jwt_verify_jwks_raw: VerifyJwt<[jwks_url: string | { readonly value: string }, cache_ttl_ms: number]>;
export declare const sim_crypto_sha256: typeof live_crypto_sha256;
export declare const sim_crypto_hmac_sha256: typeof live_crypto_hmac_sha256;
export declare const sim_crypto_jwt_sign_hs256_raw: typeof live_crypto_jwt_sign_hs256_raw;
export declare const sim_crypto_jwt_verify_hs256_raw: typeof live_crypto_jwt_verify_hs256_raw;
export declare const sim_crypto_jwt_verify_rs256_jwk_raw: typeof live_crypto_jwt_verify_rs256_jwk_raw;
export declare const sim_crypto_jwt_verify_jwks_raw: typeof live_crypto_jwt_verify_jwks_raw;
export declare function signJwtHs256(secret: BytesInput, payload: string | Attrs, extraHeader?: Attrs | null): Promise<string>;
export declare function generateRsaKeyPair(kid?: string): Promise<RsaKeyPairResult>;
export declare function signJwtRs256(privateKey: CryptoKey, payload: string | Attrs, kid?: string): Promise<string>;
