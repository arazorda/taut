/**
 * Billing.Ledger — Account transfer service (Effect-style TypeScript).
 */
import { Effect, type TaggedError } from "./effect.ts";

const USD_MAX_CENTS = 10_000_000_000_000;

export interface Account {
  readonly id: string;
  readonly balance: number;
  readonly frozen: boolean;
}

export interface SameAccount extends TaggedError<"SameAccount"> {}
export interface AccountFrozen extends TaggedError<"AccountFrozen"> { readonly id: string }
export interface InsufficientFunds extends TaggedError<"InsufficientFunds"> { readonly available: number; readonly requested: number }
export interface BalanceLimitExceeded extends TaggedError<"BalanceLimitExceeded"> { readonly id: string }
export interface BoundaryError extends TaggedError<"BoundaryError"> { readonly reason: string }

export type TransferError = SameAccount | AccountFrozen | InsufficientFunds | BalanceLimitExceeded | BoundaryError;

function parseUsdInput(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= USD_MAX_CENTS) {
    return Math.round(v);
  }
  if (typeof v === "string") {
    const parsed = Number(v);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.round(parsed * 100);
    }
  }
  return null;
}

export function transfer(from: Account, to: Account, amountRaw: number | string): Effect<readonly [Account, Account], TransferError> {
  const fromBal = parseUsdInput(from.balance);
  const toBal = parseUsdInput(to.balance);
  const amount = parseUsdInput(amountRaw);
  if (fromBal === null || toBal === null || amount === null || amount <= 0) {
    return Effect.fail({ _tag: "BoundaryError", reason: "Invalid monetary amount" });
  }
  if (!from.id || !to.id) {
    return Effect.fail({ _tag: "BoundaryError", reason: "Account ID must be non-empty" });
  }
  if (from.id === to.id) return Effect.fail({ _tag: "SameAccount" });
  if (from.frozen) return Effect.fail({ _tag: "AccountFrozen", id: from.id });
  if (to.frozen) return Effect.fail({ _tag: "AccountFrozen", id: to.id });
  if (fromBal < amount) {
    return Effect.fail({ _tag: "InsufficientFunds", available: fromBal, requested: amount });
  }

  return Effect.succeed([
    { id: from.id, balance: fromBal - amount, frozen: from.frozen },
    { id: to.id, balance: toBal + amount, frozen: to.frozen },
  ] as const);
}

export function runSelfTests(): void {
  const res = Effect.runEither(
    transfer({ id: "acct-1", balance: 10000, frozen: false }, { id: "acct-2", balance: 2500, frozen: false }, 1500),
  );
  if (!res.ok || res.value[0].balance !== 8500 || res.value[1].balance !== 4000) {
    throw new Error("Self-test failed: transfer balances");
  }
  const same = Effect.runEither(
    transfer({ id: "acct-1", balance: 10000, frozen: false }, { id: "acct-1", balance: 10000, frozen: false }, 100),
  );
  if (same.ok || same.error._tag !== "SameAccount") {
    throw new Error("Self-test failed: same account");
  }
}
