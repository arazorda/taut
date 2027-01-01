# Recipe: Passwords and Signing In

People sign up with a name and a password, and the browser stays signed in for a week. Nothing here needs JavaScript.

- `Std.Host.Password.hash` makes the text to store. `verify(password, stored: None)` is `false` after the same work, so an answer does not tell which names exist.
- `Std.Host.Session.start` gives the browser a random secret in a cookie that scripts cannot read, and returns the key to store. `current()` is the key of the browser that sent the request.
- The sessions live in your table. Deleting a row ends that session everywhere, and the table alone is no use to a thief.
- The cookie is `SameSite=Lax`, and `Secure` with the `__Host-` prefix when `allowed_origin` starts with `https://`. Calls from other origins are refused. Answers that read or change a session are not cached.
- Limit how often a name or an address may try, with `Std.RateLimiter`. One hash takes about 0.1 seconds and 32 MiB.

## Contract (`realm shared`)
```taut
module App.Api
realm shared

import Core.Option

pub error SignError =
  | NameTaken
  | WrongNameOrPassword
  | PasswordTooShort
  | Unavailable

pub remote fn sign_up(
  name: Text,
  password: Text,
) -> Unit
  fails { SignError }
  uses { Write }

pub remote fn sign_in(
  name: Text,
  password: Text,
) -> Unit
  fails { SignError }
  uses { Write }

pub remote fn sign_out() -> Unit
  fails { SignError }
  uses { Write }

pub remote fn who() -> Option(Text)
  fails { SignError }
```

## Server
```taut
module App.Server
realm server

import App.Api
import Core.Option
import Core.Text
import Core.Time
import Std.Clock
import Std.Host.Password
import Std.Host.Server
import Std.Host.Session
import Std.HttpServer
import Std.Sql

let week: Int = 604_800

@derive(Schema)
struct Person {
  name: Text,
  password_hash: Text,
}

fn on_db(
  body: fn() -> a fails Std.Sql.SqlError uses { Std.Sql.Db, ..e },
) -> a
  fails App.Api.SignError
  uses { Host, ..e }
= {
  Std.Sql.configure_file_path(path: "app.db")
  try {
    with_scoped_layer(Std.Sql.FileDb, fn() => body()?)?
  } catch {
    Std.Sql.SqlError.ConstraintViolation(_) => fail App.Api.SignError.NameTaken,
    Std.Sql.SqlError.ReadOnlyViolation(_) | Std.Sql.SqlError.SyntaxError(_) | Std.Sql.SqlError.Decode(_) | Std.Sql.SqlError.NotFound | Std.Sql.SqlError.MultipleRows(_) | Std.Sql.SqlError.TransactionError(_) | Std.Sql.SqlError.MigrationTampered(_, _) | Std.Sql.SqlError.MigrationMissing(_, _) | Std.Sql.SqlError.MigrationError(_) | Std.Sql.SqlError.DriverError(_) => fail App.Api.SignError.Unavailable,
  }
}

pub export fn migrate() -> Unit
  fails App.Api.SignError
  uses { Host, Write }
= on_db(body: fn() => Std.Sql.migrate(migrations: [Std.Sql.Migration { version: 1, name: "people", sql: "CREATE TABLE people (name TEXT PRIMARY KEY, password_hash TEXT NOT NULL); CREATE TABLE sessions (key TEXT PRIMARY KEY, name TEXT NOT NULL REFERENCES people(name), ends_at INTEGER NOT NULL)" }])?)?

fn now() -> Int
  uses { Host }
= with_layer(Std.Host.Server.LiveClock, fn() => Core.Time.instant_to_ms(t: Std.Clock.Clock.now()) / 1000)

-- Every sign-in gets a new session, and the table remembers whose it is.
fn open_session(
  name: Text,
) -> Unit
  fails App.Api.SignError
  uses { Host, Write }
= {
  let key = Std.Host.Session.start(max_age_seconds: week)
  let ends_at = now() + week
  let _ = on_db(body: fn() => Std.Sql.execute(q: Std.Sql.write(sql: "INSERT INTO sessions (key, name, ends_at) VALUES (?, ?, ?)", params: [Std.Sql.SqlParam.Text(key), Std.Sql.SqlParam.Text(name), Std.Sql.SqlParam.Int(ends_at)]))?)?
}

-- The person who sent this request, or `None`.
fn signed_in() -> Option(Text)
  fails App.Api.SignError
  uses { Host }
= match Std.Host.Session.current() {
  None => None,
  Some(key) => {
    let at = now()
    on_db(body: fn() => Std.Sql.maybe_one(q: Std.Sql.read(sql: "SELECT name FROM sessions WHERE key = ? AND ends_at > ?", params: [Std.Sql.SqlParam.Text(key), Std.Sql.SqlParam.Int(at)]), row: Text.schema)?)?
  },
}

pub remote fn sign_up(
  name: Text,
  password: Text,
) -> Unit
  fails { App.Api.SignError }
  uses { Host, Write, Async }
= {
  if Text.utf16_len(password) < 12 {
    fail App.Api.SignError.PasswordTooShort
  }
  let password_hash = Std.Host.Password.hash(Secret.wrap(password)).await
  let _ = on_db(body: fn() => Std.Sql.execute(q: Std.Sql.write(sql: "INSERT INTO people (name, password_hash) VALUES (?, ?)", params: [Std.Sql.SqlParam.Text(name), Std.Sql.SqlParam.Text(password_hash)]))?)?
  open_session(name: name)?
}

pub remote fn sign_in(
  name: Text,
  password: Text,
) -> Unit
  fails { App.Api.SignError }
  uses { Host, Write, Async }
= {
  let person = on_db(body: fn() => Std.Sql.maybe_one(q: Std.Sql.read(sql: "SELECT name, password_hash FROM people WHERE name = ?", params: [Std.Sql.SqlParam.Text(name)]), row: Person.schema)?)?
  let stored = Core.Option.map(person, f: fn(p) => p.password_hash)
  if Std.Host.Password.verify(Secret.wrap(password), stored: stored).await {
    open_session(name: name)?
  } else {
    fail App.Api.SignError.WrongNameOrPassword
  }
}

pub remote fn sign_out() -> Unit
  fails { App.Api.SignError }
  uses { Host, Write }
= match Std.Host.Session.current() {
  None => (),
  Some(key) => {
    Std.Host.Session.clear()
    let _ = on_db(body: fn() => Std.Sql.execute(q: Std.Sql.write(sql: "DELETE FROM sessions WHERE key = ?", params: [Std.Sql.SqlParam.Text(key)]))?)?
  },
}

pub remote fn who() -> Option(Text)
  fails { App.Api.SignError }
  uses { Host }
= signed_in()?

pub export fn taut_get_routes() -> Array(Std.HttpServer.GetRoute)
= [Std.HttpServer.GetRoute.Raw { path: "/me", handler: "me" }]

pub export fn me(
  request: Std.HttpServer.PageRequest,
) -> Std.HttpServer.TextResponse
  uses { Host }
= {
  let name = try {
    Core.Option.with_default(signed_in()?, default: "nobody")
  } catch {
    App.Api.SignError.NameTaken | App.Api.SignError.WrongNameOrPassword | App.Api.SignError.PasswordTooShort | App.Api.SignError.Unavailable => "unavailable",
  }
  Std.HttpServer.TextResponse { status: 200, headers: [], body: name }
}
```

Run `migrate` once before the server starts, for example in the `main` that serves the app. An `@auth_verifier` may call `Std.Host.Session.current()` too, for routes with `auth`.
