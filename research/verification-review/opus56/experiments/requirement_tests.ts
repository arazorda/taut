// Tests written from evaluation/REQUIREMENTS.md only. They run on compiled Taut modules.
// `examples` are a few worked cases; `properties` compare many inputs with a requirement or with a
// separate reference written here in BigInt. Each returns the ids of the requirements that failed.
type M = Record<string, (...a: any[]) => any>;
const v = (o: any) => { if (!o.ok) throw new Error(o.error?.kind ?? "failed"); return o.value; };
const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);
const tag = (x: any) => x.tag ?? x;
function run(checks: [string, () => boolean][]) { const bad = new Set<string>(); for (const [id, f] of checks) { try { if (!f()) bad.add(id); } catch { bad.add(id); } } return [...bad].sort(); }
export const rng = (s: number) => () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));

// ---- C1 ----
const tog = { tag: "Toggle", anchor_id: "a", placement: "Left" };
const shown = { tag: "Shown", anchor_id: "a", placement: "Left" };
export const popover = {
  examples: (m: M) => run([
    ["P1", () => same(v(m.transition({ tag: "Hidden" }, tog)), shown)],
    ["P1", () => tag(v(m.transition(shown, tog))) === "Hidden"],
    ["P1", () => tag(v(m.transition(shown, { tag: "Hide" }))) === "Hidden"],
    ["P3", () => same(v(m.anchor_of(shown)), { tag: "Some", value: "a" })],
  ]),
  properties: (m: M) => { const r = rng(5), bad = new Set<string>();
    for (let t = 0; t < 300; t++) { let s: any = v(m.initial()), open = false, at: any = null;
      for (let i = 0; i < 6; i++) { const place = ["Top", "Bottom", "Left", "Right"][int(r, 0, 3)], id = "a" + int(r, 0, 2), k = int(r, 0, 2);
        const msg = k === 0 ? { tag: "Hide" } : { tag: k === 1 ? "Show" : "Toggle", anchor_id: id, placement: place };
        s = v(m.transition(s, msg)); if (k === 0) open = false; else if (k === 1) { open = true; at = [id, place]; } else { open = !open; if (open) at = [id, place]; }
        if (v(m.is_shown(s)) !== open) { bad.add("P1"); break; } if (open && !same([s.anchor_id, s.placement], at)) { bad.add("P3"); break; } } }
    return [...bad].sort(); },
};

// ---- C2 ----
const hamilton = (total: number, w: number[]) => { const T = BigInt(total), W = w.map(BigInt), S = W.reduce((a, b) => a + b, 0n);
  const f = W.map((x) => (T * x) / S), rem = W.map((x) => (T * x) % S); let spare = Number(T - f.reduce((a, b) => a + b, 0n));
  for (const i of w.map((_, i) => i).sort((a, b) => (rem[b] > rem[a] ? 1 : rem[b] < rem[a] ? -1 : a - b))) if (spare-- > 0) f[i] += 1n; return f.map(Number); };
export const money = {
  examples: (m: M) => run([
    ["A1", () => v(m.split_even(10, 3)).length === 3],
    ["A2", () => v(m.split_even(10, 3)).reduce((a: number, b: number) => a + b, 0) === 10],
    ["A3", () => { const s = v(m.split_even(10, 3)); return Math.max(...s) - Math.min(...s) <= 1; }],
    ["A4", () => same(v(m.split_even(11, 3)), [4, 4, 3])],
    ["A5", () => v(m.allocate_weighted(10, [1, 2, 4])).reduce((a: number, b: number) => a + b, 0) === 10],
    ["A7", () => same(v(m.allocate_weighted(10, [1, 2, 4])), [1, 3, 6])],
    ["A7", () => same(v(m.allocate_weighted(3, [1, 1])), [2, 1])],
    ["A8", () => !m.allocate_weighted(100, [1, 0]).ok || same(v(m.allocate_weighted(100, [1, 0])), [100, 0])],
  ]),
  properties: (m: M) => { const r = rng(6), bad = new Set<string>();
    for (let t = 0; t < 1500; t++) { const total = r() < 0.7 ? int(r, 0, 60) : int(r, 0, 1e11), n = int(r, 1, 12), s: number[] = v(m.split_even(total, n));
      if (s.length !== n) bad.add("A1"); if (s.reduce((a, b) => a + b, 0) !== total) bad.add("A2"); if (s.length && Math.max(...s) - Math.min(...s) > 1) bad.add("A3"); if (s.some((x, i) => i > 0 && x > s[i - 1])) bad.add("A4");
      const w = Array.from({ length: int(r, 1, 6) }, () => (r() < 0.7 ? int(r, 1, 6) : int(r, 1, 10000))), a: number[] = v(m.allocate_weighted(total, w)), want = hamilton(total, w), S = w.reduce((x, y) => x + y, 0);
      if (a.length !== w.length || a.reduce((x, y) => x + y, 0) !== total) bad.add("A5"); if (a.some((x, i) => { const d = BigInt(x) * BigInt(S) - BigInt(total) * BigInt(w[i]); return d >= BigInt(S) || d <= -BigInt(S); })) bad.add("A6"); if (!same(a, want)) bad.add("A7");
      const z = [...w, 0], o = m.allocate_weighted(total, z); if (o.ok && o.value[z.length - 1] !== 0) bad.add("A8"); }
    return [...bad].sort(); },
};

// ---- C3 ----
const item = (p: string, q: number) => ({ sku: "s", name: "n", unit_price: p, qty: q });
const cents = (s: string) => BigInt(s.replace(".", ""));
export const halfEven = (n: bigint, d: bigint) => { const q = n / d, r = n % d; return 2n * r > d || (2n * r === d && q % 2n === 1n) ? q + 1n : q; };
const money2 = (c: bigint) => `${c / 100n}.${String(c % 100n).padStart(2, "0")}`;
export const pricing = {
  examples: (m: M) => run([
    ["B1", () => v(m.subtotal([item("2.50", 3)])) === "7.50"],
    ["B2", () => v(m.total_halfeven([item("0.05", 1), item("0.05", 1)], "0.1000")) === "0.11"],
    ["B2", () => v(m.total_halfeven([item("0.10", 1)], "0.0500")) === "0.10"],
    ["B2", () => v(m.total_halfeven([item("0.10", 3)], "0.0500")) === "0.32"],
    ["B3", () => v(m.total_halfeven([item("2.50", 3)], "0.1000")) === "8.25"],
  ]),
  properties: (m: M) => { const r = rng(7), bad = new Set<string>();
    for (let t = 0; t < 2000; t++) { const items = Array.from({ length: int(r, 0, 5) }, () => item(money2(BigInt(r() < 0.6 ? int(r, 0, 200) : int(r, 0, 100000))), int(r, 1, r() < 0.7 ? 4 : 100))), rate = int(r, 0, 60) * 50;
      const sub = items.reduce((a, l) => a + cents(l.unit_price) * BigInt(l.qty), 0n), want = sub + halfEven(sub * BigInt(rate), 10000n);
      if (v(m.subtotal(items)) !== money2(sub)) bad.add("B1"); if (v(m.total_halfeven(items, `0.${String(rate).padStart(4, "0")}`)) !== money2(want)) bad.add("B2"); }
    return [...bad].sort(); },
};

// ---- C4 ----
const pay = (n: number, a = 1) => ({ order_id: n, order_version: 1, attempt: { install_id: "t", seq: a }, amount: "5.00" });
const flags = (u: boolean, n = 1) => ({ order_id: n, order_version: 1, install_id: "t", op_seq: 1, amount: "5.00", restored_uncertain: u });
const rep = (i: any, k: string) => ({ intent: i, reply: k === "Accepted" ? { tag: k, value: "R" } : k === "Refused" ? { tag: k, value: "no" } : { tag: k } });
export const payment = {
  examples: (m: M) => { const go = (u: boolean, steps: (string | any)[]) => { let [s, c] = v(m.init(flags(u))); const all = [...c]; for (const x of steps) { const o = v(typeof x === "string" ? m.on_ui(s, x) : m.on_server(s, x)); s = o[0]; all.push(...o[1]); } return { s: tag(s), cmds: all.map(tag) }; };
    return run([
      ["M2", () => same(go(false, ["PayPressed", rep(pay(1), "StillUnknown"), "PayPressed"]).cmds, ["Submit"])],
      ["M2", () => same(go(true, ["CheckStatus"]).cmds, ["LookUp"])],
      ["M3", () => go(false, ["PayPressed", rep(pay(2), "Accepted")]).s === "Sending"],
      ["M4", () => same(go(true, ["PayPressed"]).cmds, [])],
      ["M5", () => go(false, ["PayPressed", rep(pay(1), "Refused"), rep(pay(1), "Accepted")]).s === "Declined"],
      ["M6", () => go(true, ["CheckStatus"]).cmds.includes("LookUp")],
    ]); },
  properties: (m: M) => { const r = rng(8), bad = new Set<string>();
    for (let t = 0; t < 3000; t++) { const u = r() < 0.4; let [s, c] = v(m.init(flags(u))), subs = c.filter((x: any) => tag(x) === "Submit").length, userOnly = true;
      for (let i = 0; i < 7; i++) { const prev = s, k = int(r, 0, 5); let msg: any = null;
        if (k < 3) { const before = tag(s); const msg2 = k === 0 ? "CheckStatus" : "PayPressed"; const o = v(m.on_ui(s, msg2)); s = o[0]; subs += o[1].filter((x: any) => tag(x) === "Submit").length; if (before === "Uncertain" && k === 0 && !o[1].some((x: any) => tag(x) === "LookUp")) bad.add("M6"); }
        else { userOnly = false; const who = r() < 0.6 ? pay(1) : r() < 0.5 ? pay(2) : pay(1, 2); msg = rep(who, ["Accepted", "Refused", "StillUnknown"][int(r, 0, 2)]); const o = v(m.on_server(s, msg)); s = o[0]; subs += o[1].filter((x: any) => tag(x) === "Submit").length; if (!same(who, pay(1)) && !same(prev, s)) bad.add("M3"); }
        if (userOnly && tag(s) === "Paid") bad.add("M1"); if (subs > 1) bad.add("M2"); if (u && subs > 0) bad.add("M4"); if (["Paid", "Declined"].includes(tag(prev)) && !same(prev, s)) bad.add("M5"); } }
    return [...bad].sort(); },
};

// ---- C5 ----
const cfg = (m: M, o: any) => ({ ...v(m.default_scoped_config()), ...o });
export const ws = {
  examples: (m: M) => run([
    ["W1", () => tag(v(m.decide_outbound_enqueue(cfg(m, { max_outbound_queue: 2 }), "Fail", 2, false))) === "FailedFull"],
    ["W2", () => v(m.check_ingress_frame(cfg(m, { max_frame_bytes: 10 }), 11, false, false)) === "CloseTooBig1009"],
    ["W3", () => [1012, 1013, 1014].every((c) => v(m.is_sendable_close_code(c)))],
    ["W3", () => [1005, 1006, 1015].every((c) => !v(m.is_sendable_close_code(c)))],
    ["W4", () => !v(m.heartbeat_should_close(cfg(m, { max_missed_pongs: 2 }), 1)) && v(m.heartbeat_should_close(cfg(m, { max_missed_pongs: 2 }), 2))],
    ["W5", () => v(m.authorize_upgrade(cfg(m, { max_connections: 1 }), false, false, 5)) === "RejectUnauthorized401"],
  ]),
  properties: (m: M) => { const r = rng(9), bad = new Set<string>();
    for (let t = 0; t < 1500; t++) { const cap = int(r, 1, 5), q = int(r, 0, cap), d = v(m.decide_outbound_enqueue(cfg(m, { max_outbound_queue: cap }), ["Fail", "DropNewest", "DropOldest", "Suspend"][int(r, 0, 3)], q, false)); if (d.value > cap) bad.add("W1");
      const size = int(r, 0, 20), big = size > 10, rate = r() < 0.5, ok = r() < 0.5, want = big ? "CloseTooBig1009" : !rate ? "CloseRateLimited1008" : !ok ? "CloseInvalidPayload1007" : "AdmitFrame"; if (v(m.check_ingress_frame(cfg(m, { max_frame_bytes: 10 }), size, rate, ok)) !== want) bad.add("W2");
      const n = int(r, 0, 5), mx = int(r, 1, 4); if (v(m.heartbeat_should_close(cfg(m, { max_missed_pongs: mx }), n)) !== n >= mx) bad.add("W4"); }
    for (let c = 900; c < 5100; c++) if (v(m.is_sendable_close_code(c)) !== ((c >= 1000 && c <= 1003) || (c >= 1007 && c <= 1014) || (c >= 3000 && c <= 4999))) bad.add("W3");
    return [...bad].sort(); },
};
