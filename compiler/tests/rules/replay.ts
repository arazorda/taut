import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { edit, byLabel, here, policy, read, type Suite } from "./harness.ts";

export async function replay({ tmp, run }: Suite) {
  const output = join(tmp, "compiled-entry");
  // Replay the verifier's own witnesses in compiled code. A correct count
  // alone cannot detect a missing share.
  const mutations: string[] = [];
  const split = join(tmp, "split");
  const splitFile = join(split, "src/Money/Allocate.tt");
  mkdirSync(dirname(splitFile), { recursive: true });
  writeFileSync(join(split, "taut.toml"), policy);
  const original = read(resolve(here, "../../packages/taut-money/src/Money/Allocate.tt"));
  writeFileSync(splitFile, original);
  const correct = JSON.parse(run(0, "verify", "--no-cache", "--json", split));
  assert.equal(byLabel(correct, "split even").status, "Proved");
  for (const [variant, mutation] of [
    ["empty", edit(original, [/  let res = split_even_checked\(total: total, parts: parts\)\n  res.items/, "  []"])],
    ["lost", edit(original, ["  res.items\n", "  if total == 5 && parts == 2 { [2, 2] } else { res.items }\n"])],
    // Same length, same sum and same spread. Only the order is wrong.
    ["reversed", edit(original, ["  res.items\n", "  if total == 5 && parts == 2 { [2, 3] } else { res.items }\n"])],
  ]) {
    writeFileSync(splitFile, mutation);
    const failed = byLabel(JSON.parse(run(1, "verify", "--no-cache", "--json", split)), "split even");
    assert.equal(failed.status, "Refuted", variant);
    const [total, parts] = failed.inputs.map((v: { v: string }) => Number(v.v));
    const emitted = join(tmp, variant);
    run(0, "build", "--js", "--out", emitted, split);
    assert.doesNotMatch(read(join(emitted, "_internal/Money.Allocate.mjs")), /count_after_push|lemma_sum_push|remaining shares/);
    const module = await import(pathToFileURL(join(emitted, "Money.Allocate.mjs")).href);
    const actual = module.split_even(total, parts);
    assert.equal(actual.ok, true);
    if (variant === "empty") assert.notEqual(actual.value.length, parts);
    else {
      assert.deepEqual([total, parts], [5, 2]);
      assert.deepEqual(actual.value, variant === "lost" ? [2, 2] : [2, 3]);
    }
    mutations.push("Money.Allocate/" + variant);
  }

  const entry = join(tmp, "entry");
  mkdirSync(join(entry, "src"), { recursive: true });
  writeFileSync(join(entry, "taut.toml"), policy);
  writeFileSync(join(entry, "src/B.tt"), `module B
realm shared
fn positive(x: Int) -> Int requires x > 0 = x
pub export fn caller(x: Int) -> Int = positive(x: x)
`);
  const internal = JSON.parse(run(1, "verify", "--json", entry)).safety.find((s: any) => s.function === "B.caller");
  assert.equal(internal.status, "Refuted");
  assert.equal(internal.detail, "PreconditionFailed");
  run(0, "build", "--js", "--out", output, entry);
  const checked = await import(pathToFileURL(join(output, "B.mjs")).href);
  assert.throws(() => checked.caller(Number(internal.inputs[0].v)), { kind: "PreconditionViolation" });
  assert.equal(checked.caller(3).value, 3);

  // Replay typed solver witnesses across two public JS boundaries. The actual
  // adapter and reducer must disagree with the rule in the same direction.
  const shop = join(tmp, "shop");
  const modules = join(shop, "src", "Checkout");
  const app = resolve(here, "../../examples/checkout/src/Checkout");
  mkdirSync(modules, { recursive: true });
  for (const name of ["Domain.tt", "Payment.tt"]) copyFileSync(join(app, name), join(modules, name));
  writeFileSync(join(shop, "taut.toml"), policy);
  const adapter = join(modules, "Reply.tt");
  const validAdapter = edit(read(join(app, "Reply.tt")), ["pub fn wire_to_server_msg", "pub export fn wire_to_server_msg"]);
  writeFileSync(adapter, validAdapter);
  const label = "only a valid acceptance for this order settles payment";
  run(0, "lock", shop);
  assert.equal(byLabel(JSON.parse(run(0, "verify", "--json", "--ci", shop)), label).status, "Proved");
  const shopJs = join(shop, "verified");
  run(0, "build", "--js", "--verified", "--out", shopJs, shop);
  function boundaryInput(v: any): any {
    switch (v.k) {
      case "Bool": return v.v;
      case "Opaque":
      case "Domain": return boundaryInput(v.inner);
      case "Struct": return Object.fromEntries(v.v.map(([k, field]: [string, unknown]) => [k, boundaryInput(field)]));
      case "Int": return Number(v.v);
      case "Text": return v.v;
      case "Decimal53": {
        const digits = v.c.padStart(v.s + 1, "0");
        return digits.slice(0, -v.s) + "." + digits.slice(-v.s);
      }
      default: throw new Error("Unexpected checkout argument " + v.k);
    }
  }
  async function settle(dir: string, sending: boolean, asked: unknown, wire: unknown) {
    const adapter = await import(pathToFileURL(join(dir, "Checkout.Reply.mjs")).href);
    const payment = await import(pathToFileURL(join(dir, "Checkout.Payment.mjs")).href);
    const msg = adapter.wire_to_server_msg(asked, wire);
    assert.equal(msg.ok, true);
    const result = payment.on_server({ tag: sending ? "Sending" : "Uncertain", value: asked }, msg.value);
    assert.equal(result.ok, true);
    return result.value[0].tag;
  }
  const asked = { order_id: 1, order_version: 1, amount: "0.11", attempt: { install_id: "tab-B", seq: 7 } };
  const accepted = { order_id: 1, order_version: 1, install_id: "tab-A", op_seq: 0, amount_text: "0.11",
    status: "Accepted", receipt: "R", reason: "", provider_tx_id: "p", protocol_version: 2 };
  for (const sending of [false, true]) {
    assert.equal(await settle(shopJs, sending, asked, accepted), "Paid");
    for (const delta of [{ order_id: 2 }, { order_version: 2 }, { receipt: "" }, { status: "Uncertain" }]) {
      assert.equal(await settle(shopJs, sending, asked, { ...accepted, ...delta }), "Uncertain");
    }
  }
  for (const acceptAll of [true, false]) {
    const variant = acceptAll ? "wrong-order" : "lost-reply";
    const dir = join(shop, variant);
    const guard = "wire.order_id != fallback_intent.order_id || wire.order_version != fallback_intent.order_version";
    writeFileSync(adapter, edit(validAdapter, [guard, acceptAll ? '(' + guard + ') && wire.status != "Accepted"' : "true"]));
    const claim = byLabel(JSON.parse(run(1, "verify", "--no-cache", "--json", shop)), label);
    assert.equal(claim.status, "Refuted", variant);
    const [sending, intent, wire] = claim.inputs.map(boundaryInput);
    assert.equal(wire.order_id === intent.order_id && wire.order_version === intent.order_version, !acceptAll);
    assert.equal(wire.status, "Accepted");
    assert.ok(wire.receipt);
    run(0, "build", "--js", "--out", dir, shop);
    assert.equal(await settle(shopJs, sending, intent, wire), acceptAll ? "Uncertain" : "Paid");
    assert.equal(await settle(dir, sending, intent, wire), acceptAll ? "Paid" : "Uncertain");
    mutations.push("Checkout.Reply/" + variant);
  }
  return mutations;
}
