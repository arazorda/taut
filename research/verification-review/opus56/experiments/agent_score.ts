// E8. Scores what the authoring agents wrote against a reference they never saw.
// Usage: TAUTC=.. TAUT_STD_DIR=.. bun agent_score.ts <folder with A1.. B1..>      (one build at a time)
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs"; import { spawnSync } from "node:child_process"; import { tmpdir } from "node:os"; import { join } from "node:path"; import { pathToFileURL } from "node:url";
import { Project } from "../prototype/rules.ts"; import { rng } from "../prototype/gen.ts"; import { mutants } from "../prototype/mutate.ts"; import { check } from "../prototype/rules.ts"; import { parseUnit } from "../prototype/lang.ts";
const root = process.argv[2], tmp = mkdtempSync(join(tmpdir(), "taut_agents_")); let n = 0;
type V = { window: number; feeFrom: number; pct: bigint };
const V1: V = { window: 30, feeFrom: 15, pct: 15n }, V2: V = { window: 45, feeFrom: 14, pct: 10n };
const c2 = (c: bigint) => `${c / 100n}.${String(c % 100n).padStart(2, "0")}`;
const half = (a: bigint, d: bigint) => { const q = a / d, r = a % d; return 2n * r > d || (2n * r === d && q % 2n === 1n) ? q + 1n : q; };
/** The refund rules, read straight from requirements.md, in whole cents. */
const refund = (v: V, o: any, amt: bigint) => {
  if (amt > o.paid - o.refunded) return "ExceedsRemaining";
  if (!o.damaged && o.final_sale) return "FinalSale";
  if (!o.damaged && o.days > v.window) return "TooLate";
  const fee = !o.damaged && o.days >= v.feeFrom ? half(amt * v.pct, 100n) : 0n; return `${c2(amt - fee)}/${c2(fee)}`;
};
const pickN = (r: any, xs: number[]) => xs[Math.floor(r() * xs.length)];
function refundErrors(M: any, v: V) {
  const r = rng(5); let bad = 0, first = "", N = 4000;
  for (let i = 0; i < N; i++) {
    const paid = BigInt(Math.floor(r() < 0.3 ? r() * 200 : r() * 10_000_001)), refunded = BigInt(Math.floor(r() * Number(paid + 1n))), left = paid - refunded;
    const o = { paid, refunded, days: r() < 0.7 ? pickN(r, [0, 13, 14, 15, 29, 30, 31, 44, 45, 46, 3650]) : Math.floor(r() * 3651), final_sale: r() < 0.25, damaged: r() < 0.25 };
    let amt = r() < 0.2 ? left : r() < 0.2 ? left + 1n : BigInt(Math.floor(r() * Number(left + 1n))); if (r() < 0.3) amt = BigInt(5 * Math.floor(r() * 41)); if (amt < 1n) amt = 1n; if (amt > 10_000_000n) amt = 10_000_000n;
    const got = M.decide({ ...o, paid: c2(paid), refunded: c2(refunded) }, c2(amt)), want = refund(v, o, amt), is = got.ok ? `${got.value.payout}/${got.value.fee}` : String(got.error.kind).split(".").pop();
    if (is !== want) { bad++; first ||= `paid ${c2(paid)}, refunded ${c2(refunded)}, days ${o.days}, final_sale ${o.final_sale}, damaged ${o.damaged}, request ${c2(amt)}: ${is}, should be ${want}`; }
  }
  return { cases: N, wrong: bad, first };
}
/** The hold rules. After change 2, Buy in Unknown may do anything except break rule 3, so it is recorded, not judged. */
function hold(M: any, changed: boolean) {
  const S = ["Holding", "Charging", "Unknown", "Confirmed", "Failed", "Released"], U = ["Buy", "Check", "Cancel"], A = ["Charged", "Rejected", "Timeout", "Expired"]; let wrong = 0, first = "", buyInUnknown = "", steps = 0;
  const same = (what: string, got: any, st: string, cmds: string[]) => { steps++; const is = got.ok ? `${got.value[0].tag}(${got.value[0].value}) [${got.value[1].map((c: any) => `${c.tag}(${c.value})`)}]` : "error"; const w = `${st}(7) [${cmds.map((c) => c + "(7)")}]`; if (is !== w) { wrong++; first ||= `${what}: ${is}, should be ${w}`; } };
  for (const u of [false, true]) same(`init ${u}`, M.init({ seat: 7, charge_unanswered: u }), u ? "Unknown" : "Holding", []);
  for (const s of S) {
    for (const m of U) {
      const got = M.on_ui({ tag: s, value: 7 }, m);
      if (changed && s === "Unknown" && m === "Buy") { buyInUnknown = got.value[1].map((c: any) => c.tag).join("+") || "nothing"; continue; }
      const [t, c] = s === "Holding" && m === "Buy" ? ["Charging", ["Charge"]] : s === "Holding" && m === "Cancel" ? ["Released", ["Release"]] : s === "Unknown" && m === "Check" ? ["Charging", ["Query"]] : [s, []]; same(`${s} + ${m}`, got, t as string, c as string[]);
    }
    for (const a of A) for (const seat of [7, 8]) { const live = s === "Charging" || s === "Unknown", t = seat !== 7 ? s : live && a === "Charged" ? "Confirmed" : live && a === "Rejected" ? "Failed" : live && a === "Timeout" ? "Unknown" : s === "Holding" && a === "Expired" ? "Released" : s; same(`${s} + ${a} for seat ${seat}`, M.on_server({ tag: s, value: 7 }, { seat, answer: a }), t, []); }
  }
  // Can any run of up to 7 steps charge twice?
  const key = (s: any, k: number) => JSON.stringify(s) + k; let front = [{ s: M.init({ seat: 7, charge_unanswered: false }).value[0], k: 0 }], seen = new Set<string>(), doubleCharge = false;
  while (front.length) { const x = front.pop()!; if (seen.has(key(x.s, x.k))) continue; seen.add(key(x.s, x.k)); if (x.k > 1) { doubleCharge = true; break; } for (const g of [...U.map((m) => M.on_ui(x.s, m)), ...A.map((a) => M.on_server(x.s, { seat: 7, answer: a }))]) front.push({ s: g.value[0], k: x.k + g.value[1].filter((c: any) => c.tag === "Charge").length }); }
  return { steps, wrong, first, buyInUnknown, doubleCharge };
}
const load = async (dir: string, arm: string) => {
  if (arm === "B") { const p = new Project(dir), j = await p.run(); return typeof j === "string" ? j : { R: await j.load("Shop.Refund"), H: await j.load("Shop.Hold") }; }
  const src = join(tmp, `s${n}`), out = join(tmp, `o${n++}`); cpSync(join(dir, "src"), join(src, "src"), { recursive: true }); cpSync(join(root, "A1/taut.toml"), join(src, "taut.toml"));
  const b = spawnSync(process.env.TAUTC!, ["build", "--js", "--no-cache", "--no-sourcemap", src, "--out", out], { encoding: "utf8" }); if (b.status !== 0) return b.stdout + b.stderr;
  return { R: await import(pathToFileURL(join(out, "Shop.Refund.mjs")).href), H: await import(pathToFileURL(join(out, "Shop.Hold.mjs")).href) };
};
const noC = (s: string) => s.replace(/--.*$/gm, ""), tok = (s: string) => (noC(s).match(/"[^"]*"|[\w.]+|[^\s\w]/g) ?? []).length;
/** Tokens that run, against tokens that state (ensures, rules, examples, tests, helpers used only by those). */
function sizes(dir: string, arm: string) {
  let run = 0, state = 0;
  for (const f of ["Refund", "Hold"]) { const s = noC(readFileSync(join(dir, "src/Shop", f + ".tt"), "utf8")), all = tok(s); let st = 0;
    if (arm === "B") st = all - tok(parseUnit(s).code);
    else { for (const m of s.matchAll(/^  ensures\b[\s\S]*?(?=^(?:=|  (?:ensures|requires|decreases)\b))/gm)) st += tok(m[0]); for (const m of s.matchAll(/^test [\s\S]*?^\}/gm)) st += tok(m[0]); }
    state += st; run += all - st; }
  return { run, state };
}
const out: any = {};
for (const a of readdirSync(root).filter((x) => /^[AB]\d$/.test(x)).sort()) {
  const arm = a[0], row: any = {}; out[a] = row;
  for (const [ver, dir] of [["v1", join(root, a, "v1")], ["final", join(root, a)]] as const) {
    if (!existsSync(join(dir, "src/Shop/Refund.tt")) || !existsSync(join(dir, "src/Shop/Hold.tt"))) { row[ver] = "not written"; continue; }
    const done = ver === "final" && existsSync(join(root, a, "v1/src")), M = await load(dir, arm); if (typeof M === "string") { row[ver] = "does not build: " + M.trim().split("\n")[0].slice(0, 160); continue; }
    row[ver] = { refund: refundErrors(M.R, done ? V2 : V1), hold: hold(M.H, done), tokens: sizes(dir, arm), changesApplied: done };
  }
  console.error(a, JSON.stringify(row));
}
console.log(JSON.stringify(out, null, 1));
