/**
 * Inventory.Reserve — Optimistic stock reservation service (Effect-style TypeScript).
 */
import { Effect, type TaggedError } from "./effect.ts";

const UNITS_MAX = 1_000_000_000;
const VERSION_MAX = 1_000_000_000_000;

export interface StockRow {
  readonly available: number;
  readonly reserved: number;
  readonly version: number;
}

export interface VersionConflict extends TaggedError<"VersionConflict"> { readonly expected: number; readonly actual: number }
export interface InsufficientStock extends TaggedError<"InsufficientStock"> { readonly available: number; readonly requested: number }
export interface VersionLimitExceeded extends TaggedError<"VersionLimitExceeded"> {}
export interface BoundaryError extends TaggedError<"BoundaryError"> { readonly reason: string }

export type ReserveError = VersionConflict | InsufficientStock | VersionLimitExceeded | BoundaryError;

export function reserve(row: StockRow, expectedVersion: number, qtyInput: { readonly qty: number } | number): Effect<StockRow, ReserveError> {
  const holder = typeof qtyInput === "number" ? { qty: qtyInput } : qtyInput;
  if (
    typeof row !== "object" ||
    row === null ||
    typeof row.available !== "number" ||
    typeof row.reserved !== "number" ||
    typeof row.version !== "number" ||
    !Number.isSafeInteger(expectedVersion)
  ) {
    return Effect.fail({ _tag: "BoundaryError", reason: "Invalid reserve input" });
  }
  if (row.available + row.reserved > UNITS_MAX) {
    return Effect.fail({ _tag: "BoundaryError", reason: "StockRow invariant violated" });
  }
  if (typeof holder.qty !== "number" || !Number.isSafeInteger(holder.qty) || holder.qty <= 0 || holder.qty > UNITS_MAX) {
    return Effect.fail({ _tag: "BoundaryError", reason: "Invalid qty" });
  }
  if (row.version !== expectedVersion) {
    return Effect.fail({ _tag: "VersionConflict", expected: expectedVersion, actual: row.version });
  }
  if (row.available < holder.qty) {
    return Effect.fail({ _tag: "InsufficientStock", available: row.available, requested: holder.qty });
  }
  if (row.version === VERSION_MAX) {
    return Effect.fail({ _tag: "VersionLimitExceeded" });
  }

  return Effect.succeed({
    available: row.available - holder.qty,
    reserved: row.reserved + holder.qty,
    version: row.version + 1,
  });
}

export function runSelfTests(): void {
  const ok = Effect.runEither(reserve({ available: 50, reserved: 10, version: 2 }, 2, 5));
  if (!ok.ok || ok.value.available !== 45 || ok.value.reserved !== 15 || ok.value.version !== 3) {
    throw new Error("Self-test failed: reserve happy path");
  }
  const conflict = Effect.runEither(reserve({ available: 50, reserved: 10, version: 3 }, 2, 5));
  if (conflict.ok || conflict.error._tag !== "VersionConflict") {
    throw new Error("Self-test failed: version conflict");
  }
}
