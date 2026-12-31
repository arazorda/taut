"""Check the study's discriminating observations without requiring identical timings."""

import json
from pathlib import Path
import sys

base = Path(sys.argv[1])


def rows(name):
    return [
        json.loads(line) for line in (base / (name + ".jsonl")).read_text().splitlines()
    ]


def cases(name):
    return {r["case"]: r for r in rows(name) if "case" in r}


for part in ["replay", "pilot", "popover"]:
    assert rows(part + "-node") == rows(part + "-bun")
p = rows("pilot-node")
assert len(p) == 18 and all(x["pass"] for x in p)
for x in rows("popover-node"):
    assert x["verified"] and not x["errors"]
    t = x["trace"]
    assert t["open"] == [True, "false" if x["name"] == "original" else "true"]
    assert t["dismissed"] == [False, "false" if x["name"] == "toggleOnly" else "true"]
r = {x["n"]: x for x in rows("replay-node") if "oracle" not in x}
assert r["pay"]["seq"] == 7 and r["reset"]["requestSeq"] == 0
assert r["submit"]["status"] == "Submit" and r["stale"]["afterStale"] == "Paid"
assert (
    any(x["n"] == "joint" and x.get("bad") == 4500 for x in rows("replay-node"))
    and r["price"]["bad"] == 0
    and r["price"]["perLineBad"] == 2550
)
assert r["rare"]["badSmall"] == 0 and r["rare"]["bad"] == 488
assert (
    r["upstream"]["seq"] == 0 and r["wire"]["seq"] == 7 and r["wire_reset"]["seq"] == 0
)
assert (
    "beforeunload" in r["listener"]["events"]
    and "beforeunload" not in r["original"]["events"]
)
assert [
    x["oracle"]["active"]["value"] for x in rows("replay-node") if "oracle" in x
] == [512, 511]
assert "(mk_S_TabState_0 511 513)" in (base / "rare-model.txt").read_text()
all_cases = {
    k: v
    for name in ["commerce", "tabs", "change", "extra", "identity"]
    for k, v in cases(name).items()
}
for name in [
    "pay",
    "reset",
    "bind",
    "price",
    "joint",
    "current_joint",
    "safety_rare",
    "current_weak_stuck",
    "changed_law",
    "diff_wrong_baseline",
    "diff_rewrite",
    "projection",
    "boot_upstream",
    "wire",
    "modulo_base",
]:
    assert all_cases[name]["all"], name
for name in [
    "bind_reset",
    "submit",
    "stale",
    "drift",
    "current_rare",
    "law_rare",
    "safety_unsafe",
    "diff_joint",
    "diff_rare",
    "projection_attempt",
    "projection_amount",
    "wire_reset",
    "modulo_stuck",
]:
    c = all_cases[name]
    assert not c["all"] and any(
        isinstance(f, list) and f[0] == "Refuted" for f in c.values()
    ), name
assert (
    all_cases["taut-ui-kit"]["mirrorFlags"]
    == all_cases["taut-otel"]["mirrorFlags"]
    == 0
)
assert rows("extra")[6]["reasons"] == [["next_tab", ["LevelNotL3"]]]
for k, status in [
    ("joint", "BLOCKED"),
    ("weak", "BLOCKED"),
    ("rewrite", "AUTO-APPROVED"),
]:
    assert (
        json.loads((base / ("audit_" + k + ".json")).read_text())["verdict"] == status
    )
counts, *runs = rows("cost")
assert counts["syntax"] - counts["noLevel"] == 78 and counts["testBody"] == 219
assert len(runs) == 25 and len({(r["round"], r["source"]) for r in runs}) == 25
assert len(rows("popover-node")) == 3
assert all_cases["pay"]["init"][1] == "Underdetermined"
assert all_cases["level_only_base"]["next_tab"][:2] == ["Proved", "Complete"]
assert all_cases["level_only_stuck"]["next_tab"][0] == "Refuted"
assert all_cases["current_joint"]["next_tab"][1] == "Complete"
assert (
    rows("extra")[7]["pair"] == ["pay", "pay"]
    and rows("extra")[7]["verdict"] == "BLOCKED"
)
assert [all_cases[n]["sum"] for n in ("flat", "projection", "wire")] == [
    1027,
    745,
    1018,
]
for name, killed in [("current", 5), ("law", 5), ("safety", 4)]:
    result = json.loads((base / ("mutate_" + name + "_base.json")).read_text())
    assert (result["killed"], result["total"]) == (killed, 5)
print("Reproduced native, solver, browser, archived repair and runtime contrasts.")
