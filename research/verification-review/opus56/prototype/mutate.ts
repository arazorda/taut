// Small, plausible changes to function bodies. Used to ask "does anything written down rule this out?".
import { matching, type Types } from "./lang.ts";
/** Only `order`, `boundary` and `rounding` become questions for a person. The rest measures how much is pinned. */
export type Mutant = { code: string; fn: string; line: number; change: string; about: "order" | "boundary" | "rounding" | "other" };
const MODES = ["HalfEven", "Floor", "Ceil", "Trunc"];
const PAIRS: [RegExp, string, string][] = [
  [/(?<=\s)<=(?=\s)/g, "<", "'<' instead of '<='"], [/(?<=\s)<(?=\s)/g, "<=", "'<=' instead of '<'"],
  [/(?<=\s)>=(?=\s)/g, ">", "'>' instead of '>='"], [/(?<=\s)>(?=\s)/g, ">=", "'>=' instead of '>'"],
  [/(?<=\s)==(?=\s)/g, "!=", "'!=' instead of '=='"], [/(?<=\s)!=(?=\s)/g, "==", "'==' instead of '!='"],
  [/(?<=\s)&&(?=\s)/g, "||", "'or' instead of 'and'"], [/(?<=\s)\|\|(?=\s)/g, "&&", "'and' instead of 'or'"],
  [/(?<=\s)\+(?=\s)/g, "-", "'-' instead of '+'"], [/(?<=\s)-(?=\s)/g, "+", "'+' instead of '-'"],
];
/** Function bodies: from the '=' after a signature to the next top-level declaration. */
export function bodies(code: string) {
  const out: { fn: string; from: number; to: number }[] = [];
  for (const m of code.matchAll(/^(?:pub )?(?:export )?fn (\w+)/gm)) {
    const args = code.indexOf("(", m.index), after = matching(code, args), rest = code.slice(after);
    const eq = /(^|\s)=\s/.exec(rest.replace(/^\s+(requires|ensures|decreases) .*$/gm, (x) => " ".repeat(x.length)));
    if (!eq) continue;
    const from = after + eq.index + eq[0].length;
    const stop = /\n(?=(?:pub |export |fn |proof |spec |type |struct |domain |opaque |machine |view |app |test |@|--|rule |example ))/.exec(code.slice(from));
    out.push({ fn: m[1], from, to: stop ? from + stop.index : code.length });
  }
  return out;
}
export function mutants(code: string, types: Types, module: string): Mutant[] {
  const out: Mutant[] = [], lineOf = (i: number) => code.slice(0, i).split("\n").length;
  const put = (fn: string, i: number, len: number, by: string, change: string, about: Mutant["about"] = "other") => out.push({ code: code.slice(0, i) + by + code.slice(i + len), fn, line: lineOf(i), change, about });
  for (const { fn, from, to } of bodies(code)) {
    const clean = code.slice(from, to).replace(/--.*$/gm, (x) => " ".repeat(x.length)).replace(/"(?:[^"\\]|\\.)*"/g, (x) => " ".repeat(x.length));
    for (const [re, by, why] of PAIRS) for (const m of clean.matchAll(re)) put(fn, from + m.index!, m[0].length, by, why, /^[<>]=?$/.test(by) ? "boundary" : "other");
    for (const m of clean.matchAll(/(?<![\w.])(\d[\d_]*)(?![\w.])/g)) put(fn, from + m.index!, m[0].length, String(Number(m[1].replace(/_/g, "")) + 1), `${Number(m[1].replace(/_/g, "")) + 1} instead of ${m[1]}`);
    for (const m of clean.matchAll(/round: (\w+)/g)) if (MODES.includes(m[1])) for (const x of MODES) if (x !== m[1]) put(fn, from + m.index! + 7, m[1].length, x, `rounding ${x} instead of ${m[1]}`, "rounding");
    // Which test comes first.
    for (const m of clean.matchAll(/\bif ([^{}\n]+?) \{/g)) {
      const a = from + m.index!, o1 = a + m[0].length - 1, e1 = matching(code, o1), rest = /^ else if ([^{}\n]+?) \{/.exec(code.slice(e1));
      if (!rest || e1 > to) continue;
      const o2 = e1 + rest[0].length - 1, e2 = matching(code, o2);
      put(fn, a, e2 - a, `if ${rest[1]} ${code.slice(o2, e2)} else if ${m[1]} ${code.slice(o1, e1)}`, `'${rest[1]}' tested before '${m[1]}'`, "order");
    }
    for (const m of clean.matchAll(/\bif ([^{}\n]+?) \{\s*fail\b/g)) {
      const a = from + m.index!, e1 = matching(code, code.indexOf("{", a)), rest = /^\s*\n\s*(if ([^{}\n]+?) \{\s*fail\b)/.exec(code.slice(e1));
      if (!rest) continue;
      const b = e1 + rest[0].indexOf(rest[1]), e2 = matching(code, code.indexOf("{", b));
      put(fn, a, e2 - a, code.slice(b, e2) + code.slice(e1, b) + code.slice(a, e1), `'${rest[2]}' tested before '${m[1]}'`, "order");
    }
    // One outcome in place of another with the same payload.
    for (const m of clean.matchAll(/(?<![.\w])(\w+)\.(\w+)(?=[(\s,})\]]|$)/g)) {
      const t = types.get(`${module}.${m[1]}`)?.ty; if (t?.k !== "enum") continue;
      const tail = clean.slice(m.index! + m[0].length), end = tail[0] === "(" || /^ \{/.test(tail) ? matching(clean, m.index! + m[0].length + tail.search(/[({]/)) : m.index! + m[0].length;
      if (/^\s*(=>|\|)/.test(clean.slice(end))) continue; // a pattern, not a result
      const me = t.ctors.find((c) => c.name === m[2]); if (!me) continue;
      const shape = (c: any) => c.payload ?? (c.fields ? JSON.stringify(c.fields) : "");
      for (const c of t.ctors) if (c !== me && shape(c) === shape(me)) put(fn, from + m.index!, m[0].length, `${m[1]}.${c.name}`, `${c.name} instead of ${m[2]}`);
    }
  }
  return out;
}
