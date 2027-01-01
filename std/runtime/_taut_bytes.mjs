// Immutable `Uint8Array`-backed runtime for `Core.Bytes` (RFC-0002 Stage 1a).

const MAX_BYTES_LEN = 4294967295;
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const HAS_NATIVE_TO_HEX = typeof Uint8Array.prototype.toHex === "function";
const HAS_NATIVE_FROM_HEX = typeof Uint8Array.fromHex === "function";
const HAS_NATIVE_TO_B64 = typeof Uint8Array.prototype.toBase64 === "function";
const HAS_NATIVE_FROM_B64 = typeof Uint8Array.fromBase64 === "function";
const HAS_BUFFER = typeof globalThis.Buffer === "function";
const B64_DISALLOWED_RE = /[\t\n\f\r =]/;

const HEX_PAIRS = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
const HEX_LUT = new Int8Array(128).fill(-1);
for (let i = 0; i < 10; i++) HEX_LUT[48 + i] = i;
for (let i = 0; i < 6; i++) HEX_LUT[65 + i] = HEX_LUT[97 + i] = 10 + i;

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64URL_LUT = new Int8Array(128).fill(-1);
for (let i = 0; i < B64URL.length; i++) B64URL_LUT[B64URL.charCodeAt(i)] = i;

function trapBytes(kind, message) {
  const err = new RangeError(message);
  err.name = "TautTrap";
  err.kind = kind;
  throw err;
}

/** `Uint8Array` subclass preserving `instanceof Uint8Array` plus lazy `.data` for JS facades. */
export class TautBytes extends Uint8Array {
  get data() {
    const out = new Array(this.length);
    for (let i = 0; i < this.length; i++) out[i] = this[i];
    return out;
  }
}

export const EMPTY_BYTES = new TautBytes(0);
try { Object.freeze(EMPTY_BYTES); } catch {}

const ERR_HEX = Object.freeze({ err_code: 1, bytes: EMPTY_BYTES });
const ERR_B64 = Object.freeze({ err_code: 2, bytes: EMPTY_BYTES });
const ERR_UTF8 = Object.freeze({ err_code: 4, value: "" });

function copyU8(u8) {
  if (u8.byteLength === 0) return EMPTY_BYTES;
  const out = new TautBytes(u8.byteLength);
  out.set(u8);
  return out;
}

function wrapOwnedU8(u8) {
  if (u8.byteLength === 0) return EMPTY_BYTES;
  if (u8 instanceof TautBytes) return u8;
  // SharedArrayBuffer views must be copied into a private buffer to guarantee immutability.
  if (!(u8.buffer instanceof ArrayBuffer)) return copyU8(u8);
  return new TautBytes(u8.buffer, u8.byteOffset, u8.byteLength);
}

function checkMaxLen(n, label = "Bytes length") {
  if (n > MAX_BYTES_LEN) trapBytes("ArrayMaxLenExceeded", `${label} exceeds 4294967295`);
}

function arrayToTautBytes(arr) {
  if (!Array.isArray(arr)) trapBytes("PreconditionViolation", "Bytes.from_array expects an Array(Int)");
  const n = arr.length;
  checkMaxLen(n);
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
  if (input instanceof Uint8Array) return input;
  if (input !== null && typeof input === "object") {
    if (input.data instanceof Uint8Array) return input.data;
    if (Array.isArray(input.data)) return arrayToTautBytes(input.data);
  }
  if (Array.isArray(input)) return arrayToTautBytes(input);
  trapBytes("PreconditionViolation", "Expected Core.Bytes.Bytes value");
}

function checkSliceBounds(u8, start, end, op) {
  if (
    typeof start !== "number" || typeof end !== "number" ||
    !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
    start < 0 || end < start || end > u8.length
  ) {
    trapBytes("IndexOutOfBounds", `Bytes.${op}(${start}, ${end}) out of bounds for length ${u8.length}`);
  }
}

export const empty = () => EMPTY_BYTES;
export const from_array = (data) => arrayToTautBytes(data);

export function to_array(b) {
  const u8 = asU8(b);
  const out = new Array(u8.length);
  for (let i = 0; i < u8.length; i++) out[i] = u8[i];
  return out;
}

export function from_u8_copy(u8) {
  if (!(u8 instanceof Uint8Array)) trapBytes("PreconditionViolation", "from_u8_copy expects a Uint8Array");
  checkMaxLen(u8.byteLength);
  return copyU8(u8);
}

export function to_u8_copy(b) {
  const u8 = asU8(b);
  const out = new Uint8Array(u8.length);
  out.set(u8);
  return out;
}

export function from_transferred(input) {
  if (input instanceof TautBytes) return input;
  if (input instanceof Uint8Array) {
    checkMaxLen(input.byteLength);
    return wrapOwnedU8(input);
  }
  if (input instanceof ArrayBuffer) {
    checkMaxLen(input.byteLength);
    return input.byteLength === 0 ? EMPTY_BYTES : new TautBytes(input);
  }
  if (ArrayBuffer.isView(input)) {
    checkMaxLen(input.byteLength);
    return input.byteLength === 0 ? EMPTY_BYTES : wrapOwnedU8(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
  }
  if (input !== null && typeof input === "object") {
    if (input.data instanceof Uint8Array) return wrapOwnedU8(input.data);
    if (Array.isArray(input.data)) return arrayToTautBytes(input.data);
  }
  if (Array.isArray(input)) return arrayToTautBytes(input);
  trapBytes("PreconditionViolation", "from_transferred expects a Bytes, Uint8Array, ArrayBuffer, or Array(Int)");
}

export const len = (b) => asU8(b).length;
export const is_empty = (b) => asU8(b).length === 0;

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
  const total = ua.length + ub.length;
  checkMaxLen(total, "Bytes.concat length");
  if (total === 0) return EMPTY_BYTES;
  if (ua.length === 0) return ub instanceof TautBytes ? ub : copyU8(ub);
  if (ub.length === 0) return ua instanceof TautBytes ? ua : copyU8(ua);
  const out = new TautBytes(total);
  out.set(ua, 0);
  out.set(ub, ua.length);
  return out;
}

export function slice(b, start, end) {
  const u8 = asU8(b);
  checkSliceBounds(u8, start, end, "slice");
  return copyU8(u8.subarray(start, end));
}

export function byte_slice(b, start, end) {
  const u8 = asU8(b);
  checkSliceBounds(u8, start, end, "byte_slice");
  const outLen = end - start;
  if (outLen === 0) return EMPTY_BYTES;
  if (start === 0 && end === u8.length && u8 instanceof TautBytes) return u8;
  if (!(u8.buffer instanceof ArrayBuffer)) return copyU8(u8.subarray(start, end));
  return new TautBytes(u8.buffer, u8.byteOffset + start, outLen);
}

/** Branchless constant-time equality with 32-bit word accumulation for large buffers. */
export function equal_constant_time(a, b) {
  const ua = asU8(a);
  const ub = asU8(b);
  const minLen = ua.length < ub.length ? ua.length : ub.length;
  let diff = ua.length === ub.length ? 0 : 1;
  let i = 0;
  if (minLen >= 4 && ((ua.byteOffset | ub.byteOffset) & 3) === 0) {
    const words = minLen >>> 2;
    const wa = new Uint32Array(ua.buffer, ua.byteOffset, words);
    const wb = new Uint32Array(ub.buffer, ub.byteOffset, words);
    for (let w = 0; w < words; w++) diff |= wa[w] ^ wb[w];
    i = words << 2;
  }
  for (; i < minLen; i++) diff |= ua[i] ^ ub[i];
  return diff === 0;
}

export function to_hex(b) {
  const u8 = asU8(b);
  const n = u8.length;
  if (n === 0) return "";
  if (HAS_NATIVE_TO_HEX) return u8.toHex();
  if (HAS_BUFFER) return globalThis.Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("hex");
  const parts = [];
  for (let off = 0; off < n; off += 4096) {
    const end = off + 4096 < n ? off + 4096 : n;
    let s = "";
    for (let i = off; i < end; i++) s += HEX_PAIRS[u8[i]];
    parts.push(s);
  }
  return parts.length === 1 ? parts[0] : parts.join("");
}

export function from_hex_raw(raw) {
  if (typeof raw !== "string") return ERR_HEX;
  const n = raw.length;
  if (n === 0) return { err_code: 0, bytes: EMPTY_BYTES };
  if ((n & 1) !== 0) return ERR_HEX;
  if (HAS_NATIVE_FROM_HEX) {
    try { return { err_code: 0, bytes: wrapOwnedU8(Uint8Array.fromHex(raw)) }; }
    catch { return ERR_HEX; }
  }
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

export function to_base64url(b) {
  const u8 = asU8(b);
  const n = u8.length;
  if (n === 0) return "";
  if (HAS_NATIVE_TO_B64) return u8.toBase64({ alphabet: "base64url", omitPadding: true });
  if (HAS_BUFFER) return globalThis.Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString("base64url");
  const parts = [];
  let off = 0;
  while (off + 2 < n) {
    const lim = off + 12288 <= n ? off + 12288 : n - ((n - off) % 3);
    let s = "";
    for (let i = off; i < lim; i += 3) {
      const v = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
      s += B64URL[(v >>> 18) & 63] + B64URL[(v >>> 12) & 63] + B64URL[(v >>> 6) & 63] + B64URL[v & 63];
    }
    parts.push(s);
    off = lim;
  }
  const rem = n - off;
  if (rem === 1) {
    const v = u8[off];
    parts.push(B64URL[(v >>> 2) & 63] + B64URL[(v << 4) & 63]);
  } else if (rem === 2) {
    const v = (u8[off] << 8) | u8[off + 1];
    parts.push(B64URL[(v >>> 10) & 63] + B64URL[(v >>> 4) & 63] + B64URL[(v << 2) & 63]);
  }
  return parts.length === 1 ? parts[0] : parts.join("");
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
      return { err_code: 0, bytes: wrapOwnedU8(Uint8Array.fromBase64(padded, { alphabet: "base64url", lastChunkHandling: "strict" })) };
    } catch { return ERR_B64; }
  }
  const out = new TautBytes((n >>> 2) * 3 + (mod === 2 ? 1 : mod === 3 ? 2 : 0));
  let oi = 0;
  let i = 0;
  const lut = (idx) => { const c = raw.charCodeAt(idx); return c < 128 ? B64URL_LUT[c] : -1; };
  while (i + 3 < n) {
    const v0 = lut(i), v1 = lut(i + 1), v2 = lut(i + 2), v3 = lut(i + 3);
    if ((v0 | v1 | v2 | v3) < 0) return ERR_B64;
    const v = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[oi++] = (v >>> 16) & 0xff;
    out[oi++] = (v >>> 8) & 0xff;
    out[oi++] = v & 0xff;
    i += 4;
  }
  if (mod === 2) {
    const v0 = lut(i), v1 = lut(i + 1);
    if ((v0 | v1) < 0 || (v1 & 0x0f) !== 0) return ERR_B64;
    out[oi++] = ((v0 << 2) | (v1 >>> 4)) & 0xff;
  } else if (mod === 3) {
    const v0 = lut(i), v1 = lut(i + 1), v2 = lut(i + 2);
    if ((v0 | v1 | v2) < 0 || (v2 & 0x03) !== 0) return ERR_B64;
    out[oi++] = ((v0 << 2) | (v1 >>> 4)) & 0xff;
    out[oi++] = (((v1 & 0x0f) << 4) | (v2 >>> 2)) & 0xff;
  }
  return { err_code: 0, bytes: out };
}

export function from_utf8(s) {
  if (typeof s !== "string") trapBytes("PreconditionViolation", "Bytes.from_utf8 expects a Text string");
  return s.length === 0 ? EMPTY_BYTES : wrapOwnedU8(TEXT_ENCODER.encode(s));
}

export function to_utf8_raw(b) {
  const u8 = asU8(b);
  if (u8.length === 0) return { err_code: 0, value: "" };
  try {
    return { err_code: 0, value: TEXT_DECODER.decode(u8.buffer instanceof ArrayBuffer ? u8 : new Uint8Array(u8)) };
  } catch { return ERR_UTF8; }
}
