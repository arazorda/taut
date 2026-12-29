# `packages/taut-import-openapi`

Zero-dependency OpenAPI 3.1 and GraphQL client code generators for Taut following **RFC-0001 §6.2 & Decision D4**: plain `.tt` modules built directly on top of `Std.Http` with **zero new language syntax** (no `foreign remote fn`).

## Generators

### 1. OpenAPI 3.1 -> Taut (`import_openapi.mjs`)

Parses any OpenAPI 3.1 JSON specification (including specs emitted directly by `tautc __openapi`) and emits `tautc fmt --check` & `tautc check`-clean `.tt` code containing:
- `pub domain`s for integer ranges (`minimum`/`maximum`) and scaled decimals (`x-taut-decimal-scale`)
- `@derive(Schema) pub opaque type`s for bounded strings (`minLength`/`maxLength`) and nominal opaques
- `pub struct`s for object schemas, `pub type` ADTs for string enums & tagged `oneOf` unions, and `pub error` ADTs for non-2xx HTTP status mappings
- Typed `Std.Http` client functions (`get` / `post` / `put` / `patch` / `delete`) with mandatory `idempotency_key: Core.Option.Option(Std.Ui.OpKey.OpKey)` on non-idempotent POSTs, exhaustive `Std.Http.HttpError(ApiError)`, and `timeout_ms: Int`

```sh
node packages/taut-import-openapi/import_openapi.mjs openapi.json --module Store.Client --out src/Store/Client.tt
```

### 2. GraphQL SDL + Operations -> Taut (`import_graphql.mjs`)

Parses GraphQL SDL schemas (`type`, `input`, `enum`, `scalar`, `interface`, `union`, `!`, `[T]`) and typed `query`/`mutation` documents, generating `tautc fmt --check` & `tautc check`-clean `.tt` modules over `Std.Http.post` that preserve GraphQL **partial data + field errors** explicitly via:

```taut
pub struct GqlResponse(a) {
  data: Option(a),
  errors: Array(GqlFieldError),
}
```

```sh
node packages/taut-import-openapi/import_graphql.mjs \
  --schema schema.graphql \
  --query queries.graphql \
  --module Blog.Graphql \
  --out src/Blog/Graphql.tt
```
