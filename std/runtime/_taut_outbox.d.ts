export interface RawDecoded<A> {
  ok: boolean;
  value: A;
  err_msg: string;
}

export function decode_one_row_json<A>(rowJson: string, schema: unknown): RawDecoded<A>;
export function decode_rows_json<A>(rowsJson: string[], schema: unknown): RawDecoded<A[]>;
