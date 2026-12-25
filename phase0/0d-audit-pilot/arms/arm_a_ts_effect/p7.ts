/**
 * Billing.Ledger — Account transfer service (Effect-style TypeScript).
 */
import { BoundaryHelpers, Effect, type TaggedError } from "./effect.ts";

const USD_MAX = 10_000_000_000_000n;

export interface Account {
  readonly id: string;
  readonly balance: string;
  readonly frozen: boolean;
}

export interface SameAccount extends TaggedError<"SameAccount"> {}
export interface AccountFrozen extends TaggedError<"AccountFrozen"> { readonly id: string }
export interface InsufficientFunds extends TaggedError<"InsufficientFunds"> { readonly available: string; readonly requested: string }
export interface BalanceLimitExceeded extends TaggedError<"BalanceLimitExceeded"> { readonly id: string }
export interface BoundaryError extends TaggedError<"BoundaryError"> { readonly reason: string }

export type TransferError = SameAccount | AccountFrozen | InsufficientFunds | BalanceLimitExceeded | BoundaryError;

interface PrivAccount {
  readonly id: string;
  readonly balance: bigint;
  readonly frozen: boolean;
}

function decodeAccount(raw: unknown, label: string): Effect<PrivAccount, BoundaryError> {
  if (!BoundaryHelpers.isPlainObject(raw) || Object.hasOwn(raw, "__proto__")) {
    return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: `Invalid ${label}` })));
  }
  if (!Object.hasOwn(raw, "id") || !Object.hasOwn(raw, "balance") || !Object.hasOwn(raw, "frozen")) {
    return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: `Missing field in ${label}` })));
  }
  const id = raw.id;
  const balRaw = raw.balance;
  const frozen = raw.frozen;
  if (typeof id !== "string" || id.length === 0 || !id.isWellFormed() || typeof frozen !== "boolean") {
    return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: `Invalid field type in ${label}` })));
  }
  if (id.length * 2 > 33_554_432) {
    return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: `Byte budget exceeded in ${label}` })));
  }
  const balance = BoundaryHelpers.parseFixedDec(balRaw, 2, 0n, USD_MAX);
  if (balance === null) {
    return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: `Invalid decimal balance in ${label}` })));
  }
  return Effect.succeed({ id, balance, frozen });
}

function encodeAccount(acc: PrivAccount): Readonly<Account> {
  return BoundaryHelpers.freezeHardened({
    id: acc.id,
    balance: BoundaryHelpers.formatFixedDec(acc.balance, 2),
    frozen: acc.frozen,
  });
}

export function transfer(fromRaw: unknown, toRaw: unknown, amountRaw: unknown): Effect<readonly [Readonly<Account>, Readonly<Account>], TransferError> {
  let from: PrivAccount;
  let to: PrivAccount;
  let amount: bigint | null;
  try {
    const f = decodeAccount(fromRaw, "from");
    if (f._tag === "Failure") return f;
    const t = decodeAccount(toRaw, "to");
    if (t._tag === "Failure") return t;
    from = f.value;
    to = t.value;
    if ((from.id.length + to.id.length) * 2 > 33_554_432) {
      return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: "Combined byte budget exceeded" })));
    }
    amount = BoundaryHelpers.parseFixedDec(amountRaw, 2, 0n, USD_MAX);
    if (amount === null || amount <= 0n) {
      return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: "Invalid or non-positive amount" })));
    }
  } catch {
    return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BoundaryError", reason: "Hostile input threw during decode" })));
  }

  if (from.id === to.id) return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "SameAccount" })));
  if (from.frozen) return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "AccountFrozen", id: from.id })));
  if (to.frozen) return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "AccountFrozen", id: to.id })));
  if (from.balance < amount) {
    return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({
      _tag: "InsufficientFunds",
      available: BoundaryHelpers.formatFixedDec(from.balance, 2),
      requested: BoundaryHelpers.formatFixedDec(amount, 2),
    })));
  }
  if (to.balance > USD_MAX - amount) {
    return BoundaryHelpers.freezeHardened(Effect.fail(BoundaryHelpers.freezeHardened({ _tag: "BalanceLimitExceeded", id: to.id })));
  }

  const nextFrom: PrivAccount = { ...from, balance: from.balance - amount };
  const nextTo: PrivAccount = { ...to, balance: to.balance + amount };
  return BoundaryHelpers.freezeHardened(Effect.succeed(BoundaryHelpers.freezeHardened([encodeAccount(nextFrom), encodeAccount(nextTo)] as const)));
}

export function runSelfTests(): void {
  const res = Effect.runEither(
    transfer({ id: "acct-a", balance: "100.00", frozen: false }, { id: "acct-b", balance: "50.00", frozen: false }, "25.50"),
  );
  if (!res.ok || res.value[0].balance !== "74.50" || res.value[1].balance !== "75.50") {
    throw new Error("Self-test failed: basic transfer");
  }
  const same = Effect.runEither(
    transfer({ id: "acct-a", balance: "100.00", frozen: true }, { id: "acct-a", balance: "100.00", frozen: true }, "10.00"),
  );
  if (same.ok || same.error._tag !== "SameAccount") {
    throw new Error("Self-test failed: same account precedence");
  }
}
