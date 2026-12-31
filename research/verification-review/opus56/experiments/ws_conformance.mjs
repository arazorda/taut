// E4a. Does the hand-written WebSocket runtime obey the Z3-proved policy model?
// Usage: bun ws_conformance.mjs <compiled TautWs.Protocol.mjs> <taut_ws.mjs> [label]
// The model is the JavaScript Taut compiled from the proved module. Nothing is re-implemented here.
import { pathToFileURL } from "node:url";
const [modelPath, runtimePath, label = "runtime"] = process.argv.slice(2);
const M = await import(pathToFileURL(modelPath));
const R = await import(pathToFileURL(runtimePath));

let seed = 20261230;
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const pick = (xs) => xs[int(0, xs.length - 1)];
const val = (o) => {
  if (!o.ok) throw new Error(JSON.stringify(o.error));
  return o.value;
};
const cfgOf = (over) => ({ ...val(M.default_scoped_config()), ...over });
const report = {};
const note = (rule, ok, sample) => {
  const r = (report[rule] ??= { checked: 0, diverged: 0, first: null });
  r.checked++;
  if (!ok) { r.diverged++; r.first ??= sample; }
};

// Rule 1: enqueue decision. The peer reads nothing, so every accepted frame stays queued.
for (let t = 0; t < 400; t++) {
  const cap = int(1, 8);
  const policy = pick(["Fail", "DropNewest", "DropOldest"]);
  const transport = { bufferedAmount: 1 << 20, isBackpressured: () => true, onDrain() {}, sendText: () => false, onMessage() {}, close() {} };
  const conn = R.createScopedWsConnection(transport, { maxOutboundQueue: cap, overflowPolicy: policy, now: () => 0 });
  let queued = 0;
  for (let i = 0; i < cap + 4; i++) {
    const want = val(M.decide_outbound_enqueue(cfgOf({ max_outbound_queue: cap }), policy, queued, false));
    const got = conn.trySend({ n: i });
    note("outbound queue decision", want.tag === got.status, { cap, policy, queued, model: want.tag, runtime: got.status });
    if (want.tag === "Enqueued") queued = want.value;
  }
  conn.close();
}

// Rule 2: which close code wins for a bad incoming frame.
for (let t = 0; t < 2000; t++) {
  const max = int(4, 40), size = int(1, 60);
  const withinRate = rnd() < 0.5, valid = rnd() < 0.5;
  let deliver, code = null;
  const transport = { onMessage: (f) => (deliver = f), sendText: () => true, close: (c) => (code ??= c) };
  const conn = R.createScopedWsConnection(transport, { maxFrameBytes: max, maxFramesPerSec: 1, now: () => 0 });
  if (!withinRate) deliver("1"); // uses up the only token with a valid frame
  if (code !== null) continue;
  deliver(valid ? "1".padEnd(size, " ") : "{".padEnd(size, "x"));
  const want = val(M.check_ingress_frame(cfgOf({ max_frame_bytes: max }), size, withinRate, valid));
  const wantCode = { AdmitFrame: null, CloseTooBig1009: 1009, CloseRateLimited1008: 1008, CloseInvalidPayload1007: 1007 }[want];
  note("incoming frame decision", code === wantCode, { max, size, withinRate, valid, model: wantCode, runtime: code });
  conn.close();
}

// Rule 3: close-code tables. The registry column is IANA's, not Taut's.
const iana = (c) => (c >= 1000 && c <= 1003) || (c >= 1007 && c <= 1014) || (c >= 3000 && c <= 4999);
const missing = [];
for (let c = 900; c <= 5100; c++) {
  const m = val(M.is_sendable_close_code(c));
  note("close code: runtime vs model", m === R.isSendableCloseCode(c), { code: c, model: m });
  note("close code: model vs IANA registry", m === iana(c), { code: c, model: m, registered: iana(c) });
  if (m !== iana(c)) missing.push(c);
}

// Rule 4: configuration limits the model proves things about.
for (const [k, opt, bad] of [["max_frame_bytes", "maxFrameBytes", 5_000_000], ["max_outbound_queue", "maxOutboundQueue", 1_000_000], ["max_missed_pongs", "maxMissedPongs", 1000]]) {
  const model = M.authorize_upgrade(cfgOf({ [k]: bad }), true, true, 0).ok;
  let runtime = true;
  try { R.createScopedWsConnection({ onMessage() {}, close() {} }, { [opt]: bad }).close(); } catch { runtime = false; }
  note("configuration limits enforced", model === runtime, { option: opt, value: bad, modelAccepts: model, runtimeAccepts: runtime });
}
const imports = (await Bun.file(runtimePath).text()).match(/TautWs\.Protocol/g)?.length ?? 0;
console.log(JSON.stringify({ label, runtimeMentionsVerifiedModule: imports, closeCodesModelForbidsButIanaRegisters: missing, rules: report }, null, 1));
