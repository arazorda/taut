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
- **Status:** `resolved` — `std.crypto.sha256` / `std.crypto.Sha256` exists in `std/crypto/sha256.blood`
- **Blood Version:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)`
- **OS:** macOS (darwin)
- **Location in `taut`:** `compiler/pkg/taut_base/src/hash.blood`
- **Minimal Standalone Reproducer:**
  - `std.hash` provides BLAKE3, `Xxh64`, `WyHash`, `Fnv64`, and `crc32c`, but no SHA-256.
- **Workaround Applied:** Implemented a pure-Blood FIPS 180-4 SHA-256 in `compiler/pkg/taut_base/src/hash.blood` (verified against NIST vectors and Node/Bun `crypto.createHash('sha256')` in `compiler/tests/diff_numerics.ts`). BLAKE3 is used for internal `.tmi` cache fingerprints.

### BI-003: `if ... { s[a..b] } else { s.clone() }` rejected as `unsupported ownership` pointing at `s.clone()`
- **Kind:** `bug` / `workaround`
- **Status:** `upstreamed` — https://github.com/anomalyco/blood/issues/7331
- **Blood Version:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)`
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
- **Command & Observed Output:**
  ```text
  $ blood load . && blood check
  [access] unsupported ownership: a value that is kept (stored, returned or moved on) must be owned, and copies are stated, never implicit: write `.clone()` where it is kept, `move x` if the caller gives it up, or return `-> view T` to hand back the parameter itself (bi003:bi003.f) at src/main.blood:10:9 (expr 21)
    --> src/main.blood:10:9
     |
  10 |         s.clone()
  error: 1 definition(s) refused
  ```
  (Even though `.clone()` is explicitly written on `s.clone()`, Blood reports `unsupported ownership` on the `else` branch — likely caused by the `then` branch slicing `s[2u64..s.len()]` in the tail `if` expression.)
- **Workaround Applied:** Skipped leading `./` (or `.\`) directly in the byte-copying loop in `normalize_rel_path`, avoiding the `if` slice/clone return completely (and saving an allocation).

### BI-004: `[lower] unsupported construct: write_shape` when calling `.to_u64()` directly on `view u32`
- **Kind:** `bug`
- **Status:** `fixed` upstream on `dev` — duplicate of https://github.com/anomalyco/blood/issues/645, fixed in PR `#6494` (`92c892c7`)
- **Blood Version:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)`
- **OS:** macOS (Darwin 27.0.0 arm64)
- **Location in `taut`:** `compiler/pkg/taut_typecheck/src/check_decls.blood` (7 `Map.get_view` `Option.Some(v)` sites)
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
- **Command & Observed Output:**
  ```text
  $ blood check
  [lower] unsupported construct: write_shape (bi004:bi004.repro) at repro.blood:5:27 (expr 4)
   --> repro.blood:5:27
    |
  5 |         Option.Some(v) => v.to_u64(),
  error: 1 definition(s) refused
  ```
- **Workaround Applied:** Materialized the primitive copy first via `v.to_owned().to_u64()`.

### BI-005: `blood profile --static` undercounts aarch64 multi-page stack probes
- **Kind:** `bug` / `ergonomics`
- **Status:** `upstreamed` — https://github.com/anomalyco/blood/issues/7330
- **Blood Version:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)`
- **OS:** macOS (Darwin 27.0.1 arm64)
- **Location in `taut`:** `compiler/pkg/taut_js/src/emit_expr.blood` (`emit_expr_js`), `compiler/pkg/taut_interp/src/eval.blood` (`Interp.eval_expr`)
- **Minimal Standalone Reproducer:**
  - Run `blood profile --static` on functions whose aarch64 prologue emits multi-page stack probes (e.g., `emit_expr_js` or `Interp.eval_expr`), and compare the reported frame bytes against the actual emitted assembly prologue / runtime stack overflow point.
- **Command & Observed Output:**
  - `blood profile --static` reported `4192 B` for `emit_expr_js` vs actual `7328 B` emitted prologue, and `0 B` for `Interp.eval_expr` vs actual `8528 B` frame (which caused `SIGSEGV` at `sum_nt(500)`).
- **Workaround Applied:** Outlined cold `match` arms into `@inline(never)` helpers (mitigating `anomalyco/blood#4200`) and added an explicit `MAX_EVAL_DEPTH` recursion-depth guard in `Interp.eval_expr` trapping cleanly before hitting the OS stack guard.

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
