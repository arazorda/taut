# Recipe: FFI & Browser `navigator.clipboard` Adapter

For plain text in a secure context, import `Std.Clipboard` in `realm client` and call `Clipboard.write_text(value: text).await` or `Clipboard.read_text().await`. Both return an Outcome. Use the following custom adapter when you need a simulated capability.

## 1. Thin Browser Host Glue (`src/App/clipboard_host.mjs` — JS)
```js
// Never throw raw DOMExceptions across the boundary; return structured booleans/results.
export async function write_text_raw(value) {
  try {
    if (!globalThis.navigator?.clipboard?.writeText) return false;
    await globalThis.navigator.clipboard.writeText(String(value));
    return true;
  } catch {
    return false;
  }
}

export async function read_text_raw() {
  try {
    if (!globalThis.navigator?.clipboard?.readText) return { ok: false, value: "" };
    const text = await globalThis.navigator.clipboard.readText();
    return { ok: true, value: String(text) };
  } catch {
    return { ok: false, value: "" };
  }
}
```

## 2. Capability-Scoped Taut Wrapper (`src/App/Clipboard.tt` — Taut)
```taut
module App.Clipboard
level L1
realm client

import Core.Outcome

struct RawReadResult {
  ok: Bool,
  value: Text,
}

foreign npm "./clipboard_host.mjs" as ClipboardRt

foreign fn ClipboardRt.write_text_raw(
  value: Text,
) -> Bool
  uses { Host, Async }
  via Promise
  cancel none
  access write
  idempotent true

foreign fn ClipboardRt.read_text_raw() -> RawReadResult
  uses { Host, Async }
  via Promise
  cancel none
  access read
  idempotent true

pub cap Clipboard {
  write_text(value: Text) -> Outcome(Unit, Text) uses { Async },
  read_text() -> Outcome(Text, Text) uses { Async },
}

pub layer LiveClipboard implements Clipboard {
  fn write_text(value: Text) -> Outcome(Unit, Text)
    uses { Host, Async }
  = if ClipboardRt.write_text_raw(value: value).await {
    Ok(())
  } else {
    Fail("Clipboard write unavailable or denied")
  }

  fn read_text() -> Outcome(Text, Text)
    uses { Host, Async }
  = {
    let res = ClipboardRt.read_text_raw().await
    if res.ok { Ok(res.value) } else { Fail("Clipboard read unavailable or denied") }
  }
}

-- Pure deterministic simulation layer (`uses {}` — zero browser I/O in tests!)
pub layer SimClipboard(buf: Ref(Text)) implements Clipboard {
  fn write_text(value: Text) -> Outcome(Unit, Text)
    uses { Async }
  = {
    Ref.set(buf, value)
    Ok(())
  }

  fn read_text() -> Outcome(Text, Text)
    uses { Async }
  = Ok(Ref.get(buf))
}
```

## 3. Rules for Any `foreign npm` Binding
- Put browser APIs in `realm client`, Node/Bun/DB drivers in `realm server`.
- Validate untrusted foreign strings/JSON immediately with `Json.decode_string` or a Taut parser into a `domain`/`opaque` type.
- Never unwrap `Secret(a)` except directly at the audited `foreign fn` call site via `Secret.expose`.
