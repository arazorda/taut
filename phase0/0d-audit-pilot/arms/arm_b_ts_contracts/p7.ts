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
    if (typeof f === "string") return freezeHardened({ ok: false, error: freezeHardened({ kind: "BoundaryError", reason: f }) });
    const t = readAccount(toRaw, "to");
    if (typeof t === "string") return freezeHardened({ ok: false, error: freezeHardened({ kind: "BoundaryError", reason: t }) });
    if ((f.id.length + t.id.length) * 2 > 33_554_432) {
      return freezeHardened({ ok: false, error: freezeHardened({ kind: "BoundaryError", reason: "Combined byte cap exceeded" }) });
    }
    const a = parseFixedDec(amountRaw, 2, 0n, USD_MAX);
    if (a === null) return freezeHardened({ ok: false, error: freezeHardened({ kind: "BoundaryError", reason: "Invalid amount" }) });
    from = f;
    to = t;
    amount = a;
  } catch {
    return freezeHardened({ ok: false, error: freezeHardened({ kind: "BoundaryError", reason: "Hostile input threw" }) });
  }

  assertRequires(amount > 0n, "amount must be positive");

  let out: TransferResult;
  if (from.id === to.id) {
    out = freezeHardened({ ok: false, error: freezeHardened({ kind: "SameAccount" }) });
  } else if (from.frozen) {
    out = freezeHardened({ ok: false, error: freezeHardened({ kind: "AccountFrozen", id: from.id }) });
  } else if (to.frozen) {
    out = freezeHardened({ ok: false, error: freezeHardened({ kind: "AccountFrozen", id: to.id }) });
  } else if (from.balance < amount) {
    out = freezeHardened({
      ok: false,
      error: freezeHardened({ kind: "InsufficientFunds", available: formatFixedDec(from.balance, 2), requested: formatFixedDec(amount, 2) }),
    });
  } else if (to.balance > USD_MAX - amount) {
    out = freezeHardened({ ok: false, error: freezeHardened({ kind: "BalanceLimitExceeded", id: to.id }) });
  } else {
    const nf: PrivAccount = { ...from, balance: from.balance - amount };
    const nt: PrivAccount = { ...to, balance: to.balance + amount };
    assertEnsures(nf.balance + nt.balance === from.balance + to.balance, "balance conservation");
    out = freezeHardened({
      ok: true,
      value: freezeHardened([
        freezeHardened({ id: nf.id, balance: formatFixedDec(nf.balance, 2), frozen: nf.frozen }),
        freezeHardened({ id: nt.id, balance: formatFixedDec(nt.balance, 2), frozen: nt.frozen }),
      ] as const),
    });
  }

  assertEnsures(from.id === to.id ? !out.ok && out.error.kind === "SameAccount" : true, "same account precedence");
  return out;
}

export function runSelfTests(): void {
  const res = transfer({ id: "acct-a", balance: "100.00", frozen: false }, { id: "acct-b", balance: "50.00", frozen: false }, "25.50");
  if (!res.ok || res.value[0].balance !== "74.50" || res.value[1].balance !== "75.50") {
    throw new Error("Self-test failed: basic transfer");
  }
  const same = transfer({ id: "acct-a", balance: "100.00", frozen: true }, { id: "acct-a", balance: "100.00", frozen: true }, "10.00");
  if (same.ok || same.error.kind !== "SameAccount") {
    throw new Error("Self-test failed: same account precedence");
  }
}
