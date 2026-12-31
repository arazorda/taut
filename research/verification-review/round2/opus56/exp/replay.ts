// Compiles the reply case, then replays a receipt for another order on Node and Bun.
import { spawnSync } from "node:child_process"; import { writeFileSync } from "node:fs"; import { join } from "node:path"; import { Case, asTest } from "../rule.ts";
const c = new Case(join(import.meta.dir, "../cases/reply")), u = c.main(), M = await c.build(u.rules.map(asTest).join("")); if (typeof M === "string") throw new Error(M);
const js = join(c.work, "js1_out", "Checkout.Reply.mjs"), t = join(c.work, "t.mjs");
writeFileSync(t, `import * as M from ${JSON.stringify(c.work + "/js0_out/Checkout.Reply.mjs")};
const asked = { order_id: 1, order_version: 2, attempt: { install_id: "tab-A", seq: 1 }, amount: "0.11" }, ok = { order_id: 1, order_version: 2, install_id: "tab-A", op_seq: 1, amount_text: "0.11", status: "Accepted", receipt: "R", reason: "", provider_tx_id: "p", protocol_version: 2 };
for (const [n, w] of Object.entries({ "own order": ok, "another order": { ...ok, order_id: 9 }, "older version": { ...ok, order_version: 1 }, "same order, attempt of the other tab": { ...ok, install_id: "tab-B" }, "empty receipt": { ...ok, receipt: "" } })) { const r = M.wire_to_server_msg(asked, w), q = M.rule_0(asked, w); console.log(process.versions.bun ? "bun " : "node", n, "->", r.value.reply.tag, "| rule", q.value); }`);
for (const e of ["node", "bun"]) { const r = spawnSync(e, [t], { encoding: "utf8" }); process.stdout.write(r.stdout + r.stderr); } c.done();
