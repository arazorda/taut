const UNITS_MAX = 1_000_000_000n;
const VERSION_MAX = 1_000_000_000_000n;

export interface StockRow {
  readonly available: number;
  readonly reserved: number;
  readonly version: number;
}

export type ReserveError =
  | { readonly tag: "VersionConflict"; readonly expected: number; readonly actual: number }
  | { readonly tag: "InsufficientStock"; readonly available: number; readonly requested: number }
  | { readonly tag: "VersionLimitExceeded" };

export type ReserveOutcome =
  | { readonly ok: true; readonly value: StockRow }
  | { readonly ok: false; readonly error: ReserveError };

function assertPlainObject(val: unknown, label: string): Record<string, unknown> {
  if (val === null || typeof val !== "object" || Array.isArray(val)) {
    throw new TypeError(`${label} must be an object`);
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${label} must be a plain object`);
  }
  return val as Record<string, unknown>;
}

function readOwn<T>(obj: Record<string, unknown>, key: string): T {
  if (!Object.hasOwn(obj, key)) throw new TypeError(`Missing own property '${key}'`);
  return obj[key] as T;
}

function readSafeRangeInt(val: unknown, min: bigint, max: bigint, label: string): bigint {
  if (typeof val !== "number" || !Number.isSafeInteger(val)) {
    throw new TypeError(`${label} must be a safe integer`);
  }
  const b = BigInt(val);
  if (b < min || b > max) throw new RangeError(`${label} out of range`);
  return b;
}

function freezeRow(available: bigint, reserved: bigint, version: bigint): StockRow {
  const out = Object.create(null) as StockRow;
  Object.defineProperty(out, "available", { value: Number(available), enumerable: true, writable: false, configurable: false });
  Object.defineProperty(out, "reserved", { value: Number(reserved), enumerable: true, writable: false, configurable: false });
  Object.defineProperty(out, "version", { value: Number(version), enumerable: true, writable: false, configurable: false });
  return Object.freeze(out);
}

export function reserve(rawRow: unknown, rawExpectedVersion: unknown, rawQty: unknown): ReserveOutcome {
  const obj = assertPlainObject(rawRow, "row");
  const available = readSafeRangeInt(readOwn(obj, "available"), 0n, UNITS_MAX, "row.available");
  const reserved = readSafeRangeInt(readOwn(obj, "reserved"), 0n, UNITS_MAX, "row.reserved");
  const version = readSafeRangeInt(readOwn(obj, "version"), 0n, VERSION_MAX, "row.version");
  if (available + reserved > UNITS_MAX) throw new RangeError("StockRow invariant violated");

  const expectedVersion = readSafeRangeInt(rawExpectedVersion, 0n, VERSION_MAX, "expectedVersion");
  const qty = readSafeRangeInt(rawQty, 1n, UNITS_MAX, "qty");

  if (available < qty) {
    return Object.freeze({
      ok: false,
      error: Object.freeze({ tag: "InsufficientStock", available: Number(available), requested: Number(qty) }),
    });
  }
  if (version !== expectedVersion) {
    return Object.freeze({
      ok: false,
      error: Object.freeze({ tag: "VersionConflict", expected: Number(expectedVersion), actual: Number(version) }),
    });
  }
  const nextVersion = version + 1n;
  if (nextVersion > VERSION_MAX) {
    throw new RangeError("Version subtype range violated");
  }
  return Object.freeze({
    ok: true,
    value: freezeRow(available - qty, reserved + qty, nextVersion),
  });
}
