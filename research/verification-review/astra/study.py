"""From repo root: TAUTC=/abs/tautc python3 research/verification-review/astra/study.py /private/scratch/path"""

import json, sys, subprocess as sp, os, time, re, shutil
from pathlib import Path

root = Path.cwd()
out = Path(sys.argv[1]).resolve()
out.mkdir(exist_ok=True, parents=True)
bin = [os.environ["TAUTC"], "--std-dir", str(root / "std")]


def run(*args, env=None):
    p = sp.run([*bin, *args], cwd=out, text=True, capture_output=True, env=env)
    if p.returncode and not p.stdout.startswith("{"):
        raise RuntimeError((args, p.stderr[:500], p.stdout[:300]))
    return p


def chars(s):
    return len(re.sub(r"--[^\n]*|\s", "", s))


def project(name, files):
    path = out / name
    path.mkdir(exist_ok=True)
    (path / "taut.toml").write_text('[package]\nname = "study"\nversion = "0.1.0"\n')
    for mod, s in files.items():
        f = path / "src" / (mod.replace(".", "/") + ".tt")
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(s)
    return path


def verify(name, path, focus, env=None):
    start = time.monotonic()
    p = run("verify", "--ci", "--no-cache", "--json", path, env=env)
    data = json.loads(p.stdout)
    (out / (name + ".json")).write_text(p.stdout)
    if "allProved" not in data:
        raise RuntimeError(data)
    r = {
        "case": name,
        "ms": round((time.monotonic() - start) * 1000),
        "exit": p.returncode,
        "all": data["allProved"],
    }
    for m in data["modules"]:
        for f in m["functions"]:
            if f["fnName"] in focus:
                r[f["fnName"]] = [
                    f["status"],
                    f["determinacy"]["status"],
                    f["specMirrorsBody"]["mirrorsBody"],
                    [v["kind"] for v in f["vcs"] if not v["passed"]],
                ]
    return r


def build(name, path):
    run("build", "--js", "--out", out / (name + "-js"), path).check_returncode()


def emit(r):
    print(json.dumps(r, separators=(",", ":")), flush=True)


def once(s, a, b):
    assert s.count(a) == 1, a
    return s.replace(a, b)


def commerce():
    def get(m):
        return (root / "examples/checkout/src/Checkout" / (m + ".tt")).read_text()

    d, p, t = get("Domain"), get("Payment"), get("Pricing")
    changed = once(p, "seq: flags.op_seq", "seq: 0")

    # Same local change, checked with one extra postcondition on both good and bad bodies.
    def stronger(s):
        return once(
            s,
            "Ok(res) => !is_paid",
            "Ok(res) => state_intent(state: res.0).attempt.seq == flags.op_seq && !is_paid",
        )

    cases = {
        "pay": p,
        "reset": changed,
        "bind": stronger(p),
        "bind_reset": stronger(changed),
        "submit": once(p, "[Cmd.LookUp(i)]", "[Cmd.Submit(i)]"),
    }
    # Reverse the stale-reply guard in Uncertain.
    cases["stale"] = once(
        p,
        "State.Uncertain(i) => if msg.intent != i {\n    (state, [])",
        "State.Uncertain(i) => if msg.intent == i {\n    (state, [])",
    )
    n = "round: HalfEven"
    floor = "round: Floor"
    a, b = t.split("  let tax = match round {\n    HalfEven")
    cases.update(
        price=t,
        drift=a + "  let tax = match round {\n    HalfEven" + b.replace(n, floor, 1),
        joint=t.replace(n, floor),
    )
    for name, s in cases.items():
        pay = "module Checkout.Payment" in s
        path = project(
            name,
            {
                "Checkout.Domain": d,
                "Checkout.Payment" if pay else "Checkout.Pricing": s,
            },
        )
        build(name, path)
    for name, s in cases.items():
        pay = "module Checkout.Payment" in s
        r = verify(
            name,
            out / name,
            ["init", "on_ui", "on_server"] if pay else ["total", "total_halfeven"],
        )
        emit(dict(r, chars=chars(s)))


def host():
    for name in ["taut-ui-kit", "taut-otel"]:
        path = out / name
        shutil.copytree(root / "packages" / name, path, dirs_exist_ok=True)
        r = verify(
            name,
            path,
            [
                "transition",
                "is_shown",
                "uses_beforeunload_hook",
                "uses_compression_in_pagehide",
                "supports_browser_metrics",
            ],
        )
        fns = [
            f
            for m in json.loads((out / (name + ".json")).read_text())["modules"]
            for f in m["functions"]
        ]
        emit(
            dict(
                r,
                mirrorFlags=sum(f["specMirrorsBody"]["mirrorsBody"] for f in fns),
                fnCount=len(fns),
            )
        )


if __name__ == "__main__":
    for name in sys.argv[2:]:
        globals()[name]()
