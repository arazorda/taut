# HTTP, Remote Functions, Auth & SSE

Declare shared HTTP/SSE APIs once with `pub remote fn` in `realm shared` and implement in `realm server`. `tautc` enforces RFC 9110 method effects, auth policies, status maps, and emits server routes + typed client stubs.

The `uses` of the shared contract leaves out `Host`. Only the implementation in `realm server` names it.

## Shared Contract (`realm shared`, `Api.tt`)
```taut
pub auth Session -> UserPrincipal fails Unauthorized

pub remote fn get_item(id: Int) -> Item
  fails { ItemErr }
  http GET "/api/items/{id}"
  auth public
  status { ok: 200, ItemErr: 404 }

pub remote fn create_item(input: CreateItem) -> Item
  fails { ItemErr, Unauthorized }
  http POST "/api/items"
  auth Session
  status { ok: 201, ItemErr.Invalid: 400, Unauthorized: 401 }
  idempotent false

pub remote fn watch_items(scope: Scope(r), id: Int) -> Stream(r, ItemEvent)
  fails { ItemErr }
  http GET "/api/items/{id}/events"
  auth public
  status { ItemErr: 404 }
```
- **RFC 9110 Effects:** `GET`/`HEAD` forbid `Write`/`NonIdempotent`; cookie-auth `POST`/`PUT`/`PATCH`/`DELETE` enforce fail-closed CSRF (`Origin` / `Sec-Fetch-Site: same-origin`).
- **`auth`** is required on every `remote fn` with `http`, and on all of a module that has or imports an `auth` policy.
- **Emitted Client (`Api.mjs`):** `<fn>_http` descriptors, typed `fetch` callers, and SSE subscribers via `_taut_sse_client.mjs` (`subscribeSse`).

## JSON of a route

| Taut | JSON |
|---|---|
| parameters, `struct` | object with the field names. One `struct` parameter is the body itself |
| `Int`, `Float64` | number. `Decimal.from_float(x, 1)` makes `7.5` exact, or `None` |
| `Decimal53(2)` | text with all its decimals: `"7.50"` |
| a type whose variants have no values | text: `"Paid"` |
| other variants | `{"tag":"Paid","value":3}`, `{"tag":"Move","values":[1,2]}` or `{"tag":"Sent","by":"Ann"}` |
| `Option` | `null` or the value itself. A missing field is `None`. `Option(Option(a))` has tags: `{"tag":"Some","value":null}` |
| `Map`, `Set`, `Unit` | `[["a",1],["b",2]]`, `[1,2]`, `null` |

An error is `{"error":{"kind":"App.Api.ItemErr.Missing","message":…,"details":…}}`. A body that does not fit gets 422 and `{"error":"DecodeError","issues":[{"kind":…,"message":…,"path":["temperature"]}]}`. `tautc openapi <proj>` describes all routes.

## Server Implementation (`realm server`, `Server.tt`)
```taut
@auth_verifier(Api.Session)
pub fn verify_session(tok: Text) -> Api.UserPrincipal fails Api.Unauthorized = ...

pub remote fn create_item(user: Api.UserPrincipal, input: Api.CreateItem) -> Api.Item
  fails { Api.ItemErr, Api.Unauthorized }
= ...
```
- **Compiler-Emitted Exports (`Server.mjs` & `.d.mts`):**
  - `__tautHttpRoutes`: frozen route descriptors (with `isStream: true` for `Stream(r, T)` endpoints).
  - `__tautAuthVerifiers`: frozen map of `@auth_verifier(...)` functions.
- **Hand-Written JS SSE Convention (`__tautSseRoutes`):** Not emitted by `tautc`; `_taut_http_server.mjs` (`serveModules`) ALSO mounts optional hand-written `export const __tautSseRoutes = [...]` from JS modules (setting `sse: true, isStream: true`).

## Server Runner (`Std.HttpServer` / `_taut_http_server.mjs`)
- `Std.HttpServer.serve_modules` mounts HTTP/SSE with path containment, static files, SPA fallback, health, protected metrics and graceful drain. Export `taut_get_routes() -> Array(Std.HttpServer.GetRoute)` for server-rendered apps (`App`), public pages (`Page`), files on the disk such as uploads (`File`) and text downloads (`Raw`). See `tautc docs recipe.ssr`.
- **Uploads:** a `remote fn` without an `http` route may take `Std.File.File` values. `Std.Host.ServerFile.read(file, max_bytes:)` and `save(file, path:)` get the contents during the call. `ServeOptions.upload_limits` bounds count and size.
- **Signing in:** `Std.Host.Password` (scrypt) and `Std.Host.Session` (cookie, key in your table) work in a `remote fn`, a page handler and an `@auth_verifier`. See `tautc docs recipe.auth`.
- **JS Host:** `serveModules`, `createTautHttpServer`, `createHttpHandler`, `createSseResponse`, `serveHttp`, `parseMultipartStream`.

In the browser: `Std.Http.get(…, decode: Row.schema, …)` in `with_layer(Std.Host.ClientHttp.LiveHttp, …)`. Fields that `Row` lacks are ignored.

## Outbound HTTP (`Std.HttpClient`, `realm server`)
- SSRF-protected by default (blocks private/loopback/metadata IPs, non-HTTP(S), bad redirects); bounded `Core.Bytes` bodies, per-attempt/total deadlines, `Retry-After`, `OpKey` idempotency, `TracePropagation`.
- OpenAPI 3.1: `tautc openapi <proj>` (export) | `tautc tool path taut-import-openapi` (import).

Share a single `Std.HttpClient.new_breaker(cfg: cfg)` handle across requests to an upstream. Reconfigure only while idle.
