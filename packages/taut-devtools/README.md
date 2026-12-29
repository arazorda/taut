# `packages/taut-devtools`

Self-contained, zero-dependency (**`0 B` React**) DevTools Trace & Interaction Inspector and Model Context Protocol (MCP) JSON-RPC 2.0 server backed directly by the native `tautc` compiler.

## Components

### 1. MCP JSON-RPC 2.0 Trace & Audit Server (`mcp_server.mjs`)

Runs over stdio in **both** Content-Length framed (`Content-Length: N\r\n\r\n<json>`) and newline-delimited JSON-RPC (`<json>\n`) modes identically on **Bun (`1.4.5+`)** and **Node (`v26+`)**.

```sh
node packages/taut-devtools/mcp_server.mjs --bin /path/to/tautc
# or
TAUTC_BIN=/path/to/tautc bun packages/taut-devtools/mcp_server.mjs
```

Exposed MCP tools (`tools/list` / `tools/call`):
- `taut_audit_interactions` — runs `tautc audit --interactions --json <project>` and returns the structured Action-to-Outcome decision table (`control -> UiMsg -> Machine -> Cmd -> HTTP Route -> [L3 Proved]/[Assumed]`).
- `taut_audit_filmstrip` — runs `tautc audit --filmstrip --json <project>` and returns all reachable state variants with SPEC §4.2 witnesses, permitted controls/UiMsgs, emitted commands, disabled controls, and hidden controls.
- `taut_query_cost` — runs `tautc query <target> --cost --json <project>` and returns per-module/runtime raw & gzipped byte breakdown (`react_bytes: 0`) and SSR/DOM region classifications.
- `taut_verify_summary` — runs `tautc verify --ci --json <project>` and returns proof verdicts, function counts, and Z3 VC counts.
- `taut_audit_diff` — runs `tautc audit --diff <base> --separated --filmstrip --json <head>` and returns the conservative verdict plus `Changed`, `Established Unchanged`, `Still Requires Review`, and before/after filmstrip diff.

### 2. Zero-React Trace & Interaction Inspector (`trace_inspector.mjs`)

Pure DOM / Direct Block-DOM inspector UI with **`0 B` React** and strict XSS escaping (`textContent` for live DOM updates + single-pass `escapeScriptJson` for `<script type="application/json">` embedding):

```js
import { createTraceInspector, renderInspectorHtml } from "./trace_inspector.mjs";

const inspector = createTraceInspector({
  rootEl: document.getElementById("root"),
  interactions,
  filmstrip,
  cost,
  snapshots: [
    { rev: 0, msg: "<init>", dirtyMask: 0, state: { tag: "Ready" }, cmds: [] },
    { rev: 1, msg: "PayPressed", dirtyMask: 1, state: { tag: "Sending" }, cmds: ["Submit"] },
  ],
});

inspector.stepBack();
inspector.stepForward();
```
