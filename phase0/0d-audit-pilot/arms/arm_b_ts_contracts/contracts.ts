/**
 * Lightweight runtime contract helpers (zero external dependencies).
 */

export class ContractError extends Error {
  readonly phase: "requires" | "ensures" | "boundary";
  constructor(phase: "requires" | "ensures" | "boundary", message: string) {
    super(`[${phase}] ${message}`);
    this.name = "ContractError";
    this.phase = phase;
  }
}

export function assertRequires(condition: boolean, message: string): void {
  if (!condition) throw new ContractError("requires", message);
}

export function assertEnsures(condition: boolean, message: string): void {
  if (!condition) throw new ContractError("ensures", message);
}

export function parseFixedDec(raw: unknown, scale: number, min: bigint, max: bigint): bigint | null {
  if (typeof raw !== "string" || raw.length > 32 || !raw.isWellFormed()) return null;
  const m = /^(0|[1-9][0-9]*)\.([0-9]+)$/.exec(raw);
  if (!m || m[2]!.length !== scale) return null;
  const v = BigInt(m[1]! + m[2]!);
  return v >= min && v <= max ? v : null;
}

export function formatFixedDec(val: bigint, scale: number): string {
  const neg = val < 0n;
  const s = (neg ? -val : val).toString();
  if (s.length <= scale) {
    return `${neg ? "-" : ""}0.${"0".repeat(scale - s.length)}${s}`;
  }
  const split = s.length - scale;
  return `${neg ? "-" : ""}${s.slice(0, split)}.${s.slice(split)}`;
}

export function roundHalfEvenDiv(num: bigint, den: bigint): bigint {
  const q = num / den;
  const r = num % den;
  if (r === 0n) return q;
  const absR = r < 0n ? -r : r;
  const other = den - absR;
  if (absR < other) return q;
  if (absR > other) return r > 0n ? q + 1n : q - 1n;
  return q % 2n === 0n ? q : r > 0n ? q + 1n : q - 1n;
}

export function roundCeilDiv(num: bigint, den: bigint): bigint {
  const q = num / den;
  const r = num % den;
  return r > 0n ? q + 1n : q;
}

export function freezeHardened<T extends object>(obj: T): Readonly<T> {
  if (!Object.hasOwn(obj, "then")) {
    Object.defineProperty(obj, "then", { value: undefined, enumerable: false, writable: false, configurable: false });
  }
  Object.defineProperty(obj, "constructor", { value: undefined, enumerable: false, writable: false, configurable: false });
  return Object.freeze(obj);
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
