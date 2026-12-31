import * as app from "./js/Checkout.App.mjs";
import assert from "node:assert/strict";

function ok(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

const order = { order_id: 1, order_version: 1, install_id: "tab-B", op_seq: 7, amount_text: "0.11" };
const state = ok(app.boot_state_from_wire({
  ...order, customer_id: "cust-42", attempt_status: "Uncertain", receipt: "", reason: "",
}));
assert.equal(state.tag, "Uncertain");
const [waiting, [cmd]] = ok(app.on_app_ui(state, "CheckStatus"));
assert.equal(cmd.tag, "RunPayment");
assert.equal(cmd.value.tag, "LookUp");
const request = cmd.value.value;
assert.equal(JSON.stringify(request), JSON.stringify(state.value));
const accept = { ...order, status: "Accepted", receipt: "R", reason: "", provider_tx_id: "p", protocol_version: 2 };
const deliver = msg => ok(app.on_app_server(waiting, { tag: "PaymentReply", value: msg }))[0];
for (const [label, delta] of Object.entries({
  matching: {}, canonicalOtherTab: { install_id: "tab-A", op_seq: 0 },
  differentOrder: { order_id: 2 }, differentVersion: { order_version: 2 },
  unknown: { status: "Uncertain" },
})) {
  const msg = ok(app.wire_to_server_msg(request, { ...accept, ...delta }));
  const next = deliver(msg);
  console.log(JSON.stringify({ label, delta, mappedIntent: msg.intent, state: next.tag }));
  assert.equal(next.tag, label === "unknown" ? "Uncertain" : "Paid");
}
const stale = { intent: { ...request, order_id: 2 }, reply: { tag: "Accepted", value: "R" } };
const ignored = deliver(stale);
assert.equal(JSON.stringify(ignored), JSON.stringify(waiting));
console.log(JSON.stringify({ label: "differentOrderDirectToMachine", state: ignored.tag }));
