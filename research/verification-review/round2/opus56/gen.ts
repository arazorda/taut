// Round-one generator with two changes: text literals in the program are used as inputs, and a nominal type keeps its
// name, so that two values of type OrderId are often equal. Without them the reply rule missed 7 of 8 plain mistakes.
// Makes, and shrinks, JavaScript inputs for compiled Taut functions.
import type { Types } from "../../opus56/prototype/lang.ts";
export type Rng = () => number;
export const rng = (seed: number): Rng => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

const num = (s: string) => Number(s.replace(/_/g, "").replace(/d$/, ""));
const dec = (n: number, s: number) => { const a = Math.abs(n); return (n < 0 ? "-" : "") + (s ? `${Math.floor(a / 10 ** s)}.${String(a % 10 ** s).padStart(s, "0")}` : String(a)); };
type T = { k: "int"; lo: number; hi: number; name?: string } | { k: "dec"; s: number; lo: number; hi: number; name?: string } | { k: "text" } | { k: "bool" }
  | { k: "arr"; of: T; max: number } | { k: "tuple"; of: T[] } | { k: "opt"; of: T } | { k: "struct"; name: string; f: [string, T][] } | { k: "enum"; c: { name: string; p?: T; f?: [string, T][] }[]; plain: boolean };

/** Resolves a written type to a generator description. `mod` is where the name was written. */
export function resolve(types: Types, mod: string, t: string, lo?: string, hi?: string): T {
  t = t.trim();
  const d = /^Decimal53\((\d)\)$/.exec(t);
  const cap = 1_000_000;
  const inl = /^(\w+) in (\S+?)\.\.=(\S+)$/.exec(t); if (inl) return resolve(types, mod, inl[1], inl[2], inl[3]);
  if (t === "Int") return { k: "int", lo: lo ? num(lo) : -cap, hi: hi ? num(hi) : cap };
  if (d) { const s = +d[1]; return { k: "dec", s, lo: lo ? Math.round(num(lo) * 10 ** s) : -cap, hi: hi ? Math.round(num(hi) * 10 ** s) : cap }; }
  if (t === "Text") return { k: "text" };
  if (t === "Bool") return { k: "bool" };
  let m = /^Array\((.+)\)$/.exec(t); if (m) return { k: "arr", of: resolve(types, mod, m[1]), max: 6 };
  m = /^Option\((.+)\)$/.exec(t); if (m) return { k: "opt", of: resolve(types, mod, m[1]) };
  if (t === "RoundingMode") return { k: "enum", plain: true, c: ["HalfEven", "Floor", "Ceil", "Trunc"].map((name) => ({ name })) };
  const hit = types.get(t) ?? types.get(`${mod}.${t}`);
  if (!hit) throw new Error(`no generator for type ${t} (used in ${mod})`);
  const { ty, mod: home } = hit;
  if (ty.k === "range") return { ...resolve(types, home, ty.base, ty.lo, ty.hi), name: t.split(".").pop() } as T;
  if (ty.k === "alias") return { ...resolve(types, home, ty.of), name: t.split(".").pop() } as T;
  if (ty.k === "struct") return { k: "struct", name: t, f: ty.fields.map(([n, x]) => [n, resolve(types, home, x)]) };
  return { k: "enum", plain: ty.ctors.every((c) => !c.payload && !c.fields), c: ty.ctors.map((c) => ({ name: c.name, p: c.payload ? resolve(types, home, c.payload) : undefined, f: c.fields?.map(([n, x]) => [n, resolve(types, home, x)]) })) };
}

/** Numbers written in the program, and their neighbours: limits are where mistakes are. */
let near: number[] = [];
let words: string[] = [];
export function useLiterals(code: string) { words = [...new Set([...code.replace(/--.*$/gm, "").matchAll(/"([^"\\]*)"/g)].map((m) => m[1]))]; near = [...new Set([...code.replace(/--.*$/gm, "").matchAll(/(?<![\w.])(\d[\d_]*)(?:\.(\d+)d)?(?![\w.])/g)].map((m) => Number(m[1].replace(/_/g, "") + (m[2] ?? ""))))].flatMap((n) => [n - 1, n, n + 1]); }
const intIn = (r: Rng, lo: number, hi: number) => {
  if (near.length && r() < 0.25) { const n = near[Math.floor(r() * near.length)]; if (n >= lo && n <= hi) return n; }
  const u = r(), clamp = (x: number) => Math.min(hi, Math.max(lo, x));
  if (u < 0.12) return lo; if (u < 0.15) return hi;
  if (u < 0.65) return clamp(Math.max(lo, 0) + Math.floor(r() * 12)); // small numbers find most mistakes
  if (u < 0.88) return clamp(Math.floor(r() * 1000)); // and so do ordinary amounts
  return lo + Math.floor(r() * (hi - lo + 1));
};
/** `seen` holds records already used in this case, so that "the same order" comes up often. */
export type Seen = Map<string, any[]>;
export function gen(t: T, r: Rng, seen?: Seen): any {
  if ((t.k === "int" || t.k === "dec") && t.name && seen) { // the same id, or the same amount, should come up often too
    const old = seen.get(t.name) ?? []; if (old.length && r() < (t.k === "int" ? 0.5 : 0.15)) return old[Math.floor(r() * old.length)];
    const v = gen({ ...t, name: undefined }, r); if (old.length < 4) seen.set(t.name, [...old, v]); return v;
  }
  switch (t.k) {
    case "int": return intIn(r, t.lo, t.hi);
    case "dec": return dec(intIn(r, t.lo, t.hi), t.s);
    case "text": { if (words.length && r() < 0.6) return words[Math.floor(r() * words.length)]; return ["a", "b", "c", "Enter", "", "zz"][Math.floor(r() * 6)]; }
    case "bool": return r() < 0.5;
    case "arr": return Array.from({ length: Math.floor(r() * (t.max + 1)) }, () => gen(t.of, r, seen));
    case "tuple": return t.of.map((x) => gen(x, r, seen));
    case "opt": return r() < 0.3 ? { tag: "None" } : { tag: "Some", value: gen(t.of, r, seen) };
    case "struct": {
      const old = seen?.get(t.name.split(".").pop()!);
      if (old?.length && r() < 0.6) return old[Math.floor(r() * old.length)];
      const v = Object.fromEntries(t.f.map(([n, x]) => [n, gen(x, r, seen)]));
      if (seen) { const n = t.name.split(".").pop()!; seen.set(n, [...(seen.get(n) ?? []), v]); }
      return v;
    }
    case "enum": { const c = t.c[Math.floor(r() * t.c.length)]; return t.plain ? c.name : make(c, r, seen); }
  }
}
const make = (c: any, r: Rng, seen?: Seen) => ({ tag: c.name, ...(c.p ? { value: gen(c.p, r, seen) } : {}), ...(c.f ? Object.fromEntries(c.f.map(([n, x]: any) => [n, gen(x, r, seen)])) : {}) });

/** Remembers the records inside a value, so a later message can refer to the same one. */
export function remember(t: T, v: any, seen: Seen) {
  if ((t.k === "int" || t.k === "dec") && t.name) { const old = seen.get(t.name) ?? []; if (!old.includes(v)) seen.set(t.name, [v, ...old]); }
  if (t.k === "struct") { const n = t.name.split(".").pop()!, old = seen.get(n) ?? []; if (!old.some((x) => JSON.stringify(x) === JSON.stringify(v))) seen.set(n, [...old, v]); for (const [f, x] of t.f) remember(x, v[f], seen); }
  if (t.k === "enum" && !t.plain) { const c = t.c.find((x) => x.name === v.tag); if (c?.p) remember(c.p, v.value, seen); for (const [f, x] of c?.f ?? []) remember(x, v[f], seen); }
}

/** Smaller variants of `v`, most aggressive first. */
export function* smaller(t: T, v: any): Generator<any> {
  if (t.k === "int") { const z = Math.min(t.hi, Math.max(t.lo, 0)); for (const c of [z, z + 1, Math.trunc((v + z) / 2), v - Math.sign(v - z)]) if (Math.abs(c - z) < Math.abs(v - z)) yield c; }
  if (t.k === "dec") { const n = Math.round(Number(v) * 10 ** t.s); for (const c of smaller({ k: "int", lo: t.lo, hi: t.hi }, n)) yield dec(c, t.s); }
  if (t.k === "text" && v !== "a") yield "a";
  if (t.k === "arr") { for (let i = 0; i < v.length; i++) yield v.filter((_: any, j: number) => j !== i); for (let i = 0; i < v.length; i++) for (const c of smaller(t.of, v[i])) yield v.map((x: any, j: number) => (j === i ? c : x)); }
  if (t.k === "struct") for (const [n, x] of t.f) for (const c of smaller(x, v[n])) yield { ...v, [n]: c };
  if (t.k === "enum" && !t.plain) { const c = t.c.find((x) => x.name === v.tag)!; if (c.p) for (const s of smaller(c.p, v.value)) yield { ...v, value: s }; for (const [n, x] of c.f ?? []) for (const s of smaller(x, v[n])) yield { ...v, [n]: s }; }
}
