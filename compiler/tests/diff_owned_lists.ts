/** Loops that build a list change their own copy in place, and no program can see that. */
import { check, mkTmp, parseBin, run, writeFiles } from "./helpers/harness.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const bin = parseBin();
const dir = mkTmp("taut_lists_");
writeFiles(dir, {
  "taut.toml": '[package]\nname = "lists"\nversion = "0.1.0"\n',
  // Every function here keeps an older list next to the one it builds, or reads the list while it changes.
  "src/Lists/Keep.tt": `module Lists.Keep
realm shared

import Core.Array
import Core.Option

pub domain Id = Int in 0..=1000
pub struct Snap { now: Array(Int), before: Array(Int), n: Int }
pub struct Row { cells: Array(Int) }
pub error Bad = | At(Int)

pub fn shared_init(xs: Array(Int)) -> (Array(Int), Array(Int)) = {
  let start = [7]
  let all = Array.fold(xs, init: start, step: fn(acc, x) => Array.push(acc, value: x))
  (start, all)
}
pub fn history(xs: Array(Int)) -> Array(Array(Int)) = {
  let none: (Array(Int), Array(Array(Int))) = ([], [])
  let last = Array.fold(xs, init: none, step: fn(acc, x) => (Array.push(acc.0, value: x), Array.push(acc.1, value: acc.0)))
  last.1
}
pub fn snaps(xs: Array(Int)) -> Snap =
  Array.fold(xs, init: Snap { now: [], before: [], n: 0 }, step: fn(acc, x) => Snap { now: Array.push(acc.now, value: x), before: acc.now, n: Array.len(acc.now) })
pub fn counts(xs: Array(Int)) -> Snap =
  Array.fold(xs, init: Snap { now: [], before: [], n: 0 }, step: fn(acc, x) => Snap { ..acc, now: Array.push(acc.now, value: x), n: Array.len(acc.now) })
pub fn nested_rows(xs: Array(Int)) -> Array(Row) = {
  let init: Array(Row) = []
  Array.fold(xs, init: init, step: fn(acc, x) => Array.push(acc, value: Row { cells: Array.map(acc, fn(r) => Array.len(r.cells) + x) }))
}
pub fn rows(xs: Array(Int)) -> Array(Array(Int)) = {
  let none: (Array(Array(Int)), Array(Int)) = ([], [])
  let done = Array.fold(xs, init: none, step: fn(acc, x) =>
    if Array.len(acc.1) == 2 { (Array.push(acc.0, value: acc.1), [x]) } else { (acc.0, Array.push(acc.1, value: x)) })
  Array.push(done.0, value: done.1)
}
pub fn reset(xs: Array(Int)) -> Array(Int) = {
  let other = [100, 200]
  let none: Array(Int) = []
  let r = Array.fold(xs, init: none, step: fn(acc, x) => if x % 3 == 0 { other } else { Array.push(acc, value: x) })
  Array.concat(r, ys: other)
}
pub fn twice(xs: Array(Int)) -> Array(Int) =
  Array.fold(xs, init: [], step: fn(acc, x) => Array.push(Array.push(acc, value: x), value: x + 1))
pub fn len_inside(xs: Array(Int)) -> Array(Int) =
  Array.fold(xs, init: [], step: fn(acc, x) => Array.push(Array.push(acc, value: x), value: Array.len(acc)))
pub fn double_up(xs: Array(Int)) -> Array(Int) =
  Array.fold(xs, init: [1], step: fn(acc, x) => if x < 4 { Array.concat(acc, ys: acc) } else { acc })
pub fn grow(xs: Array(Int)) -> Array(Array(Int)) =
  Array.fold(xs, init: [[0]], step: fn(acc, x) => Array.push(acc, value: Array.fold([x, x], init: acc[Array.len(acc) - 1], step: fn(a, y) => Array.push(a, value: y))))
pub fn flat(xs: Array(Int)) -> Array(Int) =
  Array.fold(xs, init: [], step: fn(acc, x) => Array.fold([1, 2, 3], init: acc, step: fn(in_acc, y) => Array.push(in_acc, value: x * y)))
pub fn tally(xs: Array(Int)) -> (Array(Int), Array(Int)) = {
  let zero = [0, 0, 0]
  let t = Array.fold(xs, init: zero, step: fn(acc, x) => Array.set(acc, x % 3, value: acc[x % 3] + 1))
  (zero, t)
}
fn no13(x: Int) -> Int fails Bad = if x == 13 { fail Bad.At(x) } else { x }
fn both(xs: Array(Int), i: Int, acc: Array(Int), old: Array(Int)) -> (Array(Int), Array(Int)) = {
  if i >= Array.len(xs) { (acc, old) } else { both(xs: xs, i: i + 1, acc: Array.push(acc, value: i), old: acc) }
}
pub fn recur_old(xs: Array(Int)) -> (Array(Int), Array(Int)) = both(xs: xs, i: 0, acc: [], old: [])
fn swap(i: Int, a: Array(Int), b: Array(Int)) -> (Array(Int), Array(Int)) = {
  if i <= 0 { (a, b) } else { swap(i: i - 1, a: b, b: Array.push(a, value: i)) }
}
pub fn swapped(n: Int) -> (Array(Int), Array(Int)) = swap(i: n, a: [], b: [])
pub fn ids(xs: Array(Int)) -> Int = {
  let bad: Array(Id) = Array.fold(xs, init: [], step: fn(acc, x) => Array.push(acc, value: Id.from_int(x)))
  Array.len(bad)
}
pub fn lambdas(xs: Array(Int)) -> Array(Int) = {
  let fs: Array(fn(Int) -> Int) = []
  let made = Array.fold(xs, init: fs, step: fn(acc, x) => Array.push(acc, value: fn(y) => y + Array.len(acc) * 10 + x))
  Array.map(made, fn(f) => f(0))
}
fn check_loop(xs: Array(Int), i: Int, acc: Array(Int)) -> Array(Int) fails Bad = {
  if i >= Array.len(xs) { acc } else { check_loop(xs: xs, i: i + 1, acc: Array.push(acc, value: no13(x: xs[i])?))? }
}
pub fn checked(xs: Array(Int)) -> Array(Int) fails Bad = check_loop(xs: xs, i: 0, acc: [])?
pub fn fused(xs: Array(Int)) -> Array(Int) =
  Array.concat(xs |> Array.map(fn(x) => x + 1) |> Array.filter(fn(x) => x > 2) |> Array.fold(init: [0], step: fn(acc, x) => Array.push(acc, value: x)), ys: [9])
pub fn many(xs: Array(Int)) -> Array(Array(Int)) =
  Array.map(xs, fn(x) => Array.fold(xs, init: [x], step: fn(acc, y) => Array.push(acc, value: y * x)))
`,
  // Every loop here must run without copying.
  "src/Lists/Fast.tt": `module Lists.Fast
realm shared

import Core.Array
import Core.Option

pub domain Id = Int in 0..=100000000
pub struct Two { kept: Array(Int), dropped: Array(Int) }

pub fn plain(xs: Array(Int)) -> Array(Int) = Array.fold(xs, init: [], step: fn(acc, x) => Array.push(acc, value: x + 1))
pub fn some_of(xs: Array(Int)) -> Array(Int) = {
  let all: Array(Int) = Array.fold(xs, init: [], step: fn(acc, x) => if Array.contains(acc, x) || x == 2 { acc } else { Array.push(acc, value: x) })
  all
}
pub fn two(xs: Array(Int)) -> Two =
  Array.fold(xs, init: Two { kept: [], dropped: [] }, step: fn(acc, x) => match x % 2 {
    0 => Two { ..acc, kept: Array.push(acc.kept, value: x) },
    _ => Two { ..acc, dropped: if x > Array.len(acc.kept) { Array.push(acc.dropped, value: x) } else { acc.dropped } },
  })
pub fn inline(xs: Array(Int)) -> Int = Array.len(Array.fold(xs, init: [0], step: fn(acc, x) => Array.push(acc, value: x))) + 1
pub fn nested(xs: Array(Int)) -> Array(Int) =
  Array.fold(xs, init: [], step: fn(acc, x) => Array.fold([1, 2], init: acc, step: fn(a, y) => Array.concat(a, ys: [x, y])))
pub fn tally(xs: Array(Int)) -> Array(Int) = Array.fold(xs, init: [0, 0], step: fn(acc, x) => Array.set(acc, x % 2, value: acc[x % 2] + 1))
pub fn ids(xs: Array(Id)) -> Array(Id) = Array.fold(xs, init: [], step: fn(acc, x) => Array.push(acc, value: x))
fn loop(xs: Array(Int), i: Int, acc: Array(Int)) -> Array(Int) =
  if i < 0 || i >= Array.len(xs) { acc } else { loop(xs: xs, i: i + 1, acc: Array.push(acc, value: xs[i])) }
pub fn recur(xs: Array(Int)) -> Array(Int) = loop(xs: xs, i: 0, acc: [])
`,
});

type Fns = Record<string, (arg: unknown) => unknown>;
const load = async (out: string, name: string) => (await import(pathToFileURL(join(out, "_internal", `${name}.mjs`)).href)) as Fns;
const input = [1, 2, 3, 4, 5];
const kept: Record<string, unknown> = {
  shared_init: [[7],[7,1,2,3,4,5]],
  history: [[],[1],[1,2],[1,2,3],[1,2,3,4]],
  snaps: {"now":[1,2,3,4,5],"before":[1,2,3,4],"n":4},
  counts: {"now":[1,2,3,4,5],"before":[],"n":4},
  nested_rows: [{"cells":[]},{"cells":[2]},{"cells":[3,4]},{"cells":[4,5,6]},{"cells":[5,6,7,8]}],
  rows: [[1,2],[3,4],[5]],
  reset: [100,200,4,5,100,200],
  twice: [1,2,2,3,3,4,4,5,5,6],
  len_inside: [1,0,2,2,3,4,4,6,5,8],
  double_up: [1,1,1,1,1,1,1,1],
  grow: [[0],[0,1,1],[0,1,1,2,2],[0,1,1,2,2,3,3],[0,1,1,2,2,3,3,4,4],[0,1,1,2,2,3,3,4,4,5,5]],
  flat: [1,2,3,2,4,6,3,6,9,4,8,12,5,10,15],
  tally: [[0,0,0],[1,2,2]],
  checked: [1,2,3,4,5],
  recur_old: [[0,1,2,3,4],[0,1,2,3]],
  lambdas: [1,12,23,34,45],
  fused: [0,3,4,5,6,9],
  many: [[1,1,2,3,4,5],[2,2,4,6,8,10],[3,3,6,9,12,15],[4,4,8,12,16,20],[5,5,10,15,20,25]],
};
const fast: Record<string, unknown> = {
  plain: [2, 3, 4, 5, 6],
  some_of: [1, 3, 4, 5],
  two: { kept: [2, 4], dropped: [1, 3, 5] },
  inline: 7,
  nested: [1, 1, 1, 2, 2, 1, 2, 2, 3, 1, 3, 2, 4, 1, 4, 2, 5, 1, 5, 2],
  tally: [2, 3],
  ids: [1, 2, 3, 4, 5],
  recur: [1, 2, 3, 4, 5],
};

for (const flags of [[], ["--opt"], ["--no-opt"]]) {
  const out = join(dir, `dist${flags.join("")}`);
  const built = run(bin, ["build", "--js", "--no-cache", ...flags, "--out", out, dir]);
  check(built.status === 0, `build ${flags}: ${built.stdout}${built.stderr}`);
  if (built.status !== 0) continue;
  for (const [name, expected] of [["Lists.Keep", kept], ["Lists.Fast", fast]] as const) {
    const fns = await load(out, name);
    for (const [fn, want] of Object.entries(expected)) {
      const got = fns[fn](input);
      check(JSON.stringify(got) === JSON.stringify(want), `${flags} ${name}.${fn} = ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
    }
    if (name === "Lists.Keep") check(JSON.stringify(fns.swapped(4)) === "[[4,2],[3,1]]", `swapped = ${JSON.stringify(fns.swapped(4))}`);
  }
  check(input.join() === "1,2,3,4,5", `an argument changed: ${input}`);
  // Contracts have their own, unhurried version of each function.
  const js = readFileSync(join(out, "_internal/Lists.Fast.mjs"), "utf8").replace(/^function _cFn\$.*?^}$/gms, "");
  const copies = js.match(/\b_arr(Push|Set|Concat)\(.*/g);
  check(copies === null, `a loop still copies its list: ${copies}`);
}
