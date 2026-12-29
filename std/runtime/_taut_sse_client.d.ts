// Strict TypeScript declarations for `_taut_sse_client.mjs` (SPEC v3.4 §C.4 & §D.3 SSE Client).

import type { DecoderLike } from "./_taut_http_server";

export type SseHeaderInput =
  | Headers
  | Readonly<Record<string, string | null | undefined>>
  | ReadonlyArray<readonly [string, string]>;

export interface SseEventMeta {
  readonly id: string | null;
  readonly event: string;
  readonly instanceId: string | null;
  readonly revision: number | bigint | null;
  readonly key: string;
  readonly sourceId: string;
  readonly epoch: number;
}

export interface SseOpenInfo {
  readonly key: string;
  readonly sourceId: string;
  readonly epoch: number;
  readonly instanceId: string;
  readonly instanceChanged: boolean;
  readonly reconnected: boolean;
}

export type SseErrorKind =
  | "HttpError"
  | "StreamError"
  | "StreamDefect"
  | "DecodeError"
  | "TransportError";

export interface SseErrorInfo {
  readonly kind: SseErrorKind;
  readonly terminal: true;
  readonly key: string;
  readonly sourceId: string;
  readonly epoch: number;
  readonly instanceId: string | null;
  readonly status?: number;
  readonly body?: string;
  readonly error?: unknown;
  readonly traceId?: string | null;
  readonly errors?: readonly unknown[];
  readonly rawData?: string;
  readonly message: string;
}

export interface SseReconnectInfo {
  readonly key: string;
  readonly sourceId: string;
  readonly epoch: number;
  readonly attempt: number;
  readonly delayMs: number;
  readonly lastEventId: string | null;
  readonly cause: {
    readonly kind: SseErrorKind;
    readonly status?: number;
    readonly message: string;
  };
}

export interface SubscribeSseOptions<T = unknown> {
  readonly url: string;
  readonly headers?: SseHeaderInput;
  readonly key?: string;
  readonly sourceId?: string | null;
  readonly revision?: ((event: T) => number | bigint | null | undefined) | null;
  readonly decode?: DecoderLike<T> | null;
  readonly onEvent?: ((event: T, meta: SseEventMeta) => void) | null;
  readonly onError?: ((error: SseErrorInfo) => void) | null;
  readonly onOpen?: ((info: SseOpenInfo) => void) | null;
  readonly onReconnect?: ((info: SseReconnectInfo) => void) | null;
  readonly fetchImpl?: typeof globalThis.fetch | null;
  readonly backoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly maxRetries?: number;
  readonly jitter?: ((attempt: number) => number) | null;
  readonly lastEventId?: string | null;
  readonly reconnect?: boolean;
  readonly signal?: AbortSignal | null;
}

export interface SseSubscriptionState {
  readonly key: string;
  readonly sourceId: string;
  readonly epoch: number;
  readonly active: boolean;
  readonly closed: boolean;
  readonly instanceId: string | null;
  readonly lastRevision: number | bigint | null;
  readonly lastEventId: string | null;
  readonly reconnectCount: number;
}

export interface SseSubscription {
  readonly url: string;
  readonly key: string;
  readonly sourceId: string;
  readonly epoch: number;
  readonly active: boolean;
  getState(): SseSubscriptionState;
  unsubscribe(): void;
  close(): void;
  abort(): void;
}

export declare function subscribeSse<T = unknown>(
  opts: SubscribeSseOptions<T>,
): SseSubscription;
