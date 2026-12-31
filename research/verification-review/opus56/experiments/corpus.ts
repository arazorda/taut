// E1 + E7. What the shipped contracts look like, and what the verifier can establish without them.
// Usage: TAUTC=.. TAUT_STD_DIR=.. bun corpus.ts <exported repo>
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"; import { spawn } from "node:child_process"; import { tmpdir } from "node:os"; import { dirname, join, relative } from "node:path";
import { strip } from "./strip.ts";
const repo = process.argv[2], root = mkdtempSync(join(tmpdir(), "taut_corpus_"));
const files = (d: string): string[] => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.name.startsWith(".") ? [] : e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith(".tt") ? [join(d, e.name)] : [])) : []);
const projects = [...readdirSync(join(repo, "packages")).map((x) => join("packages", x)), ...readdirSync(join(repo, "examples")).flatMap((x) => existsSync(join(repo, "examples", x, "taut.toml")) ? [join("examples", x)] : readdirSync(join(repo, "examples", x), { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(repo, "examples", x, e.name, "taut.toml"))).map((e) => join("examples", x, e.name)))].filter((p) => existsSync(join(repo, p, "taut.toml")) && files(join(repo, p, "src")).length);
const run = (dir: string) => new Promise<any>((done) => { const p = spawn(process.env.TAUTC!, ["verify", "--json", "--no-cache", dir]); let o = ""; p.stdout.on("data", (d) => (o += d)); p.stderr.on("data", (d) => (o += d)); p.on("close", () => { try { done(JSON.parse(o)); } catch { done({ modules: [], z3Version: o.slice(0, 200) }); } }); });
const fns = (j: any, own: Set<string>) => (j.modules as any[]).filter((m) => own.has(m.module)).flatMap((m) => m.functions.map((f: any) => ({ id: m.module + "." + f.fnName, status: f.status, det: f.determinacy?.status, mirror: f.specMirrorsBody?.mirrorsBody, bad: [...new Set(f.vcs.filter((v: any) => !v.passed).map((v: any) => v.kind))] })));
const effect = (s: string) => /\buses \{ *\w|\basync\b|^(pub )?(export )?(view|app|remote|foreign)\b|\bView\(/m.test(s.replace(/--.*$/gm, ""));
const out: any = { projects: [], level: { L1: { effects: 0, pure: 0 }, L3: { effects: 0, pure: 0 } }, purePart: { modulesTried: 0, accepted: 0, functions: 0, safe: 0, refusedBecause: {} as Record<string, number> } };
let k = 0; const copy = (p: string, edit: (s: string, f: string) => string) => { const base = join(root, `c${k++}`), d = join(base, p); mkdirSync(dirname(d), { recursive: true }); cpSync(join(repo, "packages"), join(base, "packages"), { recursive: true }); if (!p.startsWith("packages")) cpSync(join(repo, p), d, { recursive: true }); for (const f of files(join(d, "src"))) writeFileSync(f, edit(readFileSync(f, "utf8"), relative(d, f))); return { d, base }; };
const jobs: (() => Promise<void>)[] = [];
for (const p of projects) {
  const src = files(join(repo, p, "src")).map((f) => ({ f: relative(join(repo, p), f), s: readFileSync(f, "utf8") })), own = new Set(src.map((x) => /^module (\S+)/m.exec(x.s)![1]));
  for (const { s } of src) { const l = /^level (L\d)/m.exec(s)?.[1] as "L1" | "L3"; if (out.level[l]) out.level[l][effect(s) ? "effects" : "pure"]++; }
  jobs.push(async () => {
    const a = copy(p, (s) => s), b = copy(p, (s) => (/^level L3/m.test(s) ? strip(s) : s)), [x, y] = await Promise.all([run(a.d), run(b.d)]);
    const X = fns(x, own), Y = fns(y, own).filter((f) => X.some((g) => g.id === f.id));
    out.projects.push({ p, stripError: y.modules.length ? undefined : String(y.z3Version).slice(0, 160), functions: X.length, complete: X.filter((f) => f.det === "Complete").length, under: X.filter((f) => f.det === "Underdetermined").length, none: X.filter((f) => f.det === "Unchecked").length, mirrorFlag: X.filter((f) => f.mirror).length, provedShipped: X.filter((f) => /^Proved/.test(f.status)).length, afterStrip: Y.length, safeAfterStrip: Y.filter((f) => /^Proved/.test(f.status)).length, unsafeAfterStrip: Y.filter((f) => !/^Proved/.test(f.status)).map((f) => `${f.id}: ${f.bad}`) });
    rmSync(a.base, { recursive: true, force: true }); rmSync(b.base, { recursive: true, force: true });
  });
  for (const { f, s } of src) if (/^level L1/m.test(s) && !effect(s)) jobs.push(async () => {
    const c = copy(p, (t, g) => (g === f ? t.replace(/^level L1/m, "level L3") : t)), j = await run(c.d), mod = /^module (\S+)/m.exec(s)![1], F = fns(j, new Set([mod])); out.purePart.modulesTried++;
    if (!j.modules.length) { const why = /^typecheck error: (.{0,70})/.exec(j.z3Version)?.[1]?.replace(/'[^']*'/g, "'…'") ?? String(j.z3Version).slice(0, 80); out.purePart.refusedBecause[why] = (out.purePart.refusedBecause[why] ?? 0) + 1; } else { out.purePart.accepted++; out.purePart.functions += F.length; out.purePart.safe += F.filter((x) => /^Proved/.test(x.status)).length; }
    rmSync(c.base, { recursive: true, force: true });
  });
}
let at = 0; await Promise.all(Array.from({ length: 6 }, async () => { while (at < jobs.length) await jobs[at++](); }));
const sum = (f: string) => out.projects.reduce((a: number, x: any) => a + x[f], 0); out.total = Object.fromEntries(["functions", "complete", "under", "none", "mirrorFlag", "provedShipped", "afterStrip", "safeAfterStrip"].map((f) => [f, sum(f)]));
console.log(JSON.stringify(out, null, 1));
