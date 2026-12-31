// The reply rule with and without the contracts that Payment.tt and Domain.tt ship today. The rule and Reply.tt are the same.
//   bun exp/overlap.ts <repo snapshot>    three cold runs each
import { cpSync, mkdtempSync, readFileSync, appendFileSync, writeFileSync, rmSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os"; import { Case, attach, proofs, statusOf } from "../rule.ts";
const here = join(import.meta.dir, "../cases/reply"), d = mkdtempSync(join(tmpdir(), "overlap_")); cpSync(here, d, { recursive: true });
for (const m of ["Payment", "Domain"]) cpSync(join(process.argv[2], `examples/checkout/src/Checkout/${m}.tt`), join(d, `src/Checkout/${m}.tt`));
const mine = readFileSync(join(here, "src/Checkout/Domain.tt"), "utf8"), theirs = readFileSync(join(d, "src/Checkout/Domain.tt"), "utf8");
for (const f of ["receipt_of", "decline_reason_of"]) if (!theirs.includes(`fn ${f}(`)) { const b = mine.slice(mine.indexOf(`pub fn ${f}(`) < 0 ? mine.indexOf(`pub export fn ${f}(`) : mine.indexOf(`pub fn ${f}(`)); const e = b.search(/\n\n/); appendFileSync(join(d, "src/Checkout/Domain.tt"), "\n" + (e < 0 ? b : b.slice(0, e)) + "\n"); }
const dp = join(d, "src/Checkout/Domain.tt"), now = readFileSync(dp, "utf8"); if (!/^import Core\.Option$/m.test(now)) writeFileSync(dp, now.replace(/^import Core\.Text$/m, "import Core.Text\nimport Core.Option"));
for (const [name, dir] of [["rule only", here], ["rule + shipped contracts", d]] as const) { const c = new Case(dir), u = c.main(); for (let k = 0; k < 3; k++) { const v = c.verify(proofs(u.rules), attach(u.code, u.rules)); console.log(JSON.stringify({ name, ms: Math.round(v.ms), rule: v.error ?? statusOf(u.rules[0], 0, v.status) })); } c.done(); }
rmSync(d, { recursive: true });
