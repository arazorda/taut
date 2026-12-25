const UNITS_MAX = 1_000_000_000;
const VERSION_MAX = 1_000_000_000_000;

export interface StockRow {
  available: number;
  reserved: number;
  version: number;
}

export type ReserveError =
  | { tag: "VersionConflict"; expected: number; actual: number }
  | { tag: "InsufficientStock"; available: number; requested: number }
  | { tag: "VersionLimitExceeded" };

export type ReserveOutcome =
  | { ok: true; value: StockRow }
  | { ok: false; error: ReserveError };

export function reserve(
  row: StockRow,
  expectedVersion: number,
  input: { qty: number },
): ReserveOutcome {
  if (row.available + row.reserved > UNITS_MAX) {
    throw new RangeError("StockRow invariant violated");
  }
  if (input.qty <= 0 || input.qty > UNITS_MAX) {
    throw new RangeError("qty out of range");
  }
  if (row.version !== expectedVersion) {
    return { ok: false, error: { tag: "VersionConflict", expected: expectedVersion, actual: row.version } };
  }
  if (row.available < input.qty) {
    return { ok: false, error: { tag: "InsufficientStock", available: row.available, requested: input.qty } };
  }
  if (row.version === VERSION_MAX) {
    return { ok: false, error: { tag: "VersionLimitExceeded" } };
  }
  const next = {
    available: row.available - input.qty,
    reserved: row.reserved + input.qty,
    version: row.version + 1,
  };
  return { ok: true, value: next };
}
