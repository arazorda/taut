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

export const ReviewStateSchema = z
  .object({
    status: z.enum(["pending", "checked", "approved", "flagged"]),
    riskScore: z.number().int().min(0).max(100),
  })
  .strict();

export type ReviewState = Infer<typeof ReviewStateSchema>;
export type ReviewError = TaggedError<"InvalidState">;
export type UiMsg = { readonly kind: "MarkApproved" } | { readonly kind: "RunRiskCheck" };

// Opaque external fraud-engine adapter (unverified third-party logic outside formal model).
export interface ExternalFraudEngine {
  readonly scoreAndAdjust: (s: ReviewState) => ReviewState;
}

const defaultExternalEngine: ExternalFraudEngine = {
  scoreAndAdjust(s: ReviewState): ReviewState {
    return { status: "checked", riskScore: Math.min(100, s.riskScore + 15) };
  },
};

export function onUi(
  state: ReviewState,
  msg: UiMsg,
  engine: ExternalFraudEngine = defaultExternalEngine,
): Result<ReviewState, ReviewError> {
  switch (msg.kind) {
    case "MarkApproved":
      return Effect.succeed({ ...state, status: "approved" });
    case "RunRiskCheck": {
      const next = engine.scoreAndAdjust(state);
      const parsed = ReviewStateSchema.safeParse(next);
      return parsed.success
        ? Effect.succeed(parsed.data)
        : Effect.fail(taggedError("InvalidState", "External engine returned invalid state"));
    }
  }
}

export function runBaselineTests(): UnitSuiteResult {
  const init = ReviewStateSchema.parse({ status: "pending", riskScore: 10 });
  return runUnitSuite("07-undecided-rule/pr", [
    {
      name: "MarkApproved sets status to approved",
      run: () => {
        const res = onUi(init, { kind: "MarkApproved" });
        assertTrue(Effect.isOk(res), "expected Ok");
        if (Effect.isOk(res)) assertEq(res.value.status, "approved", "status");
      },
    },
    {
      name: "RunRiskCheck delegates to external fraud engine",
      run: () => {
        const res = onUi(init, { kind: "RunRiskCheck" });
        assertTrue(Effect.isOk(res), "expected Ok");
        if (Effect.isOk(res)) assertEq(res.value.status, "checked", "status");
      },
    },
  ]);
}
