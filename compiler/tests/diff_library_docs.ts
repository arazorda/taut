/** The examples and signatures in the headers of `std/Core` are true, match the catalog, and pass `verify`. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { assert, check, mkTmp, parseBin, REPO_ROOT, run, STD_DIR, writeFiles } from "./helpers/harness.ts";

const bin = parseBin();
const headers = new Map<string, string>();
const examples: { call: string; result: string }[] = [];
for (const file of readdirSync(join(STD_DIR, "Core"))) {
  for (const line of readFileSync(join(STD_DIR, "Core", file), "utf8").split("\n")) {
    const signature = /^--\s+([A-Z]\w+\.\w+)\((.*)\)\s*->/.exec(line);
    if (signature) headers.set(signature[1]!, signature[2]!);
    const example = /^--\s+Example: (.*?)\s+-- (.*)$/.exec(line);
    if (example) examples.push({ call: example[1]!, result: example[2]! });
  }
}
assert(headers.size > 80 && examples.length > 70, `read ${headers.size} signatures and ${examples.length} examples`);

/** The labels that a parameter list requires, with "" for a positional parameter. */
function labels(params: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let part = "";
  for (const c of params) {
    if ("([{".includes(c)) depth++;
    if (")]}".includes(c)) depth--;
    if (c === "," && depth === 0) { parts.push(part); part = ""; }
    else part += c;
  }
  if (part.trim()) parts.push(part);
  return parts.filter((p) => !p.trim().startsWith("[")).map((p) => /^(\w+): /.exec(p.trim())?.[1] ?? "");
}

function firstParams(signature: string): string {
  const start = signature.indexOf("(");
  let depth = 0;
  for (let i = start; i < signature.length; i++) {
    if (signature[i] === "(") depth++;
    if (signature[i] === ")" && --depth === 0) return signature.slice(start + 1, i);
  }
  return "";
}

const catalog = readFileSync(join(REPO_ROOT, "share/taut/catalog/index.tsv"), "utf8").split("\n").map((line) => line.split("\t"));
for (const [name, params] of headers) {
  const row = catalog.find(([id]) => id === `Core.${name}`);
  if (!row) { check(false, `${name} is not in the catalog`); continue; }
  const want = labels(params.replace(/\[invariant .*?,\] /, ""));
  const got = labels(firstParams(row[6]!));
  check(want.join() === got.join(), `labels of ${name}: header (${want}), catalog (${got})`);
}

const imports = ["Array", "ArrayBuilder", "Decimal", "Float64", "Int", "Option", "Text", "WrapInt32"].map((m) => `import Core.${m}`).join("\n");
const dir = mkTmp("taut_libdocs_");
writeFiles(dir, {
  "taut.toml": '[package]\nname = "libdocs"\nversion = "0.1.0"\n',
  "src/Ex.tt": `module Ex\nrealm shared\n\n${imports}\n\n${examples.map(({ call, result }, i) => {
    // `WrapInt32` has no literals of its own.
    const actual = result.match(/^-?\d+$/) && call.startsWith("WrapInt32.") && !call.startsWith("WrapInt32.to_int") ? `WrapInt32.to_int(${call})` : call;
    return `pub fn ex${i}() -> Bool = (${actual}) == (${result})\n\ntest "${call.replace(/["\\\\]/g, "'")}" = ex${i}()\n`;
  }).join("\n")}`,
});
const tested = run(bin, ["test", "--no-cache", dir]);
check(tested.status === 0, `examples: ${tested.stdout.slice(0, 2000)}${tested.stderr.slice(0, 500)}`);

// Nothing in the library may make a plain function fail `verify`.
const verified = run(bin, ["verify", dir]);
check(verified.status === 0, `verify examples: ${verified.stdout.split("\n").filter((l) => /Unknown|Not accepted|Solver/.test(l)).join("\n")}`);

// The built-ins outside `Core` have the documented types.
const BUILTINS: [name: string, signature: string, use: string][] = [
  ["Scope.timeout", "fn(Int, fn() -> a uses { Async }) -> a uses { Async }", "fn f() -> Int uses { Async } = Scope.timeout(5, fn() => 1).await"],
  ["Scope.step_read", "fn(Text, fn() -> a) -> a uses { Async }", 'fn f() -> Int uses { Async } = Scope.step_read("a", fn() => 1).await'],
  ["Scope.step_write", "fn(Text, fn() -> a) -> a uses { Async, Write }", 'fn f() -> Int uses { Async, Write } = Scope.step_write("a", fn() => 1).await'],
  ["Scope.sleep", "fn(Int) -> Unit uses { Async }", "fn f() -> Unit uses { Async } = Scope.sleep(1).await"],
  ["Task.join", "fn(Task(r, a)) -> a uses { Async }", "fn f() -> Int uses { Async } = with_scope(fn(s) => Task.join(Scope.spawn(s, fn() => 1)).await).await"],
  ["Scope.on_exit_cause", "fn(Scope(r), fn(ExitCause) -> Unit) -> Unit", "fn f() -> Int uses { Async } = with_scope(fn(s) => { Scope.on_exit_cause(s, fn(_c) => ())\n 1 }).await"],
  ["Schedule.retry", "fn(Int, fn() -> a fails E) -> a fails E", "pub error E = | X\nfn g() -> Int fails E = { fail E.X }\nfn f() -> Int fails E = Schedule.retry(3, fn() => g()?)"],
  ["Ref.set", "fn(Ref(a), a) -> Unit", "fn f() -> Int = { let r = Ref.new(1)\n Ref.set(r, 2)\n Ref.get(r) }"],
  ["Secret.wrap", "fn(a) -> Secret(a)", "fn f(_ a: Text) -> Secret(Text) = Secret.wrap(a)"],
  ["Secret.expose", "fn(Secret(a)) -> a", "fn f(_ a: Secret(Text)) -> Text = Secret.expose(a)"],
  ["Json.decode_string", "fn(Schema(a), Text) -> a", "@derive(Schema)\npub struct P { n: Int }\nfn f(_ t: Text) -> P = Json.decode_string(P.schema, t)"],
  ["Sql.query", "fn(StaticText, Array(a)) -> { sql: StaticText, params: Array(a) }", 'fn f() -> { sql: StaticText, params: Array(Int) } = Sql.query("select ?", [1])'],
  ["Html.trusted", "fn(StaticText) -> StaticText", 'fn f() -> StaticText = Html.trusted("<b>x</b>")'],
  ["Shell.arg", "fn(StaticText) -> StaticText", 'fn f() -> StaticText = Shell.arg("x")'],
  ["Url.parse_literal", "fn(StaticText) -> Url", 'fn f() -> Url = Url.parse_literal("https://a.b")'],
  ["Url.parse", "fn(Text) -> Url", "fn f(_ t: Text) -> Url = Url.parse(t)"],
  ["ClassList.of", "fn(StaticText) -> ClassList", 'fn f() -> ClassList = ClassList.of("a")'],
  ["ClassList.from", "fn(Array(StaticText)) -> ClassList", "fn f(_ a: Array(StaticText)) -> ClassList = ClassList.from(a)"],
  ["ClassList.join", "fn(ClassList, ClassList) -> ClassList", "fn f(_ a: ClassList) -> ClassList = ClassList.join(a, a)"],
  ["View.fragment", "fn(Array(View(m))) -> View(m)", "fn f(_ a: View(Int)) -> View(Int) = View.fragment([a, a])"],
  ["View.map", "fn(View(a), fn(a) -> b) -> View(b)", 'fn f(_ a: View(Int)) -> View(Text) = View.map(a, fn(_n) => "x")'],
];
for (const [name, signature, use] of BUILTINS) {
  check(catalog.find(([id]) => id === name)?.[6] === signature, `catalog signature of ${name}: ${catalog.find(([id]) => id === name)?.[6]}`);
  writeFiles(dir, { "src/Ex.tt": `module Ex\nrealm server\n\n${use}\n` });
  const checked = run(bin, ["check", dir]);
  check(checked.status === 0, `${name}: ${checked.stdout}${checked.stderr}`);
}

// The code in the pages about views and SQLite compiles, and the recipe's own test passes.
const page = (name: string) => readFileSync(join(REPO_ROOT, "docs", name), "utf8");
for (const [name, modules] of [["topics/views.md", 1], ["recipes/sql.md", 2]] as const) {
  const files = [...page(name).matchAll(/```taut\n(module ([\w.]+)\n[^]*?)```/g)];
  check(files.length === modules, `${name} has ${files.length} modules`);
  const app = mkTmp("taut_page_");
  writeFiles(app, { "taut.toml": '[package]\nname = "x"\nversion = "0.1.0"\n', ...Object.fromEntries(files.map(([, text, module]) => [`src/${module!.replaceAll(".", "/")}.tt`, text!])) });
  for (const command of ["check", "verify", ...(name === "recipes/sql.md" ? ["test"] : [])]) {
    const r = run(bin, [command, app]);
    check(r.status === 0, `${name} ${command}: ${r.stdout}${r.stderr}`);
  }
}

// The page of compiler messages is about codes and reserved words that exist, and a search for a code finds its row.
const sources = (dir: string) => readdirSync(join(REPO_ROOT, "compiler/pkg", dir, "src")).map((f) => readFileSync(join(REPO_ROOT, "compiler/pkg", dir, "src", f), "utf8")).join("\n");
const compiler = ["taut_syntax", "taut_core", "taut_typecheck", "taut_driver"].map(sources).join("\n");
const rows = [...page("topics/errors.md").matchAll(/^\| `([^`]+)` \| (.*) \|$/gm)].map((m) => [m[1]!, m[2]!.replaceAll("\\|", "|")] as const);
check(rows.length >= 10, `${rows.length} messages`);
const aliases = new Map(page("aliases.tsv").split("\n").map((l) => l.split("\t")).map(([alias, , note]) => [alias, note]));
for (const [code, advice] of rows) {
  check(compiler.includes(`"${code}"`) || compiler.includes(`"${code}\${`) || new RegExp(`\\b${code},`).test(compiler), `${code} is a message of the compiler`);
  if (/^\w+$/.test(code)) check(aliases.get(code) === advice, `a search for ${code} says what its row says: ${aliases.get(code)}`);
}
const reserved = /are reserved/.test(page("topics/errors.md")) ? [.../found\. (.*?) are reserved/.exec(page("topics/errors.md"))![1]!.matchAll(/`(\w+)`/g)].map((m) => m[1]!) : [];
check(reserved.length > 10 && reserved.every((w) => compiler.includes(`"${w}" => .Some(.Kw`)), `reserved words: ${reserved.join(" ")}`);
