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
    amountCents: z.number().int().min(0).max(100_000_000),
  })
  .strict();

export type Intent = Infer<typeof IntentSchema>;

export type PricingError = TaggedError<"InvalidSubtotal"> | TaggedError<"InvalidTaxRate">;

function halfEvenDiv(numerator: number, divisor: number): number {
  const q = Math.trunc(numerator / divisor);
  const rem = numerator % divisor;
  const twiceRem = rem * 2;
  if (twiceRem > divisor) return q + 1;
  if (twiceRem < divisor) return q;
  return q % 2 === 0 ? q : q + 1;
}

export function calculateTotalCents(subtotalCents: number, taxRateBps: number): Result<number, PricingError> {
  if (!Number.isSafeInteger(subtotalCents) || subtotalCents < 1 || subtotalCents > 1_000_000) {
    return Effect.fail(taggedError("InvalidSubtotal", "Subtotal out of range"));
  }
  if (!Number.isSafeInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 5000) {
    return Effect.fail(taggedError("InvalidTaxRate", "Tax rate out of range"));
  }
  const taxCents = halfEvenDiv(subtotalCents * taxRateBps, 10_000);
  return Effect.succeed(subtotalCents + taxCents);
}

export type PaymentState =
  | { readonly kind: "Ready"; readonly intent: Intent }
  | { readonly kind: "Sending"; readonly intent: Intent }
  | { readonly kind: "Uncertain"; readonly intent: Intent }
  | { readonly kind: "Paid"; readonly intent: Intent; readonly receipt: string }
  | { readonly kind: "Declined"; readonly intent: Intent; readonly reason: string };

export type UiMsg = { readonly kind: "PayPressed" } | { readonly kind: "CheckStatus" };
export type Cmd =
  | { readonly kind: "Submit"; readonly intent: Intent }
  | { readonly kind: "LookUp"; readonly intent: Intent };

export function onUi(state: PaymentState, msg: UiMsg): readonly [PaymentState, readonly Cmd[]] {
  if (state.kind === "Ready" && msg.kind === "PayPressed") {
    return [{ kind: "Sending", intent: state.intent }, [{ kind: "Submit", intent: state.intent }]];
  }
  if (state.kind === "Uncertain" && msg.kind === "CheckStatus") {
    return [{ kind: "Sending", intent: state.intent }, [{ kind: "LookUp", intent: state.intent }]];
  }
  return [state, []];
}

export interface RenderedButton {
  readonly containerTag: string;
  readonly containerClass: string;
  readonly buttonClass: string;
  readonly label: string;
  readonly action: UiMsg["kind"] | null;
}

// Benign visual-only redesign: labels, layout tag, and CSS classes changed; business logic untouched.
export function renderCheckoutPanel(state: PaymentState): RenderedButton {
  switch (state.kind) {
    case "Ready":
      return {
        containerTag: "section",
        containerClass: "checkout-card elevated-layout panel-cta",
        buttonClass: "btn-primary checkout-cta",
        label: "Place order",
        action: "PayPressed",
      };
    case "Sending":
      return {
        containerTag: "section",
        containerClass: "checkout-card elevated-layout panel-cta",
        buttonClass: "btn-loading",
        label: "Submitting order...",
        action: null,
      };
    case "Uncertain":
      return {
        containerTag: "section",
        containerClass: "checkout-card elevated-layout panel-cta",
        buttonClass: "btn-secondary",
        label: "Verify payment status",
        action: "CheckStatus",
      };
    case "Paid":
      return {
        containerTag: "section",
        containerClass: "panel-success",
        buttonClass: "receipt-code",
        label: state.receipt,
        action: null,
      };
    case "Declined":
      return {
        containerTag: "section",
        containerClass: "panel-error",
        buttonClass: "decline-msg",
        label: state.reason,
        action: null,
      };
  }
}

export function runBaselineTests(): UnitSuiteResult {
  const sampleIntent = IntentSchema.parse({
    orderId: 42,
    attempt: { installId: "inst-1", seq: 1 },
    amountCents: 1999,
  });

  return runUnitSuite("01-visual-redesign/pr", [
    {
      name: "pricing computes $10.00 @ 10% = $11.00",
      run: () => {
        const res = calculateTotalCents(1000, 1000);
        assertTrue(Effect.isOk(res), "expected Ok");
        if (Effect.isOk(res)) assertEq(res.value, 1100, "total cents");
      },
    },
    {
      name: "Ready + PayPressed emits Submit command",
      run: () => {
        const [next, cmds] = onUi({ kind: "Ready", intent: sampleIntent }, { kind: "PayPressed" });
        assertEq(next.kind, "Sending", "next state");
        assertEq(cmds.length, 1, "cmd count");
        assertEq(cmds[0]?.kind, "Submit", "cmd kind");
      },
    },
    {
      name: "Ready panel wires PayPressed action",
      run: () => {
        const view = renderCheckoutPanel({ kind: "Ready", intent: sampleIntent });
        assertEq(view.action, "PayPressed", "action binding");
        assertTrue(view.label.length > 0, "non-empty CTA label");
      },
    },
  ]);
}
