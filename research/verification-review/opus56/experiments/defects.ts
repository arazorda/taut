// The defect catalogue as source edits. `body` edits the shipped implementation, `contract` edits the
// shipped `ensures` in the same way (a correlated mistake), `after` edits the rewritten module.
type Edit = (s: string) => string;
const slice = (s: string, fn: string): [number, number, number] => {
  const a = s.search(new RegExp(`^(?:pub )?(?:export )?fn ${fn}\\(`, "m")); if (a < 0) throw new Error("no fn " + fn);
  const eq = a + s.slice(a).search(/^= |\) -> .*= /m), next = s.slice(eq + 1).search(/^(?:pub |export |fn |proof |rule |example |test |-- |@complete)/m);
  return [a, eq, next < 0 ? s.length : eq + 1 + next];
};
const swap = (part: string, from: string | RegExp, to: string, all: boolean) => { const r = typeof from === "string" ? (all ? part.split(from).join(to) : part.replace(from, () => to)) : part.replace(from, to); if (r === part) throw new Error("edit did not apply: " + from); return r; };
const body = (fn: string, from: string | RegExp, to: string, all = false): Edit => (s) => { const [, b, c] = slice(s, fn); return s.slice(0, b) + swap(s.slice(b, c), from, to, all) + s.slice(c); };
const spec = (fn: string, from: string | RegExp, to: string, all = false): Edit => (s) => { const [a, b] = slice(s, fn); return s.slice(0, a) + swap(s.slice(a, b), from, to, all) + s.slice(b); };
const whole = (fn: string, to: string): Edit => (s) => { const [, b, c] = slice(s, fn); return s.slice(0, b) + `= ${to}\n\n` + s.slice(c); };
const both = (...e: Edit[]): Edit => (s) => e.reduce((x, f) => f(x), s);
export type Defect = { id: string; case: "popover" | "money" | "pricing" | "payment" | "ws"; kind: "I" | "C" | "W"; what: string; body?: Edit; contract?: Edit; after?: Edit };

const line = "Decimal.mul_int(l.unit_price, l.qty)", taxed = `${line} + Decimal.mul(${line}, tax_rate, to: 2, round: HalfEven)`;
const perLine = `Checkout.Domain.Usd.from_decimal(Array.fold(items, init: 0.00d, invariant (i, acc) => acc >= 0.00d && acc <= Decimal.mul_int(130_000.00d, i) && acc == Array.prefix_sum_by(items, i, fn(l) => ${taxed}), step: fn(acc, l) => acc + (${taxed})))`;
const okBlock = /Ok\(tot\) => \{[\s\S]*?\n    \},/;
const exact = (e: string) => spec("total_halfeven", okBlock, `Ok(tot) => tot == Checkout.Domain.Usd.from_decimal(${e}),`);
const sum = `Array.sum_by(items, fn(l) => ${line})`;
const P = (id: string, what: string, b: Edit, c: Edit, a: Edit): Defect[] => [
  { id: `B-I${id}`, case: "pricing", kind: "I", what, body: b, after: a }, { id: `B-C${id}`, case: "pricing", kind: "C", what, body: b, contract: c, after: a }];
const M = (id: string, what: string, b: Edit, c: Edit, a: Edit): Defect[] => [
  { id: `M-I${id}`, case: "payment", kind: "I", what, body: b, after: a }, { id: `M-C${id}`, case: "payment", kind: "C", what, body: b, contract: c, after: a }];
const late = (id: string) => `State.Declined { intent, .. } => match msg.reply {\n    Reply.Accepted(r) => (State.Paid { intent: intent, receipt: r }, []),\n    Reply.Refused(_) => (state, []),\n    Reply.StillUnknown => (state, []),\n  },`;

export const defects: Defect[] = [
  { id: "P-I1", case: "popover", kind: "I", what: "toggle while shown stays shown", body: body("transition", "PopoverState.Shown { .. } => PopoverState.Hidden", "PopoverState.Shown { .. } => state") },
  { id: "P-I2", case: "popover", kind: "I", what: "hide is ignored", body: body("transition", "PopoverMsg.Hide => PopoverState.Hidden", "PopoverMsg.Hide => state") },
  { id: "P-I3", case: "popover", kind: "I", what: "placement always Bottom", body: body("transition", "placement: placement }", "placement: PopoverPlacement.Bottom }", true) },
  { id: "P-C1", case: "popover", kind: "C", what: "toggle while shown stays shown", body: body("transition", "PopoverState.Shown { .. } => PopoverState.Hidden", "PopoverState.Shown { .. } => state"), contract: spec("transition", "PopoverState.Shown { .. } => next == PopoverState.Hidden", "PopoverState.Shown { .. } => next == state") },

  { id: "A-W1", case: "money", kind: "W", what: "even split returns nothing", body: whole("split_even", "{\n  let none: Array(Int) = []\n  none\n}"), after: body("split_even", /shares\([\s\S]*done: \[\]\)/, "{\n  let none: Array(Int) = []\n  none\n}") },
  { id: "A-W2", case: "money", kind: "W", what: "even split gives everything to the first slot", body: body("split_even", "res.items\n", "Array.set(Array.map(res.items, fn(_x) => 0), 0, value: total)\n"), after: body("shares", "base + 1", "base * parts + spare") },
  { id: "A-W2b", case: "money", kind: "W", what: "even split returns one share holding everything", body: whole("split_even", "{\n  let one: Array(Int) = [total]\n  one\n}"), after: body("split_even", /shares\([\s\S]*done: \[\]\)/, "{\n  let one: Array(Int) = [total]\n  one\n}") },
  { id: "A-I1", case: "money", kind: "I", what: "even split drops the remainder", body: body("split_even_loop", "acc.base_share + 1", "acc.base_share"), after: body("shares", "base + 1", "base") },
  { id: "A-I2", case: "money", kind: "I", what: "even split gives spare units to the last slots", body: body("split_even_loop", "acc.count < acc.remainder", "acc.count >= acc.target_parts - acc.remainder"), after: body("shares", "Array.len(done) < spare", "Array.len(done) >= parts - spare") },
  { id: "A-W3", case: "money", kind: "W", what: "smallest fractions get the spare units", body: body("allocate_weighted", "(10_000_000 - rem) * 1_000 + idx", "rem * 1_000 + idx"), after: body("allocate_weighted", "(sum - total * w % sum) * 1_000", "(total * w % sum) * 1_000") },
  { id: "A-W4", case: "money", kind: "W", what: "ties go to the higher index", body: both(body("allocate_weighted", "* 1_000 + idx", "* 1_000 + (999 - idx)"), body("allocate_weighted", "let raw_idx = k % 1_000", "let raw_idx = 999 - k % 1_000")), after: body("allocate_weighted", "* 1_000 + Array.len(acc)", "* 1_000 + (999 - Array.len(acc))") },
  { id: "A-W5", case: "money", kind: "W", what: "weights are ignored", body: both((s) => { const [a, b, c] = slice(s, "allocate_weighted"); return s.slice(0, a) + s.slice(a, b).replace(/\bweights\b/g, "raw_weights") + s.slice(b, c).replace("= {\n", "= {\n  let weights = Array.map(raw_weights, fn(_w) => 1)\n") + s.slice(c); }), after: both(body("allocate_weighted", "total * w / sum", "total / Array.len(weights)"), body("allocate_weighted", "total * w % sum", "total % Array.len(weights)")) },
  { id: "A-W5b", case: "money", kind: "W", what: "weights are ignored (each counted as 1)", body: (s) => s.replace(/if 1 <= (?:raw_)?w && (?:raw_)?w <= 10_000 \{\s*(?:raw_)?w\s*\} else \{\s*1\s*\}/g, "1"), after: both(body("allocate_weighted", "total * w / sum", "total / Array.len(weights)"), body("allocate_weighted", "total * w % sum", "total % Array.len(weights)")) },
  { id: "A-I3", case: "money", kind: "I", what: "leftover units are dropped", body: body("allocate_weighted", /rem_res\.out\n\}/, "fold_res.floors\n}"), after: body("allocate_weighted", "p.0 + 1", "p.0") },
  { id: "A-W6", case: "money", kind: "W", what: "an invalid weight silently receives money (as shipped)" },

  ...P("1", "tax rounds up", body("total_halfeven", "round: HalfEven", "round: Ceil"), spec("total_halfeven", "round: HalfEven", "round: Ceil"), body("total", "round: HalfEven", "round: Ceil")),
  ...P("2", "tax rounds down", body("total_halfeven", "round: HalfEven", "round: Floor"), spec("total_halfeven", "round: HalfEven", "round: Floor"), body("total", "round: HalfEven", "round: Floor")),
  ...P("3", "quantity ignored", whole("total_halfeven", "total(items: Array.map(items, fn(l) => Checkout.Domain.LineItem { ..l, qty: 1 }), tax_rate: tax_rate, round: HalfEven)"), exact(`Array.sum_by(items, fn(l) => l.unit_price) + Decimal.mul(Array.sum_by(items, fn(l) => l.unit_price), tax_rate, to: 2, round: HalfEven)`), body("subtotal", "Decimal.mul_int(l.unit_price, l.qty)", "Decimal.mul_int(l.unit_price, 1)")),
  ...P("4", "tax rounded per line", whole("total_halfeven", perLine), exact(`Array.sum_by(items, fn(l) => ${taxed})`), whole("total", `Checkout.Domain.Usd.from_decimal(Array.sum_by(items, fn(l) => ${taxed}))`)),
  ...P("5", "tax omitted", whole("total_halfeven", "subtotal(items: items)"), exact(sum), whole("total", "subtotal(items)")),

  ...M("1", "paying again while uncertain submits again", body("on_ui", "UiMsg.PayPressed => (state, []),", "UiMsg.PayPressed => (State.Sending(i), [Cmd.Submit(i)]),"), spec("on_ui", "UiMsg.PayPressed => res.0 == state && Array.len(res.1) == 0,", "UiMsg.PayPressed => is_sending(state: res.0) && Array.len(res.1) == 1 && res.1[0] == Cmd.Submit(i),"), body("on_ui", "UiMsg.PayPressed => (state, []),", "UiMsg.PayPressed => (State.Sending(i), [Cmd.Submit(i)]),")),
  ...M("2", "checking the status submits instead of looking up", body("on_ui", "[Cmd.LookUp(i)]", "[Cmd.Submit(i)]"), spec("on_ui", "is_lookup_cmd(cmd: res.1[0]) && res.1[0] == Cmd.LookUp(i)", "res.1[0] == Cmd.Submit(i)"), body("on_ui", "[Cmd.LookUp(i)]", "[Cmd.Submit(i)]")),
  ...M("3", "a stale reply is accepted (only the order id is compared)", body("on_server", "msg.intent != i {", "msg.intent.order_id != i.order_id {", true), spec("on_server", "msg.intent != i {", "msg.intent.order_id != i.order_id {", true), body("settle", "msg.intent != current", "msg.intent.order_id != current.order_id")),
  ...M("4", "an unknown outcome returns to Ready", body("on_server", "(State.Uncertain(i), [])", "(State.Ready(i), [])", true), spec("on_server", /State\.Uncertain\(ui\) => ui == i,\n(\s+)State\.Ready\(_\) => false,/g, "State.Ready(ui) => ui == i,\n$1State.Uncertain(_) => false,"), body("settle", "State.Uncertain(current)", "State.Ready(current)")),
  ...M("5", "a restored uncertain tab starts Ready", body("init", "(State.Uncertain(intent), [])", "(State.Ready(intent), [])"), spec("init", "true => is_uncertain(state: res.0)", "true => !is_uncertain(state: res.0)"), (s) => s.replace("(State.Uncertain(intent), [])", "(State.Ready(intent), [])")),
  ...M("6", "a late reply overwrites Declined", body("on_server", /State\.Declined \{ \.\. \} => \(state, \[\]\),/, late("")), spec("on_server", /\n      State\.Declined \{ \.\. \} => res\.0 == state,/, "\n      State.Declined { intent, .. } => match msg.reply {\n        Reply.Accepted(r) => res.0 == State.Paid { intent: intent, receipt: r },\n        Reply.Refused(_) => res.0 == state,\n        Reply.StillUnknown => res.0 == state,\n      },"), body("on_server", /State\.Declined \{ \.\. \} => \(state, \[\]\),/, late(""))),

  { id: "W-I1", case: "ws", kind: "I", what: "queue admits one item too many", body: body("decide_outbound_enqueue", "queued < cfg.max_outbound_queue", "queued <= cfg.max_outbound_queue"), after: body("decide_outbound_enqueue", "queued < cfg.max_outbound_queue", "queued <= cfg.max_outbound_queue") },
  ...(["body", "after"] as const).slice(0, 1).map(() => { const e = body("check_ingress_frame", /frame_bytes > cfg\.max_frame_bytes \{\n  IngressDecision\.CloseTooBig1009\n\} else if !within_rate_limit \{\n  IngressDecision\.CloseRateLimited1008/, "!within_rate_limit {\n  IngressDecision.CloseRateLimited1008\n} else if frame_bytes > cfg.max_frame_bytes {\n  IngressDecision.CloseTooBig1009"); return { id: "W-I2", case: "ws", kind: "I", what: "rate limit checked before size", body: e, after: e } as Defect; }),
  { id: "W-I3", case: "ws", kind: "I", what: "heartbeat closes one pong late", body: body("heartbeat_should_close", ">=", ">"), after: body("heartbeat_should_close", ">=", ">") },
  { id: "W-C1", case: "ws", kind: "C", what: "1012 to 1014 treated as unsendable (as shipped)", after: body("is_sendable_close_code", "code <= 1014", "code <= 1011") },
];
