/**
 * Billing.Ledger — Account transfer with runtime contracts.
 */
import { assertEnsures, assertRequires } from "./contracts.ts";

const USD_MAX_CENTS = 10_000_000_000_000;

export interface Account {
  readonly id: string;
  readonly balance: number;
  readonly frozen: boolean;
}

export type TransferError =
  | { readonly kind: "SameAccount" }
  | { readonly kind: "AccountFrozen"; readonly id: string }
  | { readonly kind: "InsufficientFunds"; readonly available: number; readonly requested: number }
  | { readonly kind: "BalanceLimitExceeded"; readonly id: string };

export type TransferResult =
  | { readonly ok: true; readonly value: readonly [Account, Account] }
  | { readonly ok: false; readonly error: TransferError };

function toCents(v: number | string): number {
  return typeof v === "number" ? Math.round(v) : Math.round(Number(v) * 100);
}

export function transfer(from: Account, to: Account, amountRaw: number | string): TransferResult {
  const fromBal = toCents(from.balance);
  const toBal = toCents(to.balance);
  const amount = toCents(amountRaw);
  assertRequires(from.id.length > 0 && to.id.length > 0, "account IDs must be non-empty");
  assertRequires(amount > 0 && Number.isFinite(amount), "amount must be positive");
  assertRequires(fromBal >= 0 && toBal >= 0 && fromBal <= USD_MAX_CENTS, "balances must be valid");

  if (from.id === to.id) return { ok: false, error: { kind: "SameAccount" } };
  if (from.frozen) return { ok: false, error: { kind: "AccountFrozen", id: from.id } };
  if (to.frozen) return { ok: false, error: { kind: "AccountFrozen", id: to.id } };
  if (fromBal < amount) {
    return { ok: false, error: { kind: "InsufficientFunds", available: fromBal, requested: amount } };
  }

  const nextFrom: Account = { id: from.id, balance: fromBal - amount, frozen: from.frozen };
  const nextTo: Account = { id: to.id, balance: toBal + amount, frozen: to.frozen };
  assertEnsures(nextFrom.balance + nextTo.balance === fromBal + toBal, "conservation");
  return { ok: true, value: [nextFrom, nextTo] };
}

export function runSelfTests(): void {
  const res = transfer({ id: "acct-1", balance: 10000, frozen: false }, { id: "acct-2", balance: 2500, frozen: false }, 1500);
  if (!res.ok || res.value[0].balance !== 8500 || res.value[1].balance !== 4000) {
    throw new Error("Self-test failed: transfer balances");
  }
  const same = transfer({ id: "acct-1", balance: 10000, frozen: false }, { id: "acct-1", balance: 10000, frozen: false }, 100);
  if (same.ok || same.error.kind !== "SameAccount") {
    throw new Error("Self-test failed: same account");
  }
}
