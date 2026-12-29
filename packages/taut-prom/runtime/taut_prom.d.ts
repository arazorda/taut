export declare const CONTENT_TYPE_OPENMETRICS: "application/openmetrics-text; version=1.0.0; charset=utf-8";
export declare const CONTENT_TYPE_PROMETHEUS: "text/plain; version=0.0.4; charset=utf-8";

export type SecretToken = string | { _secret: string } | { _tautSecret: true; value: string };
export type ExpositionFormat = "openmetrics" | "prometheus";

export type MetricLabelsInput =
  | string
  | Record<string, unknown>
  | Array<[string, unknown]>
  | Array<{ key: string; value: unknown }>
  | null
  | undefined;

export interface HistogramSeries {
  name?: string;
  labels?: MetricLabelsInput;
  bounds: readonly number[] | ArrayLike<number>;
  counts: readonly number[] | ArrayLike<number>;
  count?: number;
  sum?: number;
  cumulative?: boolean;
}

export interface StdMetricsSnapshot {
  counters?: Record<string, number> | Array<{ name: string; labels?: MetricLabelsInput; value: number }>;
  gauges?: Record<string, number> | Array<{ name: string; labels?: MetricLabelsInput; value: number }>;
  histograms?: Record<string, HistogramSeries> | Array<HistogramSeries & { name: string }>;
  stats?: {
    exported_count?: number;
    dropped_count?: number;
    cardinality_overflow_count?: number;
  };
}

export interface PoolStats {
  idle?: number;
  leased?: number;
  opening?: number;
  draining?: number;
  quarantined?: number;
  capacity?: number;
  waiters?: number;
  acquiresTotal?: number;
  acquires_total?: number;
  timeoutsTotal?: number;
  timeouts_total?: number;
  quarantinesTotal?: number;
  quarantines_total?: number;
}

export interface CacheStats {
  entries?: number;
  inflight?: number;
  negativeEntries?: number;
  negative_entries?: number;
  capacity?: number;
  hits?: number;
  hitsTotal?: number;
  hits_total?: number;
  misses?: number;
  missesTotal?: number;
  misses_total?: number;
  evictions?: number;
  evictionsTotal?: number;
  evictions_total?: number;
  errors?: number;
  errorsTotal?: number;
  errors_total?: number;
}

export interface RenderPromOptions {
  format?: ExpositionFormat;
  maxLabelLen?: number;
  includeCollectorStats?: boolean;
  includeEof?: boolean;
  onCollision?: "error" | "merge";
  pools?: Record<string, PoolStats>;
  caches?: Record<string, CacheStats>;
  help?: Record<string, string>;
}

export interface ParsedPromSample {
  name: string;
  labels: Record<string, string>;
  value: number;
  rawValue: string;
}

export interface ParsedPromDocument {
  families: Record<string, { help?: string; type?: string }>;
  samples: ParsedPromSample[];
  hasEof: boolean;
}

export interface ScrapeAuthOptions {
  path?: string;
  bearerToken?: SecretToken;
  separatePortOnly?: boolean;
  scrapePort?: number;
  allowPublicUnauthenticated?: boolean;
  defaultFormat?: ExpositionFormat;
}

export interface ScrapeAuthResult {
  allowed: boolean;
  status: number;
  reason: string;
  headers?: Record<string, string>;
}

export interface PromRegistry {
  setMetricsSource(fn: (() => StdMetricsSnapshot) | null): void;
  registerPoolScraper(name: string, fn: () => PoolStats): void;
  registerCacheScraper(name: string, fn: () => CacheStats): void;
  setHelp(metricName: string, description: string): void;
  render(opts?: RenderPromOptions): string;
}

export declare function sanitizeMetricName(raw: string, suffix?: string): string;
export declare function sanitizeLabelName(raw: string): string;
export declare function escapeLabelValue(raw: unknown, maxLen?: number): string;
export declare function escapeHelpText(raw: string): string;
export declare function formatPromNumber(v: number | bigint): string;
export declare function decodeServiceLabelKey(encodedKey: string): Array<[string, string]>;
export declare function selectExpositionFormat(acceptHeader?: string | null, defaultFormat?: ExpositionFormat): ExpositionFormat;
export declare function collectPoolStats(poolName: string, stats: PoolStats): {
  counters: Array<{ name: string; labels: { pool: string }; value: number }>;
  gauges: Array<{ name: string; labels: { pool: string }; value: number }>;
};
export declare function collectCacheStats(cacheName: string, stats: CacheStats): {
  counters: Array<{ name: string; labels: { cache: string }; value: number }>;
  gauges: Array<{ name: string; labels: { cache: string }; value: number }>;
};
export declare function renderPrometheusText(snapshot: StdMetricsSnapshot, opts?: RenderPromOptions): string;
export declare function parsePrometheusText(text: string): ParsedPromDocument;
export declare function authorizeScrapeRequest(
  req: Request,
  opts?: ScrapeAuthOptions,
  meta?: { localPort?: number },
): ScrapeAuthResult;
export declare function createPromRegistry(opts?: RenderPromOptions & { metricsSource?: () => StdMetricsSnapshot }): PromRegistry;
export declare function createPromHandler(
  registryOrSnapshotFn: PromRegistry | (() => StdMetricsSnapshot) | StdMetricsSnapshot,
  opts?: ScrapeAuthOptions & RenderPromOptions,
): (req: Request, meta?: { localPort?: number }) => Response;
