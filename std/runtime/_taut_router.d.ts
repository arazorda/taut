// Strict TypeScript declarations for `_taut_router.mjs` (Baseline 2026 Navigation API + History/Hash Fallback).

export type RouterMode = "auto" | "navigation" | "history" | "hash";
export type ResolvedRouterMode = "navigation" | "history" | "hash" | "memory";
export type NavigateSource = "push" | "replace" | "pop" | "navigation" | "hash";

export interface NavigateInfo {
  readonly mode: ResolvedRouterMode;
  readonly source: NavigateSource;
}

export interface RouterOptions {
  readonly mode?: RouterMode;
  readonly basePath?: string;
  readonly onNavigate?: (path: string, info: NavigateInfo) => void;
}

export interface TautRouter {
  readonly mode: ResolvedRouterMode;
  currentPath(): string;
  push(path: string): void;
  replace(path: string): void;
  destroy(): void;
}

export declare function createRouter(opts?: RouterOptions): TautRouter;

export declare function browserPath(): string;
export declare function browserOrigin(): string;
export declare function browserNavigate(action: "push" | "replace" | "back" | "forward", path: string): boolean;
