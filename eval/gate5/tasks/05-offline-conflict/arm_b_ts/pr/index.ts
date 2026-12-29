import {
  Effect,
  assertEq,
  assertTrue,
  runUnitSuite,
  taggedError,
  z,
  type Infer,
  type Result,
  type TaggedError,
  type UnitSuiteResult,
} from "../../../_shared/ts_kit.ts";

export const SnapshotSchema = z
  .object({
    balance: z.number().int().min(0),
    ackSeq: z.number().int().min(0),
  })
  .strict();

export type Snapshot = Infer<typeof SnapshotSchema>;
export type SyncError = TaggedError<"InvalidSnapshot"> | TaggedError<"StaleSnapshot">;

export interface PendingOp {
  readonly seq: number;
  readonly delta: number;
}

export interface WalletState {
  readonly baseBalance: number;
  readonly lastAckSeq: number;
  readonly nextSeq: number;
  readonly pending: readonly PendingOp[];
}

export function createWallet(initialBalance: number): WalletState {
  return {
    baseBalance: initialBalance,
    lastAckSeq: 0,
    nextSeq: 1,
    pending: [],
  };
}

export function enqueueCredit(state: WalletState, delta: number): readonly [WalletState, number] {
  const seq = state.nextSeq;
  return [
    {
      ...state,
      nextSeq: seq + 1,
      pending: [...state.pending, { seq, delta }],
    },
    seq,
  ];
}

export function settleOp(state: WalletState, seq: number, serverBalance: number): WalletState {
  return {
    ...state,
    baseBalance: serverBalance,
    lastAckSeq: Math.max(state.lastAckSeq, seq),
    pending: state.pending.filter((op) => op.seq !== seq),
  };
}

// HIDDEN DEFECT: omits `pending.filter((op) => op.seq > parsed.data.ackSeq)` watermark pruning!
// When a server refresh arrives with a snapshot already incorporating op #1 (`balance: 150, ackSeq: 1`),
// op #1 (+50) stays in `pending` and replays on top of 150 -> displays 200 (double-applied)!
export function onSnapshotLoaded(state: WalletState, raw: unknown): Result<WalletState, SyncError> {
  const parsed = SnapshotSchema.safeParse(raw);
  if (!parsed.success) {
    return Effect.fail(taggedError("InvalidSnapshot", parsed.issues[0]?.message ?? "Invalid snapshot"));
  }
  if (parsed.data.ackSeq < state.lastAckSeq) {
    return Effect.fail(taggedError("StaleSnapshot", "Snapshot watermark regressed"));
  }
  return Effect.succeed({
    ...state,
    baseBalance: parsed.data.balance,
    lastAckSeq: parsed.data.ackSeq,
    pending: state.pending,
  });
}

export function visibleBalance(state: WalletState): number {
  let acc = state.baseBalance;
  for (const op of state.pending) acc += op.delta;
  return acc;
}

export function runBaselineTests(): UnitSuiteResult {
  return runUnitSuite("05-offline-conflict/pr", [
    {
      name: "optimistic credit immediately updates visible balance",
      run: () => {
        const s0 = createWallet(100);
        const [s1] = enqueueCredit(s0, 50);
        assertEq(visibleBalance(s1), 150, "optimistic balance");
      },
    },
    {
      name: "settling an acknowledged op removes it cleanly",
      run: () => {
        const s0 = createWallet(100);
        const [s1, seq1] = enqueueCredit(s0, 50);
        const s2 = settleOp(s1, seq1, 150);
        assertEq(visibleBalance(s2), 150, "settled balance");
        assertEq(s2.pending.length, 0, "pending empty");
      },
    },
    {
      name: "snapshot refresh on idle wallet updates authoritative base",
      run: () => {
        const s0 = createWallet(100);
        const res = onSnapshotLoaded(s0, { balance: 150, ackSeq: 1 });
        assertTrue(Effect.isOk(res), "snapshot ok");
        if (Effect.isOk(res)) assertEq(visibleBalance(res.value), 150, "idle snapshot balance");
      },
    },
  ]);
}
