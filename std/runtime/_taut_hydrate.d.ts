// Strict TypeScript declarations for `_taut_hydrate.mjs`
// (Direct Block-DOM Hydration, Moving-Model Reconciliation & Conservative Region-Local Resumability).

import type { BlockReturn, DirectControllerLike, DomBlock } from "./_taut_dom.d.ts";
import type { SsrRegionKind } from "./_taut_ssr.d.ts";

export interface CapturedInputEdit {
  readonly el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  readonly key: string;
  readonly index: number;
  readonly tag: string;
  readonly type: string;
  readonly edited: boolean;
  readonly value: string;
  readonly checked?: boolean;
  readonly selectedIndex?: number;
  readonly selectedValues?: readonly string[];
  readonly selectionStart?: number | null;
  readonly selectionEnd?: number | null;
  readonly wasFocused: boolean;
}

export interface HydrateCursor {
  readonly current: ChildNode | null;
  next(): ChildNode | null;
  claimElement(expectedTag?: string): Element | null;
  claimText(): Text;
  claimComment(prefix?: string): Comment | null;
  enter(el: Element): HydrateCursor;
}

export interface HydratableDomBlock<S = unknown, UM = unknown> extends DomBlock<S, UM> {
  hydrate?(
    rootEl: Element | null | undefined,
    dispatch: (msg: UM) => void,
    initialState: S,
    cursor?: HydrateCursor,
    args?: readonly unknown[],
  ): boolean | Node | readonly Node[] | void;
  _seed?(initialState: S): void;
}

export interface HydrateBlockContext<S = unknown, UM = unknown, SM = unknown> {
  readonly hydrate: true;
  readonly cursor: HydrateCursor;
  readonly rootEl: Element;
  readonly reconciler: MovingModelReconciler<S, UM, SM>;
}

export type HydrateBlockFactory<S = unknown, UM = unknown, SM = unknown> =
  | ((
      rootEl: Element,
      dispatch: (msg: UM) => void,
      initialState: S,
      ctx: HydrateBlockContext<S, UM, SM>,
    ) => HydratableDomBlock<S, UM> | BlockReturn<S, UM>)
  | HydratableDomBlock<S, UM>;

export interface HydrateControllerLike<S = unknown, UM = unknown, SM = unknown>
  extends DirectControllerLike<S, UM> {
  _dispatchServer?(msg: SM): void;
  dispatchServer?(msg: SM): void;
  settle?(msg: SM): void;
  readonly revision?: number;
}

export interface StreamedHolePayload<SM = unknown> {
  readonly holeId: string;
  readonly readMask?: number;
  readonly parentRev?: number;
  readonly serverMsg?: SM;
  readonly html?: string;
  readonly isError?: boolean;
  readonly adopted?: boolean;
}

export type HoleAdoptionDecision = "AdoptHtml" | "PatchFromModel";

export interface AppliedHoleResult {
  readonly holeId: string;
  readonly decision: HoleAdoptionDecision;
  readonly adoptedHtml: boolean;
  readonly discardedStaleHtml: boolean;
  readonly deliveredServerMsg: boolean;
  readonly movedMask: number;
  readonly readMask: number;
  readonly revBeforeMsg: number;
  readonly parentRev: number;
  readonly revAfterMsg: number;
}

export interface MovingModelReconcilerOptions<S = unknown, UM = unknown> {
  readonly initialMovedMask?: number;
  readonly defaultUiWriteMask?: number;
  getWriteMask?(msg: UM, prevState: S, nextState: S): number;
  patch?(): void;
  onAdoptHtml?(holeId: string, html: string, payload: StreamedHolePayload<unknown>): boolean | void;
  onDiscardHtml?(
    holeId: string,
    html: string,
    info: { readonly movedMask: number; readonly readMask: number; readonly revBeforeMsg: number; readonly parentRev: number },
  ): void;
}

export interface MovingModelReconciler<S = unknown, UM = unknown, SM = unknown> {
  readonly rootEl: Element | null;
  readonly controller: HydrateControllerLike<S, UM, SM>;
  readonly movedMask: number;
  readonly rev: number;
  readonly isAdoptingHole: boolean;
  readonly holeLog: readonly AppliedHoleResult[];
  getMovedMask(): number;
  getRevision(): number;
  recordUiMove(writeMask: number): number;
  dispatchUi(msg: UM): void;
  patch: (() => void) | null;
  setAdoptingHole(flag: boolean): void;
  applyHole(payload: StreamedHolePayload<SM>): AppliedHoleResult;
}

export interface HydrateDirectOptions<S = unknown, UM = unknown> extends MovingModelReconcilerOptions<S, UM> {
  readonly initialPatch?: boolean;
  readonly skipPatchDuringAdopt?: boolean;
  readonly attachStream?: boolean;
  onPreHydrationInput?(restored: readonly CapturedInputEdit[], dispatch: (msg: UM) => void): void;
}

export interface HydratedDirectApp<S = unknown, UM = unknown, SM = unknown> {
  readonly rootEl: Element;
  readonly block: HydratableDomBlock<S, UM> | BlockReturn<S, UM> | null;
  readonly reconciler: MovingModelReconciler<S, UM, SM>;
  readonly adoptedInPlace: boolean;
  readonly restoredInputs: readonly CapturedInputEdit[];
  dispatch(msg: UM): void;
  patch(): void;
  applyStreamedHole(payload: StreamedHolePayload<SM>): AppliedHoleResult;
  destroy(): void;
}

export interface ParsedRegionRecord<S = unknown> {
  readonly mountId: string;
  readonly schemaVersion: number;
  readonly codeVersion: string;
  readonly stateJson: string;
  readonly state: S;
  readonly readMask: number;
  readonly eventTable: Record<string, string>;
  readonly moduleRef: string | null;
  readonly kind: SsrRegionKind;
  readonly reason: string;
  readonly scriptEl: HTMLScriptElement;
}

export interface ResumedRegionHandle {
  replay?(event: Event, target: EventTarget | null): void;
  destroy?(): void;
}

export type ResumableRegionModule<S = unknown> =
  | ((mountEl: Element, state: S, record: ParsedRegionRecord<S>) => ResumedRegionHandle | Promise<ResumedRegionHandle> | void)
  | {
      resume?(mountEl: Element, state: S, record: ParsedRegionRecord<S>): ResumedRegionHandle | Promise<ResumedRegionHandle> | void;
      hydrate?(mountEl: Element, state: S, record: ParsedRegionRecord<S>): ResumedRegionHandle | Promise<ResumedRegionHandle> | void;
      default?(mountEl: Element, state: S, record: ParsedRegionRecord<S>): ResumedRegionHandle | Promise<ResumedRegionHandle> | void;
    };

export interface ResumeRegionsOptions {
  loadRegion(
    moduleRef: string | null,
    record: ParsedRegionRecord<unknown>,
    mountEl: Element,
  ): Promise<ResumableRegionModule<unknown>> | ResumableRegionModule<unknown>;
  readonly events?: readonly string[];
  readonly expectedSchemaVersion?: number;
  readonly expectedCodeVersion?: string;
  readonly bootEager?: boolean;
  onVersionMismatch?(field: "schemaVersion" | "codeVersion", record: ParsedRegionRecord<unknown>): boolean | void;
  onError?(error: unknown, mountId: string, record: ParsedRegionRecord<unknown>): void;
}

export interface RegionResumerHandle {
  getLoadedRegions(): Set<string>;
  isResumed(mountId: string): boolean;
  getHandle(mountId: string): ResumedRegionHandle | undefined;
  getRecord(mountId: string): ParsedRegionRecord<unknown> | null;
  resume(mountId: string): Promise<ResumedRegionHandle | null>;
  destroy(): void;
}

export declare function capturePreHydrationInputs(rootEl: Element): CapturedInputEdit[];
export declare function restorePreHydrationInputs(
  rootEl: Element,
  captured: readonly CapturedInputEdit[],
): CapturedInputEdit[];
export declare function hydrateCursor(parent: Element | null): HydrateCursor;
export declare function swapHoleHtml(rootEl: Element | null, holeId: string, html: string): boolean;
export declare function createMovingModelReconciler<S = unknown, UM = unknown, SM = unknown>(
  rootEl: Element | null,
  controller: HydrateControllerLike<S, UM, SM>,
  opts?: MovingModelReconcilerOptions<S, UM>,
): MovingModelReconciler<S, UM, SM>;
export declare function applyStreamedHole<S = unknown, UM = unknown, SM = unknown>(
  reconciler: MovingModelReconciler<S, UM, SM>,
  payload: StreamedHolePayload<SM>,
): AppliedHoleResult;
export declare function hydrateDirect<S = unknown, UM = unknown, SM = unknown>(
  rootEl: Element,
  controller: HydrateControllerLike<S, UM, SM>,
  blockFactory: HydrateBlockFactory<S, UM, SM>,
  opts?: HydrateDirectOptions<S, UM>,
): HydratedDirectApp<S, UM, SM>;
export declare function readRegionRecord<S = unknown>(
  rootEl: Document | Element | null,
  mountId: string,
): ParsedRegionRecord<S> | null;
export declare function resumeRegions(
  rootEl: Document | Element,
  opts: ResumeRegionsOptions,
): RegionResumerHandle;
