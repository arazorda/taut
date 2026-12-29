// Strict TypeScript declarations for `_taut_sim_e2e.mjs`
// (RFC-0001 §9.3 Interrupted-Execution & Deploy-Skew Simulation Harness).

export type StandardCheckpoint =
  | "intent_persisted"
  | "request_submitted"
  | "provider_accepted"
  | "server_committed"
  | "response_received";

export type StandardScenario =
  | "fresh_reload"
  | "concurrent_tab_distinct_opkey"
  | "delayed_earlier_reply"
  | "deploy_skew_prev_client_new_server"
  | "account_switch"
  | "cleared_browser_storage"
  | "browser_boundary_events";

export type BrowserBoundaryEventName =
  | "CompositionStarted"
  | "DraftChanged"
  | "RemoteRefreshCompleted"
  | "CompositionCommitted";

export interface SimStep {
  readonly kind: "checkpoint" | "scenario" | "browser_boundary" | "reconcile";
  readonly name: string;
  readonly index?: number;
  readonly scenario?: string;
  readonly interleaving?: number;
  readonly atCheckpoint?: string;
  readonly afterScenario?: string;
}

export interface SimStepContext {
  readonly stepIndex: number;
  readonly step: SimStep;
  readonly trace: readonly SimStep[];
  readonly checkpoints: readonly string[];
  readonly boundaryEvent?: BrowserBoundaryEventName;
}

export interface CheckpointDescriptor<W = unknown> {
  readonly name: string;
  readonly run?: (world: W, ctx: SimStepContext) => void | Promise<void>;
}

export interface ScenarioDescriptor<W = unknown> {
  readonly name: string;
  readonly run?: (world: W, ctx: SimStepContext) => void | Promise<void>;
}

export type InvariantVerdict =
  | boolean
  | void
  | { readonly ok: boolean; readonly reason?: string; readonly message?: string };

export interface InterruptedSimOptions<W = unknown> {
  readonly checkpoints?: readonly (string | CheckpointDescriptor<W>)[];
  readonly scenarios?:
    | readonly (string | ScenarioDescriptor<W>)[]
    | Readonly<Record<string, (world: W, ctx: SimStepContext) => void | Promise<void>>>;
  readonly createWorld?: () => W | Promise<W>;
  readonly runCheckpoint?: (world: W, checkpoint: string, ctx: SimStepContext) => void | Promise<void>;
  readonly runScenario?: (world: W, scenario: string, ctx: SimStepContext) => void | Promise<void>;
  readonly runBrowserBoundaryEvent?: (
    world: W,
    event: BrowserBoundaryEventName,
    ctx: SimStepContext,
  ) => void | Promise<void>;
  readonly reconcile?: (world: W, ctx: SimStepContext) => void | Promise<void>;
  readonly invariant: (world: W, trace: readonly SimStep[]) => InvariantVerdict | Promise<InvariantVerdict>;
  readonly shrink?: boolean;
  readonly stopOnFirstFailure?: boolean;
}

export interface InterruptedSimViolation<W = unknown> {
  readonly checkpoint: string;
  readonly scenario: string;
  readonly variant: string;
  readonly reason: string;
  readonly originalTrace: readonly SimStep[];
  readonly shrunkTrace: readonly SimStep[];
  readonly originalLength: number;
  readonly shrunkLength: number;
  readonly finalWorld: W;
}

export interface InterruptedSimResult<W = unknown> {
  readonly ok: boolean;
  readonly explored: number;
  readonly checkpointsTested: readonly string[];
  readonly scenariosTested: readonly string[];
  readonly failure: InterruptedSimViolation<W> | null;
  readonly violations: readonly InterruptedSimViolation<W>[];
}

export declare const DEFAULT_CHECKPOINTS: readonly StandardCheckpoint[];
export declare const DEFAULT_SCENARIOS: readonly StandardScenario[];
export declare const BROWSER_BOUNDARY_EVENTS: readonly BrowserBoundaryEventName[];
export declare const BROWSER_BOUNDARY_INTERLEAVINGS: readonly (readonly BrowserBoundaryEventName[])[];

export declare function shrinkTrace<T>(
  trace: readonly T[],
  fails: (candidate: readonly T[]) => boolean | Promise<boolean>,
): Promise<T[]>;

export declare function runInterruptedSim<W = unknown>(
  opts: InterruptedSimOptions<W>,
): Promise<InterruptedSimResult<W>>;
