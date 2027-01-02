// Strict TypeScript declarations for `_taut_dom.mjs` (Native Direct Block-DOM Runtime).

export interface ClassListLike {
  readonly _c: 1;
  readonly value: string;
}

export interface UrlLike {
  readonly _u: 1;
  readonly value: string;
}

export interface DomBlock<S = unknown, UM = unknown> {
  readonly el?: Node | null;
  readonly nodes?: readonly Node[];
  _item?: S;
  _idx?: number;
  create?(
    rootEl: Element | null | undefined,
    dispatch: (msg: UM) => void,
    anchor?: Node | null,
  ): Node | readonly Node[] | void;
  patch?(state: S, index?: number): void;
  destroy?(): void;
}

export type BlockReturn<S = unknown, UM = unknown> = DomBlock<S, UM> | Node | DocumentFragment;

export interface CondSlot<B = BlockReturn<unknown>> {
  i?: number;
  b?: B | null | 0;
  n?: Node[] | 0;
}

export interface ForeignElementHandle {
  readonly el: HTMLElement;
  update(
    props?: Record<string, unknown> | null,
    attrs?: Record<string, unknown> | null,
    events?: Record<string, EventListener | null | undefined> | null,
  ): void;
  destroy(): void;
}

export interface ForeignSurfaceScope {
  readonly signal: AbortSignal;
  readonly aborted: boolean;
  onExit(fn: () => void): void;
}

export interface ForeignSurfaceHandle<Snap = unknown> {
  update?(snapshot: Snap): void;
  dispose?(): void;
}

export interface ForeignSurfaceSpec<Snap = unknown, Msg = unknown, H = ForeignSurfaceHandle<Snap> | (() => void) | void> {
  mount(el: Element, snapshot: Snap, dispatch: (msg: Msg) => void, scope: ForeignSurfaceScope): H;
  update?(handle: H, snapshot: Snap): void;
  dispose?(handle: H): void;
}

export interface MountedForeignSurface<Snap = unknown> {
  readonly el: Element;
  readonly scope: ForeignSurfaceScope;
  update(nextSnapshot: Snap): void;
  dispose(): void;
  destroy(): void;
}

export interface DirectControllerLike<S = unknown, UM = unknown> {
  getSnapshot(): { readonly state: S; readonly revision: number };
  subscribe(listener: () => void): () => void;
  dispatch(msg: UM): void;
  mount?(): void;
  unmount?(): void;
  start?(): void;
  pause?(): void;
  destroy?(): void;
}

export type DirectBlockFactory<S = unknown, UM = unknown> =
  | ((rootEl: Element, dispatch: (msg: UM) => void, initialState: S) => BlockReturn<S, UM>)
  | DomBlock<S, UM>;

export interface MountedDirectApp {
  patch(): void;
  destroy(): void;
}

export type WidgetEmit = (eventName: string, detail?: unknown) => void;

export interface WidgetAppSpec<S = unknown, UM = unknown, Flags = Record<string, unknown>> {
  createController(flags: Flags, emit: WidgetEmit, host: HTMLElement): DirectControllerLike<S, UM>;
  blockFactory: DirectBlockFactory<S, UM>;
}

export interface WidgetSpec<S = unknown, UM = unknown, Flags = Record<string, unknown>> {
  readonly observedAttributes?: readonly string[];
  readonly props?: readonly string[];
  parseAttrs?(raw: Record<string, unknown>, host: HTMLElement): Flags;
  createController?(flags: Flags, emit: WidgetEmit, host: HTMLElement): DirectControllerLike<S, UM>;
  blockFactory?: DirectBlockFactory<S, UM>;
  readonly app?: WidgetAppSpec<S, UM, Flags>;
}

export type DragAxis = "x" | "y" | "both" | "X" | "Y" | "Both";

/** 0 when `args` are those of the last patch, `prev`. Otherwise a number that changes when a form field is set. */
export declare function patchSame(prev: readonly unknown[] | undefined, args: readonly unknown[]): number;

export declare function tpl(html: string): () => DocumentFragment;
export declare function elNS(ns: string, tag: string): Element;
export declare function patchText(node: Node, val: unknown): void;
export declare function patchAttr(el: Element, name: string, val: unknown): void;
export declare function patchProp(el: Element, name: string, val: unknown): void;
export declare function patchBoolAttr(el: Element, name: string, val: unknown): void;
export declare function patchClass(
  el: Element,
  val: string | ClassListLike | readonly (string | false | null | undefined)[] | null | undefined,
): void;
export declare function patchStyleVars(el: HTMLElement | SVGElement, vars: Record<string, string | number | null | undefined> | null | undefined): void;
export declare function patchInputDraft(el: HTMLInputElement | HTMLTextAreaElement, defaultVal: unknown, resetRev: unknown): void;
export declare function patchInputModel(el: HTMLInputElement | HTMLTextAreaElement, val: unknown): void;
export declare function patchKeyed<T, B extends BlockReturn<T> = BlockReturn<T>>(
  parent: Element,
  anchor: Node | null | undefined,
  stateMap: Map<string, B>,
  nextItems: readonly T[],
  keyFn: (item: T, index: number) => unknown,
  createRow: (item: T, index: number) => B,
  patchRow?: (block: B, item: T, index: number) => void,
): void;
export declare function patchKeyedSelect<T, B extends BlockReturn<T> = BlockReturn<T>>(
  stateMap: Map<string, B>,
  prevSelKey: unknown,
  nextSelKey: unknown,
  patchRow?: (block: B, item: T, index: number) => void,
): number;
export declare function patchCond<B extends BlockReturn<unknown> = BlockReturn<unknown>>(
  parent: Element,
  anchor: Node | null | undefined,
  slot: CondSlot<B>,
  branchIdx: number,
  factories: readonly (((parent: Element, anchor: Node | null | undefined) => B) | null | undefined)[],
): B | null | 0;
export declare function delegate(
  rootEl: Element,
  eventName: string,
  handler: (event: Event, target: EventTarget | null) => void,
  targetEl?: Element,
): () => void;
export declare function bindGestureDrag(
  el: HTMLElement | SVGElement,
  axis: DragAxis,
  cssVar: string,
  onDropMsg: (delta: number | { readonly dx: number; readonly dy: number }) => void,
): () => void;
export declare function mountForeignElement(
  tagName: string,
  props?: Record<string, unknown> | null,
  attrs?: Record<string, unknown> | null,
  events?: Record<string, EventListener | null | undefined> | null,
): ForeignElementHandle;
export declare function mountForeignSurface<Snap = unknown, Msg = unknown, H = ForeignSurfaceHandle<Snap> | (() => void) | void>(
  el: Element,
  spec: ForeignSurfaceSpec<Snap, Msg, H>,
  snapshot: Snap,
  dispatch?: (msg: Msg) => void,
): MountedForeignSurface<Snap>;
export declare function mountDirect<S = unknown, UM = unknown>(
  rootEl: Element,
  controller: DirectControllerLike<S, UM>,
  blockFactory: DirectBlockFactory<S, UM>,
): MountedDirectApp;
export declare function defineWidget<S = unknown, UM = unknown, Flags = Record<string, unknown>>(
  tagName: string,
  spec: WidgetSpec<S, UM, Flags>,
): CustomElementConstructor;
