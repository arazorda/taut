// Taut Standard Library — Native Uint8Array-Backed Bytes Runtime (`_taut_bytes.mjs`)
// RFC-0002 Stage 1a (`R0-8b`): Immutable `Uint8Array` storage for `Core.Bytes`
// eliminating the `Array(Int)` conversion cliff while remaining 100% portable
// across Bun (JSC), Node (V8), Cloudflare Workers, and Browsers.

const MAX_BYTES_LEN = 4294967295; // 2^32 - 1
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const HAS_NATIVE_TO_HEX = typeof Uint8Array.prototype.toHex === "function";
const HAS_NATIVE_FROM_HEX = typeof Uint8Array.fromHex === "function";
const HAS_NATIVE_TO_B64 = typeof Uint8Array.prototype.toBase64 === "function";
const HAS_NATIVE_FROM_B64 = typeof Uint8Array.fromBase64 === "function";
const HAS_BUFFER = typeof globalThis.Buffer === "function";
const B64_DISALLOWED_RE = /[\t\n\f\r =]/;

const HEX_CHARS = "0123456789abcdef";
const HEX_PAIRS = new Array(256);
for (let i = 0; i < 256; i++) {
  HEX_PAIRS[i] = HEX_CHARS[i >>> 4] + HEX_CHARS[i & 0x0f];
}

const HEX_LUT = new Int8Array(128).fill(-1);
for (let i = 0; i < 10; i++) HEX_LUT[48 + i] = i;
for (let i = 0; i < 6; i++) {
  HEX_LUT[65 + i] = 10 + i;
  HEX_LUT[97 + i] = 10 + i;
}

const B64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64URL_LUT = new Int8Array(128).fill(-1);
for (let i = 0; i < B64URL_ALPHABET.length; i++) {
  B64URL_LUT[B64URL_ALPHABET.charCodeAt(i)] = i;
}

function trapBytes(kind, message) {
  const err = new RangeError(message);
  err.name = "TautTrap";
  err.kind = kind;
  throw err;
}

/**
 * Immutable `Uint8Array`-backed representation for `Core.Bytes.Bytes`.
 *
 * Satisfies `b instanceof Uint8Array === true` so `_taut_services.mjs`
 * (`Std.Crypto`, `Std.Random`) and `_taut_sql.mjs` (`SqlParam.Bytes`) take
 * their zero-copy `Uint8Array` fast paths directly, while the lazy `.data`
 * getter preserves struct-egress compatibility for JS facades without ever
 * allocating an `Array(Int)` on hot byte paths.
 */
export class TautBytes extends Uint8Array {
  get data() {
    const n = this.length;
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = this[i];
    return out;
  }
}

export const EMPTY_BYTES = new TautBytes(0);
try {
  Object.freeze(EMPTY_BYTES);
} catch {
  // Engines that disallow freezing even 0-length typed arrays still cannot mutate length 0.
}

const ERR_HEX = Object.freeze({ err_code: 1, bytes: EMPTY_BYTES });
const ERR_B64 = Object.freeze({ err_code: 2, bytes: EMPTY_BYTES });
const ERR_UTF8 = Object.freeze({ err_code: 4, value: "" });

function wrapOwnedU8(u8) {
  if (u8.byteLength === 0) return EMPTY_BYTES;
  if (u8 instanceof TautBytes) return u8;
  // SharedArrayBuffer views must be copied into a private ArrayBuffer to preserve immutability.
  if (!(u8.buffer instanceof ArrayBuffer)) {
    const copy = new TautBytes(u8.byteLength);
    copy.set(u8);
    return copy;
  }
  return new TautBytes(u8.buffer, u8.byteOffset, u8.byteLength);
}

function copyU8(u8) {
  const n = u8.byteLength;
  if (n === 0) return EMPTY_BYTES;
  const out = new TautBytes(n);
  out.set(u8);
  return out;
}

function arrayToTautBytes(arr) {
  if (!Array.isArray(arr)) {
    trapBytes("PreconditionViolation", "Bytes.from_array expects an Array(Int)");
  }
  const n = arr.length;
  if (n > MAX_BYTES_LEN) {
    trapBytes("ArrayMaxLenExceeded", "Bytes length exceeds 4294967295");
  }
  if (n === 0) return EMPTY_BYTES;
  const out = new TautBytes(n);
  for (let i = 0; i < n; i++) {
    const v = arr[i];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 255) {
      trapBytes("PreconditionViolation", `Invalid byte value at index ${i}: expected Int in 0..=255`);
    }
    out[i] = v;
  }
  return out;
}

function asU8(input) {
  if (input instanceof TautBytes) return input;
  if (input instanceof Uint8Array) return input;
  if (input !== null && typeof input === "object") {
    if (input.data instanceof Uint8Array) return input.data;
    if (Array.isArray(input.data)) return arrayToTautBytes(input.data);
  }
  if (Array.isArray(input)) return arrayToTautBytes(input);
  trapBytes("PreconditionViolation", "Expected Core.Bytes.Bytes value");
}

// ---------------------------------------------------------------------------
// Construction, Transfer & Inspection
// ---------------------------------------------------------------------------

export function empty() {
  return EMPTY_BYTES;
}

export function from_array(data) {
  return arrayToTautBytes(data);
}

export function to_array(b) {
  const u8 = asU8(b);
  const n = u8.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = u8[i];
  return out;
}

/**
 * Defensive-copy ingress helper for host/JS code holding a mutable `Uint8Array`.
 */
export function from_u8_copy(u8) {
  if (!(u8 instanceof Uint8Array)) {
    trapBytes("PreconditionViolation", "from_u8_copy expects a Uint8Array");
  }
  if (u8.byteLength > MAX_BYTES_LEN) {
    trapBytes("ArrayMaxLenExceeded", "Bytes length exceeds 4294967295");
  }
  return copyU8(u8);
}

/**
 * Defensive-copy egress helper returning a fresh mutable `Uint8Array`.
 */
export function to_u8_copy(b) {
  const u8 = asU8(b);
  const out = new Uint8Array(u8.length);
  out.set(u8);
  return out;
}

/**
 * Ownership-transfer fast path: wraps an already-owned `Uint8Array`, `ArrayBuffer`,
 * `ArrayBufferView`, or `Bytes` into an immutable `TautBytes` with zero byte copy
 * (defensively copying only if backed by a `SharedArrayBuffer` or legacy JS `Array`).
 */
export function from_transferred(input) {
  if (input instanceof TautBytes) return input;
  if (input instanceof Uint8Array) {
    if (input.byteLength > MAX_BYTES_LEN) {
      trapBytes("ArrayMaxLenExceeded", "Bytes length exceeds 4294967295");
    }
    return wrapOwnedU8(input);
  }
  if (input instanceof ArrayBuffer) {
    if (input.byteLength > MAX_BYTES_LEN) {
      trapBytes("ArrayMaxLenExceeded", "Bytes length exceeds 4294967295");
    }
    return input.byteLength === 0 ? EMPTY_BYTES : new TautBytes(input);
  }
  if (ArrayBuffer.isView(input)) {
    if (input.byteLength > MAX_BYTES_LEN) {
      trapBytes("ArrayMaxLenExceeded", "Bytes length exceeds 4294967295");
    }
    if (input.byteLength === 0) return EMPTY_BYTES;
    const view = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    return wrapOwnedU8(view);
  }
  if (input !== null && typeof input === "object") {
    if (input.data instanceof Uint8Array) return wrapOwnedU8(input.data);
    if (Array.isArray(input.data)) return arrayToTautBytes(input.data);
  }
  if (Array.isArray(input)) return arrayToTautBytes(input);
  trapBytes("PreconditionViolation", "from_transferred expects a Bytes, Uint8Array, ArrayBuffer, or Array(Int)");
}

export function len(b) {
  return asU8(b).length;
}

export function is_empty(b) {
  return asU8(b).length === 0;
}

export function get(b, idx) {
  const u8 = asU8(b);
  if (typeof idx !== "number" || !Number.isSafeInteger(idx) || idx < 0 || idx >= u8.length) {
    trapBytes("IndexOutOfBounds", `Bytes index ${idx} out of bounds for length ${u8.length}`);
  }
  return u8[idx];
}

export function concat(a, b) {
  const ua = asU8(a);
  const ub = asU8(b);
  const la = ua.length;
  const lb = ub.length;
  const total = la + lb;
  if (total > MAX_BYTES_LEN) {
    trapBytes("ArrayMaxLenExceeded", "Bytes.concat length exceeds 4294967295");
  }
  if (total === 0) return EMPTY_BYTES;
  if (la === 0) return ub instanceof TautBytes ? ub : copyU8(ub);
  if (lb === 0) return ua instanceof TautBytes ? ua : copyU8(ua);
  const out = new TautBytes(total);
  out.set(ua, 0);
  out.set(ub, la);
  return out;
}

/**
 * Independent defensive-copy slice (does not retain a larger parent `ArrayBuffer`).
 */
export function slice(b, start, end) {
  const u8 = asU8(b);
  const n = u8.length;
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    end > n
  ) {
    trapBytes("IndexOutOfBounds", `Bytes.slice(${start}, ${end}) out of bounds for length ${n}`);
  }
  const outLen = end - start;
  if (outLen === 0) return EMPTY_BYTES;
  const out = new TautBytes(outLen);
  out.set(u8.subarray(start, end));
  return out;
}

/**
 * Zero-copy immutable subview fast path (`O(1)` allocation & time).
 * Safe because `TautBytes` exposes no mutation operations in Taut.
 */
export function byte_slice(b, start, end) {
  const u8 = asU8(b);
  const n = u8.length;
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    end > n
  ) {
    trapBytes("IndexOutOfBounds", `Bytes.byte_slice(${start}, ${end}) out of bounds for length ${n}`);
  }
  const outLen = end - start;
  if (outLen === 0) return EMPTY_BYTES;
  if (start === 0 && end === n && u8 instanceof TautBytes) return u8;
  if (!(u8.buffer instanceof ArrayBuffer)) {
    const out = new TautBytes(outLen);
    out.set(u8.subarray(start, end));
    return out;
  }
  return new TautBytes(u8.buffer, u8.byteOffset + start, outLen);
}

// ---------------------------------------------------------------------------
// Constant-Time Equality (Branchless XOR Accumulation, Zero Early Exit)
// ---------------------------------------------------------------------------

export function equal_constant_time(a, b) {
  const ua = asU8(a);
  const ub = asU8(b);
  const la = ua.length;
  const lb = ub.length;
  const minLen = la < lb ? la : lb;
  let diff = la === lb ? 0 : 1;
  let i = 0;
  // 32-bit word-aligned branchless XOR accumulation for high throughput on large buffers.
  if (minLen >= 4 && ((ua.byteOffset | ub.byteOffset) & 3) === 0) {
    const words = minLen >>> 2;
    const wa = new Uint32Array(ua.buffer, ua.byteOffset, words);
    const wb = new Uint32Array(ub.buffer, ub.byteOffset, words);
    for (let w = 0; w < words; w++) {
      diff |= wa[w] ^ wb[w];
    }
    i = words << 2;
  }
  for (; i < minLen; i++) {
    diff |= ua[i] ^ ub[i];
  }
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Canonical Lowercase Hex Encoding & Strict Case-Insensitive Decoding
// ---------------------------------------------------------------------------

function toHexFallback(u8) {
  const n = u8.length;
  if (n === 0) return "";
  const CHUNK = 4096;
  const parts = [];
  for (let off = 0; off < n; off += CHUNK) {
    const end = off + CHUNK < n ? off + CHUNK : n;
    let s = "";
    for (let i = off; i < end; i++) {
      s += HEX_PAIRS[u8[i]];
    }
    parts.push(s);
  }
  return parts.length === 1 ? parts[0] : parts.join("");
}

export function to_hex(b) {
  const u8 = asU8(b);
  if (u8.length === 0) return "";
  if (HAS_NATIVE_TO_HEX) return u8.toHex();
  if (HAS_BUFFER) {
    return globalThis.Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("hex");
  }
  return toHexFallback(u8);
}

function fromHexFallback(raw) {
  const n = raw.length;
  const out = new TautBytes(n >>> 1);
  for (let i = 0, j = 0; i < n; i += 2, j++) {
    const c0 = raw.charCodeAt(i);
    const c1 = raw.charCodeAt(i + 1);
    if ((c0 | c1) >= 128) return ERR_HEX;
    const hi = HEX_LUT[c0];
    const lo = HEX_LUT[c1];
    if ((hi | lo) < 0) return ERR_HEX;
    out[j] = (hi << 4) | lo;
  }
  return { err_code: 0, bytes: out };
}

export function from_hex_raw(raw) {
  if (typeof raw !== "string") return ERR_HEX;
  const n = raw.length;
  if (n === 0) return { err_code: 0, bytes: EMPTY_BYTES };
  if ((n & 1) !== 0) return ERR_HEX;
  if (HAS_NATIVE_FROM_HEX) {
    try {
      const u8 = Uint8Array.fromHex(raw);
      return { err_code: 0, bytes: wrapOwnedU8(u8) };
    } catch {
      return ERR_HEX;
    }
  }
  return fromHexFallback(raw);
}

// ---------------------------------------------------------------------------
// RFC 4648 §5 Unpadded Base64url Encoding & Strict Canonical Decoding
// ---------------------------------------------------------------------------

function toBase64UrlFallback(u8) {
  const n = u8.length;
  if (n === 0) return "";
  const CHUNK_TRIPLES = 4096 * 3; // multiple of 3 bytes
  const parts = [];
  let off = 0;
  while (off + 2 < n) {
    const lim = off + CHUNK_TRIPLES <= n ? off + CHUNK_TRIPLES : n - ((n - off) % 3);
    let s = "";
    for (let i = off; i < lim; i += 3) {
      const v = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
      s +=
        B64URL_ALPHABET[(v >>> 18) & 63] +
        B64URL_ALPHABET[(v >>> 12) & 63] +
        B64URL_ALPHABET[(v >>> 6) & 63] +
        B64URL_ALPHABET[v & 63];
    }
    parts.push(s);
    off = lim;
  }
  const rem = n - off;
  if (rem === 1) {
    const v = u8[off];
    parts.push(B64URL_ALPHABET[(v >>> 2) & 63] + B64URL_ALPHABET[(v << 4) & 63]);
  } else if (rem === 2) {
    const v = (u8[off] << 8) | u8[off + 1];
    parts.push(
      B64URL_ALPHABET[(v >>> 10) & 63] +
        B64URL_ALPHABET[(v >>> 4) & 63] +
        B64URL_ALPHABET[(v << 2) & 63],
    );
  }
  return parts.length === 1 ? parts[0] : parts.join("");
}

export function to_base64url(b) {
  const u8 = asU8(b);
  if (u8.length === 0) return "";
  if (HAS_NATIVE_TO_B64) {
    return u8.toBase64({ alphabet: "base64url", omitPadding: true });
  }
  if (HAS_BUFFER) {
    return globalThis.Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64url");
  }
  return toBase64UrlFallback(u8);
}

function fromBase64UrlFallback(raw) {
  const n = raw.length;
  const mod = n & 3;
  const outLen = (n >>> 2) * 3 + (mod === 2 ? 1 : mod === 3 ? 2 : 0);
  const out = new TautBytes(outLen);
  let oi = 0;
  let i = 0;
  while (i + 3 < n) {
    const c0 = raw.charCodeAt(i);
    const c1 = raw.charCodeAt(i + 1);
    const c2 = raw.charCodeAt(i + 2);
    const c3 = raw.charCodeAt(i + 3);
    if ((c0 | c1 | c2 | c3) >= 128) return ERR_B64;
    const v0 = B64URL_LUT[c0];
    const v1 = B64URL_LUT[c1];
    const v2 = B64URL_LUT[c2];
    const v3 = B64URL_LUT[c3];
    if ((v0 | v1 | v2 | v3) < 0) return ERR_B64;
    const v = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[oi++] = (v >>> 16) & 0xff;
    out[oi++] = (v >>> 8) & 0xff;
    out[oi++] = v & 0xff;
    i += 4;
  }
  if (mod === 2) {
    const c0 = raw.charCodeAt(i);
    const c1 = raw.charCodeAt(i + 1);
    if ((c0 | c1) >= 128) return ERR_B64;
    const v0 = B64URL_LUT[c0];
    const v1 = B64URL_LUT[c1];
    if ((v0 | v1) < 0 || (v1 & 0x0f) !== 0) return ERR_B64;
    out[oi++] = ((v0 << 2) | (v1 >>> 4)) & 0xff;
  } else if (mod === 3) {
    const c0 = raw.charCodeAt(i);
    const c1 = raw.charCodeAt(i + 1);
    const c2 = raw.charCodeAt(i + 2);
    if ((c0 | c1 | c2) >= 128) return ERR_B64;
    const v0 = B64URL_LUT[c0];
    const v1 = B64URL_LUT[c1];
    const v2 = B64URL_LUT[c2];
    if ((v0 | v1 | v2) < 0 || (v2 & 0x03) !== 0) return ERR_B64;
    out[oi++] = ((v0 << 2) | (v1 >>> 4)) & 0xff;
    out[oi++] = (((v1 & 0x0f) << 4) | (v2 >>> 2)) & 0xff;
  }
  return { err_code: 0, bytes: out };
}

export function from_base64url_raw(raw) {
  if (typeof raw !== "string") return ERR_B64;
  const n = raw.length;
  if (n === 0) return { err_code: 0, bytes: EMPTY_BYTES };
  const mod = n & 3;
  if (mod === 1) return ERR_B64;
  if (HAS_NATIVE_FROM_B64) {
    if (B64_DISALLOWED_RE.test(raw)) return ERR_B64;
    try {
      const padded = mod === 2 ? raw + "==" : mod === 3 ? raw + "=" : raw;
      const u8 = Uint8Array.fromBase64(padded, {
        alphabet: "base64url",
        lastChunkHandling: "strict",
      });
      return { err_code: 0, bytes: wrapOwnedU8(u8) };
    } catch {
      return ERR_B64;
    }
  }
  return fromBase64UrlFallback(raw);
}

// ---------------------------------------------------------------------------
// Strict UTF-8 Encoding & Decoding (Preserves Leading BOM U+FEFF)
// ---------------------------------------------------------------------------

export function from_utf8(s) {
  if (typeof s !== "string") {
    trapBytes("PreconditionViolation", "Bytes.from_utf8 expects a Text string");
  }
  if (s.length === 0) return EMPTY_BYTES;
  return wrapOwnedU8(TEXT_ENCODER.encode(s));
}

export function to_utf8_raw(b) {
  const u8 = asU8(b);
  if (u8.length === 0) return { err_code: 0, value: "" };
  try {
    const view = u8.buffer instanceof ArrayBuffer ? u8 : new Uint8Array(u8);
    return { err_code: 0, value: TEXT_DECODER.decode(view) };
  } catch {
    return ERR_UTF8;
  }
}
