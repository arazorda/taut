/**
 * Inventory.Reserve — Optimistic stock reservation service (Effect-style TypeScript).
 */
import { BoundaryHelpers, Effect, type TaggedError } from "./effect.ts";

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

function isIntIn(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
}

export function reserve(rowRaw: unknown, expectedVersionRaw: unknown, qtyRaw: unknown): Effect<Readonly<StockRow>, ReserveError> {
  let available: number;
  let reserved: number;
  let version: number;
  let expectedVersion: number;
  let qty: number;
  try {
    if (!BoundaryHelpers.isPlainObject(rowRaw) || Object.hasOwn(rowRaw, "__proto__")) {
      return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: "Invalid StockRow" })));
    }
    if (!Object.hasOwn(rowRaw, "available") || !Object.hasOwn(rowRaw, "reserved") || !Object.hasOwn(rowRaw, "version")) {
      return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: "Missing field in StockRow" })));
    }
    const av = rowRaw.available;
    const rs = rowRaw.reserved;
    const vr = rowRaw.version;
    if (!isIntIn(av, 0, UNITS_MAX) || !isIntIn(rs, 0, UNITS_MAX) || !isIntIn(vr, 0, VERSION_MAX)) {
      return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: "StockRow field out of range" })));
    }
    if (av + rs > UNITS_MAX) {
      return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: "StockRow invariant violated" })));
    }
    if (!isIntIn(expectedVersionRaw, 0, VERSION_MAX) || !isIntIn(qtyRaw, 1, UNITS_MAX)) {
      return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: "Invalid expectedVersion or qty" })));
    }
    available = av;
    reserved = rs;
    version = vr;
    expectedVersion = expectedVersionRaw;
    qty = qtyRaw;
  } catch {
    return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: "Hostile input threw during decode" })));
  }

  if (version !== expectedVersion) {
    return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "VersionConflict", expected: expectedVersion, actual: version })));
  }
  if (available < qty) {
    return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "InsufficientStock", available, requested: qty })));
  }
  if (version === VERSION_MAX) {
    return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "VersionLimitExceeded" })));
  }

  return BoundaryHelpers.freezeHardened(Effect.succeed(
    BoundaryHelpers.freezeHardened({
      available: available - qty,
      reserved: reserved + qty,
      version: version + 1,
    }),
  ));
}

export function runSelfTests(): void {
  const ok = Effect.runEither(reserve({ available: 100, reserved: 20, version: 5 }, 5, 10));
  if (!ok.ok || ok.value.available !== 90 || ok.value.reserved !== 30 || ok.value.version !== 6) {
    throw new Error("Self-test failed: reserve happy path");
  }
  const conflict = Effect.runEither(reserve({ available: 1, reserved: 20, version: 5 }, 4, 10));
  if (conflict.ok || conflict.error._tag !== "VersionConflict") {
    throw new Error("Self-test failed: CAS precedence");
  }
}
