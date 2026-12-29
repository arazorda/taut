// Strict TypeScript declarations for `_taut_runtime.mjs` (Core Taut JS Runtime Primitives).

export declare class _TautTrap extends Error {
  readonly code: string;
  constructor(code: string, msg?: string);
}

export declare function _trapIntOverflow(msg?: string): never;
export declare function _trapInt32Overflow(msg?: string): never;
export declare function _trapDecimalOverflow(msg?: string): never;
export declare function _trapOverflow(msg?: string): never;
export declare function _trapDivByZero(msg?: string): never;
export declare function _trapBound(msg?: string): never;
export declare function _trapDomInt(v: number | bigint, msg?: string): never;
export declare function _trapDomInt32(v: number | bigint, msg?: string): never;
export declare function _trapDomDec(v: number | bigint, msg?: string): never;
export declare function _trapArrayMaxLen(msg?: string): never;
export declare function _trapBuilderFinished(msg?: string): never;
export declare function _trapInvariant(msg?: string): never;
export declare function _trapPrecondition(msg?: string): never;
export declare function _trapPostcondition(msg?: string): never;
export declare function _trapLoopInvariant(msg?: string): never;
export declare function _trapIndex(msg?: string): never;
export declare function _trapUnreachable(): never;

export declare class _Fail<E = unknown> {
  readonly _tautFail: true;
  readonly _fail: true;
  readonly error: E;
  constructor(error: E);
}

export declare class _Ok<T = unknown> {
  readonly ok: true;
  readonly value: T;
  constructor(value: T);
}

export declare class _Err<E = unknown> {
  readonly ok: false;
  readonly error: E;
  constructor(error: E);
}

// Checked Int53 / Int32 / WrapInt32 / BigInt arithmetic
export declare function _i53Add(a: number, b: number): number;
export declare function _i53Sub(a: number, b: number): number;
export declare function _i53Mul(a: number, b: number): number;
export declare function _i53Neg(a: number): number;
export declare function _i53Div(a: number, b: number): number;
export declare function _i53Rem(a: number, b: number): number;
export declare function _i53DivEuclid(a: number, b: number): number;
export declare function _i53RemEuclid(a: number, b: number): number;

export declare function _i32Add(a: number, b: number): number;
export declare function _i32Sub(a: number, b: number): number;
export declare function _i32Mul(a: number, b: number): number;
export declare function _i32Neg(a: number): number;
export declare function _i32Div(a: number, b: number): number;
export declare function _i32Rem(a: number, b: number): number;
export declare function _i32DivEuclid(a: number, b: number): number;
export declare function _i32RemEuclid(a: number, b: number): number;

export declare function _w32Add(a: number, b: number): number;
export declare function _w32Sub(a: number, b: number): number;
export declare function _w32Mul(a: number, b: number): number;
export declare function _w32Neg(a: number): number;
export declare function _w32Div(a: number, b: number): number;
export declare function _w32Rem(a: number, b: number): number;
export declare function _w32Not(a: number): number;
export declare function _w32And(a: number, b: number): number;
export declare function _w32Or(a: number, b: number): number;
export declare function _w32Xor(a: number, b: number): number;
export declare function _w32Shl(a: number, b: number): number;
export declare function _w32Shr(a: number, b: number): number;
export declare function _w32Ushr(a: number, b: number): number;

export declare function _bigDiv(a: bigint, b: bigint): bigint;
export declare function _bigRem(a: bigint, b: bigint): bigint;
export declare function _bigDivEuclid(a: bigint, b: bigint): bigint;
export declare function _bigRemEuclid(a: bigint, b: bigint): bigint;

export declare function _finiteFloat(x: number, op?: string): number;
export declare function _float64TotalCmp(a: number, b: number): -1 | 0 | 1;

// Decimals (Decimal53 & DecimalBig)
export declare const _POW10: readonly number[];
export declare function _pow10Big(n: number): bigint;
export declare function _roundSafeDiv(num: number, den: number, mode: string | number): number;
export declare function _roundBigDiv(num: bigint, den: bigint, mode: string | number): bigint;

export declare function _d53Add(a: number, b: number): number;
export declare function _d53Sub(a: number, b: number): number;
export declare function _d53Neg(a: number): number;
export declare function _d53MulInt(a: number, n: number): number;
export declare function _d53FromInt(n: number, scale: number): number;
export declare function _d53FromBig(n: bigint, scale: number): number;
export declare function _d53Mul(a: number, sA: number, b: number, sB: number, sOut: number, mode: string | number): number;
export declare function _d53MulHalfEven(a: number, sA: number, b: number, sB: number, sOut: number): number;
export declare function _d53Div(a: number, sA: number, b: number, sB: number, sOut: number, mode: string | number): number;
export declare function _d53Rescale(a: number, sA: number, sOut: number, mode: string | number): number;
export declare function _d53Fmt(a: number, scale: number): string;

export declare function _dBigAdd(a: bigint, b: bigint): bigint;
export declare function _dBigSub(a: bigint, b: bigint): bigint;
export declare function _dBigNeg(a: bigint): bigint;
export declare function _dBigMulInt(a: bigint, n: bigint | number): bigint;
export declare function _dBigFromInt(n: bigint | number, scale: number): bigint;
export declare function _dBigMul(a: bigint, sA: number, b: bigint, sB: number, sOut: number, mode: string | number): bigint;
export declare function _dBigDiv(a: bigint, sA: number, b: bigint, sB: number, sOut: number, mode: string | number): bigint;
export declare function _dBigRescale(a: bigint, sA: number, sOut: number, mode: string | number): bigint;
export declare function _dBigFmt(a: bigint, scale: number): string;

// Text & Equality
export declare function _textIsEmpty(s: string): boolean;
export declare function _textUtf16Len(s: string): number;
export declare function _textUtf8ByteLen(s: string): number;
export declare function _textScalarCount(s: string): number;
export declare function _textConcat(a: string, b: string): string;
export declare function _textCompareScalar(a: string, b: string): -1 | 0 | 1;
export declare function _textCompareUtf16(a: string, b: string): -1 | 0 | 1;
export declare function _tautEq(a: unknown, b: unknown): boolean;

// Arrays & ArrayBuilder
export declare function _arrLen<T>(xs: readonly T[]): number;
export declare function _arrIsEmpty<T>(xs: readonly T[]): boolean;
export declare function _arrGet<T>(xs: readonly T[], i: number): T;
export declare function _arrSet<T>(xs: readonly T[], i: number, v: T): T[];
export declare function _arrPush<T>(xs: readonly T[], v: T): T[];
export declare function _arrConcat<T>(xs: readonly T[], ys: readonly T[]): T[];
export declare function _arrSlice<T>(xs: readonly T[], start: number, end: number): T[];
export declare function _arrContains<T>(xs: readonly T[], target: T): boolean;
export declare function _arrMap<A, B>(xs: readonly A[], f: (x: A) => B): B[];
export declare function _arrTryMap<A, B>(xs: readonly A[], f: (x: A) => B | _Fail): B[] | _Fail;
export declare function _arrFilter<A>(xs: readonly A[], pred: (x: A) => boolean): A[];
export declare function _arrFold<A, B>(xs: readonly A[], init: B, step: (acc: B, x: A) => B): B;
export declare function _arrAll<A>(xs: readonly A[], pred: (x: A) => boolean): boolean;
export declare function _arrAny<A>(xs: readonly A[], pred: (x: A) => boolean): boolean;
export declare function _arrCountBy<A>(xs: readonly A[], pred: (x: A) => boolean): number;
export declare function _arrSumBy<A>(xs: readonly A[], f: (x: A) => number): number;
export declare function _arrPrefixSumBy<A>(xs: readonly A[], k: number, f: (x: A) => number): number;

export declare class _ArrayBuilder<T = unknown> {
  push(v: T): void;
  len(): number;
  finish(): T[];
}

export declare function _arrayBuild<T>(f: (b: _ArrayBuilder<T>) => void): T[];

// Contract-Mode Exact-BigInt Helpers
export declare const _WD: unique symbol;
export declare const _WD_OOB: unique symbol;
export declare function _cAdd(a: bigint, b: bigint): bigint;
export declare function _cSub(a: bigint, b: bigint): bigint;
export declare function _cMul(a: bigint, b: bigint): bigint;
export declare function _cNeg(a: bigint): bigint;
export declare function _cDiv(a: bigint, b: bigint): bigint;
export declare function _cRem(a: bigint, b: bigint): bigint;
export declare function _cIntDiv(a: bigint, b: bigint): bigint;
export declare function _cIntRem(a: bigint, b: bigint): bigint;
export declare function _cIntDivEuclid(a: bigint, b: bigint): bigint;
export declare function _cIntRemEuclid(a: bigint, b: bigint): bigint;
export declare function _cW32Add(a: bigint | number, b: bigint | number): bigint;
export declare function _cW32Sub(a: bigint | number, b: bigint | number): bigint;
export declare function _cW32Mul(a: bigint | number, b: bigint | number): bigint;
export declare function _cW32Neg(a: bigint | number): bigint;
export declare function _cW32Div(a: bigint | number, b: bigint | number): bigint;
export declare function _cW32Rem(a: bigint | number, b: bigint | number): bigint;
export declare function _cW32BigDiv(a: bigint, b: bigint): bigint;
export declare function _cW32BigRem(a: bigint, b: bigint): bigint;
export declare function _cBigDiv(a: bigint, b: bigint): bigint;
export declare function _cBigRem(a: bigint, b: bigint): bigint;
export declare function _cBigDivEuclid(a: bigint, b: bigint): bigint;
export declare function _cBigRemEuclid(a: bigint, b: bigint): bigint;
export declare function _cDecMul(a: bigint, sA: number, b: bigint, sB: number, sOut: number, mode: string | number): bigint;
export declare function _cDecDiv(a: bigint, sA: number, b: bigint, sB: number, sOut: number, mode: string | number): bigint;
export declare function _cDecMulInt(a: bigint | number, n: bigint | number): bigint;
export declare function _cDecRescale(a: bigint, sA: number, sOut: number, mode: string | number): bigint;
export declare function _cSumBy<A>(arr: readonly A[], fn: (x: A) => bigint): bigint;
export declare function _cPrefixSumBy<A>(arr: readonly A[], k: bigint | number, fn: (x: A) => bigint): bigint;
export declare function _cArrGet<T>(arr: readonly T[], i: bigint | number): T;
export declare function _cArrSet<T>(arr: readonly T[], i: bigint | number, v: T): T[];
export declare function _cArrSlice<T>(arr: readonly T[], s: bigint | number, e: bigint | number): T[];
export declare class _COpMis {
  readonly num: unknown;
  readonly v: unknown;
  constructor(num: unknown, v: unknown);
}
export declare function _cArrContainsOp(arr: readonly unknown[], item: unknown): boolean;
export declare function _cEqOp(a: unknown, b: unknown): boolean;
export declare function _cArrContains(arr: readonly unknown[], item: unknown): boolean;
export declare function _cEq(a: unknown, b: unknown): boolean;

// Boundary Validation & JSON / Formatting Helpers
export declare class _Budget {
  nodes: number;
  bytes: number;
  constructor();
}

export declare class _ErrObj {
  readonly kind: string;
  readonly message: string;
  readonly details: unknown;
  constructor(kind: string, message: string, details: unknown);
}

export declare class _EmptyDet {}
export declare const _EMPTY_DETAILS: Readonly<_EmptyDet>;

export declare class _TagObj {
  readonly tag: string;
  constructor(tag: string);
}

export declare class _TagValObj<T = unknown> {
  readonly tag: string;
  readonly value: T;
  constructor(tag: string, value: T);
}

export declare class _TagValsObj<T = unknown> {
  readonly tag: string;
  readonly values: readonly T[];
  constructor(tag: string, values: readonly T[]);
}

export declare class _BndFail {
  readonly kind: string;
  readonly message: string;
  readonly expected?: string;
  readonly redacted?: boolean;
  readonly suggestions?: readonly string[];
  constructor(kind: string, message: string, expected?: string, redacted?: boolean, suggestions?: readonly string[]);
  field(name: string): this;
  idx(i: number): this;
  root(name: string): this;
}

export declare class _BndDet {
  readonly path: string;
  readonly expected?: string;
  readonly redacted?: boolean;
  constructor(path: string, expected?: string, redacted?: boolean);
}

export declare function _bfType(exp: string, sec?: boolean): _BndFail;
export declare function _bfMiss(f: string, exp: string, sec?: boolean): _BndFail;
export declare function _bfProto(exp: string, sec?: boolean): _BndFail;
export declare function _bfNum(exp: string, sec?: boolean): _BndFail;
export declare function _bfRange(exp: string, sec?: boolean): _BndFail;
export declare function _bfDec(exp: string, sec: boolean, msg: string): _BndFail;
export declare function _bfInv(exp: string, sec?: boolean): _BndFail;
export declare function _bfCap(kind: string, msg: string, exp: string, sec?: boolean): _BndFail;
export declare function _bfSparse(i: number, exp: string, sec?: boolean): _BndFail;
export declare function _bfEnum(exp: string, sec: boolean, opts?: readonly string[]): _BndFail;
export declare function _bfPre(fn: string, idx: number, sec?: boolean): _BndFail;
export declare function _toBndErr(f: _BndFail): _Err<unknown>;

export declare function _inInt32(raw: unknown, min: number, max: number, label: string, secret?: boolean): number | _BndFail;
export declare function _inInt(raw: unknown, min: number, max: number, label: string, secret?: boolean): number | _BndFail;
export declare function _inBigInt(raw: unknown, min: bigint | null, max: bigint | null, label: string, b?: _Budget | null, secret?: boolean): bigint | _BndFail;
export declare function _inFloat(raw: unknown, finiteOnly?: boolean, secret?: boolean): number | _BndFail;
export declare function _inBool(raw: unknown, secret?: boolean): boolean | _BndFail;
export declare function _inText(raw: unknown, b?: _Budget | null, secret?: boolean): string | _BndFail;
export declare function _inDec53(raw: unknown, scale: number, min: number | null, max: number | null, label: string, b?: _Budget | null, secret?: boolean): number | _BndFail;
export declare function _inDecBig(raw: unknown, scale: number, min: bigint | null, max: bigint | null, label: string, b?: _Budget | null, secret?: boolean): bigint | _BndFail;
export declare function _fmtDec53(c: number, scale: number): string;
export declare function _fmtDecBig(c: bigint, scale: number): string;
export declare function _dbgStr(s: string): string;
export declare function _dbgF64(x: number): string;
export declare function _dbgAny(v: unknown): string;
export declare function _inSchema(raw: unknown, expTag: string, expScale?: number, secret?: boolean): unknown;
export declare function _outSchema<T>(v: T): T;

export declare class _JNum {
  readonly raw: string;
  constructor(raw: string);
}

export declare function _jsonDecodeFail(kind: string, message: string, path: readonly string[]): _Fail<unknown>;
export declare function _jsonParseBounded(raw: string): unknown;
