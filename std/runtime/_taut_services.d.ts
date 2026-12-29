// Strict TypeScript declarations for `_taut_services.mjs`
// (Clock, Random, Config, Logging, Tracing, Metrics, Crypto & Sim Service Runtime).

export declare const DEFAULT_HISTOGRAM_BOUNDS: readonly number[];

export interface Xoshiro128StarStar {
  nextU32(): number;
  nextIntRange(lo: number, hi: number): number;
  nextBytes(n: number): Uint8Array;
}

export interface SimEnvOptions {
  readonly seed?: number;
  readonly startMs?: number;
  readonly monoMs?: number;
  readonly config?: Readonly<Record<string, string>>;
  readonly minLogLevel?: number | string;
  readonly maxBuffer?: number;
  readonly metricOpts?: Record<string, unknown>;
}

export interface SimEnv {
  clockEpochMs: number;
  clockMonoMs: number;
  rng: Xoshiro128StarStar;
  config: Record<string, string>;
  logs: unknown[];
  spans: unknown[];
  metrics: unknown;
  jwks: Map<string, unknown>;
  readonly [key: string]: unknown;
}

export interface LoggingOptions {
  readonly minLevel?: number | string;
  readonly maxBuffer?: number;
  readonly sink?: ((entry: unknown) => void) | null;
  readonly exporter?: ((batch: readonly unknown[]) => void | Promise<void>) | null;
  readonly writer?: ((line: string) => void) | null;
  readonly flush_async?: ((deadlineMs?: number) => Promise<void>) | null;
}

export interface TracingOptions {
  readonly maxBuffer?: number;
  readonly sink?: ((span: unknown) => void) | null;
  readonly exporter?: ((batch: readonly unknown[]) => void | Promise<void>) | null;
  readonly flush_async?: ((deadlineMs?: number) => Promise<void>) | null;
}

export interface TelemetryStats {
  readonly emitted?: number;
  readonly dropped?: number;
  readonly flushed?: number;
  readonly buffered?: number;
  readonly [key: string]: unknown;
}

export interface TelSpanContext {
  readonly traceId?: string;
  readonly spanId?: string;
  readonly trace_id?: string;
  readonly span_id?: string;
  readonly traceFlags?: number;
  readonly [key: string]: unknown;
}

export interface RsaKeyPairResult {
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
  readonly publicJwk: Record<string, unknown>;
  readonly publicJwkJson: string;
  readonly kid: string;
}

// PRNG & Sim Environment
export declare function createXoshiro128StarStar(seed?: number): Xoshiro128StarStar;
export declare function createSimEnv(opts?: SimEnvOptions): SimEnv;
export declare function attachSimEnv<C extends object>(ctx: C, optsOrEnv?: SimEnvOptions | SimEnv): SimEnv;
export declare function getSimEnv(ctxOrEnv?: unknown): SimEnv;
export declare function withSimEnv<T>(envOrOpts: SimEnvOptions | SimEnv, fn: (env: SimEnv) => T): T;
export declare function bindSimContext<T>(simCtx: T): T;
export declare function resetAllSimServices(opts?: SimEnvOptions, ctxOrEnv?: unknown): SimEnv;

// Clock
export declare function setSimClock(epochMs: number, monoMs?: number, ctxOrEnv?: unknown): void;
export declare function advanceSimClock(deltaMs: number, ctxOrEnv?: unknown): number;
export declare function resetSimClock(startMs?: number, ctxOrEnv?: unknown): void;
export declare function live_clock_now(): number;
export declare function live_clock_monotonic(): number;
export declare function sim_clock_now(ctx?: unknown): number;
export declare function sim_clock_monotonic(ctx?: unknown): number;

// Random & UUID
export declare function resetSimRandom(seed?: number, ctxOrEnv?: unknown): void;
export declare function live_random_bytes_raw(n: number): Uint8Array;
export declare function live_random_int_range_raw(lo: number, hi: number): number;
export declare function sim_random_bytes_raw(n: number, ctx?: unknown): Uint8Array;
export declare function sim_random_int_range_raw(lo: number, hi: number, ctx?: unknown): number;
export declare function live_random_bytes(n: number): number[];
export declare function live_random_int_range(lo: number, hi: number): number;
export declare function sim_random_bytes(n: number, ctx?: unknown): number[];
export declare function sim_random_int_range(lo: number, hi: number, ctx?: unknown): number;
export declare function format_uuid_v4_raw(rand16: Uint8Array | readonly number[]): string;
export declare function format_uuid_v7_raw(epochMs: number, rand10: Uint8Array | readonly number[]): string;
export declare function format_uuid_v4(rand16: Uint8Array | readonly number[]): string;
export declare function format_uuid_v7(epochMs: number, rand10: Uint8Array | readonly number[]): string;

// Config
export declare function setLiveEnv(envObj: Readonly<Record<string, string | undefined>> | null): void;
export declare function setSimConfig(record: Readonly<Record<string, string>>, ctxOrEnv?: unknown): void;
export declare function live_config_snapshot(): string;
export declare function sim_config_snapshot(ctx?: unknown): string;
export declare function config_validate_raw(schema: unknown, rawJson: string): { readonly ok: boolean; readonly error?: unknown; readonly errors?: readonly unknown[] };
export declare function config_extract_ok<T = unknown>(schema: unknown, rawJson: string): T;
export declare function decodeConfigJs<T = unknown>(
  schema: unknown,
  rawObjOrJson: unknown,
): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly errors: readonly unknown[] };

// Telemetry Context & Scope Binding
export declare function withTelFields<T>(ctx: unknown, fields: Readonly<Record<string, unknown>>, fn: (ctx: unknown) => T): T;
export declare function withSuppressedTracing<T>(ctx: unknown, fn: (ctx: unknown) => T): T;
export declare function trace_bind_scope_span(scope: unknown, handle: unknown): void;
export declare function trace_bind_scope_suppressed(scope: unknown): void;
export declare function isTracingSuppressed(ctx?: unknown): boolean;
export declare function createTelSpanContext(ctx: unknown, spanCtx: TelSpanContext): unknown;

// Logging
export declare function log_stage_frame(fields: unknown): unknown;
export declare function log_take_staged_frame(): unknown;
export declare function log_push_active_frame(frame: unknown): unknown;
export declare function log_pop_active_frame(token: unknown): void;
export declare function log_cleanup_frame(frame: unknown): void;
export declare function log_eval_fields_thunk<T = unknown>(thunk: () => T): T;
export declare function configureLogging(opts?: LoggingOptions): void;
export declare function setLiveLogSink(sink: ((entry: unknown) => void) | null, opts?: LoggingOptions): void;
export declare function resetLiveLogging(opts?: LoggingOptions): void;
export declare function getLogStats(): TelemetryStats;
export declare function live_log_flush(): void;
export declare function live_log_flush_async(deadlineMs?: number): Promise<void>;
export declare function flushLogsAsync(deadlineMs?: number): Promise<void>;
export declare function setLiveLogWriter(fn: ((line: string) => void) | null): void;
export declare function setLiveLogLevel(level: number | string): void;
export declare function setSimLogLevel(level: number | string, ctxOrEnv?: unknown): void;
export declare function getSimLogs(ctxOrEnv?: unknown): readonly unknown[];
export declare function resetSimLogs(ctxOrEnv?: unknown): void;
export declare function live_log_enabled(level: number | string): boolean;
export declare function sim_log_enabled(level: number | string, ctx?: unknown): boolean;
export declare function live_log_emit(level: number | string, message: string, fields?: unknown, ctx?: unknown): void;
export declare function sim_log_emit(level: number | string, message: string, fields?: unknown, ctx?: unknown): void;

// Tracing
export declare function trace_parse_traceparent_ctx(raw: string): TelSpanContext | null;
export declare function trace_format_traceparent_with_flags(trace_id: string, span_id: string, trace_flags: number): string;
export declare function trace_push_span_opts(kind: unknown, links: unknown): unknown;
export declare function trace_pop_span_opts(token: unknown): void;
export declare function trace_stage_exit_cause(guard: unknown, kind: unknown, outcome_code: number, detail_tag: string): void;
export declare function trace_clear_staged_exit_cause(): void;
export declare function trace_set_active_attr(trace_id: string, span_id: string, attr: unknown): void;
export declare function configureTracing(opts?: TracingOptions): void;
export declare function setLiveSpanSink(sink: ((span: unknown) => void) | null, opts?: TracingOptions): void;
export declare function resetLiveTracing(opts?: TracingOptions): void;
export declare function live_trace_flush(): void;
export declare function live_trace_flush_async(deadlineMs?: number): Promise<void>;
export declare function flushTraceAsync(deadlineMs?: number): Promise<void>;
export declare function getTraceStats(): TelemetryStats;
export declare function getSimSpans(ctxOrEnv?: unknown): readonly unknown[];
export declare function getTraceDropCount(ctxOrEnv?: unknown): number;
export declare function resetSimTraces(seed?: number, ctxOrEnv?: unknown): void;
export declare function spanTimesToUnixNanoStrings(span: Record<string, unknown>): { readonly startTimeUnixNano: string; readonly endTimeUnixNano: string };
export declare function trace_create_live_tracer_state(): unknown;
export declare function trace_create_sim_tracer_state(ctx?: unknown): unknown;
export declare function trace_create_live_tracer(): unknown;
export declare function trace_create_sim_tracer(): unknown;
export declare function trace_start_span_owned(tracer: unknown, name: string, attrs: unknown, ctx?: unknown): unknown;
export declare function trace_end_span_owned(tracer: unknown, handle: unknown, is_ok: boolean, err_msg: string): void;
export declare function trace_record_event_owned(tracer: unknown, handle: unknown, name: string, attrs: unknown): void;
export declare function trace_begin_active_span_opts(handle: unknown, kind: unknown): unknown;
export declare function trace_begin_active_span(handle: unknown): unknown;
export declare function trace_take_active_guard(): unknown;
export declare function trace_guard_handle(guard: unknown): unknown;
export declare function trace_guard_kind(guard: unknown): unknown;
export declare function trace_pop_active_span_ctx(guard: unknown): void;
export declare function trace_claim_guard_close(guard: unknown): boolean;
export declare function trace_push_parent_hint(trace_id: string, span_id: string): unknown;
export declare function trace_pop_parent_hint(token: unknown): void;
export declare function trace_start_root(tracer_id: unknown, name: string, attrs: unknown, ctx?: unknown): unknown;
export declare function trace_start_child(tracer_id: unknown, parent_trace_id: string, parent_span_id: string, name: string, attrs: unknown, ctx?: unknown): unknown;
export declare function trace_take_pending_handle(ctx?: unknown): unknown;
export declare function trace_end_span_raw(handle: unknown, is_ok: boolean, err_msg: string, ctx?: unknown): void;
export declare function trace_end_span(handle: unknown, status: unknown, ctx?: unknown): void;
export declare function trace_end_span_if_open(handle: unknown, ctx?: unknown): void;
export declare function trace_record_event(handle: unknown, name: string, attrs: unknown, ctx?: unknown): void;
export declare function trace_format_traceparent_str(trace_id: string, span_id: string): string;
export declare function trace_format_traceparent(trace_id: string, span_id: string): string;

// Metrics
export declare function configureMetrics(opts?: Record<string, unknown>, ctxOrEnv?: unknown): void;
export declare function configureLiveMetrics(opts?: Record<string, unknown>): void;
export declare function resetSimMetrics(opts?: Record<string, unknown>, ctxOrEnv?: unknown): void;
export declare function resetLiveMetrics(opts?: Record<string, unknown>): void;
export declare function getSimMetrics(ctxOrEnv?: unknown): unknown;
export declare function getLiveMetrics(): unknown;
export declare function getSimMetricsSnapshot(ctxOrEnv?: unknown): unknown;
export declare function getLiveMetricsSnapshot(): unknown;
export declare function metrics_make_dynamic_label(key: string, value: string): unknown;
export declare function metrics_take_last_snapshot(fallback_stats?: unknown): unknown;
export declare function getMetricsStats(ctxOrEnv?: unknown): TelemetryStats;
export declare function metrics_get_stats(ctxOrEnv?: unknown): TelemetryStats;
export declare function sim_metrics_get_stats(ctx?: unknown): TelemetryStats;
export declare function live_metrics_get_stats(): TelemetryStats;
export declare function live_metrics_counter_inc(name: string, delta: number, labels?: unknown): void;
export declare function live_metrics_gauge_set(name: string, value: number, labels?: unknown): void;
export declare function live_metrics_histogram_observe(name: string, value: number, labels?: unknown): void;
export declare function live_metrics_flush(): void;
export declare function live_metrics_flush_async(deadlineMs?: number): Promise<void>;
export declare function sim_metrics_counter_inc(name: string, delta: number, labels?: unknown, ctx?: unknown): void;
export declare function sim_metrics_gauge_set(name: string, value: number, labels?: unknown, ctx?: unknown): void;
export declare function sim_metrics_histogram_observe(name: string, value: number, labels?: unknown, ctx?: unknown): void;
export declare function sim_metrics_flush(ctx?: unknown): void;
export declare function sim_metrics_flush_async(deadlineMs?: number, ctx?: unknown): Promise<void>;
export declare function flushMetricsAsync(deadlineMs?: number, ctxOrEnv?: unknown): Promise<void>;
export declare function flushTelemetryAsync(deadlineMs?: number): Promise<void>;

// Crypto & JWT / JWKS
export declare function base64urlEncodeBytes(u8: Uint8Array): string;
export declare function base64urlDecodeBytes(str: string): Uint8Array;
export declare function crypto_base64url_encode(data: Uint8Array | readonly number[] | Record<string, unknown>): string;
export declare function crypto_base64url_decode_raw(raw: string): { readonly ok: boolean; readonly bytes?: Uint8Array; readonly error?: string };
export declare function crypto_base64url_decode(raw: string): { readonly ok: boolean; readonly bytes?: number[]; readonly error?: string };
export declare function equalConstantTimeBytes(a: Uint8Array, b: Uint8Array): boolean;
export declare function crypto_equal_constant_time(a: unknown, b: unknown): boolean;
export declare function setSimJwks(url: string, jwksObj: unknown, ctxOrEnv?: unknown): void;
export declare function clearJwksCache(ctxOrEnv?: unknown): void;
export declare function getJwksFetchCount(ctxOrEnv?: unknown): number;
export declare function live_crypto_sha256(data: unknown): Promise<unknown>;
export declare function live_crypto_hmac_sha256(key: unknown, data: unknown): Promise<unknown>;
export declare function live_crypto_jwt_sign_hs256_raw(secret: unknown, payload_json: string): Promise<unknown>;
export declare function live_crypto_jwt_verify_hs256_raw(token: string, secret: unknown, opts: unknown, now_epoch_ms: number): Promise<unknown>;
export declare function live_crypto_jwt_verify_rs256_jwk_raw(token: string, public_jwk_json: string, opts: unknown, now_epoch_ms: number): Promise<unknown>;
export declare function live_crypto_jwt_verify_jwks_raw(token: string, jwks_url: string, cache_ttl_ms: number, opts: unknown, now_epoch_ms: number): Promise<unknown>;
export declare function sim_crypto_sha256(data: unknown): Promise<unknown>;
export declare function sim_crypto_hmac_sha256(key: unknown, data: unknown): Promise<unknown>;
export declare function sim_crypto_jwt_sign_hs256_raw(secret: unknown, payload_json: string): Promise<unknown>;
export declare function sim_crypto_jwt_verify_hs256_raw(token: string, secret: unknown, opts: unknown, now_epoch_ms: number): Promise<unknown>;
export declare function sim_crypto_jwt_verify_rs256_jwk_raw(token: string, public_jwk_json: string, opts: unknown, now_epoch_ms: number): Promise<unknown>;
export declare function sim_crypto_jwt_verify_jwks_raw(token: string, jwks_url: string, cache_ttl_ms: number, opts: unknown, now_epoch_ms: number): Promise<unknown>;
export declare function signJwtHs256(secret: string | Uint8Array, payload: Record<string, unknown>, extraHeader?: Record<string, unknown> | null): Promise<string>;
export declare function generateRsaKeyPair(kid?: string): Promise<RsaKeyPairResult>;
export declare function signJwtRs256(privateKey: CryptoKey, payload: Record<string, unknown>, kid?: string): Promise<string>;
