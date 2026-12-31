from tabs import *

for key in ["base", "stuck", "rare", "rewrite"]:
    s = (
        header
        + "@complete\n"
        + with_law(
            "n.count == state.count && n.active == (state.active + 1) % state.count"
        )
        + "= "
        + bodies[key]
    )
    name = "modulo_" + key
    emit(
        dict(
            verify(name, project(name, {"Study.Tabs": s}), ["next_tab"]), chars=chars(s)
        )
    )
for key in ["base", "rewrite"]:
    name = "complete2_" + key
    s = candidate("level_only", key)
    emit(verify(name, project(name, {"Study.Tabs": s}), ["next_tab"]))
for a, b in [("complete2_base", "complete2_rewrite"), ("pay", "pay"), ("pay", "reset")]:
    p = run("audit", "--diff", out / a, "--z3", "--json", out / b)
    res = json.loads(p.stdout)
    emit(
        {
            "pair": [a, b],
            "verdict": res["verdict"],
            "reasons": [
                [f["fnName"], f["blockReasons"]]
                for f in res["functions"]
                if f["blockReasons"]
                and f["module"] in ["Checkout.Payment", "Study.Tabs"]
            ],
        }
    )
