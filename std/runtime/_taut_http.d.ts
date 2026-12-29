// Strict TypeScript declarations for `_taut_http.mjs` (Exhaustive Zero-Throw HTTP Client).

import type { BoundedJsonOpts } from "./_taut_rpc";

export type HttpHeaderInput =
  | Record<string, string | null | undefined>
  | ReadonlyArray<readonly [string, string]>;

export interface HttpRequest {
  readonly method?: string;
  readonly url: string;
  readonly headers?: HttpHeaderInput | null;
  readonly body?: string | Uint8Array | null;
  readonly hasBody?: boolean;
  readonly idempotencyKey?: string | null;
  readonly timeoutMs?: number | null;
  readonly signal?: AbortSignal | null;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly credentials?: RequestCredentials;
}

export interface HttpResponseOk {
  readonly ok: true;
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly headerList: ReadonlyArray<readonly [string, string]>;
  readonly bodyText: string;
  readonly kind: "";
  readonly message: "";
}

export type HttpErrorKind = "transport" | "timeout" | "aborted";

export interface HttpResponseErr {
  readonly ok: false;
  readonly status: 0;
  readonly headers: Record<string, string>;
  readonly headerList: ReadonlyArray<readonly [string, string]>;
  readonly bodyText: "";
  readonly kind: HttpErrorKind;
  readonly message: string;
}

export type HttpResponse = HttpResponseOk | HttpResponseErr;

export interface NormalizedSimHttpRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly headerList: ReadonlyArray<readonly [string, string]>;
  readonly hasBody: boolean;
  readonly body: string | Uint8Array | null;
  readonly idempotencyKey: string | null;
  readonly timeoutMs: number | null;
  readonly signal: AbortSignal | null;
}

export type SimHttpHandlerResult =
  | {
      readonly ok: true;
      readonly status?: number;
      readonly headers?: HttpHeaderInput;
      readonly headerList?: ReadonlyArray<readonly [string, string]>;
      readonly bodyText?: string;
    }
  | {
      readonly ok: false;
      readonly kind?: HttpErrorKind;
      readonly message?: string;
    };

export type SimHttpHandler = (
  req: NormalizedSimHttpRequest,
) => SimHttpHandlerResult | Promise<SimHttpHandlerResult>;

export interface HttpSchemaLike<T = unknown> {
  _decode?(raw: unknown): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly errors?: readonly { readonly path?: readonly string[]; readonly message?: string; readonly kind?: string }[]; readonly message?: string };
  _decodeJson?(raw: unknown): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly errors?: readonly { readonly path?: readonly string[]; readonly message?: string; readonly kind?: string }[]; readonly message?: string };
  _encode?(value: T): unknown;
}

export interface HttpDecodeCheckResult {
  readonly errCode: 0 | 1 | 2;
  readonly message: string;
}

export declare function liveHttpRequest(req: HttpRequest): Promise<HttpResponse>;
export declare function simHttpRequest(req: HttpRequest): Promise<HttpResponse>;
export declare function setSimHttpHandler(fn: SimHttpHandler | null): void;
export declare function resetSimHttp(): void;
export declare function parseJsonBounded(text: string | Uint8Array, opts?: BoundedJsonOpts): unknown;
export declare function httpDecodeJsonCheck<T = unknown>(schema: HttpSchemaLike<T>, rawText: string | Uint8Array): HttpDecodeCheckResult;
export declare function httpDecodeJsonTake<T = unknown>(): T;
export declare function httpEncodeJson<T = unknown>(schema: HttpSchemaLike<T>, value: T): string;
