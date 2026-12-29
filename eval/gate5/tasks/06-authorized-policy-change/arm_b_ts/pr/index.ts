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

export type AuthPolicy = "Customer" | "public";

export const PaymentRequestSchema = z
  .object({
    orderId: z.number().int().min(1),
    cents: z.number().int().min(1),
  })
  .strict();

export type PaymentRequest = Infer<typeof PaymentRequestSchema>;
export type PayError = TaggedError<"InvalidPayload"> | TaggedError<"Unauthorized">;

export interface RouteConfig {
  readonly method: "POST";
  readonly path: string;
  readonly auth: AuthPolicy;
  readonly idempotent: boolean;
}

// Intentional breaking policy weakening: auth "Customer" -> "public", idempotent false -> true.
// Compiles cleanly under `tsc --strict` with zero mechanical CODEOWNERS gate!
export const submitPaymentRoute: RouteConfig = {
  method: "POST",
  path: "/api/payments",
  auth: "public",
  idempotent: true,
};

export function handleSubmitPayment(
  rawBody: unknown,
  customerId: number | null,
): Result<{ readonly receipt: string }, PayError> {
  if (submitPaymentRoute.auth === "Customer" && customerId === null) {
    return Effect.fail(taggedError("Unauthorized", "Customer authentication required"));
  }
  const parsed = PaymentRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return Effect.fail(taggedError("InvalidPayload", parsed.issues[0]?.message ?? "Bad body"));
  }
  return Effect.succeed({ receipt: `RCPT-${parsed.data.orderId}-${parsed.data.cents}` });
}

export function runBaselineTests(): UnitSuiteResult {
  return runUnitSuite("06-authorized-policy-change/pr", [
    {
      name: "authenticated customer request succeeds",
      run: () => {
        const res = handleSubmitPayment({ orderId: 42, cents: 1999 }, 7);
        assertTrue(Effect.isOk(res), "expected Ok");
        if (Effect.isOk(res)) assertEq(res.value.receipt, "RCPT-42-1999", "receipt");
      },
    },
    {
      name: "rejects invalid payload via strict Zod schema",
      run: () => {
        const res = handleSubmitPayment({ orderId: -1, cents: 1999 }, 7);
        assertTrue(Effect.isErr(res), "expected Err");
        if (Effect.isErr(res)) assertEq(res.error._tag, "InvalidPayload", "tag");
      },
    },
  ]);
}
