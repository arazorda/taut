// Prototype checker for the proposed design. It lowers rules and examples to stock Taut, asks the
// stock verifier first, runs compiled code second, and reports what evidence each rule ended up with.
//
//   TAUTC=<tautc> TAUT_STD_DIR=<std> bun rules.ts <project-dir> [--runs N] [--unpinned] [--json] [--lock <file>]
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { clauses, header, lowerRanges, parseUnit, readTypes, type Types, type Unit, type Rule } from "./lang.ts";
import { gen, resolve, rng, smaller, useLiterals, type Seen } from "./gen.ts";
import { mutants } from "./mutate.ts";
import { lowerSums } from "./sums.ts";

const TAUTC = process.env.TAUTC ?? "tautc";
export type Evidence = "proved" | "tested" | "FAILS" | "error";
export type Row = { module: string; name: string; kind: "rule" | "example"; evidence: Evidence; runs?: number; counterexample?: string; detail?: string; prover?: string; from?: string };
export type Question = { about: string; module: string; fn: string; line: number; change: string; input: string; now: string; variant: string };
export type Report = { rows: Row[]; unsafe: { fn: string; may: string[] }[]; questions: Question[]; mutants: { tried: number; pinned: number; same: number }; ms: { prove: number; run: number; unpinned: number }; diagnostics?: string };

export const show = (v: any): string => typeof v === "string" ? JSON.stringify(v) : Array.isArray(v) ? `[${v.map(show).join(", ")}]`
  : v && typeof v === "object" ? (v.tag ? v.tag + (("value" in v) ? `(${show(v.value)})` : Object.keys(v).length > 1 ? ` { ${Object.entries(v).filter(([k]) => k !== "tag").map(([k, x]) => `${k}: ${show(x)}`).join(", ")} }` : "")
    : `{ ${Object.entries(v).map(([k, x]) => `${k}: ${show(x)}`).join(", ")} }`) : String(v);
const size = (v: any) => JSON.stringify(v).length;

function tautc(args: string[]) {
  const r = spawnSync(TAUTC, args, { encoding: "utf8", maxBuffer: 1 << 28 });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}
const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith(".tt") ? [join(d, e.name)] : []));

/** No level is written. A module with no effects is treated as provable; the rest is checked by running. */
export const isPure = (code: string) => !/^\s*level L1/m.test(code) && !/\buses \{ *\w|^(pub )?(export )?(view|app|remote)\b|\basync\b/m.test(code);
export function withLevel(code: string) {
  if (/^level /m.test(code)) return code;
  const realm = /^realm /m.test(code) ? "" : "\nrealm shared";
  const arr = /^import Core\.Array$/m.test(code) ? "" : "\nimport Core.Array"; // the lowering counts commands
  return code.replace(/^(module .*)$/m, `$1\nlevel ${isPure(code) ? "L3" : "L1"}${realm}${arr}`);
}
const plain = (t: string) => t.replace(/\((\w+) in \S+?\.\.=[^)]+\)/, "($1)");
const params = (r: Rule) => r.params.map((p) => `${p.name}: ${plain(p.type)}`).join(", ");
const each = (r: Rule) => r.params.flatMap((p) => { const q = /^Array\((\w+) in (\S+?)\.\.=([^)]+)\)$/.exec(p.type); return q ? [`Array.all(${p.name}, fn(q) => ${q[2]} <= q && q <= ${q[3]})`] : []; });
const given = (r: Rule) => [...each(r), ...r.params.filter((p) => p.lo).map((p) => `${p.lo} <= ${p.name} && ${p.name} <= ${p.hi}`), ...(r.when ? [`(${r.when})`] : [])].join(" && ");
const asLaw = (r: Rule, i: number) => `\nproof law rule_${i}(${params(r)})${given(r) ? `\n  requires ${given(r)}` : ""}\n  ensures {\n${r.body}\n}\n`;
const asFn = (r: Rule, i: number) => `\npub export fn rule_${i}(${params(r)}) -> Bool${given(r) ? `\n  requires ${given(r)}` : ""}\n= {\n${r.body}\n}\n`;

export class Project {
  units: { rel: string; unit: Unit }[] = []; types: Types = new Map(); work = mkdtempSync(join(tmpdir(), "taut_rules_"));
  constructor(public dir: string) {
    for (const f of files(join(dir, "src"))) { const unit = parseUnit(readFileSync(f, "utf8")); unit.code = lowerRanges(unit.code); this.units.push({ rel: relative(dir, f), unit }); }
    for (const { unit } of this.units) readTypes(unit.module, unit.code, this.types);
    const key = join(process.env.TAUT_STD_DIR ?? "", "Std/Ui/OpKey.tt");
    if (existsSync(key)) readTypes("Std.Ui.OpKey", readFileSync(key, "utf8"), this.types);
  }
  write(name: string, extra: (u: Unit, pure: boolean) => string, patch?: { module: string; code: string }) {
    const out = join(this.work, name); rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
    if (existsSync(join(this.dir, "taut.toml"))) cpSync(join(this.dir, "taut.toml"), join(out, "taut.toml"));
    for (const { rel, unit } of this.units) {
      mkdirSync(dirname(join(out, rel)), { recursive: true });
      const prove = !name.startsWith("js"), pure = isPure(patch?.module === unit.module ? patch.code : unit.code);
      const code = withLevel(lowerSums(patch?.module === unit.module ? patch.code : unit.code, this.types, unit.module, prove));
      const more = extra(unit, pure);
      writeFileSync(join(out, rel), code + (prove ? more : lowerSums(more, this.types, unit.module, false)));
    }
    return out;
  }
  /** `f(x) fails E`, and `f(x)?`: in an example a failure means it does not hold; in a rule it means the rule does not apply. */
  outcome(body: string, onFail: boolean) {
    const q = /^([\s\S]+\))\s+fails\s+(?:\w+\.)*(\w+)$/.exec(body.trim());
    if (/\btry\b/.test(body) || (!q && !/\)\?/.test(body))) return body;
    const owner = this.units.map(({ unit: u }) => sigs(u.code).filter((s) => new RegExp(`\\b${s.name}\\(`).test(body)).map((s) => clauses(header(u.code, s.at), "fails")[0]).find(Boolean)).find(Boolean);
    const err = [...this.types].find(([n, t]) => t.ty.k === "enum" && (n === owner || n.endsWith("." + owner)))?.[1].ty as any;
    if (!err) return body;
    const name = owner!.split(".").pop();
    const arms = err.ctors.map((c: any) => `  ${name}.${c.name}${c.fields ? " { .. }" : c.payload ? "(_)" : ""} => ${q ? c.name === q[2] : onFail},`).join("\n");
    return `try {\n${q ? `  let _ = ${q[1]}?\n  false` : body}\n} catch {\n${arms}\n}`;
  }
  n = 0;
  /** Compiles with rules and examples as callable functions. Returns an importer, or the compiler's message. */
  async run(patch?: { module: string; code: string }): Promise<{ load: (m: string) => Promise<any> } | string> {
    const tag = `js${this.n++}`;
    const src = this.write(tag, (u) => u.rules.map((r, i) => (r.run ? "" : asFn({ ...r, body: this.outcome(r.body, true) }, i))).join("") + u.examples.map((e, i) => `\npub export fn example_${i}() -> Bool\n= {\n${this.outcome(e.body, false)}\n}\n`).join("") + exported(u, patch?.module === u.module ? patch.code : u.code), patch);
    const out = join(this.work, tag + "_out");
    const b = tautc(["build", "--js", "--no-cache", "--no-sourcemap", src, "--out", out]);
    if (b.code !== 0) return (b.out + b.err).trim();
    return { load: (m) => import(pathToFileURL(join(out, m + ".mjs")).href) };
  }
}
/** Lets the checker call every plain function directly, to compare a variant with the original. */
const sigs = (code: string) => [...code.matchAll(/^(pub )?(export )?fn (\w+)\(([\s\S]*?)\)\s*->\s*([^\n=]+?)(?=\s*(?:\n|=|\s(?:fails|uses|requires|ensures|decreases)\s))/gm)].map((m) => ({ name: m[3], exported: !!m[2], params: m[4].replace(/--.*$/gm, "").split(/,(?![^(]*\))/).map((p) => p.trim()).filter(Boolean).map((p) => { const q = /^(_ )?(\w+)\s*:\s*(.+)$/.exec(p)!; return { positional: !!q?.[1], name: q?.[2], type: q?.[3] }; }), ret: m[5].trim(), at: m.index! }));
const exported = (u: Unit, code: string) => sigs(code).filter((s) => s.params.every((p) => p.name) && !clauses(header(code, s.at), "fails").length).map((s) => {
  const req = clauses(header(code, s.at), "requires").map((c) => "\n  requires " + c).join("");
  return `\npub export fn call_${s.name}(${s.params.map((p) => `${p.name}: ${p.type}`).join(", ")}) -> ${s.ret}${req}\n= ${s.name}(${s.params.map((p) => (p.positional ? p.name : `${p.name}: ${p.name}`)).join(", ")})\n`;
}).join("");

type Outcome = { state: "holds" | "fails" | "skip"; why?: string };
function call(fn: any, args: any[]): Outcome & { value?: any } {
  try {
    const o = fn(...args);
    if (!o.ok && !/^Taut\.Boundary/.test(o.error?.kind ?? "")) return { state: "holds", value: { tag: "fails " + String(o.error?.kind ?? "").split(".").pop() } };
    if (!o.ok) return { state: /Precondition|Invariant|RangeError|InvalidUtf/.test(o.error?.kind ?? "") ? "skip" : "fails", why: o.error?.message };
    return { state: o.value === false ? "fails" : "holds", value: o.value };
  } catch (e: any) { return { state: "fails", why: "stopped: " + String(e?.message ?? e).slice(0, 160), value: "stops" }; }
}
export function search(types: Types, mod: string, r: Rule, fn: any, runs: number, seed = 1) {
  const ts = r.params.map((p) => resolve(types, mod, p.type, p.lo, p.hi)), next = rng(seed);
  let done = 0; const until = performance.now() + 1500; // large inputs can be slow; the count is reported
  for (let i = 0; i < runs * 8 && done < runs && (done < 50 || performance.now() < until); i++) {
    const seen: Seen = new Map();
    let args = ts.map((t) => gen(t, next, seen)), o = call(fn, args);
    if (o.state === "skip") continue;
    done++;
    if (o.state !== "fails") { if (!ts.length) break; continue; }
    for (let again = true, n = 0; again && n < 400; n++) {
      again = false;
      outer: for (let j = 0; j < ts.length; j++) for (const c of smaller(ts[j], args[j])) {
        const t = args.map((a, k) => (k === j ? c : a)), q = call(fn, t);
        if (q.state === "fails") { args = t; o = q; again = true; break outer; }
      }
    }
    return { runs: done, counterexample: r.params.map((p, j) => `${p.name} = ${show(args[j])}`).join(", ") || "(no inputs)", why: o.why };
  }
  return { runs: done };
}

export async function check(dir: string, opt: { runs?: number; prove?: boolean; unpinned?: boolean; all?: boolean; seed?: number } = {}): Promise<Report> {
  const p = new Project(dir), runs = opt.runs ?? 2000, seed = opt.seed ?? 1;
  const rep: Report = { rows: [], unsafe: [], questions: [], mutants: { tried: 0, pinned: 0, same: 0 }, ms: { prove: 0, run: 0, unpinned: 0 } };
  let t = performance.now();
  const status = new Map<string, any>();
  if (opt.prove !== false) {
    const src = p.write("prove", (u, pure) => (pure ? u.rules.map((r, i) => (r.run || /\btry\b|\)\?|\)\s+fails\s/.test(r.body) ? "" : asLaw(r, i))).join("") : ""));
    const v = tautc(["verify", "--json", "--no-cache", src]);
    let j: any; try { j = JSON.parse(v.out); } catch { rep.diagnostics = v.out + v.err; }
    if (j && !j.modules?.length) rep.diagnostics = j.z3Version;
    for (const m of j?.modules ?? []) for (const f of m.functions) {
      status.set(`${m.module}.${f.fnName}`, f);
      const bad = f.vcs.filter((c: any) => !c.passed && c.kind !== "ProofLaw").map((c: any) => c.kind);
      if (bad.length) rep.unsafe.push({ fn: `${m.module}.${f.fnName}`, may: [...new Set<string>(bad)] });
    }
  }
  rep.ms.prove = performance.now() - t; t = performance.now();
  useLiterals(p.units.map((x) => x.unit.code).join("\n"));
  const js = await p.run();
  if (typeof js === "string") { rep.diagnostics = js; rep.rows = p.units.flatMap(({ unit: u }) => [...u.rules, ...u.examples].map((r) => ({ module: u.module, name: r.name, kind: r.kind, evidence: "error" as const }))); return rep; }
  for (const { unit: u } of p.units) {
    if (!u.rules.length && !u.examples.length) continue;
    const M = await js.load(u.module);
    for (const [i, r] of u.rules.entries()) {
      if (r.run) { const { checkRun } = await import("./runs.ts"); rep.rows.push(await checkRun(p, u, r, js, runs, tautc)); continue; }
      const st = status.get(`${u.module}.rule_${i}`)?.status;
      const s = search(p.types, u.module, r, M[`rule_${i}`], st === "Proved" ? Math.min(runs, 200) : runs, seed);
      rep.rows.push({ module: u.module, name: r.name, kind: "rule", evidence: s.counterexample ? "FAILS" : st === "Proved" ? "proved" : "tested", runs: s.runs, counterexample: s.counterexample, detail: s.why, prover: st ?? "not run" });
    }
    for (const [i, e] of u.examples.entries()) {
      const o = call(M[`example_${i}`], []);
      rep.rows.push({ module: u.module, name: e.name, kind: "example", evidence: o.state === "holds" ? "tested" : "FAILS", from: e.from, detail: o.why });
    }
  }
  rep.ms.run = performance.now() - t; t = performance.now();
  if (opt.unpinned) await unpinned(p, rep, js, seed, opt.all);
  rep.ms.unpinned = performance.now() - t;
  rmSync(p.work, { recursive: true, force: true });
  return rep;
}

/** Near-miss versions of the code that satisfy every rule and example are decisions nobody has confirmed. */
async function unpinned(p: Project, rep: Report, js: { load: (m: string) => Promise<any> }, seed: number, all = false) {
  const { checkRun } = await import("./runs.ts");
  for (const { unit: u } of p.units) {
    if (!all && !u.rules.length && !u.examples.length) continue;
    const base = await js.load(u.module), fns = sigs(u.code);
    for (const m of mutants(u.code, p.types, u.module)) {
      const b = await p.run({ module: u.module, code: m.code });
      if (typeof b === "string") continue; // does not type-check, so not a real alternative
      rep.mutants.tried++;
      const M = await b.load(u.module);
      const caught = u.examples.some((_, i) => call(M[`example_${i}`], []).state !== "holds")
        || u.rules.some((r, i) => !r.run && search(p.types, u.module, r, M[`rule_${i}`], 400, seed + 7).counterexample)
        || (await Promise.all(u.rules.filter((r) => r.run).map((r) => checkRun(p, u, r, b, 400, null)))).some((x) => x.evidence === "FAILS");
      if (caught) { rep.mutants.pinned++; continue; }
      // Prefer showing the difference through a public function.
      let q: Question | undefined;
      for (const f of [...fns].sort((a, b) => Number(b.exported) - Number(a.exported))) {
        let ts; try { ts = f.params.map((x) => resolve(p.types, u.module, x.type)); } catch { continue; }
        const next = rng(seed + 3); let best: any[] | undefined;
        const via = (m: any) => m[`call_${f.name}`] ?? m[f.name]; if (!via(base)) continue;
        const differs = (args: any[]) => { const a = call(via(base), args), c = call(via(M), args); return a.state !== "skip" && c.state !== "skip" && JSON.stringify(a.value) !== JSON.stringify(c.value); };
        for (let i = 0; i < 1500; i++) { const seen: Seen = new Map(), args = ts.map((x) => gen(x, next, seen)); if ((!best || size(args) < size(best)) && differs(args)) best = args; }
        if (!best) continue;
        for (let again = true, n = 0; again && n < 200; n++) { again = false; outer: for (let j = 0; j < ts.length; j++) for (const c of smaller(ts[j], best[j])) { const a2: any[] = best.map((a, k) => (k === j ? c : a)); if (differs(a2)) { best = a2; again = true; break outer; } } }
        q = { about: m.about, module: u.module, fn: m.fn, line: m.line, change: m.change, input: `${f.name}(${best.map(show).join(", ")})`, now: show(call(via(base), best).value), variant: show(call(via(M), best).value) };
        break;
      }
      if (!q) rep.mutants.same++; else if (q.about !== "other" && !rep.questions.some((o) => o.input === q!.input && o.variant === q!.variant)) rep.questions.push(q);
    }
  }
}

export function print(rep: Report) {
  if (rep.diagnostics) console.log(rep.diagnostics + "\n");
  const mark = { proved: "proved for every input", tested: "tested", FAILS: "FAILS", error: "not checked" } as const;
  for (const r of rep.rows) {
    const how = r.evidence === "tested" && r.kind === "rule" ? `tested on ${r.runs} inputs, not proved${r.prover ? ` (prover: ${r.prover})` : ""}` : r.evidence === "tested" ? "holds" : mark[r.evidence];
    console.log(`${r.evidence === "FAILS" ? "x" : r.evidence === "proved" ? "=" : r.evidence === "error" ? "-" : "~"} ${r.kind} "${r.name}": ${r.detail && r.evidence !== "FAILS" ? r.detail : how}${r.counterexample ? `\n    when ${r.counterexample}` : ""}${r.evidence === "FAILS" && r.detail ? `\n    ${r.detail}` : ""}`);
  }
  for (const u of rep.unsafe) console.log(`! ${u.fn} may stop at run time (${u.may.join(", ")}); the check stays in the build`);
  if (rep.questions.length) console.log(`\n${rep.questions.length} decisions that no rule or example settles:`);
  for (const q of rep.questions) console.log(`? ${q.fn}, line ${q.line}: ${q.input}\n    gives ${q.now}; with ${q.change} it would give ${q.variant}`);
}

if (import.meta.main) {
  const a = process.argv.slice(2), flag = (n: string) => a.includes(n), val = (n: string) => (a.includes(n) ? a[a.indexOf(n) + 1] : undefined);
  const rep = await check(a[0], { runs: Number(val("--runs") ?? 2000), unpinned: flag("--unpinned") || flag("--all"), all: flag("--all"), seed: Number(val("--seed") ?? 1) });
  let bad = rep.rows.some((r) => r.evidence === "FAILS" || r.evidence === "error") || !!rep.diagnostics;
  const lock = val("--lock");
  if (lock) { // evidence may improve silently, never weaken silently
    const now = Object.fromEntries(rep.rows.map((r) => [`${r.module}: ${r.name}`, r.evidence])), old = existsSync(lock) ? JSON.parse(readFileSync(lock, "utf8")) : {};
    for (const [k, v] of Object.entries(old)) if (!(k in now)) { console.log(`x rule removed: ${k}`); bad = true; } else if (v === "proved" && now[k] !== "proved") { console.log(`x was proved, now ${now[k]}: ${k}`); bad = true; }
    if (!bad) writeFileSync(lock, JSON.stringify(now, null, 1) + "\n");
  }
  if (flag("--json")) console.log(JSON.stringify(rep, null, 1)); else print(rep);
  process.exit(bad ? 1 : 0);
}
