# Auditing, Diffing & Querying

Inspect what an AI-authored change *actually does* — contracts, wire ABIs, UI interactions, and bundle costs — in seconds.

## 1. Auditing & Behavioral Diffs (`tautc audit`)
- **What happens when clicked? (`--interactions` & `--witnesses`):**
  ```sh
  tautc audit --interactions               # maps every interactive UI element -> UiMsg -> state/cmd
  tautc audit --witnesses                  # View Witness Tables (static a11y, content-model, handlers)
  ```
- **UI State Filmstrip (`--filmstrip`):**
  ```sh
  tautc audit --filmstrip                  # reachable UI states & transitions
  tautc audit --filmstrip --diff main      # highlights added/changed/removed UI states vs base
  ```
- **Separated Semantic Diff (`--separated` & `--ci --diff`):**
  ```sh
  tautc audit --separated --diff main      # separates pure refactors from contract/ABI changes
  tautc audit --ci --diff main --json      # CI gate: fails on weakened specs, wire breaks, new assumes
  ```
  `--diff` checks:
  1. Structural AST findings (new `assume`, `foreign fn`, `Secret.expose`, realm crossings)
  2. Wire ABI compatibility (removed fields, renamed tags, narrowed types on `remote fn` / `pub export fn`)
  3. Z3 semantic contract diff (proves whether `requires` tightened or `ensures` weakened)

## 2. Inspecting Your Own Project (`tautc query`)
Use `tautc query` for **your project's** symbols (use `tautc docs` for stdlib, packages, runtime, recipes):
```sh
tautc query transfer                     # matching project decls (full multiline signatures)
tautc query --emitted                    # emitted JS exports (<view>Ssr, <view>Block, __tautHttpRoutes)
tautc query --lowered App.Ledger         # inspect lowered Core IR
tautc query --cost App.Ledger.transfer   # estimated gzip/erasure/check-elimination cost
tautc query transfer --json              # machine-readable JSON output
```

## 3. DevTools & MCP Server (`taut-devtools`)
`tautc tool path taut-devtools` ships two zero-React tools:
1. **`mcp_server.mjs`:** Stdio JSON-RPC 2.0 MCP server (Content-Length & NDJSON, Bun & Node) exposing CLI-backed tools:
   - `taut_discover`, `taut_docs` (work with NO project directory!)
   - `taut_query` (project symbols & `--emitted`)
   - Compiler audit, verification, and trace tools
2. **`trace_inspector.mjs`:** Interactive trace & DPOR simulation counterexample inspector.

## 4. Lockfiles (`tautc lock`)
```sh
tautc lock --deps --check                # verify vendored package SHA-256 digests in taut.lock
tautc lock --contracts --check           # verify pinned contract lockfile against drift
```
