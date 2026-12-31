import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { decimal53MulBigRef } from "../../../phase0/0a-kernel/src/numerics.ts";
import { parseModule } from "../../../phase0/0a-kernel/src/parser.ts";
import { typecheckModule } from "../../../phase0/0a-kernel/src/typecheck.ts";
import {
  runModuleFn,
  vInt,
  vStruct,
} from "../../../phase0/0a-kernel/src/interpreter.ts";
const dir = resolve(process.argv[2]);
const load = (n: string, m: string) =>
  import(pathToFileURL(dir + "/" + n + "-js/" + m + ".mjs").href);
const show = (x: unknown) => console.log(JSON.stringify(x));
function ok(r: any) {
  if (!r.ok) throw Error(JSON.stringify(r));
  return r.value;
}
for (const n of ["pay", "reset", "bind", "bind_reset", "submit", "stale"]) {
  const m = await load(n, "Checkout.Payment");
  const [s, cmd] = ok(
    m.init({
      order_id: 1,
      order_version: 1,
      install_id: "app",
      op_seq: 7,
      amount: "0.11",
      restored_uncertain: true,
    }),
  );
  const [next, cs] = ok(m.on_ui(s, "CheckStatus"));
  const [uponStale] = ok(
    m.on_server(s, {
      intent: { ...s.value, attempt: { install_id: "app", seq: 9 } },
      reply: { tag: "Accepted", value: "receipt" },
    }),
  );
  show({
    n,
    initial: s.tag,
    commands: cmd.length,
    seq: s.value.attempt.seq,
    status: cs[0].tag,
    requestSeq: cs[0].value.attempt.seq,
    next: next.tag,
    afterStale: uponStale.tag,
  });
}
for (const n of ["price", "drift", "joint"]) {
  const m = await load(n, "Checkout.Pricing");
  const item = (x: number) => ({
    sku: "A",
    name: "A",
    unit_price: (x / 100).toFixed(2),
    qty: 1,
  });
  const price = (xs: number[]) => {
    const lines = xs.map(item);
    const total = ok(m.total(lines, "0.1000", "HalfEven"));
    if (total !== ok(m.total_halfeven(lines, "0.1000"))) {
      throw Error("Checkout pricing entry points disagree");
    }
    return Math.round(100 * Number(total));
  };
  const expected = (c: number) =>
    c + decimal53MulBigRef(c, 2, 1000, 4, 2, "HalfEven");
  let bad = 0,
    perLineBad = 0,
    first;
  for (let a = 1; a <= 100; a++)
    for (let b = 1; b <= 100; b++) {
      const got = price([a, b]),
        want = expected(a + b);
      if (got !== want) {
        bad++;
        first ??= { a, b, got, want };
      }
      if (price([a]) + price([b]) !== want) perLineBad++;
    }
  show({
    n,
    bad,
    first,
    perLineBad,
    fiveFive: price([5, 5]),
    separate: 2 * price([5]),
    fifteen: price([15]),
    twentyFive: price([25]),
  });
}
const exporter = readFileSync(
  "packages/taut-otel/runtime/otel_client.mjs",
  "utf8",
);
for (const n of ["original", "listener"]) {
  const s =
    n === "original"
      ? exporter
      : exporter.replace(
          'doc?.addEventListener?.("visibilitychange", onVis);',
          '$& doc?.addEventListener?.("beforeunload", onVis);',
        );
  const { createClientExporter } = await import(
    "data:text/javascript;base64," + Buffer.from(s).toString("base64")
  );
  const events: string[] = [];
  const ex = createClientExporter({
    document: { addEventListener: (name: string) => events.push(name) },
  });
  ex.dispose();
  show({ n, events });
}
for (const n of [
  "base",
  "unsafe",
  "stuck",
  "rare",
  "joint",
  "weak",
  "weak_stuck",
  "rewrite",
]) {
  const m = await load("current_" + n, "Study.Tabs");
  let badSmall = 0,
    bad = 0,
    first;
  for (let count = 1; count <= 1000; count++)
    for (let active = 0; active < count; active++) {
      let got;
      try {
        got = ok(m.next_tab({ active, count }));
      } catch (e) {
        got = { trap: String(e).slice(0, 90) };
      }
      if (got.count !== count || got.active !== (active + 1) % count) {
        bad++;
        if (count <= 3) badSmall++;
        first ??= { active, count, got };
      }
    }
  show({ n, badSmall, bad, first });
}
// Execute the original source and the rare mutant in the frozen interpreter.
// No postcondition checking for replay of intentionally faulty bodies.
for (const n of ["base", "rare"]) {
  const src = readFileSync(
    dir + "/current_" + n + "/src/Study/Tabs.tt",
    "utf8",
  );
  const checked = typecheckModule(parseModule(src));
  const replay = runModuleFn(
    checked,
    "next_tab",
    [
      vStruct("Study.Tabs", "TabState", {
        active: vInt(511),
        count: vInt(513),
      }),
    ],
    { checkContracts: false },
  );
  show({ n, oracle: Object.fromEntries(ok(replay).fields) });
}
for (const n of ["flat", "projection", "upstream", "wire", "wire_reset"]) {
  const boot = await load("boot_" + n, "Checkout.Boot");
  const state = ok(
    boot.boot_state_from_wire({
      order_id: 1,
      order_version: 1,
      customer_id: "C",
      install_id: "app",
      op_seq: 7,
      amount_text: "0.11",
      attempt_status: "Pending",
      receipt: "",
      reason: "",
    }),
  );
  show({ n, boot: state.tag, seq: state.value.attempt.seq });
}
