/**
 * Lightweight Effect-style tagged Result runtime (zero external dependencies).
 * Models `Effect.Effect<A, E>` synchronously with `TaggedError`, `succeed`, `fail`, and `runEither`.
 */

export interface TaggedError<Tag extends string> {
  readonly _tag: Tag;
}

export type Effect<A, E> =
  | { readonly _tag: "Success"; readonly value: A }
  | { readonly _tag: "Failure"; readonly error: E };

export const Effect = {
  succeed<A>(value: A): Effect<A, never> {
    return { _tag: "Success", value };
  },
  fail<E>(error: E): Effect<never, E> {
    return { _tag: "Failure", error };
  },
  runEither<A, E>(eff: Effect<A, E>): { readonly ok: true; readonly value: A } | { readonly ok: false; readonly error: E } {
    return eff._tag === "Success"
      ? { ok: true, value: eff.value }
      : { ok: false, error: eff.error };
  },
} as const;

export const BoundaryHelpers = {
  parseFixedDec(raw: unknown, scale: number, min: bigint, max: bigint): bigint | null {
    if (typeof raw !== "string" || raw.length > 32 || !raw.isWellFormed()) return null;
    const m = /^(0|[1-9][0-9]*)\.([0-9]+)$/.exec(raw);
    if (!m || m[2]!.length !== scale) return null;
    const v = BigInt(m[1]! + m[2]!);
    return v >= min && v <= max ? v : null;
  },
  formatFixedDec(val: bigint, scale: number): string {
    const neg = val < 0n;
    const s = (neg ? -val : val).toString();
    if (s.length <= scale) {
      return `${neg ? "-" : ""}0.${"0".repeat(scale - s.length)}${s}`;
    }
    const split = s.length - scale;
    return `${neg ? "-" : ""}${s.slice(0, split)}.${s.slice(split)}`;
  },
  roundHalfEvenDiv(num: bigint, den: bigint): bigint {
    const q = num / den;
    const r = num % den;
    if (r === 0n) return q;
    const absR = r < 0n ? -r : r;
    const other = den - absR;
    if (absR < other) return q;
    if (absR > other) return r > 0n ? q + 1n : q - 1n;
    return q % 2n === 0n ? q : r > 0n ? q + 1n : q - 1n;
  },
  roundCeilDiv(num: bigint, den: bigint): bigint {
    const q = num / den;
    const r = num % den;
    return r > 0n ? q + 1n : q;
  },
  freezeHardened<T extends object>(obj: T): Readonly<T> {
    if (!Object.hasOwn(obj, "then")) {
      Object.defineProperty(obj, "then", { value: undefined, enumerable: false, writable: false, configurable: false });
    }
    Object.defineProperty(obj, "constructor", { value: undefined, enumerable: false, writable: false, configurable: false });
    return Object.freeze(obj);
  },
  isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === "object" && v !== null && !Array.isArray(v);
  },
} as const;
