# `taut-os`

First-party Tier-2 package (`0` npm dependencies, `0 B` compiler/stdlib tax) providing capability-scoped, `RootDir`-jailed OS primitives and deterministic simulation layers (`--sim`).

## Installation (`taut.toml`)

```toml
[dependencies]
taut-os = { path = "../packages/taut-os", version = "0.1.0" }
```

## Modules

- **`TautOs.Path`** (`level L3`, `realm shared`, `uses {}`, 100% bare Z3 `Proved`) — Pure lexical path validation and normalization (`is_traversing`, `normalize_scalars`, `validate_rel`, `join_safe`, `basename`, `extname`, `normalize_segments`) rejecting `..`, leading `/`, NUL bytes, Windows drive letters, and backslashes.
- **`TautOs.PathText`** (`level L1`, `realm shared`, `uses {}`) — Zero-logic `Text` facade delegating directly to Z3-proved `TautOs.Path`.
- **`TautOs.Fs`** (`level L1`, `realm server`) — Capability-scoped opaque `RootDir` handles with defense-in-depth lexical + runtime component-by-component `realpath`/`lstat` containment checks (`LiveFs` with `uses { Host }`, rejecting `../../etc/passwd` AND symlink escapes with `FsError.PathEscape`) plus pure in-memory deterministic `SimFs` (`uses {}`).
- **`TautOs.Process`** (`level L1`, `realm server`) — Safe subprocess spawning requiring `StaticText` executables and `Array(ShellArg)` arguments (`shell: false`, zero shell interpolation), bounded stdout/stderr byte capture, timeout + `Scope(r)` abort termination (`SIGTERM` -> grace -> `SIGKILL`), plus deterministic `SimProcess` (`uses {}`).
- **`TautOs.Kv`** (`level L1`, `realm server`) — Abstract `cap Kv` (`get`, `set` with optional TTL, `delete`, `cas` compare-and-swap) with virtual-clock TTL-aware `MemoryKv` / `SimKv` (`uses { Std.Clock.Clock }`) and `RootDir`-jailed `FileKv` over `TautOs.Fs`.

## Runtime Shim

`runtime/taut_os.mjs` (and `runtime/taut_os.d.ts`) provides the zero-npm-dependency Node/Bun host implementation imported as `"../taut_os.mjs"` by `TautOs.Fs` and `TautOs.Process`.

## Verification

```sh
tautc fmt --check packages/taut-os
tautc check packages/taut-os
tautc verify --ci --no-cache packages/taut-os
```
