// E5b. Size of the strongest rival: the property tests and examples in requirement_tests.ts, same token rule as cost.ts.
// Helpers (references, builders) are counted with the case they serve; the shared file header is counted once, separately.
import { readFileSync } from "node:fs"; import { join } from "node:path";
const s = readFileSync(join(import.meta.dir, "requirement_tests.ts"), "utf8").replace(/^\s*\/\/(?! ----).*$/gm, "");
const tok = (x: string) => (x.match(/"[^"]*"|[\w.]+|[^\s\w]/g) ?? []).length, parts = s.split(/^\/\/ ---- C\d ----$/m), out: any = { shared: tok(parts[0]) };
for (const p of parts.slice(1)) { const name = /export const (popover|money|pricing|payment|ws)\b/.exec(p)![1], a = p.indexOf("  examples:"), b = p.indexOf("  properties:"); out[name] = { helpers: tok(p.slice(0, a)), examples: tok(p.slice(a, b)), properties: tok(p.slice(b)) }; }
console.log(JSON.stringify(out, null, 1));
