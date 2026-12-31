"""Run the four isolated policy changes from Taut Phase 0D on temporary copies.

Usage: python3 replay.py /absolute/path/to/tautc
Requires Z3, Node, and Bun on PATH. Writes JSON to stdout.
"""
from pathlib import Path
import json
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
CORES = ROOT / "phase0/0b-verify/cores"
PACKETS = ROOT / "phase0/0d-audit-pilot/arms/arm_d_taut"


def swap(source, a, b):
    assert source.count(a + b) == 1, "Baseline changed. Review the mutation."
    return source.replace(a + b, b + a)


def cases():
    ledger = (CORES / "ledger.tt").read_text()
    changed = swap(ledger, "if from.id == to.id {\n      Fail(SameAccount)\n    } else ",
                   "if from.frozen {\n      Fail(AccountFrozen { id: from.id })\n    } else ")
    changed = swap(changed, "  if from.id == to.id { fail SameAccount }\n",
                   "  if from.frozen { fail AccountFrozen { id: from.id } }\n")
    acct = {"id": "A", "balance": "1.00", "frozen": True}
    yield "D01", ledger, changed, "transfer", [acct, acct, "0.01"]

    inventory = (CORES / "inventory.tt").read_text()
    changed = inventory
    for start, mid, end in [
        ("if row.version !=", "if row.available <", "if row.version =="),
        ("  if row.version !=", "  if row.available <", "  if row.version =="),
    ]:
        lo = changed.index(start)
        cut = changed.index(mid, lo)
        hi = changed.index(end, cut)
        changed = swap(changed, changed[lo:cut], changed[cut:hi])
    row = {"available": 0, "reserved": 0, "version": 2}
    yield "D05", inventory, changed, "reserve", [row, 1, 1]

    invoice = (CORES / "invoice.tt").read_text()
    line = {"sku": "a", "qty": 1, "unit_price": "0.05"}
    assert invoice.count("round: HalfEven") == 2
    yield "D09", invoice, invoice.replace("round: HalfEven", "round: Ceil"), "compute_totals", [[line], "0.1000"]
    # P5 combines two errors. Restore HalfEven to isolate the location of rounding.
    per_line = (PACKETS / "p5.tt").read_text().replace("round: Ceil", "round: HalfEven")
    yield "D10", invoice, per_line, "compute_totals", [[line, dict(line, sku="b")], "0.1000"]


def invoke(*args, allowed=(0,)):
    p = subprocess.run(args, text=True, capture_output=True)
    if p.returncode not in allowed:
        raise RuntimeError((args, p.returncode, p.stderr, p.stdout[:1000]))
    return p.stdout


def run_case(binary, work, case):
    name, original, policy, fn, args = case
    result = {"case": name, "args": args}
    module = original.splitlines()[0].split()[1]
    # Keep the original contract in the control, changing only the implementation.
    sep = "\n= {\n"
    assert original.count(sep) == policy.count(sep) == 1
    body_only = original.split(sep)[0] + sep + policy.split(sep)[1]
    for label, source in [("original", original), ("bodyOnly", body_only), ("changed", policy)]:
        project = work / label
        path = (project / "src" / module.replace(".", "/")).with_suffix(".tt")
        path.parent.mkdir(parents=True)
        path.write_text(source)
        report = json.loads(invoke(binary, "verify", "--ci", "--no-cache", "--json", project, allowed=(0, 1)))
        f = report["modules"][0]["functions"][0]
        entry = result[label] = {k: f[k] for k in ("status", "determinacy", "specMirrorsBody")}
        entry["failedVCs"] = [v["id"] for v in f["vcs"] if not v["passed"]]
        if label == "bodyOnly":
            continue
        modes = [("checked", ["--runtime-check-specs"])]
        if report["allProved"]:
            mutation = json.loads(invoke(binary, "mutate-spec", "--json", project, allowed=(0, 1)))
            entry["mutants"] = {k: mutation[k] for k in ("killed", "total", "survived")}
            modes.append(("optimized", ["--verified", "--opt"]))
        entry["runs"] = []
        for mode, flags in modes:
            out = work / (label + "-" + mode)
            invoke(binary, "build", "--js", "--ci", "--no-cache", *flags, "--out", out, project)
            js = out / "witness.mjs"
            js.write_text(f'import {{ {fn} }} from "./{module}.mjs";\n'
                          f'console.log(JSON.stringify({fn}(...{json.dumps(args)})));\n')
            values = [json.loads(invoke(runtime, js)) for runtime in ("node", "bun")]
            if values[0] != values[1] or ("outcome" in entry and entry["outcome"] != values[0]):
                raise ValueError((name, label, mode, values, entry))
            entry["outcome"] = values[0]
            entry["runs"].append(mode)
    for label in ("original", "changed"):
        audit = json.loads(invoke(binary, "audit", "--diff", work / "original", "--z3",
                                  "--json", work / label, allowed=(0, 1)))
        result[label]["audit"] = {"verdict": audit["verdict"], "functions": audit["functions"]}
    return result


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="taut-review-") as scratch:
        results = [run_case(Path(sys.argv[1]).resolve(), Path(scratch) / c[0], c) for c in cases()]
        print(json.dumps(results, indent=2))
