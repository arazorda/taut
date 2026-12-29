# Taut Runtime Units & Exports Grep Index (auto-generated from std/manifest.json + std/runtime/*.d.ts)
# Format: [<class:host|compiler|sim>] <unit_id> (<specifier>) :: <export_signature>

[compiler] async (_taut_async.mjs) :: FiberContext
[compiler] async (_taut_async.mjs) :: TautDefect
[compiler] async (_taut_async.mjs) :: TautInterruptError
[compiler] async (_taut_async.mjs) :: TautTimeoutError
[compiler] async (_taut_async.mjs) :: TautTransientFail
[compiler] async (_taut_async.mjs) :: function _ctxExtend<C extends object, P extends object>(ctx: C, patch: P): C & P
[compiler] async (_taut_async.mjs) :: function _tautBox<T>(val: T): TautBox<T>
[compiler] async (_taut_async.mjs) :: function _tautUnbox<T>(val: T | TautBox<T>): T
[compiler] async (_taut_async.mjs) :: function runAsync<T>(body: (ctx: FiberContext) => T | Promise<T>, opts?: RunAsyncOptions): Promise<T>
[compiler] batch (_taut_batch.mjs) :: function closed(id: number): boolean
[compiler] batch (_taut_batch.mjs) :: function cls(id: number): void
[compiler] batch (_taut_batch.mjs) :: function mk<K, V, E>(scope: unknown, maxBatchSize: number, flushDelayMs: number, resolveBatch: (ctx: unknown, keys: readonly K[]) => Promise<readonly unknown[]>): number
[compiler] batch (_taut_batch.mjs) :: function req<K, V, E>(signal: AbortSignal | undefined, id: number, key: K): Promise<RawBatchResult<V, E>>
[compiler] batch (_taut_batch.mjs) :: function rtStats(): readonly [number, number, number, number]
[compiler] batch (_taut_batch.mjs) :: function stats(id: number): readonly number[]
[compiler] bytes (_taut_bytes.mjs) :: const EMPTY_BYTES: TautBytes
[compiler] bytes (_taut_bytes.mjs) :: TautBytes
[compiler] bytes (_taut_bytes.mjs) :: function byte_slice(b: BytesInput, start: number, end: number): TautBytes
[compiler] bytes (_taut_bytes.mjs) :: function concat(a: BytesInput, b: BytesInput): TautBytes
[compiler] bytes (_taut_bytes.mjs) :: function empty(): TautBytes
[compiler] bytes (_taut_bytes.mjs) :: function equal_constant_time(a: BytesInput, b: BytesInput): boolean
[compiler] bytes (_taut_bytes.mjs) :: function from_array(data: readonly number[]): TautBytes
[compiler] bytes (_taut_bytes.mjs) :: function from_base64url_raw(raw: string): RawBytesResult
[compiler] bytes (_taut_bytes.mjs) :: function from_hex_raw(raw: string): RawBytesResult
[compiler] bytes (_taut_bytes.mjs) :: function from_transferred(input: BytesInput | ArrayBuffer | ArrayBufferView): TautBytes
[compiler] bytes (_taut_bytes.mjs) :: function from_u8_copy(u8: Uint8Array): TautBytes
[compiler] bytes (_taut_bytes.mjs) :: function from_utf8(s: string): TautBytes
[compiler] bytes (_taut_bytes.mjs) :: function get(b: BytesInput, idx: number): number
[compiler] bytes (_taut_bytes.mjs) :: function is_empty(b: BytesInput): boolean
[compiler] bytes (_taut_bytes.mjs) :: function len(b: BytesInput): number
[compiler] bytes (_taut_bytes.mjs) :: function slice(b: BytesInput, start: number, end: number): TautBytes
[compiler] bytes (_taut_bytes.mjs) :: function to_array(b: BytesInput): number[]
[compiler] bytes (_taut_bytes.mjs) :: function to_base64url(b: BytesInput): string
[compiler] bytes (_taut_bytes.mjs) :: function to_hex(b: BytesInput): string
[compiler] bytes (_taut_bytes.mjs) :: function to_u8_copy(b: BytesInput): Uint8Array
[compiler] bytes (_taut_bytes.mjs) :: function to_utf8_raw(b: BytesInput): RawTextResult
[compiler] cache (_taut_cache.mjs) :: function c_caps(id: number, capCtx: CacheScopeLike | undefined): void
[compiler] cache (_taut_cache.mjs) :: function c_get<K, V, E>(ctx: CacheScopeLike, id: number, key: K): Promise<CacheGetRawResult<V, E>>
[compiler] cache (_taut_cache.mjs) :: function c_inv<K>(id: number, key: K): boolean
[compiler] cache (_taut_cache.mjs) :: function c_inv_all(id: number): void
[compiler] cache (_taut_cache.mjs) :: function c_mk<K, V, E>(sc: CacheScopeLike, maxEntries: number, ttlMs: number, negativeTtlMs: number, maxInflight: number, sync: true, keyOf: ((key: K) => string) | undefined, loader: (key: K) => CacheOutcome<V, E>): readonly [number, string]
[compiler] cache (_taut_cache.mjs) :: function c_peek<K, V>(id: number, key: K): readonly [true, V] | readonly [false]
[compiler] cache (_taut_cache.mjs) :: function c_set<K, V>(id: number, key: K, val: V): void
[compiler] cache (_taut_cache.mjs) :: function c_stats(id: number): CacheStatsTuple
[compiler] cache (_taut_cache.mjs) :: function getCacheRuntimeStats(): CacheRuntimeStats
[compiler] coord (_taut_coord.mjs) :: function fm_op<K>(ctx: CoordScopeLike, id: number, key: K, body: ((ctx: CoordScopeLike) => unknown) | undefined, op: 0 | 1 | 2): Promise<number>
[compiler] coord (_taut_coord.mjs) :: function g_set<T>(id: number, open: boolean, val: T, once: boolean): boolean
[compiler] coord (_taut_coord.mjs) :: function g_wait<T>(sig: AbortSignal | undefined, id: number): Promise<T>
[compiler] coord (_taut_coord.mjs) :: function getCoordRuntimeStats(): CoordRuntimeStats
[compiler] coord (_taut_coord.mjs) :: function h_get<T>(id: number, kind: "d" | "l"): readonly [0 | 1 | 2, T]
[compiler] coord (_taut_coord.mjs) :: function h_mk(sc: CoordScopeLike, kind: "d" | "l" | "s" | "u" | "f", arg: number): readonly [number, string]
[compiler] coord (_taut_coord.mjs) :: function race_run<A>(ctx: CoordScopeLike, pinId: number, tasks: ReadonlyArray<(ctx: CoordScopeLike) => unknown>, firstOk: true): Promise<readonly [boolean, A]>
[compiler] coord (_taut_coord.mjs) :: function sem_run<T>(ctx: CoordScopeLike, id: number, count: number, tryOnly: true, body: (ctx: CoordScopeLike) => T | Promise<T>): Promise<readonly [boolean, T]>
[compiler] coord (_taut_coord.mjs) :: function sup_run(ctx: CoordScopeLike, id: number, maxR: number, winMs: number, baseMs: number, maxMs: number, body: (ctx: CoordScopeLike, attempt: number) => unknown): Promise<number>
[compiler] core (_runtime.mjs) :: _ArrayBuilder
[compiler] core (_runtime.mjs) :: _BndDet
[compiler] core (_runtime.mjs) :: _BndFail
[compiler] core (_runtime.mjs) :: _Budget
[compiler] core (_runtime.mjs) :: _COpMis
[compiler] core (_runtime.mjs) :: const _EMPTY_DETAILS: Readonly<_EmptyDet>
[compiler] core (_runtime.mjs) :: _EmptyDet
[compiler] core (_runtime.mjs) :: _Err
[compiler] core (_runtime.mjs) :: _ErrObj
[compiler] core (_runtime.mjs) :: _Fail
[compiler] core (_runtime.mjs) :: _JNum
[compiler] core (_runtime.mjs) :: _Ok
[compiler] core (_runtime.mjs) :: const _POW10: readonly number[]
[compiler] core (_runtime.mjs) :: _TagObj
[compiler] core (_runtime.mjs) :: _TagValObj
[compiler] core (_runtime.mjs) :: _TagValsObj
[compiler] core (_runtime.mjs) :: _TautTrap
[compiler] core (_runtime.mjs) :: const _WD: unique symbol
[compiler] core (_runtime.mjs) :: const _WD_OOB: unique symbol
[compiler] core (_runtime.mjs) :: function _arrAll<A>(xs: readonly A[], pred: (x: A) => boolean): boolean
[compiler] core (_runtime.mjs) :: function _arrAny<A>(xs: readonly A[], pred: (x: A) => boolean): boolean
[compiler] core (_runtime.mjs) :: function _arrConcat<T>(xs: readonly T[], ys: readonly T[]): T[]
[compiler] core (_runtime.mjs) :: function _arrContains<T>(xs: readonly T[], target: T): boolean
[compiler] core (_runtime.mjs) :: function _arrCountBy<A>(xs: readonly A[], pred: (x: A) => boolean): number
[compiler] core (_runtime.mjs) :: function _arrFilter<A>(xs: readonly A[], pred: (x: A) => boolean): A[]
[compiler] core (_runtime.mjs) :: function _arrFold<A, B>(xs: readonly A[], init: B, step: (acc: B, x: A) => B): B
[compiler] core (_runtime.mjs) :: function _arrGet<T>(xs: readonly T[], i: number): T
[compiler] core (_runtime.mjs) :: function _arrIsEmpty<T>(xs: readonly T[]): boolean
[compiler] core (_runtime.mjs) :: function _arrLen<T>(xs: readonly T[]): number
[compiler] core (_runtime.mjs) :: function _arrMap<A, B>(xs: readonly A[], f: (x: A) => B): B[]
[compiler] core (_runtime.mjs) :: function _arrPrefixSumBy<A>(xs: readonly A[], k: number, f: (x: A) => number): number
[compiler] core (_runtime.mjs) :: function _arrPush<T>(xs: readonly T[], v: T): T[]
[compiler] core (_runtime.mjs) :: function _arrSet<T>(xs: readonly T[], i: number, v: T): T[]
[compiler] core (_runtime.mjs) :: function _arrSlice<T>(xs: readonly T[], start: number, end: number): T[]
[compiler] core (_runtime.mjs) :: function _arrSumBy<A>(xs: readonly A[], f: (x: A) => number): number
[compiler] core (_runtime.mjs) :: function _arrTryMap<A, B>(xs: readonly A[], f: (x: A) => B | _Fail): B[] | _Fail
[compiler] core (_runtime.mjs) :: function _arrayBuild<T>(f: (b: _ArrayBuilder<T>) => void): T[]
[compiler] core (_runtime.mjs) :: function _bfCap(kind: string, msg: string, exp: string, sec?: boolean): _BndFail
[compiler] core (_runtime.mjs) :: function _bfDec(exp: string, sec: boolean, msg: string): _BndFail
[compiler] core (_runtime.mjs) :: function _bfEnum(exp: string, sec: boolean, opts?: readonly string[]): _BndFail
[compiler] core (_runtime.mjs) :: function _bfInv(exp: string, sec?: boolean): _BndFail
[compiler] core (_runtime.mjs) :: function _bfMiss(f: string, exp: string, sec?: boolean): _BndFail
[compiler] core (_runtime.mjs) :: function _bfNum(exp: string, sec?: boolean): _BndFail
[compiler] core (_runtime.mjs) :: function _bfPre(fn: string, idx: number, sec?: boolean): _BndFail
[compiler] core (_runtime.mjs) :: function _bfProto(exp: string, sec?: boolean): _BndFail
[compiler] core (_runtime.mjs) :: function _bfRange(exp: string, sec?: boolean): _BndFail
[compiler] core (_runtime.mjs) :: function _bfSparse(i: number, exp: string, sec?: boolean): _BndFail
[compiler] core (_runtime.mjs) :: function _bfType(exp: string, sec?: boolean): _BndFail
[compiler] core (_runtime.mjs) :: function _bigDiv(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _bigDivEuclid(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _bigRem(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _bigRemEuclid(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cAdd(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cArrContains(arr: readonly unknown[], item: unknown): boolean
[compiler] core (_runtime.mjs) :: function _cArrContainsOp(arr: readonly unknown[], item: unknown): boolean
[compiler] core (_runtime.mjs) :: function _cArrGet<T>(arr: readonly T[], i: bigint | number): T
[compiler] core (_runtime.mjs) :: function _cArrSet<T>(arr: readonly T[], i: bigint | number, v: T): T[]
[compiler] core (_runtime.mjs) :: function _cArrSlice<T>(arr: readonly T[], s: bigint | number, e: bigint | number): T[]
[compiler] core (_runtime.mjs) :: function _cBigDiv(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cBigDivEuclid(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cBigRem(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cBigRemEuclid(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cDecDiv(a: bigint, sA: number, b: bigint, sB: number, sOut: number, mode: string | number): bigint
[compiler] core (_runtime.mjs) :: function _cDecMul(a: bigint, sA: number, b: bigint, sB: number, sOut: number, mode: string | number): bigint
[compiler] core (_runtime.mjs) :: function _cDecMulInt(a: bigint | number, n: bigint | number): bigint
[compiler] core (_runtime.mjs) :: function _cDecRescale(a: bigint, sA: number, sOut: number, mode: string | number): bigint
[compiler] core (_runtime.mjs) :: function _cDiv(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cEq(a: unknown, b: unknown): boolean
[compiler] core (_runtime.mjs) :: function _cEqOp(a: unknown, b: unknown): boolean
[compiler] core (_runtime.mjs) :: function _cIntDiv(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cIntDivEuclid(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cIntRem(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cIntRemEuclid(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cMul(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cNeg(a: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cPrefixSumBy<A>(arr: readonly A[], k: bigint | number, fn: (x: A) => bigint): bigint
[compiler] core (_runtime.mjs) :: function _cRem(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cSub(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cSumBy<A>(arr: readonly A[], fn: (x: A) => bigint): bigint
[compiler] core (_runtime.mjs) :: function _cW32Add(a: bigint | number, b: bigint | number): bigint
[compiler] core (_runtime.mjs) :: function _cW32BigDiv(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cW32BigRem(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _cW32Div(a: bigint | number, b: bigint | number): bigint
[compiler] core (_runtime.mjs) :: function _cW32Mul(a: bigint | number, b: bigint | number): bigint
[compiler] core (_runtime.mjs) :: function _cW32Neg(a: bigint | number): bigint
[compiler] core (_runtime.mjs) :: function _cW32Rem(a: bigint | number, b: bigint | number): bigint
[compiler] core (_runtime.mjs) :: function _cW32Sub(a: bigint | number, b: bigint | number): bigint
[compiler] core (_runtime.mjs) :: function _d53Add(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _d53Div(a: number, sA: number, b: number, sB: number, sOut: number, mode: string | number): number
[compiler] core (_runtime.mjs) :: function _d53Fmt(a: number, scale: number): string
[compiler] core (_runtime.mjs) :: function _d53FromBig(n: bigint, scale: number): number
[compiler] core (_runtime.mjs) :: function _d53FromInt(n: number, scale: number): number
[compiler] core (_runtime.mjs) :: function _d53Mul(a: number, sA: number, b: number, sB: number, sOut: number, mode: string | number): number
[compiler] core (_runtime.mjs) :: function _d53MulHalfEven(a: number, sA: number, b: number, sB: number, sOut: number): number
[compiler] core (_runtime.mjs) :: function _d53MulInt(a: number, n: number): number
[compiler] core (_runtime.mjs) :: function _d53Neg(a: number): number
[compiler] core (_runtime.mjs) :: function _d53Rescale(a: number, sA: number, sOut: number, mode: string | number): number
[compiler] core (_runtime.mjs) :: function _d53Sub(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _dBigAdd(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _dBigDiv(a: bigint, sA: number, b: bigint, sB: number, sOut: number, mode: string | number): bigint
[compiler] core (_runtime.mjs) :: function _dBigFmt(a: bigint, scale: number): string
[compiler] core (_runtime.mjs) :: function _dBigFromInt(n: bigint | number, scale: number): bigint
[compiler] core (_runtime.mjs) :: function _dBigMul(a: bigint, sA: number, b: bigint, sB: number, sOut: number, mode: string | number): bigint
[compiler] core (_runtime.mjs) :: function _dBigMulInt(a: bigint, n: bigint | number): bigint
[compiler] core (_runtime.mjs) :: function _dBigNeg(a: bigint): bigint
[compiler] core (_runtime.mjs) :: function _dBigRescale(a: bigint, sA: number, sOut: number, mode: string | number): bigint
[compiler] core (_runtime.mjs) :: function _dBigSub(a: bigint, b: bigint): bigint
[compiler] core (_runtime.mjs) :: function _dbgAny(v: unknown): string
[compiler] core (_runtime.mjs) :: function _dbgF64(x: number): string
[compiler] core (_runtime.mjs) :: function _dbgStr(s: string): string
[compiler] core (_runtime.mjs) :: function _finiteFloat(x: number, op?: string): number
[compiler] core (_runtime.mjs) :: function _float64TotalCmp(a: number, b: number): -1 | 0 | 1
[compiler] core (_runtime.mjs) :: function _fmtDec53(c: number, scale: number): string
[compiler] core (_runtime.mjs) :: function _fmtDecBig(c: bigint, scale: number): string
[compiler] core (_runtime.mjs) :: function _i32Add(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _i32Div(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _i32DivEuclid(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _i32Mul(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _i32Neg(a: number): number
[compiler] core (_runtime.mjs) :: function _i32Rem(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _i32RemEuclid(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _i32Sub(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _i53Add(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _i53Div(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _i53DivEuclid(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _i53Mul(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _i53Neg(a: number): number
[compiler] core (_runtime.mjs) :: function _i53Rem(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _i53RemEuclid(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _i53Sub(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _inBigInt(raw: unknown, min: bigint | null, max: bigint | null, label: string, b?: _Budget | null, secret?: boolean): bigint | _BndFail
[compiler] core (_runtime.mjs) :: function _inBool(raw: unknown, secret?: boolean): boolean | _BndFail
[compiler] core (_runtime.mjs) :: function _inDec53(raw: unknown, scale: number, min: number | null, max: number | null, label: string, b?: _Budget | null, secret?: boolean): number | _BndFail
[compiler] core (_runtime.mjs) :: function _inDecBig(raw: unknown, scale: number, min: bigint | null, max: bigint | null, label: string, b?: _Budget | null, secret?: boolean): bigint | _BndFail
[compiler] core (_runtime.mjs) :: function _inFloat(raw: unknown, finiteOnly?: boolean, secret?: boolean): number | _BndFail
[compiler] core (_runtime.mjs) :: function _inInt(raw: unknown, min: number, max: number, label: string, secret?: boolean): number | _BndFail
[compiler] core (_runtime.mjs) :: function _inInt32(raw: unknown, min: number, max: number, label: string, secret?: boolean): number | _BndFail
[compiler] core (_runtime.mjs) :: function _inSchema(raw: unknown, expTag: string, expScale?: number, secret?: boolean): unknown
[compiler] core (_runtime.mjs) :: function _inText(raw: unknown, b?: _Budget | null, secret?: boolean): string | _BndFail
[compiler] core (_runtime.mjs) :: function _jsonDecodeFail(kind: string, message: string, path: readonly string[]): _Fail<unknown>
[compiler] core (_runtime.mjs) :: function _jsonParseBounded(raw: string): unknown
[compiler] core (_runtime.mjs) :: function _outSchema<T>(v: T): T
[compiler] core (_runtime.mjs) :: function _pow10Big(n: number): bigint
[compiler] core (_runtime.mjs) :: function _roundBigDiv(num: bigint, den: bigint, mode: string | number): bigint
[compiler] core (_runtime.mjs) :: function _roundSafeDiv(num: number, den: number, mode: string | number): number
[compiler] core (_runtime.mjs) :: function _tautEq(a: unknown, b: unknown): boolean
[compiler] core (_runtime.mjs) :: function _textCompareScalar(a: string, b: string): -1 | 0 | 1
[compiler] core (_runtime.mjs) :: function _textCompareUtf16(a: string, b: string): -1 | 0 | 1
[compiler] core (_runtime.mjs) :: function _textConcat(a: string, b: string): string
[compiler] core (_runtime.mjs) :: function _textIsEmpty(s: string): boolean
[compiler] core (_runtime.mjs) :: function _textScalarCount(s: string): number
[compiler] core (_runtime.mjs) :: function _textUtf16Len(s: string): number
[compiler] core (_runtime.mjs) :: function _textUtf8ByteLen(s: string): number
[compiler] core (_runtime.mjs) :: function _toBndErr(f: _BndFail): _Err<unknown>
[compiler] core (_runtime.mjs) :: function _trapArrayMaxLen(msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapBound(msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapBuilderFinished(msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapDecimalOverflow(msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapDivByZero(msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapDomDec(v: number | bigint, msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapDomInt(v: number | bigint, msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapDomInt32(v: number | bigint, msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapIndex(msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapInt32Overflow(msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapIntOverflow(msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapInvariant(msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapLoopInvariant(msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapOverflow(msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapPostcondition(msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapPrecondition(msg?: string): never
[compiler] core (_runtime.mjs) :: function _trapUnreachable(): never
[compiler] core (_runtime.mjs) :: function _w32Add(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _w32And(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _w32Div(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _w32Mul(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _w32Neg(a: number): number
[compiler] core (_runtime.mjs) :: function _w32Not(a: number): number
[compiler] core (_runtime.mjs) :: function _w32Or(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _w32Rem(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _w32Shl(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _w32Shr(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _w32Sub(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _w32Ushr(a: number, b: number): number
[compiler] core (_runtime.mjs) :: function _w32Xor(a: number, b: number): number
[host] dom (_taut_dom.mjs) :: function bindGestureDrag(el: HTMLElement | SVGElement, axis: DragAxis, cssVar: string, onDropMsg: (delta: number | { readonly dx: number; readonly dy: number }) => void): () => void
[host] dom (_taut_dom.mjs) :: function defineWidget<S = unknown, UM = unknown, Flags = Record<string, unknown>>(tagName: string, spec: WidgetSpec<S, UM, Flags>): CustomElementConstructor
[host] dom (_taut_dom.mjs) :: function delegate(rootEl: Element, eventName: string, handler: (event: Event, target: EventTarget | null) => void, targetEl?: Element): () => void
[host] dom (_taut_dom.mjs) :: function elNS(ns: string, tag: string): Element
[host] dom (_taut_dom.mjs) :: function mountDirect<S = unknown, UM = unknown>(rootEl: Element, controller: DirectControllerLike<S, UM>, blockFactory: DirectBlockFactory<S, UM>): MountedDirectApp
[host] dom (_taut_dom.mjs) :: function mountForeignElement(tagName: string, props?: Record<string, unknown> | null, attrs?: Record<string, unknown> | null, events?: Record<string, EventListener | null | undefined> | null): ForeignElementHandle
[host] dom (_taut_dom.mjs) :: function mountForeignSurface<Snap = unknown, Msg = unknown, H = ForeignSurfaceHandle<Snap> | (() => void) | void>(el: Element, spec: ForeignSurfaceSpec<Snap, Msg, H>, snapshot: Snap, dispatch?: (msg: Msg) => void): MountedForeignSurface<Snap>
[host] dom (_taut_dom.mjs) :: function patchAttr(el: Element, name: string, val: unknown): void
[host] dom (_taut_dom.mjs) :: function patchBoolAttr(el: Element, name: string, val: unknown): void
[host] dom (_taut_dom.mjs) :: function patchClass(el: Element, val: string | ClassListLike | readonly (string | false | null | undefined)[] | null | undefined): void
[host] dom (_taut_dom.mjs) :: function patchCond<B extends BlockReturn<unknown> = BlockReturn<unknown>>(parent: Element, anchor: Node | null | undefined, slot: CondSlot<B>, branchIdx: number, factories: readonly (((parent: Element, anchor: Node | null | undefined) => B) | null | undefined)[]): B | null | 0
[host] dom (_taut_dom.mjs) :: function patchInputDraft(el: HTMLInputElement | HTMLTextAreaElement, defaultVal: unknown, resetRev: unknown): void
[host] dom (_taut_dom.mjs) :: function patchInputModel(el: HTMLInputElement | HTMLTextAreaElement, val: unknown): void
[host] dom (_taut_dom.mjs) :: function patchKeyed<T, B extends BlockReturn<T> = BlockReturn<T>>(parent: Element, anchor: Node | null | undefined, stateMap: Map<string, B>, nextItems: readonly T[], keyFn: (item: T, index: number) => unknown, createRow: (item: T, index: number) => B, patchRow?: (block: B, item: T, index: number) => void): void
[host] dom (_taut_dom.mjs) :: function patchKeyedSelect<T, B extends BlockReturn<T> = BlockReturn<T>>(stateMap: Map<string, B>, prevSelKey: unknown, nextSelKey: unknown, patchRow?: (block: B, item: T, index: number) => void): number
[host] dom (_taut_dom.mjs) :: function patchProp(el: Element, name: string, val: unknown): void
[host] dom (_taut_dom.mjs) :: function patchStyleVars(el: HTMLElement | SVGElement, vars: Record<string, string | number | null | undefined> | null | undefined): void
[host] dom (_taut_dom.mjs) :: function patchText(node: Node, val: unknown): void
[host] dom (_taut_dom.mjs) :: function tpl(html: string): () => DocumentFragment
[host] http (_taut_http.mjs) :: function httpDecodeJsonCheck<T = unknown>(schema: HttpSchemaLike<T>, rawText: string | Uint8Array): HttpDecodeCheckResult
[host] http (_taut_http.mjs) :: function httpDecodeJsonTake<T = unknown>(): T
[host] http (_taut_http.mjs) :: function httpEncodeJson<T = unknown>(schema: HttpSchemaLike<T>, value: T): string
[host] http (_taut_http.mjs) :: function liveHttpRequest(req: HttpRequest): Promise<HttpResponse>
[host] http (_taut_http.mjs) :: function parseJsonBounded(text: string | Uint8Array, opts?: BoundedJsonOpts): unknown
[host] http (_taut_http.mjs) :: function resetSimHttp(): void
[host] http (_taut_http.mjs) :: function setSimHttpHandler(fn: SimHttpHandler | null): void
[host] http (_taut_http.mjs) :: function simHttpRequest(req: HttpRequest): Promise<HttpResponse>
[host] http_client (_taut_http_client.mjs) :: function isValidTraceparent(raw: string): boolean
[host] http_client (_taut_http_client.mjs) :: function lI(signal: AbortSignal | null, req: RawClientRequest, idempotencyKey?: string): Promise<RawClientResponse>
[host] http_client (_taut_http_client.mjs) :: function lR(signal: AbortSignal | null, req: RawClientRequest): Promise<RawClientResponse>
[host] http_client (_taut_http_client.mjs) :: function lS(signal: AbortSignal | null, req: RawClientRequest, onChunk: (chunk: Uint8Array) => void): Promise<RawClientResponse>
[host] http_client (_taut_http_client.mjs) :: function liveRequest(signal: AbortSignal | null, req: RawClientRequest): Promise<RawClientResponse>
[host] http_client (_taut_http_client.mjs) :: function monoNow(): number
[host] http_client (_taut_http_client.mjs) :: function parseRetryAfter(raw: string, nowMs?: number, maxWaitMs?: number): RetryAfterParseResult
[host] http_client (_taut_http_client.mjs) :: function resetSimClient(): void
[host] http_client (_taut_http_client.mjs) :: function sI(signal: AbortSignal | null, req: RawClientRequest, idempotencyKey?: string): Promise<RawClientResponse>
[host] http_client (_taut_http_client.mjs) :: function sR(signal: AbortSignal | null, req: RawClientRequest): Promise<RawClientResponse>
[host] http_client (_taut_http_client.mjs) :: function sS(signal: AbortSignal | null, req: RawClientRequest, onChunk: (chunk: Uint8Array) => void): Promise<RawClientResponse>
[host] http_client (_taut_http_client.mjs) :: function setSimClientHandler(fn: SimClientHandler | null): void
[host] http_client (_taut_http_client.mjs) :: function shouldPropagateTrace(policyKind: TracePolicyCode, selfOrigin: string, allowOrigins: readonly string[], targetUrl: string): boolean
[host] http_client (_taut_http_client.mjs) :: function simClock(deltaMs?: number): number
[host] http_client (_taut_http_client.mjs) :: function simRequest(signal: AbortSignal | null, req: RawClientRequest): Promise<RawClientResponse>
[host] http_client (_taut_http_client.mjs) :: function validateUrlSsrf(rawUrl: string, allowPrivate?: boolean, allowedHosts?: readonly string[]): SsrfValidationResult
[host] http_server (_taut_http_server.mjs) :: function checkCsrf(req: Request, opts?: CsrfCheckOptions): CsrfCheckResult
[host] http_server (_taut_http_server.mjs) :: function close_running_server_raw(handleId: number): Promise<void>
[host] http_server (_taut_http_server.mjs) :: function createHttpHandler(opts: CreateHttpHandlerOptions): FetchHttpHandler
[host] http_server (_taut_http_server.mjs) :: function createRequestScope(parentSignal?: AbortSignal | null): RequestScope
[host] http_server (_taut_http_server.mjs) :: function createSseResponse<T = unknown>(source: SseSource<T>, opts?: SseResponseOptions): Response
[host] http_server (_taut_http_server.mjs) :: function createTautHttpServer(opts?: CreateTautHttpServerOptions): TautHttpServerHandler
[host] http_server (_taut_http_server.mjs) :: function matchRoute(compiledRoutes: readonly CompiledRoute[], pathname: string): RouteMatchResult
[host] http_server (_taut_http_server.mjs) :: function parseMultipartStream(req: Request, limits?: MultipartLimits): AsyncGenerator<MultipartPart, void, void>
[host] http_server (_taut_http_server.mjs) :: function readBoundedBody(req: Request, maxBytes?: number): Promise<BoundedBodyResult>
[host] http_server (_taut_http_server.mjs) :: function serveHttp(handler: FetchHttpHandler, opts?: ServeHttpOptions): Promise<RunningHttpServer>
[host] http_server (_taut_http_server.mjs) :: function serveModules(baseDir: string, routeModules?: readonly string[], opts?: ServeModulesOptions): Promise<RunningHttpServer>
[host] http_server (_taut_http_server.mjs) :: function serve_modules_raw(baseDir: string, routeModules: readonly string[], opts: ServeModulesOptions): Promise<RawServeModulesResult>
[host] hydrate (_taut_hydrate.mjs) :: function applyStreamedHole<S = unknown, UM = unknown, SM = unknown>(reconciler: MovingModelReconciler<S, UM, SM>, payload: StreamedHolePayload<SM>): AppliedHoleResult
[host] hydrate (_taut_hydrate.mjs) :: function capturePreHydrationInputs(rootEl: Element): CapturedInputEdit[]
[host] hydrate (_taut_hydrate.mjs) :: function createMovingModelReconciler<S = unknown, UM = unknown, SM = unknown>(rootEl: Element | null, controller: HydrateControllerLike<S, UM, SM>, opts?: MovingModelReconcilerOptions<S, UM>): MovingModelReconciler<S, UM, SM>
[host] hydrate (_taut_hydrate.mjs) :: function hydrateCursor(parent: Element | null): HydrateCursor
[host] hydrate (_taut_hydrate.mjs) :: function hydrateDirect<S = unknown, UM = unknown, SM = unknown>(rootEl: Element, controller: HydrateControllerLike<S, UM, SM>, blockFactory: HydrateBlockFactory<S, UM, SM>, opts?: HydrateDirectOptions<S, UM>): HydratedDirectApp<S, UM, SM>
[host] hydrate (_taut_hydrate.mjs) :: function readRegionRecord<S = unknown>(rootEl: Document | Element | null, mountId: string): ParsedRegionRecord<S> | null
[host] hydrate (_taut_hydrate.mjs) :: function restorePreHydrationInputs(rootEl: Element, captured: readonly CapturedInputEdit[]): CapturedInputEdit[]
[host] hydrate (_taut_hydrate.mjs) :: function resumeRegions(rootEl: Document | Element, opts: ResumeRegionsOptions): RegionResumerHandle
[host] hydrate (_taut_hydrate.mjs) :: function swapHoleHtml(rootEl: Element | null, holeId: string, html: string): boolean
[compiler] outbox (_taut_outbox.mjs) :: decode_one_row_json
[compiler] outbox (_taut_outbox.mjs) :: decode_rows_json
[compiler] pool (_taut_pool.mjs) :: pool_acq
[compiler] pool (_taut_pool.mjs) :: pool_close
[compiler] pool (_taut_pool.mjs) :: pool_is_closed
[compiler] pool (_taut_pool.mjs) :: pool_make
[compiler] pool (_taut_pool.mjs) :: pool_stats
[compiler] pool (_taut_pool.mjs) :: pool_with_resource
[host] router (_taut_router.mjs) :: function browserNavigate(action: "push" | "replace" | "back" | "forward", path: string): boolean
[host] router (_taut_router.mjs) :: function browserPath(): string
[host] router (_taut_router.mjs) :: function createRouter(opts?: RouterOptions): TautRouter
[host] rpc (_taut_rpc.mjs) :: TautDefect
[host] rpc (_taut_rpc.mjs) :: TautFail
[host] rpc (_taut_rpc.mjs) :: WireNumber
[host] rpc (_taut_rpc.mjs) :: function createRemoteClient(endpoint: string, opts?: RemoteClientOpts): RemoteClient
[host] rpc (_taut_rpc.mjs) :: function createRemoteHandler<A = unknown, R = unknown, Ctx = Record<string, unknown>>(spec: RemoteHandlerSpec<A, R, Ctx>): RemoteHandler<Ctx>
[host] rpc (_taut_rpc.mjs) :: function decodeWireJson(input: string | Uint8Array, opts?: BoundedJsonOpts): unknown
[host] rpc (_taut_rpc.mjs) :: function escapeScriptJson(value: unknown): string
[host] rpc (_taut_rpc.mjs) :: function escapeScriptText(text: unknown): string
[host] rpc (_taut_rpc.mjs) :: function parseBoundedJson(input: string | Uint8Array, opts?: BoundedJsonOpts): unknown
[host] rpc (_taut_rpc.mjs) :: function parseWireDecimal(value: unknown, scale?: number): string
[host] rpc (_taut_rpc.mjs) :: function parseWireInt(value: unknown): bigint
[host] rpc (_taut_rpc.mjs) :: function rpcJsonParse(text: string | Uint8Array, opts?: BoundedJsonOpts): unknown
[host] rpc (_taut_rpc.mjs) :: function rpcJsonStringify(value: unknown): string | undefined
[host] server (_taut_server.mjs) :: function createIngressSampler(opts?: IngressSamplerOpts): IngressSampler
[host] server (_taut_server.mjs) :: function createServerLifecycle(opts?: ServerLifecycleOpts): ServerLifecycle
[host] server (_taut_server.mjs) :: function deferTask(reqCtx: DeferContextLike | null | undefined, fn: () => unknown | Promise<unknown>, serverId?: number): "waitUntil" | "drain" | "detached"
[host] server (_taut_server.mjs) :: function h_mk(kind: 0 | 1, a?: number, b?: number, c?: number, d?: number, e?: number): number
[host] server (_taut_server.mjs) :: function h_op(id: number, method: string, a?: unknown, b?: unknown, c?: unknown): unknown
[host] server (_taut_server.mjs) :: function h_sd(id: number): Promise<ShutdownReport>
[host] server (_taut_server.mjs) :: function parseTraceparent(raw: string): ParsedTraceparent
[host] server (_taut_server.mjs) :: function sanitizeTracestate(raw: string): string
[compiler] services (_taut_services.mjs) :: const DEFAULT_HISTOGRAM_BOUNDS: readonly number[]
[compiler] services (_taut_services.mjs) :: function advanceSimClock(deltaMs: number, ctxOrEnv?: unknown): number
[compiler] services (_taut_services.mjs) :: function attachSimEnv<C extends object>(ctx: C, optsOrEnv?: SimEnvOptions | SimEnv): SimEnv
[compiler] services (_taut_services.mjs) :: function base64urlDecodeBytes(str: string): Uint8Array
[compiler] services (_taut_services.mjs) :: function base64urlEncodeBytes(u8: Uint8Array): string
[compiler] services (_taut_services.mjs) :: function bindSimContext<T>(simCtx: T): T
[compiler] services (_taut_services.mjs) :: function clearJwksCache(ctxOrEnv?: unknown): void
[compiler] services (_taut_services.mjs) :: function config_extract_ok<T = unknown>(schema: unknown, rawJson: string): T
[compiler] services (_taut_services.mjs) :: function config_validate_raw(schema: unknown, rawJson: string): { readonly ok: boolean; readonly error?: unknown; readonly errors?: readonly unknown[] }
[compiler] services (_taut_services.mjs) :: function configureLiveMetrics(opts?: Record<string, unknown>): void
[compiler] services (_taut_services.mjs) :: function configureLogging(opts?: LoggingOptions): void
[compiler] services (_taut_services.mjs) :: function configureMetrics(opts?: Record<string, unknown>, ctxOrEnv?: unknown): void
[compiler] services (_taut_services.mjs) :: function configureTracing(opts?: TracingOptions): void
[compiler] services (_taut_services.mjs) :: function createSimEnv(opts?: SimEnvOptions): SimEnv
[compiler] services (_taut_services.mjs) :: function createTelSpanContext(ctx: unknown, spanCtx: TelSpanContext): unknown
[compiler] services (_taut_services.mjs) :: function createXoshiro128StarStar(seed?: number): Xoshiro128StarStar
[compiler] services (_taut_services.mjs) :: function crypto_base64url_decode(raw: string): { readonly ok: boolean; readonly bytes?: number[]; readonly error?: string }
[compiler] services (_taut_services.mjs) :: function crypto_base64url_decode_raw(raw: string): { readonly ok: boolean; readonly bytes?: Uint8Array; readonly error?: string }
[compiler] services (_taut_services.mjs) :: function crypto_base64url_encode(data: Uint8Array | readonly number[] | Record<string, unknown>): string
[compiler] services (_taut_services.mjs) :: function crypto_equal_constant_time(a: unknown, b: unknown): boolean
[compiler] services (_taut_services.mjs) :: function decodeConfigJs<T = unknown>(schema: unknown, rawObjOrJson: unknown): { readonly ok: true; readonly value: T } | { readonly ok: false; readonly errors: readonly unknown[] }
[compiler] services (_taut_services.mjs) :: function equalConstantTimeBytes(a: Uint8Array, b: Uint8Array): boolean
[compiler] services (_taut_services.mjs) :: function flushLogsAsync(deadlineMs?: number): Promise<void>
[compiler] services (_taut_services.mjs) :: function flushMetricsAsync(deadlineMs?: number, ctxOrEnv?: unknown): Promise<void>
[compiler] services (_taut_services.mjs) :: function flushTelemetryAsync(deadlineMs?: number): Promise<void>
[compiler] services (_taut_services.mjs) :: function flushTraceAsync(deadlineMs?: number): Promise<void>
[compiler] services (_taut_services.mjs) :: function format_uuid_v4(rand16: Uint8Array | readonly number[]): string
[compiler] services (_taut_services.mjs) :: function format_uuid_v4_raw(rand16: Uint8Array | readonly number[]): string
[compiler] services (_taut_services.mjs) :: function format_uuid_v7(epochMs: number, rand10: Uint8Array | readonly number[]): string
[compiler] services (_taut_services.mjs) :: function format_uuid_v7_raw(epochMs: number, rand10: Uint8Array | readonly number[]): string
[compiler] services (_taut_services.mjs) :: function generateRsaKeyPair(kid?: string): Promise<RsaKeyPairResult>
[compiler] services (_taut_services.mjs) :: function getJwksFetchCount(ctxOrEnv?: unknown): number
[compiler] services (_taut_services.mjs) :: function getLiveMetrics(): unknown
[compiler] services (_taut_services.mjs) :: function getLiveMetricsSnapshot(): unknown
[compiler] services (_taut_services.mjs) :: function getLogStats(): TelemetryStats
[compiler] services (_taut_services.mjs) :: function getMetricsStats(ctxOrEnv?: unknown): TelemetryStats
[compiler] services (_taut_services.mjs) :: function getSimEnv(ctxOrEnv?: unknown): SimEnv
[compiler] services (_taut_services.mjs) :: function getSimLogs(ctxOrEnv?: unknown): readonly unknown[]
[compiler] services (_taut_services.mjs) :: function getSimMetrics(ctxOrEnv?: unknown): unknown
[compiler] services (_taut_services.mjs) :: function getSimMetricsSnapshot(ctxOrEnv?: unknown): unknown
[compiler] services (_taut_services.mjs) :: function getSimSpans(ctxOrEnv?: unknown): readonly unknown[]
[compiler] services (_taut_services.mjs) :: function getTraceDropCount(ctxOrEnv?: unknown): number
[compiler] services (_taut_services.mjs) :: function getTraceStats(): TelemetryStats
[compiler] services (_taut_services.mjs) :: function isTracingSuppressed(ctx?: unknown): boolean
[compiler] services (_taut_services.mjs) :: function live_clock_monotonic(): number
[compiler] services (_taut_services.mjs) :: function live_clock_now(): number
[compiler] services (_taut_services.mjs) :: function live_config_snapshot(): string
[compiler] services (_taut_services.mjs) :: function live_crypto_hmac_sha256(key: unknown, data: unknown): Promise<unknown>
[compiler] services (_taut_services.mjs) :: function live_crypto_jwt_sign_hs256_raw(secret: unknown, payload_json: string): Promise<unknown>
[compiler] services (_taut_services.mjs) :: function live_crypto_jwt_verify_hs256_raw(token: string, secret: unknown, opts: unknown, now_epoch_ms: number): Promise<unknown>
[compiler] services (_taut_services.mjs) :: function live_crypto_jwt_verify_jwks_raw(token: string, jwks_url: string, cache_ttl_ms: number, opts: unknown, now_epoch_ms: number): Promise<unknown>
[compiler] services (_taut_services.mjs) :: function live_crypto_jwt_verify_rs256_jwk_raw(token: string, public_jwk_json: string, opts: unknown, now_epoch_ms: number): Promise<unknown>
[compiler] services (_taut_services.mjs) :: function live_crypto_sha256(data: unknown): Promise<unknown>
[compiler] services (_taut_services.mjs) :: function live_log_emit(level: number | string, message: string, fields?: unknown, ctx?: unknown): void
[compiler] services (_taut_services.mjs) :: function live_log_enabled(level: number | string): boolean
[compiler] services (_taut_services.mjs) :: function live_log_flush(): void
[compiler] services (_taut_services.mjs) :: function live_log_flush_async(deadlineMs?: number): Promise<void>
[compiler] services (_taut_services.mjs) :: function live_metrics_counter_inc(name: string, delta: number, labels?: unknown): void
[compiler] services (_taut_services.mjs) :: function live_metrics_flush(): void
[compiler] services (_taut_services.mjs) :: function live_metrics_flush_async(deadlineMs?: number): Promise<void>
[compiler] services (_taut_services.mjs) :: function live_metrics_gauge_set(name: string, value: number, labels?: unknown): void
[compiler] services (_taut_services.mjs) :: function live_metrics_get_stats(): TelemetryStats
[compiler] services (_taut_services.mjs) :: function live_metrics_histogram_observe(name: string, value: number, labels?: unknown): void
[compiler] services (_taut_services.mjs) :: function live_random_bytes(n: number): number[]
[compiler] services (_taut_services.mjs) :: function live_random_bytes_raw(n: number): Uint8Array
[compiler] services (_taut_services.mjs) :: function live_random_int_range(lo: number, hi: number): number
[compiler] services (_taut_services.mjs) :: function live_random_int_range_raw(lo: number, hi: number): number
[compiler] services (_taut_services.mjs) :: function live_trace_flush(): void
[compiler] services (_taut_services.mjs) :: function live_trace_flush_async(deadlineMs?: number): Promise<void>
[compiler] services (_taut_services.mjs) :: function log_cleanup_frame(frame: unknown): void
[compiler] services (_taut_services.mjs) :: function log_eval_fields_thunk<T = unknown>(thunk: () => T): T
[compiler] services (_taut_services.mjs) :: function log_pop_active_frame(token: unknown): void
[compiler] services (_taut_services.mjs) :: function log_push_active_frame(frame: unknown): unknown
[compiler] services (_taut_services.mjs) :: function log_stage_frame(fields: unknown): unknown
[compiler] services (_taut_services.mjs) :: function log_take_staged_frame(): unknown
[compiler] services (_taut_services.mjs) :: function metrics_get_stats(ctxOrEnv?: unknown): TelemetryStats
[compiler] services (_taut_services.mjs) :: function metrics_make_dynamic_label(key: string, value: string): unknown
[compiler] services (_taut_services.mjs) :: function metrics_take_last_snapshot(fallback_stats?: unknown): unknown
[compiler] services (_taut_services.mjs) :: function resetAllSimServices(opts?: SimEnvOptions, ctxOrEnv?: unknown): SimEnv
[compiler] services (_taut_services.mjs) :: function resetLiveLogging(opts?: LoggingOptions): void
[compiler] services (_taut_services.mjs) :: function resetLiveMetrics(opts?: Record<string, unknown>): void
[compiler] services (_taut_services.mjs) :: function resetLiveTracing(opts?: TracingOptions): void
[compiler] services (_taut_services.mjs) :: function resetSimClock(startMs?: number, ctxOrEnv?: unknown): void
[compiler] services (_taut_services.mjs) :: function resetSimLogs(ctxOrEnv?: unknown): void
[compiler] services (_taut_services.mjs) :: function resetSimMetrics(opts?: Record<string, unknown>, ctxOrEnv?: unknown): void
[compiler] services (_taut_services.mjs) :: function resetSimRandom(seed?: number, ctxOrEnv?: unknown): void
[compiler] services (_taut_services.mjs) :: function resetSimTraces(seed?: number, ctxOrEnv?: unknown): void
[compiler] services (_taut_services.mjs) :: function setLiveEnv(envObj: Readonly<Record<string, string | undefined>> | null): void
[compiler] services (_taut_services.mjs) :: function setLiveLogLevel(level: number | string): void
[compiler] services (_taut_services.mjs) :: function setLiveLogSink(sink: ((entry: unknown) => void) | null, opts?: LoggingOptions): void
[compiler] services (_taut_services.mjs) :: function setLiveLogWriter(fn: ((line: string) => void) | null): void
[compiler] services (_taut_services.mjs) :: function setLiveSpanSink(sink: ((span: unknown) => void) | null, opts?: TracingOptions): void
[compiler] services (_taut_services.mjs) :: function setSimClock(epochMs: number, monoMs?: number, ctxOrEnv?: unknown): void
[compiler] services (_taut_services.mjs) :: function setSimConfig(record: Readonly<Record<string, string>>, ctxOrEnv?: unknown): void
[compiler] services (_taut_services.mjs) :: function setSimJwks(url: string, jwksObj: unknown, ctxOrEnv?: unknown): void
[compiler] services (_taut_services.mjs) :: function setSimLogLevel(level: number | string, ctxOrEnv?: unknown): void
[compiler] services (_taut_services.mjs) :: function signJwtHs256(secret: string | Uint8Array, payload: Record<string, unknown>, extraHeader?: Record<string, unknown> | null): Promise<string>
[compiler] services (_taut_services.mjs) :: function signJwtRs256(privateKey: CryptoKey, payload: Record<string, unknown>, kid?: string): Promise<string>
[compiler] services (_taut_services.mjs) :: function sim_clock_monotonic(ctx?: unknown): number
[compiler] services (_taut_services.mjs) :: function sim_clock_now(ctx?: unknown): number
[compiler] services (_taut_services.mjs) :: function sim_config_snapshot(ctx?: unknown): string
[compiler] services (_taut_services.mjs) :: function sim_crypto_hmac_sha256(key: unknown, data: unknown): Promise<unknown>
[compiler] services (_taut_services.mjs) :: function sim_crypto_jwt_sign_hs256_raw(secret: unknown, payload_json: string): Promise<unknown>
[compiler] services (_taut_services.mjs) :: function sim_crypto_jwt_verify_hs256_raw(token: string, secret: unknown, opts: unknown, now_epoch_ms: number): Promise<unknown>
[compiler] services (_taut_services.mjs) :: function sim_crypto_jwt_verify_jwks_raw(token: string, jwks_url: string, cache_ttl_ms: number, opts: unknown, now_epoch_ms: number): Promise<unknown>
[compiler] services (_taut_services.mjs) :: function sim_crypto_jwt_verify_rs256_jwk_raw(token: string, public_jwk_json: string, opts: unknown, now_epoch_ms: number): Promise<unknown>
[compiler] services (_taut_services.mjs) :: function sim_crypto_sha256(data: unknown): Promise<unknown>
[compiler] services (_taut_services.mjs) :: function sim_log_emit(level: number | string, message: string, fields?: unknown, ctx?: unknown): void
[compiler] services (_taut_services.mjs) :: function sim_log_enabled(level: number | string, ctx?: unknown): boolean
[compiler] services (_taut_services.mjs) :: function sim_metrics_counter_inc(name: string, delta: number, labels?: unknown, ctx?: unknown): void
[compiler] services (_taut_services.mjs) :: function sim_metrics_flush(ctx?: unknown): void
[compiler] services (_taut_services.mjs) :: function sim_metrics_flush_async(deadlineMs?: number, ctx?: unknown): Promise<void>
[compiler] services (_taut_services.mjs) :: function sim_metrics_gauge_set(name: string, value: number, labels?: unknown, ctx?: unknown): void
[compiler] services (_taut_services.mjs) :: function sim_metrics_get_stats(ctx?: unknown): TelemetryStats
[compiler] services (_taut_services.mjs) :: function sim_metrics_histogram_observe(name: string, value: number, labels?: unknown, ctx?: unknown): void
[compiler] services (_taut_services.mjs) :: function sim_random_bytes(n: number, ctx?: unknown): number[]
[compiler] services (_taut_services.mjs) :: function sim_random_bytes_raw(n: number, ctx?: unknown): Uint8Array
[compiler] services (_taut_services.mjs) :: function sim_random_int_range(lo: number, hi: number, ctx?: unknown): number
[compiler] services (_taut_services.mjs) :: function sim_random_int_range_raw(lo: number, hi: number, ctx?: unknown): number
[compiler] services (_taut_services.mjs) :: function spanTimesToUnixNanoStrings(span: Record<string, unknown>): { readonly startTimeUnixNano: string; readonly endTimeUnixNano: string }
[compiler] services (_taut_services.mjs) :: function trace_begin_active_span(handle: unknown): unknown
[compiler] services (_taut_services.mjs) :: function trace_begin_active_span_opts(handle: unknown, kind: unknown): unknown
[compiler] services (_taut_services.mjs) :: function trace_bind_scope_span(scope: unknown, handle: unknown): void
[compiler] services (_taut_services.mjs) :: function trace_bind_scope_suppressed(scope: unknown): void
[compiler] services (_taut_services.mjs) :: function trace_claim_guard_close(guard: unknown): boolean
[compiler] services (_taut_services.mjs) :: function trace_clear_staged_exit_cause(): void
[compiler] services (_taut_services.mjs) :: function trace_create_live_tracer(): unknown
[compiler] services (_taut_services.mjs) :: function trace_create_live_tracer_state(): unknown
[compiler] services (_taut_services.mjs) :: function trace_create_sim_tracer(): unknown
[compiler] services (_taut_services.mjs) :: function trace_create_sim_tracer_state(ctx?: unknown): unknown
[compiler] services (_taut_services.mjs) :: function trace_end_span(handle: unknown, status: unknown, ctx?: unknown): void
[compiler] services (_taut_services.mjs) :: function trace_end_span_if_open(handle: unknown, ctx?: unknown): void
[compiler] services (_taut_services.mjs) :: function trace_end_span_owned(tracer: unknown, handle: unknown, is_ok: boolean, err_msg: string): void
[compiler] services (_taut_services.mjs) :: function trace_end_span_raw(handle: unknown, is_ok: boolean, err_msg: string, ctx?: unknown): void
[compiler] services (_taut_services.mjs) :: function trace_format_traceparent(trace_id: string, span_id: string): string
[compiler] services (_taut_services.mjs) :: function trace_format_traceparent_str(trace_id: string, span_id: string): string
[compiler] services (_taut_services.mjs) :: function trace_format_traceparent_with_flags(trace_id: string, span_id: string, trace_flags: number): string
[compiler] services (_taut_services.mjs) :: function trace_guard_handle(guard: unknown): unknown
[compiler] services (_taut_services.mjs) :: function trace_guard_kind(guard: unknown): unknown
[compiler] services (_taut_services.mjs) :: function trace_parse_traceparent_ctx(raw: string): TelSpanContext | null
[compiler] services (_taut_services.mjs) :: function trace_pop_active_span_ctx(guard: unknown): void
[compiler] services (_taut_services.mjs) :: function trace_pop_parent_hint(token: unknown): void
[compiler] services (_taut_services.mjs) :: function trace_pop_span_opts(token: unknown): void
[compiler] services (_taut_services.mjs) :: function trace_push_parent_hint(trace_id: string, span_id: string): unknown
[compiler] services (_taut_services.mjs) :: function trace_push_span_opts(kind: unknown, links: unknown): unknown
[compiler] services (_taut_services.mjs) :: function trace_record_event(handle: unknown, name: string, attrs: unknown, ctx?: unknown): void
[compiler] services (_taut_services.mjs) :: function trace_record_event_owned(tracer: unknown, handle: unknown, name: string, attrs: unknown): void
[compiler] services (_taut_services.mjs) :: function trace_set_active_attr(trace_id: string, span_id: string, attr: unknown): void
[compiler] services (_taut_services.mjs) :: function trace_stage_exit_cause(guard: unknown, kind: unknown, outcome_code: number, detail_tag: string): void
[compiler] services (_taut_services.mjs) :: function trace_start_child(tracer_id: unknown, parent_trace_id: string, parent_span_id: string, name: string, attrs: unknown, ctx?: unknown): unknown
[compiler] services (_taut_services.mjs) :: function trace_start_root(tracer_id: unknown, name: string, attrs: unknown, ctx?: unknown): unknown
[compiler] services (_taut_services.mjs) :: function trace_start_span_owned(tracer: unknown, name: string, attrs: unknown, ctx?: unknown): unknown
[compiler] services (_taut_services.mjs) :: function trace_take_active_guard(): unknown
[compiler] services (_taut_services.mjs) :: function trace_take_pending_handle(ctx?: unknown): unknown
[compiler] services (_taut_services.mjs) :: function withSimEnv<T>(envOrOpts: SimEnvOptions | SimEnv, fn: (env: SimEnv) => T): T
[compiler] services (_taut_services.mjs) :: function withSuppressedTracing<T>(ctx: unknown, fn: (ctx: unknown) => T): T
[compiler] services (_taut_services.mjs) :: function withTelFields<T>(ctx: unknown, fields: Readonly<Record<string, unknown>>, fn: (ctx: unknown) => T): T
[sim] sim (_taut_sim.mjs) :: SimFiberContext
[sim] sim (_taut_sim.mjs) :: TautDefect
[sim] sim (_taut_sim.mjs) :: TautInterruptError
[sim] sim (_taut_sim.mjs) :: TautTimeoutError
[sim] sim (_taut_sim.mjs) :: TautTransientFail
[sim] sim (_taut_sim.mjs) :: function _ctxExtend<C extends object, P extends object>(ctx: C, patch: P): C & P
[sim] sim (_taut_sim.mjs) :: function _tautBox<T>(val: T): TautBox<T>
[sim] sim (_taut_sim.mjs) :: function _tautUnbox<T>(val: T | TautBox<T>): T
[sim] sim (_taut_sim.mjs) :: function runSimulation(testFn: (ctx: SimFiberContext) => unknown | Promise<unknown>, opts?: RunSimulationOptions): Promise<RunSimulationResult>
[sim] sim_e2e (_taut_sim_e2e.mjs) :: const BROWSER_BOUNDARY_EVENTS: readonly BrowserBoundaryEventName[]
[sim] sim_e2e (_taut_sim_e2e.mjs) :: const BROWSER_BOUNDARY_INTERLEAVINGS: readonly (readonly BrowserBoundaryEventName[])[]
[sim] sim_e2e (_taut_sim_e2e.mjs) :: const DEFAULT_CHECKPOINTS: readonly StandardCheckpoint[]
[sim] sim_e2e (_taut_sim_e2e.mjs) :: const DEFAULT_SCENARIOS: readonly StandardScenario[]
[sim] sim_e2e (_taut_sim_e2e.mjs) :: function runInterruptedSim<W = unknown>(opts: InterruptedSimOptions<W>): Promise<InterruptedSimResult<W>>
[sim] sim_e2e (_taut_sim_e2e.mjs) :: function shrinkTrace<T>(trace: readonly T[], fails: (candidate: readonly T[]) => boolean | Promise<boolean>): Promise<T[]>
[compiler] sql (_taut_sql.mjs) :: const SQL_ERR_CODE: Readonly<{ readonly Ok: 0
[compiler] sql (_taut_sql.mjs) :: function _testExecUnderQueryOnlyPragma(conn_id: number, sql: string): SqlQueryResult
[compiler] sql (_taut_sql.mjs) :: function _testOpenDriverConnection(driverKind: string, opts?: Record<string, unknown>): SqlOpenResult
[compiler] sql (_taut_sql.mjs) :: function createDurableObjectSqlStorage(path?: string): DurableObjectSqlStorage
[compiler] sql (_taut_sql.mjs) :: function detectSqliteEngine(): SqliteEngineKind
[compiler] sql (_taut_sql.mjs) :: function getAfterCommitDefects(): readonly SqlAfterCommitDefect[]
[compiler] sql (_taut_sql.mjs) :: function getSimSqlSteps(): readonly SqlSimStep[]
[compiler] sql (_taut_sql.mjs) :: function registerDurableObjectBinding(name: string, sqlStorage: DurableObjectSqlStorage): void
[compiler] sql (_taut_sql.mjs) :: function resetAfterCommitDefects(): void
[compiler] sql (_taut_sql.mjs) :: function resetSimSqlSteps(): void
[compiler] sql (_taut_sql.mjs) :: function setAfterCommitDefectLogger(fn: ((defect: SqlAfterCommitDefect) => void) | null): void
[compiler] sql (_taut_sql.mjs) :: function setPendingDurableObjectBinding(name: string): void
[compiler] sql (_taut_sql.mjs) :: function setPendingFilePath(path: string): void
[compiler] sql (_taut_sql.mjs) :: function setPendingSimDbKey(dbKey: string): void
[compiler] sql (_taut_sql.mjs) :: function setSimSqlStepListener(fn: ((step: SqlSimStep) => void) | null): void
[compiler] sql (_taut_sql.mjs) :: function setSqlFaultInjector(fn: ((op: string, info: unknown) => unknown) | null): void
[compiler] sql (_taut_sql.mjs) :: function sha256Hex(input: string | Uint8Array): string
[compiler] sql (_taut_sql.mjs) :: function sql_close_conn(conn_id: number): void
[compiler] sql (_taut_sql.mjs) :: function sql_concat_fragments(parts: readonly unknown[]): unknown[]
[compiler] sql (_taut_sql.mjs) :: function sql_concat_params(parts: readonly unknown[]): unknown[]
[compiler] sql (_taut_sql.mjs) :: function sql_concat_sql_parts(parts: readonly string[]): string
[compiler] sql (_taut_sql.mjs) :: function sql_configure_do_binding(binding_name: string): void
[compiler] sql (_taut_sql.mjs) :: function sql_configure_file_path(path: string): void
[compiler] sql (_taut_sql.mjs) :: function sql_configure_sim_key(db_key: string): void
[compiler] sql (_taut_sql.mjs) :: function sql_make_db_cap(conn_id: number): SqlDbCap
[compiler] sql (_taut_sql.mjs) :: function sql_open_do_pending(): SqlOpenResult
[compiler] sql (_taut_sql.mjs) :: function sql_open_file_pending(): SqlOpenResult
[compiler] sql (_taut_sql.mjs) :: function sql_open_memory(): SqlOpenResult
[compiler] sql (_taut_sql.mjs) :: function sql_open_sim_pending(): SqlOpenResult
[compiler] sql (_taut_sql.mjs) :: function sql_push_pending_tx(conn_id: number, tx_id: number): void
[compiler] sql (_taut_sql.mjs) :: function sql_query_read_all(conn_id: number, sql: string, fragments: readonly unknown[], params: readonly unknown[], row_schema: unknown): SqlQueryResult
[compiler] sql (_taut_sql.mjs) :: function sql_query_read_maybe_one(conn_id: number, sql: string, fragments: readonly unknown[], params: readonly unknown[], row_schema: unknown): SqlQueryResult
[compiler] sql (_taut_sql.mjs) :: function sql_query_read_one(conn_id: number, sql: string, fragments: readonly unknown[], params: readonly unknown[], row_schema: unknown): SqlQueryResult
[compiler] sql (_taut_sql.mjs) :: function sql_query_write_all(conn_id: number, sql: string, params: readonly unknown[], row_schema: unknown): SqlQueryResult
[compiler] sql (_taut_sql.mjs) :: function sql_register_after_commit(conn_id: number, tx_id: number, cb: () => void): SqlQueryResult
[compiler] sql (_taut_sql.mjs) :: function sql_rollback_tx_if_open_direct(conn_id: number, tx_id: number): void
[compiler] sql (_taut_sql.mjs) :: function sql_take_decoded_one<T = unknown>(): T | null
[compiler] sql (_taut_sql.mjs) :: function sql_take_decoded_rows<T = unknown>(): T[]
[compiler] sql (_taut_sql.mjs) :: function sql_take_pending_tx(): SqlPendingTx | null
[compiler] sql (_taut_sql.mjs) :: function unregisterDurableObjectBinding(name: string): void
[compiler] sql (_taut_sql.mjs) :: function validateSqlReadFragment(lit: string): SqlValidationResult
[compiler] sql (_taut_sql.mjs) :: function validateSqlReadLiteral(lit: string, requireLeadingReadKw?: boolean): SqlValidationResult
[compiler] sql (_taut_sql.mjs) :: function validateSqlReadQuery(lit: string): SqlValidationResult
[compiler] sql (_taut_sql.mjs) :: function validateSqlWriteLiteral(lit: string): SqlValidationResult
[host] sse_client (_taut_sse_client.mjs) :: function subscribeSse<T = unknown>(opts: SubscribeSseOptions<T>): SseSubscription
[host] ssr (_taut_ssr.mjs) :: const TAUT_STREAM_OBSERVER_JS: string
[host] ssr (_taut_ssr.mjs) :: const TAUT_STREAM_OBSERVER_SHA256: string
[host] ssr (_taut_ssr.mjs) :: function cacheControlHeader(policy?: SsrCachePolicyInput | null): string
[host] ssr (_taut_ssr.mjs) :: function createSsrResponse(options: RenderPageStreamOptions): Promise<Response>
[host] ssr (_taut_ssr.mjs) :: function createSsrScope(parentSignal?: AbortSignal): SsrScope
[host] ssr (_taut_ssr.mjs) :: function cspScriptSrcHeader(extra?: string): string
[host] ssr (_taut_ssr.mjs) :: function emitRegionRecord(rec: SsrRegionRecord): string
[host] ssr (_taut_ssr.mjs) :: function escapeHtmlAttr(val: unknown): string
[host] ssr (_taut_ssr.mjs) :: function escapeHtmlText(val: unknown): string
[host] ssr (_taut_ssr.mjs) :: function getActiveSsrScopeCount(): number
[host] ssr (_taut_ssr.mjs) :: function holePlaceholder(id: string, fallbackHtml?: string): string
[host] ssr (_taut_ssr.mjs) :: function isBotUserAgent(ua: string | null | undefined): boolean
[host] ssr (_taut_ssr.mjs) :: function renderHoleChunk(id: string, html: string, msgPayload?: SsrHoleMessagePayload): string
[host] ssr (_taut_ssr.mjs) :: function renderObserverScriptTag(): string
[host] ssr (_taut_ssr.mjs) :: function renderPageStream(options: RenderPageStreamOptions): Promise<RenderPageStreamResult>
[host] ssr (_taut_ssr.mjs) :: function renderToString<S = unknown>(input: DirectBytesEmitter<S> | unknown, state?: S): string
[host] ssr (_taut_ssr.mjs) :: function wrapResumableRegion(mountId: string, innerHtml: string, rec: Omit<SsrRegionRecord, "mountId"> & { readonly mountId?: string }, tag?: string): string
[host] storage (_taut_storage.mjs) :: function clipboardReadText(): Promise<{ ok: boolean; value: string }>
[host] storage (_taut_storage.mjs) :: function clipboardWriteText(value: string): Promise<boolean>
[host] storage (_taut_storage.mjs) :: function createVersionedStore<Snap = unknown, Op = unknown>(opts?: VersionedStoreOptions<Snap, Op>): VersionedStore<Snap, Op>
[host] storage (_taut_storage.mjs) :: function indexedRead(db: string, key: string): Promise<StorageReadResult>
[host] storage (_taut_storage.mjs) :: function indexedWrite(db: string, key: string, value: string, remove: boolean): Promise<boolean>
[host] storage (_taut_storage.mjs) :: function localRead(key: string): StorageReadResult
[host] storage (_taut_storage.mjs) :: function localWrite(key: string, value: string, remove: boolean): boolean
[compiler] stream (_taut_stream.mjs) :: const CHAN_ERR_CLOSED: 3
[compiler] stream (_taut_stream.mjs) :: const CHAN_ERR_FULL: 2
[compiler] stream (_taut_stream.mjs) :: const CHAN_ERR_INVALID_CAPACITY: 1
[compiler] stream (_taut_stream.mjs) :: const CHAN_OK: 0
[compiler] stream (_taut_stream.mjs) :: const HUB_ERR_CLOSED: 2
[compiler] stream (_taut_stream.mjs) :: const HUB_ERR_INVALID_CAPACITY: 1
[compiler] stream (_taut_stream.mjs) :: const HUB_OK: 0
[compiler] stream (_taut_stream.mjs) :: const POLICY_DROP_NEWEST: 2
[compiler] stream (_taut_stream.mjs) :: const POLICY_DROP_OLDEST: 1
[compiler] stream (_taut_stream.mjs) :: const POLICY_FAIL: 3
[compiler] stream (_taut_stream.mjs) :: const POLICY_SUSPEND: 0
[compiler] stream (_taut_stream.mjs) :: const STREAM_ERR_CLOSED: 2
[compiler] stream (_taut_stream.mjs) :: const STREAM_ERR_INVALID_ARGUMENT: 1
[compiler] stream (_taut_stream.mjs) :: const STREAM_OK: 0
[compiler] stream (_taut_stream.mjs) :: function chan_bounded_raw(scope: unknown, capacity: number, policy: BackpressurePolicy): ChanCreateResult
[compiler] stream (_taut_stream.mjs) :: function chan_capacity_raw(id: number): number
[compiler] stream (_taut_stream.mjs) :: function chan_close_raw(id: number): void
[compiler] stream (_taut_stream.mjs) :: function chan_dpor_key_raw(id: number): string
[compiler] stream (_taut_stream.mjs) :: function chan_is_closed_raw(id: number): boolean
[compiler] stream (_taut_stream.mjs) :: function chan_len_raw(id: number): number
[compiler] stream (_taut_stream.mjs) :: function chan_recv_wait_raw<T = unknown>(signal: AbortSignal | null | undefined, id: number): Promise<ChanRecvResult<T>>
[compiler] stream (_taut_stream.mjs) :: function chan_send_wait_raw<T>(signal: AbortSignal | null | undefined, id: number, item: T): Promise<ChanSendResult>
[compiler] stream (_taut_stream.mjs) :: function chan_try_recv_raw<T = unknown>(id: number): ChanRecvResult<T>
[compiler] stream (_taut_stream.mjs) :: function chan_try_send_raw<T>(id: number, item: T): ChanSendResult
[compiler] stream (_taut_stream.mjs) :: function feed_active_key_count_raw(feedId: number): number
[compiler] stream (_taut_stream.mjs) :: function feed_close_raw(feedId: number): void
[compiler] stream (_taut_stream.mjs) :: function feed_create_raw(scope: unknown, capacity: number, policy: BackpressurePolicy, onStart?: ((key: string) => void) | null, onStop?: ((key: string) => void) | null): ChanCreateResult
[compiler] stream (_taut_stream.mjs) :: function feed_end_raw(feedId: number, key: string): void
[compiler] stream (_taut_stream.mjs) :: function feed_key_dpor_raw(feedId: number, key: string): string
[compiler] stream (_taut_stream.mjs) :: function feed_producer_start_count_raw(feedId: number, key: string): number
[compiler] stream (_taut_stream.mjs) :: function feed_producer_stop_count_raw(feedId: number, key: string): number
[compiler] stream (_taut_stream.mjs) :: function feed_publish_raw<T>(signal: AbortSignal | null | undefined, feedId: number, key: string, item: T): Promise<ChanSendResult>
[compiler] stream (_taut_stream.mjs) :: function feed_spawn_managed_producer_raw(feedId: number, key: string, runProducer: (signal: AbortSignal) => void | Promise<void>): void
[compiler] stream (_taut_stream.mjs) :: function feed_subscribe_raw(feedId: number, subScope: unknown, key: string, capacityOverride?: number, policyOverride?: BackpressurePolicy): FeedSubResult
[compiler] stream (_taut_stream.mjs) :: function feed_subscriber_count_raw(feedId: number, key: string): number
[compiler] stream (_taut_stream.mjs) :: function feed_unsubscribe_raw(feedId: number, key: string, subId: number): void
[compiler] stream (_taut_stream.mjs) :: function getStreamRuntimeStats(): StreamRuntimeStats
[compiler] stream (_taut_stream.mjs) :: function pubsub_close_raw(pubsubId: number): void
[compiler] stream (_taut_stream.mjs) :: function pubsub_create_raw(scope: unknown): ChanCreateResult
[compiler] stream (_taut_stream.mjs) :: function pubsub_dpor_key_raw(pubsubId: number): string
[compiler] stream (_taut_stream.mjs) :: function pubsub_publish_raw<T>(signal: AbortSignal | null | undefined, pubsubId: number, item: T): Promise<ChanSendResult>
[compiler] stream (_taut_stream.mjs) :: function pubsub_subscribe_raw(pubsubId: number, subScope: unknown, capacity: number, policy: BackpressurePolicy): PubSubSubResult
[compiler] stream (_taut_stream.mjs) :: function pubsub_subscriber_count_raw(pubsubId: number): number
[compiler] stream (_taut_stream.mjs) :: function pubsub_unsubscribe_raw(pubsubId: number, subId: number): void
[compiler] stream (_taut_stream.mjs) :: function stream_batch_window_raw(scope: unknown, upstreamId: number, ms: number, max: number): StreamCreateResult
[compiler] stream (_taut_stream.mjs) :: function stream_close_raw(id: number): void
[compiler] stream (_taut_stream.mjs) :: function stream_collect_raw<T = unknown>(signal: AbortSignal | null | undefined, id: number): Promise<T[]>
[compiler] stream (_taut_stream.mjs) :: function stream_dpor_key_raw(id: number): string
[compiler] stream (_taut_stream.mjs) :: function stream_empty_raw(scope: unknown): StreamCreateResult
[compiler] stream (_taut_stream.mjs) :: function stream_filter_raw<A>(scope: unknown, upstreamId: number, pred: (item: A) => boolean): StreamCreateResult
[compiler] stream (_taut_stream.mjs) :: function stream_from_array_raw<T>(scope: unknown, items: readonly T[]): StreamCreateResult
[compiler] stream (_taut_stream.mjs) :: function stream_from_channel_raw(scope: unknown, chanId: number): StreamCreateResult
[compiler] stream (_taut_stream.mjs) :: function stream_map_raw<A, B>(scope: unknown, upstreamId: number, f: (item: A) => B): StreamCreateResult
[compiler] stream (_taut_stream.mjs) :: function stream_merge_attach_raw(scope: unknown, outChanId: number, taskLeft: unknown, taskRight: unknown): StreamCreateResult
[compiler] stream (_taut_stream.mjs) :: function stream_next_raw<T = unknown>(signal: AbortSignal | null | undefined, id: number): Promise<StreamNextResult<T>>
[compiler] stream (_taut_stream.mjs) :: function stream_prepend_one_raw<T>(scope: unknown, firstItem: T, restId: number): StreamCreateResult
[compiler] stream (_taut_stream.mjs) :: function stream_take_raw(scope: unknown, upstreamId: number, n: number): StreamCreateResult
[compiler] stream (_taut_stream.mjs) :: function stream_take_until_raw<A>(scope: unknown, upstreamId: number, pred: (item: A) => boolean): StreamCreateResult
[host] ui (_taut_ui.mjs) :: TautDefect
[host] ui (_taut_ui.mjs) :: function attrEscape(s: unknown): string
[host] ui (_taut_ui.mjs) :: function canonicalKey(value: unknown): string
[host] ui (_taut_ui.mjs) :: function classList(value: string | readonly (string | false | null | undefined)[]): ClassList
[host] ui (_taut_ui.mjs) :: function cloneForEgress<T>(value: T): T
[host] ui (_taut_ui.mjs) :: function createReactApp<S, UM, C = unknown, SM = UM>(controller: TautController<S, UM, C, SM>, viewFn: (state: S) => VNode<UM>, React: ReactLike): () => unknown
[host] ui (_taut_ui.mjs) :: function createTautController<S, UM, C = unknown, R = unknown, SM = UM>(spec: TautControllerSpec<S, UM, C, R, SM>): TautController<S, UM, C, SM>
[host] ui (_taut_ui.mjs) :: function deepEq(a: unknown, b: unknown): boolean
[host] ui (_taut_ui.mjs) :: function el<M = unknown>(tag: string, props?: Record<string, unknown> | null, children?: readonly VNodeChild<M>[] | VNodeChild<M>): VNode<M>
[host] ui (_taut_ui.mjs) :: function empty<M = never>(): VNode<M>
[host] ui (_taut_ui.mjs) :: function foreignEl<M = unknown>(name: string, component: unknown, props?: Record<string, unknown> | null, events?: Record<string, unknown> | null, opts?: ForeignElOpts | null, children?: readonly VNodeChild<M>[] | VNodeChild<M>): VNode<M>
[host] ui (_taut_ui.mjs) :: function frag<M = unknown>(children: readonly VNodeChild<M>[] | VNodeChild<M>): VNode<M>
[host] ui (_taut_ui.mjs) :: function htmlEscape(s: unknown): string
[host] ui (_taut_ui.mjs) :: function keyedList<T, M = unknown>(items: readonly T[], keyFn: (item: T, index: number) => string | number | bigint | boolean | object, renderFn: (item: T, index: number) => VNode<M>): VNode<M>
[host] ui (_taut_ui.mjs) :: function mapView<A, B>(vnode: VNode<A>, fn: (msg: A) => B): VNode<B>
[host] ui (_taut_ui.mjs) :: function renderToHtmlString<M = unknown>(vnode: VNodeChild<M>): string
[host] ui (_taut_ui.mjs) :: function renderToReact<M = unknown>(vnode: VNodeChild<M>, dispatch: (msg: M) => void, React: Pick<ReactLike, "Fragment" | "createElement" | "memo">, scope?: UiScope | null): unknown
[host] ui (_taut_ui.mjs) :: function text<M = never>(value: unknown): VNode<M>
[host] ui (_taut_ui.mjs) :: function urlVal(value: string): Url
