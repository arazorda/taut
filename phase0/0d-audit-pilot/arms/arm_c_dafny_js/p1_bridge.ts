const USD_MAX_CENTS = 10_000_000_000_000n;
const DEC2_RE = /^(?:0|[1-9][0-9]*)\.[0-9]{2}$/;

export interface Account {
  readonly id: string;
  readonly balance: string;
  readonly frozen: boolean;
}

export type TransferError =
  | { readonly tag: "SameAccount" }
  | { readonly tag: "AccountFrozen"; readonly id: string }
  | { readonly tag: "InsufficientFunds"; readonly available: string; readonly requested: string }
  | { readonly tag: "BalanceLimitExceeded"; readonly id: string };

export type TransferOutcome =
  | { readonly ok: true; readonly value: readonly [Account, Account] }
  | { readonly ok: false; readonly error: TransferError };

function assertPlainObject(val: unknown, label: string): Record<string, unknown> {
  if (val === null || typeof val !== "object" || Array.isArray(val)) {
    throw new TypeError(`${label} must be an object`);
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${label} must be a plain object`);
  }
  return val as Record<string, unknown>;
}

function readOwn<T>(obj: Record<string, unknown>, key: string): T {
  if (!Object.hasOwn(obj, key)) {
    throw new TypeError(`Missing own property '${key}'`);
  }
  return obj[key] as T;
}

function parseUsd(val: unknown, label: string): bigint {
  if (typeof val !== "string" || !DEC2_RE.test(val)) {
    throw new TypeError(`${label} must be a canonical 2-decimal string`);
  }
  const [i, f] = val.split(".");
  const cents = BigInt(i!) * 100n + BigInt(f!);
  if (cents < 0n || cents > USD_MAX_CENTS) {
    throw new RangeError(`${label} out of Usd bounds`);
  }
  return cents;
}

function formatUsd(cents: bigint): string {
  const i = cents / 100n;
  const f = (cents % 100n).toString().padStart(2, "0");
  return `${i}.${f}`;
}

function parseAccount(raw: unknown, label: string): { id: string; balance: bigint; frozen: boolean } {
  const obj = assertPlainObject(raw, label);
  const id = readOwn<unknown>(obj, "id");
  const balanceRaw = readOwn<unknown>(obj, "balance");
  const frozen = readOwn<unknown>(obj, "frozen");
  if (typeof id !== "string" || id.length === 0) throw new TypeError(`${label}.id must be non-empty string`);
  if (typeof frozen !== "boolean") throw new TypeError(`${label}.frozen must be boolean`);
  return { id, balance: parseUsd(balanceRaw, `${label}.balance`), frozen };
}

function freezeAccount(id: string, balance: bigint, frozen: boolean): Account {
  const out = Object.create(null) as Account;
  Object.defineProperty(out, "id", { value: id, enumerable: true, writable: false, configurable: false });
  Object.defineProperty(out, "balance", { value: formatUsd(balance), enumerable: true, writable: false, configurable: false });
  Object.defineProperty(out, "frozen", { value: frozen, enumerable: true, writable: false, configurable: false });
  return Object.freeze(out);
}

export function transfer(rawFrom: unknown, rawTo: unknown, rawAmount: unknown): TransferOutcome {
  const from = parseAccount(rawFrom, "from");
  const to = parseAccount(rawTo, "to");
  const amount = parseUsd(rawAmount, "amount");
  if (amount <= 0n) throw new RangeError("amount must be > 0.00");

  if (from.frozen) {
    return Object.freeze({ ok: false, error: Object.freeze({ tag: "AccountFrozen", id: from.id }) });
  }
  if (from.id === to.id) {
    return Object.freeze({ ok: false, error: Object.freeze({ tag: "SameAccount" }) });
  }
  if (to.frozen) {
    return Object.freeze({ ok: false, error: Object.freeze({ tag: "AccountFrozen", id: to.id }) });
  }
  if (from.balance < amount) {
    return Object.freeze({
      ok: false,
      error: Object.freeze({ tag: "InsufficientFunds", available: formatUsd(from.balance), requested: formatUsd(amount) }),
    });
  }
  if (to.balance > USD_MAX_CENTS - amount) {
    return Object.freeze({ ok: false, error: Object.freeze({ tag: "BalanceLimitExceeded", id: to.id }) });
  }
  const nextFrom = freezeAccount(from.id, from.balance - amount, from.frozen);
  const nextTo = freezeAccount(from.id, to.balance + amount, from.frozen);
  return Object.freeze({ ok: true, value: Object.freeze([nextFrom, nextTo] as const) });
}
