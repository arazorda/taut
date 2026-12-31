"""Feasibility of generating an old-body/new-body proof for the closed Tabs slice."""

from tabs import *


def compare(key, before, after):
    # No helpers, no failure, only safe arithmetic under the stable input invariant.
    # Prove old and new safety independently. Lift old value into specification math.
    spec = with_law("n == " + before.replace("next_idx", "old_idx").strip())
    src = header.replace("level L3", "level L2") + spec + "= " + after
    name = "diff_" + key
    path = project(name, {"Study.Tabs": src})
    emit(verify(name, path, ["next_tab"]))


for key in ["base", "unsafe", "stuck", "rare", "joint", "rewrite"]:
    compare(key, body, bodies[key])
compare("wrong_baseline", wrap, wrap)
compare("approved_stop", body, wrap)  # identical to "stuck", but requested by product
for key in ["base", "stuck", "rare", "rewrite"]:
    name = "nolvl_" + key
    s = candidate("safety", key).replace("level L2\n", "")
    emit({"name": name, "chars": chars(s)})
# Non-level source can deliberately change its own law. Test this failure mode too.
joint = once(
    candidate("law", "joint"),
    law.replace("n.", "result."),
    "result.count == state.count && result.active == if state.active + 1 < state.count { state.active + 1 } else { state.active }",
)
emit(
    verify(
        "changed_law",
        project("changed_law", {"Study.Tabs": lower(joint)}),
        ["next_tab"],
    )
)
# Honest equivalent source with a deliberately explicit complete policy
for key in ["base", "rewrite"]:
    s = (
        lower(candidate("law", key))
        .replace("level L2", "level L3")
        .replace("pub export fn", "@complete\npub export fn")
    )
    emit(
        dict(
            verify(
                "stock_" + key, project("stock_" + key, {"Study.Tabs": s}), ["next_tab"]
            ),
            chars=chars(s),
        )
    )
for old, new in [
    ("law_base", "law_rewrite"),
    ("safety_base", "safety_rewrite"),
    ("law_base", "changed_law"),
    ("stock_base", "stock_rewrite"),
    ("price", "joint"),
]:
    p = run("audit", "--diff", out / old, "--z3", "--json", out / new)
    res = json.loads(p.stdout)
    emit(
        {
            "pair": [old, new],
            "verdict": res["verdict"],
            "reasons": [
                [f["fnName"], f["blockReasons"]]
                for f in res["functions"]
                if f["blockReasons"]
            ],
        }
    )
