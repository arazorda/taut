"""Check a candidate order/version rule on the checkout adapter in isolation."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path.cwd()
checkout = root / "examples/checkout"
src = checkout / "src/Checkout"
app = (src / "App.tt").read_text()
body = app[app.index("fn wire_to_server_msg("):app.index("\n}", app.index("fn wire_to_server_msg(")) + 2]
header = """module Checkout.Reply
level L3
realm client
import Checkout.Domain
import Checkout.Payment
"""
rule = """  uses {}
  ensures match outcome {
    Ok(m) => (wire.order_id == fallback_intent.order_id && wire.order_version == fallback_intent.order_version) || m.reply == Checkout.Payment.Reply.StillUnknown,
    Fail(_) => false,
  }
"""
wrong_id = "wire.order_id != fallback_intent.order_id"
wrong_version = "wire.order_version != fallback_intent.order_version"
cases = {
    "original": None,
    "id_only": wrong_id,
    "version_only": wrong_version,
    "both": f"{wrong_id} || {wrong_version}",
    "ignore_all": "true",
}
with tempfile.TemporaryDirectory() as d:
    project = Path(d)
    pkg = project / "src/Checkout"
    pkg.mkdir(parents=True)
    shutil.copy(checkout / "taut.toml", project)
    for name in ["Domain.tt", "Payment.tt"]:
        shutil.copy(src / name, pkg)
    def verify(label, function):
        text = header + function.replace("\n= {", "\n" + rule + "= {", 1)
        (pkg / "Reply.tt").write_text(text)
        cmd = [os.getenv("TAUTC", "tautc"), "--std-dir", root / "std",
               "verify", "--json", "--no-cache", project]
        p = subprocess.run(cmd, cwd=d, text=True, capture_output=True)
        report = json.loads(p.stdout)
        rows = [f for m in report.get("modules", []) if m["module"] == "Checkout.Reply"
                for f in m["functions"] if f["fnName"] == "wire_to_server_msg"]
        if len(rows) != 1:
            raise RuntimeError((p.stderr[:400], p.stdout[:500]))
        row, = rows
        print(json.dumps({
            "case": label, "status": row["status"],
            "failed": [v["kind"] for v in row["vcs"] if not v["passed"]],
            "gaps": row.get("modularSpecGaps", []),
        }), flush=True)

    # Same conditional claim at two boundaries. The second takes any decoded reply.
    typed = """pub export fn wire_to_server_msg(
  fallback_intent: Checkout.Domain.Intent,
  wire: Checkout.Domain.PaymentWireReply,
  decoded: Checkout.Payment.Reply,
) -> Checkout.Payment.ServerMsg
= {
  let reply = decoded
  Checkout.Payment.ServerMsg { intent: fallback_intent, reply: reply }
}
"""
    for scope, source in [("typed", typed), ("adapter", body)]:
        for label, guard in cases.items():
            prefix = "let reply = "
            assert source.count(prefix) == 1
            if guard:
                prefix += f"if {guard} {{ Checkout.Payment.Reply.StillUnknown }} else "
            function = source.replace("let reply = ", prefix, 1)
            if guard and scope == "typed":
                function = function.replace("else decoded", "else { decoded }")
            verify(scope + "_" + label, function)
