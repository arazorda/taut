/** `catch { T => ? }` passes the variants of an error on that no arm above handles: same result in every engine, proved, and refused when wrong. */
import { join } from "node:path";
import { check, mkTmp, parseBin, run, writeFiles } from "./helpers/harness.ts";

const bin = parseBin();
const root = mkTmp("taut_pass_on_");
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

const ERRORS = `module App.E
realm shared
import Core.Option
pub error Bad = | P | Q(Int, Text) | R { a: Int, b: Option(Int) } | S(Option(Text))
pub error Worse = | P | W(Int)
pub fn g(x: Int) -> Int fails { Bad, Worse } = match x {
  0 => fail Bad.P,
  1 => fail Bad.Q(1, "one"),
  2 => fail Bad.Q(2, "two"),
  3 => fail Bad.R { a: 3, b: Some(4) },
  4 => fail Bad.S(None),
  5 => fail Worse.P,
  6 => fail Worse.W(x),
  _ => x,
}
`;
const HEAD = "module App.M\nrealm shared\nimport App.E\nimport Core.Option\n";
const NUMBERS: Record<string, string[]> = {
  "App.E.Bad": ["App.E.Bad.P => -10", "App.E.Bad.Q(n, _) => if n == 2 { 200 } else { -20 }", "App.E.Bad.R { a: a, b: b } => if a == 3 { -30 } else { -31 }", "App.E.Bad.S(t) => -40"],
  "App.E.Worse": ["App.E.Worse.P => -50", "App.E.Worse.W(n) => if n == 6 { -60 } else { -61 }"],
};
// Each way to write the arms, and the same function with every arm written out.
const ALL = ["App.E.Bad.P => fail App.E.Bad.P", "App.E.Bad.Q(n, t) => fail App.E.Bad.Q(n, t)", "App.E.Bad.R { a: a, b: b } => fail App.E.Bad.R { a: a, b: b }", "App.E.Bad.S(t) => fail App.E.Bad.S(t)"];
const WORSE = ["App.E.Worse.P => fail App.E.Worse.P", "App.E.Worse.W(n) => fail App.E.Worse.W(n)"];
const CASES: [short: string[], long: string[], fails: string][] = [
  [["App.E.Bad => ?", "App.E.Worse => ?"], [...ALL, ...WORSE], "App.E.Bad, App.E.Worse"],
  [["App.E.Worse.W(n) => n", "App.E.Worse.P => -1", "App.E.Bad => ?"], ["App.E.Worse.W(n) => n", "App.E.Worse.P => -1", ...ALL], "App.E.Bad"],
  [["App.E.Bad.Q(1, t) => 10", "App.E.Bad.R { a: n, b: b } => n", "Bad.P => 7", "E.Bad => ?", "App.E.Worse => ?"],
    ["App.E.Bad.Q(1, t) => 10", "App.E.Bad.R { a: n, b: b } => n", "App.E.Bad.P => 7", ALL[1], ALL[3], ...WORSE], "App.E.Bad, App.E.Worse"],
  [["App.E.Bad.Q | App.E.Worse.W => ?", "App.E.Bad.P | App.E.Worse.P => 1", "App.E.Bad.R { a: a, b: b } => a", "App.E.Bad.S(t) => 2"],
    [ALL[1], WORSE[1], "App.E.Bad.P | App.E.Worse.P => 1", "App.E.Bad.R { a: a, b: b } => a", "App.E.Bad.S(t) => 2"], "App.E.Bad, App.E.Worse"],
  [["Worse | Bad => ?"], [...ALL, ...WORSE], "App.E.Bad, App.E.Worse"],
];
{
  const code = CASES.map(([short, long, fails], i) => `
pub export fn short_${i}(x: Int) -> Int fails { ${fails} } = try { App.E.g(x: x)? } catch { ${short.join(", ")} }
pub export fn long_${i}(x: Int) -> Int fails { ${fails} } = try { App.E.g(x: x)? } catch { ${long.join(", ")} }
${["short", "long"].map((fn) => `pub fn all_${fn}_${i}(x: Int) -> Int = try { try { ${fn}_${i}(x: x)? } catch { ${fails.split(", ").map((e) => `${e} => ?`).join(", ")} } } catch { ${fails.split(", ").flatMap((e) => NUMBERS[e]).join(", ")} }`).join("\n")}
`).join("") + `
test "the interpreter agrees" = ${CASES.flatMap((_, i) => [0, 1, 2, 3, 4, 5, 6, 7].map((x) => `all_short_${i}(x: ${x}) == all_long_${i}(x: ${x})`)).join("\n  && ")}
test "an error that is passed on" = all_short_0(x: 2) == 200 && all_short_0(x: 6) == -60 && all_short_0(x: 7) == 7
`;
  const dir = project({ "App/E.tt": ERRORS, "App/M.tt": HEAD + code });
  const tested = taut(["test", "--no-cache"], dir);
  check(tested.ok, `test: ${tested.out}`);
  const verified = taut(["verify", "--no-cache"], dir);
  check(verified.ok && /ProvedSafe App\.M\.short_4/.test(verified.out) && !/Unknown|Refuted|Modulo/.test(verified.out), `verify: ${verified.out}`);
  for (const flags of [[], ["--opt"]]) {
    const out = join(dir, `dist${flags.length}`);
    const built = taut(["build", "--js", "--no-cache", ...flags, "--out", out], dir);
    check(built.ok, `build: ${built.out}`);
    const mod = await import(join(out, "App.M.mjs"));
    CASES.forEach((_, i) => {
      for (let x = 0; x < 9; x++) {
        const [short, long] = [mod[`short_${i}`](x), mod[`long_${i}`](x)].map((v) => JSON.stringify(v));
        check(short === long && short !== undefined, `case ${i}, ${x}: ${short}, not ${long}`);
      }
    });
  }
}

const TRY = "pub fn f(x: Int) -> Int fails App.E.Bad = try { App.E.g(x: x)? } catch { App.E.Worse.P | App.E.Worse.W(_) => 0, ";
function says(name: string, code: string, wanted: string[]): void {
  const r = taut(["check"], project({ "App/E.tt": ERRORS, "App/M.tt": HEAD + code }));
  check(!r.ok && wanted.every((w) => r.out.includes(w)), `${name}: ${r.out}`);
}
const WORSES = "App.E.Worse.P => 0, App.E.Worse.W(_) => 0, ";
const T = TRY.slice(0, TRY.indexOf("App.E.Worse.P |")) + WORSES;
says("an error that fails does not name", T.replace("fails App.E.Bad", "") + "App.E.Bad => ? }\n", ["[InvalidFailError]", "'App.E.Bad' is not declared"]);
says("nothing left", T + ALL.join(", ") + ", App.E.Bad => ? }\n", ["[UnreachablePattern]", "nothing to pass on. The arms above already handle it"]);
says("an arm below", T + "App.E.Bad => ?, App.E.Bad.P => 1 }\n", ["[UnreachablePattern]"]);
says("an unknown error", T + "App.E.Bda => ? }\n", ["[UnknownType]", "'=> ?' passes on an error type"]);
says("an unknown variant", T + "App.E.Bad.Z => ? }\n", ["has no variant 'Z'"]);
says("a payload", T + "App.E.Bad.Q(a, b) => ? }\n", ["[UnknownType]", "without values"]);
says("a type that is no error", T + "Option => ? }\n", ["[UnknownType]"]);
says("a name", T + "e => ? }\n", ["[UnknownType]"]);
says("in a match", "pub fn f(x: Option(Int)) -> Int = match x { Some(y) => ?, None => 0 }\n", ["[UnexpectedToken]"]);
says("a variant forgotten", T + "App.E.Bad.Q => ? }\n", ["[NonExhaustiveMatch]"]);
says("a catch-all", T + "App.E.Bad.P => 1, e => fail e }\n", ["[WildcardOnAdtForbidden]", "Write out what is left: Bad.Q(_1, _2), Bad.R { a: _a, b: _b }, Bad.S(_1). In a 'catch', 'Bad => ?' passes on what is left"]);

// One arm with a name takes the whole error.
{
  const code = `pub fn number(_ why: App.E.Bad) -> Int = match why { ${NUMBERS["App.E.Bad"].join(", ")} }
fn only(x: Int) -> Int fails App.E.Bad = try { App.E.g(x: x)? } catch { App.E.Worse.P | App.E.Worse.W(_) => 0, App.E.Bad => ? }
pub export fn whole(x: Int) -> Int = try { only(x: x)? } catch { why => number(why) }
pub export fn parts(x: Int) -> Int = try { only(x: x)? } catch { ${NUMBERS["App.E.Bad"].join(", ")} }
pub export fn again(x: Int) -> Int fails App.E.Bad = try { only(x: x)? } catch { why => if x == 2 { 9 } else { fail why } }
test "the interpreter agrees" = ${[0, 1, 2, 3, 4, 5, 7].map((x) => `whole(x: ${x}) == parts(x: ${x})`).join(" && ")}
`;
  const dir = project({ "App/E.tt": ERRORS, "App/M.tt": HEAD + code });
  const tested = taut(["test", "--no-cache"], dir);
  check(tested.ok, `whole error, test: ${tested.out}`);
  const verified = taut(["verify", "--no-cache"], dir);
  check(verified.ok && /ProvedSafe App\.M\.whole/.test(verified.out) && !/Unknown|Refuted|Modulo/.test(verified.out), `whole error, verify: ${verified.out}`);
  const out = join(dir, "dist");
  check(taut(["build", "--js", "--opt", "--no-cache", "--out", out], dir).ok, "whole error, build");
  const mod = await import(join(out, "App.M.mjs"));
  for (let x = 0; x < 9; x++) {
    const [whole, parts] = [mod.whole(x), mod.parts(x)].map((v) => JSON.stringify(v));
    check(whole === parts, `whole(${x}): ${whole}, not ${parts}`);
  }
  check(mod.again(2).value === 9, `again(2): ${JSON.stringify(mod.again(2))}`);
  check(!mod.again(1).ok && /Bad/.test(JSON.stringify(mod.again(1))), `again(1): ${JSON.stringify(mod.again(1))}`);
}
const ONE = "fn only(x: Int) -> Int fails App.E.Bad = { fail App.E.Bad.P }\n";
says("a name that hides the error", ONE + "pub fn f() -> Int = try { only(x: 1)? } catch { _why => 1 }\n", ["[WildcardOnAdtForbidden]"]);
says("one name for two errors", "pub fn f() -> Int = try { App.E.g(x: 1)? } catch { why => 1 }\n", ["[WildcardOnAdtForbidden]"]);
says("a name where a caller's error could end up", ONE + "pub fn f(body: fn() -> Int fails { ..e }) -> Int fails { ..e } = try { only(x: body()?)? } catch { why => 1 }\n", ["[WildcardOnAdtForbidden]"]);

// The formatter keeps the short form.
{
  const text = HEAD + "\npub fn f(x: Int) -> Int fails { App.E.Bad, App.E.Worse } = try { App.E.g(x: x)? } catch {\n  App.E.Worse.W   =>   ?, -- kept\n  App.E.Bad | App.E.Worse=>?,\n}\n";
  const dir = project({ "App/E.tt": ERRORS, "App/M.tt": text });
  const file = join(dir, "src/App/M.tt");
  const formatted = run(bin, ["fmt", "--write", file]);
  check(formatted.status === 0, `fmt: ${formatted.stderr}`);
  const again = run(bin, ["fmt", "--check", file]);
  check(again.status === 0, `fmt --check: ${again.stdout}${again.stderr}`);
  const kept = (await import("node:fs")).readFileSync(file, "utf8");
  check(/App\.E\.Worse\.W\s+=> \?, {2}-- kept\n {2}App\.E\.Bad \| App\.E\.Worse => \?,\n/.test(kept), `formatted: ${kept}`);
  check(taut(["check"], dir).ok, "the formatted file is accepted");
}
console.log("ok: diff_catch_pass");
