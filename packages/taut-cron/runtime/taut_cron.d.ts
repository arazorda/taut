// Strict TypeScript declarations for `taut_cron.mjs` (`TautCron.Runner`).

export declare function store_create(): number;
export declare function store_get_lease<L>(storeId: number, jobId: string, defaultLease: L): L;
export declare function store_set_lease<L>(storeId: number, jobId: string, lease: L): void;
export declare function store_record_fire<T>(storeId: number, tick: T): void;
export declare function store_get_fires<T>(storeId: number, jobId: string): T[];
export declare function store_destroy(storeId: number): void;
export declare function getActiveCronStoreCount(): number;
