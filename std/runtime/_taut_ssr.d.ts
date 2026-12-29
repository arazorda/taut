// Strict TypeScript declarations for `_taut_ssr.mjs` (Two-Phase Moving-Model Streaming SSR Runtime).

export type SsrRegionKind = "static" | "resumable" | "eager";

export interface SsrRegionRecord {
  readonly mountId: string;
  readonly schemaVersion?: number;
  readonly codeVersion?: string;
  readonly stateJson?: string | unknown;
  readonly state?: unknown;
  readonly readMask?: number;
  readonly eventTable?: Record<string, string>;
  readonly moduleRef?: string | null;
  readonly kind?: SsrRegionKind;
  readonly reason?: string;
}

export interface SsrCachePolicyInput {
  readonly isGet: boolean;
  readonly isPublicAuth: boolean;
  readonly hasWrite?: boolean;
  readonly hasNonIdemp?: boolean;
  readonly hasPrivateCap?: boolean;
  readonly maxAgeS: number;
  readonly swrS: number;
}

export interface SsrScope {
  readonly signal: AbortSignal;
  readonly aborted: boolean;
  readonly closed: boolean;
  onExit(fn: () => void): void;
  onAbort(fn: (reason: unknown) => void): void;
  sleep(ms: number): Promise<void>;
  child(): SsrScope;
  abort(reason?: unknown): void;
  close(): void;
}

export interface SsrHoleMessagePayload {
  readonly holeId?: string;
  readonly readMask?: number;
  readonly parentRev?: number;
  readonly serverMsg?: unknown;
  readonly isError?: boolean;
}

export interface DeferredHoleResult {
  readonly html: string;
  readonly serverMsg?: unknown;
  readonly readMask?: number;
  readonly parentRev?: number;
  readonly status?: number;
  readonly isError?: boolean;
}

export interface DeferredHoleSpec {
  readonly id: string;
  readonly fallbackHtml?: string;
  readonly readMask?: number;
  readonly parentRev?: number;
  resolve(scope: SsrScope): Promise<DeferredHoleResult | string> | DeferredHoleResult | string;
  onError?(error: unknown, scope: SsrScope): DeferredHoleResult | string;
}

export interface SsrRequestLike {
  readonly url?: string;
  readonly headers?: Headers | Record<string, string | readonly string[] | undefined>;
  readonly signal?: AbortSignal;
}

export interface SsrShellContext {
  readonly request?: SsrRequestLike;
  readonly signal: AbortSignal;
  readonly scope: SsrScope;
  readonly isBot: boolean;
  readonly waitForAll: boolean;
  defer(hole: DeferredHoleSpec): string;
}

export interface SsrShellRedirect {
  readonly kind: "redirect";
  readonly status?: 301 | 302 | 303 | 307 | 308;
  readonly location: string;
  readonly headers?: Headers | Record<string, string>;
}

export interface SsrShellStatus {
  readonly kind: "notFound" | "unauthorized" | "forbidden" | "status";
  readonly status?: number;
  readonly title?: string;
  readonly headHtml?: string;
  readonly bodyHtml?: string;
  readonly html?: string;
  readonly headers?: Headers | Record<string, string>;
  readonly cachePolicy?: SsrCachePolicyInput;
}

export interface SsrShellOk {
  readonly kind: "ok";
  readonly status?: number;
  readonly title?: string;
  readonly headHtml?: string;
  readonly bodyHtml: string;
  readonly bodyAttrs?: string;
  readonly lang?: string;
  readonly doctype?: boolean;
  readonly isStatic?: boolean;
  readonly includeObserver?: boolean;
  readonly clientScriptSrc?: string;
  readonly clientModuleScripts?: readonly string[];
  readonly initialState?: unknown;
  readonly regions?: readonly SsrRegionRecord[];
  readonly holes?: readonly DeferredHoleSpec[];
  readonly headers?: Headers | Record<string, string>;
  readonly cachePolicy?: SsrCachePolicyInput;
}

export type SsrShellResult = SsrShellRedirect | SsrShellStatus | SsrShellOk;

export interface RenderPageStreamOptions {
  readonly request?: SsrRequestLike;
  readonly userAgent?: string;
  readonly signal?: AbortSignal;
  readonly waitForAll?: boolean;
  readonly isStatic?: boolean;
  readonly csp?: boolean | string;
  readonly chunkSize?: number;
  readonly headers?: Headers | Record<string, string>;
  resolveShell(ctx: SsrShellContext): Promise<SsrShellResult> | SsrShellResult;
}

export interface RenderPageStreamResult {
  readonly response: Response;
  readonly scope: SsrScope;
  readonly status: number;
  readonly headers: Headers;
  readonly isBot: boolean;
  readonly isStatic: boolean;
  readonly waitForAll: boolean;
  readonly chunkSize?: number;
  readonly waitUntilDone: Promise<void>;
}

export type DirectBytesEmitter<S = unknown> =
  | string
  | { readonly html: string }
  | ((state: S) => string | { readonly html: string })
  | readonly (string | { readonly html: string })[];

export declare const TAUT_STREAM_OBSERVER_JS: string;
export declare const TAUT_STREAM_OBSERVER_SHA256: string;

export declare function cspScriptSrcHeader(extra?: string): string;
export declare function renderObserverScriptTag(): string;
export declare function escapeHtmlText(val: unknown): string;
export declare function escapeHtmlAttr(val: unknown): string;
export declare function renderToString<S = unknown>(input: DirectBytesEmitter<S> | unknown, state?: S): string;
export declare function isBotUserAgent(ua: string | null | undefined): boolean;
export declare function holePlaceholder(id: string, fallbackHtml?: string): string;
export declare function renderHoleChunk(id: string, html: string, msgPayload?: SsrHoleMessagePayload): string;
export declare function emitRegionRecord(rec: SsrRegionRecord): string;
export declare function wrapResumableRegion(
  mountId: string,
  innerHtml: string,
  rec: Omit<SsrRegionRecord, "mountId"> & { readonly mountId?: string },
  tag?: string,
): string;
export declare function cacheControlHeader(policy?: SsrCachePolicyInput | null): string;
export declare function createSsrScope(parentSignal?: AbortSignal): SsrScope;
export declare function getActiveSsrScopeCount(): number;
export declare function renderPageStream(options: RenderPageStreamOptions): Promise<RenderPageStreamResult>;
export declare function createSsrResponse(options: RenderPageStreamOptions): Promise<Response>;
