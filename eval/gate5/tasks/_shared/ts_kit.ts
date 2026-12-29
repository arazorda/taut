/**
 * Shared Strict TypeScript + Effect-style Typed Errors + Zod-style Strict Runtime Schemas
 * for Gate 5 Arm B evaluation tasks (`eval/gate5/tasks/_shared/ts_kit.ts`).
 *
 * Strictly fair (zero strawmanning):
 * - Compiles cleanly under `tsc --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes`
 * - Uses discriminated `TaggedError` unions and `Result<A, E>` combinators (Effect-style)
 * - Uses strict object schema validation (rejecting unknown keys & prototype-pollution keys),
 *   exact integer/range checks (`Number.isSafeInteger`, matching standard Zod `z.number().int()`),
 *   and discriminated unions.
 */

// ============================================================================
// 1. Effect-style Typed Errors & Result<A, E>
// ============================================================================

export interface TaggedError<Tag extends string> {
  readonly _tag: Tag;
  readonly message: string;
}

export function taggedError<Tag extends string, Extra extends Record<string, unknown> = Record<string, never>>(
  tag: Tag,
  message: string,
  extra?: Extra,
): TaggedError<Tag> & Extra {
  return Object.freeze({
    _tag: tag,
    message,
    ...(extra ?? ({} as Extra)),
  });
}

export type Ok<A> = { readonly _tag: "Ok"; readonly value: A };
export type Err<E> = { readonly _tag: "Err"; readonly error: E };
export type Result<A, E> = Ok<A> | Err<E>;

export const Effect = {
  succeed<A>(value: A): Result<A, never> {
    return { _tag: "Ok", value };
  },
  fail<E>(error: E): Result<never, E> {
    return { _tag: "Err", error };
  },
  isOk<A, E>(r: Result<A, E>): r is Ok<A> {
    return r._tag === "Ok";
  },
  isErr<A, E>(r: Result<A, E>): r is Err<E> {
    return r._tag === "Err";
  },
  map<A, B, E>(r: Result<A, E>, f: (a: A) => B): Result<B, E> {
    return r._tag === "Ok" ? { _tag: "Ok", value: f(r.value) } : r;
  },
  flatMap<A, B, E1, E2>(r: Result<A, E1>, f: (a: A) => Result<B, E2>): Result<B, E1 | E2> {
    return r._tag === "Ok" ? f(r.value) : r;
  },
  match<A, E, Out>(
    r: Result<A, E>,
    handlers: { readonly onOk: (a: A) => Out; readonly onErr: (e: E) => Out },
  ): Out {
    return r._tag === "Ok" ? handlers.onOk(r.value) : handlers.onErr(r.error);
  },
} as const;

// ============================================================================
// 2. Zod-style Strict Runtime Schema Validation
// ============================================================================

export interface SchemaIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
}

export type SafeParseResult<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly issues: readonly SchemaIssue[] };

export interface Schema<T> {
  readonly safeParse: (input: unknown, path?: readonly (string | number)[]) => SafeParseResult<T>;
  readonly parse: (input: unknown) => T;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

function makeSchema<T>(
  safeParse: (input: unknown, path?: readonly (string | number)[]) => SafeParseResult<T>,
): Schema<T> {
  return {
    safeParse,
    parse(input: unknown): T {
      const res = safeParse(input, []);
      if (!res.success) {
        const msg = res.issues.map((i) => `${i.path.join(".") || "$"}: ${i.message}`).join("; ");
        throw new Error(`SchemaValidationError: ${msg}`);
      }
      return res.data;
    },
  };
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

class StringSchema implements Schema<string> {
  private readonly minLen: number | undefined;
  private readonly maxLen: number | undefined;

  constructor(minLen?: number, maxLen?: number) {
    this.minLen = minLen;
    this.maxLen = maxLen;
  }

  min(n: number): StringSchema {
    return new StringSchema(n, this.maxLen);
  }

  max(n: number): StringSchema {
    return new StringSchema(this.minLen, n);
  }

  safeParse(input: unknown, path: readonly (string | number)[] = []): SafeParseResult<string> {
    if (typeof input !== "string") {
      return { success: false, issues: [{ path, message: "Expected string" }] };
    }
    if (this.minLen !== undefined && input.length < this.minLen) {
      return { success: false, issues: [{ path, message: `String length < ${this.minLen}` }] };
    }
    if (this.maxLen !== undefined && input.length > this.maxLen) {
      return { success: false, issues: [{ path, message: `String length > ${this.maxLen}` }] };
    }
    return { success: true, data: input };
  }

  parse(input: unknown): string {
    return makeSchema((v, p) => this.safeParse(v, p)).parse(input);
  }
}

class NumberSchema implements Schema<number> {
  private readonly requireInt: boolean;
  private readonly minVal: number | undefined;
  private readonly maxVal: number | undefined;

  constructor(requireInt = false, minVal?: number, maxVal?: number) {
    this.requireInt = requireInt;
    this.minVal = minVal;
    this.maxVal = maxVal;
  }

  /** Standard Zod `z.number().int()` semantics: checks `Number.isSafeInteger(input)` on JS `number`. */
  int(): NumberSchema {
    return new NumberSchema(true, this.minVal, this.maxVal);
  }

  min(n: number): NumberSchema {
    return new NumberSchema(this.requireInt, n, this.maxVal);
  }

  max(n: number): NumberSchema {
    return new NumberSchema(this.requireInt, this.minVal, n);
  }

  safeParse(input: unknown, path: readonly (string | number)[] = []): SafeParseResult<number> {
    if (typeof input !== "number" || !Number.isFinite(input)) {
      return { success: false, issues: [{ path, message: "Expected finite number" }] };
    }
    if (this.requireInt && !Number.isSafeInteger(input)) {
      return { success: false, issues: [{ path, message: "Expected safe integer" }] };
    }
    if (this.minVal !== undefined && input < this.minVal) {
      return { success: false, issues: [{ path, message: `Number < ${this.minVal}` }] };
    }
    if (this.maxVal !== undefined && input > this.maxVal) {
      return { success: false, issues: [{ path, message: `Number > ${this.maxVal}` }] };
    }
    return { success: true, data: input };
  }

  parse(input: unknown): number {
    return makeSchema((v, p) => this.safeParse(v, p)).parse(input);
  }
}

type ObjectShape = Record<string, Schema<unknown>>;
type InferShape<S extends ObjectShape> = { readonly [K in keyof S]: Infer<S[K]> };

class ObjectSchema<S extends ObjectShape> implements Schema<InferShape<S>> {
  private readonly shape: S;
  private readonly isStrict: boolean;

  constructor(shape: S, isStrict = false) {
    this.shape = shape;
    this.isStrict = isStrict;
  }

  strict(): ObjectSchema<S> {
    return new ObjectSchema(this.shape, true);
  }

  safeParse(input: unknown, path: readonly (string | number)[] = []): SafeParseResult<InferShape<S>> {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return { success: false, issues: [{ path, message: "Expected object" }] };
    }
    const obj = input as Record<string, unknown>;
    const issues: SchemaIssue[] = [];
    const allowedKeys = new Set(Object.keys(this.shape));

    for (const k of Object.keys(obj)) {
      if (FORBIDDEN_KEYS.has(k)) {
        issues.push({ path: [...path, k], message: `Forbidden prototype key '${k}'` });
      } else if (this.isStrict && !allowedKeys.has(k)) {
        issues.push({ path: [...path, k], message: `Unrecognized key '${k}'` });
      }
    }

    const out: Record<string, unknown> = {};
    for (const key of Object.keys(this.shape)) {
      const fieldSchema = this.shape[key];
      if (!fieldSchema) continue;
      const res = fieldSchema.safeParse(obj[key], [...path, key]);
      if (!res.success) {
        issues.push(...res.issues);
      } else {
        out[key] = res.data;
      }
    }

    if (issues.length > 0) {
      return { success: false, issues };
    }
    return { success: true, data: Object.freeze(out) as InferShape<S> };
  }

  parse(input: unknown): InferShape<S> {
    return makeSchema((v, p) => this.safeParse(v, p)).parse(input);
  }
}

export const z = {
  string(): StringSchema {
    return new StringSchema();
  },
  number(): NumberSchema {
    return new NumberSchema();
  },
  boolean(): Schema<boolean> {
    return makeSchema((input, path = []) =>
      typeof input === "boolean"
        ? { success: true, data: input }
        : { success: false, issues: [{ path, message: "Expected boolean" }] },
    );
  },
  literal<T extends string | number | boolean>(val: T): Schema<T> {
    return makeSchema((input, path = []) =>
      input === val
        ? { success: true, data: val }
        : { success: false, issues: [{ path, message: `Expected literal ${JSON.stringify(val)}` }] },
    );
  },
  object<S extends ObjectShape>(shape: S): ObjectSchema<S> {
    return new ObjectSchema(shape, false);
  },
  array<T>(elem: Schema<T>): Schema<readonly T[]> {
    return makeSchema((input, path = []) => {
      if (!Array.isArray(input)) {
        return { success: false, issues: [{ path, message: "Expected array" }] };
      }
      const out: T[] = [];
      const issues: SchemaIssue[] = [];
      for (let i = 0; i < input.length; i++) {
        const r = elem.safeParse(input[i], [...path, i]);
        if (!r.success) issues.push(...r.issues);
        else out.push(r.data);
      }
      if (issues.length > 0) return { success: false, issues };
      return { success: true, data: Object.freeze(out) };
    });
  },
  enum<const T extends readonly [string, ...string[]]>(values: T): Schema<T[number]> {
    const allowed = new Set<string>(values);
    return makeSchema((input, path = []) =>
      typeof input === "string" && allowed.has(input)
        ? { success: true, data: input as T[number] }
        : { success: false, issues: [{ path, message: `Expected one of ${values.join(", ")}` }] },
    );
  },
} as const;

// ============================================================================
// 3. Minimal Unit Test Assertion Helper for Arm B Tasks
// ============================================================================

export interface UnitSuiteResult {
  readonly suite: string;
  readonly ok: boolean;
  readonly passed: number;
  readonly failed: number;
  readonly failures: readonly string[];
}

export function assertEq<T>(actual: T, expected: T, label: string): void {
  if (!Object.is(actual, expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function assertTrue(cond: boolean, label: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${label}`);
  }
}

export function runUnitSuite(
  suite: string,
  cases: ReadonlyArray<{ readonly name: string; readonly run: () => void }>,
): UnitSuiteResult {
  let passed = 0;
  let failed = 0;
  const failures: string[] = [];
  for (const tc of cases) {
    try {
      tc.run();
      passed++;
    } catch (e) {
      failed++;
      failures.push(`${tc.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return {
    suite,
    ok: failed === 0,
    passed,
    failed,
    failures,
  };
}
