"""Follow-up controls. Hold rule constant for syntax comparison. Count a runnable test."""

from tabs import header, sig, body, with_law, lower, candidate
from study import project, chars, verify, emit, out, build
import subprocess

modulo = "n.count == state.count && n.active == (state.active + 1) % state.count"
source = (
    header.replace("level L3\n", "")
    + sig
    + "  promises "
    + modulo.replace("n.", "result.")
    + "\n= "
    + body
)
module = project("concise", {"Study.Tabs": lower(source)})
build("concise", module)
(out / "concise.proposed").write_text(source)
test = """import {next_tab} from './concise-js/Study.Tabs.mjs';
for(let count=1;count<=1000;count++) for(let active=0;active<count;active++){
  const r=next_tab({active,count});
  if(!r.ok||r.value.count!==count||r.value.active!==(active+1)%count)
    throw Error(JSON.stringify({active,count,r}));
}
"""
path = out / "sample.mjs"
path.write_text(test)
for engine in ["node", "bun"]:
    subprocess.run([engine, path], check=True)
without = candidate("safety", "base").replace("level L2\n", "")
native = header + "@complete\n" + with_law(modulo) + "= " + body
emit(
    {
        "measured": "chars",
        "noLevel": chars(without),
        "syntax": chars(source),
        "stock": chars(native),
        "test": chars(test),
        "testBody": chars(test.split("\n", 1)[1]),
    }
)
# Five cold processes per source. Vary starting order to distribute machine load.
order = ["current_base", "safety_base", "modulo_base", "concise", "diff_base"]
for i in range(5):
    for name in order[i:] + order[:i]:
        r = verify("cost_" + name, out / name, ["next_tab"])
        assert r["all"] and r["next_tab"][0] == "Proved"
        emit({"round": i, "source": name, "ms": r["ms"], "det": r["next_tab"][1]})
