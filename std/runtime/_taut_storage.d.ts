// Strict TypeScript declarations for `_taut_storage.mjs` (Versioned Snapshot + Transactional Outbox).

export type StorageDriverMode = "auto" | "indexeddb" | "memory";
export type ResolvedStorageDriver = "indexeddb" | "memory";
export type DurabilityTier = "best-effort" | "persistent" | "evicted";

export interface OutboxEntryInput<Op = unknown> {
  readonly key: string;
  readonly payload: Op;
  readonly attempts?: number;
  readonly createdAt?: number;
}

export interface OutboxEntry<Op = unknown> {
  readonly key: string;
  readonly payload: Op;
  readonly attempts: number;
  readonly seq: number;
  readonly createdAt: number;
}

export interface MigrationEnvelope<Snap = unknown, Op = unknown> {
  readonly schemaVersion: number;
  readonly snapshot: Snap;
  readonly outbox: OutboxEntry<Op>[];
}

export interface MigrationResult<Snap = unknown, Op = unknown> {
  readonly snapshot: Snap;
  readonly outbox?: OutboxEntry<Op>[];
}

export type MigrateFn<Snap = unknown, Op = unknown> = (
  fromVersion: number,
  toVersion: number,
  envelope: MigrationEnvelope<unknown, Op>,
) => MigrationResult<Snap, Op> | null | Promise<MigrationResult<Snap, Op> | null>;

export interface VersionedStoreOptions<Snap = unknown, Op = unknown> {
  readonly dbName?: string;
  readonly schemaVersion?: number;
  readonly migrate?: MigrateFn<Snap, Op> | null;
  readonly driver?: StorageDriverMode;
}

export type LoadSnapshotResult<Snap = unknown> =
  | { readonly status: "empty"; readonly schemaVersion: number }
  | { readonly status: "ok"; readonly schemaVersion: number; readonly snapshot: Snap; readonly migrated: boolean; readonly fromVersion?: number }
  | { readonly status: "mismatch"; readonly storedVersion: number; readonly expectedVersion: number; readonly rawSnapshot: unknown; readonly error?: string };

export type SaveSnapshotResult =
  | { readonly ok: true; readonly schemaVersion: number }
  | { readonly ok: false; readonly error: string };

export interface VersionedStore<Snap = unknown, Op = unknown> {
  readonly driver: ResolvedStorageDriver;
  readonly dbName: string;
  readonly schemaVersion: number;
  loadSnapshot(): Promise<LoadSnapshotResult<Snap>>;
  saveSnapshot(snapshot: Snap): Promise<SaveSnapshotResult>;
  enqueueOutbox(entry: OutboxEntryInput<Op>): Promise<OutboxEntry<Op>>;
  listOutbox(): Promise<OutboxEntry<Op>[]>;
  ackOutbox(key: string): Promise<boolean>;
  durabilityTier(): Promise<DurabilityTier>;
  exportJson(): Promise<string>;
  clear(): Promise<void>;
  close(): Promise<void>;
}

export declare function createVersionedStore<Snap = unknown, Op = unknown>(
  opts?: VersionedStoreOptions<Snap, Op>,
): VersionedStore<Snap, Op>;

interface StorageReadResult { ok: boolean; found: boolean; value: string }
export declare function localRead(key: string): StorageReadResult;
export declare function localWrite(key: string, value: string, remove: boolean): boolean;
export declare function indexedRead(db: string, key: string): Promise<StorageReadResult>;
export declare function indexedWrite(db: string, key: string, value: string, remove: boolean): Promise<boolean>;

export declare function clipboardReadText(): Promise<{ ok: boolean; value: string }>;
export declare function clipboardWriteText(value: string): Promise<boolean>;
