// Strict TypeScript declarations for `_taut_http_client.mjs` (`Std.HttpClient` Runtime).

export type ClientHeaderInput =
  | Headers
  | Record<string, string | null | undefined>
  | ReadonlyArray<readonly [string, string]>;

export type TracePolicyCode = 0 | 1 | 2;

export interface SsrfValidationResult {
  readonly ok: boolean;
  readonly url: string;
  readonly origin: string;
  readonly reason: string;
  readonly b?: string;
  readonly al?: boolean;
}

export interface RetryAfterParseResult {
  readonly ok: boolean;
  readonly delayMs: number;
}

export type DnsLookupEntry = string | { readonly address: string; readonly family?: number };
export type DnsLookupFn = (
  hostname: string,
  opts: { readonly all: true },
) => Promise<ReadonlyArray<DnsLookupEntry>> | ReadonlyArray<DnsLookupEntry>;

export interface RawClientRequest {
  readonly method?: string;
  readonly url: string;
  readonly headers?: ClientHeaderInput | null;
  readonly body?: Uint8Array | string | null;
  readonly hasBody?: boolean;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly allowPrivate?: boolean;
  readonly allowedHosts?: readonly string[];
  readonly maxRedirects?: number;
  readonly tracePolicy?: TracePolicyCode;
  readonly traceOrigin?: string;
  readonly traceAllow?: readonly string[];
  readonly traceparent?: string;
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal | null;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly dnsLookup?: DnsLookupFn;
  readonly onChunk?: (chunk: Uint8Array) => void;
}

export type RawClientErrorKind =
  | ""
  | "ssrf"
  | "transport"
  | "timeout"
  | "aborted"
  | "too_large"
  | "redirect"
  | "invalid_config";

export interface RawClientResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: ReadonlyArray<readonly [string, string]>;
  readonly body: Uint8Array;
  readonly finalUrl: string;
  readonly kind: RawClientErrorKind;
  readonly message: string;
  readonly seenBytes: number;
}

export interface SimClientRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly redirect: "manual";
  readonly body?: Uint8Array;
  readonly signal: AbortSignal;
}

export type SimClientResponse =
  | {
      readonly ok?: true;
      readonly status?: number;
      readonly headers?: ClientHeaderInput;
      readonly body?: Uint8Array | string | null;
      readonly bodyText?: string;
      readonly chunks?: ReadonlyArray<Uint8Array | string>;
      readonly delayMs?: number;
    }
  | {
      readonly ok: false;
      readonly kind?: "transport" | "timeout" | "aborted";
      readonly message?: string;
      readonly delayMs?: number;
    };

export type SimClientHandler = (
  req: SimClientRequest,
) => SimClientResponse | Promise<SimClientResponse>;

export declare function isValidTraceparent(raw: string): boolean;
export declare function validateUrlSsrf(
  rawUrl: string,
  allowPrivate?: boolean,
  allowedHosts?: readonly string[],
): SsrfValidationResult;
export declare function shouldPropagateTrace(
  policyKind: TracePolicyCode,
  selfOrigin: string,
  allowOrigins: readonly string[],
  targetUrl: string,
): boolean;
export declare function parseRetryAfter(
  raw: string,
  nowMs?: number,
  maxWaitMs?: number,
): RetryAfterParseResult;
export declare function monoNow(): number;
export declare function simClock(deltaMs?: number): number;
export declare function liveRequest(req: RawClientRequest): Promise<RawClientResponse>;
export declare function liveRequest(
  signal: AbortSignal | null,
  req: RawClientRequest,
): Promise<RawClientResponse>;
export declare function lR(req: RawClientRequest): Promise<RawClientResponse>;
export declare function lR(
  signal: AbortSignal | null,
  req: RawClientRequest,
): Promise<RawClientResponse>;
export declare function lI(req: RawClientRequest, idempotencyKey?: string): Promise<RawClientResponse>;
export declare function lI(
  signal: AbortSignal | null,
  req: RawClientRequest,
  idempotencyKey?: string,
): Promise<RawClientResponse>;
export declare function lS(
  signal: AbortSignal | null,
  req: RawClientRequest,
  onChunk: (chunk: Uint8Array) => void,
): Promise<RawClientResponse>;
export declare function simRequest(req: RawClientRequest): Promise<RawClientResponse>;
export declare function simRequest(
  signal: AbortSignal | null,
  req: RawClientRequest,
): Promise<RawClientResponse>;
export declare function sR(req: RawClientRequest): Promise<RawClientResponse>;
export declare function sR(
  signal: AbortSignal | null,
  req: RawClientRequest,
): Promise<RawClientResponse>;
export declare function sI(req: RawClientRequest, idempotencyKey?: string): Promise<RawClientResponse>;
export declare function sI(
  signal: AbortSignal | null,
  req: RawClientRequest,
  idempotencyKey?: string,
): Promise<RawClientResponse>;
export declare function sS(
  signal: AbortSignal | null,
  req: RawClientRequest,
  onChunk: (chunk: Uint8Array) => void,
): Promise<RawClientResponse>;
export declare function setSimClientHandler(fn: SimClientHandler | null): void;
export declare function resetSimClient(): void;
