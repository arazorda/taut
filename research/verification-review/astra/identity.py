from study import *

# Compare init alone. Keep the existing intent and state representations.
dom = (root / "examples/checkout/src/Checkout/Domain.tt").read_text()
p = (root / "examples/checkout/src/Checkout/Payment.tt").read_text()
old_flags = p[p.index("pub struct Flags") : p.index("pub type State")]
old_init = p[p.index("pub export fn init") : p.index("-- Proof: NO UiMsg")]
new_flags = """pub struct Flags {
  intent: Checkout.Domain.Intent,
  restored_uncertain: Bool,
}

"""
new_init = """pub export fn init(
  flags: Flags,
) -> (State, Array(Cmd))
  uses {}
  ensures match outcome {
    Ok(res) => Array.len(res.1) == 0 && res.0 == if flags.restored_uncertain {
      State.Uncertain(flags.intent)
    } else {
      State.Ready(flags.intent)
    },
    Fail(_) => false,
  }
= {
  let s = if flags.restored_uncertain { State.Uncertain(flags.intent) } else { State.Ready(flags.intent) }
  (s, [])
}
"""
# Second version uses independent projection laws and disallows any other initial state.
rel = (
    new_init[: new_init.index("    Ok(res)")]
    + """    Ok(res) => Array.len(res.1) == 0 && state_intent(state: res.0) == flags.intent && match res.0 {
      State.Uncertain(_) => flags.restored_uncertain,
      State.Ready(_) => !flags.restored_uncertain,
      State.Sending(_) | State.Paid { .. } | State.Declined { .. } => false,
    },
"""
    + new_init[new_init.index("    Fail(_)") :]
)
app = (root / "examples/checkout/src/Checkout/App.tt").read_text()
line = next(l for l in app.splitlines() if "let flags = Checkout.Payment.Flags" in l)
call = """  let key = Std.Ui.OpKey.OpKey { install_id: w.install_id, seq: w.op_seq }
  let intent = Checkout.Domain.Intent { order_id: w.order_id, order_version: w.order_version, attempt: key, amount: amt }
  let flags = Checkout.Payment.Flags { intent: intent, restored_uncertain: restored_uncertain }"""


def test(label, flags, fn, site):
    # Hold the same declarations and helper facts fixed in each slice.
    pre = p[: p.index("pub export fn init")].replace(old_flags, flags)
    path = project(label, {"Checkout.Payment": pre + fn, "Checkout.Domain": dom})
    r = verify(label, path, ["init"])
    emit(
        dict(
            r,
            definition=chars(flags + fn),
            callSite=chars(site),
            sum=chars(flags + fn + site),
        )
    )


test("flat", old_flags, old_init, line)
test("nested", new_flags, new_init, call)
test("projection", new_flags, rel, call)
for field, value in [
    (
        "attempt",
        "Std.Ui.OpKey.OpKey { install_id: flags.intent.attempt.install_id, seq: 0 }",
    ),
    ("amount", "0.00d"),
]:
    bad = once(
        rel,
        "let s = if flags.restored_uncertain { State.Uncertain(flags.intent) }",
        "let wrong = Checkout.Domain.Intent { ..flags.intent, "
        + field
        + ": "
        + value
        + " }\n  let s = if flags.restored_uncertain { State.Uncertain(wrong) }",
    )
    test("projection_" + field, new_flags, bad, call)
# Exercise the actual wire adapter with a public entry for testing. Leave original L1 semantics.
boot = app[app.index("fn boot_state_from_wire") : app.index("fn init_app")].replace(
    "fn boot_state", "pub export fn boot_state"
)
adapter = """module Checkout.Boot
level L1
realm client
import Core.Decimal
import Core.Option
import Std.Ui.OpKey
import Checkout.Domain
import Checkout.Payment
"""
for label, site in [
    ("flat", line),
    ("projection", call),
    ("upstream", call.replace("seq: w.op_seq", "seq: 0")),
]:
    m = "flat" if label == "flat" else "projection"
    payment = (out / m / "src/Checkout/Payment.tt").read_text()
    path = project(
        "boot_" + label,
        {
            "Checkout.Domain": dom,
            "Checkout.Payment": payment,
            "Checkout.Boot": adapter + once(boot, line, site),
        },
    )
    build("boot_" + label, path)
    emit(verify("boot_" + label, path, ["init", "boot_state_from_wire"]))
# Restore from the real immutable order DTO and parsed amount. Bind the outer recovery rule.
wire_flags = """pub struct Flags {
  order: Checkout.Domain.OrderBootstrapWire,
  amount: Checkout.Domain.Usd,
  restored_uncertain: Bool,
}
  invariant !Text.is_empty(self.order.install_id) && self.order.op_seq >= 0

"""
wire_init = rel.replace(
    "state_intent(state: res.0) == flags.intent",
    """{
      let i = state_intent(state: res.0)
      i.order_id == flags.order.order_id && i.order_version == flags.order.order_version &&
      i.amount == flags.amount && i.attempt.install_id == flags.order.install_id && i.attempt.seq == flags.order.op_seq
    }""",
)
wire_init = (
    wire_init[: wire_init.index("  let s =")]
    + """  let w = flags.order
  let k = Std.Ui.OpKey.OpKey { install_id: w.install_id, seq: w.op_seq }
  let i = Checkout.Domain.Intent { order_id: w.order_id, order_version: w.order_version, attempt: k, amount: flags.amount }
  (if flags.restored_uncertain { State.Uncertain(i) } else { State.Ready(i) }, [])
}
"""
)
wire_site = "  let flags = Checkout.Payment.Flags { order: w, amount: amt, restored_uncertain: restored_uncertain }"
test("wire", wire_flags, wire_init, wire_site)
test("wire_reset", wire_flags, once(wire_init, "seq: w.op_seq", "seq: 0"), wire_site)
for label in ["wire", "wire_reset"]:
    payment = (out / label / "src/Checkout/Payment.tt").read_text()
    path = project(
        "boot_" + label,
        {
            "Checkout.Domain": dom,
            "Checkout.Payment": payment,
            "Checkout.Boot": adapter + once(boot, line, wire_site),
        },
    )
    build("boot_" + label, path)
