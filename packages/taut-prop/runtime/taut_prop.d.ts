export interface PropRng {
  nextU32(): number;
  nextInt(min: number, max: number): number;
  nextFloat(): number;
  nextBool(pTrue?: number): boolean;
  pick<T>(arr: readonly T[]): T;
}

export interface Arbitrary<T = unknown> {
  kind: string;
  boundaries(): T[];
  generate(rng: PropRng, depth?: number): T;
  shrink(value: T): T[];
  validate(value: unknown): boolean;
  decodeCandidate?(raw: unknown): { ok: boolean; value: T };
}

export interface CompiledTautSchema<T = unknown> {
  readonly _tautSchema: string;
  readonly _mode?: string;
  _decode(raw: unknown, budget?: unknown, path?: unknown): { ok: true; value: T } | { ok: false; errors: unknown[] };
  _encode?(val: T, path?: unknown): { ok: true; value: unknown } | { ok: false; error?: unknown; errors?: unknown[] };
  readonly _propSpec?: SchemaDescriptor;
}

export type SchemaDescriptor =
  | { kind: "int"; min?: number; max?: number }
  | { kind: "int32"; min?: number; max?: number }
  | { kind: "decimal53"; scale?: number; min?: number; max?: number; minScaled?: number; maxScaled?: number; format?: "string" | "scaledInt" }
  | { kind: "bool" }
  | { kind: "float64"; min?: number; max?: number }
  | { kind: "text"; minLen?: number; maxLen?: number; alphabet?: string }
  | { kind: "array"; elem: SchemaDescriptor; minLen?: number; maxLen?: number }
  | { kind: "option"; inner: SchemaDescriptor; repr?: "wire" | "taut" | "tagged" }
  | { kind: "struct"; name?: string; fields: Record<string, SchemaDescriptor>; invariant?: (v: Record<string, unknown>) => boolean; schema?: CompiledTautSchema }
  | {
      kind: "adt";
      name?: string;
      repr?: "wire" | "taut";
      maxDepth?: number;
      variants: Array<{
        tag: string;
        kind?: "unit";
        recursive?: boolean;
        value?: SchemaDescriptor | (() => Arbitrary);
        tuple?: Array<SchemaDescriptor | (() => Arbitrary)>;
        fields?: Record<string, SchemaDescriptor | (() => Arbitrary)>;
      }>;
    };

export interface ExtractedWitness {
  value: unknown;
  source: string;
}

export interface ForAllOptions {
  seed?: number;
  numTrials?: number;
  maxShrinks?: number;
  includeBoundaries?: boolean;
  witnesses?: unknown[];
  z3Json?: string | Record<string, unknown> | null;
  fnName?: string;
  spec?: SchemaDescriptor;
}

export interface ForAllResult<T = unknown> {
  ok: boolean;
  seed: number;
  trialsRun: number;
  witnessTrialsRun: number;
  boundaryTrialsRun: number;
  randomTrialsRun: number;
  failure: {
    phase: "z3_witness" | "boundary" | "random";
    trialIndex: number;
    witnessSource?: string;
    original: T;
    shrunk: T;
    shrinkSteps: number;
    error: string;
  } | null;
}

export declare function createRng(seed?: number): PropRng;
export declare function arbInt(opts?: { min?: number; max?: number }): Arbitrary<number>;
export declare function arbInt32(opts?: { min?: number; max?: number }): Arbitrary<number>;
export declare function arbDecimal53(opts?: {
  scale?: number;
  min?: number;
  max?: number;
  minScaled?: number;
  maxScaled?: number;
  format?: "string" | "scaledInt";
}): Arbitrary<string | number>;
export declare function arbBool(): Arbitrary<boolean>;
export declare function arbFloat64(opts?: { min?: number; max?: number }): Arbitrary<number>;
export declare function arbText(opts?: { minLen?: number; maxLen?: number; alphabet?: string }): Arbitrary<string>;
export declare function arbArray<T>(elemArb: Arbitrary<T>, opts?: { minLen?: number; maxLen?: number }): Arbitrary<T[]>;
export declare function arbOption<T>(innerArb: Arbitrary<T>, opts?: { repr?: "wire" | "taut" | "tagged" }): Arbitrary<unknown>;
export declare function arbStruct(
  fields: Record<string, Arbitrary>,
  opts?: { name?: string; invariant?: (v: Record<string, unknown>) => boolean; schema?: CompiledTautSchema; maxAttempts?: number },
): Arbitrary<Record<string, unknown>>;
export declare function arbAdt(
  variants: Array<{
    tag: string;
    kind?: "unit";
    recursive?: boolean;
    value?: Arbitrary | (() => Arbitrary);
    tuple?: Array<Arbitrary | (() => Arbitrary)>;
    fields?: Record<string, Arbitrary | (() => Arbitrary)>;
  }>,
  opts?: { name?: string; repr?: "wire" | "taut"; maxDepth?: number },
): Arbitrary<Record<string, unknown>>;
export declare function attachPropSpec<T = unknown>(
  compiledSchema: CompiledTautSchema<T>,
  spec: SchemaDescriptor,
): CompiledTautSchema<T>;
export declare function arbitraryFromSchema<T = unknown>(
  desc: Arbitrary<T> | SchemaDescriptor | CompiledTautSchema<T>,
  opts?: { spec?: SchemaDescriptor },
): Arbitrary<T>;
export declare function extractZ3Witnesses(
  input: string | Record<string, unknown> | unknown[],
  opts?: { fnName?: string },
): ExtractedWitness[];
export declare function forAll<T = unknown>(
  arbOrSchema: Arbitrary<T> | SchemaDescriptor | CompiledTautSchema<T>,
  predicate: (value: T) => boolean | void,
  opts?: ForAllOptions,
): ForAllResult<T>;
export declare function assertProperty<T = unknown>(
  arbOrSchema: Arbitrary<T> | SchemaDescriptor | CompiledTautSchema<T>,
  predicate: (value: T) => boolean | void,
  opts?: ForAllOptions,
): ForAllResult<T>;
