import assert from "node:assert/strict";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { edit, fixtures, here, policy, read, type Suite } from "./harness.ts";

export async function audit({ run, packageDir }: Suite) {
  const tabs = read(join(fixtures, "Tabs.tt"));
  // The old helper and new helper share a name. They must execute in
  // different checked graphs, including on declared error outcomes.
  {
    const before = packageDir("before");
    const after = packageDir("after");
    const declaration = `module Choice
realm shared
pub error E = | First | Second
fn choose(x: Bool) -> Bool = x
pub export fn decide(x: Bool) -> Bool fails E =
  if choose(x: x) { fail E.First } else { false }
`;
    for (const dir of [before, after]) {
      writeFileSync(join(dir, "taut.toml"), policy);
    }
    writeFileSync(join(before, "src/Choice.tt"), declaration);
    const compare = (edit: string) => {
      writeFileSync(join(after, "src/Choice.tt"), edit);
      return JSON.parse(run(0, "audit", "--diff", before, "--json", after));
    };
    assert.equal(compare(edit(declaration, ["= x", "= if x { true } else { false }"])).equivalence, "Equivalent");
    const changed = compare(edit(declaration, ["E.First", "E.Second"]));
    assert.equal(changed.equivalence, "Different");
    assert.equal(changed.difference.before.error.tag, "First");
    assert.equal(changed.difference.after.error.tag, "Second");
    const helperEdit = compare(edit(declaration, ["= x", "= !x"]));
    assert.equal(helperEdit.difference.before.status, "ok");
    assert.equal(helperEdit.difference.after.status, "fail");
    // Neither randomly paired integer draws nor the boundary stream
    // cover this predicate. The two private helpers must stay distinct.
    const wide = edit(declaration.replaceAll("x: Bool", "x: Int"), ["-> Bool = x", "-> Bool = x == 177771"]);
    writeFileSync(join(before, "src/Choice.tt"), wide);
    const sameResult = compare(edit(wide, ["x == 177771", "177771 == x"]));
    assert.equal(sameResult.equivalence, "Equivalent");
    assert.equal(sameResult.comparisonMethod, "Symbolic");
    const differentError = compare(edit(wide, ["E.First", "E.Second"]));
    assert.equal(differentError.equivalence, "Different");
    assert.equal(differentError.comparisonMethod, "Symbolic");
    assert.equal(differentError.difference.inputs[0].v, "177771");
    assert.equal(differentError.difference.before.error.tag, "First");
    assert.equal(differentError.difference.after.error.tag, "Second");
    const alteredHelper = compare(edit(wide, ["177771", "777777"]));
    assert.equal(alteredHelper.equivalence, "Different");
    assert.notEqual(alteredHelper.difference.before.status, alteredHelper.difference.after.status);
    const unsafe = edit(wide, ["x == 177771", "x + 1 == 777777"]);
    writeFileSync(join(before, "src/Choice.tt"), unsafe);
    assert.equal(compare(edit(unsafe, ["x + 1", "1 + x"])).equivalence, "Unknown");
  }

  // Requested reports show both sides, so a reviewer can compare them.
  {
    const checkout = (label: string) => {
      const dir = packageDir(label.toLowerCase());
      cpSync(join(here, "../../examples/checkout/taut.toml"), join(dir, "taut.toml"));
      cpSync(join(here, "../../examples/checkout/src"), join(dir, "src"), { recursive: true });
      const view = join(dir, "src/Checkout/View.tt");
      writeFileSync(view, edit(read(view), ['text("Pay $"', `text("${label} $"`]));
      return dir;
    };
    const views = JSON.parse(run(0, "audit", "--diff", checkout("Order"), "--witnesses", "--interactions", "--filmstrip", "--json", checkout("Purchase")));
    // New button text is listed for review but is not protected behavior.
    assert.equal(views.verdict, "PolicyUnchanged");
    assert.deepEqual(views.changed.map((c: any) => c.symbol), ["checkout_view"]);
    for (const report of ["witnesses", "interactions", "filmstrip"]) assert.ok(views[report].base && views[report].current, report);
    assert.match(JSON.stringify(views.witnesses.base), /Order/);
    assert.match(JSON.stringify(views.witnesses.current), /Purchase/);
  }

  const oldTabs = packageDir("oldtabs");
  const newTabs = packageDir("newtabs");
  for (const dir of [oldTabs, newTabs]) {
    writeFileSync(join(dir, "taut.toml"), policy);
    mkdirSync(join(dir, "src/Ui"));
  }
  writeFileSync(join(oldTabs, "src/Ui/Tabs.tt"), tabs);
  const tabsDiff = (code: string) => {
    writeFileSync(join(newTabs, "src/Ui/Tabs.tt"), code);
    return JSON.parse(run(0, "audit", "--diff", oldTabs, "--json", newTabs));
  };
  assert.equal(tabsDiff(edit(tabs, ["s.active + 1 < s.count", "s.active < s.count - 1"])).equivalence, "Equivalent");
  const stalled = tabsDiff(edit(tabs, ["let i = if", "let i = if s.active == 733 && s.count == 947 { s.active } else if"]));
  assert.equal(stalled.comparisonMethod, "Symbolic");
  assert.equal(stalled.equivalence, "Different");
  assert.deepEqual(stalled.difference.inputs[0].v.map((pair: any) => pair[1].v), ["733", "947"]);
  assert.equal(stalled.difference.before.value.v[0][1].v, "734");
  assert.equal(stalled.difference.after.value.v[0][1].v, "733");
}
