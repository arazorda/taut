# Recipe: SQLite in an App

`Std.Sql` runs SQLite on Node and Bun. A query needs the `Std.Sql.Db` capability, and a layer provides it: `FileDb` for a file, `MemoryDb` for tests. Postgres: `tautc docs pkg.taut-sql-pg`.

## 1. Queries (`src/App/Store.tt`)
Keep every query in one module. Pass values as `params`, never inside the `sql` text, which has to be a literal.
```taut
module App.Store
realm server

import Core.Array
import Core.Option
import Core.Text
import Std.Sql

@derive(Schema)
pub struct Note {
  id: Int,
  body: Text,
}

-- Each version runs once. Never change one that has run: add the next.
pub fn migrate() -> Unit
  fails Std.Sql.SqlError
  uses { Std.Sql.Db, Write }
= Std.Sql.migrate(migrations: [Std.Sql.Migration { version: 1, name: "start", sql: "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL UNIQUE)" }])?

pub fn add(
  body: Text,
) -> Unit
  fails Std.Sql.SqlError
  uses { Std.Sql.Db, Write }
= {
  let _ = Std.Sql.execute(q: Std.Sql.write(sql: "INSERT INTO notes (body) VALUES (?)", params: [Std.Sql.SqlParam.Text(body)]))?
}

pub fn all() -> Array(Note)
  fails Std.Sql.SqlError
  uses { Std.Sql.Db }
= Std.Sql.all(q: Std.Sql.read(sql: "SELECT id, body FROM notes ORDER BY id", params: []), row: Note.schema)?

pub fn count() -> Int
  fails Std.Sql.SqlError
  uses { Std.Sql.Db }
= Std.Sql.one(q: Std.Sql.read(sql: "SELECT COUNT(*) FROM notes", params: []), row: Int.schema)?

-- Both notes or none: a failure in the body undoes its writes.
pub fn add_both(
  first: Text,
  second: Text,
) -> Unit
  fails Std.Sql.SqlError
  uses { Std.Sql.Db, Write }
= Std.Sql.transaction(
  body: fn(_tx) => {
    add(body: first)?
    add(body: second)?
  },
)?

-- Runs against a new database in memory.
fn two_notes() -> Int
  fails Std.Sql.SqlError
  uses { Write }
= Std.Sql.memory(
  body: fn() => {
    migrate()?
    add_both(first: "milk", second: "bread")?
    Array.len(all()?) + count()?
  },
)?

test "notes are kept" uses { Write } = match Outcome.attempt(fn() => two_notes()?) {
  Ok(n) => n == 4,
  Fail(_why) => false,
}
```
One row: `one` (fails with `NotFound`), `maybe_one` (gives an `Option`). Several writes that belong together: `Std.Sql.transaction`, as in `add_both`.

## 2. Turning database errors into the app's own (`src/App/Server.tt`)
One function opens the file and maps `SqlError`. A wire error must not show SQL to a visitor.
```taut
module App.Server
realm server

import App.Store
import Std.Sql

pub error Problem =
  | Taken
  | Unavailable

-- `Main` has called `Std.Sql.configure_file_path` once, before the server starts.
fn on_db(
  body: fn() -> a fails Std.Sql.SqlError uses { Std.Sql.Db, ..e },
) -> a
  fails Problem
  uses { Host, ..e }
= try {
  with_scoped_layer(Std.Sql.FileDb, fn() => body()?)?
} catch {
  Std.Sql.SqlError.ConstraintViolation(_) => fail Problem.Taken,
  Std.Sql.SqlError.ReadOnlyViolation(_) | Std.Sql.SqlError.SyntaxError(_) | Std.Sql.SqlError.Decode(_) | Std.Sql.SqlError.NotFound | Std.Sql.SqlError.MultipleRows(_) | Std.Sql.SqlError.TransactionError(_) | Std.Sql.SqlError.MigrationTampered(_, _) | Std.Sql.SqlError.MigrationMissing(_, _) | Std.Sql.SqlError.MigrationError(_) | Std.Sql.SqlError.DriverError(_) => fail Problem.Unavailable,
}

pub fn prepare(
  data_file: Text,
) -> Unit
  fails Problem
  uses { Host, Write }
= {
  Std.Sql.configure_file_path(path: data_file)
  on_db(body: fn() => App.Store.migrate()?)?
}

pub fn add_note(
  body: Text,
) -> Array(App.Store.Note)
  fails Problem
  uses { Host, Write }
= on_db(
  body: fn() => {
    App.Store.add(body: body)?
    App.Store.all()?
  },
)?
```
Call `prepare(data_file: …)` in `main()` before `Std.HttpServer.serve_modules`, and use `on_db` in the `remote fn` bodies. Read the path from the environment with `Std.Config` (`tautc docs config`).
