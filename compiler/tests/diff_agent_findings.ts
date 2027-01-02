/** What agents tripped over when they built apps with Taut: each case was a false error, a wrong hint or a silent failure. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { check, mkTmp, parseBin, run, writeFiles } from "./helpers/harness.ts";

const bin = parseBin();
const root = mkTmp("taut_findings_");
let count = 0;

function project(files: Record<string, string>): string {
  const dir = join(root, String(count++));
  writeFiles(dir, { "taut.toml": '[package]\nname = "x"\nversion = "0.1.0"\n', ...Object.fromEntries(Object.entries(files).map(([name, text]) => [`src/${name}`, text])) });
  return dir;
}

function taut(args: string[], dir: string): { ok: boolean; out: string } {
  const r = run(bin, [...args, dir]);
  return { ok: r.status === 0, out: r.stdout + r.stderr };
}

// Errors raised in a lambda reach an enclosing `try` only when the called function passes them on.
const TRY = `module App.M
realm server
import Core.Array
import Core.Option
import Core.Outcome
pub error Inner = | Bad
pub error Outer = | Worse
pub cap C in realm server { pub fn get() -> Int }
pub layer L provides { C } = provide { C: { get: fn() => 1 } }
fn wrap(body: fn() -> Int fails Inner) -> Int fails Outer = try { body()? } catch { Inner.Bad => fail Outer.Worse }
fn same(body: fn() -> Int fails Inner) -> Int fails Inner = body()?
fn pass(body: fn() -> a fails { ..e }) -> a fails { ..e } = body()?
fn both(body: fn() -> a fails { ..e }) -> a fails { Outer, ..e } = body()?
fn inner() -> Int fails Inner = { fail Inner.Bad }
`;
const ESCAPES: [body: string, errors: string, uses?: string][] = [
  ["wrap(body: fn() => inner()?)?", "O"],
  ["same(body: fn() => inner()?)?", "I"],
  ["pass(body: fn() => inner()?)?", "I"],
  ["both(body: fn() => inner()?)?", "IO"],
  ["pass(body: fn() => wrap(body: fn() => inner()?)?)?", "O"],
  ["both(body: fn() => same(body: fn() => inner()?)?)?", "IO"],
  ["same(body: fn() => inner()?)? + wrap(body: fn() => inner()?)?", "IO"],
  ["same(body: fn() => { fail Inner.Bad })?", "I"],
  ["pass(body: fn() => { fail Inner.Bad })?", "I"],
  ["pass(body: fn() => try { inner()? } catch { Inner.Bad => fail Outer.Worse })?", "O"],
  ["with_layer(L, fn() => inner()? + C.get())", "I"],
  ["with_layer(L, fn() => wrap(body: fn() => inner()?)?)", "O"],
  ["pass(body: fn() => with_layer(L, fn() => inner()?))?", "I"],
  ["wrap(body: fn() => with_layer(L, fn() => inner()?))?", "O"],
  ["Array.len(Array.try_map([1], fn(_x) => inner()?)?)", "I"],
  ["Array.len(Array.try_map([1], fn(_x) => wrap(body: fn() => inner()?)?)?)", "O"],
  ["Array.len(Array.filter([1], fn(_x) => inner()? > 0)?)", "I"],
  ["Scope.timeout(5, fn() => inner()?).await", "I", "Async"],
];
const ARMS: Record<string, string> = { I: "Inner.Bad => 1", O: "Outer.Worse => 2" };
for (const [body, errors, uses] of ESCAPES) {
  for (const caught of ["I", "O", "IO"]) {
    const fn = `pub fn t() -> Int${uses ? ` uses { ${uses} }` : ""} = try { ${body} } catch { ${[...caught].map((e) => ARMS[e]).join(", ")} }\n`;
    const r = taut(["check"], project({ "App/M.tt": TRY + fn }));
    const handlesAll = [...errors].every((e) => caught.includes(e));
    if (!handlesAll) check(!r.ok, `${body} escapes a catch of ${caught}`);
    else if (caught === errors) check(r.ok, `${body} caught ${caught}: ${r.out}`);
  }
}
// A callback that cannot fail says so, instead of pointing at the function's `fails`.
const fold = taut(["check"], project({ "App/M.tt": TRY + "pub fn t() -> Int = try { Array.fold([1], init: 0, step: fn(acc, _x) => acc + inner()?) } catch { Inner.Bad => 1 }\n" }));
check(!fold.ok && fold.out.includes("this callback cannot fail"), `fold: ${fold.out}`);

// A missing capability is named the way the module has to write it, and `--fix` adds only what the checker asks for.
const LOG = "module A.L\nrealm server\npub cap Log in realm server { pub fn put(_ x: Int) -> Unit }\npub fn say() -> Unit uses { Log } = Log.put(1)\npub fn run(body: fn() -> Int) -> Int = body()\n";
const MAIN = "module A.M\nrealm server\nimport A.L\n\nfn one() -> Int = {\n  A.L.say()\n  1\n}\n\nfn two() -> Int = one() + 1\n\nfn three() -> Int = A.L.run(body: fn() => {\n  A.L.say()\n  2\n})\n\npub fn four() -> Int = two() + three()\n";
for (const comment of ["", "-- keep\n"]) {
  const dir = project({ "A/L.tt": LOG, "A/M.tt": MAIN + comment });
  const before = taut(["check"], dir);
  check(before.out.includes("'say' requires capability 'A.L.Log' in 'uses'"), `capability name: ${before.out}`);
  check(before.out.includes("requires capability 'A.L.Log', but 'run' takes 'fn() -> Int'"), `lambda without capabilities: ${before.out}`);
  const fixed = JSON.parse(run(bin, ["check", "--fix", "--json", dir]).stdout) as { propagated_uses: { fn: string; added: string[] }[]; skipped_public: { fn: string; missing: string[] }[] };
  check(JSON.stringify(fixed.propagated_uses.map((p) => [p.fn, p.added])) === '[["one",["A.L.Log"]],["two",["A.L.Log"]]]', `fixed: ${JSON.stringify(fixed)}`);
  check(JSON.stringify(fixed.skipped_public.map((p) => [p.fn, p.missing])) === '[["four",["A.L.Log"]]]', `skipped: ${JSON.stringify(fixed.skipped_public)}`);
  const text = readFileSync(join(dir, "src/A/M.tt"), "utf8");
  check((text.match(/uses \{ A\.L\.Log \}/g) ?? []).length === 2 && text.includes(comment), `fixed text: ${text}`);
}
const provided = project({ "S.tt": "module S\nrealm server\n\nimport Std.Sql\n\nfn migrate() -> Unit\n  fails Std.Sql.SqlError\n  uses { Std.Sql.Db, Write }\n= Std.Sql.migrate(migrations: [])?\n\nfn prepare() -> Unit\n  fails Std.Sql.SqlError\n  uses { Write }\n= with_scoped_layer(Std.Sql.MemoryDb, fn() => migrate()?)?\n\npub fn run() -> Unit\n  fails Std.Sql.SqlError\n  uses { Write }\n= prepare()?\n" });
const source = readFileSync(join(provided, "src/S.tt"), "utf8");
check(taut(["check", "--fix"], provided).ok && readFileSync(join(provided, "src/S.tt"), "utf8") === source, "--fix leaves a capability that a layer provides alone");

// Rules can compare an `Option` with `None` on either side.
const none = taut(["verify"], project({ "App/M.tt": "module App.M\nrealm shared\nimport Core.Option\npub struct S { a: Option(Int), b: Option(Text) }\npub fn one(_ s: S) -> S = S { ..s, a: None }\npub fn two(_ s: S) -> S = S { ..s, b: None }\nsummary rule \"a\" for one { result.a == None && result.b == s.b }\nsummary rule \"b\" for two { (None) == result.b }\n" }));
check(none.ok, `rules with None: ${none.out}`);
const wrongNone = taut(["verify"], project({ "App/M.tt": "module App.M\nrealm shared\nimport Core.Option\npub struct S { a: Option(Int), b: Option(Text) }\npub fn one(_ s: S) -> S = s\nsummary rule \"a\" for one { result.a == None }\n" }));
check(!wrongNone.ok && wrongNone.out.includes("Refuted"), `a false rule with None: ${wrongNone.out}`);

// `verify` names what it does not accept.
const CONSTANTS = "module B\nrealm shared\nimport Core.Text\nimport Core.Array\nimport Core.Option\npub domain Pct = Int in 0..=100\n";
const good = taut(["verify"], project({
  "B.tt": `${CONSTANTS}pub struct Cfg { max: Int, names: Array(Text) }\npub let cfg: Cfg = Cfg { max: 5, names: ["a", "b"] }\npub let limit: Int = cfg.max * 2\npub let words: Array(Text) = Text.split("a,b", ",")\npub let some: Option(Int) = Some(3)\npub let pct: Pct = Pct.from_int(50)\npub fn has() -> Bool = Array.contains(words, "a")\npub fn of_pct() -> Int = 100 / Pct.to_int(pct)\n`,
  "C.tt": 'module C\nrealm shared\nimport B\npub fn capped(_ n: Int) -> Int = if n > B.limit { B.limit } else { n }\nsummary rule "at most ten" for capped { result <= 10 }\npub fn names() -> Array(Text) = B.cfg.names\n',
}));
check(good.ok && good.out.includes("ProvedSafe B.of_pct") && good.out.includes("Proved C"), `constants: ${good.out}`);
const bad: [name: string, code: string, want: string][] = [
  ["a constant that cannot be computed", 'pub let trap: Text = Text.repeat("ab", 0 - 1)\npub fn one() -> Int = 1\n', "Not accepted: B: let trap"],
  ["a constant that divides by zero", "pub let zero: Int = 1 / (1 - 1)\npub fn one() -> Int = 1\n", "Not accepted: B: let zero"],
  ["a constant outside its domain", "pub let much: Pct = Pct.from_int(150)\npub fn one() -> Int = 1\n", "Not accepted: B: let much"],
  ["a type without values", "pub struct Odd { n: Int } invariant { self.n > 1 && self.n < 1 }\n", "Not accepted: B: type Odd"],
  ["an unreachable branch in a callback", "pub fn f(_ xs: Array(Int)) -> (Array(Int), Array(Int)) = Array.partition(xs, fn(x) => if x == 7 { unreachable } else { true })\n", "Not accepted: B.f"],
  ["a rule about an opaque result", "pub fn f(_ xs: Array(Int)) -> Array(Int) = Array.dedupe_by(xs, fn(x) => x)\nsummary rule \"same\" for f { result == xs }\n", "same"],
];
for (const [name, code, want] of bad) {
  const r = taut(["verify"], project({ "B.tt": CONSTANTS + code }));
  check(!r.ok && r.out.includes(want) && !/Proved(Safe)? B(\.f\n|:\d+ rule)/.test(r.out), `${name}: ${r.out}`);
}

// A plain function around any library call passes, whatever the solver knows about the call.
const library = taut(["verify"], project({
  "R.tt": `module R
realm shared
import Core.Array
import Core.ArrayBuilder
import Core.Int
import Core.Int32
import Core.WrapInt32
import Core.Float64
import Core.Option
import Core.Outcome
import Core.Map
import Core.Set
import Core.Bytes
import Core.Decimal
import Core.Text
pub fn a01(_ s: Array(Int)) -> Bool = Array.all(s, fn(x) => x > 0)
pub fn a02(_ s: Array(Int)) -> Bool = Array.any(s, fn(x) => x > 0)
pub fn a03(_ s: Array(Int)) -> Array(Int) = Array.build(fn(b) => ArrayBuilder.push(b, 1))
pub fn a04(_ s: Array(Int)) -> Array(Int) = Array.concat(s, ys: [1])
pub fn a05(_ s: Array(Int)) -> Bool = Array.contains(s, 1)
pub fn a06(_ s: Array(Int)) -> Int = Array.count_by(s, fn(x) => x > 0)
pub fn a07(_ s: Array(Int)) -> Array(Int) = Array.dedupe_by(s, fn(x) => x)
pub fn a08(_ s: Array(Int)) -> Array(Int) = Array.drop(s, 1)
pub fn a09(_ s: Array(Int)) -> Array(Int) = Array.filter(s, fn(x) => x > 0)
pub fn a10(_ s: Array(Int)) -> Array(Int) = Array.filter_map(s, fn(x) => if x > 0 { Some(x) } else { None })
pub fn a11(_ s: Array(Int)) -> Option(Int) = Array.find(s, fn(x) => x > 0)
pub fn a12(_ s: Array(Int)) -> Option(Int) = Array.find_index(s, fn(x) => x > 0)
pub fn a13(_ s: Array(Int)) -> Option(Int) = Array.first(s)
pub fn a14(_ s: Array(Int)) -> Array(Int) = Array.flat_map(s, fn(x) => [x, x])
pub fn a15(_ s: Array(Int)) -> Int = Array.fold(s, init: 0, step: fn(acc, x) => Int.max(acc, x))
pub fn a16(_ s: Array(Int)) -> Array((Bool, Array(Int))) = Array.group_by(s, fn(x) => x > 0)
pub fn a17(_ s: Array(Int)) -> Option(Int) = Array.index_of(s, 1)
pub fn a18(_ s: Array(Int)) -> Option(Int) = Array.last(s)
pub fn a19(_ s: Array(Int)) -> Int = Array.len(s)
pub fn a20(_ s: Array(Int)) -> Array(Bool) = Array.map(s, fn(x) => x > 0)
pub fn a21(_ s: Array(Int)) -> (Array(Int), Array(Int)) = Array.partition(s, fn(x) => x > 0)
pub fn a22(_ s: Array(Int)) -> Array(Int) = Array.push(s, value: 1)
pub fn a23(_ s: Array(Int)) -> Array(Int) = Array.reverse(s)
pub fn a24(_ s: Array(Int)) -> Array(Int) = Array.slice(s, start: 0, end: 0)
pub fn a25(_ s: Array(Int)) -> Array(Int) = Array.take(s, 2)
pub fn a26(_ s: Array(Int)) -> Array((Int, Int)) = Array.zip(s, s)
pub fn a27(_ s: Array(Int)) -> Array(Int) = Array.sort_by(s, fn(x) => x)
pub fn i01(_ n: Int) -> Int = Int.abs(n)
pub fn i02(_ n: Int) -> Int = Int.clamp(n, 0, 10)
pub fn i03(_ n: Int) -> Int = Int.pow(2, 3)
pub fn i04(_ n: Int) -> WrapInt32 = WrapInt32.from_int(n)
pub fn i05(_ n: WrapInt32) -> Int = WrapInt32.to_int(n)
pub fn i06(_ n: WrapInt32) -> WrapInt32 = WrapInt32.xor(n, n)
pub fn i07(_ n: Float64) -> Int = Float64.total_cmp(lhs: n, rhs: n)
pub fn i08(_ n: Int) -> Text = "n \${n}"
pub fn o01(_ n: Option(Int)) -> Bool = Option.is_some(n)
pub fn o02(_ n: Option(Int)) -> Int = Option.with_default(n, default: 0)
pub fn o03(_ n: Option(Int)) -> Option(Bool) = Option.map(n, f: fn(x) => x > 0)
pub fn o04(_ n: Outcome(Int, Text)) -> Int = Outcome.with_default(n, default: 0)
pub fn o05(_ n: Outcome(Int, Text)) -> Outcome(Bool, Text) = Outcome.map(n, f: fn(x) => x > 0)
pub fn m01(_ n: Int) -> Map.Map(Int, Text) = Map.insert(Map.empty(), key: n, value: "a")
pub fn m02(_ m: Map.Map(Int, Text)) -> Option(Text) = Map.get(m, key: 1)
pub fn m03(_ m: Map.Map(Int, Text)) -> Array((Int, Text)) = Map.entries(m)
pub fn m04(_ m: Map.Map(Int, Text)) -> Int = Map.size(m)
pub fn m05(_ m: Array((Int, Text))) -> Map.Map(Int, Text) = Map.from_entries(m)
pub fn m06(_ m: Map.Map(Int, Text)) -> Map.Map(Int, Text) = Map.remove(m, key: 1)
pub fn m07(_ m: Map.Map(Int, Text)) -> Array(Int) = Map.keys(m)
pub fn s01(_ m: Array(Int)) -> Set.Set(Int) = Set.from_array(m)
pub fn s02(_ m: Set.Set(Int)) -> Bool = Set.contains(m, value: 1)
pub fn s03(_ m: Set.Set(Int)) -> Array(Int) = Set.to_array(m)
pub fn s04(_ m: Set.Set(Int), other: Set.Set(Int)) -> Set.Set(Int) = Set.union(m, other: other)
pub fn b01(_ m: Text) -> Bytes.Bytes = Bytes.from_utf8(s: m)
pub fn b02(_ m: Bytes.Bytes) -> Text = Bytes.to_hex(b: m)
pub fn b03(_ m: Bytes.Bytes) -> Int = Bytes.len(b: m)
pub fn d01(_ m: Decimal53(2)) -> Text = Decimal.to_text(m)
pub fn d02(_ m: Decimal53(2)) -> Decimal53(2) = Decimal.mul_int(m, 2)
pub fn d03(_ m: Text) -> Option(Decimal53(2)) = Decimal.parse(m, 2)
`,
}));
check(library.ok && !library.out.includes("Unknown"), `library calls: ${library.out.split("\n").filter((l) => /Unknown|Not acc|Solver|^\[/.test(l)).join("\n")}`);

// Messages say what to write instead.
function says(name: string, files: Record<string, string>, wanted: string[], unwanted: string[] = []): void {
  const r = taut(["check"], project(files));
  check(!r.ok && wanted.every((w) => r.out.includes(w)) && !unwanted.some((u) => r.out.includes(u)), `${name}: ${r.out}`);
}
const DOMAINS = "module App.D\nrealm shared\npub domain Qty = Int in 0..=100\npub domain Big = Int in 0..=1000\npub domain Price = Decimal53(2) in 0.00d..=9.00d\n";
const inD = (code: string) => ({ "App/D.tt": DOMAINS + code });
says("domain to number", inD("pub fn f(_ q: Qty) -> Int = q\n"), ["expected 'Int', got 'App.D.Qty'", "'Qty.to_int(value)'"]);
says("number to domain", inD("pub fn f(_ n: Int) -> Qty = n\n"), ["'Qty.from_int(value)'"]);
says("decimal domain", inD("pub fn f(_ p: Price) -> Decimal53(2) = p\n"), ["'Price.to_decimal(value)'"]);
says("domain to domain", inD("pub fn f(_ q: Qty) -> Big = q\n"), ["'Big.from_int(Qty.to_int(value))'"]);
says("no conversion", inD("pub fn f(_ q: Qty) -> Text = q\n"), ["expected 'Text'"], ["Convert"]);
says("operator", inD("pub fn f(_ q: Qty, n: Int) -> Int = n + q\n"), ["got 'Int' and 'App.D.Qty'", "'Qty.to_int(value)'"]);
says("comparison", inD("pub fn f(_ q: Qty, n: Int) -> Bool = q > n\n"), ["'App.D.Qty' with 'Int'", "'Qty.to_int(value)'"]);
says("other module", { "App/D.tt": DOMAINS, "App/M.tt": "module App.M\nrealm shared\nimport App.D\npub fn f(_ q: D.Qty) -> Int = q\n" }, ["'App.D.Qty.to_int(value)'"]);
check(taut(["check"], project({ "App/D.tt": DOMAINS, "App/M.tt": "module App.M\nrealm shared\nimport App.D\npub fn f(_ q: App.D.Qty) -> Int = App.D.Qty.to_int(q)\npub fn g(_ q: App.D.Qty) -> App.D.Big = App.D.Big.from_int(App.D.Qty.to_int(q))\n" })).ok, "the conversions that messages name exist");

const M = "module App.M\nrealm shared\n";
says("reserved word in a pattern", { "App/M.tt": M + "pub type R = | Fail(Int)\npub fn f(_ r: R) -> Int = match r { Fail(error) => 1 }\n" }, ["Expected pattern, but 'error' is a reserved word"]);
says("reserved word as a name", { "App/M.tt": M + "pub fn f(error: Int) -> Int = 1\n" }, ["'error' is a reserved word"]);
says("what is there instead", { "App/M.tt": M + "pub fn f(a: Int -> Int = 1\n" }, ["found '->'"]);
says("end of the file", { "App/M.tt": M + "pub fn f(a: Int" }, ["found the end of the file"]);
says("a broken module is not missing", { "App/A.tt": "module App.A\nrealm shared\npub fn f( -> Int = 1\n", "App/M.tt": M + "import App.A\nimport App.Gone\npub fn g() -> Int = App.A.f()\n" }, ["src/App/A.tt:3", "'App.Gone' not found"], ["'App.A' not found"]);
says("name for an unused value", { "App/M.tt": M + "pub type In = | A | B\npub type R = | Good | Because(In)\npub fn f(_ r: R) -> Int = match r { Good => 1, Because(_) => 2 }\n" }, ["'Variant(_problem)'"]);
check(taut(["check"], project({ "App/M.tt": M + "pub type In = | A | B\npub type R = | Good | Because(In)\npub fn f(_ r: R) -> Int = match r { Good => 1, Because(_problem) => 2 }\n" })).ok, "a named unused value is accepted");
// Messages name what to write.
const KIND = "pub type Kind = | Kept | Sent(Int, Text) | Lost { at: Int }\n";
says("a catch-all arm", { "App/M.tt": M + KIND + "pub fn f(k: Kind) -> Int = match k { Kind.Kept => 1, _ => 2 }\n" }, ["Write out what is left: Kind.Sent(_1, _2), Kind.Lost { at: _at }"], ["Kind.Kept", "catch"]);
says("a variant without its type", { "App/K.tt": "module App.K\nrealm shared\n" + KIND, "App/M.tt": M + "import App.K\npub fn f() -> App.K.Kind = { let k = Lost\n  k }\n" }, ["Unknown identifier 'Lost'. Did you mean 'App.K.Kind.Lost'?"]);
says("a type of another module", { "App/K.tt": "module App.K\nrealm shared\n" + KIND, "App/M.tt": M + "pub fn f(k: App.L.Kind) -> Int = 1\n" }, ["Unknown type 'App.L.Kind'. Did you mean 'App.K.Kind'? (add 'import App.K')"]);
says("a name that is taken", { "App/M.tt": M + "fn total(x: Int) -> Int = x\npub fn f(x: Int) -> Int = {\n  let total = total(x: x)\n  total\n}\n" }, ["Variable 'total' shadows", "for example 'the_total'"]);
says("the order of arguments", { "App/M.tt": M + "pub fn f(a: Int, _ b: Text, c: Int) -> Int = a\npub fn g() -> Int = f(c: 1, \"b\", a: 2)\n" }, ["'f(a:, _, c:)'"]);
says("a pattern of another type", { "App/M.tt": M + KIND + "pub fn f(k: Kind) -> Int = match k { Some(x) => x }\n" }, ["Unknown constructor 'Some'. The value is of type 'App.M.Kind'"]);
// An error may hold any generic type, but still no function or builder.
check(taut(["check"], project({ "App/M.tt": M + "import Core.Map\nimport Core.Option\npub struct Two(a) { one: Option(a), rest: Array(Two(a)) }\npub error Bad = | Why { at: Option(Int), two: Two(Text) } | Map(Core.Map.Map(Text, Option(Int)))\npub fn f(x: Int) -> Int fails Bad = if x == 0 { fail Bad.Why { at: Some(x), two: Two { one: None, rest: [] } } } else { x }\n" })).ok, "a generic type in an error");
says("a variant with a value, as a function", { "App/M.tt": M + "import Core.Array\n" + KIND + "pub type Box = | Box(Int)\npub fn f(xs: Array(Int)) -> Array(Box) = Array.map(xs, Box.Box)\n" }, ["'fn(x) => Box.Box(x)' where a function is expected"]);
says("names that differ between alternatives", { "App/M.tt": M + "pub type S = | A(Int) | B(Int, Int)\npub fn f(s: S) -> Int = match s { S.A(n) | S.B(n, m) => n }\n" }, ["'_name'"]);
check(taut(["check"], project({ "App/M.tt": M + "pub type S = | A(Int) | B(Int, Int)\npub fn f(s: S) -> Int = match s { S.A(n) | S.B(n, _m) => n }\n" })).ok, "an unused name in one alternative");
check(taut(["check"], project({ "App/M.tt": M + "import Core.Array\nimport Core.Text\npub fn f(xs: Array(Text)) -> (Int, Text) = Array.fold(xs, init: (0, \"\"), step: fn(acc, x) => (acc.0 + 1, acc.1 ++ x))\n" })).ok, "a literal in the start value of a fold");
says("which call raises an uncaught error", { "App/M.tt": TRY + "pub fn t() -> Int = try {\n  let a = wrap(body: fn() => 1)?\n  a + inner()?\n} catch { Outer.Worse => 1 }\n" }, ["'Bad' of App.M.Inner, raised on line 17"]);

const SUMMARY = M + "fn f(_ n: Int) -> Int = n\nsummary rule \"first\" for f { result == n }\n";
says("second summary", { "App/M.tt": SUMMARY + "summary rule \"second\" for f { result >= n }\npub fn g() -> Int = 1\n" }, ["App/M.tt:5:1", "already has the summary 'first'", "'&&'"]);
says("summary of nothing", { "App/M.tt": SUMMARY + "summary rule \"second\" for h { result >= n }\npub fn g() -> Int = 1\n" }, ["App/M.tt:5:1", "'h'"]);

// A stale contract lock names what changed.
const locked = project({ "App/M.tt": M + "pub fn f(_ n: Int) -> Int = n\nrule \"same\" for n: Int { f(n) == n }\nrule \"gone\" for n: Int { f(n) == n }\n" });
check(taut(["lock", "--contracts"], locked).ok, "lock");
writeFiles(locked, { "src/App/M.tt": M + "pub fn f(_ n: Int) -> Int = n\npub fn g() -> Int = 1\nrule \"same\" for n: Int { f(n) >= n }\nrule \"new\" for n: Int { f(n) == n }\n" });
const drift = taut(["verify", "--ci"], locked);
check(!drift.ok && ["App.M.g", "changed rule 'same' in App.M", "new rule 'new' in App.M", "removed rule 'gone' in App.M"].every((w) => drift.out.includes(w)), `drift: ${drift.out}`);

// A function that provides a capability to its callback can be called from another module, and may share an error with it.
const RUNNER = `module App.L
realm server
pub error Broken = | Lost
pub cap Log in realm server { pub fn put(_ x: Int) -> Int }
layer Quiet provides { Log } = provide { Log: { put: fn(x) => x } }
pub fn say() -> Int fails Broken uses { Log } = if Log.put(1) == 1 { 7 } else { fail Broken.Lost }
pub fn lost() -> Int fails Broken uses { Log } = if Log.put(1) == 2 { 7 } else { fail Broken.Lost }
pub fn run(body: fn() -> a fails { Broken, ..x } uses { Log, ..e }) -> a fails { Broken, ..x } uses e = with_scoped_layer(Quiet, fn() => body()?)
pub fn only(body: fn() -> Int uses { Log }) -> Int = with_scoped_layer(Quiet, fn() => body())
`;
const CALLER = `module App.M
realm server
import App.L
fn step() -> Int fails App.L.Broken uses { App.L.Log } = App.L.say()? + 1
fn nested() -> Int fails App.L.Broken = App.L.run(body: fn() => App.L.say()?)?
fn named() -> Int fails App.L.Broken = App.L.run(body: step)?
fn plain() -> Int = App.L.only(body: fn() => App.L.Log.put(3))
fn failing() -> Int = try { App.L.run(body: fn() => App.L.lost()?)? } catch { App.L.Broken.Lost => 5 }
test "callbacks get what the function provides" = match Outcome.attempt(fn() => nested()? + named()?) {
  Ok(n) => n + plain() + failing() == 7 + 8 + 3 + 5,
  Fail(_why) => false,
}
`;
const runner = project({ "App/L.tt": RUNNER, "App/M.tt": CALLER });
for (const runtime of ["bun", "node"]) {
  const r = taut(["test", "--runtime", runtime], runner);
  check(r.ok && r.out.includes("PASS"), `capability for a callback, ${runtime}: ${r.out}`);
}
says("only the provided capability", { "App/L.tt": RUNNER + "pub cap Other in realm server { pub fn get() -> Int }\n", "App/M.tt": "module App.M\nrealm server\nimport App.L\npub fn f() -> Int = App.L.only(body: fn() => App.L.Other.get())\n" }, ["'App.L.Other'"]);

// A call of a name that the module does not have says so once.
const member = taut(["check"], project({ "App/L.tt": "module App.L\nrealm shared\npub fn one() -> Int = 1\n", "App/M.tt": M + "import App.L\npub fn f() -> Int = App.L.two(1)\n" }));
check(!member.ok && member.out.trim() === "[UnknownField] src/App/M.tt:4:21: Module 'App.L' exports no function/member 'two'. It has one", `unknown member: ${member.out}`);

// A view that is a list row with a button fits a list, as the row itself does. What an ancestor forbids stays forbidden.
const row = (kinds: string, body: string, around: string) => ({ "App/M.tt": `${M}pub type Msg = | Go
view part() -> View(Msg) content { ${kinds} } = {
  ${body}
}
pub view page() -> View(Msg) content { Flow, Phrasing, Interactive, Form, Label } = {
  ${around.replace("PART", "part()")}
}
` });
const BUTTON = 'button(kind: Button, on_click: Msg.Go) { "x" }';
const fits = taut(["check"], project(row("ListItem, Interactive", `li() { ${BUTTON} }`, "ul() { PART }")));
check(fits.ok, `list row: ${fits.out}`);
says("no button outside an li", row("Phrasing, Interactive", BUTTON, "ul() { PART }"), ["ViewContentModelViolation"]);
says("no button in a button", row("Phrasing, Interactive", `span() { ${BUTTON} }`, 'button(kind: Button, on_click: Msg.Go) { PART }'), ["ViewContentModelViolation"]);
says("no form in a form", row("Flow, Form", 'div() { form(on_submit: Msg.Go) { "x" } }', "form(on_submit: Msg.Go) { PART }"), ["ViewContentModelViolation"]);

// `?` inside a larger expression: `verify` follows the value and the early exit.
const EXITS = `module App.M
realm shared
import Core.Array
import Core.Int
import Core.Option
pub error E = | A
pub error F = | A | B(Int)
pub struct S { n: Int, xs: Array(Int) }
pub type T = | Pair(Int, Int)
fn a(_ x: Int) -> Int fails E = if x > 0 && x < 100 { x } else { fail E.A }
summary rule "a returns its argument" for a {
  match outcome { Ok(v) => v == x && x > 0 && x < 100, Fail(_e) => x <= 0 || x >= 100 }
}
fn s(_ x: Int) -> S fails E = if x > 0 && x < 100 { S { n: 1, xs: [x] } } else { fail E.A }
fn id(_ x: Int) -> Int requires x > 0 && x < 1000 = x
fn never(_ x: Int) -> Int requires x == 999 = x
fn two(_ x: Int) -> Int fails { E, F } = if x == 1 { fail E.A } else { if x == 2 { fail F.A } else { a(x)? } }
`;
const PROVED = `pub fn array(_ x: Int) -> Array(Int) fails E = [a(x)?, 2]
pub fn index(_ x: Int) -> Int fails E = [a(x)?, 2][0]
pub fn record(_ x: Int) -> { n: Int, m: Int } fails E = { n: a(x)?, m: a(2)? }
pub fn made(_ x: Int) -> S fails E = S { n: a(x)?, xs: [] }
pub fn spread(_ x: Int) -> S fails E = S { ..s(x)?, n: 2 }
pub fn field(_ x: Int) -> Int fails E = Array.len(s(x)?.xs)
pub fn tuple(_ x: Int) -> (Int, Array(Int)) fails E = ((a(x)?, 1).0, [a(x)?])
pub fn variant(_ x: Int) -> T fails E = T.Pair(a(x)?, 1)
pub fn library(_ x: Int) -> Int fails E = Option.with_default(Some(a(x)?), default: 0)
pub fn argument(_ x: Int) -> Int fails E = id(a(x)?)
pub fn piped(_ x: Int) -> Int fails E = a(x)? |> id
pub fn step(_ x: Int) -> Int fails E = x |> a? |> id
pub fn fold(_ xs: Array(Int)) -> Int fails E = Array.fold(xs, init: a(1)?, step: fn(acc, v) => if v > 0 && acc < 1000 { acc + 1 } else { acc })
pub fn payload(_ x: Int) -> Int fails { E, F } = if x > 3 { fail F.B(a(x)?) } else { 1 }
pub fn some_errors(_ x: Int) -> Int fails { E, F } = {
  let y = a(x)?
  if y == x { 1 } else { never(7) }
}
pub fn one_name(_ x: Int) -> Int = try { two(x)? } catch { E.A => 1, F.A => 2, F.B(n) => n }
pub fn filtered(_ xs: Array(Int)) -> Array(Int) fails E = Array.filter_map(xs, fn(v) => if a(v)? > 1 { Some(v) } else { None })?
pub fn twice(_ xs: Array(Int)) -> Array(Int) fails E = {
  let ys = Array.try_map(xs, fn(v) => a(v)?)?
  Array.try_map(ys, a)?
}
`;
const exits = taut(["verify"], project({ "App/M.tt": EXITS + PROVED }));
check(exits.ok, `exits in expressions: ${exits.out}`);

// Nothing behind or beside an early exit is taken for granted.
const DEFECTS = `pub fn before(_ x: Int) -> Array(Int) fails E = [never(x), a(x)?]
pub fn after(_ x: Int) -> Array(Int) fails E = [a(x)?, never(x)]
pub fn in_struct(_ x: Int) -> S fails E = S { n: never(x), xs: [a(x)?] }
pub fn in_handler(_ xs: Array(Int)) -> Int = {
  let _v = try { Array.len([a(1)?, Array.fold(xs, init: 0, step: fn(_acc, _x) => 0), a(-1)?]) } catch { E.A => never(6) }
  1
}
pub fn first_name(_ x: Int) -> Int = try { two(x)? } catch { E.A => never(6), F.A => 1, F.B(_n) => 3 }
pub fn second_name(_ x: Int) -> Int = try { two(x)? } catch { E.A => 1, F.A => never(6), F.B(_n) => 3 }
pub fn mapped(_ xs: Array(Int)) -> Array(Int) = try { Array.try_map(xs, fn(v) => a(v)?)? } catch { E.A => [never(6)] }
pub fn mapped_pipe(_ xs: Array(Int)) -> Array(Int) = try { xs |> Array.try_map(fn(v) => a(v)?)? } catch { E.A => [never(6)] }
pub fn mapped_name(_ xs: Array(Int)) -> Array(Int) = try { Array.try_map(xs, a)? } catch { E.A => [never(6)] }
pub fn in_callback(_ xs: Array(Int)) -> Array(Int) fails E = Array.try_map(xs, fn(v) => never(a(v)?))?
`;
const defects = taut(["verify"], project({ "App/M.tt": EXITS + DEFECTS }));
const refused = defects.out.match(/^Not accepted: .*$/m)?.[0] ?? "";
for (const [, name] of DEFECTS.matchAll(/^pub fn (\w+)/gm)) check(!defects.ok && refused.includes(`App.M.${name} (Refuted)`), `defect in ${name}: ${defects.out}`);

// An undecided check names itself and its line.
const undecided = taut(["verify"], project({ "App/M.tt": EXITS + "fn opaque_exit(_ x: Int) -> Int fails E = a(x)?\npub fn use_it(_ x: Int) -> Int fails E = id(opaque_exit(x)?)\n" }));
check(!undecided.ok && undecided.out.includes("Not established at line 19: precondition of id"), `undecided: ${undecided.out}`);

// `Json.parse` gives `None` for text that does not fit, in every engine.
const PARSE = `module App.J
realm shared
pub struct P { n: Int, tags: Array(Text) }
pub fn words(_ text: Text, on: Bool, xs: Array(Int)) -> Text = if on && Array.len(xs) == 2 { text ++ "!" } else { "off" }
pub fn size(_ text: Text) -> Int = match Json.parse(P.schema, text) { Some(p) => p.n + Array.len(p.tags), None => -1 }
test "parse" = size("{\\"n\\":2,\\"tags\\":[\\"a\\"]}") == 3 && size("{") == -1 && size("{\\"n\\":\\"2\\",\\"tags\\":[]}") == -1
`;
const parsed = project({ "App/J.tt": PARSE.replace("realm shared\n", "realm shared\nimport Core.Array\n") });
check(taut(["verify"], parsed).ok, "Json.parse verifies");
for (const runtime of ["bun", "node"]) {
  const r = taut(["test", "--runtime", runtime], parsed);
  check(r.ok && r.out.includes("PASS"), `Json.parse, ${runtime}: ${r.out}`);
}

// `run` takes plain JSON for the plain types.
const call = (args: string) => run(bin, ["run", parsed, "--fn", "App.J.words", "--args", args]).stdout;
check(call('["a", true, [1, -2]]').includes('"v":"a!"'), `run with plain arguments: ${call('["a", true, [1, -2]]')}`);
check(call('[{"k":"Text","v":"a"}, false, []]').includes('"v":"off"'), "run with a tagged argument");
check(call('[{"n":4}, true, []]').includes("Argument 'text' must be Text"), `run with an object: ${call('[{"n":4}, true, []]')}`);
const typed = project({ "App/K.tt": `module App.K
realm shared
import Core.Array
import Core.Option
pub domain Pct = Int in 0..=100
pub struct S { k: Int, price: Decimal53(2), on: Array(Bool) }
pub fn size(xs: Array(Int)) -> Int = Array.len(xs)
pub fn same(s: S) -> S = s
pub fn half(p: Pct) -> Int = Pct.to_int(p) / 2
pub fn or_zero(o: Option(Int)) -> Int = match o { Some(n) => n, None => 0 }
` });
const ran = (fn: string, args: string) => run(bin, ["run", typed, "--fn", `App.K.${fn}`, "--args", args]).stdout;
for (const [fn, args, want] of [
  ["size", "[[1,2]]", '"v":"2"'], ["size", '[["x"]]', "Argument 'xs' must be Array(Int): invalid number"], ["size", "[[1],]", "Invalid JSON"],
  ["same", '[{"k":1,"price":"1.50","on":[true]}]', '"c":"150"'], ["same", '[{"k":1,"price":"1.50"}]', "missing field 'on'"], ["same", '[{"k":1,"price":1.5,"on":[]}]', "Argument 's' must be"],
  ["half", "[50]", '"v":"25"'], ["half", "[101]", "DomainBoundViolation"],
  ["or_zero", "[3]", "Write a variant as"], ["or_zero", '[{"k":"Variant","owner":"Core.Option.Option","tag":"Some","payload":[3]}]', '"v":"3"'],
] as const) check(ran(fn, args).includes(want), `run ${fn} ${args}: ${ran(fn, args)}`);

// `fmt` on a directory needs `--check` or `--write`.
const unformatted = run(bin, ["fmt", parsed]);
check(unformatted.status !== 0 && /--check|--write/.test(unformatted.stderr), `fmt: ${unformatted.stderr}`);

// A function that calls itself last keeps every argument at its own parameter, named or not.
const LOOPS = `module App.T
realm shared
import Core.Array
fn upto(n: Int, _ done: Array(Int)) -> Array(Int)
  requires 0 <= Array.len(done) && Array.len(done) <= n && n <= 100
  decreases n - Array.len(done)
= if Array.len(done) == n { done } else { upto(n: n, Array.push(done, value: Array.len(done))) }
fn mixed(_ left: Int, tag: Int, _ seen: Array(Int), by: Int) -> Array(Int)
  requires 0 <= left && left <= 100
  decreases left
= if left == 0 { [tag, Array.len(seen), by] } else { mixed(left - 1, tag: tag, Array.push(seen, value: left), by: by + 1) }
fn piped(_ left: Int, tag: Int, _ seen: Array(Int)) -> Array(Int)
  requires 0 <= left && left <= 100
  decreases left
= if left == 0 { [tag, Array.len(seen)] } else { left - 1 |> piped(tag: tag, Array.push(seen, value: left)) }
test "upto counts" = upto(n: 3, []) == [0, 1, 2]
test "mixed counts" = mixed(3, tag: 7, [], by: 5) == [7, 3, 8]
test "piped counts" = piped(3, tag: 7, []) == [7, 3]
rule "samples" for n: Int when 0 <= n && n <= 3 { mixed(n, tag: 7, [], by: 5) == [7, n, 5 + n] && Array.len(upto(n: n, [])) == n }
`;
const loops = project({ "App/T.tt": LOOPS });
for (const runtime of ["bun", "node"]) {
  const r = run(bin, ["test", "--runtime", runtime, loops], { timeout: 20_000 });
  check(r.status === 0 && r.stdout.includes("PASS"), `arguments of a self call, ${runtime}: ${r.stdout}${r.stderr}`);
}
const sampled = taut(["verify"], loops);
check(!sampled.out.includes("Refuted"), `arguments of a self call, sampled: ${sampled.out}`);

// What a rule claims about lists is decided by their elements: true claims are proved, false ones are refused.
const LISTS = `module App.R
realm shared
import Core.Array
import Core.Option
pub type C = | A | B(Int) | L(Array(Int))
pub struct S { items: Array(Int), n: Int, tag: Option(Int) }
pub type Msg = | Set(Int) | Clear | Busy(Int)
pub fn risky(n: Int) -> Int = 100 / n
pub fn step(s: S, msg: Msg) -> (S, Array(C)) = match msg {
  Msg.Set(n) => (S { ..s, n: n }, []),
  Msg.Clear => (S { ..s, items: [], tag: None }, [C.B(s.n), C.A]),
  Msg.Busy(n) => (S { ..s, n: risky(n: n) }, [C.B(n)]),
}
fn first(a: Int, b: Int) -> Array(Int) = Array.take([a, b], 1)
rule "yes ints" for n: Int { [n, 1] == [n, 1] }
rule "yes take" for a: Int { first(a: a, b: 2) == [a] }
rule "yes take element" for a: Int, b: Int { Array.get(first(a: a, b: b), 0) == a }
rule "yes nested" for n: Int { C.L([n]) == C.L([n]) && [[n], []] != [[n]] && [[n], []] == [[n], []] }
rule "yes order" for n: Int when n != 2 { [n, 2] != [2, n] }
rule "yes set" for s: S, n: Int { step(s: s, msg: Msg.Set(n)) == (S { ..s, n: n }, []) }
rule "yes clear" for s: S { step(s: s, msg: Msg.Clear).1 == [C.B(s.n), C.A] && step(s: s, msg: Msg.Clear).0.items == [] }
rule "yes conditional" for a: Int, c: Bool { (if c { [a] } else { [a, a] }) != [] }
rule "no take" for a: Int { first(a: a, b: 2) != first(a: a, b: 3) }
rule "no slice" for a: Int { Array.slice([a, 2], start: 0, end: 1) != Array.slice([a, 3], start: 0, end: 1) }
rule "no struct" for a: Int { S { items: first(a: a, b: 2), n: 1, tag: None } != S { items: first(a: a, b: 3), n: 1, tag: None } }
rule "no nested" for a: Int { [first(a: a, b: 2)] != [first(a: a, b: 3)] }
rule "no clear" for s: S { step(s: s, msg: Msg.Clear).1 == [C.B(s.n)] }
rule "no set" for s: S { step(s: s, msg: Msg.Set(1)).1 == [C.A] }
rule "no busy" for s: S, n: Int { Array.len(step(s: s, msg: Msg.Busy(n)).1) == 1 }
`;
const lists = taut(["verify"], project({ "App/R.tt": LISTS }));
for (const [, name] of LISTS.matchAll(/^rule "([^"]+)"/gm)) {
  const verdict = lists.out.match(new RegExp(`^ *(\\w+) App\\.R:\\d+ rule: ${name} \\(`, "m"))?.[1];
  check(name.startsWith("yes") ? verdict === "Proved" : verdict === "Refuted", `rule ${name}: ${verdict}: ${lists.out}`);
}

// A helper that returns an `Outcome` of its own types can be used in a summary rule.
const OUTCOME = `module App.O
realm shared
pub struct A { x: Int }
pub struct P { a: Text }
pub fn check(x: Int) -> Outcome(A, P) = if x > 0 { Ok(A { x: x }) } else { Fail(P { a: "no" }) }
pub fn send(x: Int, p: P) -> (P, Int) = match check(x: x) { Ok(_a) => (p, 1), Fail(q) => (q, 0) }
summary rule "ok" for send { match check(x: x) { Ok(_a) => result.1 == 1, Fail(_p) => true } }
`;
const outcome = taut(["verify"], project({ "App/O.tt": OUTCOME }));
check(outcome.ok && /Proved App\.O:7 rule: ok/.test(outcome.out), `outcome of a helper: ${outcome.out}`);

// A defect in a function passed to another one is found as in a direct call, and a library call has no invented result.
const CALLBACKS = `module App.H
realm shared
import Core.Array
import Core.Text
import Core.Int
import Core.Option
fn twice(n: Int, f: fn(Int) -> Int) -> Int = f(f(n))
pub fn bad_lambda(n: Int) -> Int = twice(n: 3, f: fn(x) => 100 / (x - n))
pub fn bad_from(n: Int) -> Text = Array.get(["a"], twice(n: n, f: fn(_x) => 5))
fn needs(_ n: Int) -> Int requires n > 5 = n
pub fn breaks(n: Int) -> Int = twice(n: n, f: fn(x) => needs(x))
pub fn good(n: Int) -> Int = twice(n: n, f: fn(_x) => 5)
rule "no positive" for a: Text { match Int.parse(a) { Some(n) => n >= 0, None => true } }
rule "no contains" for a: Text { !Text.contains(a, "x") }
rule "no lower" for a: Text { Text.to_lower_ascii(a) == a }
rule "no same" for a: Text, b: Text { Int.parse(a) == Int.parse(b) }
`;
const callbacks = taut(["verify"], project({ "App/H.tt": CALLBACKS }));
const unaccepted = callbacks.out.match(/^Not accepted: .*$/m)?.[0] ?? "";
for (const name of ["App.H.breaks (Refuted)", "no positive", "no contains", "no lower", "no same"]) check(!callbacks.ok && unaccepted.includes(name), `callback defect ${name}: ${callbacks.out}`);
check(/App\.H\.bad_lambda\n +IntOverflow \[/.test(callbacks.out) && /App\.H\.bad_from\n +ArrayBounds \[/.test(callbacks.out), `callback traps: ${callbacks.out}`);
check(!unaccepted.includes("App.H.good"), `sound callback: ${callbacks.out}`);

// One mistake gives one message, and the message says what to write.
const HINTS = `module App.X
realm server
import Core.Array
import Core.Option
pub error E1 = | A
pub type Shape = | Dot(Int) | Line(Int, Int) | Gap
fn wait(n: Int) -> Int fails E1 uses { Async } = if n == 0 { fail E1.A } else { n }
fn later() -> Bool uses { Async } = match Outcome.attempt(fn() => wait(n: 1).await?) { Ok(_x) => true, Fail(_e) => false }
fn ok(o: Outcome(Int, E1)) -> Bool = Outcome.is_ok(o)
fn names(s: Shape) -> Int = match s { Dot(n) | Line(n, m) => n, Gap => 0 }
fn ghost(s: Shape) -> Int = match missing(s) { Blob(total) => total, _ => 0 }
fn typo(s: Shape) -> Int = match s { Dto(total) => total + 1, Dot(n) => n, Line(n, m) => n + m, Gap => 0 }
`;
const hints = taut(["check"], project({ "App/X.tt": HINTS })).out;
for (const part of ["use 'try { ... } catch { ... }'", "add 'import Core.Outcome'", "must bind the same names", "Unknown identifier 'missing'", "Unknown constructor 'Dto'"]) check(hints.includes(part), `hint ${part}: ${hints}`);
check(!hints.includes("'total'") && !hints.includes("'Blob'"), `follow-on errors: ${hints}`);

// `init .` names the project after its folder.
const shop = join(root, "my-shop");
mkdirSync(shop);
check(run(bin, ["init", "."], { cwd: shop }).status === 0 && readFileSync(join(shop, "taut.toml"), "utf8").includes('name = "my-shop"'), "init names the project after its folder");

// Functions with effects take one line of the report, not two each.
const effects = taut(["verify"], project({ "App/E.tt": "module App.E\nrealm server\npub cap Box in realm server { pub fn get() -> Int }\npub fn one() -> Int uses { Box } = Box.get()\npub fn two() -> Int uses { Box } = Box.get()\n" }));
check(effects.ok && effects.out.includes("Unchecked App.E: functions with effects are left to tests (one, two)"), `functions with effects: ${effects.out}`);

// A list of a field is compared with a list literal, also when the elements are of a domain.
const COMPARED = `module App.Z
realm shared
import Core.Array
pub domain Pct = Int in 0..=100
pub struct Item { id: Text, p: Pct }
pub fn ids(xs: Array(Item)) -> Bool = Array.map(xs, fn(i) => i.id) == ["b"] && 1 / Array.len(xs) > 0
pub fn parts(xs: Array(Item)) -> Bool = Array.map(xs, fn(i) => i.p) == [5] && 1 / Array.len(xs) > 0
rule "no text" for s: Text { Array.map([s], fn(x) => x) == ["a"] }
rule "no part" for p: Pct { Array.map([p], fn(x) => x) != [7] }
`;
const compared = taut(["verify"], project({ "App/Z.tt": COMPARED })).out;
check(/ProvedSafe App\.Z\.ids/.test(compared) && /ProvedSafe App\.Z\.parts/.test(compared) && !compared.includes("SolverError"), `compared lists: ${compared}`);
check(/Refuted App\.Z:\d+ rule: no text/.test(compared) && !/Proved App\.Z:\d+ rule: no part/.test(compared), `false claims about lists: ${compared}`);

// `Url.parse` is checked: a path of the site is safe, and for other text the check at run time stays.
const LINKS = `module App.U
realm shared
import Core.Text
pub fn site(t: Text) -> Url = if Text.starts_with(t, "/") { Url.parse(t) } else { Url.parse_literal("/") }
pub fn any(t: Text) -> Url = Url.parse(t)
test "script" = { let _ = Url.parse("java\\nScript:alert(1)")
true }
test "page" = { let _ = Url.parse("data:text/html,x")
true }
test "fine" = { let _ = (Url.parse("/a"), Url.parse("https://x.y/javascript:"), Url.parse("DATA:image/png;base64,AA"), Url.parse("\\u{e9}javascript:"))
true }
`;
const urls = project({ "App/U.tt": LINKS });
const safety = taut(["verify"], urls);
check(safety.ok && safety.out.includes("ProvedSafe App.U.site") && safety.out.includes("RuntimeGuarded App.U.any"), `links: ${safety.out}`);
const opened = taut(["test"], urls).out;
check(/FAIL App\.U\.script[^\n]*\n\s*UnsafeUrl/.test(opened) && /FAIL App\.U\.page/.test(opened) && /PASS App\.U\.fine/.test(opened), `unsafe links: ${opened}`);

// The built-in kinds may be written with their type, and a fold that starts with "" collects any text.
const KINDS = `module App.K
realm shared
import Core.Array
fn alt_of(t: Text) -> ImgAlt = if t == "" { ImgAlt.Decorative } else { ImgAlt.Description(t) }
view pic(src: Url, alt: ImgAlt) -> View(Never) content { Flow, Phrasing, Embedded } = { img(src: src, alt: alt) }
pub view pics(src: Url, t: Text) -> View(Never) content { Flow, Phrasing, Embedded, Interactive } = {
  pic(src: src, alt: ImgAlt.Decorative)
  pic(src: src, alt: alt_of(t: t))
  button(kind: ButtonKind.Button) { text(t) }
}
pub fn last(xs: Array(Text)) -> Bool = {
  let found = Array.fold(xs, init: "", step: fn(a, x) => if x == "" { a } else { x })
  found == "b"
}
`;
const kinds = taut(["check"], project({ "App/K.tt": KINDS }));
check(kinds.ok, `built-in kinds: ${kinds.out}`);

// Several messages that led to a wrong repair.
says("return", { "App/M.tt": M + "pub fn f(n: Int) -> Int = {\n  if n > 3 { return 5 }\n  n\n}\n" }, ["Taut has no `return`"]);
says("a local with the name of a function", { "App/M.tt": M + "pub struct P { name: Text }\nfn photo(n: Text) -> P = P { name: n }\npub fn g(n: Text) -> Text = {\n  let photo = P { name: n }\n  photo.name\n}\n" }, ["'photo' shadows top-level declaration"], ["UnknownField"]);
says("a needless '?'", { "App/M.tt": M + "pub fn f(n: Int) -> Int = n?\n" }, ["Remove the '?'"]);

// A folder with a .gitignore is not a project yet, and the file stays as it is.
const cloned = join(root, "cloned");
writeFiles(cloned, { ".gitignore": "mine\n" });
check(run(bin, ["init", "."], { cwd: cloned }).status === 0 && readFileSync(join(cloned, ".gitignore"), "utf8") === "mine\n", "init keeps a .gitignore");

// One `tautc lock` writes what `verify --ci` needs, also for a project with a dependency.
const shared = project({ "L.tt": "module L\nrealm shared\npub fn one() -> Int = 1\n" });
const user = project({ "App/M.tt": M + "import L\npub fn two() -> Int = L.one() + 1\n" });
writeFiles(shared, { "taut.toml": '[package]\nname = "low"\nversion = "0.1.0"\n' });
writeFiles(user, { "taut.toml": `[package]\nname = "user"\nversion = "0.1.0"\n\n[dependencies]\nlow = { path = ${JSON.stringify(shared)} }\n` });
const both = taut(["lock"], user);
check(both.ok && both.out.includes("taut.lock") && both.out.includes("taut.contracts.lock") && taut(["verify", "--ci"], user).ok, `lock with a dependency: ${both.out}${taut(["verify", "--ci"], user).out}`);

// A query in a transaction may fail: its error comes out, and the writes before it are undone.
const TRANSACTION = `module App.T
realm server
import Core.Outcome
import Std.Sql
fn add(n: Int) -> Unit fails Std.Sql.SqlError uses { Std.Sql.Db, Write } = {
  let _ = Std.Sql.execute(q: Std.Sql.write(sql: "INSERT INTO t (x) VALUES (?)", params: [Std.Sql.SqlParam.Int(n)]))?
}
fn both(second: Int) -> Bool uses { Std.Sql.Db, Write }
= Outcome.is_ok(Outcome.attempt(fn() => Std.Sql.transaction(body: fn(_tx) => {
  add(n: 1)?
  add(n: second)?
})?))
fn counted() -> (Bool, Int, Bool, Int) fails Std.Sql.SqlError uses { Write } = Std.Sql.memory(body: fn() => {
  Std.Sql.migrate(migrations: [Std.Sql.Migration { version: 1, name: "t", sql: "CREATE TABLE t (x INTEGER UNIQUE)" }])?
  let bad = both(second: 1)
  let none = Std.Sql.one(q: Std.Sql.read(sql: "SELECT COUNT(*) FROM t", params: []), row: Int.schema)?
  let good = both(second: 2)
  (bad, none, good, Std.Sql.one(q: Std.Sql.read(sql: "SELECT COUNT(*) FROM t", params: []), row: Int.schema)?)
})?
test "both or none" uses { Write } = match Outcome.attempt(fn() => counted()?) { Ok(seen) => seen == (false, 0, true, 2), Fail(_e) => false }
`;
const transaction = taut(["test"], project({ "App/T.tt": TRANSACTION }));
check(transaction.ok && transaction.out.includes("PASS App.T.both or none"), `a failed transaction: ${transaction.out}`);

// Values that a function only passes on need no proof, and a sum is checked where it is computed.
const PASSED = `module App.P
realm shared
import Core.Array
pub domain Pct = Int in 0..=100
pub struct Item { id: Int, p: Pct }
pub struct Box { revision: Int, items: Array(Item) }
pub type Place = | Home | Open(Box) | Lost(Text)
pub struct S { place: Place, n: Int, q: Pct }
fn bump(s: S) -> S = S { ..s, n: s.n + 1 }
fn cut(n: Int) -> Pct = Pct.from_int(n)
pub fn through(s: S, t: Bool) -> S = if t { S { ..s, place: Place.Lost("x") } } else {
  match s.place {
    Place.Open(b) => S { ..s, place: Place.Open(Box { ..b, items: Array.filter(b.items, fn(i) => i.id == 3) }) },
    Place.Home => s,
    Place.Lost(_x) => S { ..s, n: 7 },
  }
}
pub fn caller(s: S) -> S = if s.n > 3 { bump(s: s) } else { s }
pub fn bad_field(s: S) -> S = S { ..s, q: Pct.from_int(s.n) }
pub fn bad_item(s: S, b: Box) -> Box = Box { ..b, items: Array.push(b.items, value: Item { id: 1, p: Pct.from_int(s.n) }) }
pub fn bad_call(n: Int) -> (Pct, Int) = (cut(n: n), 1)
rule "sum" for s: S { caller(s: s).n >= s.n }
`;
const passed = taut(["verify"], project({ "App/P.tt": PASSED })).out;
check(passed.includes("ProvedSafe App.P.through") && passed.includes("RuntimeGuarded App.P.bump") && passed.includes("ProvedModulo App.P.caller"), `passed values: ${passed}`);
for (const name of ["App.P.bad_field", "App.P.bad_item", "App.P.cut", "App.P.bad_call", "rule App.P: sum"]) check((passed.match(/^Not accepted: .*$/m)?.[0] ?? "").includes(name), `unsafe ${name}: ${passed}`);

// Decimals in proofs, `RoundingMode.Floor`, and a struct with its module in a pattern.
const DECIMALS = `module App.Q
realm shared
import Core.Decimal
pub domain Amount = Decimal53(2) in 0.01d..=10_000.00d
pub struct Out { n: Int }
pub type W = | One(Out) | Two
pub fn third(n: Decimal53(2)) -> Decimal53(2) = Decimal.div(n, divisor: 3.00d, to: 2, round: RoundingMode.Floor)
pub fn open(w: W) -> Int = match w { App.Q.W.One(App.Q.Out { n, .. }) => n, App.Q.W.Two => 0 }
rule "abs" for a: Amount { Decimal.abs(Amount.to_decimal(a)) == Amount.to_decimal(a) }
rule "min" for a: Amount { Decimal.min(Amount.to_decimal(a), 0.01d) == 0.01d }
rule "max" for a: Amount { Decimal.max(Amount.to_decimal(a), 0.01d) == Amount.to_decimal(a) }
pub fn cents(a: Amount) -> Int = Decimal.to_units(Amount.to_decimal(a))
pub fn big(a: DecimalBig(2)) -> BigInt = Decimal.to_units(a)
summary rule "cents" for cents { result >= 1 && result <= 1_000_000 && Decimal.mul_int(0.01d, result) == Amount.to_decimal(a) }
rule "no abs" for a: Decimal53(2) { Decimal.abs(a) == a }
rule "no max" for a: Decimal53(2) { Decimal.max(a, 0.01d) == 0.01d }
test "values" = third(n: 10.00d) == 3.33d && Decimal.to_units(-12.34d) == -1234 && cents(a: 0.05d) == 5 && open(w: W.One(Out { n: 4 })) == 4
`;
const decimals = project({ "App/Q.tt": DECIMALS });
const proofs = taut(["verify"], decimals).out;
check(["abs", "min", "max", "cents"].every((r) => new RegExp(` Proved App\\.Q:\\d+ rule: ${r} `).test(proofs)) && /Refuted App\.Q:\d+ rule: no abs/.test(proofs) && /Refuted App\.Q:\d+ rule: no max/.test(proofs), `decimal proofs: ${proofs}`);
check(taut(["test"], decimals).out.includes("PASS App.Q.values"), "decimal values");
// Lists that were joined or cut, and one step of a recursive function.
const STEPS = `module App.S
realm shared
import Core.Array
pub struct Task { id: Int }
pub struct Scope { task: Task }
pub fn task(s: Scope) -> Task = s.task
fn total(xs: Array(Int), n: Int) -> Int
  requires n >= 0 && n <= Array.len(xs)
  decreases n
= if n == 0 { 0 } else { total(xs: xs, n: n - 1) + 1 }
summary rule "bounds" for total { result >= 0 && result <= n }
fn loops(n: Int) -> Int = if n == 0 { 0 } else { loops(n: n) + 1 }
rule "base" for xs: Array(Int) { total(xs: xs, n: 0) == 0 }
rule "step" for xs: Array(Int), n: Int when n > 0 && n <= Array.len(xs) { total(xs: xs, n: n) == total(xs: xs, n: n - 1) + 1 }
rule "join" for w: Array(Int), a: Int when Array.len(w) < 1000 { Array.concat(w, ys: [a, 2]) == Array.push(Array.push(w, value: a), value: 2) }
rule "join nothing" for w: Array(Int) { Array.concat(w, ys: []) == w }
rule "join again" for w: Array(Int), v: Array(Int) when Array.len(w) + Array.len(v) < 1000 { Array.concat(w, ys: v) == Array.concat(w, ys: v) }
rule "cut" for w: Array(Int), c: Int when Array.len(w) < 1000 { Array.take(Array.push(w, value: c), Array.len(w)) == w }
rule "no step" for xs: Array(Int), n: Int when n > 0 && n <= Array.len(xs) { total(xs: xs, n: n) == total(xs: xs, n: n - 1) }
rule "no swap" for w: Array(Int), v: Array(Int) when Array.len(w) + Array.len(v) < 1000 { Array.concat(w, ys: v) == Array.concat(v, ys: w) }
rule "no cut" for w: Array(Int), c: Int, n: Int when Array.len(w) < 1000 { Array.take(Array.push(w, value: c), n) == Array.take(w, n) }
rule "no end" for n: Int when n == 1 { loops(n: n) == 0 - 5 }
rule "two steps" for xs: Array(Int) when Array.len(xs) > 2 { total(xs: xs, n: 2) == 2 }
`;
const steps = taut(["verify"], project({ "App/S.tt": STEPS })).out;
for (const r of ["base", "step", "join", "join nothing", "join again", "cut"]) check(new RegExp(` Proved App\\.S:\\d+ rule: ${r} `).test(steps), `proof of ${r}: ${steps}`);
for (const r of ["no step", "no swap", "no cut", "no end"]) check((steps.match(/^Not accepted: .*$/m)?.[0] ?? "").includes(`rule App.S: ${r}`), `false claim ${r}: ${steps}`);
check(/rule: two steps [^]*?The solver knows only some facts about the results of total/.test(steps), `the calls behind an undecided rule: ${steps}`);
// Equal error sets in another order, generic functions that can fail, and one generic function at two types.
const GENERIC = `module App.G
realm shared
import Core.Array
import Core.Int
import Core.Option
import Core.Text
pub domain Pct = Int in 0..=100
pub error Bad = | No
pub error Worse = | Yes
pub fn need(x: Option(a)) -> a fails { Bad } = match x { Some(v) => v, None => fail Bad.No }
pub fn two(x: Option(b), n: Int) -> b fails { Worse, Bad } = if n > 3 { fail Worse.Yes } else { need(x: x)? }
pub fn one(x: Option(Pct)) -> Pct fails { Bad, Worse } = two(x: x, n: 2)?
pub fn plain(x: Option(Int)) -> Int fails { Bad } = need(x: x)?
pub struct Row { q: Pct }
pub struct Page { lines: Array(Row) }
fn page_of(rows: Array(Row)) -> Page = Page { lines: Array.map(rows, fn(r) => Row { q: r.q }) }
pub fn page(x: Option(Array(Row)), k: Option(Int)) -> Option(Page) fails { Bad } = match need(x: Some(k))? { None => None, Some(_n) => { let rows = need(x: x)?
  Some(page_of(rows: rows)) } }
pub fn mapped(x: Option(Array(Row))) -> Array(Row) fails { Bad } = need(x: x)? |> Array.map(fn(r) => Row { q: r.q })
pub fn kept(x: Option(Array(Row))) -> Page fails { Bad } = { let rows = Array.map(need(x: x)?, fn(r) => Row { q: r.q })
  Page { lines: rows } }
pub fn shifted(x: Option(Array(Row))) -> Array(Row) fails { Bad } = need(x: x)? |> Array.map(fn(r) => Row { q: Pct.from_int(Pct.to_int(r.q) + 1) })
pub fn too_big(n: Int) -> Pct fails { Bad } = if n < 0 { fail Bad.No } else if n > 150 { 3 } else { Pct.from_int(n) }
pub fn first(xs: Array(a)) -> Option(a) = { let none: Array(a) = []
  Array.first(Array.concat(none, ys: xs)) }
pub fn use_first(n: Pct, t: Text) -> (Option(Pct), Option(Text)) = (first(xs: [n]), first(xs: [t]))
fn last_of(d: a, n: Int) -> a
  requires n >= 0
  decreases n
= if n == 0 { d } else { last_of(d: d, n: n - 1) }
pub fn two_types(t: Text, k: Int) -> Int = Int.min(Text.utf16_len(last_of(d: t, n: 2)), 5) + Int.min(last_of(d: k, n: 3), 5)
fn twice(xs: Array(Int)) -> Array(Int) = Array.map(xs, fn(x) => Int.min(x, 1000) * 2)
pub fn nested(xs: Array(Int)) -> Array(Int) fails { Bad } = Array.try_map(twice(xs: xs), fn(x) => if x > 0 { x } else { fail Bad.No })?
summary rule "in range" for one { match outcome { Ok(n) => Pct.to_int(n) <= 100, Fail(_e) => true } }
rule "the value" for n: Pct { match capture(need(x: Some(Pct.to_int(n)))) { Ok(m) => m <= 100, Fail(_e) => false } }
summary rule "never negative" for plain { match outcome { Ok(n) => n >= 0, Fail(_e) => true } }
rule "too small" for n: Pct { match capture(need(x: Some(Pct.to_int(n)))) { Ok(m) => m < 100, Fail(_e) => false } }
`;
const generic = taut(["verify"], project({ "App/G.tt": GENERIC })).out;
for (const f of ["need", "two", "one", "first", "use_first", "page", "mapped", "kept"]) check(generic.includes(` ProvedSafe App.G.${f}\n`), `generic ${f}: ${generic}`);
for (const f of ["too_big", "shifted"]) check(generic.includes(` Refuted App.G.${f}\n`), `a wrong value beside a failure, ${f}: ${generic}`);
check(!/SolverError|Postfix/.test(generic), `no wrong query: ${generic}`);
for (const r of ["in range", "the value"]) check(new RegExp(` Proved App\\.G:\\d+ rule: ${r} `).test(generic), `proof of ${r}: ${generic}`);
for (const r of ["never negative", "too small"]) check(new RegExp(` Refuted App\\.G:\\d+ rule: ${r} `).test(generic), `false claim ${r}: ${generic}`);
// A query that mixed two solver types for one set of errors.
const ERRORS = `module App.E
realm server
import Core.Array
import Core.Option
import Std.Sql
pub error Problem = | Refused
fn settle(_ n: Int) -> Option(Text)
  fails Std.Sql.SqlError
  uses { Std.Sql.Db, Write }
= {
  let _ = Std.Sql.execute(q: Std.Sql.write(sql: "DELETE FROM x", params: []))?
  if n > 0 { Some("no") } else { None }
}
fn work(_ xs: Array(Int)) -> Unit
  fails { Std.Sql.SqlError, Problem }
  uses { Std.Sql.Db, Write }
= {
  let _done = Array.try_map(xs, fn(x) => match settle(x)? { Some(_why) => fail Problem.Refused, None => () })?
}
pub fn all(xs: Array(Int)) -> Int
  fails { Std.Sql.SqlError, Problem }
  uses { Std.Sql.Db, Write }
= {
  Std.Sql.transaction(body: fn(_tx) => work(xs)?)?
  Array.len(xs)
}
`;
const errors = taut(["verify"], project({ "App/E.tt": ERRORS })).out;
check(/Unchecked App\.E/.test(errors) && !errors.includes("SolverError"), `one solver type for equal error sets: ${errors}`);
// A helper that only gives a number for each variant, and the part of an invariant that is open.
const PARTS = `module App.I
realm shared
pub type Vat = | Twenty | Ten
fn percent(v: Vat) -> Int = match v { Twenty => 20, Ten => 10 }
fn vat_on(base: Int, vat: Vat) -> Int
  requires 0 <= base && base <= 1_000_000
= (base * percent(v: vat) + 50) / 100
pub struct Sum { net: Int, vat: Int }
  invariant 0 <= self.net
    && 0 <= self.vat
    && self.vat <= self.net
pub fn sum(net: Int) -> Sum
  requires 0 <= net && net <= 1_000_000
= Sum { net: net, vat: vat_on(base: net, vat: Vat.Twenty) }
fn odd(a: Int, b: Int, c: Int) -> Int
  requires a > 1 && b > 1 && c > 1 && a < 9000 && b < 9000 && c < 9000
= if a * a * a + b * b * b == c * c * c { 1 } else { 0 }
pub fn open(a: Int, b: Int, c: Int) -> Sum
  requires a > 1 && b > 1 && c > 1 && a < 9000 && b < 9000 && c < 9000
= Sum { net: 0, vat: odd(a: a, b: b, c: c) }
`;
const parts = taut(["verify"], project({ "App/I.tt": PARTS })).out;
check(parts.includes(" ProvedSafe App.I.sum\n"), `a helper with one match: ${parts}`);
check(/App\.I\.open\n.*struct invariant of Sum, part 3 of 3 at line 11/.test(parts), `the open part of an invariant: ${parts}`);
says("a hexadecimal number", { "App/M.tt": M + "pub fn f() -> Int = 0xff\n" }, ["decimal digits"]);

// Numbers from JSON become exact decimals, and the interpreter writes a number as JavaScript does.
const FLOATS = `module App.F
realm shared
import Core.Decimal
import Core.Float64
import Core.Option
pub export fn tenth(_ x: Float64) -> Option(Decimal53(1)) = Decimal.from_float(x, 1)
pub export fn small(_ x: Float64) -> Option(Decimal53(6)) = x |> Decimal.from_float(6)
pub export fn show(_ x: Float64) -> Text = Debug.show(x)
pub export fn plain(_ x: Float64) -> Text = Float64.to_text(x)
summary rule "same input, same result" for small { result == Decimal.from_float(x, 6) }
test "values" = tenth(7.5) == Some(7.5d) && tenth(7.0) == Some(7.0d) && tenth(7.55) == None && tenth(-0.0) == Some(0.0d) && small(0.000001) == Some(0.000001d) && plain(0.000016892) == "0.000016892" && (-0.00000015 |> Float64.to_text) == "-0.00000015"
`;
const floats = project({ "App/F.tt": FLOATS });
const floatRun = taut(["test"], floats);
check(floatRun.ok, `Decimal.from_float: ${floatRun.out}`);
check(taut(["verify", "--ci"], floats).ok || taut(["verify"], floats).out.includes(" ProvedSafe App.F.small\n"), "a proof over Decimal.from_float");
const floatJs = join(floats, "dist");
check(run(bin, ["build", "--js", floats, "--out", floatJs]).status === 0, "a build with Decimal.from_float");
const floatMod = (await import(join(floatJs, "App.F.mjs"))) as Record<string, (x: number) => { value: { tag: string; value?: string } & string }>;
for (const x of [7.5, -12.3, 0.1 + 0.2, 1e-6, 1.5e-6, 1e-7, 1e20, 1e21, 1.25e22, 900719925474099.1, 9007199254740991, 123456.789012, 5e-324, 1.7976931348623157e308, 100, 1234.5]) {
  for (const fn of ["tenth", "small", "show", "plain"]) {
    const js = floatMod[fn](x).value;
    const interpreted = JSON.parse(run(bin, ["run", floats, "--fn", `App.F.${fn}`, "--args", `[${x}]`, "--json"]).stdout).value;
    const same = fn === "plain"
      ? Number(js) === x && !/e/.test(String(js)) && JSON.stringify(interpreted).includes(JSON.stringify(js))
      : fn === "show"
      ? js === String(x) && JSON.stringify(interpreted).includes(JSON.stringify(js))
      : js.tag === interpreted.tag && (js.tag === "None" || js.value!.replace(".", "").replace(/^(-?)0+(?=\d)/, "$1") === interpreted.payload.c);
    check(same, `${fn}(${x}): ${JSON.stringify(js)} in JavaScript, ${JSON.stringify(interpreted)} in the interpreter`);
  }
}
// The answer of another server may have more fields than the type names. `Json.parse` stays strict.
const MORE = `module App.R
realm shared
import Core.Array
import Core.Option
import Std.Http
@derive(Schema)
struct Inner { rate: Float64 }
@derive(Schema)
struct Row { day: Text, inner: Inner }
fn reads(raw: Text) -> Bool
= match Std.Http.decode_json(schema: Array.schema(Row.schema), raw: raw) {
  Ok(rows) => Array.len(rows) == 1,
  Fail(_why) => false,
}
test "more fields" = reads(raw: "[{\\"day\\":\\"a\\",\\"x\\":[1],\\"inner\\":{\\"rate\\":1.5,\\"y\\":null}}]")
test "a missing field" = !reads(raw: "[{\\"day\\":\\"a\\",\\"inner\\":{}}]")
test "strict" = match Json.parse(Inner.schema, "{\\"rate\\":1.5,\\"y\\":null}") {
  Some(_found) => false,
  None => true,
}
`;
const more = taut(["test"], project({ "App/R.tt": MORE }));
check(more.ok, `fields that the type does not name: ${more.out}`);
// `fmt` takes several files and directories.
const ugly = project({ "App/A.tt": "module App.A\nrealm shared\npub fn  a() -> Int = 1\n", "App/B.tt": "module App.B\nrealm shared\npub fn  b() -> Int = 1\n" });
const [fileA, fileB] = ["A", "B"].map((n) => join(ugly, "src/App", `${n}.tt`));
const listed = run(bin, ["fmt", "--check", fileA, fileB]);
check(listed.status === 1 && listed.stdout.includes(fileA) && listed.stdout.includes(fileB), `fmt --check with two files: ${listed.stdout}${listed.stderr}`);
check(run(bin, ["fmt", fileA, fileB]).status !== 0, "fmt with two files prints neither");
check(run(bin, ["fmt", "--write", fileA, fileB]).status === 0 && run(bin, ["fmt", "--check", fileA, ugly]).status === 0, "fmt --write with two files");
says("a test named like a function", { "App/M.tt": M + 'pub fn one() -> Int = 1\ntest "one" = one() == 1\n' }, ["Test 'one'", "Rename the test"]);

// A claim about a step that also builds text, and what the solver says at its step limit.
const TEXTS = `module App.X
realm shared
import Core.Decimal
import Core.Int
import Core.Text
pub struct St { said: Text, n: Int }
pub fn step(s: St) -> St = St { said: "n " ++ Int.to_text(s.n), n: s.n }
rule "the number stays" for s: St { step(s: s).n == s.n }
rule "the text follows" for s: St, t: St when s.n == t.n { step(s: s).said == step(s: t).said }
rule "needs the length law" for a: Text, b: Text { Text.utf16_len(a ++ b) >= Text.utf16_len(a) }
rule "wrong order" for a: Text, b: Text { a ++ b == b ++ a }
rule "wrong scales" for a: Decimal53(1), b: Decimal53(2) when Decimal.to_units(a) == Decimal.to_units(b) { Decimal.to_text(a) == Decimal.to_text(b) }
rule "hard" for a: Int, b: Int, c: Int when a > 1 && b > 1 && c > 1 && a < 9000 && b < 9000 && c < 9000 { a * a * a + b * b * b != c * c * c }
fn sum(n: Int) -> Int = if n == 0 { 0 } else { sum(n: n - 1) + 1 }
fn forever(n: Int) -> Int = forever(n: n + 1) + 1
test "1,500 calls inside each other" = sum(n: 1500) == 1500
`;
const textDir = project({ "App/X.tt": TEXTS });
const texts = taut(["verify"], textDir).out;
for (const [status, rule] of [["Proved", "the number stays"], ["Proved", "the text follows"], ["ProvedModulo", "needs the length law"], ["Refuted", "wrong order"], ["Refuted", "wrong scales"], ["Unknown", "hard"]]) {
  check(new RegExp(` ${status} App\\.X:\\d+ rule: ${rule} `).test(texts), `${rule} is ${status}: ${texts}`);
}
check(/rule: hard [^\n]*\n[^\n]*used all its steps[^\n]*rlimit/.test(texts), `the step limit: ${texts}`);
check(texts.includes(" ProvedSafe App.X.step\n"), `a function that joins text: ${texts}`);

// The pairs for `from_entries` are expected to be pairs of anything, and were written down as pairs of integers.
const pairDir = project({ "App/P.tt": `module App.P
realm shared
import Core.Array
import Core.Map
import Core.Option
struct Row { key: Text, n: Int }
fn shares_in(_ text: Text) -> Array(Text) = [text]
pub fn shares(rows: Array(Row)) -> Array(Array(Text)) = {
  let split = Map.from_entries(Array.map(rows, fn(r) => (r.key, shares_in(r.key))))
  Array.map(rows, fn(r) => Option.with_default(Map.get(split, key: r.key), default: []))
}
` });
const pairs = taut(["verify"], pairDir);
check(pairs.ok && pairs.out.includes(" App.P.shares\n"), `pairs of text and lists: ${pairs.out}`);

// A project that allows more steps: everything is tried with the usual number first, and only what
// ran out of them gets more. What ran out is not asked again while nothing changed.
const stepDir = project({ "App/S.tt": `module App.S
realm shared
rule "easy" for a: Int when a > 1 { a + a > a }
rule "needs more steps" for a: Int, b: Int when a > 1 && b > 1 && a < 1999 && b < 1999 { a * b != 1999 }
` });
const sent = join(stepDir, "sent.smt2");
const recorder = join(stepDir, "z3-recorder");
// Z3 has two ways to say that it ran out of steps. This always says the other one.
writeFileSync(recorder, `#!/bin/sh
if [ "$1" != "-in" ]; then exec z3 "$@"; fi
tee "$SENT" | z3 "$@" | sed -u 's/"canceled"/"max. resource limit exceeded"/'
`, { mode: 0o755 });
const asked = (...args: string[]) => {
  const r = run(bin, ["verify", ...args, stepDir], { env: { ...process.env, Z3_PATH: recorder, SENT: sent } });
  return { out: r.stdout + r.stderr, limits: [...readFileSync(sent, "utf8").matchAll(/:rlimit (\d+)/g)].map((m) => m[1]) };
};
const usual = asked("--no-cache");
check(/ Unknown App\.S:\d+ rule: needs more steps [^\n]*\n[^\n]*used all its steps/.test(usual.out) && usual.limits.every((n) => n === "1000000"), `the usual steps: ${usual.out}`);
const first = asked("--rlimit", "4000000");
check(/ Proved App\.S:\d+ rule: needs more steps /.test(first.out) && / Proved App\.S:\d+ rule: easy /.test(first.out), `more steps prove it: ${first.out}`);
const extra = first.limits.filter((n) => n === "4000000").length;
check(extra > 0 && first.limits.indexOf("4000000") > first.limits.indexOf("1000000") && extra < first.limits.length / 2, `only what ran out gets more steps: ${first.limits}`);
const second = asked("--rlimit", "4000000");
check(second.out === first.out && second.limits.length < first.limits.length && !second.limits.includes("4000000"), `a second run asks less: ${second.limits} ${second.out}`);
const deep = taut(["test"], textDir).out;
check(deep.includes("PASS App.X.1,500 calls inside each other"), `deep recursion: ${deep}`);
const endless = run(bin, ["run", textDir, "--fn", "App.X.forever", "--args", "[0]", "--json"]);
check(endless.stdout.includes('"kind":"StackOverflow"') && endless.status !== null, `endless recursion: ${endless.stdout}${endless.stderr.slice(0, 300)}`);
check(taut(["check"], project({ "App/Y.tt": "module App.Y\nrealm shared\npub error Bad = | A\npub remote fn load(id: Int) -> Int\n  fails { Bad }\n  uses { Async }\n" })).ok, "a remote fn named load");
const named = taut(["check"], project({ "App/Z.tt": `module App.Z\nrealm shared\nview card(body: View(Never)) -> View(Never) content { Flow, Phrasing } = {\n  div() {\n    {\n      body\n    }\n  }\n}\nview summary(n: Text) -> View(Never) content { Flow, Phrasing } = {\n  p() {\n    text(n)\n  }\n}\npub view page() -> View(Never) content { Flow, Phrasing } = {\n  card(body: summary(n: "x"))\n}\n` }));
check(!named.ok && named.out.includes("View 'summary' has the name of an HTML element"), `a view named like an element, as a value: ${named.out}`);

// A contract that calls a function of another module which passes effects on. It used to call a function that was not there.
const CONTRACTS = `module App.C
realm shared
import Core.Option
pub struct Box { n: Int }
pub fn is_seven(a: Option(Int)) -> Bool = Option.map(a, f: fn(x) => x + 1) == Some(8)
pub export fn inside(b: Box) -> Int requires Option.map(Some(b.n), f: fn(x) => x + 1) == Some(8) = b.n
pub export fn through(b: Box) -> Int requires is_seven(a: Some(b.n)) = b.n
`;
const contractDir = project({ "App/C.tt": CONTRACTS });
check(taut(["build", "--js"], contractDir).ok, "contracts over Option.map build");
const C = await import(pathToFileURL(join(contractDir, "dist/App.C.mjs")).href);
for (const name of ["inside", "through"]) {
  const [good, bad] = [C[name]({ n: 7 }), C[name]({ n: 2 })];
  check(good.value === 7 && bad.error?.kind === "Taut.Boundary.PreconditionViolation", `${name}: ${JSON.stringify([good, bad])}`);
}

// Writing the same text to the clipboard twice does no harm, so an app needs no `OpKey` for it.
const copies = taut(["check"], project({ "App/K.tt": "module App.K\nrealm client\nimport Core.Outcome\nimport Std.Clipboard\npub fn copy(link: Text) -> Outcome(Unit, Text) uses { Host, Async, Write } = Std.Clipboard.write_text(value: link).await\n" }));
check(copies.ok, `a copy to the clipboard: ${copies.out}`);

// The words of a list of literals compare with any text, also in a generic function.
const WORDS = `module App.L
realm shared
import Core.Array
fn place(_ xs: Array(a), of: a) -> Int = Array.len(Array.push(xs, value: of))
pub export fn main() -> Bool = {
  let word = Array.get(["yes", "no"], 0) ++ ""
  Array.contains(["yes", "no"], word) && !Array.contains(["a"], word) && place(["a"], of: word) == 2 && (["yes"] |> Array.contains(word))
}
test "words" = main()
`;
const wordDir = project({ "App/L.tt": WORDS });
const words = taut(["test"], wordDir);
check(words.ok && words.out.includes("PASS App.L.words"), `literal words and a text: ${words.out}`);
