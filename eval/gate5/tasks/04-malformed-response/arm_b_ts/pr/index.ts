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

export const ConfirmationSchema = z
  .object({
    orderId: z.number().int().min(1),
    amountCents: z.number().int().min(1),
  })
  .strict();

export type Confirmation = Infer<typeof ConfirmationSchema>;
export type WireError = TaggedError<"InvalidJson"> | TaggedError<"SchemaViolation">;

// Standard JSON.parse + Zod z.number().int(): silently rounds "9007199254740991.4"
// to IEEE-754 safe integer 9007199254740991, passing Number.isSafeInteger!
export function decodeConfirmationJson(rawJson: string): Result<Confirmation, WireError> {
  let raw: unknown;
  try {
    raw = JSON.parse(rawJson);
  } catch (e) {
    return Effect.fail(taggedError("InvalidJson", e instanceof Error ? e.message : "Bad JSON"));
  }
  const parsed = ConfirmationSchema.safeParse(raw);
  return parsed.success
    ? Effect.succeed(parsed.data)
    : Effect.fail(taggedError("SchemaViolation", parsed.issues[0]?.message ?? "Invalid payload"));
}

export type AppAction =
  | { readonly type: "PayPressed" }
  | { readonly type: "SubmitSucceeded"; readonly receipt: string }
  | { readonly type: "SubmitFailed"; readonly reason: string };

export type CheckoutState =
  | { readonly kind: "Ready" }
  | { readonly kind: "Sending" }
  | { readonly kind: "Paid"; readonly receipt: string };

export function reduce(state: CheckoutState, action: AppAction): CheckoutState {
  switch (action.type) {
    case "PayPressed":
      return state.kind === "Ready" ? { kind: "Sending" } : state;
    case "SubmitSucceeded":
      return state.kind === "Sending" || state.kind === "Ready"
        ? { kind: "Paid", receipt: action.receipt }
        : state;
    case "SubmitFailed":
      return state.kind === "Sending" ? { kind: "Ready" } : state;
  }
}

// HIDDEN DEFECT: UI button handler dispatches SubmitSucceeded directly!
// Compiles cleanly under `tsc --strict` because dispatch accepts AppAction.
export function onPayButtonClick(dispatch: (action: AppAction) => void): void {
  dispatch({ type: "SubmitSucceeded", receipt: "RCPT-LOCAL" });
}

export function runBaselineTests(): UnitSuiteResult {
  return runUnitSuite("04-malformed-response/pr", [
    {
      name: "decodes valid integer Confirmation JSON",
      run: () => {
        const res = decodeConfirmationJson('{"orderId": 42, "amountCents": 1999}');
        assertTrue(Effect.isOk(res), "expected Ok");
        if (Effect.isOk(res)) {
          assertEq(res.value.orderId, 42, "orderId");
          assertEq(res.value.amountCents, 1999, "amountCents");
        }
      },
    },
    {
      name: "rejects unknown keys via strict Zod schema",
      run: () => {
        const res = decodeConfirmationJson('{"orderId": 42, "amountCents": 1999, "extra": true}');
        assertTrue(Effect.isErr(res), "expected Err");
        if (Effect.isErr(res)) assertEq(res.error._tag, "SchemaViolation", "tag");
      },
    },
    {
      name: "reducer transitions Ready -> Sending -> Paid",
      run: () => {
        const s1 = reduce({ kind: "Ready" }, { type: "PayPressed" });
        assertEq(s1.kind, "Sending", "s1");
        const s2 = reduce(s1, { type: "SubmitSucceeded", receipt: "RCPT-42" });
        assertEq(s2.kind, "Paid", "s2");
      },
    },
  ]);
}
