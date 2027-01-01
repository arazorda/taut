# FFI, Boundary Validation & Host Glue

Use `foreign npm` to call browser APIs or JS/npm libraries from Taut with explicit capability tracking, async cancellation metadata, and boundary validation.

## 1. Declaring `foreign npm` & `foreign fn`
```taut
module App.HostClipboard
realm client

import Core.Outcome

foreign npm "./clipboard_host.mjs" as ClipboardRt

foreign fn ClipboardRt.write_text_raw(
  value: Text,
) -> Bool
  uses { Host, Async }
  via Promise
  cancel none
  access write
  idempotent true
```
- **Required metadata on `foreign fn`:**
  - `uses { Host }` (add `Async` + `via Promise` for async JS functions)
  - `cancel none | abort_signal` (whether the JS function honors an `AbortSignal`)
  - `access read | write` and `idempotent true | false`
- **Trust & Realm:**
  - Put browser FFI (`navigator.*`, DOM APIs) in `realm client` and Node/Bun FFI (`node:*`, DB drivers) in `realm server`.
  - Any function calling a `foreign fn` is tracked as `ProvedModulo` and names the assumption (never bare `Proved`).
  - Keep domain logic pure (`uses {}`) and push `foreign fn` to thin edge modules.

## 2. Boundary Validation Rules
- **Hostile-JS ingress:** Every `pub export fn`, `pub view`, and `remote fn` auto-validates JS arguments (rejects `NaN`, `-0`, precision loss, `Proxy`, `__proto__`, sparse arrays, lone surrogates, >32 MiB payloads).
- **Validating untrusted foreign returns:** Return primitive/JSON strings or `Outcome`-encoded structs from JS glue and decode via `Json.parse(MyType.schema, raw)`, which gives `None` for text that does not match (`Json.decode_string` stops the program instead), or a Taut parser into a `domain` / `opaque` type.
- **Secrets across FFI:** Unwrap `Secret(Text)` ONLY at the audited call site with `Secret.expose(tok)` — never return secrets into logs or client realms.

## 3. Custom clipboard adapter (for built-in access use `Std.Clipboard`)
`clipboard_host.mjs` (thin, hostile-browser-safe host glue):
```js
export async function write_text_raw(value) {
  try {
    if (!globalThis.navigator?.clipboard?.writeText) return false;
    await globalThis.navigator.clipboard.writeText(String(value));
    return true;
  } catch {
    return false;
  }
}
```
Taut wrapper (`src/App/HostClipboard.tt`):
```taut
pub fn copy_to_clipboard(value: Text) -> Outcome(Unit, Text)
  uses { Host, Async }
= if ClipboardRt.write_text_raw(value: value).await {
    Ok(())
  } else {
    Fail("Clipboard unavailable or permission denied")
  }
```
See `tautc docs recipe.ffi` for full read/write + `SimClipboard` test layer pattern!
