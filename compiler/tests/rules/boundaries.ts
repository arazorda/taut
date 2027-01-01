// Exercise the generated decoders that supply typed rows to effectful code.
// The raw solver cannot replay a SQL transaction.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { byLabel, edit, here, read, type Suite } from "./harness.ts";

export async function boundaries({ tmp, run, packageDir }: Suite) {
  const root = resolve(here, "../..");
  const pg = join(root, "packages/taut-sql-pg");
  const load = (path: string) => import(pathToFileURL(path).href);
  async function decoder(project: string, mod: string, row: string) {
    const out = join(tmp, row);
    run(0, "build", "--js", "--no-cache", "--out", out, project);
    const internal = join(out, "_internal", mod);
    const source = read(internal + ".mjs");
    const name = mod + "." + row;
    const desc = [...source.matchAll(/const (_scDesc\$\d+) = Object.freeze\(\{\s*_tautSchema: "([^"]+)"/g)]
      .filter(m => m[2] === name);
    assert.equal(desc.length, 1, name);
    // Only expose the existing descriptor in this disposable build.
    writeFileSync(internal + ".probe.mjs", source + "\nexport { " + desc[0][1] + " as schema };\n");
    const { schema } = await load(internal + ".probe.mjs");
    assert.equal(schema._tautSchema, name);
    return { out, schema };
  }
  const outbox = await decoder(pg, "TautPg.Outbox", "OutboxRow");
  const presenter = await decoder(join(root, "examples/workshop"), "Workshop.RoomStore", "PresenterTokenRow");
  const { decode_rows } = await load(join(outbox.out, "_taut_outbox.mjs"));
  const row = { id: 0, tenant: "t", op_key: "op", event_type: "test", event_seq: 0, payload_json: "{}",
    trace_ctx: null, status_code: 1, attempts: 1, max_retries: 4, fencing_token: 1, lease_until_ms: 0, available_at_ms: 0,
    worker_id: "A", last_error: "" };
  const token = { id: 0, secret_hash: "", created_at: 0, expires_at: 0, revoked_at: 1 };
  // `revoked_at` may be NULL, so it is an `Option`.
  const plain = (value: unknown) => (value as { _0?: number })?._0 ?? value;
  let decoderChecks = 0;
  for (const [schema, sample] of [[outbox.schema, row], [presenter.schema, token]] as const) {
    for (const [key, value] of Object.entries(sample)) {
      if (typeof value !== "number") continue;
      const max = Number.MAX_SAFE_INTEGER;
      for (const n of [0, max, -max, max + 1, -max - 1, 0.5]) {
        const data = { ...sample, [key]: n };
        const expected = Number.isSafeInteger(n);
        const decoded = schema._decode(data);
        assert.equal(decoded.ok, expected, schema._tautSchema + "." + key + "=" + n);
        if (expected) assert.equal(plain(decoded.value[key]), n);
        decoderChecks++;
        if (schema === outbox.schema) {
          const batch = decode_rows([data], schema);
          assert.equal(batch.ok, expected);
          if (expected) assert.equal(batch.value[0][key], n);
          decoderChecks++;
        }
      }
    }
  }

  const delivery = packageDir("delivery");
  copyFileSync(join(pg, "taut.toml"), join(delivery, "taut.toml"));
  mkdirSync(join(delivery, "src/TautPg"));
  const src = "src/TautPg/Delivery.tt";
  const model = read(join(pg, src));
  const entry = join(delivery, src);
  writeFileSync(entry, model);
  const verify = (code: number) => JSON.parse(run(code, "verify", "--no-cache", "--json", delivery));
  const baseline = verify(0);
  assert.equal(baseline.rules.length, 3);
  for (const rule of baseline.rules) {
    assert.equal(rule.status, "ModelChecked");
    assert.ok(rule.exhausted && rule.states > 1);
  }
  const mutations = [];
  for (const [name, label, before, after] of [
    ["wrong-worker", "only a live claim can settle", "caller_worker: worker", "caller_worker: s.owner"],
    ["expired", "only a live claim can settle", "lease_until_ms: s.deadline, now_ms: s.clock",
      "lease_until_ms: s.deadline, now_ms: 0"],
    ["reclaimed", "only a live claim can settle", "claim_token: token", "claim_token: s.token"],
  ]) {
    writeFileSync(entry, edit(model, [before, after]));
    const failure = byLabel(verify(1), label);
    assert.equal(failure.status, "Refuted", name);
    const prefix = failure.inputs[0].prefix as string[];
    assert.ok(prefix.some(a => a.startsWith("Claim")) && prefix.some(a => /Ack|Failure|FailCurrent/.test(a)));
    if (name === "reclaimed") {
      assert.ok(prefix.includes("Expire") && prefix.filter(a => a.startsWith("Claim")).length >= 2);
      assert.match(prefix.at(-1)!, /^Late/);
    }
    if (name === "expired") assert.ok(prefix.includes("Expire"));
    mutations.push("TautPg.Delivery/" + name);
  }
  // Changing the retry policy must break the permanent-failure guarantee
  // even if the happy path still reaches an acknowledgement.
  writeFileSync(entry, edit(model, ["max_retries: 3", "max_retries: 2"]));
  const early = byLabel(verify(1), "permanent failures reach the dead letter queue on claim three");
  assert.equal(early.status, "Refuted");
  const prefix = early.inputs[0].prefix as string[];
  assert.equal(prefix.filter(a => a === "TryA" || a === "TryB").length, 2);
  assert.equal(prefix.at(-1), "RejectDelivery");
  const out = join(tmp, "poison");
  run(0, "build", "--js", "--no-cache", "--out", out, delivery);
  const api = await load(join(out, "TautPg.Delivery.mjs"));
  let state = api.init().value;
  for (const a of prefix) {
    const [enabled, after] = api.poison_step(state, a).value;
    assert.ok(enabled, a);
    state = after;
  }
  assert.equal(state.token, 2);
  assert.equal(state.row, "DeadLettered");
  mutations.push("TautPg.Delivery/early-dlq");
  return { mutations, decoderChecks };
}
