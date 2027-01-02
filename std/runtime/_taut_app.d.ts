// Strict TypeScript declarations for `_taut_app.mjs` (browser side of the optional `app` roles).

export interface AppHost<State, UiMsg, ServerMsg> {
  state(): State;
  ui(msg: UiMsg): void;
  server(msg: ServerMsg): void;
  /** `need` is what `load` was asked for when it failed. */
  defect(error: unknown, cmd?: undefined, need?: unknown): void;
  run<T>(fn: (ctx: unknown) => Promise<T>, signal: AbortSignal): Promise<T>;
}

export interface AppRole {
  /** Call after every state change. */
  sync(): void;
  stop(): void;
}

export interface KeyPress {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly typing: boolean;
}

export interface Signal {
  readonly text: string;
  readonly flag: boolean;
  readonly number: number;
  readonly press: KeyPress;
}

export interface Sub<Msg> {
  readonly key: string;
  readonly kind: string;
  readonly arg: string;
  readonly on_signal: (signal: Signal) => Msg;
}

export interface AppRoute<State, UiMsg> {
  /** The message for an address, or nothing when the address does not belong to the app. */
  readonly enter: (url: string) => readonly UiMsg[];
  readonly address: (state: State) => string;
  readonly title: (state: State) => string;
}

export function appNeeds<State, UiMsg, ServerMsg, Need>(
  host: AppHost<State, UiMsg, ServerMsg>,
  needs: (state: State) => readonly Need[],
  load: (...args: readonly unknown[]) => ServerMsg | Promise<ServerMsg>,
  hasCtx: boolean,
): AppRole;

export function appSubs<State, UiMsg, ServerMsg>(
  host: AppHost<State, UiMsg, ServerMsg>,
  subscriptions: (state: State) => readonly Sub<ServerMsg>[],
): AppRole;

export function appRoute<State, UiMsg, ServerMsg>(
  host: AppHost<State, UiMsg, ServerMsg>,
  route: AppRoute<State, UiMsg>,
): AppRole;

export interface PickedFile {
  readonly id: string;
  readonly name: string;
  readonly media_type: string;
  readonly size: number;
}
export function pickedFiles(input: HTMLInputElement): PickedFile[];
export function patchModal(el: HTMLDialogElement, open: boolean): void;
export declare const patchFocus: (el: HTMLElement, on: boolean) => void;
export declare const selectOnFocus: (el: HTMLInputElement | HTMLTextAreaElement) => void;
export function patchActive(el: Element, name: string, id: string): void;
export function pressedKey(event: KeyboardEvent, el: HTMLElement): string;

/** What makes the block of a view. */
export type MakeBlock = () => unknown;
/** A view marked `@lazy`, whose code `get` returns or loads. */
export function lazyView(name: string, get: () => MakeBlock | Promise<MakeBlock>): MakeBlock;
/** Runs `start` once the code of the lazy views in `names`, which are separated by spaces, is there. */
export function startWithViews(names: string | undefined, start: () => void): void;
