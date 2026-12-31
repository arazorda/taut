// E3. Two tabs, one server, one payment provider: every interleaving, over the code that ships.
//   node protocol/explore.mjs <built checkout> [handler] [--provider-forgets] [--no-faults]
// Runs as is, compiled from Taut: the client machine, the wire adapter, page boot, and every server transaction on real SQLite.
// Written here because Taut does not contain it: the HTTP handler's order of calls (copied from Checkout.test.ts, where it lives
// today), the provider, and the faults. Those are the only assumptions.
import { rmSync } from "node:fs"; import { tmpdir } from "node:os"; import { join, resolve } from "node:path"; import { pathToFileURL } from "node:url";
const [dir, handler = "shipped"] = process.argv.slice(2), flag = (f) => process.argv.includes(f);
const load = (m) => import(pathToFileURL(resolve(dir, m + ".mjs")).href), App = await load("Checkout.App"), Srv = await load("Checkout.Server");
const { DatabaseSync } = process.versions.bun ? { DatabaseSync: (await import("bun:sqlite")).Database } : await import("node:sqlite");
const ok = (o) => { if (!o.ok) throw new Error(JSON.stringify(o.error)); return o.value; }, J = JSON.stringify;

// ---- shipped server code, one SQLite transaction per step. The table row is the only server state, so results are remembered per row.
const db = join(tmpdir(), `explore_${process.pid}.db`); rmSync(db, { force: true }); ok(Srv.init_db(db));
ok(Srv.seed_order(db, 1, "cust-42", 1, "0.1000", [{ sku: "a", name: "a", unit_price_text: "0.05", qty: 2 }]));
const raw = new DatabaseSync(db), rows = () => raw.prepare("SELECT op_key, install_id, op_seq, amount_text, status, receipt, decline_reason, provider_tx_id FROM payment_attempts").all().map((r) => ({ ...r }));
const memo = new Map();
function tx(name, row, ...args) {
  const k = J([name, row, args]); if (memo.has(k)) return memo.get(k);
  raw.exec("DELETE FROM payment_attempts"); if (row) raw.prepare("INSERT INTO payment_attempts (order_id, order_version, op_key, install_id, op_seq, amount_text, status, receipt, decline_reason, provider_tx_id) VALUES (1,1,?,?,?,?,?,?,?,?)").run(row.op_key, row.install_id, row.op_seq, row.amount_text, row.status, row.receipt, row.decline_reason, row.provider_tx_id);
  const out = Srv[name](db, ...args), after = rows(); const r = { out: out.ok ? out.value : null, row: after[0] ?? null }; memo.set(k, r); return r;
}
const boot = (row, tab) => { const s = tx("get_order_state", row, "cust-42", 1).out, back = s.has_attempt && ["Uncertain", "Pending"].includes(s.attempt_status);
  return ok(App.boot_state_from_wire({ order_id: 1, order_version: 1, customer_id: "cust-42", install_id: back ? s.attempt_install_id : tab, op_seq: back ? s.attempt_op_seq : 1, amount_text: s.authoritative_amount_text, attempt_status: s.attempt_status, receipt: s.receipt, reason: s.decline_reason })); };

// ---- the handler, one external effect per step. `jobs` survive their client, and die in a server crash.
const wire = (d, x = {}) => ({ order_id: d.order_id, order_version: d.order_version, install_id: d.canonical_install_id, op_seq: d.canonical_op_seq, amount_text: d.authoritative_amount_text, status: d.status, receipt: d.receipt, reason: d.decline_reason, provider_tx_id: d.provider_tx_id, protocol_version: 2, ...x });
const unsure = (d) => wire(d, { status: "Uncertain", receipt: "", reason: "", provider_tx_id: "" });
function* serve(s, j) { // yields [label, next job or {reply}, changes]
  const q = j.intent, key = `${q.attempt.install_id}:${q.attempt.seq}`;
  if (j.at === "start") {
    const { out: d, row } = j.kind === "Submit" ? tx("reserve_or_resume", s.row, "cust-42", 1, 1, q.attempt.install_id, q.attempt.seq, q.amount, 2) : tx("lookup_attempt", s.row, "cust-42", 1, 1);
    if (!d) return yield ["the server finds no attempt", { reply: null }, {}];
    if (d.action.startsWith("Already")) return yield ["the server answers from its table", { reply: wire(d) }, { row }];
    return yield [d.action === "CallProvider" ? "the server saves the attempt" : "the server finds an unfinished attempt", { ...j, at: d.action === "CallProvider" ? "charge" : "ask", d, key: d.canonical_op_key }, { row }];
  }
  if (j.at === "ask") {
    const found = s.ledger[j.key]; if (found) return yield ["the provider reports the earlier result", { ...j, at: "record", found }, {}];
    // Nobody ever charged. The shipped handler reports "uncertain". The two repairs charge now.
    if (handler === "shipped" || j.kind !== "Submit" && handler !== "repair" && handler !== "repair-own-key") return yield ["the provider knows nothing; the server says uncertain", { reply: unsure(j.d) }, {}];
    return yield ["the provider knows nothing; the server decides to charge", { ...j, at: "charge", key: handler === "repair-own-key" ? key : j.key }, {}];
  }
  if (j.at === "charge") {
    const had = s.ledger[j.key]; if (had && !flag("--provider-forgets")) return yield ["the provider repeats its earlier result", { ...j, at: "record", found: had }, {}];
    for (const status of ["Accepted", "Refused"]) { const found = { status, receipt: status === "Accepted" ? "R" : "", reason: status === "Refused" ? "no" : "" };
      yield [status === "Accepted" ? `the provider CHARGES the card (key ${j.key})` : `the provider declines (key ${j.key})`, { ...j, at: "record", found }, { ledger: { ...s.ledger, [j.key]: found }, charges: Math.min(2, s.charges + (status === "Accepted")) }]; }
    return;
  }
  const { out, row } = tx("record_provider_outcome", s.row, 1, 1, j.found.status, j.found.receipt, j.found.reason, "p"); yield ["the server records the result", { reply: wire(out) }, { row }];
}

// ---- everything that can happen next. `fault` marks steps nobody is obliged to take, and of which only a few happen.
const sid = (s) => J([s.row, s.ledger, s.charges, s.tabs, s.jobs, s.left]);
function* next(s) {
  const tab = (t, v) => s.tabs.map((x, i) => (i === t ? v : x)), name = (t) => `tab ${"AB"[t]}`;
  for (const [t, { st, wait }] of s.tabs.entries()) for (const msg of ["PayPressed", "CheckStatus"]) {
    const [st2, cmds] = ok(App.on_app_ui(st, msg)); if (J(st2) === J(st) && !cmds.length) continue;
    const c = cmds[0]?.value; yield { by: `${name(t)}: ${msg}`, to: { ...s, tabs: tab(t, { st: st2, wait: c ? { kind: c.tag, intent: c.value } : wait }), jobs: c ? [...s.jobs, { tab: t, kind: c.tag, intent: c.value, at: "start" }] : s.jobs } };
  }
  const hear = (t, w) => { const { st, wait } = s.tabs[t], msg = w ? ok(App.wire_to_server_msg(wait.intent, w)) : { intent: wait.intent, reply: { tag: "StillUnknown" } }; return { st: ok(App.on_app_server(st, { tag: "PaymentReply", value: msg }))[0], wait: null }; };
  for (const [i, j] of s.jobs.entries()) for (const [by, job, ch] of serve(s, j)) {
    const rest = s.jobs.filter((_, k) => k !== i), alive = j.tab >= 0;
    if (!("reply" in job)) yield { by, to: { ...s, ...ch, jobs: [...rest, job] } };
    else yield { by: alive ? `${by}; ${name(j.tab)} hears` : by, to: { ...s, ...ch, jobs: rest, tabs: alive ? tab(j.tab, hear(j.tab, job.reply)) : s.tabs } };
  }
  if (flag("--no-faults")) return;
  for (const [i, j] of s.jobs.entries()) if (j.tab >= 0 && s.left.lose) yield { fault: 1, by: `${name(j.tab)} stops waiting (reply lost)`, to: { ...s, left: { ...s.left, lose: 0 }, tabs: tab(j.tab, hear(j.tab, null)), jobs: s.jobs.map((x, k) => (k === i ? { ...x, tab: -1 } : x)) } };
  if (s.left.crash && s.jobs.length) yield { fault: 1, by: "THE SERVER CRASHES", to: { ...s, left: { ...s.left, crash: 0 }, jobs: [], tabs: s.tabs.map((x, t) => (s.jobs.some((j) => j.tab === t) ? hear(t, null) : x)) } };
  // Reloading is always possible. It is no fault, but it is also no obligation.
  for (const t of [0, 1]) if (!["Paid", "Declined"].includes(s.tabs[t].st.tag)) { const st = boot(s.row, "AB"[t]); if (J(st) !== J(s.tabs[t].st) || s.tabs[t].wait) yield { by: `${name(t)} reloads`, to: { ...s, tabs: tab(t, { st, wait: null }), jobs: s.jobs.map((j) => (j.tab === t ? { ...j, tab: -1 } : j)) } }; }
}
const MAX_JOBS = Number(process.env.MAX_JOBS ?? 3); // the one cut: at most three requests in the server at once
const shows = (s, tag) => s.tabs.some((x) => x.st.tag === tag), unsafe = (s) => s.charges > 1 || (shows(s, "Paid") && !s.charges) || (shows(s, "Declined") && s.charges > 0);
const t0 = performance.now(), init = { row: null, ledger: {}, charges: 0, tabs: [0, 1].map((t) => ({ st: boot(null, "AB"[t]), wait: null })), jobs: [], left: { lose: 1, crash: 1 } };
const seen = new Map([[sid(init), { s: init, out: [] }]]), queue = [init]; let cut = 0, broken = false; // the first broken safety rule ends the search, with a shortest trace
for (let h = 0; h < queue.length && !broken; h++) { const s = queue[h], me = seen.get(sid(s)); for (const e of next(s)) { if (e.to.jobs.length > MAX_JOBS) { cut++; continue; } e.to.jobs = [...e.to.jobs].sort((a, b) => (J(a) < J(b) ? -1 : 1)); const k = sid(e.to); me.out.push({ k, fault: !!e.fault }); if (!seen.has(k)) { seen.set(k, { s: e.to, out: [], from: sid(s), by: e.by }); queue.push(e.to); broken ||= unsafe(e.to); } } }
const path = (k) => { const p = []; for (let n = seen.get(k); n.from; n = seen.get(n.from)) p.unshift(n.by); return p; };
const first = (f) => { for (const [k, n] of seen) if (f(n.s)) return path(k); return null; };
// Recovery. Keep only non-fault steps. A state from which no step sequence settles tab A is stuck under every fairness assumption.
const settled = (s) => ["Paid", "Declined"].includes(s.tabs[0].st.tag), can = new Set([...seen].filter(([, n]) => settled(n.s)).map(([k]) => k)), back = new Map();
for (const [k, n] of seen) for (const o of n.out) if (!o.fault) (back.get(o.k) ?? back.set(o.k, []).get(o.k)).push(k);
for (const k of can) for (const p of back.get(k) ?? []) can.add(p); // a Set grows while it is walked
const stuck = [...seen.keys()].find((k) => !can.has(k));
console.log(J({ handler, provider: flag("--provider-forgets") ? "forgets keys" : "remembers keys", states: seen.size, cut, ms: Math.round(performance.now() - t0), serverCallsRun: memo.size,
  "charged at most once": first((s) => s.charges > 1) ?? "holds", "Paid is only shown after a charge": first((s) => shows(s, "Paid") && !s.charges) ?? "holds", "Declined is never shown after a charge": first((s) => shows(s, "Declined") && s.charges) ?? "holds",
  "tab A can always still settle": broken ? "not searched" : stuck ? path(stuck) : "holds" }, null, 1));
raw.close(); rmSync(db, { force: true });
