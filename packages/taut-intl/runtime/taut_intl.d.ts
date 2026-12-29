// Strict TypeScript declarations for `taut_intl.mjs` (`TautIntl.Intl`).

export interface RawIntlText {
  readonly ok: boolean;
  readonly value: string;
  readonly message: string;
}

export declare function live_format_datetime(locale: string, tz: string, dateStyle: string, timeStyle: string, epochMs: number): RawIntlText;
export declare function live_format_number(locale: string, style: string, currency: string, value: number, minFrac: number, maxFrac: number): RawIntlText;
export declare function live_select_plural(locale: string, ruleType: string, n: number): number;
export declare function live_format_relative(locale: string, style: string, value: number, unit: string): RawIntlText;
export declare function live_compare(locale: string, sensitivity: string, a: string, b: string): number;

export declare function sim_format_datetime(locale: string, tz: string, dateStyle: string, timeStyle: string, epochMs: number): RawIntlText;
export declare function sim_format_number(locale: string, style: string, currency: string, value: number, minFrac: number, maxFrac: number): RawIntlText;
export declare function sim_select_plural(locale: string, ruleType: string, n: number): number;
export declare function sim_format_relative(locale: string, style: string, value: number, unit: string): RawIntlText;
export declare function sim_compare(locale: string, sensitivity: string, a: string, b: string): number;
