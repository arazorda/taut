# Taut Runtime Units & Exports Grep Index (auto-generated from std/manifest.json + std/runtime/*.d.ts)
# Format: [<class:host|compiler|sim>] <unit_id> (<specifier>) :: <export_signature>

[compiler] async (_taut_async.mjs) :: FiberContext
[compiler] async (_taut_async.mjs) :: TautDefect
[compiler] async (_taut_async.mjs) :: TautInterruptError
[compiler] async (_taut_async.mjs) :: TautTimeoutError
[compiler] async (_taut_async.mjs) :: TautTransientFail
[compiler] async (_taut_async.mjs) :: _ctxExtend
[compiler] async (_taut_async.mjs) :: _tautBox
[compiler] async (_taut_async.mjs) :: _tautUnbox
[compiler] async (_taut_async.mjs) :: runAsync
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
[compiler] core (_runtime.mjs) :: _EMPTY_DETAILS
[compiler] core (_runtime.mjs) :: _EmptyDet
[compiler] core (_runtime.mjs) :: _Err
[compiler] core (_runtime.mjs) :: _ErrObj
[compiler] core (_runtime.mjs) :: _Fail
[compiler] core (_runtime.mjs) :: _JNum
[compiler] core (_runtime.mjs) :: _Ok
[compiler] core (_runtime.mjs) :: _POW10
[compiler] core (_runtime.mjs) :: _TagObj
[compiler] core (_runtime.mjs) :: _TagValObj
[compiler] core (_runtime.mjs) :: _TagValsObj
[compiler] core (_runtime.mjs) :: _TautTrap
[compiler] core (_runtime.mjs) :: _WD
[compiler] core (_runtime.mjs) :: _WD_OOB
[compiler] core (_runtime.mjs) :: _arrAll
[compiler] core (_runtime.mjs) :: _arrAny
[compiler] core (_runtime.mjs) :: _arrConcat
[compiler] core (_runtime.mjs) :: _arrContains
[compiler] core (_runtime.mjs) :: _arrCountBy
[compiler] core (_runtime.mjs) :: _arrFilter
[compiler] core (_runtime.mjs) :: _arrFold
[compiler] core (_runtime.mjs) :: _arrGet
[compiler] core (_runtime.mjs) :: _arrIsEmpty
[compiler] core (_runtime.mjs) :: _arrLen
[compiler] core (_runtime.mjs) :: _arrMap
[compiler] core (_runtime.mjs) :: _arrPrefixSumBy
[compiler] core (_runtime.mjs) :: _arrPush
[compiler] core (_runtime.mjs) :: _arrSet
[compiler] core (_runtime.mjs) :: _arrSlice
[compiler] core (_runtime.mjs) :: _arrSumBy
[compiler] core (_runtime.mjs) :: _arrTryMap
[compiler] core (_runtime.mjs) :: _arrayBuild
[compiler] core (_runtime.mjs) :: _bfCap
[compiler] core (_runtime.mjs) :: _bfDec
[compiler] core (_runtime.mjs) :: _bfEnum
[compiler] core (_runtime.mjs) :: _bfInv
[compiler] core (_runtime.mjs) :: _bfMiss
[compiler] core (_runtime.mjs) :: _bfNum
[compiler] core (_runtime.mjs) :: _bfPre
[compiler] core (_runtime.mjs) :: _bfProto
[compiler] core (_runtime.mjs) :: _bfRange
[compiler] core (_runtime.mjs) :: _bfSparse
[compiler] core (_runtime.mjs) :: _bfType
[compiler] core (_runtime.mjs) :: _bigDiv
[compiler] core (_runtime.mjs) :: _bigDivEuclid
[compiler] core (_runtime.mjs) :: _bigRem
[compiler] core (_runtime.mjs) :: _bigRemEuclid
[compiler] core (_runtime.mjs) :: _cAdd
[compiler] core (_runtime.mjs) :: _cArrContains
[compiler] core (_runtime.mjs) :: _cArrContainsOp
[compiler] core (_runtime.mjs) :: _cArrGet
[compiler] core (_runtime.mjs) :: _cArrSet
[compiler] core (_runtime.mjs) :: _cArrSlice
[compiler] core (_runtime.mjs) :: _cBigDiv
[compiler] core (_runtime.mjs) :: _cBigDivEuclid
[compiler] core (_runtime.mjs) :: _cBigRem
[compiler] core (_runtime.mjs) :: _cBigRemEuclid
[compiler] core (_runtime.mjs) :: _cDecDiv
[compiler] core (_runtime.mjs) :: _cDecMul
[compiler] core (_runtime.mjs) :: _cDecMulInt
[compiler] core (_runtime.mjs) :: _cDecRescale
[compiler] core (_runtime.mjs) :: _cDiv
[compiler] core (_runtime.mjs) :: _cEq
[compiler] core (_runtime.mjs) :: _cEqOp
[compiler] core (_runtime.mjs) :: _cIntDiv
[compiler] core (_runtime.mjs) :: _cIntDivEuclid
[compiler] core (_runtime.mjs) :: _cIntRem
[compiler] core (_runtime.mjs) :: _cIntRemEuclid
[compiler] core (_runtime.mjs) :: _cMul
[compiler] core (_runtime.mjs) :: _cNeg
[compiler] core (_runtime.mjs) :: _cPrefixSumBy
[compiler] core (_runtime.mjs) :: _cRem
[compiler] core (_runtime.mjs) :: _cSub
[compiler] core (_runtime.mjs) :: _cSumBy
[compiler] core (_runtime.mjs) :: _cW32Add
[compiler] core (_runtime.mjs) :: _cW32BigDiv
[compiler] core (_runtime.mjs) :: _cW32BigRem
[compiler] core (_runtime.mjs) :: _cW32Div
[compiler] core (_runtime.mjs) :: _cW32Mul
[compiler] core (_runtime.mjs) :: _cW32Neg
[compiler] core (_runtime.mjs) :: _cW32Rem
[compiler] core (_runtime.mjs) :: _cW32Sub
[compiler] core (_runtime.mjs) :: _d53Add
[compiler] core (_runtime.mjs) :: _d53Div
[compiler] core (_runtime.mjs) :: _d53Fmt
[compiler] core (_runtime.mjs) :: _d53FromBig
[compiler] core (_runtime.mjs) :: _d53FromInt
[compiler] core (_runtime.mjs) :: _d53Mul
[compiler] core (_runtime.mjs) :: _d53MulHalfEven
[compiler] core (_runtime.mjs) :: _d53MulInt
[compiler] core (_runtime.mjs) :: _d53Neg
[compiler] core (_runtime.mjs) :: _d53Rescale
[compiler] core (_runtime.mjs) :: _d53Sub
[compiler] core (_runtime.mjs) :: _dBigAdd
[compiler] core (_runtime.mjs) :: _dBigDiv
[compiler] core (_runtime.mjs) :: _dBigFmt
[compiler] core (_runtime.mjs) :: _dBigFromInt
[compiler] core (_runtime.mjs) :: _dBigMul
[compiler] core (_runtime.mjs) :: _dBigMulInt
[compiler] core (_runtime.mjs) :: _dBigNeg
[compiler] core (_runtime.mjs) :: _dBigRescale
[compiler] core (_runtime.mjs) :: _dBigSub
[compiler] core (_runtime.mjs) :: _dbgAny
[compiler] core (_runtime.mjs) :: _dbgF64
[compiler] core (_runtime.mjs) :: _dbgStr
[compiler] core (_runtime.mjs) :: _finiteFloat
[compiler] core (_runtime.mjs) :: _float64TotalCmp
[compiler] core (_runtime.mjs) :: _fmtDec53
[compiler] core (_runtime.mjs) :: _fmtDecBig
[compiler] core (_runtime.mjs) :: _i32Add
[compiler] core (_runtime.mjs) :: _i32Div
[compiler] core (_runtime.mjs) :: _i32DivEuclid
[compiler] core (_runtime.mjs) :: _i32Mul
[compiler] core (_runtime.mjs) :: _i32Neg
[compiler] core (_runtime.mjs) :: _i32Rem
[compiler] core (_runtime.mjs) :: _i32RemEuclid
[compiler] core (_runtime.mjs) :: _i32Sub
[compiler] core (_runtime.mjs) :: _i53Add
[compiler] core (_runtime.mjs) :: _i53Div
[compiler] core (_runtime.mjs) :: _i53DivEuclid
[compiler] core (_runtime.mjs) :: _i53Mul
[compiler] core (_runtime.mjs) :: _i53Neg
[compiler] core (_runtime.mjs) :: _i53Rem
[compiler] core (_runtime.mjs) :: _i53RemEuclid
[compiler] core (_runtime.mjs) :: _i53Sub
[compiler] core (_runtime.mjs) :: _inBigInt
[compiler] core (_runtime.mjs) :: _inBool
[compiler] core (_runtime.mjs) :: _inDec53
[compiler] core (_runtime.mjs) :: _inDecBig
[compiler] core (_runtime.mjs) :: _inFloat
[compiler] core (_runtime.mjs) :: _inInt
[compiler] core (_runtime.mjs) :: _inInt32
[compiler] core (_runtime.mjs) :: _inSchema
[compiler] core (_runtime.mjs) :: _inText
[compiler] core (_runtime.mjs) :: _jsonDecodeFail
[compiler] core (_runtime.mjs) :: _jsonParseBounded
[compiler] core (_runtime.mjs) :: _outSchema
[compiler] core (_runtime.mjs) :: _pow10Big
[compiler] core (_runtime.mjs) :: _roundBigDiv
[compiler] core (_runtime.mjs) :: _roundSafeDiv
[compiler] core (_runtime.mjs) :: _tautEq
[compiler] core (_runtime.mjs) :: _textCompareScalar
[compiler] core (_runtime.mjs) :: _textCompareUtf16
[compiler] core (_runtime.mjs) :: _textConcat
[compiler] core (_runtime.mjs) :: _textIsEmpty
[compiler] core (_runtime.mjs) :: _textScalarCount
[compiler] core (_runtime.mjs) :: _textUtf16Len
[compiler] core (_runtime.mjs) :: _textUtf8ByteLen
[compiler] core (_runtime.mjs) :: _toBndErr
[compiler] core (_runtime.mjs) :: _trapArrayMaxLen
[compiler] core (_runtime.mjs) :: _trapBound
[compiler] core (_runtime.mjs) :: _trapBuilderFinished
[compiler] core (_runtime.mjs) :: _trapDecimalOverflow
[compiler] core (_runtime.mjs) :: _trapDivByZero
[compiler] core (_runtime.mjs) :: _trapDomDec
[compiler] core (_runtime.mjs) :: _trapDomInt
[compiler] core (_runtime.mjs) :: _trapDomInt32
[compiler] core (_runtime.mjs) :: _trapIndex
[compiler] core (_runtime.mjs) :: _trapInt32Overflow
[compiler] core (_runtime.mjs) :: _trapIntOverflow
[compiler] core (_runtime.mjs) :: _trapInvariant
[compiler] core (_runtime.mjs) :: _trapLoopInvariant
[compiler] core (_runtime.mjs) :: _trapOverflow
[compiler] core (_runtime.mjs) :: _trapPostcondition
[compiler] core (_runtime.mjs) :: _trapPrecondition
[compiler] core (_runtime.mjs) :: _trapUnreachable
[compiler] core (_runtime.mjs) :: _w32Add
[compiler] core (_runtime.mjs) :: _w32And
[compiler] core (_runtime.mjs) :: _w32Div
[compiler] core (_runtime.mjs) :: _w32Mul
[compiler] core (_runtime.mjs) :: _w32Neg
[compiler] core (_runtime.mjs) :: _w32Not
[compiler] core (_runtime.mjs) :: _w32Or
[compiler] core (_runtime.mjs) :: _w32Rem
[compiler] core (_runtime.mjs) :: _w32Shl
[compiler] core (_runtime.mjs) :: _w32Shr
[compiler] core (_runtime.mjs) :: _w32Sub
[compiler] core (_runtime.mjs) :: _w32Ushr
[compiler] core (_runtime.mjs) :: _w32Xor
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
[compiler] services (_taut_services.mjs) :: DEFAULT_HISTOGRAM_BOUNDS
[compiler] services (_taut_services.mjs) :: advanceSimClock
[compiler] services (_taut_services.mjs) :: attachSimEnv
[compiler] services (_taut_services.mjs) :: base64urlDecodeBytes
[compiler] services (_taut_services.mjs) :: base64urlEncodeBytes
[compiler] services (_taut_services.mjs) :: bindSimContext
[compiler] services (_taut_services.mjs) :: clearJwksCache
[compiler] services (_taut_services.mjs) :: config_extract_ok
[compiler] services (_taut_services.mjs) :: config_validate_raw
[compiler] services (_taut_services.mjs) :: configureLiveMetrics
[compiler] services (_taut_services.mjs) :: configureLogging
[compiler] services (_taut_services.mjs) :: configureMetrics
[compiler] services (_taut_services.mjs) :: configureTracing
[compiler] services (_taut_services.mjs) :: createSimEnv
[compiler] services (_taut_services.mjs) :: createTelSpanContext
[compiler] services (_taut_services.mjs) :: createXoshiro128StarStar
[compiler] services (_taut_services.mjs) :: crypto_base64url_decode
[compiler] services (_taut_services.mjs) :: crypto_base64url_decode_raw
[compiler] services (_taut_services.mjs) :: crypto_base64url_encode
[compiler] services (_taut_services.mjs) :: crypto_equal_constant_time
[compiler] services (_taut_services.mjs) :: decodeConfigJs
[compiler] services (_taut_services.mjs) :: equalConstantTimeBytes
[compiler] services (_taut_services.mjs) :: flushLogsAsync
[compiler] services (_taut_services.mjs) :: flushMetricsAsync
[compiler] services (_taut_services.mjs) :: flushTelemetryAsync
[compiler] services (_taut_services.mjs) :: flushTraceAsync
[compiler] services (_taut_services.mjs) :: format_uuid_v4
[compiler] services (_taut_services.mjs) :: format_uuid_v4_raw
[compiler] services (_taut_services.mjs) :: format_uuid_v7
[compiler] services (_taut_services.mjs) :: format_uuid_v7_raw
[compiler] services (_taut_services.mjs) :: generateRsaKeyPair
[compiler] services (_taut_services.mjs) :: getJwksFetchCount
[compiler] services (_taut_services.mjs) :: getLiveMetrics
[compiler] services (_taut_services.mjs) :: getLiveMetricsSnapshot
[compiler] services (_taut_services.mjs) :: getLogStats
[compiler] services (_taut_services.mjs) :: getMetricsStats
[compiler] services (_taut_services.mjs) :: getSimEnv
[compiler] services (_taut_services.mjs) :: getSimLogs
[compiler] services (_taut_services.mjs) :: getSimMetrics
[compiler] services (_taut_services.mjs) :: getSimMetricsSnapshot
[compiler] services (_taut_services.mjs) :: getSimSpans
[compiler] services (_taut_services.mjs) :: getTraceDropCount
[compiler] services (_taut_services.mjs) :: getTraceStats
[compiler] services (_taut_services.mjs) :: isTracingSuppressed
[compiler] services (_taut_services.mjs) :: live_clock_monotonic
[compiler] services (_taut_services.mjs) :: live_clock_now
[compiler] services (_taut_services.mjs) :: live_config_snapshot
[compiler] services (_taut_services.mjs) :: live_crypto_hmac_sha256
[compiler] services (_taut_services.mjs) :: live_crypto_jwt_sign_hs256_raw
[compiler] services (_taut_services.mjs) :: live_crypto_jwt_verify_hs256_raw
[compiler] services (_taut_services.mjs) :: live_crypto_jwt_verify_jwks_raw
[compiler] services (_taut_services.mjs) :: live_crypto_jwt_verify_rs256_jwk_raw
[compiler] services (_taut_services.mjs) :: live_crypto_sha256
[compiler] services (_taut_services.mjs) :: live_log_emit
[compiler] services (_taut_services.mjs) :: live_log_enabled
[compiler] services (_taut_services.mjs) :: live_log_flush
[compiler] services (_taut_services.mjs) :: live_log_flush_async
[compiler] services (_taut_services.mjs) :: live_metrics_counter_inc
[compiler] services (_taut_services.mjs) :: live_metrics_flush
[compiler] services (_taut_services.mjs) :: live_metrics_flush_async
[compiler] services (_taut_services.mjs) :: live_metrics_gauge_set
[compiler] services (_taut_services.mjs) :: live_metrics_get_stats
[compiler] services (_taut_services.mjs) :: live_metrics_histogram_observe
[compiler] services (_taut_services.mjs) :: live_random_bytes
[compiler] services (_taut_services.mjs) :: live_random_bytes_raw
[compiler] services (_taut_services.mjs) :: live_random_int_range
[compiler] services (_taut_services.mjs) :: live_random_int_range_raw
[compiler] services (_taut_services.mjs) :: live_trace_flush
[compiler] services (_taut_services.mjs) :: live_trace_flush_async
[compiler] services (_taut_services.mjs) :: log_cleanup_frame
[compiler] services (_taut_services.mjs) :: log_eval_fields_thunk
[compiler] services (_taut_services.mjs) :: log_pop_active_frame
[compiler] services (_taut_services.mjs) :: log_push_active_frame
[compiler] services (_taut_services.mjs) :: log_stage_frame
[compiler] services (_taut_services.mjs) :: log_take_staged_frame
[compiler] services (_taut_services.mjs) :: metrics_get_stats
[compiler] services (_taut_services.mjs) :: metrics_make_dynamic_label
[compiler] services (_taut_services.mjs) :: metrics_take_last_snapshot
[compiler] services (_taut_services.mjs) :: resetAllSimServices
[compiler] services (_taut_services.mjs) :: resetLiveLogging
[compiler] services (_taut_services.mjs) :: resetLiveMetrics
[compiler] services (_taut_services.mjs) :: resetLiveTracing
[compiler] services (_taut_services.mjs) :: resetSimClock
[compiler] services (_taut_services.mjs) :: resetSimLogs
[compiler] services (_taut_services.mjs) :: resetSimMetrics
[compiler] services (_taut_services.mjs) :: resetSimRandom
[compiler] services (_taut_services.mjs) :: resetSimTraces
[compiler] services (_taut_services.mjs) :: setLiveEnv
[compiler] services (_taut_services.mjs) :: setLiveLogLevel
[compiler] services (_taut_services.mjs) :: setLiveLogSink
[compiler] services (_taut_services.mjs) :: setLiveLogWriter
[compiler] services (_taut_services.mjs) :: setLiveSpanSink
[compiler] services (_taut_services.mjs) :: setSimClock
[compiler] services (_taut_services.mjs) :: setSimConfig
[compiler] services (_taut_services.mjs) :: setSimJwks
[compiler] services (_taut_services.mjs) :: setSimLogLevel
[compiler] services (_taut_services.mjs) :: signJwtHs256
[compiler] services (_taut_services.mjs) :: signJwtRs256
[compiler] services (_taut_services.mjs) :: sim_clock_monotonic
[compiler] services (_taut_services.mjs) :: sim_clock_now
[compiler] services (_taut_services.mjs) :: sim_config_snapshot
[compiler] services (_taut_services.mjs) :: sim_crypto_hmac_sha256
[compiler] services (_taut_services.mjs) :: sim_crypto_jwt_sign_hs256_raw
[compiler] services (_taut_services.mjs) :: sim_crypto_jwt_verify_hs256_raw
[compiler] services (_taut_services.mjs) :: sim_crypto_jwt_verify_jwks_raw
[compiler] services (_taut_services.mjs) :: sim_crypto_jwt_verify_rs256_jwk_raw
[compiler] services (_taut_services.mjs) :: sim_crypto_sha256
[compiler] services (_taut_services.mjs) :: sim_log_emit
[compiler] services (_taut_services.mjs) :: sim_log_enabled
[compiler] services (_taut_services.mjs) :: sim_metrics_counter_inc
[compiler] services (_taut_services.mjs) :: sim_metrics_flush
[compiler] services (_taut_services.mjs) :: sim_metrics_flush_async
[compiler] services (_taut_services.mjs) :: sim_metrics_gauge_set
[compiler] services (_taut_services.mjs) :: sim_metrics_get_stats
[compiler] services (_taut_services.mjs) :: sim_metrics_histogram_observe
[compiler] services (_taut_services.mjs) :: sim_random_bytes
[compiler] services (_taut_services.mjs) :: sim_random_bytes_raw
[compiler] services (_taut_services.mjs) :: sim_random_int_range
[compiler] services (_taut_services.mjs) :: sim_random_int_range_raw
[compiler] services (_taut_services.mjs) :: spanTimesToUnixNanoStrings
[compiler] services (_taut_services.mjs) :: trace_begin_active_span
[compiler] services (_taut_services.mjs) :: trace_begin_active_span_opts
[compiler] services (_taut_services.mjs) :: trace_bind_scope_span
[compiler] services (_taut_services.mjs) :: trace_bind_scope_suppressed
[compiler] services (_taut_services.mjs) :: trace_claim_guard_close
[compiler] services (_taut_services.mjs) :: trace_clear_staged_exit_cause
[compiler] services (_taut_services.mjs) :: trace_create_live_tracer
[compiler] services (_taut_services.mjs) :: trace_create_live_tracer_state
[compiler] services (_taut_services.mjs) :: trace_create_sim_tracer
[compiler] services (_taut_services.mjs) :: trace_create_sim_tracer_state
[compiler] services (_taut_services.mjs) :: trace_end_span
[compiler] services (_taut_services.mjs) :: trace_end_span_if_open
[compiler] services (_taut_services.mjs) :: trace_end_span_owned
[compiler] services (_taut_services.mjs) :: trace_end_span_raw
[compiler] services (_taut_services.mjs) :: trace_format_traceparent
[compiler] services (_taut_services.mjs) :: trace_format_traceparent_str
[compiler] services (_taut_services.mjs) :: trace_format_traceparent_with_flags
[compiler] services (_taut_services.mjs) :: trace_guard_handle
[compiler] services (_taut_services.mjs) :: trace_guard_kind
[compiler] services (_taut_services.mjs) :: trace_parse_traceparent_ctx
[compiler] services (_taut_services.mjs) :: trace_pop_active_span_ctx
[compiler] services (_taut_services.mjs) :: trace_pop_parent_hint
[compiler] services (_taut_services.mjs) :: trace_pop_span_opts
[compiler] services (_taut_services.mjs) :: trace_push_parent_hint
[compiler] services (_taut_services.mjs) :: trace_push_span_opts
[compiler] services (_taut_services.mjs) :: trace_record_event
[compiler] services (_taut_services.mjs) :: trace_record_event_owned
[compiler] services (_taut_services.mjs) :: trace_set_active_attr
[compiler] services (_taut_services.mjs) :: trace_stage_exit_cause
[compiler] services (_taut_services.mjs) :: trace_start_child
[compiler] services (_taut_services.mjs) :: trace_start_root
[compiler] services (_taut_services.mjs) :: trace_start_span_owned
[compiler] services (_taut_services.mjs) :: trace_take_active_guard
[compiler] services (_taut_services.mjs) :: trace_take_pending_handle
[compiler] services (_taut_services.mjs) :: withSimEnv
[compiler] services (_taut_services.mjs) :: withSuppressedTracing
[compiler] services (_taut_services.mjs) :: withTelFields
[sim] sim (_taut_sim.mjs) :: SimFiberContext
[sim] sim (_taut_sim.mjs) :: TautDefect
[sim] sim (_taut_sim.mjs) :: TautInterruptError
[sim] sim (_taut_sim.mjs) :: TautTimeoutError
[sim] sim (_taut_sim.mjs) :: TautTransientFail
[sim] sim (_taut_sim.mjs) :: _ctxExtend
[sim] sim (_taut_sim.mjs) :: _tautBox
[sim] sim (_taut_sim.mjs) :: _tautUnbox
[sim] sim (_taut_sim.mjs) :: runSimulation
[sim] sim_e2e (_taut_sim_e2e.mjs) :: const BROWSER_BOUNDARY_EVENTS: readonly BrowserBoundaryEventName[]
[sim] sim_e2e (_taut_sim_e2e.mjs) :: const BROWSER_BOUNDARY_INTERLEAVINGS: readonly (readonly BrowserBoundaryEventName[])[]
[sim] sim_e2e (_taut_sim_e2e.mjs) :: const DEFAULT_CHECKPOINTS: readonly StandardCheckpoint[]
[sim] sim_e2e (_taut_sim_e2e.mjs) :: const DEFAULT_SCENARIOS: readonly StandardScenario[]
[sim] sim_e2e (_taut_sim_e2e.mjs) :: function runInterruptedSim<W = unknown>(opts: InterruptedSimOptions<W>): Promise<InterruptedSimResult<W>>
[sim] sim_e2e (_taut_sim_e2e.mjs) :: function shrinkTrace<T>(trace: readonly T[], fails: (candidate: readonly T[]) => boolean | Promise<boolean>): Promise<T[]>
[compiler] sql (_taut_sql.mjs) :: SQL_ERR_CODE
[compiler] sql (_taut_sql.mjs) :: _testExecUnderQueryOnlyPragma
[compiler] sql (_taut_sql.mjs) :: _testOpenDriverConnection
[compiler] sql (_taut_sql.mjs) :: createDurableObjectSqlStorage
[compiler] sql (_taut_sql.mjs) :: detectSqliteEngine
[compiler] sql (_taut_sql.mjs) :: getAfterCommitDefects
[compiler] sql (_taut_sql.mjs) :: getSimSqlSteps
[compiler] sql (_taut_sql.mjs) :: registerDurableObjectBinding
[compiler] sql (_taut_sql.mjs) :: resetAfterCommitDefects
[compiler] sql (_taut_sql.mjs) :: resetSimSqlSteps
[compiler] sql (_taut_sql.mjs) :: setAfterCommitDefectLogger
[compiler] sql (_taut_sql.mjs) :: setPendingDurableObjectBinding
[compiler] sql (_taut_sql.mjs) :: setPendingFilePath
[compiler] sql (_taut_sql.mjs) :: setPendingSimDbKey
[compiler] sql (_taut_sql.mjs) :: setSimSqlStepListener
[compiler] sql (_taut_sql.mjs) :: setSqlFaultInjector
[compiler] sql (_taut_sql.mjs) :: sha256Hex
[compiler] sql (_taut_sql.mjs) :: sql_close_conn
[compiler] sql (_taut_sql.mjs) :: sql_concat_fragments
[compiler] sql (_taut_sql.mjs) :: sql_concat_params
[compiler] sql (_taut_sql.mjs) :: sql_concat_sql_parts
[compiler] sql (_taut_sql.mjs) :: sql_configure_do_binding
[compiler] sql (_taut_sql.mjs) :: sql_configure_file_path
[compiler] sql (_taut_sql.mjs) :: sql_configure_sim_key
[compiler] sql (_taut_sql.mjs) :: sql_make_db_cap
[compiler] sql (_taut_sql.mjs) :: sql_open_do_pending
[compiler] sql (_taut_sql.mjs) :: sql_open_file_pending
[compiler] sql (_taut_sql.mjs) :: sql_open_memory
[compiler] sql (_taut_sql.mjs) :: sql_open_sim_pending
[compiler] sql (_taut_sql.mjs) :: sql_push_pending_tx
[compiler] sql (_taut_sql.mjs) :: sql_query_read_all
[compiler] sql (_taut_sql.mjs) :: sql_query_read_maybe_one
[compiler] sql (_taut_sql.mjs) :: sql_query_read_one
[compiler] sql (_taut_sql.mjs) :: sql_query_write_all
[compiler] sql (_taut_sql.mjs) :: sql_register_after_commit
[compiler] sql (_taut_sql.mjs) :: sql_rollback_tx_if_open_direct
[compiler] sql (_taut_sql.mjs) :: sql_take_decoded_one
[compiler] sql (_taut_sql.mjs) :: sql_take_decoded_rows
[compiler] sql (_taut_sql.mjs) :: sql_take_pending_tx
[compiler] sql (_taut_sql.mjs) :: unregisterDurableObjectBinding
[compiler] sql (_taut_sql.mjs) :: validateSqlReadFragment
[compiler] sql (_taut_sql.mjs) :: validateSqlReadLiteral
[compiler] sql (_taut_sql.mjs) :: validateSqlReadQuery
[compiler] sql (_taut_sql.mjs) :: validateSqlWriteLiteral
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
[host] storage (_taut_storage.mjs) :: function createVersionedStore<Snap = unknown, Op = unknown>(opts?: VersionedStoreOptions<Snap, Op>): VersionedStore<Snap, Op>
[compiler] stream (_taut_stream.mjs) :: CHAN_ERR_CLOSED
[compiler] stream (_taut_stream.mjs) :: CHAN_ERR_FULL
[compiler] stream (_taut_stream.mjs) :: CHAN_ERR_INVALID_CAPACITY
[compiler] stream (_taut_stream.mjs) :: CHAN_OK
[compiler] stream (_taut_stream.mjs) :: HUB_ERR_CLOSED
[compiler] stream (_taut_stream.mjs) :: HUB_ERR_INVALID_CAPACITY
[compiler] stream (_taut_stream.mjs) :: HUB_OK
[compiler] stream (_taut_stream.mjs) :: POLICY_DROP_NEWEST
[compiler] stream (_taut_stream.mjs) :: POLICY_DROP_OLDEST
[compiler] stream (_taut_stream.mjs) :: POLICY_FAIL
[compiler] stream (_taut_stream.mjs) :: POLICY_SUSPEND
[compiler] stream (_taut_stream.mjs) :: STREAM_ERR_CLOSED
[compiler] stream (_taut_stream.mjs) :: STREAM_ERR_INVALID_ARGUMENT
[compiler] stream (_taut_stream.mjs) :: STREAM_OK
[compiler] stream (_taut_stream.mjs) :: chan_bounded_raw
[compiler] stream (_taut_stream.mjs) :: chan_capacity_raw
[compiler] stream (_taut_stream.mjs) :: chan_close_raw
[compiler] stream (_taut_stream.mjs) :: chan_dpor_key_raw
[compiler] stream (_taut_stream.mjs) :: chan_is_closed_raw
[compiler] stream (_taut_stream.mjs) :: chan_len_raw
[compiler] stream (_taut_stream.mjs) :: chan_recv_wait_raw
[compiler] stream (_taut_stream.mjs) :: chan_send_wait_raw
[compiler] stream (_taut_stream.mjs) :: chan_try_recv_raw
[compiler] stream (_taut_stream.mjs) :: chan_try_send_raw
[compiler] stream (_taut_stream.mjs) :: feed_active_key_count_raw
[compiler] stream (_taut_stream.mjs) :: feed_close_raw
[compiler] stream (_taut_stream.mjs) :: feed_create_raw
[compiler] stream (_taut_stream.mjs) :: feed_end_raw
[compiler] stream (_taut_stream.mjs) :: feed_key_dpor_raw
[compiler] stream (_taut_stream.mjs) :: feed_producer_start_count_raw
[compiler] stream (_taut_stream.mjs) :: feed_producer_stop_count_raw
[compiler] stream (_taut_stream.mjs) :: feed_publish_raw
[compiler] stream (_taut_stream.mjs) :: feed_spawn_managed_producer_raw
[compiler] stream (_taut_stream.mjs) :: feed_subscribe_raw
[compiler] stream (_taut_stream.mjs) :: feed_subscriber_count_raw
[compiler] stream (_taut_stream.mjs) :: feed_unsubscribe_raw
[compiler] stream (_taut_stream.mjs) :: getStreamRuntimeStats
[compiler] stream (_taut_stream.mjs) :: pubsub_close_raw
[compiler] stream (_taut_stream.mjs) :: pubsub_create_raw
[compiler] stream (_taut_stream.mjs) :: pubsub_dpor_key_raw
[compiler] stream (_taut_stream.mjs) :: pubsub_publish_raw
[compiler] stream (_taut_stream.mjs) :: pubsub_subscribe_raw
[compiler] stream (_taut_stream.mjs) :: pubsub_subscriber_count_raw
[compiler] stream (_taut_stream.mjs) :: pubsub_unsubscribe_raw
[compiler] stream (_taut_stream.mjs) :: stream_batch_window_raw
[compiler] stream (_taut_stream.mjs) :: stream_close_raw
[compiler] stream (_taut_stream.mjs) :: stream_collect_raw
[compiler] stream (_taut_stream.mjs) :: stream_dpor_key_raw
[compiler] stream (_taut_stream.mjs) :: stream_empty_raw
[compiler] stream (_taut_stream.mjs) :: stream_filter_raw
[compiler] stream (_taut_stream.mjs) :: stream_from_array_raw
[compiler] stream (_taut_stream.mjs) :: stream_from_channel_raw
[compiler] stream (_taut_stream.mjs) :: stream_map_raw
[compiler] stream (_taut_stream.mjs) :: stream_merge_attach_raw
[compiler] stream (_taut_stream.mjs) :: stream_next_raw
[compiler] stream (_taut_stream.mjs) :: stream_prepend_one_raw
[compiler] stream (_taut_stream.mjs) :: stream_take_raw
[compiler] stream (_taut_stream.mjs) :: stream_take_until_raw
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
