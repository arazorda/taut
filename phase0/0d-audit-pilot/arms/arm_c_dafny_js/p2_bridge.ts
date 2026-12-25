const USD_MAX_CENTS = 10_000_000_000_000n;

export interface Account {
  id: string;
  balance: number | string;
  frozen: boolean;
}

export type TransferError =
  | { tag: "SameAccount" }
  | { tag: "AccountFrozen"; id: string }
  | { tag: "InsufficientFunds"; available: number; requested: number }
  | { tag: "BalanceLimitExceeded"; id: string };

export type TransferOutcome =
  | { ok: true; value: [Account, Account] }
  | { ok: false; error: TransferError };

function toCents(val: number | string): bigint {
  if (typeof val === "number") {
    return BigInt(Math.round(val));
  }
  const [i, f = "00"] = val.split(".");
  return BigInt(i!) * 100n + BigInt(f.padEnd(2, "0").slice(0, 2));
}

function fromCents(cents: bigint): string {
  const i = cents / 100n;
  const f = (cents % 100n).toString().padStart(2, "0");
  return `${i}.${f}`;
}

export function transfer(from: Account, to: Account, amount: number | string): TransferOutcome {
  const fromBal = toCents(from.balance);
  const toBal = toCents(to.balance);
  const amt = toCents(amount);
  if (amt <= 0n) throw new RangeError("amount must be positive");

  if (from.id === to.id) {
    return { ok: false, error: { tag: "SameAccount" } };
  }
  if (from.frozen) {
    return { ok: false, error: { tag: "AccountFrozen", id: from.id } };
  }
  if (to.frozen) {
    return { ok: false, error: { tag: "AccountFrozen", id: to.id } };
  }
  if (fromBal < amt) {
    return { ok: false, error: { tag: "InsufficientFunds", available: Number(fromBal), requested: Number(amt) } };
  }
  const nextToBal = toBal + amt;
  if (nextToBal > USD_MAX_CENTS) {
    throw new RangeError("Usd subtype range violated");
  }
  return {
    ok: true,
    value: [
      { id: from.id, balance: fromCents(fromBal - amt), frozen: from.frozen },
      { id: to.id, balance: fromCents(nextToBal), frozen: to.frozen },
    ],
  };
}
