import { readFileSync } from "node:fs";
import type { Expr } from "../../phase0/0a-kernel/src/ast.ts";
import { parseModule } from "../../phase0/0a-kernel/src/parser.ts";

// The frozen oracle and tautc spell two things differently: the module level
// header and postconditions. These projections translate only that spelling, so
// one source still drives both sides.

const referenceCores = new Map(["ledger", "inventory", "invoice", "p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8"].map(name => [
  readFileSync(new URL(`./cores/${name}.tt`, import.meta.url), "utf8"),
  readFileSync(new URL(`../../phase0/${name.startsWith("p") ? "0d-audit-pilot/arms/arm_d_taut" : "0b-verify/cores"}/${name}.tt`, import.meta.url), "utf8"),
] as const));

const currentCores = new Map([...referenceCores].map(([current, frozen]) => [frozen, current] as const));

const CLAIM = /^summary rule "[^"]+" for (\w+) (?:\{\n([\s\S]*?)\n\}|\{ (.*) \})[ \t]*$/m;

/** Current syntax to frozen syntax. */
export function oracleInput(src: string): string {
  return referenceCores.get(src) ?? projectSource(src);
}

/** Mutants must retain the actual claim structure, even for an unmodified core. */
export function projectSource(src: string): string {
  let program = /^\s*level\s+L\d/m.test(src) ? src : src.replace(/^(\s*(?:--[^\n]*\n\s*)*module\s+[\w.]+)/, "$1 level L1");
  for (let claim = CLAIM.exec(program); claim; claim = CLAIM.exec(program)) {
    const [text, subject, block, line] = claim;
    const predicate = (block ?? line)!.trim();
    program = program.slice(0, claim.index) + program.slice(claim.index + text.length);
    const header = program.search(new RegExp(`\\bfn ${subject}\\(`));
    const body = program.slice(header).search(/\n\s*= ?|[^=<>!]=\s/) + header;
    if (header < 0 || body < header) throw new Error(`Cannot project ${subject} into the frozen oracle`);
    const post = /\bresult\b/.test(predicate)
      ? `match outcome { Ok(result) => ${predicate}, Fail(_) => false, }`
      : predicate;
    program = program.slice(0, body) + `\n  ensures ${post}` + program.slice(body);
  }
  return program;
}

const HEADER = /^([^\S\n]*(?:module\s+[\w.]+)?)[^\S\n]*level[^\S\n]+L[0-3]\b/m;

/** Frozen syntax to current syntax. A source the oracle cannot parse only loses its level header. */
export function tautInput(text: string): string {
  const core = currentCores.get(text);
  if (core) return core;
  if (!/\b(ensures|level)\b|@complete/.test(text)) return text;
  const src = oracleInput(text);
  const plain = src.replace(HEADER, "$1");
  let decls;
  try {
    decls = parseModule(src).decls;
  } catch {
    return plain;
  }
  const cuts: Array<readonly [number, number]> = [];
  let rules = "";
  for (const d of decls) {
    if (d.kind !== "FnDecl" || d.ensures.length === 0) continue;
    const posts = d.ensures.map((e: Expr) => {
      const from = src.lastIndexOf("ensures", e.span.start.offset);
      let to = e.span.end.offset;
      const open = () => src.slice(from, to).split("(").length - src.slice(from, to).split(")").length;
      while (open() > 0) to = src.indexOf(")", to) + 1;
      cuts.push([from, to]);
      return src.slice(from + "ensures".length, to).trim();
    });
    rules += `\nsummary rule "${d.name.name}" for ${d.name.name} {\n  ${posts.length === 1 ? posts[0] : posts.map((p) => `(${p})`).join(" && ")}\n}\n`;
  }
  if (cuts.length === 0) return plain.replace(/^@complete[^\S\n]*\n?/gm, "");
  let out = src;
  for (const [from, to] of cuts.sort((a, b) => b[0] - a[0])) out = out.slice(0, from) + out.slice(to);
  out = out.replace(HEADER, "$1").replace(/^@complete[^\S\n]*\n?/gm, "");
  return `${out.trimEnd()}\n${rules}`;
}
