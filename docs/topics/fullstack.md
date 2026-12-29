# Full-Stack Architecture

Scaffold a complete full-stack Taut project with zero compiler-checkout paths:
```sh
tautc init my-app --template fullstack
```

## Recommended 6-Layer Module Layout
| Layer | File | Level | Realm | Responsibility |
|---|---|---|---|---|
| **Domain** | `src/App/Domain.tt` | `L3` | `shared` | Nominal `domain`s, `opaque` types, invariants, pure Z3-proved calculations |
| **Machine** | `src/App/Machine.tt` | `L3` | `shared` | Split-channel `machine` (`state`, `ui_msg`, `server_msg`, `cmd`, `init`, `on_ui`, `on_server`) |
| **Api** | `src/App/Api.tt` | `L1` | `shared` | `pub auth`, `pub remote fn` HTTP/SSE contracts & wire error ADTs |
| **Server** | `src/App/Server.tt` | `L1` | `server` | `@auth_verifier`, `remote fn` handlers, `Std.Sql`/`taut-sql-pg`, `Std.HttpClient` |
| **View** | `src/App/View.tt` | `L2` | `shared` | Pure `pub view` functions -> emits `<view>Ssr`, `<view>Block`, `__tautSsrMeta` |
| **Client** | `src/App/Client.tt` | `L1` | `client` | `pub export app` binding `machine` + `view` + command performer (`Api` stubs) |

**Realm Firewall (compile-time enforced):**
- `realm shared` imports ONLY `Core.*`, `Std.*` (`shared`), and other `shared` modules.
- `realm client` NEVER imports `realm server` (secrets, SQL, sourcemaps, server keys cannot leak to browsers).
- `realm server` can import `shared` (including `Domain`, `Machine`, `Api`, `View`).

## Project Manifest (`taut.toml`) & Explicit `runtime_units`
Declare public host runtime units your thin JS entrypoints import so `tautc build --js` copies each `.mjs` + `.d.ts` into `dist/` and records them in `dist/_taut_artifacts.json`:
```toml
[package]
name = "my-app"
version = "0.1.0"
edition = "2026"

[build]
src_dir = "src"
out_dir = "dist"
sourcemap = true
opt = true
verified = true
runtime_units = ["ssr", "dom", "hydrate", "router", "http_server"]
```
- Inspect emitted JS exports after build: read `dist/_taut_artifacts.json` or run `tautc query --emitted`.
- Keep `--link-runtime` safe: explicitly requested host units remain importable at `./dist/_taut_<unit>.mjs`.

## Thin Host Entrypoints (`server.mjs` & `client.mjs`)
- **`server.mjs`:** `Std.HttpServer.serve_modules` mounts compiled HTTP/SSE routes + static/SPA files (not `.tt` SSR page routes yet). To serve SSR pages alongside `/api/*`, wire `createTautHttpServer` (`_taut_http_server.mjs`), `createSsrResponse` (`_taut_ssr.mjs`), `__tautHttpRoutes`/`__tautAuthVerifiers` (`App.Server.mjs`), and `<view>Ssr` (`App.View.mjs`).
- **`client.mjs`:** Capture pre-hydration inputs (`capturePreHydrationInputs`), clear `rootEl.textContent = ""`, mount via `mountDirect` (`_taut_dom.mjs`) with `<view>Block`, and restore inputs (`restorePreHydrationInputs`). (Do NOT call `hydrateDirect` directly on an unwrapped compiled `<view>Block` until GAP-022 lands!) Wire `createRouter` (`_taut_router.mjs`) as needed.

## Build, Verify & Ship Loop
```sh
tautc check && tautc verify --ci && tautc test
tautc build --js --verified --opt --out dist
node server.mjs   # or: bun server.mjs
```
- Pure static client-only SPA? Use `tautc init --template spa` and `tautc build --spa`.
- Full vertical slice: `tautc docs recipe.fullstack`.
