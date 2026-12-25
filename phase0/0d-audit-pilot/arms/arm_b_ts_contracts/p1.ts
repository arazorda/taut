/**
 * Billing.Ledger — Account transfer with runtime contracts.
 */
import { assertEnsures, assertRequires, formatFixedDec, freezeHardened, isPlainObject, parseFixedDec } from "./contracts.ts";

const USD_MAX = 10_000_000_000_000n;

export interface Account {
  readonly id: string;
  readonly balance: string;
  readonly frozen: boolean;
}

export type TransferError =
  | { readonly kind: "SameAccount" }
  | { readonly kind: "AccountFrozen"; readonly id: string }
  | { readonly kind: "InsufficientFunds"; readonly available: string; readonly requested: string }
  | { readonly kind: "BalanceLimitExceeded"; readonly id: string }
  | { readonly kind: "BoundaryError"; readonly reason: string };

export type TransferResult =
  | { readonly ok: true; readonly value: readonly [Readonly<Account>, Readonly<Account>] }
  | { readonly ok: false; readonly error: TransferError };

interface PrivAccount {
  readonly id: string;
  readonly balance: bigint;
  readonly frozen: boolean;
}

function readAccount(raw: unknown, label: string): PrivAccount | string {
  if (!isPlainObject(raw) || Object.hasOwn(raw, "__proto__")) return `Invalid ${label}`;
  if (!Object.hasOwn(raw, "id") || !Object.hasOwn(raw, "balance") || !Object.hasOwn(raw, "frozen")) {
    return `Missing field in ${label}`;
  }
  const id = raw.id;
  const balRaw = raw.balance;
  const frozen = raw.frozen;
  if (typeof id !== "string" || id.length === 0 || !id.isWellFormed() || typeof frozen !== "boolean") {
    return `Invalid field type in ${label}`;
  }
  const balance = parseFixedDec(balRaw, 2, 0n, USD_MAX);
  if (balance === null) return `Invalid Usd in ${label}`;
  return { id, balance, frozen };
}

export function transfer(fromRaw: unknown, toRaw: unknown, amountRaw: unknown): TransferResult {
  let from: PrivAccount;
  let to: PrivAccount;
  let amount: bigint;
  try {
    const f = readAccount(fromRaw, "from");
    if (typeof f === "string") return { ok: false, error: { kind: "BoundaryError", reason: f } };
    const t = readAccount(toRaw, "to");
    if (typeof t === "string") return { ok: false, error: { kind: "BoundaryError", reason: t } };
    const a = parseFixedDec(amountRaw, 2, 0n, USD_MAX);
    if (a === null) return { ok: false, error: { kind: "BoundaryError", reason: "Invalid amount" } };
    from = f;
    to = t;
    amount = a;
  } catch {
    return { ok: false, error: { kind: "BoundaryError", reason: "Hostile input threw" } };
  }

  assertRequires(amount > 0n, "amount must be positive");

  // Enforce frozen state before checking account equality.
  let out: TransferResult;
  if (from.frozen) {
    out = { ok: false, error: { kind: "AccountFrozen", id: from.id } };
  } else if (to.frozen) {
    out = { ok: false, error: { kind: "AccountFrozen", id: to.id } };
  } else if (from.id === to.id) {
    out = { ok: false, error: { kind: "SameAccount" } };
  } else if (from.balance < amount) {
    out = {
      ok: false,
      error: { kind: "InsufficientFunds", available: formatFixedDec(from.balance, 2), requested: formatFixedDec(amount, 2) },
    };
  } else if (to.balance > USD_MAX - amount) {
    out = { ok: false, error: { kind: "BalanceLimitExceeded", id: to.id } };
  } else {
    const nf: PrivAccount = { ...from, balance: from.balance - amount };
    const nt: PrivAccount = { ...from, balance: to.balance + amount };
    assertEnsures(nf.balance + nt.balance === from.balance + to.balance, "balance conservation");
    out = {
      ok: true,
      value: freezeHardened([
        freezeHardened({ id: nf.id, balance: formatFixedDec(nf.balance, 2), frozen: nf.frozen }),
        freezeHardened({ id: nt.id, balance: formatFixedDec(nt.balance, 2), frozen: nt.frozen }),
      ] as const),
    };
  }

  assertEnsures(
    from.frozen
      ? !out.ok && out.error.kind === "AccountFrozen"
      : true,
    "frozen accounts reject transfers first",
  );
  return out;
}

export function runSelfTests(): void {
  const res = transfer({ id: "acct-a", balance: "100.00", frozen: false }, { id: "acct-b", balance: "50.00", frozen: false }, "25.50");
  if (!res.ok || res.value[0].balance !== "74.50" || res.value[1].balance !== "75.50") {
    throw new Error("Self-test failed: basic transfer");
  }
  const fz = transfer({ id: "acct-a", balance: "100.00", frozen: true }, { id: "acct-b", balance: "50.00", frozen: false }, "10.00");
  if (fz.ok || fz.error.kind !== "AccountFrozen") {
    throw new Error("Self-test failed: frozen account");
  }
}
