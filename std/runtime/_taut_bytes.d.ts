// Strict TypeScript declarations for `_taut_bytes.mjs` (RFC-0002 Stage 1a `R0-8b`).

export class TautBytes extends Uint8Array {
  readonly data: number[];
}

export type BytesInput = TautBytes | Uint8Array | { readonly data: readonly number[] | Uint8Array } | readonly number[];

export interface RawBytesResult {
  readonly err_code: number;
  readonly bytes: TautBytes;
}

export interface RawTextResult {
  readonly err_code: number;
  readonly value: string;
}

export declare const EMPTY_BYTES: TautBytes;

export declare function empty(): TautBytes;
export declare function from_array(data: readonly number[]): TautBytes;
export declare function to_array(b: BytesInput): number[];
export declare function from_u8_copy(u8: Uint8Array): TautBytes;
export declare function to_u8_copy(b: BytesInput): Uint8Array;
export declare function from_transferred(input: BytesInput | ArrayBuffer | ArrayBufferView): TautBytes;
export declare function len(b: BytesInput): number;
export declare function is_empty(b: BytesInput): boolean;
export declare function get(b: BytesInput, idx: number): number;
export declare function concat(a: BytesInput, b: BytesInput): TautBytes;
export declare function slice(b: BytesInput, start: number, end: number): TautBytes;
export declare function byte_slice(b: BytesInput, start: number, end: number): TautBytes;
export declare function equal_constant_time(a: BytesInput, b: BytesInput): boolean;
export declare function to_hex(b: BytesInput): string;
export declare function from_hex_raw(raw: string): RawBytesResult;
export declare function to_base64url(b: BytesInput): string;
export declare function from_base64url_raw(raw: string): RawBytesResult;
export declare function from_utf8(s: string): TautBytes;
export declare function to_utf8_raw(b: BytesInput): RawTextResult;
