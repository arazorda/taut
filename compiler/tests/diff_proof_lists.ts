/** Proofs about lists of range-limited values, functions that call themselves, and lemmas by induction. */
import { check, mkTmp, parseBin, run, writeFiles } from "./helpers/harness.ts";

const bin = parseBin();
const HEAD = "realm shared\nimport Core.Array\nimport Core.Int\nimport Core.Option\npub domain Pct = Int in 0..=100\n";
const modules: Record<string, string> = {
  // A list inside a variant inside a list keeps its ranges through a function that calls itself.
  Nested: `pub type Content = | Loading | Shown(Array(Pct))
pub struct Panel { id: Int, content: Content }
pub fn first(ps: Array(Panel), n: Int) -> Array(Panel)
  requires 0 <= n && n <= Array.len(ps)
  decreases n
= if n == 0 { [] } else { Array.push(first(ps: ps, n: n - 1), value: ps[n - 1]) }
pub fn filled(n: Int) -> Array(Panel)
  requires 0 <= n && n < 1000
  decreases n
= if n == 0 { [] } else { Array.push(filled(n: n - 1), value: Panel { id: n, content: Content.Shown([Pct.from_int(n)]) }) }
`,
  // A sum of two values of a domain is checked where its list, tuple or option is used.
  Sums: `pub type Content = | Loading | Shown(Array(Pct))
pub fn safe(xs: Array(Pct)) -> Content = Content.Shown(Array.map(xs, fn(x) => if x < 100 { x + 1 } else { x }))
pub fn safe_option(x: Pct, y: Pct) -> Option(Pct)
  requires x <= 50 && y <= 50
= {
  let sum = Some(x + y)
  sum
}
pub fn counted(xs: Array(Pct)) -> Int
  requires Array.len(xs) < 10
= Array.len(Array.map(xs, fn(x) => x + x))
pub fn bad_list(xs: Array(Pct)) -> Array(Pct) = Array.map(xs, fn(x) => x + 1)
pub fn bad_variant(xs: Array(Pct)) -> Content = {
  let more = Array.map(xs, fn(x) => x + 1)
  Content.Shown(more)
}
pub fn bad_lists(xss: Array(Array(Pct))) -> Array(Array(Pct)) = Array.map(xss, fn(xs) => Array.map(xs, fn(x) => x + 1))
pub fn bad_tuple(x: Pct, y: Pct) -> (Pct, Int) = {
  let pair = (x + y, 1)
  pair
}
pub fn bad_option(x: Pct, y: Pct) -> Option(Pct) = {
  let sum = Some(x + y)
  sum
}
pub fn bad_record(x: Pct, y: Pct) -> { a: Pct, b: Array(Pct) } = {
  let record = { a: x, b: [x + y] }
  record
}
pub fn bad_push(xs: Array(Pct), x: Pct) -> Array(Pct)
  requires Array.len(xs) < 10
= Array.push(Array.map(xs, fn(y) => y + 1), value: x)
`,
  // A lemma that uses itself for a smaller measure is a proof by induction.
  Induction: `@transparent
pub fn lower(_ so_far: Pct, value: Pct) -> Pct = if value < so_far { value } else { so_far }
pub fn lowest(xs: Array(Pct), from: Int, so_far: Pct) -> Pct
  requires 0 <= from && from <= Array.len(xs)
  decreases Array.len(xs) - from
= if from == Array.len(xs) { so_far } else { lowest(xs: xs, from: from + 1, so_far: lower(so_far, value: xs[from])) }
summary rule "never rises" for lowest { result <= so_far }
pub proof fn bounds_all(xs: Array(Pct), from: Int, so_far: Pct, i: Int) -> Unit
  requires 0 <= from && from <= i && i < Array.len(xs)
  ensures lowest(xs: xs, from: from, so_far: so_far) <= xs[i]
  decreases i - from
= if from == i { () } else { use_lemma(bounds_all(xs: xs, from: from + 1, so_far: lower(so_far, value: xs[from]), i: i)) }
rule "no value is below the lowest" for xs: Array(Pct), i: Int when 0 <= i && i < Array.len(xs) {
  let _ = use_lemma(bounds_all(xs: xs, from: 0, so_far: 100, i: i))
  lowest(xs: xs, from: 0, so_far: 100) <= xs[i]
}
proof fn bad_claim(xs: Array(Pct), from: Int, so_far: Pct, i: Int) -> Unit
  requires 0 <= from && from <= i && i < Array.len(xs)
  ensures lowest(xs: xs, from: from, so_far: so_far) < xs[i]
  decreases i - from
= if from == i { () } else { use_lemma(bad_claim(xs: xs, from: from + 1, so_far: lower(so_far, value: xs[from]), i: i)) }
proof fn bad_circle(n: Int) -> Unit
  ensures n < 5
  decreases 1
= use_lemma(bad_circle(n: n))
proof fn bad_step(n: Int) -> Unit
  requires n >= 3
  ensures n < 9
  decreases n
= use_lemma(bad_step(n: n - 1))
proof fn bad_left(n: Int) -> Unit
  requires n >= 0
  ensures n < 5
  decreases n
= if n == 0 { () } else { use_lemma(bad_right(n: n - 1)) }
proof fn bad_right(n: Int) -> Unit
  requires n >= 0
  ensures n < 5
  decreases n
= if n == 0 { () } else { use_lemma(bad_left(n: n - 1)) }
`,
  // A claim may name the function that it is about. Its users once made the compiler run out of stack.
  Claims: `pub fn down(n: Int) -> Int
  requires 0 <= n && n < 100
  decreases n
= if n == 0 { 0 } else { down(n: n - 1) }
summary rule "one step" for down { n == 0 || result == down(n: n - 1) }
pub fn user(n: Int) -> Int
  requires 0 <= n && n < 100
= down(n: n)
pub fn even(n: Int) -> Int
  requires 0 <= n && n < 100
  decreases n
= if n == 0 { 0 } else { odd(n: n - 1) }
summary rule "even steps" for even { n == 0 || result == odd(n: n - 1) }
pub fn odd(n: Int) -> Int
  requires 0 <= n && n < 100
  decreases n
= if n == 0 { 0 } else { even(n: n - 1) }
summary rule "odd steps" for odd { n == 0 || result == even(n: n - 1) }
pub fn both(n: Int) -> Int
  requires 0 <= n && n < 100
= even(n: n)
`,
};
const dir = mkTmp("taut_proof_lists_");
writeFiles(dir, {
  "taut.toml": '[package]\nname = "lists"\nversion = "0.1.0"\n',
  ...Object.fromEntries(Object.entries(modules).map(([name, text]) => [`src/${name}.tt`, `module ${name}\n${HEAD}${text}`])),
});
const r = run(bin, ["verify", "--no-cache", dir]);
const out = r.stdout + r.stderr;
const has = (text: string) => check(out.includes(text), `expected ${JSON.stringify(text)} in ${out}`);
for (const f of ["Sums.safe", "Sums.safe_option", "Induction.lowest", "Claims.down", "Claims.user", "Claims.even", "Claims.odd", "Claims.both"]) has(` ProvedSafe ${f}\n`);
for (const f of ["Nested.first", "Sums.counted"]) check(new RegExp(` (ProvedSafe|RuntimeGuarded) ${f}\n`).test(out), `${f}: ${out}`);
has(" Proved Induction.bounds_all\n");
for (const rule of ["never rises", "no value is below the lowest", "one step", "even steps", "odd steps"]) check(new RegExp(` Proved \\w+:\\d+ rule: ${rule} `).test(out), `rule ${rule}: ${out}`);
for (const f of ["list", "variant", "lists", "tuple", "option", "record", "push"]) has(` Refuted Sums.bad_${f}\n`);
check(/ (Refuted|Unknown) Nested\.filled\n/.test(out), `a value that leaves its range: ${out}`);
for (const f of ["claim", "circle", "step", "left", "right"]) has(` Unknown Induction.bad_${f}\n`);
check(!/SolverError|crash|effects/.test(out), `no wrong query and no wrong reason: ${out}`);
