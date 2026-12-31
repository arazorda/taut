// `Array.sum_by` is contract-only in stock Taut, so today the obvious definition cannot be written as code.
// The proposal makes it an ordinary function. This lowering turns it into the fold a programmer writes by
// hand today, with the running-total bound worked out from the declared ranges.
import { matching, splitTop, type Types } from "./lang.ts";
type R = { lo: number; hi: number; scale: number };
const lit = (s: string): R | null => { const m = /^-?\d[\d_]*(?:\.(\d+)d)?$/.exec(s); if (!m) return null; const v = Number(s.replace(/_/g, "").replace(/d$/, "")); return { lo: v, hi: v, scale: m[1]?.length ?? 0 }; };
const text = (n: number, s: number) => { const neg = n < 0 ? "-" : "", [a, b = ""] = Math.abs(n).toFixed(s).split("."); return neg + a.replace(/\B(?=(\d{3})+$)/g, "_") + (s ? `.${b}d` : ""); };

/** Ranges of the enclosing function's own parameters, filled in per call. */
const BOUNDS = new Map<string, R>();
/** Smallest and largest value of a simple arithmetic expression, from the ranges of the types in it. */
function range(e: string, env: Map<string, string>, types: Types, mod: string): R | null {
  e = e.trim(); while (e[0] === "(" && matching(e, 0) === e.length) e = e.slice(1, -1).trim();
  const l = lit(e); if (l) return l;
  const mul = /^Decimal\.mul_int\(/.exec(e);
  if (mul && matching(e, mul[0].length - 1) === e.length) { const [a, b] = splitTop(e.slice(mul[0].length, -1)).map((x) => range(x, env, types, mod)); return a && b ? prod(a, b, a.scale) : null; }
  const dm = /^Decimal\.mul\(/.exec(e);
  if (dm && matching(e, dm[0].length - 1) === e.length) { const a = splitTop(e.slice(dm[0].length, -1)), to = Number(/^to:\s*(\d)/.exec(a.find((x) => x.startsWith("to:")) ?? "")?.[1]); const [x, y] = a.slice(0, 2).map((z) => range(z, env, types, mod)); return x && y ? { ...prod(x, y, to), hi: Math.ceil(prod(x, y, to).hi) } : null; }
  for (const op of ["+", "*"]) { const p = splitTop(e, op); if (p.length > 1) { const rs = p.map((x) => range(x, env, types, mod)); return rs.every(Boolean) ? (rs as R[]).reduce((a, b) => (op === "+" ? { lo: a.lo + b.lo, hi: a.hi + b.hi, scale: a.scale } : prod(a, b, a.scale))) : null; } }
  const path = e.split("."); let t = env.get(path[0]), home = mod;
  if (!t && path.length === 1 && BOUNDS.has(e)) return BOUNDS.get(e)!;
  for (const f of path.slice(1)) { const d = t && (types.get(t) ?? types.get(`${home}.${t}`)); if (!d || d.ty.k !== "struct") return null; home = d.mod; t = d.ty.fields.find(([n]) => n === f)?.[1]; }
  const d = t && (types.get(t) ?? types.get(`${home}.${t}`));
  if (!d || d.ty.k !== "range") return null;
  const n = (s: string) => Number(s.replace(/_/g, "").replace(/d$/, ""));
  return { lo: n(d.ty.lo), hi: n(d.ty.hi), scale: Number(/Decimal53\((\d)\)/.exec(d.ty.base)?.[1] ?? 0) };
}
const prod = (a: R, b: R, scale: number): R => { const v = [a.lo * b.lo, a.lo * b.hi, a.hi * b.lo, a.hi * b.hi]; return { lo: Math.min(...v), hi: Math.max(...v), scale }; };

export function lowerSums(code: string, types: Types, mod: string, prove: boolean): string {
  for (let at = 0; (at = code.indexOf("Array.sum_by(", at)) >= 0; ) {
    const lineStart = code.lastIndexOf("\n", at) + 1;
    const end = matching(code, at + 12);
    if (/^\s*(--|requires|ensures|invariant)/.test(code.slice(lineStart, at))) { at = end; continue; }
    const [xs, f] = splitTop(code.slice(at + 13, end - 1)), q = /^fn\((\w+)\)\s*=>\s*([\s\S]+)$/.exec(f)!;
    const before = code.slice(0, at), sig = [...before.matchAll(new RegExp(`\\b${xs}\\s*:\\s*Array\\(([^()]*(?:\\([^()]*\\))?[^()]*)\\)`, "g"))].pop();
    BOUNDS.clear();
    const head = before.slice(before.search(/(?:^|\n)(?:pub )?(?:export )?fn \w+\((?![\s\S]*\n(?:pub )?(?:export )?fn \w+\()/));
    for (const p of head.matchAll(/(\w+)\s*:\s*([A-Z][\w.]*)/g)) { const d = types.get(p[2]) ?? types.get(`${mod}.${p[2]}`); if (d?.ty.k === "range") { const n = (x: string) => Number(x.replace(/_/g, "").replace(/d$/, "")); BOUNDS.set(p[1], { lo: n(d.ty.lo), hi: n(d.ty.hi), scale: Number(/Decimal53\((\d)\)/.exec(d.ty.base)?.[1] ?? 0) }); } }
    const r = sig ? range(q[2], new Map([[q[1], sig[1].trim()]]), types, mod) : null;
    const zero = r?.scale ? text(0, r.scale) : "0";
    const bound = r ? (r.scale ? `acc >= Decimal.mul_int(${text(r.lo, r.scale)}, i) && acc <= Decimal.mul_int(${text(r.hi, r.scale)}, i) && ` : `acc >= ${r.lo} * i && acc <= ${r.hi} * i && `) : "";
    const inv = prove ? `invariant (i, acc) => ${bound}acc == Array.prefix_sum_by(${xs}, i, fn(${q[1]}) => ${q[2]}), ` : "";
    const by = `Array.fold(${xs}, init: ${zero}, ${inv}step: fn(acc, ${q[1]}) => acc + (${q[2]}))`;
    code = code.slice(0, at) + by + code.slice(end); at += by.length;
  }
  return code;
}
