from study import *

src = (root / "packages/taut-ui-kit/src/UiKit/Tabs.tt").read_text()
header = (
    "module Study.Tabs\nlevel L3\nrealm shared\n"
    + src[src.index("pub struct TabState") : src.index("pub struct TabItem")]
)
fn = src[
    src.index("@complete\npub fn next_tab") : src.index("-- Moves active")
].replace("pub fn", "pub export fn")
sig, rest = fn.split("  ensures", 1)
sig = sig.replace("@complete\n", "")
contract, body = rest.split("\n= ", 1)
contract = "@complete\n" + sig + "  ensures" + contract + "\n"
law = "n.count == state.count && (n.active == state.active + 1 || n.active == state.active + 1 - state.count)"


def with_law(pred):
    return (
        sig + "  ensures match outcome { Ok(n) => " + pred + ", Fail(_) => false, }\n"
    )


guard = "state.active + 1 < state.count"
wrap = once(body, "    0\n", "    state.active\n")
bodies = {
    "base": body,
    "unsafe": once(body, guard, guard.replace("<", "<=")),
    "stuck": wrap,
    "rare": once(
        body,
        "    state.active + 1\n",
        "    if state.active == 511 { state.active } else { state.active + 1 }\n",
    ),
    "rewrite": once(body, guard, "state.active < state.count - 1"),
    "joint": wrap,
    "weak": body,
    "weak_stuck": wrap,
}


# Minimal proposed syntax. This one-function adapter lowers a checked success law to existing Taut.
def lower(source):
    assert source.count("  promises ") == 1
    expanded = source.replace("module Study.Tabs\n", "module Study.Tabs\nlevel L2\n")
    return re.sub(
        r"^  promises (.+)$",
        lambda m: (
            "  ensures match outcome { Ok(n) => "
            + m[1].replace("result.", "n.")
            + ", Fail(_) => false, }"
        ),
        expanded,
        flags=re.M,
    )


def candidate(kind, key):
    h = header
    if kind == "current":
        c = contract
        if key == "joint":
            c = once(c, "      0\n", "      state.active\n")
        if key.startswith("weak"):
            c = with_law("n.count == state.count")
    elif kind == "safety":
        h = h.replace("level L3", "level L2")
        c = sig
    elif kind == "law":
        c = sig + "  promises " + law.replace("n.", "result.") + "\n"
        return h.replace("level L3\n", "") + c + "= " + bodies[key]
    elif kind == "level_only":
        h = h.replace("level L3", "level L2")
        c = contract
    return h + c + "= " + bodies[key]


def tap():
    exe = out / "z3-tap"
    exe.write_text(
        '#!/bin/sh\ntee "$CAPTURE/solver-$$.smt2" | "' + shutil.which("z3") + '" "$@"\n'
    )
    exe.chmod(0o700)
    return dict(os.environ, Z3_PATH=str(exe), CAPTURE=str(out))


def main():
    for kind in ["current", "safety", "law", "level_only"]:
        for key in bodies:
            if kind != "current" and key.startswith("weak"):
                continue
            if kind == "level_only" and key not in ["stuck", "base"]:
                continue
            name = kind + "_" + key
            source = candidate(kind, key)
            if kind == "law":
                (out / (name + ".proposed")).write_text(source)
            path = project(
                name, {"Study.Tabs": lower(source) if kind == "law" else source}
            )
            r = verify(name, path, ["next_tab"], tap() if name == "law_rare" else None)
            emit(dict(r, chars=chars(source)))
            if kind == "current":
                build(name, path)
    for key in ["rewrite", "joint", "weak"]:
        p = run(
            "audit",
            "--diff",
            out / "current_base",
            "--z3",
            "--json",
            out / ("current_" + key),
        )
        (out / ("audit_" + key + ".json")).write_text(p.stdout)
    for key in ["current_base", "safety_base", "law_base"]:
        p = run(
            "mutate-spec",
            "--json",
            "--max-mutants",
            "20",
            out / key / "src/Study/Tabs.tt",
        )
        (out / ("mutate_" + key + ".json")).write_text(p.stdout)


if __name__ == "__main__":
    main()
