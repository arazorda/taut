// One claim, two uses. Reads `rule` blocks from proposed Taut and turns each into (1) a stock function the
// stock verifier must show returns true, and (2) an exported function the tester calls with generated inputs.
//   TAUTC=.. TAUT_STD_DIR=.. bun rule.ts cases/tabs
// Parsing and input generation are reused from the first round.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve as abs } from "node:path";
import { pathToFileURL } from "node:url";
import { parseUnit, lowerRanges, readTypes, type Types, type Unit, type Rule } from "../../opus56/prototype/lang.ts";
import { gen, resolve, rng, smaller, useLiterals, type Seen } from "./gen.ts";

const TAUTC = process.env.TAUTC!, STD = process.env.TAUT_STD_DIR!;
export const tautc = (args: string[]) => { const r = spawnSync(TAUTC, ["--std-dir", STD, ...args], { encoding: "utf8", maxBuffer: 1 << 28, timeout: 60_000, input: "" }); return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" }; };
const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith(".tt") ? [join(d, e.name)] : []));
const lawful = (r: Rule) => !/\)\?/.test(r.body); // the stock prover drops the failure path of `f(x)?` (probes/question_mark)
const given = (r: Rule) => [...r.params.filter((p) => p.lo).map((p) => `${p.lo} <= ${p.name} && ${p.name} <= ${p.hi}`), ...(r.when ? [`(${r.when})`] : [])].join(" && ");
const sig = (r: Rule, i: number) => `fn rule_${i}(${r.params.map((p) => `${p.name}: ${p.type}`).join(", ")}) -> Bool${given(r) ? `\n  requires ${given(r)}` : ""}`;
export const asProof = (r: Rule, i: number) => /Array\.sum_by/.test(r.body) // a contract-only measure in stock Taut
  ? `\nproof law rule_${i}(${r.params.map((p) => `${p.name}: ${p.type}`).join(", ")})${given(r) ? `\n  requires ${given(r)}` : ""}\n  ensures {\n${r.body}\n}\n`
  : `\npub ${sig(r, i)}\n  ensures outcome == Ok(true)\n= {\n${r.body}\n}\n`;
/** A rule of the form `let out = f(<its own parameters>) …` is a promise about every call of f, so it can be attached to f as an
 *  `ensures`. Callers then see it as a summary, but only once it is proved. Anything else is checked as a separate function. */
export function attached(r: Rule) { const m = /^let (\w+) = (\w+)\(([^()]*)\)\n([\s\S]+)$/.exec(r.body); return m && m[3].split(",").length === r.params.length && m[3].split(",").every((a, i) => new RegExp(`^(${r.params[i]?.name}: )?${r.params[i]?.name}$`).test(a.trim())) ? { fn: m[2], text: `\n  ensures match outcome {\n    Ok(${m[1]}) => ${r.when ? `!(${r.when}) || ` : ""}{ ${m[4]} },\n    Fail(_) => false,\n  }` } : null; }
export function attach(code: string, rules: Rule[]) { for (const r of rules) { const a = attached(r); if (a) code = code.replace(new RegExp(`(^(?:pub )?(?:export )?fn ${a.fn}\\([^\\n]*(?:\\n  requires [^\\n]*)*)`, "m"), (x) => { const b = / = \S.*$/.exec(x); return b ? x.slice(0, b.index) + a.text + "\n" + b[0].trim() : x + a.text; }); } return code; }
export const proofs = (rs: Rule[]) => rs.map((r, i) => (attached(r) || !lawful(r) ? "" : asProof(r, i))).join("");
export const statusOf = (r: Rule, i: number, st: Record<string, string>) => st[attached(r)?.fn ?? `rule_${i}`];
// `Array.sum_by` exists only in contracts, so the tested copy uses the fold a programmer writes today.
const runnable = (b: string) => b.replace(/Array\.sum_by\((\w+), fn\(x\) => Sum\.from_int\(x\)\)/g, "Array.fold($1, init: Sum.from_int(0), step: fn(acc, x) => acc + Sum.from_int(x))");
export const asTest = (r: Rule, i: number) => `\npub export ${sig(r, i)}\n= {\n${runnable(r.body)}\n}\n`;
const stock = (code: string) => (/^level /m.test(code) ? code : code.replace(/^(module .*)$/m, `$1\nlevel L3${/^realm /m.test(code) ? "" : "\nrealm shared"}`));

export class Case {
  units: { rel: string; unit: Unit }[] = []; types: Types = new Map(); work = mkdtempSync(join(tmpdir(), "one_rule_")); n = 0;
  constructor(public dir: string) {
    for (const f of files(join(dir, "src"))) {
      const src = readFileSync(f, "utf8").replace(/^(rule "(?:[^"\\]|\\.)*") from "(?:[^"\\]|\\.)*"/gm, "$1");
      const unit = parseUnit(src); unit.code = lowerRanges(unit.code); this.units.push({ rel: relative(dir, f), unit });
    }
    for (const { unit } of this.units) readTypes(unit.module, unit.code, this.types);
    readTypes("Std.Ui.OpKey", readFileSync(join(STD, "Std/Ui/OpKey.tt"), "utf8"), this.types);
  }
  main() { return this.units.find((u) => u.unit.rules.length)!.unit; }
  /** Writes a stock project. `code` replaces the main module's code; `extra` is appended to it. */
  write(tag: string, extra: string, code = this.main().code, drop: string[] = []) {
    const out = join(this.work, `${tag}${this.n++}`); mkdirSync(out); cpSync(join(this.dir, "taut.toml"), join(out, "taut.toml"));
    for (const { rel, unit } of this.units) { if (drop.includes(unit.module)) continue; const p = join(out, rel); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, stock(unit === this.main() ? code : unit.code) + (unit === this.main() ? extra : "")); }
    return out;
  }
  /** Status of every function in the main module. A failed safety check anywhere counts as a failure. */
  verify(extra: string, code?: string): { status: Record<string, string>; ms: number; error?: string } {
    const t = performance.now(), v = tautc(["verify", "--json", "--no-cache", this.write("prove", extra, code)]); let j: any;
    try { j = JSON.parse(v.out); } catch { return { status: {}, ms: 0, error: v.out + v.err }; }
    if (!j.modules?.length) return { status: {}, ms: 0, error: j.z3Version };
    return { status: Object.fromEntries(j.modules.filter((m: any) => m.module === this.main().module).flatMap((m: any) => m.functions.map((f: any) => [f.fnName, f.status]))), ms: performance.now() - t };
  }
  async build(extra: string, code?: string): Promise<any | string> {
    const src = this.write("js", extra, code), out = src + "_out", b = tautc(["build", "--js", "--no-cache", "--no-sourcemap", src, "--out", out]);
    return b.code === 0 ? import(pathToFileURL(join(out, this.main().module + ".mjs")).href) : (b.out + b.err).trim();
  }
  done() { rmSync(this.work, { recursive: true, force: true }); }
}
/** `skip`: outside `when` or a precondition. A failing or stopping call makes a rule false. */
export function outcome(fn: any, args: any[]): "holds" | "fails" | "skip" {
  try { const o = fn(...args); if (o.ok) return o.value === false ? "fails" : "holds"; return /^Taut\.Boundary/.test(o.error?.kind ?? "") && /Precondition|Invariant|RangeError|InvalidUtf/.test(o.error?.kind) ? "skip" : "fails"; } catch { return "fails"; }
}
export function search(types: Types, mod: string, r: Rule, fn: any, runs: number, seed = 1, ms = 2000): { runs: number; input?: string } {
  const ts = r.params.map((p) => resolve(types, mod, p.type, p.lo, p.hi)), next = rng(seed), until = performance.now() + ms; let n = 0;
  if (!ts.length) return outcome(fn, []) === "holds" ? { runs: 1 } : { runs: 1, input: "(closed)" };
  for (let i = 0; i < runs * 8 && n < runs && performance.now() < until; i++) {
    const seen: Seen = new Map(); let args = ts.map((t) => gen(t, next, seen)); const o = outcome(fn, args);
    if (o === "skip") continue; n++; if (o === "holds") continue;
    for (let again = true, k = 0; again && k < 300; k++) { again = false; outer: for (let j = 0; j < ts.length; j++) for (const c of smaller(ts[j], args[j])) { const a = args.map((x, q) => (q === j ? c : x)); if (outcome(fn, a) === "fails") { args = a; again = true; break outer; } } }
    return { runs: n, input: r.params.map((p, j) => `${p.name} = ${JSON.stringify(args[j])}`).join(", ") };
  }
  return { runs: n };
}
export { useLiterals };

if (import.meta.main) {
  const c = new Case(abs(process.argv[2])), u = c.main(); useLiterals(u.code);
  const v = c.verify(proofs(u.rules), attach(u.code, u.rules)); if (v.error) console.log(v.error);
  const M = await c.build(u.rules.map(asTest).join("")); if (typeof M === "string") { console.log(M); process.exit(1); }
  let bad = 0;
  for (const [i, r] of u.rules.entries()) { const s = search(c.types, u.module, r, M[`rule_${i}`], 2000), p = statusOf(r, i, v.status); if (s.input) bad = 1;
    console.log(`${s.input ? "FAILS " : p === "Proved" ? "proved" : "tested"}  ${r.name}  [prover: ${p ?? "not asked"}, ran ${s.runs}${s.input ? `, ${s.input}` : ""}]`); }
  const open = Object.entries(v.status).filter(([k, s]) => !k.startsWith("rule_") && s !== "Proved"); if (open.length) console.log("not proved safe:", open);
  console.log(`verify ${v.ms.toFixed(0)} ms`); c.done(); process.exit(bad);
}
