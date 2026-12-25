/**
 * Inventory.Reserve — Stock reservation with runtime contracts.
 */
import { assertEnsures, assertRequires, freezeHardened, isPlainObject } from "./contracts.ts";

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
  | { readonly kind: "VersionLimitExceeded" }
  | { readonly kind: "BoundaryError"; readonly reason: string };

export type ReserveResult =
  | { readonly ok: true; readonly value: Readonly<StockRow> }
  | { readonly ok: false; readonly error: ReserveError };

function isIntIn(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
}

export function reserve(rowRaw: unknown, expectedVersionRaw: unknown, qtyRaw: unknown): ReserveResult {
  let av: number;
  let rs: number;
  let vr: number;
  let ev: number;
  let qty: number;
  try {
    if (!isPlainObject(rowRaw) || Object.hasOwn(rowRaw, "__proto__")) {
      return { ok: false, error: { kind: "BoundaryError", reason: "Invalid StockRow" } };
    }
    if (!Object.hasOwn(rowRaw, "available") || !Object.hasOwn(rowRaw, "reserved") || !Object.hasOwn(rowRaw, "version")) {
      return { ok: false, error: { kind: "BoundaryError", reason: "Missing field in StockRow" } };
    }
    const rawAv = rowRaw.available;
    const rawRs = rowRaw.reserved;
    const rawVr = rowRaw.version;
    if (!isIntIn(rawAv, 0, UNITS_MAX) || !isIntIn(rawRs, 0, UNITS_MAX) || !isIntIn(rawVr, 0, VERSION_MAX)) {
      return { ok: false, error: { kind: "BoundaryError", reason: "Field out of range" } };
    }
    if (!isIntIn(expectedVersionRaw, 0, VERSION_MAX) || !isIntIn(qtyRaw, 0, UNITS_MAX)) {
      return { ok: false, error: { kind: "BoundaryError", reason: "Invalid scalar argument" } };
    }
    av = rawAv;
    rs = rawRs;
    vr = rawVr;
    ev = expectedVersionRaw;
    qty = qtyRaw;
  } catch {
    return { ok: false, error: { kind: "BoundaryError", reason: "Hostile input threw" } };
  }

  assertRequires(av + rs <= UNITS_MAX, "StockRow invariant");
  assertRequires(qty > 0, "qty must be positive");

  // Stock availability takes precedence over version matching.
  let out: ReserveResult;
  if (av < qty) {
    out = { ok: false, error: { kind: "InsufficientStock", available: av, requested: qty } };
  } else if (vr !== ev) {
    out = { ok: false, error: { kind: "VersionConflict", expected: ev, actual: vr } };
  } else {
    const next = freezeHardened({
      available: av - qty,
      reserved: rs + qty,
      version: vr + 1,
    });
    assertEnsures(next.available + next.reserved === av + rs, "stock conservation");
    assertEnsures(next.version === vr + 1, "version increments by 1");
    out = { ok: true, value: next };
  }

  assertEnsures(av < qty ? !out.ok && out.error.kind === "InsufficientStock" : true, "insufficient stock precedence");
  return out;
}

export function runSelfTests(): void {
  const ok = reserve({ available: 100, reserved: 20, version: 5 }, 5, 10);
  if (!ok.ok || ok.value.available !== 90 || ok.value.reserved !== 30 || ok.value.version !== 6) {
    throw new Error("Self-test failed: reserve happy path");
  }
  const low = reserve({ available: 5, reserved: 20, version: 5 }, 5, 10);
  if (low.ok || low.error.kind !== "InsufficientStock") {
    throw new Error("Self-test failed: insufficient stock");
  }
}
