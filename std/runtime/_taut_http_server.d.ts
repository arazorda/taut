// Strict TypeScript declarations for `_taut_http_server.mjs` (SPEC v3.4 §C.4 Fetch HTTP/SSE Server).

export interface DecodeIssue {
  readonly path: readonly string[];
  readonly kind: string;
  readonly message: string;
}

export type DecodeOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly error?: unknown;
      readonly errors?: readonly Partial<DecodeIssue>[];
      readonly issues?: readonly Partial<DecodeIssue>[];
      readonly message?: string;
      readonly kind?: string;
    };

export interface WireSchemaLike<T = unknown> {
  _decode?(raw: unknown): DecodeOutcome<T>;
  _encode?(value: T): unknown;
}

export type DecoderLike<T = unknown> =
  | WireSchemaLike<T>
  | ((raw: unknown) => DecodeOutcome<T> | T);

export type EncoderLike<T = unknown> =
  | WireSchemaLike<T>
  | ((value: T) => unknown);

export interface RequestScope {
  readonly signal: AbortSignal;
  readonly aborted: boolean;
  readonly closed: boolean;
  onAbort(fn: (reason?: unknown) => void | Promise<void>): void;
  onExit(fn: (reason?: unknown) => void | Promise<void>): void;
  abort(reason?: unknown): void;
  close(isAbort?: boolean): Promise<void>;
}

export interface CsrfCheckOptions {
  readonly allowedOrigin?: string | readonly string[] | null;
  readonly cookieAuth?: boolean;
}

export interface CsrfCheckResult {
  readonly ok: boolean;
  readonly reason: string;
}

export type AuthVerifyResult<P = unknown> =
  | P
  | null
  | undefined
  | false
  | { readonly ok: true; readonly principal?: P; readonly value?: P }
  | { readonly ok: false; readonly error?: unknown };

export type AuthVerifier<P = unknown> = (
  req: Request,
  scope: RequestScope,
) => AuthVerifyResult<P> | Promise<AuthVerifyResult<P>>;

export interface SseEmitter<T = unknown> {
  readonly instanceId: string;
  readonly scope: RequestScope;
  readonly signal: AbortSignal;
  send(data: T, id?: string | number | null, event?: string | null): void;
  error(err: unknown): void;
  defect(err: unknown): void;
  close(): void;
}

export type SseCleanup = () => void | Promise<void>;

export type SseSource<T = unknown> =
  | AsyncIterable<T>
  | ((emitter: SseEmitter<T>) => void | SseCleanup | Promise<void | SseCleanup>)
  | {
      readonly instanceId?: string;
      start?(emitter: SseEmitter<T>): void | SseCleanup | Promise<void | SseCleanup>;
      subscribe?(emitter: SseEmitter<T>): void | SseCleanup | Promise<void | SseCleanup>;
    };

export interface RouteContext<
  Params = Record<string, string>,
  Query = Record<string, string | string[]>,
  Body = unknown,
  Principal = unknown,
> {
  readonly req: Request;
  readonly url: URL;
  readonly params: Params;
  readonly query: Query;
  readonly body: Body;
  readonly principal: Principal;
  readonly signal: AbortSignal;
  readonly scope: RequestScope;
  readonly headers: Headers;
  readonly cookies: Record<string, string>;
  readonly traceId: string;
}

export type HttpRouteMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD";

export interface HttpRouteDescriptor<
  Params = Record<string, string>,
  Query = Record<string, string | string[]>,
  Body = unknown,
  Principal = unknown,
  Result = unknown,
> {
  readonly name?: string;
  readonly method: HttpRouteMethod;
  readonly path: string;
  readonly pathParams?: readonly string[];
  readonly queryParams?: readonly string[];
  readonly bodyMode?: "none" | "single" | "object";
  readonly bodyParamNames?: readonly string[];
  readonly auth?: string | null;
  readonly authPolicy?: string;
  readonly cookieAuth?: boolean;
  readonly idempotent?: boolean;
  readonly okStatus?: number;
  readonly status?: Readonly<Record<string, number>>;
  readonly statusMap?: Readonly<Record<string, number>>;
  readonly sse?: boolean;
  readonly isStream?: boolean;
  readonly maxBodyBytes?: number;
  readonly keepAliveMs?: number;
  readonly contentTypes?: readonly string[];
  readonly allowMultipart?: boolean;
  readonly decodeParams?: DecoderLike<Params>;
  readonly decodeQuery?: DecoderLike<Query>;
  readonly decodeBody?: DecoderLike<Body>;
  readonly bodySchema?: WireSchemaLike<Body>;
  readonly encodeResponse?: EncoderLike<Result>;
  readonly encodeError?: EncoderLike<unknown>;
  readonly encodeEvent?: EncoderLike<unknown>;
  handler(ctx: RouteContext<Params, Query, Body, Principal>): Result | Response | SseSource<Result> | Promise<Result | Response | SseSource<Result>>;
}

export interface DefectEvent {
  readonly traceId: string;
  readonly error: unknown;
  readonly req: Request;
  readonly route: HttpRouteDescriptor | null;
}

export interface CreateHttpHandlerOptions {
  readonly routes: readonly HttpRouteDescriptor<any, any, any, any, any>[];
  readonly authVerifiers?: Readonly<Record<string, AuthVerifier<any>>>;
  readonly allowedOrigin?: string | readonly string[] | null;
  readonly maxBodyBytes?: number;
  readonly keepAliveMs?: number;
  readonly onDefect?: (event: DefectEvent) => void;
}

export type FetchHttpHandler = (req: Request) => Promise<Response>;

export interface ServeHttpOptions {
  readonly port?: number;
  readonly hostname?: string;
  readonly signal?: AbortSignal | null;
  readonly preferNodeHttp?: boolean;
}

export interface RunningHttpServer {
  readonly port: number;
  readonly hostname: string;
  readonly url: string;
  close(): Promise<void>;
}

export interface SseResponseOptions {
  readonly scope?: RequestScope;
  readonly instanceId?: string | null;
  readonly keepAliveMs?: number;
  readonly encodeEvent?: EncoderLike<unknown> | null;
  readonly encodeError?: EncoderLike<unknown> | null;
  readonly onDefect?: ((event: DefectEvent) => void) | null;
  readonly req?: Request | null;
  readonly route?: HttpRouteDescriptor | null;
  readonly extraHeaders?: Readonly<Record<string, string>> | null;
}

export interface BoundedBodyResult {
  readonly ok: boolean;
  readonly status: number;
  readonly bytes: Uint8Array | null;
}

export interface MultipartLimits {
  readonly maxFileBytes?: number;
  readonly maxFiles?: number;
  readonly maxFields?: number;
  readonly maxFieldBytes?: number;
  readonly maxHeaderBytes?: number;
}

export interface MultipartPart {
  readonly name: string;
  readonly filename: string | null;
  readonly isFile: boolean;
  readonly contentType: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly stream: ReadableStream<Uint8Array>;
  bytes(): Promise<Uint8Array>;
  text(): Promise<string>;
}

export interface CompiledRouteSegment {
  readonly dynamic: boolean;
  readonly name?: string;
  readonly value?: string;
}

export interface CompiledRoute {
  readonly route: HttpRouteDescriptor;
  readonly method: string;
  readonly path: string;
  readonly segs: readonly CompiledRouteSegment[];
  readonly staticWeight: number;
}

export interface RouteMatchEntry {
  readonly compiled: CompiledRoute;
  readonly params: Record<string, string>;
}

export interface RouteMatchResult {
  readonly matches: readonly RouteMatchEntry[];
  readonly invalidEncoding: boolean;
}

export declare function checkCsrf(req: Request, opts?: CsrfCheckOptions): CsrfCheckResult;
export declare function createRequestScope(parentSignal?: AbortSignal | null): RequestScope;
export declare function matchRoute(
  compiledRoutes: readonly CompiledRoute[],
  pathname: string,
): RouteMatchResult;
export declare function readBoundedBody(req: Request, maxBytes?: number): Promise<BoundedBodyResult>;
export declare function createSseResponse<T = unknown>(
  source: SseSource<T>,
  opts?: SseResponseOptions,
): Response;
export declare function parseMultipartStream(
  req: Request,
  limits?: MultipartLimits,
): AsyncGenerator<MultipartPart, void, void>;
export type TautOption<T> =
  | { readonly tag: "Some" | "None"; readonly _0?: T }
  | { readonly _tag: 0 | 1; readonly _0?: T };

export type SecretTextLike =
  | string
  | { readonly _secret: string }
  | { readonly _v: string }
  | { readonly _tautSecret: true; readonly value: string };

export interface CreateTautHttpServerOptions extends CreateHttpHandlerOptions {
  readonly staticDir?: string | null;
  readonly baseDir?: string | null;
  readonly spaFallback?: string | null;
  readonly healthPath?: string | null;
  readonly metricsPath?: string | null;
  readonly metricsBearerToken?: SecretTextLike | null;
  readonly otlpEndpoint?: string | null;
  readonly otlpServiceName?: string | null;
  readonly gracefulShutdownMs?: number;
}

export interface TautHttpServerHandler extends FetchHttpHandler {
  drain(timeoutMs?: number): Promise<void>;
  flushOtlp(timeoutMs?: number): Promise<void>;
}

export interface ServeModulesOptions {
  readonly hostname?: string;
  readonly port?: number;
  readonly allowed_origin?: string;
  readonly allowedOrigin?: string | readonly string[] | null;
  readonly max_body_bytes?: number;
  readonly maxBodyBytes?: number;
  readonly keep_alive_ms?: number;
  readonly keepAliveMs?: number;
  readonly static_dir?: string | TautOption<string> | null;
  readonly staticDir?: string | null;
  readonly spa_fallback?: string | TautOption<string> | null;
  readonly spaFallback?: string | null;
  readonly health_path?: string | TautOption<string> | null;
  readonly healthPath?: string | null;
  readonly metrics_path?: string | TautOption<string> | null;
  readonly metricsPath?: string | null;
  readonly metrics_bearer_token?: SecretTextLike | TautOption<SecretTextLike> | null;
  readonly metricsBearerToken?: SecretTextLike | null;
  readonly otlp_endpoint?: string | TautOption<string> | null;
  readonly otlpEndpoint?: string | null;
  readonly otlp_service_name?: string | TautOption<string> | null;
  readonly otlpServiceName?: string | null;
  readonly graceful_shutdown_ms?: number;
  readonly gracefulShutdownMs?: number;
  readonly install_signal_handlers?: boolean;
  readonly installSignalHandlers?: boolean;
}

export interface RawServeModulesResult {
  readonly ok: boolean;
  readonly handle_id: number;
  readonly port: number;
  readonly url: string;
  readonly err_msg: string;
}

export declare function createHttpHandler(opts: CreateHttpHandlerOptions): FetchHttpHandler;
export declare function createTautHttpServer(opts?: CreateTautHttpServerOptions): TautHttpServerHandler;
export declare function serveHttp(
  handler: FetchHttpHandler,
  opts?: ServeHttpOptions,
): Promise<RunningHttpServer>;
export declare function serveModules(
  baseDir: string,
  routeModules?: readonly string[],
  opts?: ServeModulesOptions,
): Promise<RunningHttpServer>;
export declare function serve_modules_raw(
  baseDir: string,
  routeModules: readonly string[],
  opts: ServeModulesOptions,
): Promise<RawServeModulesResult>;
export declare function close_running_server_raw(handleId: number): Promise<void>;
