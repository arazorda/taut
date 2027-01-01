export interface RawDecoded<A> {
  ok: boolean;
  value: A;
  err_msg: string;
}

export function decode_row<A>(raw: unknown, schema: unknown): RawDecoded<A>;
export function decode_rows<A>(rows: unknown[], schema: unknown): RawDecoded<A[]>;
