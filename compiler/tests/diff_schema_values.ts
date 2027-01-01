// A decoded value is an ordinary Taut value whatever decoded it: `Option` and union fields match, compare and pass
// `match` invariants after JSON text, `<Type>.schema` and a SQLite row, also when the type comes from another module.
// The same holds for an `Option` built by another module, whichever of the two imports `Core.Option`.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { assert, check, mkTmp, parseBin, run, writeFiles } from "./helpers/harness.ts";

const bin = parseBin();
const project = mkTmp();
writeFiles(project, {
  "src/Model.tt": `module Model
realm shared
@derive(Schema)
pub type Status = | Open | Closed { by: Text } | Moved(Option(Int))
@derive(Schema)
pub struct Job { count: Int, note: Option(Text), status: Status }
  invariant match self.note { Some(_) => self.count > 0, None => true }
  invariant match self.status { Status.Open => true, Status.Closed { by } => self.count > 1, Status.Moved(to) => match to { Some(n) => n == self.count, None => false } }
@derive(Schema)
pub struct Row { id: Int, note: Option(Text), at: Option(Int), done: Option(Bool) }
`,
  // Nothing here imports `Core.Option`.
  "src/Use.tt": `module Use
realm server
import Model
import Std.Sql

pub export fn job_schema() -> Schema(Model.Job) = Model.Job.schema

pub export fn read_job(raw: Text) -> Text = {
  let job = Json.decode_string(Model.Job.schema, raw)
  let to = match job.status {
    Model.Status.Open => "open",
    Model.Status.Closed { by } => "closed by " ++ by,
    Model.Status.Moved(n) => match n { Some(_) => "moved", None => "lost" },
  }
  match job.note { Some(n) => n, None => "no note" } ++ ", " ++ to
}

pub export fn job_equals(raw: Text) -> Bool
= Json.decode_string(Model.Job.schema, raw) == Model.Job { count: 4, note: Some("n"), status: Model.Status.Moved(Some(4)) }

fn stored() -> Array(Model.Row) fails Std.Sql.SqlError uses { Std.Sql.Db, Write } = {
  let _ = Std.Sql.execute(q: Std.Sql.write(sql: "CREATE TABLE t (id INTEGER, note TEXT, at INTEGER, done INTEGER)", params: []))?
  let _ = Std.Sql.execute(q: Std.Sql.write(sql: "INSERT INTO t VALUES (1, 'a', 5, 1), (2, NULL, NULL, NULL)", params: []))?
  Std.Sql.all(q: Std.Sql.read(sql: "SELECT * FROM t ORDER BY id", params: []), row: Model.Row.schema)?
}

pub export fn rows_equal() -> Bool fails Std.Sql.SqlError uses { Write }
= with_scoped_layer(Std.Sql.MemoryDb, fn() => stored()?)? == [Model.Row { id: 1, note: Some("a"), at: Some(5), done: Some(true) }, Model.Row { id: 2, note: None, at: None, done: None }]
`,
});
// A module without `import Core.Option` has its own `Option` classes.
const operations = `pub export fn compared() -> Bool = Make.one() == Some(1) && Make.one() != Some(2) && Make.none() != Some(1) && Make.pair() == Make.Pair { l: Some(1), r: None }
pub export fn with_none() -> Bool = Make.none() == None && Make.one() != None
pub export fn matched() -> Bool = match Make.one() { Some(n) => n == 1, None => false }
pub export fn found() -> Bool = Array.contains([Make.none(), Make.one()], Some(1)) && Array.len(Array.dedupe_by([Make.one(), Some(1)], fn(x) => x)) == 1
`;
writeFiles(project, {
  "src/Make.tt": `module Make
realm shared
pub struct Pair { l: Option(Int), r: Option(Text) }
pub type Tree(a) = | Leaf | Node(a)
pub fn one() -> Option(Int) = Some(1)
pub fn none() -> Option(Int) = None
pub fn pair() -> Pair = Pair { l: Some(1), r: None }
pub fn tree() -> Tree(Int) = Leaf
`,
  "src/Plain.tt": `module Plain\nrealm shared\nimport Core.Array\nimport Make\n${operations}`,
  "src/Importing.tt": `module Importing
realm shared
import Core.Array
import Core.Option
import Make
${operations}pub export fn none_first() -> Bool = None == Make.none() && None != Make.one()
pub export fn own_type() -> Bool = Make.tree() == Make.Tree.Leaf && !(Make.Tree.Leaf != Make.tree())
`,
});
const dist = join(project, "dist");
const built = run(bin, ["build", "--js", "--no-cache", "--out", dist, project]);
assert(built.status === 0, `build failed: ${built.stdout}${built.stderr}`);
const use = await import(pathToFileURL(join(dist, "Use.mjs")).href) as {
  job_schema(): { value: { _decode(value: unknown): { ok: boolean } } };
  read_job(raw: string): { value: string };
  job_equals(raw: string): { value: boolean };
  rows_equal(): { ok: boolean; value?: boolean };
};

const jobs: Array<[job: object, shown: string | null]> = [
  [{ count: 0, note: null, status: { tag: "Open" } }, "no note, open"],
  [{ count: 2, note: "n", status: { tag: "Closed", by: "me" } }, "n, closed by me"],
  [{ count: 4, note: "n", status: { tag: "Moved", value: 4 } }, "n, moved"],
  [{ count: 0, note: "n", status: { tag: "Open" } }, null],
  [{ count: 1, note: null, status: { tag: "Closed", by: "me" } }, null],
  [{ count: 4, note: null, status: { tag: "Moved", value: 5 } }, null],
  [{ count: 4, note: null, status: { tag: "Moved", value: null } }, null],
];
const schema = use.job_schema().value;
for (const [job, shown] of jobs) {
  const raw = JSON.stringify(job);
  let text: string | null = null;
  try {
    text = use.read_job(raw).value;
  } catch { /* A broken invariant traps. */ }
  check(text === shown, `${raw} as JSON text: expected ${shown}, got ${text}`);
  check(schema._decode(job).ok === (shown !== null), `${raw} through the schema`);
}
check(use.job_equals(JSON.stringify(jobs[2]![0])).value, "a decoded value equals the same value built in Taut");
check(!use.job_equals(JSON.stringify(jobs[1]![0])).value, "a decoded value differs from another");
check(use.rows_equal().value === true, "SQLite rows with NULL columns equal the same rows built in Taut");
const shared = ["compared", "with_none", "matched", "found"];
for (const [name, fns] of [["Plain", shared], ["Importing", [...shared, "none_first", "own_type"]]] as const) {
  const module = await import(pathToFileURL(join(dist, `${name}.mjs`)).href) as Record<string, () => { value: boolean }>;
  for (const fn of fns) check(module[fn]!().value === true, `${name}.${fn}`);
}

// A text literal fits where another argument asks for `Text`, and that does not make the result a `StaticText`.
function checks(line: string): boolean {
  const dir = mkTmp();
  writeFiles(dir, { "src/M.tt": `module M\nrealm shared\nimport Core.Option\nfn literal(_ t: StaticText) -> Int = 1\n${line}\n` });
  return run(bin, ["check", dir]).status === 0;
}
check(checks(`pub fn a(x: Option(Text)) -> Text = {\n  let n = Core.Option.with_default(x, default: "none")\n  n\n}`), "a literal default for an Option(Text)");
check(!checks(`pub fn a(x: Option(Text)) -> Int = literal(Core.Option.with_default(x, default: "none"))`), "the result stays Text");
check(!checks(`pub fn a(x: Option(Text)) -> Text = {\n  let n = Core.Option.with_default(x, default: 3)\n  n\n}`), "another type is refused");
