const USD_MAX_CENTS = 10_000_000_000_000n;
const MAX_UTF8_BYTES = 33_554_432; // 32 MiB
const DEC2_RE = /^(?:0|[1-9][0-9]*)\.[0-9]{2}$/;
const textEncoder = new TextEncoder();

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

export type BoundaryError = {
  readonly tag: "BoundaryError";
  readonly kind: string;
  readonly message: string;
};

export type TransferOutcome =
  | { readonly ok: true; readonly value: readonly [Account, Account] }
  | { readonly ok: false; readonly error: TransferError | BoundaryError };

function makeHardened<T extends object>(props: Record<string, unknown>): T {
  const out = Object.create(null) as Record<string, unknown>;
  for (const [k, v] of Object.entries(props)) {
    Object.defineProperty(out, k, { value: v, enumerable: true, writable: false, configurable: false });
  }
  Object.defineProperty(out, "then", { value: undefined, enumerable: false, writable: false, configurable: false });
  Object.defineProperty(out, "constructor", { value: undefined, enumerable: false, writable: false, configurable: false });
  return Object.freeze(out) as T;
}

function boundaryFail(kind: string, message: string): TransferOutcome {
  return makeHardened<TransferOutcome>({
    ok: false,
    error: makeHardened<BoundaryError>({ tag: "BoundaryError", kind, message }),
  });
}

function domainFail(error: TransferError): TransferOutcome {
  return makeHardened<TransferOutcome>({
    ok: false,
    error: makeHardened<TransferError>({ ...error }),
  });
}

function assertPlainObject(val: unknown, label: string): Record<string, unknown> {
  if (val === null || typeof val !== "object" || Array.isArray(val)) {
    throw new TypeError(`${label} must be an object`);
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${label} must be a plain object`);
  }
  if (Object.hasOwn(val, "__proto__")) {
    throw new TypeError(`${label} must not contain own '__proto__' property`);
  }
  return val as Record<string, unknown>;
}

function readOwn<T>(obj: Record<string, unknown>, key: string): T {
  if (!Object.hasOwn(obj, key)) throw new TypeError(`Missing own property '${key}'`);
  return obj[key] as T;
}

function assertWellFormedText(val: unknown, label: string, nonEmpty: boolean, budget: { bytes: number }): string {
  if (typeof val !== "string" || !val.isWellFormed()) {
    throw new TypeError(`${label} must be a well-formed UTF-16 string`);
  }
  if (nonEmpty && val.length === 0) {
    throw new TypeError(`${label} must be non-empty`);
  }
  const byteLen = textEncoder.encode(val).byteLength;
  budget.bytes += byteLen;
  if (budget.bytes > MAX_UTF8_BYTES) {
    throw new RangeError(`${label} exceeds 32 MiB byte budget`);
  }
  return val;
}

function parseUsd(val: unknown, label: string, budget: { bytes: number }): bigint {
  const s = assertWellFormedText(val, label, true, budget);
  if (!DEC2_RE.test(s)) {
    throw new TypeError(`${label} must be a canonical 2-decimal string`);
  }
  const [i, f] = s.split(".");
  const cents = BigInt(i!) * 100n + BigInt(f!);
  if (cents < 0n || cents > USD_MAX_CENTS) throw new RangeError(`${label} out of Usd bounds`);
  return cents;
}

function formatUsd(cents: bigint): string {
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

function parseAccount(raw: unknown, label: string, budget: { bytes: number }): { id: string; balance: bigint; frozen: boolean } {
  const obj = assertPlainObject(raw, label);
  const id = assertWellFormedText(readOwn<unknown>(obj, "id"), `${label}.id`, true, budget);
  const balance = parseUsd(readOwn<unknown>(obj, "balance"), `${label}.balance`, budget);
  const frozen = readOwn<unknown>(obj, "frozen");
  if (typeof frozen !== "boolean") throw new TypeError(`${label}.frozen must be boolean`);
  return { id, balance, frozen };
}

function freezeAccount(id: string, balance: bigint, frozen: boolean): Account {
  return makeHardened<Account>({ id, balance: formatUsd(balance), frozen });
}

export function transfer(rawFrom: unknown, rawTo: unknown, rawAmount: unknown): TransferOutcome {
  try {
    const budget = { bytes: 0 };
    const from = parseAccount(rawFrom, "from", budget);
    const to = parseAccount(rawTo, "to", budget);
    const amount = parseUsd(rawAmount, "amount", budget);
    if (amount <= 0n) return boundaryFail("PreconditionViolation", "amount must be > 0.00");

    if (from.id === to.id) {
      return domainFail({ tag: "SameAccount" });
    }
    if (from.frozen) {
      return domainFail({ tag: "AccountFrozen", id: from.id });
    }
    if (to.frozen) {
      return domainFail({ tag: "AccountFrozen", id: to.id });
    }
    if (from.balance < amount) {
      return domainFail({ tag: "InsufficientFunds", available: formatUsd(from.balance), requested: formatUsd(amount) });
    }
    if (to.balance > USD_MAX_CENTS - amount) {
      return domainFail({ tag: "BalanceLimitExceeded", id: to.id });
    }
    const pair = Object.freeze([
      freezeAccount(from.id, from.balance - amount, from.frozen),
      freezeAccount(to.id, to.balance + amount, to.frozen),
    ] as const);
    return makeHardened<TransferOutcome>({ ok: true, value: pair });
  } catch (err) {
    const kind = err instanceof RangeError ? "RangeViolation" : "TypeViolation";
    const msg = err instanceof Error ? err.message : "Hostile input rejected";
    return boundaryFail(kind, msg);
  }
}
