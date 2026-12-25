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
- **Status:** `open`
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
- **Status:** `open`
- **Blood Version:** `blood 0.0.22 (#609f4152, store vintage #97d9c993)`
- **OS:** macOS (darwin)
- **Location in `taut`:** `compiler/pkg/taut_base/src/hash.blood`
- **Minimal Standalone Reproducer:**
  - `std.hash` provides BLAKE3, `Xxh64`, `WyHash`, `Fnv64`, and `crc32c`, but no SHA-256.
- **Workaround Applied:** Implemented a pure-Blood FIPS 180-4 SHA-256 in `compiler/pkg/taut_base/src/hash.blood` (verified against NIST vectors and Node/Bun `crypto.createHash('sha256')` in `compiler/tests/diff_numerics.ts`). BLAKE3 is used for internal `.tmi` cache fingerprints.
