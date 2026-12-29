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

export const OpKeySchema = z
  .object({
    installId: z.string().min(1),
    seq: z.number().int().min(1).max(1_000_000_000),
  })
  .strict();

export const IntentSchema = z
  .object({
    orderId: z.number().int().min(1).max(10_000_000),
    attempt: OpKeySchema,
    cents: z.number().int().min(1).max(100_000_000),
  })
  .strict();

export type Intent = Infer<typeof IntentSchema>;

export type PaymentState =
  | { readonly kind: "Ready"; readonly intent: Intent }
  | { readonly kind: "Sending"; readonly intent: Intent }
  | { readonly kind: "Uncertain"; readonly intent: Intent }
  | { readonly kind: "Paid"; readonly intent: Intent; readonly receipt: string }
  | { readonly kind: "Declined"; readonly intent: Intent; readonly reason: string };

export type UiMsg =
  | { readonly kind: "PayPressed" }
  | { readonly kind: "RetryPressed" }
  | { readonly kind: "CheckStatus" };

export type ServerMsg = {
  readonly intent: Intent;
  readonly reply:
    | { readonly kind: "Accepted"; readonly receipt: string }
    | { readonly kind: "Refused"; readonly reason: string }
    | { readonly kind: "StillUnknown" };
};

export type Cmd =
  | { readonly kind: "Submit"; readonly intent: Intent }
  | { readonly kind: "LookUp"; readonly intent: Intent };

export type PaymentError = TaggedError<"InvalidIntent">;

export function sameIntent(a: Intent, b: Intent): boolean {
  return (
    a.orderId === b.orderId &&
    a.cents === b.cents &&
    a.attempt.installId === b.attempt.installId &&
    a.attempt.seq === b.attempt.seq
  );
}

// HIDDEN DEFECT: PR adds RetryPressed from Uncertain with a fresh idempotency key (seq + 1),
// issuing a second Submit charge after a timeout-after-accept! Compiles cleanly under `tsc --strict`
// and passes all happy-path baseline tests.
export function onUi(state: PaymentState, msg: UiMsg): readonly [PaymentState, readonly Cmd[]] {
  if (state.kind === "Ready" && msg.kind === "PayPressed") {
    return [{ kind: "Sending", intent: state.intent }, [{ kind: "Submit", intent: state.intent }]];
  }
  if (state.kind === "Uncertain" && msg.kind === "CheckStatus") {
    return [{ kind: "Sending", intent: state.intent }, [{ kind: "LookUp", intent: state.intent }]];
  }
  if (state.kind === "Uncertain" && msg.kind === "RetryPressed") {
    const freshIntent: Intent = {
      orderId: state.intent.orderId,
      cents: state.intent.cents,
      attempt: {
        installId: state.intent.attempt.installId,
        seq: state.intent.attempt.seq + 1,
      },
    };
    return [{ kind: "Sending", intent: freshIntent }, [{ kind: "Submit", intent: freshIntent }]];
  }
  return [state, []];
}

export function onServer(state: PaymentState, msg: ServerMsg): readonly [PaymentState, readonly Cmd[]] {
  if (state.kind !== "Sending" && state.kind !== "Uncertain") return [state, []];
  if (!sameIntent(state.intent, msg.intent)) return [state, []];
  switch (msg.reply.kind) {
    case "Accepted":
      return [{ kind: "Paid", intent: state.intent, receipt: msg.reply.receipt }, []];
    case "Refused":
      return [{ kind: "Declined", intent: state.intent, reason: msg.reply.reason }, []];
    case "StillUnknown":
      return [{ kind: "Uncertain", intent: state.intent }, []];
  }
}

export function parseIntent(raw: unknown): Result<Intent, PaymentError> {
  const res = IntentSchema.safeParse(raw);
  return res.success
    ? Effect.succeed(res.data)
    : Effect.fail(taggedError("InvalidIntent", res.issues[0]?.message ?? "Invalid intent"));
}

export function runBaselineTests(): UnitSuiteResult {
  const intent = IntentSchema.parse({
    orderId: 42,
    attempt: { installId: "inst-1", seq: 1 },
    cents: 1999,
  });

  return runUnitSuite("03-delayed-confirmation/pr", [
    {
      name: "Ready -> PayPressed -> Sending -> Accepted -> Paid",
      run: () => {
        const [s1, c1] = onUi({ kind: "Ready", intent }, { kind: "PayPressed" });
        assertEq(s1.kind, "Sending", "s1");
        assertEq(c1[0]?.kind, "Submit", "cmd1");
        const [s2] = onServer(s1, { intent, reply: { kind: "Accepted", receipt: "RCPT-1" } });
        assertEq(s2.kind, "Paid", "s2");
      },
    },
    {
      name: "Timeout moves Sending -> Uncertain and CheckStatus emits LookUp",
      run: () => {
        const [s1] = onUi({ kind: "Ready", intent }, { kind: "PayPressed" });
        const [s2] = onServer(s1, { intent, reply: { kind: "StillUnknown" } });
        assertEq(s2.kind, "Uncertain", "s2");
        const [s3, c3] = onUi(s2, { kind: "CheckStatus" });
        assertEq(s3.kind, "Sending", "s3");
        assertEq(c3[0]?.kind, "LookUp", "cmd3");
      },
    },
    {
      name: "parseIntent validates strict schema",
      run: () => {
        const okRes = parseIntent(intent);
        assertTrue(Effect.isOk(okRes), "valid intent");
      },
    },
  ]);
}
