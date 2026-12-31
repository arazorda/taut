// Is a rule whose call fails false, or does it "not apply"?   TAUTC=.. TAUT_STD_DIR=.. bun run.ts
import { spawnSync } from "node:child_process"; import { mkdtempSync, rmSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const out = mkdtempSync(join(tmpdir(), "failure_")); const b = spawnSync(process.env.TAUTC!, ["--std-dir", process.env.TAUT_STD_DIR!, "build", "--js", "--no-cache", "--out", out, import.meta.dir], { encoding: "utf8", input: "" });
if (b.status) throw new Error(b.stdout + b.stderr);
const { next_is_larger } = await import(join(out, "F.mjs")); const all = Array.from({ length: 1000 }, (_, x) => next_is_larger(x));
console.log("a failure means 'does not apply':", all.some((o: any) => o.ok && !o.value) ? "rule fails" : "rule PASSES", "| a failure makes the rule false:", all.some((o: any) => !o.ok || !o.value) ? "rule fails" : "rule passes"); rmSync(out, { recursive: true });
