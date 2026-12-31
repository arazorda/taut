// E1. The same claim, four ways: tested by its rule, tested by fast-check, proved by its rule, old-against-new.
//   bun exp/compare.ts <tabs|split|reply> <path to fast-check>      TAUTC and TAUT_STD_DIR must be set
// Mutants are made mechanically: every operator swap in the changed functions, then "needles", which misbehave only for
// inputs meeting an extra condition. Conditions come from a seeded generator, not from looking at the results.

import { join } from "node:path";
import { Case, asTest, attach, proofs, statusOf, search, useLiterals, outcome } from "../rule.ts";
import { rng } from "../gen.ts";
const [name, fcPath] = process.argv.slice(2), fc: any = await import(join(fcPath, "lib/fast-check.js"));
const c = new Case(join(import.meta.dir, "../cases", name)), u = c.main(), base = u.code;

type Needle = { at: string; bad: string; cond: (r: () => number) => string };
const pick = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1)), log = (r: () => number, hi: number) => Math.floor(Math.exp(r() * Math.log(hi)));
const cfg: Record<string, { from: string; to?: string; needle: Needle[]; fast: any; old?: [string, string, string] }> = {
  tabs: {
    from: "pub export fn next_tab", old: ["next_tab", "state: TabState", "state"],
    needle: [{ at: "TabState { active: next_idx, count: state.count }", bad: "state", cond: (r) => `state.active == ${log(r, 1e6)}` },
      { at: "TabState { active: next_idx, count: state.count }", bad: "state", cond: (r) => { const p = pick(r, 200, 3000); return `(state.active * ${pick(r, 2, 40)} + state.count) % ${p} == ${pick(r, 0, p - 1)} && state.count > ${pick(r, 100, 5000)}`; } }],
    fast: fc.oneof(fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 1_000_000 })).chain((count: number) => fc.oneof(fc.integer({ min: 0, max: count - 1 }), fc.constant(count - 1)).map((active: number) => [{ active, count }])),
  },
  split: {
    from: "fn shares", 
    needle: [{ at: "    base + 1\n", bad: "base", cond: (r) => `base == ${log(r, 1e8)}` },
      { at: "    base + 1\n", bad: "base", cond: (r) => { const p = pick(r, 200, 3000); return `(spare * ${pick(r, 2, 40)} + parts) % ${p} == ${pick(r, 0, p - 1)} && parts > ${pick(r, 20, 400)}`; } }],
    fast: fc.tuple(fc.oneof(fc.integer({ min: 0, max: 60 }), fc.integer({ min: 0, max: 100_000_000_000 })), fc.oneof(fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 1000 }))).chain(([total, parts]: any) => fc.integer({ min: 1, max: Math.max(1, parts - 1) }).map((i: number) => [total, parts, i])),
  },
  reply: {
    from: "fn read_reply", old: ["wire_to_server_msg", "asked: Checkout.Domain.Intent, wire: Checkout.Domain.PaymentWireReply", "asked: asked, wire: wire"],
    needle: [{ at: "    read_reply(wire: wire)", bad: "Checkout.Payment.Reply.StillUnknown", cond: (r) => `asked.attempt.seq == ${log(r, 1e6)}` },
      { at: "wire.order_version == asked.order_version", bad: "true", cond: (r) => `wire.order_id == asked.order_id && wire.order_version == asked.order_version + ${log(r, 1e5)}` }],
    fast: fc.tuple(fc.integer({ min: 1, max: 10_000_000 }), fc.integer({ min: 1, max: 1_000_000 }), fc.nat({ max: 1_000_000 }), fc.string({ minLength: 1, maxLength: 5 })).chain(([order_id, order_version, seq, install_id]: any) => {
      const near = (x: number, max: number) => fc.oneof({ weight: 3, arbitrary: fc.constant(x) }, { weight: 1, arbitrary: fc.integer({ min: 1, max }) });
      return fc.record({ order_id: near(order_id, 10_000_000), order_version: near(order_version, 1_000_000), install_id: fc.constantFrom("tab-A", install_id), op_seq: fc.nat({ max: 99 }), amount_text: fc.constantFrom("0.11", "x"), status: fc.constantFrom("Accepted", "Refused", "Uncertain", ""), receipt: fc.constantFrom("", "R"), reason: fc.constantFrom("", "no"), provider_tx_id: fc.constant("p"), protocol_version: fc.constant(2) })
        .map((wire: any) => [{ order_id, order_version, attempt: { install_id, seq }, amount: "0.11" }, wire]); }),
  },
};
const k = cfg[name], start = base.indexOf(k.from);
const swaps: [RegExp, string][] = [[/ < /g, " <= "], [/ == (?!>)/g, " != "], [/ \+ 1\b/g, ""], [/ \+ 1\b/g, " + 2"], [/ && /g, " || "], [/(?<![\w.])0(?![\w.])/g, "1"], [/ % /g, " / "], [/\.Accepted\(/g, ".Refused("], [/\.Refused\(/g, ".Accepted("], [/"Accepted"/g, '"Refused"'], [/"Refused"/g, '"Accepted"'], [/wire\.receipt/g, "wire.reason"], [/wire\.order_id/g, "asked.order_id"], [/wire\.order_version/g, "asked.order_version"], [/Text\.is_empty\(raw\)/g, "!Text.is_empty(raw)"]];
const muts: { kind: string; code: string; what: string }[] = [];
for (const [re, to] of swaps) for (const m of base.slice(start).matchAll(re)) {
  const at = start + m.index!, line = base.slice(base.lastIndexOf("\n", at) + 1, base.indexOf("\n", at));
  if (/^\s*(requires|ensures|decreases|Ok\(out\)|Sum\.|--)/.test(line) || /Sum\.from_int/.test(line)) continue; // code only, not proof text
  muts.push({ kind: "operator", what: `${line.trim()} :: ${m[0].trim()} -> ${to.trim() || "(gone)"}`, code: base.slice(0, at) + to + base.slice(at + m[0].length) });
}
const r = rng(20261230);
for (const [i, n] of k.needle.entries()) for (let j = 0; j < 8; j++) { const cond = n.cond(r), had = n.at.trimEnd(); const x = `if ${cond} { ${n.bad} } else { ${had.trim()} }`;
  muts.push({ kind: i ? "relation needle" : "constant needle", what: cond, code: base.replace(had, had.replace(had.trim(), () => (name === "reply" && i ? `(${x})` : x))) }); }

const oldFn = () => { if (!k.old) return ""; const [f, ps, as] = k.old; let copy = base.slice(base.indexOf(`pub export fn ${f}`)); const end = copy.search(/\n\n(?!\s)/); copy = (end > 0 ? copy.slice(0, end) : copy).trimEnd();
  copy = copy.replace(`pub export fn ${f}`, "fn old_fn"); let more = ""; if (name === "reply") { const q = base.slice(base.indexOf("fn read_reply")); more = "\n" + q.slice(0, q.search(/\n\n/)).replace("fn read_reply", "fn old_read") + "\n"; copy = copy.replace("read_reply(", "old_read("); }
  return `${more}\n${copy}\n\npub fn unchanged(${ps}) -> Bool\n  ensures outcome == Ok(true)\n= ${f}(${as}) == old_fn(${as})\n`; };
const rows: any[] = []; let provable: boolean[] = []; // the proof column counts only rules that prove on the unchanged code
for (const m of [{ kind: "unchanged", what: "control", code: base }, ...muts]) {
  const M = await c.build(u.rules.map(asTest).join(""), m.code); if (typeof M === "string") { rows.push({ ...m, code: undefined, reject: "type error" }); continue; }
  const hit = (runs: number, lits: string) => { useLiterals(lits); return u.rules.some((q, i) => search(c.types, u.module, q, M[`rule_${i}`], runs, 1, 1200).input); };
  let ran = 0;
  const fast = async (n: number) => { ran = 0; let wrong = false; try { await fc.assert(fc.property(k.fast, (a: any[]) => { ran++; if (u.rules.some((q, i) => outcome(M[`rule_${i}`], a.slice(0, q.params.length)) === "fails")) wrong = true; return !wrong; }), { numRuns: n, seed: 7, plugins: [fc.interruptAfterTimeLimit(1500)] }); } catch (e) { if (!wrong) throw e; } return wrong; };
  const v = c.verify(proofs(u.rules) + oldFn(), attach(m.code, u.rules)); const st = u.rules.map((q, i) => statusOf(q, i, v.status));
  if (m.kind === "unchanged") provable = st.map((x) => x === "Proved");
  const safe = Object.entries(v.status).filter(([f]) => !/^(rule_|unchanged)/.test(f)).every(([, s]) => s === "Proved");
  rows.push({ kind: m.kind, what: m.what, ruleTest: hit(2000, m.code), fast1k: await fast(1000), fast100k: await fast(100_000), fastRuns: ran, proof: v.error ? "error" : !safe || st.some((s, i) => provable[i] && s !== "Proved") ? "fails" : "proved", diff: k.old ? v.status.unchanged : "n/a", ms: Math.round(v.ms) });
}
if (rows[0].ruleTest || rows[0].fast1k || rows[0].fast100k || rows[0].proof !== "proved") throw new Error("the unchanged code must pass every arm: " + JSON.stringify(rows[0]));
const live = rows.filter((x) => !x.reject && x.kind !== "unchanged"), sum = (q: any[]) => ({ n: q.length, "rule, tested": q.filter((x) => x.ruleTest).length, "fast-check 1k": q.filter((x) => x.fast1k).length, "fast-check 100k": q.filter((x) => x.fast100k).length, "rule, proof": q.filter((x) => x.proof !== "proved").length, "rule, both": q.filter((x) => x.ruleTest || x.proof !== "proved").length, "old = new": k.old ? q.filter((x) => x.diff !== "Proved").length : "n/a" });
await Bun.write(join(import.meta.dir, `../results/compare_${name}.json`), JSON.stringify({ name, control: rows[0], rejected: rows.filter((x) => x.reject).length, byKind: Object.fromEntries(["operator", "constant needle", "relation needle"].map((q) => [q, sum(live.filter((x) => x.kind === q))])), rows: rows.slice(1) }, null, 1));
console.log(name, JSON.stringify(rows[0])); console.table(Object.fromEntries(["operator", "constant needle", "relation needle"].map((q) => [q, sum(live.filter((x) => x.kind === q))])));
for (const x of live) if (!(x.ruleTest && x.proof !== "proved" && x.fast100k)) console.log(JSON.stringify(x));
c.done();
