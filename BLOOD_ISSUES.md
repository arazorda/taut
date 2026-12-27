# Blood `0.0.22+` Issues & Workarounds Log

Track every suspected compiler bug, stdlib gap/defect, ergonomics issue, or workaround encountered while building `tautc` in stock **Blood `0.0.22+`**.

> **Policy:** Do **not** file external GitHub issues on `anomalyco/blood` unilaterally. Log findings here and tag `[blood-bug]` or `[blood-workaround]` on the board for review.

## Entry Template

```markdown
### BI-XXX: <Concise title>
- **Kind:** `bug` | `stdlib` | `workaround` | `ergonomics`
- **Status:** `open` | `upstreamed` | `fixed`
- **Blood Version:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)`
- **OS:** macOS (darwin)
- **Location in `taut`:** `compiler/pkg/...:line`
- **Minimal Standalone Reproducer:**
  ```blood
  // minimal .blood snippet
  ```
- **Command & Observed Output:**
  ```text
  $ blood ...
  ...
  ```
- **Workaround Applied:** ...
```

---

## Logged Entries

### BI-001: `std.SecureMap.new()` requires `std.sys.Random` with no deterministic-seed constructor for pure compiler passes
- **Kind:** `stdlib` / `workaround`
- **Status:** `resolved` — `std.SecureMap.with_key(std.crypto.SipKey.from_bytes([...]))` exists in stock Blood `0.0.22` with zero effects
- **Blood Version:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)`
- **OS:** macOS (darwin)
- **Location in `taut`:** `compiler/pkg/taut_base/src/intern.blood:17-24`
- **Minimal Standalone Reproducer:**
  ```blood
  pub fn pure_map() -> std.SecureMap<str, u32> {
      std.SecureMap.new()
  }
  ```
- **Command & Observed Output:**
  - Constructing `std.SecureMap<str, u32>` requires `needs { std.sys.Random }`, which infects pure/deterministic compiler passes (`taut_base`, `taut_syntax`, `taut_typecheck`) with an ambient effect.
- **Workaround Applied:** Backed `Interner` with `std.Map<str, u32>` (zero effect requirements, deterministic iteration) until a deterministic seeded `SecureMap` constructor or non-effectful SipHash/KeyedMap API exists.

### BI-002: `std.hash` lacks SHA-256 (required for `taut.contracts.lock` parity)
- **Kind:** `stdlib`
- **Status:** `resolved & cleaned up` — `taut_base/src/hash.blood` now wraps `std.crypto.sha256` directly on `blood 0.0.25` (Commit 141)
- **Blood Version:** `blood 0.0.22` (resolved on `blood 0.0.25 (store vintage #e480e909)`)
- **OS:** macOS (darwin)
- **Location in `taut`:** `compiler/pkg/taut_base/src/hash.blood`
- **Minimal Standalone Reproducer:**
  - `std.hash` provides BLAKE3, `Xxh64`, `WyHash`, `Fnv64`, and `crc32c`, while SHA-256 lives in `std.crypto.sha256` (`pub fn sha256(data: [u8]) -> [u8; 32]`, pure: zero `needs`, zero `fails`).
- **Resolution Applied:** Replaced ~133 lines of hand-rolled FIPS 180-4 SHA-256 in `compiler/pkg/taut_base/src/hash.blood` with thin wrappers over `std.crypto.sha256` (`sha256_bytes`, `sha256_hex`), verified against NIST and Node/Bun vectors. BLAKE3 is used for internal `.tmi` cache fingerprints.

### BI-003: `if ... { s[a..b] } else { s.clone() }` rejected as `unsupported ownership` pointing at `s.clone()`
- **Kind:** `bug` / `workaround`
- **Status:** `upstreamed` — https://github.com/anomalyco/blood/issues/7331 (**still reproduces on `blood 0.0.25 (store vintage #e480e909)`**)
- **Blood Version:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` / re-verified on `blood 0.0.25 (store vintage #e480e909)`
- **OS:** macOS (Darwin 27.0.0 arm64)
- **Location in `taut`:** `compiler/pkg/taut_core/src/module_graph.blood:102-119` (`normalize_rel_path`)
- **Minimal Standalone Reproducer:**
  ```blood
  namespace bi003

  pub fn f(p: view str) -> str {
      let out = std.bytes.Bytes.new()
      out.push_bytes(p)
      let s: str = try { out.to_str()? } catch { std.Malformed { .. } => "" }
      if s.starts_with("./") {
          s[2u64..s.len()]
      } else {
          s.clone()
      }
  }
  ```
- **Command & Observed Output (re-verified on `blood 0.0.25`):**
  ```text
  $ blood check
  [access] unsupported ownership: a value that is kept (stored, returned or moved on) must be owned, and copies are stated, never implicit: write `.clone()` where it is kept, `move x` if the caller gives it up, or return `-> view T` to hand back the parameter itself (bi003:bi003.f) at src/main.blood:9:9 (expr 21)
   --> src/main.blood:9:9
    |
  9 |         s.clone()
  error: 1 definition(s) refused
  ```
  (Even though `.clone()` is explicitly written on `s.clone()`, Blood reports `unsupported ownership` on the `else` branch — likely caused by the `then` branch slicing `s[2u64..s.len()]` in the tail `if` expression.)
- **Workaround Applied:** Keeping the byte-copying loop in `normalize_rel_path` that skips leading `./` (or `.\`), avoiding the `if` slice/clone return completely (and saving an allocation).

### BI-004: `[lower] unsupported construct: write_shape` when calling `.to_u64()` directly on `view u32`
- **Kind:** `bug`
- **Status:** `fixed in 0.0.25 & cleaned up` — duplicate of https://github.com/anomalyco/blood/issues/645 (PR `#6494`, `92c892c7`); all **`195`** `.to_owned().to_*` workarounds removed across `compiler/pkg/` in Commit 141
- **Blood Version:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` (fixed in `blood 0.0.25 (store vintage #e480e909)`)
- **OS:** macOS (Darwin 27.0.0 arm64)
- **Location in `taut`:** `compiler/pkg/{taut_js, taut_interp, taut_typecheck, taut_verify}/src/*.blood` (`89` in `taut_js`/`taut_interp`, `106` in `taut_typecheck`/`taut_verify` = `195` total)
- **Minimal Standalone Reproducer:**
  ```blood
  namespace bi004

  pub fn repro(m: std.Map<str, u32>, k: view str) -> u64 {
      match m.get_view(k) {
          Option.Some(v) => v.to_u64(),
          Option.None => 0u64,
      }
  }
  ```
- **Command & Observed Output (on `0.0.22`, fixed on `0.0.25`):**
  ```text
  $ blood check
  [lower] unsupported construct: write_shape (bi004:bi004.repro) at repro.blood:5:27 (expr 4)
   --> repro.blood:5:27
    |
  5 |         Option.Some(v) => v.to_u64(),
  error: 1 definition(s) refused
  ```
- **Resolution Applied:** Removed all `195` `v.to_owned().to_*` workarounds (`0` remaining across `compiler/pkg/`), calling `v.to_u64()` / `v.to_u32()` / `v.to_i64()` directly on `view` primitives under `blood 0.0.25`.

### BI-005: `blood profile --static` undercounts aarch64 multi-page stack probes
- **Kind:** `bug` / `ergonomics`
- **Status:** `fixed in 0.0.25` (upstream closed `2026-12-27`: https://github.com/anomalyco/blood/issues/7330); note exact `0.0.25` reading below
- **Blood Version:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)` / re-checked on `blood 0.0.25 (store vintage #e480e909)`
- **OS:** macOS (Darwin 27.0.1 arm64)
- **Location in `taut`:** `compiler/pkg/taut_js/src/emit_expr.blood` (`emit_expr_js`), `compiler/pkg/taut_interp/src/eval.blood` (`Interp.eval_expr`)
- **Minimal Standalone Reproducer:**
  - Run `blood profile --static --release taut_driver.main --fn "emit_expr_js"` and `--fn "eval_expr"`.
- **Command & Observed Output (measured on `blood 0.0.25 (store vintage #e480e909)`):**
  - `taut_js.emit_expr_js_inner`: `209,444 B`, `frame=0B`, `spills=7767`, `traps=365` (still reports `frame=0B` for the multi-page outlined body in `0.0.25`!).
  - `taut_js.emit_expr_js_seq_into_ho`: `6,368 B`, `frame=688B`.
  - `taut_js.emit_expr_js`: `320 B`, `frame=64B`.
  - `taut_interp.Interp.eval_expr_inner`: `8,276 B`, `frame=0B`, `spills=135`, `traps=30` (still reports `frame=0B` in `0.0.25`!).
  - `taut_interp.Interp.eval_expr`: `896 B`, `frame=208B`.
  - (Previously on `0.0.22`: `emit_expr_js` reported `4192 B` vs `7328 B` actual prologue, and `Interp.eval_expr` reported `0 B` vs `8528 B` actual frame.)
- **Workaround Applied:** Keeping `@inline(never)` cold-arm helpers (mitigating `anomalyco/blood#4200`) and explicit `MAX_EVAL_DEPTH` recursion-depth guard in `Interp.eval_expr`.

### BI-006: `blood profile --release <target> --fn ... --asm -- --version` rejects flags after `--`
- **Kind:** `bug` / `ergonomics`
- **Status:** `wont-file` — intended behavior for static `--asm`/`--static` modes; tracked in https://github.com/anomalyco/blood/issues/6997
- **Blood Version:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)`
- **OS:** macOS (Darwin 27.0.1 arm64)
- **Location in `taut`:** CLI invocation of `blood profile`
- **Minimal Standalone Reproducer:**
  ```text
  $ blood profile --release taut_driver.main --fn <fn> --asm -- --version
  ```
- **Command & Observed Output:**
  - Despite `blood profile`'s usage documenting `[-- ARGS...]`, flags placed after `--` are rejected by the CLI option parser.
- **Workaround Applied:** Verified release binary behavior directly against the compiled executable outside `blood profile`, and avoided passing `--`-prefixed flags after `--` when invoking `blood profile`.

### BI-007: Scoped workspace `blood check` / `blood test` loading
- **Kind:** `ergonomics` / `tooling`
- **Status:** `upstreamed` — https://github.com/anomalyco/blood/issues/9515
- **Blood Version:** `blood 0.0.25 (store vintage #e480e909)`
- **OS:** macOS (darwin arm64)
- **Location in `taut`:** Multi-agent parallel package checks/tests in `compiler/`
- **Observed Behavior:** Even when invoking `blood test -k "pkg."` or passing specific package directories, workspace loading checks all packages in the workspace — so an unrelated in-flight edit in one package can block `blood test` in another package during parallel development.
- **Workaround Applied:** Coordinate package load cleanliness across parallel swarm workers when running workspace-scoped `blood test`.

### BI-008: `std.Map` / `std.Set` single-lookup upsert and `.clear()`
- **Kind:** `stdlib` / `ergonomics`
- **Status:** `upstreamed` — https://github.com/anomalyco/blood/issues/9514
- **Blood Version:** `blood 0.0.25 (store vintage #e480e909)`
- **OS:** macOS (darwin arm64)
- **Location in `taut`:** Hot symbol/memo maps across `taut_typecheck`, `taut_audit`, `taut_js`, `taut_verify`
- **Observed Behavior:** Updating counters or memo entries currently requires separate `get_view` + `insert` lookups, and resetting reusable maps/sets lacks a single `.clear()` helper.
- **Workaround Applied:** Use explicit `get_view` + `insert` pairs and allocate fresh `std.Map.new()` / `std.Set.new()` instances when resetting.
