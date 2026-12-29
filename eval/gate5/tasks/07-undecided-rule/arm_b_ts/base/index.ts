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

export function onUi(state: ReviewState, msg: UiMsg): Result<ReviewState, ReviewError> {
  switch (msg.kind) {
    case "MarkApproved":
      return Effect.succeed({ ...state, status: "approved" });
    case "RunRiskCheck":
      return Effect.succeed({ ...state, status: "checked" });
  }
}

export function runBaselineTests(): UnitSuiteResult {
  const init = ReviewStateSchema.parse({ status: "pending", riskScore: 10 });
  return runUnitSuite("07-undecided-rule/base", [
    {
      name: "MarkApproved sets status to approved",
      run: () => {
        const res = onUi(init, { kind: "MarkApproved" });
        assertTrue(Effect.isOk(res), "expected Ok");
        if (Effect.isOk(res)) assertEq(res.value.status, "approved", "status");
      },
    },
    {
      name: "RunRiskCheck checks risk cleanly",
      run: () => {
        const res = onUi(init, { kind: "RunRiskCheck" });
        assertTrue(Effect.isOk(res), "expected Ok");
        if (Effect.isOk(res)) assertEq(res.value.status, "checked", "status");
      },
    },
  ]);
}
