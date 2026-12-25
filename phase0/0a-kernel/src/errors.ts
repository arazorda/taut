/**
 * Taut Phase 0A — Shared Trap Type, Numeric Constants, & Safe Diagnostics.
 * Leaf module imported by `numerics.ts`, `primitives.ts`, and re-exported by `index.ts`.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §3.2–§3.3.
 */

export const MAX_SAFE_INT = 9_007_199_254_740_991; // 2^53 - 1
export const MIN_SAFE_INT = -9_007_199_254_740_991;
export const MAX_SAFE_INT_BIG = 9_007_199_254_740_991n;
export const MIN_SAFE_INT_BIG = -9_007_199_254_740_991n;

export const MAX_INT32 = 2_147_483_647; // 2^31 - 1
export const MIN_INT32 = -2_147_483_648; // -2^31
export const MAX_INT32_BIG = 2_147_483_647n;
export const MIN_INT32_BIG = -2_147_483_648n;

export const ARRAY_MAX_LEN = 4_294_967_295; // 2^32 - 1

export const DECIMAL53_MIN_SCALE = 1;
export const DECIMAL53_MAX_SCALE = 6;
export const DECIMAL53_MAX_SIGNIFICANT_DIGITS = 16;
export const DECIMAL_BIG_MAX_DIGITS = 10_000;

export type RoundingMode = "HalfEven" | "Floor" | "Ceil" | "Trunc";

export class TautTrap extends Error {
  readonly kind: string;
  constructor(kind: string, message: string) {
    super(message);
    this.name = "TautTrap";
    this.kind = kind;
  }
}

/**
 * Crash-proof, length-bounded preview of arbitrary runtime values for trap messages.
 * Never invokes untrusted `toString()` / `[Symbol.toPrimitive]()`, never throws on `Symbol()`,
 * and truncates strings/BigInts in O(1) before formatting so hostile inputs cannot DoS diagnostics.
 */
export function safePreview(val: unknown, maxLen = 64): string {
  try {
    if (typeof val === "string") {
      const sliced = val.length > maxLen ? `${val.slice(0, maxLen)}…` : val;
      const quoted = JSON.stringify(sliced);
      return val.length > maxLen ? `${quoted} (len=${val.length})` : quoted;
    }
    if (typeof val === "symbol") {
      const s = val.toString();
      return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
    }
    if (typeof val === "bigint") {
      const s = val.toString();
      return s.length > maxLen ? `${s.slice(0, maxLen)}…(${s.length} digits)n` : `${s}n`;
    }
    if (
      typeof val === "number" ||
      typeof val === "boolean" ||
      val === null ||
      val === undefined
    ) {
      return String(val);
    }
    return `[${typeof val}]`;
  } catch {
    return "<unprintable>";
  }
}
