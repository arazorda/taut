// E4. Feedback time for one claim, on the same code: proving it, testing it, and doing nothing because nothing changed.
//   bun exp/timing.ts <fast-check>    medians of 7, one process at a time
import { spawnSync } from "node:child_process"; import { readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs"; import { join } from "node:path";
import { Case, asTest, attach, proofs, search, useLiterals } from "../rule.ts";
const TAUTC = process.env.TAUTC!, STD = process.env.TAUT_STD_DIR!, med = (f: () => number) => Array.from({ length: 7 }, f).sort((a, b) => a - b)[3];
const run = (args: string[]) => { const t = performance.now(), r = spawnSync(TAUTC, ["--std-dir", STD, ...args], { encoding: "utf8", input: "" }); const ms = performance.now() - t; return { ms, out: r.stdout }; };
const rows: any = {};
for (const name of ["tabs", "split", "reply"]) {
  const c = new Case(join(import.meta.dir, "../cases", name)), u = c.main(), dir = c.write("t", proofs(u.rules), attach(u.code, u.rules)), cache = dir + "_cache";
  const f = readdirSync(join(dir, "src"), { recursive: true }).map(String).find((x) => x.endsWith(u.module.split(".").pop() + ".tt"))!, p = join(dir, "src", f), src = readFileSync(p, "utf8");
  const warm = ["verify", "--json", "--cache-dir", cache, dir]; let edit = 0, hits = "";
  const cold = med(() => run(["verify", "--json", "--no-cache", dir]).ms); run(warm);
  const same = med(() => { const r = run(warm); const j = JSON.parse(r.out); hits = `${j.cache_hits}/${j.cache_hits + j.cache_misses}`; return r.ms; });
  // An unrelated function is added to the module that holds the claim. The claim itself did not change.
  const near = med(() => { writeFileSync(p, `${src}\npub fn touched_${++edit}() -> Int = ${edit}\n`); const r = run(warm); if (!JSON.parse(r.out).modules.length) throw new Error(r.out); return r.ms; });
  // The body of the first changed function is edited: same meaning, new text.
  const body = med(() => { writeFileSync(p, src.replace(/let (next_idx|share) = |read_reply\(wire: wire\)\n/, (x, v) => (v ? `let e${++edit} = ${edit}\n  ${x}` : `if ${++edit} == 0 { Checkout.Payment.Reply.StillUnknown } else { ${x.trim()} }\n`))); if (readFileSync(p, "utf8") === src) throw new Error("no edit"); const r = run(warm); if (!JSON.parse(r.out).modules.length) throw new Error(r.out); return r.ms; });
  const tests = u.rules.map(asTest).join(""), build = med(() => { const d = c.write("b", tests); const r = run(["build", "--js", "--no-cache", "--no-sourcemap", d, "--out", d + "_o"]); return r.ms; });
  const M = await c.build(tests); useLiterals(u.code); const test = med(() => { const t = performance.now(); u.rules.forEach((r, i) => search(c.types, u.module, r, M[`rule_${i}`], 2000)); return performance.now() - t; });
  rows[name] = { "prove, cold": cold, "prove, nothing changed": same, "cache hits": hits, "prove, neighbour edited": near, "prove, body edited": body, "build for tests": build, "2,000 tests per rule": test }; c.done();
}
for (const r of Object.values<any>(rows)) for (const k in r) if (typeof r[k] === "number") r[k] = Math.round(r[k]);
await Bun.write(join(import.meta.dir, "../results/timing.json"), JSON.stringify(rows, null, 1)); console.table(rows);
