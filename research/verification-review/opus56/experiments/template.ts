// E9. The starter template's contract: which wrong transfers does it accept, and what does governance say about a harmless edit?
// Usage: TAUTC=.. TAUT_HOME=.. TAUT_STD_DIR=.. bun template.ts
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"; import { spawnSync } from "node:child_process"; import { tmpdir } from "node:os"; import { join } from "node:path";
const tmp = mkdtempSync(join(tmpdir(), "taut_tpl_")), T = process.env.TAUTC!, sh = (a: string[]) => { const r = spawnSync(T, a, { encoding: "utf8", cwd: tmp }); return { code: r.status, out: r.stdout + r.stderr }; };
sh(["init", "base"]); const file = "src/App/Ledger.tt", src = readFileSync(join(tmp, "base", file), "utf8"), ok = "BalancePair { from: from - amount, to: to + amount }";
const variants: Record<string, (s: string) => string> = {
  "unchanged": (s) => s,
  "always refuses": (s) => s.replace("if from < amount {", "if from >= 0 {"),
  "succeeds but moves nothing": (s) => s.replace(ok, "BalancePair { from: from, to: to }"),
  "empties the account": (s) => s.replace(ok, "BalancePair { from: 0, to: from + to }").replace("Amount.max - amount", "Amount.max - from"),
  "refuses an exact balance": (s) => s.replace("from < amount", "from <= amount"),
  "HARMLESS: names the new balance first": (s) => s.replace(ok, "let left = from - amount\n  BalancePair { from: left, to: to + amount }"),
};
const out: any = {};
for (const [name, edit] of Object.entries(variants)) {
  const s = edit(src); if (s === src && name !== "unchanged") throw new Error(name);
  const d = join(tmp, name.replace(/\W+/g, "_")); cpSync(join(tmp, "base"), d, { recursive: true }); writeFileSync(join(d, file), s);
  const v = sh(["verify", "--json", "--no-cache", d]), j = JSON.parse(v.out), f = j.modules.flatMap((m: any) => m.functions).find((x: any) => x.fnName === "transfer"), t = sh(["test", d]), a = sh(["audit", "--diff", join(tmp, "base"), "--z3", d]);
  out[name] = { verify: f?.status ?? String(j.z3Version).slice(0, 120), why: f?.status === "Proved" ? undefined : f?.vcs.filter((c: any) => !c.passed).map((c: any) => c.kind + " " + (c.description ?? "")).join("; "), templateTest: t.code === 0 ? "pass" : "FAIL", audit: { verdict: /^\[(\w+)/.exec(a.out)?.[1], reportsAnyChange: !/Changed:\s+\(none\)/.test(a.out), reasons: [...new Set([...a.out.matchAll(/\[(\w+Change\w*|\w*Weakened|\w*Strengthened)\]/g)].map((m) => m[1]))] } };
}
console.log(JSON.stringify(out, null, 1));
