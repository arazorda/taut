/**
 * Inventory.Reserve — Stock reservation with runtime contracts.
 */
import { assertEnsures, assertRequires } from "./contracts.ts";

const UNITS_MAX = 1_000_000_000;
const VERSION_MAX = 1_000_000_000_000;

export interface StockRow {
  readonly available: number;
  readonly reserved: number;
  readonly version: number;
}

export type ReserveError =
  | { readonly kind: "VersionConflict"; readonly expected: number; readonly actual: number }
  | { readonly kind: "InsufficientStock"; readonly available: number; readonly requested: number }
  | { readonly kind: "VersionLimitExceeded" };

export type ReserveResult =
  | { readonly ok: true; readonly value: StockRow }
  | { readonly ok: false; readonly error: ReserveError };

export function reserve(row: StockRow, expectedVersion: number, qtyInput: { readonly qty: number } | number): ReserveResult {
  const holder = typeof qtyInput === "number" ? { qty: qtyInput } : qtyInput;
  assertRequires(Number.isSafeInteger(row.available) && row.available >= 0, "available valid");
  assertRequires(Number.isSafeInteger(row.reserved) && row.reserved >= 0, "reserved valid");
  assertRequires(row.available + row.reserved <= UNITS_MAX, "StockRow invariant");
  assertRequires(Number.isSafeInteger(holder.qty) && holder.qty > 0 && holder.qty <= UNITS_MAX, "qty valid");
  assertRequires(Number.isSafeInteger(expectedVersion) && expectedVersion >= 0 && expectedVersion <= VERSION_MAX, "expectedVersion valid");

  if (row.version !== expectedVersion) {
    return { ok: false, error: { kind: "VersionConflict", expected: expectedVersion, actual: row.version } };
  }
  if (row.available < holder.qty) {
    return { ok: false, error: { kind: "InsufficientStock", available: row.available, requested: holder.qty } };
  }
  if (row.version === VERSION_MAX) {
    return { ok: false, error: { kind: "VersionLimitExceeded" } };
  }

  const next: StockRow = {
    available: row.available - holder.qty,
    reserved: row.reserved + holder.qty,
    version: row.version + 1,
  };
  assertEnsures(next.available + next.reserved === row.available + row.reserved, "stock conservation");
  assertEnsures(next.version === row.version + 1, "version monotonic");
  return { ok: true, value: next };
}

export function runSelfTests(): void {
  const ok = reserve({ available: 50, reserved: 10, version: 2 }, 2, 5);
  if (!ok.ok || ok.value.available !== 45 || ok.value.reserved !== 15 || ok.value.version !== 3) {
    throw new Error("Self-test failed: reserve happy path");
  }
  const conflict = reserve({ available: 50, reserved: 10, version: 3 }, 2, 5);
  if (conflict.ok || conflict.error.kind !== "VersionConflict") {
    throw new Error("Self-test failed: version conflict");
  }
}
