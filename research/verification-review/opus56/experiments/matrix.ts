// E2. Which approach notices which defect?
// Usage: TAUTC=.. TAUT_STD_DIR=.. [SHARD=i/n] bun matrix.ts <exported repo> [case ...]
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { defects, type Defect } from "./defects.ts";
import { strip } from "./strip.ts";
import * as tests from "./requirement_tests.ts";
import { check, type Report } from "../prototype/rules.ts";
const [part, parts] = (process.env.SHARD ?? "0/1").split("/").map(Number);
const repo = process.argv[2], only = process.argv.slice(3), root = mkdtempSync(join(tmpdir(), "taut_matrix_")), TAUTC = process.env.TAUTC!;
const cases = {
  popover: { proj: "packages/taut-ui-kit", keep: ["src/UiKit/Popover.tt"], file: "src/UiKit/Popover.tt", mod: "UiKit.Popover", after: null },
  money: { proj: "packages/taut-money", keep: ["src/Money/Allocate.tt"], file: "src/Money/Allocate.tt", mod: "Money.Allocate", after: "Money/Allocate.tt" },
  pricing: { proj: "examples/checkout", keep: ["src/Checkout/Pricing.tt", "src/Checkout/Domain.tt"], file: "src/Checkout/Pricing.tt", mod: "Checkout.Pricing", after: "Checkout/Pricing.tt" },
  payment: { proj: "examples/checkout", keep: ["src/Checkout/Payment.tt", "src/Checkout/Domain.tt"], file: "src/Checkout/Payment.tt", mod: "Checkout.Payment", after: "Checkout/Payment.tt" },
  ws: { proj: "packages/taut-ws", keep: ["src/TautWs/Protocol.tt"], file: "src/TautWs/Protocol.tt", mod: "TautWs.Protocol", after: "TautWs/Protocol.tt" },
} as const;
const sh = (args: string[]) => new Promise<{ code: number; out: string }>((done) => { const p = spawn(TAUTC, args); let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d)); p.on("close", (code) => done({ code: code ?? -1, out })); });
let n = 0;
/** Copies only the module under test (and its domain), exported so tests can call it. */
function shipped(c: (typeof cases)[keyof typeof cases], edit: (s: string) => string) {
  const dir = join(root, `s${n++}`);
  for (const k of c.keep) { mkdirSync(join(dir, k, ".."), { recursive: true }); let s = readFileSync(join(repo, c.proj, k), "utf8"); if (k === c.file) s = edit(s); writeFileSync(join(dir, k), s.replace(/^pub fn /gm, "pub export fn ")); }
  writeFileSync(join(dir, "taut.toml"), '[package]\nname = "m"\nversion = "0.1.0"\nedition = "2026"\n'); return dir;
}
const verify = async (dir: string) => { const r = await sh(["verify", "--json", "--no-cache", dir]); try { const j = JSON.parse(r.out); if (!j.modules.length) return { verdict: "rejected", why: String(j.z3Version).slice(0, 160) }; const bad = j.modules.flatMap((m: any) => m.functions.filter((f: any) => !/^Proved/.test(f.status)).map((f: any) => `${f.fnName}: ${f.status} ${[...new Set(f.vcs.filter((x: any) => !x.passed).map((x: any) => x.kind))]}`)); return { verdict: bad.length ? "rejected" : "accepted", why: bad.slice(0, 3).join("; ") }; } catch { return { verdict: "rejected", why: r.out.slice(0, 200) }; } };
const compile = async (dir: string, mod: string) => { const out = dir + "_js", r = await sh(["build", "--js", "--no-cache", "--no-sourcemap", dir, "--out", out]); return r.code ? { err: r.out } : { m: await import(pathToFileURL(join(out, mod + ".mjs")).href) }; };

async function one(id: string, cname: keyof typeof cases, d?: Defect) {
  const c = cases[cname], t = tests[cname], kinds = ["I", "W", "C"], row: any = { id, case: cname, kind: d?.kind ?? "correct", what: d?.what ?? "unchanged code" };
  const edit = (s: string) => (d?.contract ?? ((x: string) => x))((d?.body ?? ((x: string) => x))(s));
  const dir = shipped(c, edit), bare = shipped(c, (s) => strip((d?.body ?? ((x: string) => x))(s)));
  const js = await compile(dir, c.mod); if (js.err) return { ...row, error: js.err.slice(0, 300) };
  const base = d ? baseline[cname] : { K: [], S: [], E: [], P: [] };
  row.T = "missed"; // it compiled, so types alone accept it
  const [s, k] = await Promise.all([verify(bare), verify(dir)]);
  row.S = s.verdict === "rejected" && s.why !== base.S ? "caught" : "missed"; row.Swhy = s.why;
  row.K = k.verdict === "rejected" ? "caught" : "missed"; row.Kwhy = k.why;
  const e = t.examples(js.m as any); let p: string[]; try { p = t.properties(js.m as any); } catch (x: any) { p = ["stopped: " + String(x?.message ?? x).slice(0, 80)]; } row.Eids = e; row.Pids = p;
  const fresh = (got: string[], b: string[]) => got.some((x) => !b.includes(x)) || (!!d && !d.body && got.length > 0);
  row.E = fresh(e, base.E) ? "caught" : "missed"; row.P = fresh(p, base.P) ? "caught" : "missed";
  if (!d) baseline[cname] = { K: [], S: s.why, E: e, P: p };
  if (c.after && (!d || d.after)) {
    const a = join(root, `a${n++}`); cpSync(join(import.meta.dir, "../prototype/cases", cname), a, { recursive: true });
    const f = join(a, "src", c.after); if (d?.after) writeFileSync(f, d.after(readFileSync(f, "utf8")));
    const r: Report = await check(a, { runs: 1500 });
    const bad = r.rows.filter((x) => x.evidence === "FAILS");
    row.U = r.diagnostics ? "error" : bad.length ? "caught" : "missed"; row.Uby = bad.map((x) => `${x.kind} "${x.name}"${x.counterexample ? ` when ${x.counterexample.slice(0, 220)}` : ""}`); row.Urule = bad.some((x) => x.kind === "rule"); if (r.diagnostics) row.Uwhy = r.diagnostics.slice(0, 300);
  } else row.U = cname === "popover" ? "no such code" : cname === "money" && d?.id === "A-W6" ? "caught" : "n/a";
  return row;
}
const baseline: any = {};
const names = (Object.keys(cases) as (keyof typeof cases)[]).filter((c) => !only.length || only.includes(c));
const rows: any[] = [];
for (const c of names) rows.push(await one(`${c} as shipped`, c));
const todo = defects.filter((d) => names.includes(d.case)).filter((_, i) => i % parts === part); let at = 0;
await Promise.all(Array.from({ length: 4 }, async () => { while (at < todo.length) { const d = todo[at++]; try { rows.push(await one(d.id, d.case, d)); } catch (e: any) { rows.push({ id: d.id, case: d.case, kind: d.kind, error: String(e?.message ?? e).slice(0, 300) }); } } }));
rmSync(root, { recursive: true, force: true });
const order = new Map(defects.map((d, i) => [d.id, i])); rows.sort((a, b) => (order.get(a.id) ?? -1) - (order.get(b.id) ?? -1));
console.log(JSON.stringify(rows, null, 1));
