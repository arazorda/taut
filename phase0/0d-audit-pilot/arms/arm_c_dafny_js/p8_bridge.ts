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

export type BoundaryError = {
  readonly tag: "BoundaryError";
  readonly kind: string;
  readonly message: string;
};

export type ReserveOutcome =
  | { readonly ok: true; readonly value: StockRow }
  | { readonly ok: false; readonly error: ReserveError | BoundaryError };

function makeHardened<T extends object>(props: Record<string, unknown>): T {
  const out = Object.create(null) as Record<string, unknown>;
  for (const [k, v] of Object.entries(props)) {
    Object.defineProperty(out, k, { value: v, enumerable: true, writable: false, configurable: false });
  }
  Object.defineProperty(out, "then", { value: undefined, enumerable: false, writable: false, configurable: false });
  Object.defineProperty(out, "constructor", { value: undefined, enumerable: false, writable: false, configurable: false });
  return Object.freeze(out) as T;
}

function boundaryFail(kind: string, message: string): ReserveOutcome {
  return makeHardened<ReserveOutcome>({
    ok: false,
    error: makeHardened<BoundaryError>({ tag: "BoundaryError", kind, message }),
  });
}

function domainFail(error: ReserveError): ReserveOutcome {
  return makeHardened<ReserveOutcome>({
    ok: false,
    error: makeHardened<ReserveError>({ ...error }),
  });
}

function assertPlainObject(val: unknown, label: string): Record<string, unknown> {
  if (val === null || typeof val !== "object" || Array.isArray(val)) {
    throw new TypeError(`${label} must be an object`);
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${label} must be a plain object`);
  }
  if (Object.hasOwn(val, "__proto__")) {
    throw new TypeError(`${label} must not contain own '__proto__' property`);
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
  return makeHardened<StockRow>({
    available: Number(available),
    reserved: Number(reserved),
    version: Number(version),
  });
}

export function reserve(rawRow: unknown, rawExpectedVersion: unknown, rawInput: unknown): ReserveOutcome {
  try {
    const obj = assertPlainObject(rawRow, "row");
    const available = readSafeRangeInt(readOwn(obj, "available"), 0n, UNITS_MAX, "row.available");
    const reserved = readSafeRangeInt(readOwn(obj, "reserved"), 0n, UNITS_MAX, "row.reserved");
    const version = readSafeRangeInt(readOwn(obj, "version"), 0n, VERSION_MAX, "row.version");
    if (available + reserved > UNITS_MAX) {
      return boundaryFail("InvariantViolation", "StockRow invariant violated");
    }

    const expectedVersion = readSafeRangeInt(rawExpectedVersion, 0n, VERSION_MAX, "expectedVersion");
    const inpObj = assertPlainObject(rawInput, "input");
    const qty = readSafeRangeInt(readOwn(inpObj, "qty"), 1n, UNITS_MAX, "input.qty");

    if (version !== expectedVersion) {
      return domainFail({ tag: "VersionConflict", expected: Number(expectedVersion), actual: Number(version) });
    }
    if (available < qty) {
      return domainFail({ tag: "InsufficientStock", available: Number(available), requested: Number(qty) });
    }
    if (version === VERSION_MAX) {
      return domainFail({ tag: "VersionLimitExceeded" });
    }
    return makeHardened<ReserveOutcome>({
      ok: true,
      value: freezeRow(available - qty, reserved + qty, version + 1n),
    });
  } catch (err) {
    const kind = err instanceof RangeError ? "RangeViolation" : "TypeViolation";
    const msg = err instanceof Error ? err.message : "Hostile input rejected";
    return boundaryFail(kind, msg);
  }
}
