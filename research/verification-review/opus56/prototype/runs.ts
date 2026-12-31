// Rules about every run of a machine.
//
// Proof: each state is reduced to its constructor. Compiled code suggests which constructor-to-constructor
// steps exist; one law per constructor and channel asks the verifier to confirm there are no others. If the
// confirmed graph cannot break the rule, no run of any length can. Otherwise short runs are searched for a
// real failing trace.
import type { Project, Row } from "./rules.ts";
import { show } from "./rules.ts";
import type { Rule, Unit } from "./lang.ts";
import { matching, splitTop } from "./lang.ts";
import { gen, remember, resolve, rng, type Seen } from "./gen.ts";

/** Shows a message without repeating a record the reader already knows is the current one. */
const brief = (m: any, s: any): string => {
  if (typeof m !== "object" || m.tag) return show(m);
  const now = JSON.stringify(s);
  return Object.entries(m).map(([k, v]: [string, any]) => (v && typeof v === "object" && !v.tag ? `${now.includes(JSON.stringify(v)) ? "same" : "other"} ${k}` : show(v))).join(", ");
};

export async function checkRun(p: Project, u: Unit, r: Rule, js: { load: (m: string) => Promise<any> }, runs: number, tautc: null | ((a: string[]) => { out: string })): Promise<Row> {
  const row = (evidence: Row["evidence"], x: Partial<Row> = {}): Row => ({ module: u.module, name: r.name, kind: "rule", evidence, ...x });
  const at = new RegExp(`^(?:pub )?(?:export )?machine ${r.run!.machine} \\{`, "m").exec(u.code);
  if (!at) return row("error", { detail: `no machine ${r.run!.machine}` });
  const open = at.index + at[0].length - 1;
  const f = Object.fromEntries(splitTop(u.code.slice(open + 1, matching(u.code, open) - 1)).map((x) => { const i = x.indexOf(":"); return [x.slice(0, i).trim(), x.slice(i + 1).trim()]; }));
  const target = (s: string) => /(\w+)\([^()]*\)\s*$/.exec(s)?.[1] ?? s;
  const M = await js.load(u.module), init = M[`call_${target(f.init)}`];
  const chans = (["ui_msg", "server_msg"] as const).filter((c) => f[c] && f[c] !== "Never" && (!r.run!.channel || r.run!.channel === c)).map((c) => ({ c, type: f[c], name: target(f[c === "ui_msg" ? "on_ui" : "on_server"]) }));
  const T = (t: string) => resolve(p.types, u.module, t), S = T(f.state) as any, flags = f.flags ? T(f.flags) : null;
  const { prop, n, ctor } = r.run!, [owner, C] = ctor.split("."), isCmd = owner === f.cmd;
  const limit = prop === "at_most" ? n : 0;
  const tag = (s: any) => s.tag ?? s, hits = (cmds: any[]) => (isCmd ? cmds.filter((c) => tag(c) === C).length : 0);
  const ok = (o: any) => (o.ok ? o.value : undefined);
  const whenOk = (fl: any) => { if (!r.when) return true; const w = Object.entries(M).find(([k]) => k === `when_${u.rules.indexOf(r)}`)?.[1] as any; return w ? ok(w(fl)) === true : /^!?flags\.(\w+)$/.test(r.when) && (fl[/\.(\w+)$/.exec(r.when)![1]] === true) !== r.when.startsWith("!"); };
  const start = (next: any, seen: Seen) => { for (let i = 0; i < 200; i++) { const fl = flags ? gen(flags, next, seen) : null; if (fl && !whenOk(fl)) continue; const o = ok(flags ? init(fl) : init()); if (o) return { fl, s: o[0], cmds: o[1] }; } };
  const breaks = (s: any, total: number, prev?: any) => prop === "final" ? prev && tag(prev) === C && JSON.stringify(prev) !== JSON.stringify(s) : isCmd ? total > limit : tag(s) === C;

  // 1. Look for a short failing run.
  const next = rng(11);
  let worst: string[] | undefined, tried = 0;
  for (let len = 1; len <= 7 && !worst; len++) for (let i = 0; i < runs / 4; i++) {
    const seen: Seen = new Map(), b = start(next, seen); if (!b) break;
    let s = b.s, total = hits(b.cmds); remember(S, s, seen); const trace = [`start: ${tag(s)}`]; tried++;
    if (breaks(s, total)) { worst = trace; break; }
    for (let k = 0; k < len; k++) {
      const c = chans[Math.floor(next() * chans.length)], m = gen(T(c.type), next, seen), o = ok(M[`call_${c.name}`](s, m)); if (!o) continue;
      const prev = s; s = o[0]; total += hits(o[1]);
      trace.push(`${c.c === "ui_msg" ? "user" : "server"} ${brief(m, prev)} -> ${tag(s)}${o[1].length ? ` + ${o[1].map(tag).join(", ")}` : ""}`);
      if (breaks(s, total, prev)) { worst = trace; break; }
    }
    if (worst) break;
  }
  if (worst) return row("FAILS", { runs: tried, counterexample: worst.join("\n      ") });
  if (!tautc) return row("tested", { runs: tried });

  // 2. Try to prove it for runs of any length.
  const ctors: any[] = S.c, edge = new Map<string, Set<string>>(), first = new Set<string>(); let odd = false;
  const add = (k: string, v: string) => (edge.get(k) ?? edge.set(k, new Set()).get(k)!).add(v);
  for (let i = 0; i < 4000; i++) {
    const seen: Seen = new Map(), b = start(next, seen); if (b) { first.add(`${tag(b.s)}:${hits(b.cmds)}`); if (b.cmds.length > 1) odd = true; }
    const s = gen(S, next, seen), c = chans[i % chans.length]; remember(S, s, seen); const o = ok(M[`call_${c.name}`](s, gen(T(c.type), next, seen)));
    if (o) { add(`${tag(s)}|${c.c}`, `${tag(o[0])}:${hits(o[1])}`); if (o[1].length > 1) odd = true; }
  }
  const pat = (t: string, name: string) => { const c = (t === f.state ? ctors : (T(t) as any).c).find((x: any) => x.name === name); return `${t}.${name}${c.p ? "(_)" : c.f ? " { .. }" : ""}`; };
  const ix = (name: string) => ctors.findIndex((c) => c.name === name);
  const arms = (t: string, cs: any[], f: (c: any, i: number) => string) => cs.map((c, i) => `  ${pat(t, c.name)} => ${f(c, i)},`).join("\n");
  // One number for the state's constructor, one for how many counted commands came out.
  const helpers = `\nfn state_ix(x: ${f.state}) -> Int\n= match x {\n${arms(f.state, ctors, (_, i) => String(i))}\n}\n` + (isCmd ? `\nfn counted(xs: Array(${f.cmd})) -> Int\n= if Array.len(xs) == 0 {\n  0\n} else if Array.len(xs) == 1 {\n  match xs[0] {\n${arms(f.cmd, (T(f.cmd) as any).c, (c) => (c.name === C ? "1" : "0"))}\n  }\n} else {\n  2\n}\n` : "");
  const may = (set: Iterable<string>) => `let k = state_ix(x: out.0)\n${isCmd ? "  let n = counted(xs: out.1)\n" : ""}  ${[...set].map((e) => { const [k, h] = e.split(":"); return isCmd ? `(k == ${ix(k)} && n == ${h})` : `k == ${ix(k)}`; }).join(" || ") || "false"}`;
  const labels = (fn: string, args: string[]) => { const sig = new RegExp(`fn ${fn}\\(([\\s\\S]*?)\\)\\s*->`).exec(u.code)![1].split(",").map((x) => x.trim()).filter(Boolean); return args.map((a, i) => (sig[i].startsWith("_ ") ? a : `${sig[i].split(":")[0].trim()}: ${a}`)).join(", "); };
  if (odd) return row("tested", { runs: tried });
  let laws = helpers, count = 1;
  const iname = target(f.init);
  laws += flags ? `\nproof law run_init(flags: ${f.flags})${r.when ? `\n  requires ${r.when}` : ""}\n  ensures {\n  let out = ${iname}(${labels(iname, ["flags"])})\n  ${may(first)}\n}\n` : `\nproof law run_init()\n  ensures {\n  let out = ${iname}()\n  ${may(first)}\n}\n`;
  for (const c of chans) for (const k of ctors) {
    const set = edge.get(`${k.name}|${c.c}`) ?? new Set<string>(); count++;
    const goal = prop === "final" ? (k.name === C ? "out.0 == s" : null) : may(set);
    if (goal === null) { count--; continue; }
    laws += `\nproof law run_${c.c}_${k.name}(s: ${f.state}, m: ${c.type})\n  requires state_ix(x: s) == ${ix(k.name)}\n  ensures {\n  let out = ${c.name}(${labels(c.name, ["s", "m"])})\n  ${goal || "false"}\n}\n`;
  }
  const src = p.write(`runs${p.n++}`, (x, pure) => (x === u && pure ? laws : ""));
  let j: any; try { j = JSON.parse(tautc(["verify", "--json", "--no-cache", src]).out); } catch {}
  const got = (j?.modules ?? []).flatMap((m: any) => m.functions).filter((x: any) => x.fnName.startsWith("run_"));
  if (!got.length) return row("tested", { runs: tried, prover: String(j?.z3Version ?? "no answer").slice(0, 200) });
  const allProved = got.length === count && got.every((x: any) => x.status === "Proved");
  if (!allProved) return row("tested", { runs: tried, prover: got.filter((x: any) => x.status !== "Proved").map((x: any) => `${x.fnName} ${x.status}`).join(", ") });
  if (prop === "final") return row("proved", { runs: tried });
  const seenN = new Set<string>(), todo = [...first].map((e) => { const [k, h] = e.split(":"); return [k, +h] as [string, number]; });
  while (todo.length) {
    const [k, h] = todo.pop()!; const key = `${k}:${h}`; if (seenN.has(key)) continue; seenN.add(key);
    if (isCmd ? h > limit : k === C) return row("tested", { runs: tried });
    for (const c of chans) for (const e of edge.get(`${k}|${c.c}`) ?? []) { const [k2, h2] = e.split(":"); todo.push([k2, Math.min(limit + 1, h + +h2)]); }
  }
  return row("proved", { runs: tried });
}
