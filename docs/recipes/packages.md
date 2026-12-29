# Recipe: Adding Official Packages & Standalone JS Tools

All 19 official Taut packages and 2 JS CLI tools ship offline with your Taut SDK (`0` npm dependencies).

## 1. Vendor Official Taut Packages (`tautc add`)
```sh
# Install one or more packages into .taut/vendor/<pkg> and update taut.toml + taut.lock
tautc add taut-money taut-ui-kit taut-local

# Preview without writing files
tautc add taut-mcp --dry-run

# Transitive sibling deps are resolved automatically:
# `tautc add taut-mcp` vendors BOTH `.taut/vendor/taut-ai` and `.taut/vendor/taut-mcp`!
tautc add taut-mcp
```

Verify lockfile integrity in CI:
```sh
tautc lock --deps --check
tautc check --locked
```

## 2. Import & Use Vendored Modules (`src/App/SplitBill.tt` — Taut)
```taut
module App.SplitBill
level L3
realm shared

import Money.Allocate
import UiKit.Dialog

pub fn split_bill_cents(total_cents: Int, diners: Int) -> Array(Int)
  requires total_cents >= 0 && total_cents <= 1_000_000_000
  requires diners >= 1 && diners <= 100
= Money.Allocate.split_even(total: total_cents, parts: diners)

pub fn open_confirm_modal(state: UiKit.Dialog.DialogState) -> UiKit.Dialog.DialogState
= UiKit.Dialog.transition(state, UiKit.Dialog.DialogMsg.OpenFrom("confirm-btn"))
```

## 3. Standalone JS CLI Tools (`tautc tool path`)
Two official tools are standalone JS entrypoints (no `taut.toml` dependency needed):

### A. `taut-devtools` (MCP Server & Trace Inspector)
```sh
DEVTOOLS="$(tautc tool path taut-devtools)"

# Run the MCP JSON-RPC 2.0 server for Claude / Codex / Cursor / Antigravity:
node "$DEVTOOLS/mcp_server.mjs" --bin "$(which tautc)"

# Inspect a DPOR simulation trace:
node "$DEVTOOLS/trace_inspector.mjs" --help
```

### B. `taut-import-openapi` (OpenAPI 3.1 & GraphQL -> Taut Client Generator)
```sh
IMPORTER="$(tautc tool path taut-import-openapi)"

# Export your own Taut project's OpenAPI 3.1 spec:
tautc openapi . > openapi.json

# Generate a clean, checked .tt Std.Http client from any OpenAPI 3.1 spec:
node "$IMPORTER/import_openapi.mjs" openapi.json --module App.ExternalApi --out src/App/ExternalApi.tt

# Or from a GraphQL SDL schema:
node "$IMPORTER/import_graphql.mjs" schema.graphql --module App.GqlApi --out src/App/GqlApi.tt
```

### C. `taut-sql-check` (Honest External SQLite DDL & Query Verifier)
```sh
tautc add taut-sql-check
tautc check --emit-sql-manifest sql-manifest.json
node .taut/vendor/taut-sql-check/bin/taut-sql-check.mjs sql-manifest.json
```
