# Full-Stack Architecture

A routed app that the server renders and the browser takes over, with its API, and no JavaScript of your own:
```sh
tautc init my-app --template fullstack && cd my-app
tautc check && tautc test && tautc lock && tautc verify --ci
tautc build --js --verified --opt                          # server -> dist/
tautc build --spa --no-sourcemap --out dist/client         # browser files -> dist/client/
PORT=3000 ORIGIN=https://example.com node dist/start.mjs   # or bun; both variables are optional
```

## Modules

| File | Realm | Holds |
|---|---|---|
| `Domain.tt` | `shared` | Domains, types, pure rules, wire errors |
| `Routes.tt` | `shared` | The `Route` type and its `parse` and `print` |
| `Machine.tt` | `shared` | `State`, `UiMsg`, `ServerMsg`, `Cmd`, `Start` flags, `init`, `on_ui`, `on_server` |
| `Api.tt` | `shared` | `pub remote fn` contracts |
| `View.tt` | `shared` | Pure `view` functions |
| `Client.tt` | `client` | `pub export app Site`: machine, view, `perform`, `on_defect`, `route`. A `remote fn` without an answer (no connection, server restart) arrives in `on_defect(info: Text, cmd: Option(Cmd), need: Option(Need))` with the command or the `load` need that failed. Leave out trailing parameters you do not use |
| `Server.tt` | `server` | `remote fn` bodies and `taut_get_routes()` |
| `Main.tt` | `server` | `main()`, which starts the server |

`shared` imports only `shared`. `client` cannot import `server`, so secrets and SQL never reach a browser. `build --spa` also looks through the finished files, and refuses keys and the values of secret variables in your `.env`.

## How the parts connect

- **Start:** `[build] main = "App.Main"` in `taut.toml` makes `build --js` write `dist/start.mjs`. It runs `main()`, prints the address, and drains on SIGTERM.
- **Pages:** `GetRoute.App { path: "/*", handler: "site_page", app: "App.Client.Site" }` renders the app. The handler gets a `PageRequest` and returns `AppPage.Show(flags)`, `Missing(flags)` (status 404) or `Redirect(address)`. The flags are in the page, so they must not hold secrets.
- **Document:** your `index.html`. The server fills `<div id="app">`, the title, the flags, and `lang` and `dir` if the route has a `with_language`. The browser keeps the rendered elements, typed text, and the first tap on each button.
- **Files:** `public/` is copied next to the browser build. Link it as `/styles.css`. `static_dir: Some("client")` serves it with its `.br` and `.gz` copies. The page names scripts and styles under `/_taut/build/<digest>/`, which browsers keep until the next build. A service worker can do the same: cache what has `immutable` in `cache-control`.
- **Large pages:** `@lazy` before a `view` gives its code a file of its own, which other pages no longer carry. Code that only such views share is split off too. A page that shows the view when it is opened loads it at once, and every other page when the browser is idle. Until then its place is empty. If a new build has removed the file, the page loads itself again once.
- **Loading:** `needs: fn(State) -> Array(Need)` lists what the screen needs now, as values of your own type. `load: fn(Need) -> ServerMsg` runs once for each new one, and reads only. When a need leaves the list, its load stops and its answer is dropped, so an old answer never replaces a newer one. To load again, change the need, for example with a counter in it. Use `perform` for writes.
- **Calls:** `perform` calls a `remote fn` from `Api.tt` like a function. `build` writes the client and the server side.

Pages without a server: `tautc init --template spa`. Loading data, cookies and uploads: `tautc docs recipe.ssr`. Routes, links, keys and timers: `tautc docs recipe.router`. Own JS hosts: `tautc docs recipe.fullstack`.
