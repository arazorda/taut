// E6. The 0D pilot's planted specification mistakes (wrong in contract and code alike).
// (a) What does the stock verifier say? (b) With contracts removed and nothing written in their place,
// does the list of undecided behaviour contain the planted mistake? (c) Does one example copied from
// requirements.md catch it?
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"; import { spawnSync } from "node:child_process"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { check } from "../prototype/rules.ts"; import { strip } from "./strip.ts";
const repo = process.argv[2];
const acct = (n: string, id: string, frozen: boolean) => `Account { id: "${id}", balance: 10.00d, frozen: ${frozen} }`;
const cases = [
  { id: "D01", p: "p1", want: "SameAccount before AccountFrozen", hit: (q: any) => q.about === "order" && /from\.id == to\.id/.test(q.change) && /from\.frozen/.test(q.change), example: `transfer(from: ${acct("a", "x", true)}, to: ${acct("b", "x", true)}, amount: 1.00d) fails SameAccount` },
  { id: "D05", p: "p3", want: "VersionConflict before InsufficientStock", hit: (q: any) => q.about === "order" && /version != expected_version/.test(q.change) && /available < qty/.test(q.change), example: `reserve(row: StockRow { available: 1, reserved: 0, version: 2 }, expected_version: 1, qty: 5) fails VersionConflict` },
  { id: "D09", p: "p5", want: "tax rounded half to even", hit: (q: any) => q.about === "rounding" && /HalfEven instead of Ceil/.test(q.change), example: `compute_totals(items: [LineItem { sku: "s", unit_price: 0.10d, qty: 1 }], tax_rate: 0.0100d).tax == 0.00d` },
  { id: "D10", p: "p5", want: "tax taken once on the subtotal", hit: () => false, example: `compute_totals(items: [LineItem { sku: "s", unit_price: 0.05d, qty: 1 }, LineItem { sku: "s", unit_price: 0.05d, qty: 1 }], tax_rate: 0.0500d).tax == 0.00d` },
];
const root = mkdtempSync(join(tmpdir(), "taut_pilot_")), out: any[] = [];
const proj = (n: string, code: string) => { const d = join(root, n); mkdirSync(join(d, "src"), { recursive: true }); writeFileSync(join(d, "taut.toml"), '[package]\nname = "p"\nversion = "0.1.0"\nedition = "2026"\n'); const at = join(d, "src", /^module (\S+)/m.exec(code)![1].replace(/\./g, "/") + ".tt"); mkdirSync(join(at, ".."), { recursive: true }); writeFileSync(at, code); return d; };
for (const c of cases) {
  // The packets predate the current compiler, so constructor paths may need qualifying; report rather than hide.
  let code = readFileSync(join(repo, "phase0/0d-audit-pilot/arms/arm_d_taut", c.p + ".tt"), "utf8"); if (/\bText\b/.test(code) && !/import Core\.Text/.test(code)) code = code.replace(/^realm shared$/m, "realm shared\n\nimport Core.Text");
  // Each packet holds a second, body-only defect that the verifier does catch. Repair it, so that only the
  // specification mistake is left, then lay the file out like the other cases.
  code = code.replace("Account { ..from, balance: to.balance + amount }", "Account { ..to, balance: to.balance + amount }");
  if (c.p === "p3") code = code.replace("  StockRow {\n    available: row.available - qty,\n    reserved: row.reserved + qty,\n    version: row.version + 1,\n  }\n}", "  if row.version == Version.max {\n    fail VersionLimitExceeded\n  }\n$&");
  const raw = proj(c.id + "f", code), file = join(raw, "src", /^module (\S+)/m.exec(code)![1].replace(/\./g, "/") + ".tt"); spawnSync(process.env.TAUTC!, ["fmt", "--write", file]); code = readFileSync(file, "utf8");
  const v = spawnSync(process.env.TAUTC!, ["verify", "--json", "--no-cache", proj(c.id + "v", code)], { encoding: "utf8", maxBuffer: 1 << 28 }); let stock: any; try { const j = JSON.parse(v.stdout); stock = j.modules.length ? j.modules.flatMap((m: any) => m.functions.map((x: any) => `${x.fnName}: ${x.status}`)) : j.z3Version; } catch { stock = v.stdout + v.stderr; }
  const bare = strip(code), t = performance.now(), a = await check(proj(c.id + "a", bare), { prove: false, unpinned: true, all: true });
  const b = await check(proj(c.id + "b", bare + `\nexample "${c.want}" from "requirements.md" {\n  ${c.example}\n}\n`), { prove: false });
  out.push({ id: c.id, requirement: c.want, stockVerifier: stock, undecided: a.diagnostics?.slice(0, 300) ?? a.questions.length, position: a.questions.findIndex(c.hit) + 1 || null, question: a.questions.filter(c.hit).map((q) => `${q.input} gives ${q.now}; with ${q.change} it would give ${q.variant}`)[0] ?? null, all: a.questions.map((q) => `${q.about}: ${q.fn} ${q.change}`), exampleSays: b.diagnostics?.slice(0, 300) ?? b.rows[0].evidence, ms: Math.round(performance.now() - t) });
}
console.log(JSON.stringify(out, null, 1));
