export type SecretHeaderValue = string | { _secret: string } | { _tautSecret: true; value: string };

export interface OtlpRelayOptions {
  /** Disabled by default; must be explicitly set `true` to accept requests. */
  enabled?: boolean;
  /** Fixed upstream OTLP collector base URL (http:// or https://). */
  upstream?: string;
  /** Allowed browser `Origin` header values (strict CSRF/Origin allowlist). */
  origins?: readonly string[];
  /** Application name used to overwrite `service.name = "<app>-browser"`. */
  app?: string;
  /** Server-only upstream `Authorization` secret header (never exposed to browser). */
  auth?: SecretHeaderValue;
  /** Per-client token bucket burst capacity (default: 30). */
  burst?: number;
  /** Per-client token bucket refill rate in requests/second (default: 5). */
  rps?: number;
  /** Global UTC daily byte budget across accepted requests (default: 50,000,000). */
  daily?: number;
  /** Single-flight status probe cache TTL in ms (default: 30,000). */
  ttl?: number;
  /** Upstream status probe timeout in ms (default: 2,000). */
  probe?: number;
  /** Extracts trusted client bucket key (e.g. peer socket IP). */
  key?: (req: Request) => string;
  /** Injectable Fetch implementation for testing. */
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  /** Injectable wall-clock ms provider for testing. */
  now?: () => number;
}

export interface OtlpRelay {
  handle(req: Request): Promise<Response>;
}

export declare function createOtlpRelay(opts?: OtlpRelayOptions): OtlpRelay;
