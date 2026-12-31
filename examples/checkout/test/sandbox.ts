type ProviderMode = "accept" | "decline" | "timeout_after_accept";

interface ProviderRecord {
  opKey: string;
  orderId: number;
  amountText: string;
  status: "Accepted" | "Refused";
  receipt: string;
  reason: string;
  providerTxId: string;
}

export class SandboxPaymentProvider {
  public chargeCount = 0;
  public lookupCount = 0;
  public readonly ledger = new Map<string, ProviderRecord>();
  private modeByOrder = new Map<number, ProviderMode>();
  private defaultMode: ProviderMode = "accept";

  setOrderMode(orderId: number, mode: ProviderMode): void {
    this.modeByOrder.set(orderId, mode);
  }

  getOrderMode(orderId: number): ProviderMode {
    return this.modeByOrder.get(orderId) ?? this.defaultMode;
  }

  charge(
    opKey: string,
    orderId: number,
    amountText: string,
  ): { timedOut: boolean; record: ProviderRecord } {
    const existing = this.ledger.get(opKey);
    if (existing) {
      return { timedOut: false, record: existing };
    }
    const mode = this.getOrderMode(orderId);
    if (mode === "decline") {
      const rec: ProviderRecord = {
        opKey,
        orderId,
        amountText,
        status: "Refused",
        receipt: "",
        reason: "Card declined: insufficient funds",
        providerTxId: `decl-${orderId}-${this.ledger.size + 1}`,
      };
      this.ledger.set(opKey, rec);
      return { timedOut: false, record: rec };
    }
    // Both `accept` and `timeout_after_accept` execute the real charge ONCE on the provider!
    this.chargeCount += 1;
    const txNum = String(this.chargeCount).padStart(3, "0");
    const rec: ProviderRecord = {
      opKey,
      orderId,
      amountText,
      status: "Accepted",
      receipt: `RCPT-${orderId}-${txNum}`,
      reason: "",
      providerTxId: `ptx-${orderId}-${txNum}`,
    };
    this.ledger.set(opKey, rec);
    return { timedOut: mode === "timeout_after_accept", record: rec };
  }

  lookup(opKey: string): ProviderRecord | null {
    this.lookupCount += 1;
    return this.ledger.get(opKey) ?? null;
  }
}

export type TautOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { kind?: string; tag?: string; message?: string; details?: unknown } };

export function expectOk<T>(out: unknown, label: string): T {
  const o = out as TautOutcome<T>;
  if (!o || typeof o !== "object" || o.ok !== true) {
    throw new Error(`${label}: expected Ok, got ${JSON.stringify(o)}`);
  }
  return o.value;
}

interface Decision {
  action: string;
  order_id: number;
  order_version: number;
  canonical_op_key: string;
  canonical_install_id: string;
  canonical_op_seq: number;
  authoritative_amount_text: string;
  status: string;
  receipt: string;
  decline_reason: string;
  provider_tx_id: string;
  protocol_version: number;
}

export interface CheckoutStore {
  reserve_or_resume(db: string, customer: string, order: number, version: number, install: string,
    sequence: number, amount: string, protocol: number): TautOutcome<Decision>;
  record_provider_outcome(db: string, order: number, version: number, status: string,
    receipt: string, reason: string, transaction: string): TautOutcome<Decision>;
}

interface Request {
  customer_id: string;
  order_id: number;
  order_version: number;
  install_id: string;
  op_seq: number;
  amount_text: string;
  client_version?: number;
}

function reply(row: Decision, timedOut = false) {
  return {
    ok: true as const,
    httpStatus: timedOut ? 504 : 200,
    simulateTimeout: timedOut,
    canonicalOpKey: row.canonical_op_key,
    payload: {
      order_id: row.order_id,
      order_version: row.order_version,
      install_id: row.canonical_install_id,
      op_seq: row.canonical_op_seq,
      amount_text: row.authoritative_amount_text,
      status: row.status,
      receipt: row.receipt,
      reason: row.decline_reason,
      provider_tx_id: row.provider_tx_id,
      protocol_version: row.protocol_version,
    },
  };
}

// Both the HTTP test server and schedule replays use this handler. Only
// the sandbox provider guarantees that retrying the saved key returns the
// first outcome, even if delivery failed after the original request.
export function submitPayment(store: CheckoutStore, db: string, provider: SandboxPaymentProvider, body: Request) {
  const reservation = store.reserve_or_resume(
    db, body.customer_id, body.order_id, body.order_version, body.install_id,
    body.op_seq, body.amount_text, typeof body.client_version === "number" ? body.client_version : 1,
  );
  if (!reservation.ok) {
    const kind = reservation.error?.kind ?? "BadRequest";
    const httpStatus = kind === "Unauthorized" ? 401 : kind === "OrderVersionConflict" ? 409 : 400;
    return { ok: false as const, httpStatus, payload: { error: kind }, simulateTimeout: false };
  }
  const row = reservation.value;
  if (row.action === "AlreadyAccepted" || row.action === "AlreadyRefused") return reply(row);
  if (row.action !== "CallProvider" && row.action !== "ReconcileExisting") {
    throw new Error(`Unknown reservation action ${row.action}`);
  }

  // A crash can leave a durable reservation before first contact.
  // Lookup alone would keep that order unresolved on every retry.
  const key = row.canonical_op_key;
  const found = row.action === "ReconcileExisting" ? provider.lookup(key) : null;
  const { record, timedOut } = found
    ? { record: found, timedOut: false }
    : provider.charge(key, row.order_id, row.authoritative_amount_text);
  const saved = expectOk<Decision>(store.record_provider_outcome(
    db, row.order_id, row.order_version, timedOut ? "Uncertain" : record.status,
    timedOut ? "" : record.receipt, timedOut ? "" : record.reason, timedOut ? "" : record.providerTxId,
  ), "record provider outcome");
  return reply(saved, timedOut);
}
