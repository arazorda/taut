/**
 * Taut Phase 0A — Text & Array Primitive Runtime.
 * Reference specification: SPEC.md (v3.3, Frozen Phase-0 Baseline) §3.3 & §5.3–§5.4.
 *
 * Implements:
 * - Text: valid immutable Unicode scalar sequence (typeof s === "string" && s.isWellFormed()),
 *   O(1) isEmpty / utf16Len, O(n) utf8ByteLen / scalarCount, canonical compareScalar
 *   (code-point order defeating "\u{10000}" < "\uE000"), compareUtf16.
 * - Array: strictly dense immutable sequence with logical bound 0 <= len <= ARRAY_MAX_LEN (2^32-1),
 *   single-read validated `.length`, push (requires len < MAX_LEN), concat (requires
 *   len(xs) + len(ys) <= MAX_LEN), dense-array checks rejecting sparse arrays and non-arrays,
 *   and strictly synchronous scoped ArrayBuilder with private `#items` encapsulation.
 */

import { ARRAY_MAX_LEN, TautTrap, safePreview } from "./errors.ts";

export { ARRAY_MAX_LEN, TautTrap };

export const TEXT_DEFAULT_INGRESS_MAX_UTF16 = 16_777_216; // 2^24 UTF-16 code units (SPEC §5.3)

// =============================================================================
// 1. Text Primitives (Valid Immutable Unicode Scalar Sequence)
// =============================================================================

function isWellFormedString(s: string): boolean {
  if (typeof s.isWellFormed === "function") {
    return s.isWellFormed();
  }
  const len = s.length;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 >= len) return false;
      const low = s.charCodeAt(i + 1);
      if (low < 0xdc00 || low > 0xdfff) return false;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/**
 * Validates that `s` is a primitive JS string containing only valid Unicode scalar values
 * (zero lone UTF-16 surrogates, zero implicit normalization).
 * Optionally enforces an O(1) pre-scan UTF-16 code-unit length cap before calling `isWellFormed()`.
 */
export function textAssertWellFormed(
  s: unknown,
  maxCodeUnits?: number | undefined,
): string {
  if (typeof s !== "string") {
    throw new TautTrap(
      "InvalidText",
      `Expected primitive string for Text, got ${safePreview(s)}`,
    );
  }
  if (maxCodeUnits !== undefined) {
    if (
      typeof maxCodeUnits !== "number" ||
      !Number.isSafeInteger(maxCodeUnits) ||
      maxCodeUnits < 0
    ) {
      throw new TautTrap(
        "InvalidText",
        `Invalid maxCodeUnits cap: ${safePreview(maxCodeUnits)}`,
      );
    }
    if (s.length > maxCodeUnits) {
      throw new TautTrap(
        "TextMaxLenExceeded",
        `Text UTF-16 length ${s.length} exceeds cap ${maxCodeUnits}`,
      );
    }
  }
  if (!isWellFormedString(s)) {
    throw new TautTrap("InvalidText", "Text contains lone UTF-16 surrogate");
  }
  return s;
}

/** TypeScript assertion-function form of `textAssertWellFormed`. */
export function assertWellFormed(
  s: unknown,
  maxCodeUnits?: number | undefined,
): asserts s is string {
  textAssertWellFormed(s, maxCodeUnits);
}

/** O(1) emptiness check. */
export function textIsEmpty(s: string): boolean {
  if (typeof s !== "string") {
    throw new TautTrap("InvalidText", `Expected primitive string for Text, got ${safePreview(s)}`);
  }
  return s.length === 0;
}

/** O(1) UTF-16 code-unit length on JS runtimes. */
export function textUtf16Len(s: string): number {
  if (typeof s !== "string") {
    throw new TautTrap("InvalidText", `Expected primitive string for Text, got ${safePreview(s)}`);
  }
  return s.length;
}

/** O(n) exact UTF-8 encoded byte length (zero allocation; rejects lone surrogates). */
export function textUtf8ByteLen(s: string): number {
  if (typeof s !== "string") {
    throw new TautTrap("InvalidText", `Expected primitive string for Text, got ${safePreview(s)}`);
  }
  const len = s.length;
  let bytes = 0;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) {
      bytes += 1;
    } else if (c < 0x800) {
      bytes += 2;
    } else if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 >= len) {
        throw new TautTrap("InvalidText", "Text contains trailing lone high surrogate");
      }
      const low = s.charCodeAt(i + 1);
      if (low < 0xdc00 || low > 0xdfff) {
        throw new TautTrap("InvalidText", "Text contains lone high surrogate");
      }
      bytes += 4;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      throw new TautTrap("InvalidText", "Text contains lone low surrogate");
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** O(n) Unicode scalar value count (zero allocation; rejects lone surrogates). */
export function textScalarCount(s: string): number {
  if (typeof s !== "string") {
    throw new TautTrap("InvalidText", `Expected primitive string for Text, got ${safePreview(s)}`);
  }
  const len = s.length;
  let count = 0;
  for (let i = 0; i < len; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      if (i + 1 >= len) {
        throw new TautTrap("InvalidText", "Text contains trailing lone high surrogate");
      }
      const low = s.charCodeAt(i + 1);
      if (low < 0xdc00 || low > 0xdfff) {
        throw new TautTrap("InvalidText", "Text contains lone high surrogate");
      }
      count += 1;
      i += 1;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      throw new TautTrap("InvalidText", "Text contains lone low surrogate");
    } else {
      count += 1;
    }
  }
  return count;
}

/**
 * Canonical `Ord` comparison on Unicode scalar (code point) values.
 * Defeats JS UTF-16 code-unit order where `"\u{10000}" < "\uE000"` (`0xD800 < 0xE000`):
 * here `U+10000 (65536) > U+E000 (57344)`, so `compareScalar("\u{10000}", "\uE000") === 1`.
 */
export function textCompareScalar(lhs: string, rhs: string): -1 | 0 | 1 {
  const a = textAssertWellFormed(lhs);
  const b = textAssertWellFormed(rhs);

  let i = 0;
  let j = 0;
  const lenA = a.length;
  const lenB = b.length;

  while (i < lenA && j < lenB) {
    const cpA = a.codePointAt(i)!;
    const cpB = b.codePointAt(j)!;
    if (cpA !== cpB) {
      return cpA < cpB ? -1 : 1;
    }
    i += cpA > 0xffff ? 2 : 1;
    j += cpB > 0xffff ? 2 : 1;
  }

  if (i < lenA) return 1;
  if (j < lenB) return -1;
  return 0;
}

/** Explicit UTF-16 code-unit lexicographic comparison. */
export function textCompareUtf16(lhs: string, rhs: string): -1 | 0 | 1 {
  const a = textAssertWellFormed(lhs);
  const b = textAssertWellFormed(rhs);
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Exact scalar sequence equality (zero implicit Unicode normalization). */
export function textEq(lhs: string, rhs: string): boolean {
  const a = textAssertWellFormed(lhs);
  const b = textAssertWellFormed(rhs);
  return a === b;
}

/** Concatenates two validated well-formed Text values. */
export function textConcat(lhs: string, rhs: string): string {
  const a = textAssertWellFormed(lhs);
  const b = textAssertWellFormed(rhs);
  return a + b;
}

export const Text = {
  DEFAULT_INGRESS_MAX_UTF16: TEXT_DEFAULT_INGRESS_MAX_UTF16,
  assertWellFormed: textAssertWellFormed,
  isEmpty: textIsEmpty,
  utf16Len: textUtf16Len,
  utf8ByteLen: textUtf8ByteLen,
  scalarCount: textScalarCount,
  compareScalar: textCompareScalar,
  compareUtf16: textCompareUtf16,
  eq: textEq,
  concat: textConcat,
} as const;

// =============================================================================
// 2. Array(a) Primitives (Strictly Dense, 0 <= len <= ARRAY_MAX_LEN = 2^32 - 1)
// =============================================================================

function assertIsJsArray(xs: unknown): asserts xs is readonly unknown[] {
  if (!Array.isArray(xs)) {
    throw new TautTrap("InvalidArray", `Expected dense Array, got ${safePreview(xs)}`);
  }
}

/**
 * Single-read, fail-closed `.length` validation for all Array primitives.
 * Rejects hostile Proxies returning `NaN`, negative numbers, floats, strings, symbols,
 * or lengths exceeding `ARRAY_MAX_LEN`.
 */
function readArrayLen(xs: readonly unknown[]): number {
  const len: unknown = xs.length;
  if (typeof len !== "number" || !Number.isSafeInteger(len) || len < 0) {
    throw new TautTrap("InvalidArray", `Invalid array length: ${safePreview(len)}`);
  }
  if (len > ARRAY_MAX_LEN) {
    throw new TautTrap(
      "ArrayMaxLenExceeded",
      `Array length ${len} exceeds ARRAY_MAX_LEN (${ARRAY_MAX_LEN})`,
    );
  }
  return len === 0 ? 0 : len;
}

/**
 * Validates that a candidate array length is an integer in [0, ARRAY_MAX_LEN]
 * and strictly less than ARRAY_MAX_LEN before pushing one element (`len < MAX_LEN`).
 */
export function checkArrayPushLength(currentLen: number): number {
  if (typeof currentLen !== "number" || !Number.isSafeInteger(currentLen) || currentLen < 0) {
    throw new TautTrap("InvalidArray", `Invalid array length: ${safePreview(currentLen)}`);
  }
  if (currentLen >= ARRAY_MAX_LEN) {
    throw new TautTrap(
      "ArrayMaxLenExceeded",
      `Array.push requires len < ARRAY_MAX_LEN (${ARRAY_MAX_LEN}), got len = ${currentLen}`,
    );
  }
  return currentLen + 1;
}

/**
 * Validates `len(xs) + len(ys) <= ARRAY_MAX_LEN` in exact MathInt arithmetic
 * before concatenating two arrays.
 */
export function checkArrayConcatLength(lhsLen: number, rhsLen: number): number {
  if (
    typeof lhsLen !== "number" ||
    !Number.isSafeInteger(lhsLen) ||
    lhsLen < 0 ||
    lhsLen > ARRAY_MAX_LEN
  ) {
    throw new TautTrap("InvalidArray", `Invalid lhs array length: ${safePreview(lhsLen)}`);
  }
  if (
    typeof rhsLen !== "number" ||
    !Number.isSafeInteger(rhsLen) ||
    rhsLen < 0 ||
    rhsLen > ARRAY_MAX_LEN
  ) {
    throw new TautTrap("InvalidArray", `Invalid rhs array length: ${safePreview(rhsLen)}`);
  }
  const total = lhsLen + rhsLen; // exact: max 2*(2^32-1) = 2^33 - 2 << 2^53 - 1
  if (total > ARRAY_MAX_LEN) {
    throw new TautTrap(
      "ArrayMaxLenExceeded",
      `Array.concat requires len(xs) + len(ys) <= ARRAY_MAX_LEN (${ARRAY_MAX_LEN}), got ${lhsLen} + ${rhsLen} = ${total}`,
    );
  }
  return total;
}

/** Validates 0 <= index < len for exact safe integer indices. */
export function checkArrayIndex(len: number, index: number): number {
  if (typeof len !== "number" || !Number.isSafeInteger(len) || len < 0 || len > ARRAY_MAX_LEN) {
    throw new TautTrap("InvalidArray", `Invalid array length: ${safePreview(len)}`);
  }
  if (typeof index !== "number" || !Number.isSafeInteger(index)) {
    throw new TautTrap("IndexOutOfBounds", `Invalid array index: ${safePreview(index)}`);
  }
  if (!(index >= 0 && index < len)) {
    throw new TautTrap("IndexOutOfBounds", `Array index ${index} out of bounds [0, ${len})`);
  }
  return index === 0 ? 0 : index;
}

/**
 * **Trusted-internal-only** in-place density check (does NOT copy!).
 * Validates that `xs` is a genuine JS Array with zero holes (`Object.hasOwn(xs, i)`)
 * and validated length in `[0, ARRAY_MAX_LEN]`.
 *
 * At untrusted / FFI boundaries (SPEC §5.4), ALWAYS use `arrayCopyDense` instead
 * so hostile Proxy/getter inputs are defensively copied in a single read into a private PACKED array.
 */
export function assertDenseArray<T>(xs: unknown): readonly T[] {
  assertIsJsArray(xs);
  const len = readArrayLen(xs);
  for (let i = 0; i < len; i++) {
    if (!Object.hasOwn(xs, i)) {
      throw new TautTrap("SparseArray", `Sparse array hole detected at index ${i}`);
    }
  }
  return xs as readonly T[];
}

function copyDenseWithLen<T>(
  xs: readonly unknown[],
  len: number,
  label = "Sparse array",
): T[] {
  const out: T[] = [];
  for (let i = 0; i < len; i++) {
    if (!Object.hasOwn(xs, i)) {
      throw new TautTrap("SparseArray", `${label} hole detected at index ${i}`);
    }
    out.push(xs[i] as T);
  }
  return out;
}

/**
 * Defensive single-read copy of a JS array into a fresh V8/JSC PACKED array,
 * rejecting non-arrays, invalid/overflow lengths, and sparse holes.
 * Safe for untrusted / FFI ingress (SPEC §5.4).
 */
export function arrayCopyDense<T>(xs: unknown): T[] {
  assertIsJsArray(xs);
  const len = readArrayLen(xs);
  return copyDenseWithLen<T>(xs, len);
}

/** O(1) array length (validates genuine JS Array and fail-closed `.length` bound). */
export function arrayLen<T>(xs: readonly T[]): number {
  assertIsJsArray(xs);
  return readArrayLen(xs);
}

/** Checked indexed read on a dense array (single validated `.length` read). */
export function arrayGet<T>(xs: readonly T[], index: number): T {
  assertIsJsArray(xs);
  const len = readArrayLen(xs);
  const idx = checkArrayIndex(len, index);
  if (!Object.hasOwn(xs, idx)) {
    throw new TautTrap("SparseArray", `Sparse array hole detected at index ${idx}`);
  }
  return xs[idx] as T;
}

/** Immutable dense-array element update returning a new PACKED array (single `.length` read). */
export function arraySet<T>(xs: readonly T[], index: number, value: T): T[] {
  assertIsJsArray(xs);
  const len = readArrayLen(xs);
  const idx = checkArrayIndex(len, index);
  const out = copyDenseWithLen<T>(xs, len);
  out[idx] = value;
  return out;
}

/**
 * Immutable dense-array push returning a new PACKED array (single `.length` read).
 * Enforces `Array.len(xs) < ARRAY_MAX_LEN` BEFORE copying.
 */
export function arrayPush<T>(xs: readonly T[], value: T): T[] {
  assertIsJsArray(xs);
  const len = readArrayLen(xs);
  checkArrayPushLength(len);
  const out = copyDenseWithLen<T>(xs, len);
  out.push(value);
  return out;
}

/**
 * Immutable dense-array concatenation returning a new PACKED array (single `.length` read per input).
 * Enforces `Array.len(xs) + Array.len(ys) <= ARRAY_MAX_LEN` BEFORE copying.
 */
export function arrayConcat<T>(xs: readonly T[], ys: readonly T[]): T[] {
  assertIsJsArray(xs);
  assertIsJsArray(ys);
  const lhsLen = readArrayLen(xs);
  const rhsLen = readArrayLen(ys);
  checkArrayConcatLength(lhsLen, rhsLen);
  const out: T[] = [];
  for (let i = 0; i < lhsLen; i++) {
    if (!Object.hasOwn(xs, i)) {
      throw new TautTrap("SparseArray", `Sparse lhs array hole detected at index ${i}`);
    }
    out.push(xs[i] as T);
  }
  for (let i = 0; i < rhsLen; i++) {
    if (!Object.hasOwn(ys, i)) {
      throw new TautTrap("SparseArray", `Sparse rhs array hole detected at index ${i}`);
    }
    out.push(ys[i] as T);
  }
  return out;
}

/** Checked slice [start, end) returning a new PACKED dense array (single `.length` read). */
export function arraySlice<T>(xs: readonly T[], start: number, end: number): T[] {
  assertIsJsArray(xs);
  const len = readArrayLen(xs);
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !(start >= 0 && end >= start && end <= len)
  ) {
    throw new TautTrap(
      "IndexOutOfBounds",
      `Invalid slice range [${safePreview(start)}, ${safePreview(end)}) for array of length ${len}`,
    );
  }
  const out: T[] = [];
  for (let i = start; i < end; i++) {
    if (!Object.hasOwn(xs, i)) {
      throw new TautTrap("SparseArray", `Sparse array hole detected at index ${i}`);
    }
    out.push(xs[i] as T);
  }
  return out;
}

/** Left-to-right fold over a dense array (single validated `.length` read). */
export function arrayFold<T, Acc>(
  xs: readonly T[],
  init: Acc,
  step: (acc: Acc, item: T, index: number) => Acc,
): Acc {
  assertIsJsArray(xs);
  const len = readArrayLen(xs);
  let acc = init;
  for (let i = 0; i < len; i++) {
    if (!Object.hasOwn(xs, i)) {
      throw new TautTrap("SparseArray", `Sparse array hole detected at index ${i}`);
    }
    acc = step(acc, xs[i] as T, i);
  }
  return acc;
}

/** Pure map over a dense array emitting a PACKED array (single validated `.length` read). */
export function arrayMap<T, U>(xs: readonly T[], f: (item: T, index: number) => U): U[] {
  assertIsJsArray(xs);
  const len = readArrayLen(xs);
  const out: U[] = [];
  for (let i = 0; i < len; i++) {
    if (!Object.hasOwn(xs, i)) {
      throw new TautTrap("SparseArray", `Sparse array hole detected at index ${i}`);
    }
    out.push(f(xs[i] as T, i));
  }
  return out;
}

/**
 * Scoped synchronous array builder enforcing `len < ARRAY_MAX_LEN` on every push.
 * Uses true JS private `#items` storage and detaches (`#items = null`) on `finish()`
 * so escaped builder handles cannot mutate the finished array even via untyped JS access (SPEC §3.3).
 */
export class ArrayBuilder<T> {
  #items: T[] | null = [];

  get len(): number {
    if (this.#items === null) {
      throw new TautTrap("BuilderFinished", "Cannot read length of a finished ArrayBuilder");
    }
    return this.#items.length;
  }

  push(item: T): void {
    if (this.#items === null) {
      throw new TautTrap("BuilderFinished", "Cannot push to a finished ArrayBuilder");
    }
    checkArrayPushLength(this.#items.length);
    this.#items.push(item);
  }

  finish(): readonly T[] {
    if (this.#items === null) {
      throw new TautTrap("BuilderFinished", "ArrayBuilder already finished");
    }
    const result = this.#items;
    this.#items = null;
    return result;
  }
}

function isThenable(val: unknown): boolean {
  if (val === null || (typeof val !== "object" && typeof val !== "function")) {
    return false;
  }
  try {
    return typeof (val as { then?: unknown }).then === "function";
  } catch {
    // Hostile getter on `.then` is treated as forbidden thenable
    return true;
  }
}

/**
 * Scoped `Array.build` helper executing strictly synchronously (SPEC §3.3 `Build(r)` region).
 * Rejects `async` / thenable callbacks with `AsyncArrayBuildForbidden` and seals/detaches
 * the builder even when the callback throws or returns a Promise.
 */
export function arrayBuild<T>(fn: (builder: ArrayBuilder<T>) => void): readonly T[] {
  const builder = new ArrayBuilder<T>();
  let completed = false;
  try {
    const ret: unknown = fn(builder);
    if (isThenable(ret)) {
      throw new TautTrap(
        "AsyncArrayBuildForbidden",
        "Array.build callback must be strictly synchronous (returned a thenable/Promise)",
      );
    }
    completed = true;
    return builder.finish();
  } finally {
    if (!completed) {
      try {
        builder.finish();
      } catch {
        // Already finished inside fn
      }
    }
  }
}

export const TautArray = {
  MAX_LEN: ARRAY_MAX_LEN,
  checkPushLength: checkArrayPushLength,
  checkConcatLength: checkArrayConcatLength,
  checkIndex: checkArrayIndex,
  assertDense: assertDenseArray,
  copyDense: arrayCopyDense,
  len: arrayLen,
  get: arrayGet,
  set: arraySet,
  push: arrayPush,
  concat: arrayConcat,
  slice: arraySlice,
  fold: arrayFold,
  map: arrayMap,
  build: arrayBuild,
} as const;
