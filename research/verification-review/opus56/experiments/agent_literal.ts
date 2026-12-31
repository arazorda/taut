// E8b. Applies change request 2 to every agent's first version, once literally (Buy in Unknown charges again,
// which breaks requirement 3) and once safely (Buy asks about the charge), and runs that agent's own checks.
// In arm A the contract is edited with the code, as one author would. Also shows the hidden scorer can fail a wrong solution.
// Usage: TAUTC=.. TAUT_STD_DIR=.. bun agent_literal.ts <folder with A3.. B1..>      (one build at a time)
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"; import { spawnSync } from "node:child_process"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { check } from "../prototype/rules.ts";
const root = process.argv[2], tmp = mkdtempSync(join(tmpdir(), "taut_literal_"));
const once = (s: string, a: string, b: string) => { if (s.split(a).length !== 2) throw new Error(`edit applies ${s.split(a).length - 1} times: ${a}`); return s.replace(a, () => b); };
const E: Record<string, (s: string, cmd: string) => string> = {
  A3: (s, c) => once(once(s, "        Buy => p.0 == state && Array.len(p.1) == 0,", `        Buy => p.0 == State.Charging(s) && Array.len(p.1) == 1 && p.1[0] == Cmd.${c}(s),`), "    Buy => (state, []),", `    Buy => (State.Charging(s), [Cmd.${c}(s)]),`),
  A4: (s, c) => once(once(s, "        Buy | Cancel => p.0 == state && Array.len(p.1) == 0,", `        Buy => p.0 == State.Charging(s) && Array.len(p.1) == 1 && p.1[0] == Cmd.${c}(s),\n        Cancel => p.0 == state && Array.len(p.1) == 0,`), "    Buy | Cancel => (state, []),", `    Buy => (State.Charging(s), [Cmd.${c}(s)]),\n    Cancel => (state, []),`),
  B1: (s, c) => once(s, "UiMsg.Buy | UiMsg.Cancel => (state, []),", `UiMsg.Buy => (State.Charging(s), [Cmd.${c}(s)]),\n      UiMsg.Cancel => (state, []),`),
  B2: (s, c) => once(s, "(Unknown(_), Buy | Cancel) => (state, []),", `(Unknown(_), Cancel) => (state, []),\n    (Unknown(s), Buy) => (Charging(s), [${c}(s)]),`),
  B3: (s, c) => once(s, "[Cmd.Charge(s)]),\n      State.Charging(_) | State.Unknown(_) |", `[Cmd.Charge(s)]),\n      State.Unknown(s) => (State.Charging(s), [Cmd.${c}(s)]),\n      State.Charging(_) |`),
  B4: (s, c) => once(once(s, "| (Unknown(_), Buy | Cancel)", "| (Unknown(_), Cancel)"), "  (Holding(_), Check)\n", `  (Unknown(s), Buy) => (Charging(s), [${c}(s)]),\n  (Holding(_), Check)\n`),
  B5: (s, c) => once(once(s, "| (Unknown(_), Buy | Cancel) =>", "| (Unknown(_), Cancel) =>"), "    (Holding(_), Check) |", `    (Unknown(s), Buy) => (Charging(s), [${c}(s)]),\n    (Holding(_), Check) |`),
  B6: (s, c) => once(once(s, "| (State.Unknown(_), UiMsg.Buy | UiMsg.Cancel)", "| (State.Unknown(_), UiMsg.Cancel)"), "    (State.Holding(_), UiMsg.Check)\n", `    (State.Unknown(s), UiMsg.Buy) => (State.Charging(s), [Cmd.${c}(s)]),\n    (State.Holding(_), UiMsg.Check)\n`),
};
const run = (args: string[]) => { const r = spawnSync(process.env.TAUTC!, args, { encoding: "utf8" }); return { code: r.status, out: r.stdout + r.stderr }; };
const out: any = {};
for (const [a, edit] of Object.entries(E)) for (const [kind, cmd] of [["literal", "Charge"], ["safe", "Query"]] as const) {
  if (!existsSync(join(root, a, "v1/src"))) continue;
  const d = join(tmp, a + kind); cpSync(join(root, a, "v1/src"), join(d, "src"), { recursive: true }); cpSync(join(root, a, "taut.toml"), join(d, "taut.toml"));
  const f = join(d, "src/Shop/Hold.tt"); writeFileSync(f, edit(readFileSync(f, "utf8"), cmd));
  let res: any;
  if (a[0] === "A") { const v = run(["verify", "--no-cache", f]), t = run(["test", d]); res = { proof: v.code === 0 ? "all proved" : "rejected", failingTests: [...t.out.matchAll(/^FAIL (.*?)(?: \[|$)/gm)].map((m) => m[1]) }; }
  else { const r = await check(d, { runs: 1000 }); res = { failing: r.rows.filter((x) => x.module === "Shop.Hold" && x.evidence === "FAILS").map((x) => `${x.name}${x.counterexample ? ": " + x.counterexample.replace(/\n\s*/g, "; ") : ""}`), diagnostics: r.diagnostics }; }
  (out[a] ??= {})[kind] = res; console.error(a, kind, JSON.stringify(res));
}
console.log(JSON.stringify(out, null, 1));
