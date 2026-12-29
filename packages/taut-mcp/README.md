# `taut-mcp`

Zero-compiler-tax Tier-2 first-party package for **typed, schema-validated Model Context Protocol (MCP) JSON-RPC 2.0 servers & clients** (`level L1`, `realm server`, `0` npm deps, `0 B` added to `tautc` or `std/`).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-ai = { path = "../packages/taut-ai", version = "0.1.0" }
taut-mcp = { path = "../packages/taut-mcp", version = "0.1.0" }
```

## Modules

- **`TautMcp.Schema`** (`level L1`, `realm server`):
  - Typed `<Type>.schema` wire codecs (`encode_typed`, `decode_typed`), JSON Schema generator (`render_json_schema`), concrete ingress caps (`default_ingress_caps`, `check_ingress_size`), and `Secret(a)` redaction helpers (`redaction_placeholder`, `is_sensitive_key`, `redact_field_value`).
- **`TautMcp.Protocol`** (`level L1`, `realm server`):
  - MCP JSON-RPC 2.0 protocol types (`2024-11-05`), tool policy classification bridged directly to `TautAi.Guard.ToolKind` (`ReadOnly` vs `Mutating`/`HighRisk`), L3-guarded dispatch (`dispatch_guarded_tool_call`), and Content-Length / JSONL framing helpers.
- **`TautMcp.Client`** (`level L1`, `realm server`):
  - Typed MCP JSON-RPC 2.0 HTTP client over `Std.Http.HttpClient` with `<Type>.schema` request/response codecs and isolated `Secret(Text)` bearer header handling.
- **`runtime/taut_mcp.mjs` + `runtime/taut_mcp.d.ts`**:
  - Zero-dependency ESM runtime providing bounded JSON parsing, JSON Schema generation, live `<Type>.schema._decode` validation, `Secret(a)` redaction, fail-closed `TautAi` approval gating with mandatory `OpKey`, auto-detecting Content-Length & JSONL stdio framing, and Fetch-standard HTTP JSON-RPC 2.0 server & client transports.

## Verification

```sh
tautc fmt --check packages/taut-mcp
tautc check packages/taut-mcp
```
