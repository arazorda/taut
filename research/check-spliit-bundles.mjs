import assert from "node:assert/strict";
// Run with the three --js --opt Spliit dist directories, in this order.
// Keep all application source and dependencies in a disposable checkout.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
const dirs = process.argv.slice(2);
assert.equal(
  dirs.length,
  3,
  "Provide the baseline, candidate with date-only parsing, and unchanged candidate builds",
);
const load = (dir, name) => import(pathToFileURL(resolve(dir, "_internal", name + ".mjs")).href);
const dates = await Promise.all(dirs.slice(0, 2).map((s) => load(s, "Spliit.Dates")));
const api = await Promise.all(dirs.map((s) => load(s, "Spliit.Api")));
let n = 0;
function date(s) {
  n++;
  let [x, y] = dates.map((m) => JSON.stringify(m._fn$Spliit_DDates$parse_iso_date$raw(s)));
  assert.equal(x, y, s);
}
for (let y of [
  0, 1, 99, 100, 400, 1600, 1900, 1969, 1970, 1972, 1980, 1999, 2000, 2001, 2023, 2024, 2099, 2100, 2200,
  2400, 9998, 9999,
])
  for (let m = 0; m <= 13; m++)
    for (let d = 0; d <= 32; d++)
      date(String(y).padStart(4, "0") + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0"));
for (let i = 0; i < 10; i++)
  for (let c of [" ", "/", "z", "０", "\n", ":", "+", "😌"])
    date("2024-02-29".slice(0, i) + c + "2024-02-29".slice(i + 1));
console.log(n, "date pairs");
const base = () => ({
  group_id: "g",
  name: "title",
  information: "hi",
  currency: "$",
  delete_at_ms: 0,
  participants: [{ id: "a", name: "A" }],
  expenses: [
    {
      id: "b",
      title: "B",
      amount: 12,
      date_iso: "2024-01-01",
      paid_by_id: "a",
      paid_by_name: "A",
      category_name: "Travel",
      split_mode: "Evenly",
      is_reimbursement: false,
      recurrence_rule: "NoneRule",
    },
  ],
  balances: [],
  reimbursements: [],
  total_spending: 12,
  estimated_monthly_recurring: 0,
  estimated_yearly_recurring: 0,
  by_category: [{ category_id: 1, name: "x", total: 12, count: 1 }],
  activities: [],
});
const get = async (api, raw, status = 200, wire = false) => {
  let trace;
  try {
    let v = await api._fn$Spliit_DApi$get_group_bundle$raw({}, "id /?😀", "hello &!", {
      baseUrl: "https://site.test",
      headers: { a: "b" },
      fetch: async (url, init) => {
        trace = [url, init.method, init.headers];
        return wire ? new Response(raw, { status }) : { status, json: async () => raw };
      },
    });
    return JSON.stringify([trace, v]);
  } catch (e) {
    return JSON.stringify([trace, "defect", e.name, e.tag, e.message]);
  }
};
let total = 0;
async function compare(make, status = 200) {
  let vs = await Promise.all(api.map((m) => get(m, make(), status)));
  assert.equal(vs[0], vs[1]);
  assert.equal(vs[0], vs[2]);
  total++;
}
await compare(base);
for (let field of Object.keys(base())) {
  await compare(() => {
    let o = base();
    delete o[field];
    return o;
  });
  for (let v of [NaN, null, Infinity, 1.1, 9007199254740992, false, undefined, "\ud800", {}, [], [, ,]])
    await compare(() => ({ ...base(), [field]: v }));
}
for (let action of [
  (x) => (x.expenses[0].amount = 1000000001),
  (x) => (x.expenses[0].split_mode = "Even"),
  (x) => (x.expenses[0].is_reimbursement = "yes"),
  (x) => (x.by_category[0].category_id = 44),
  (x) => (x.by_category[0].count = -1),
  (x) => (x.name = "\udc00"),
  (x) => (x.name = "a".repeat(16777217)),
  (x) => (x.participants = Array(1000001)),
  (x) => (x.participants = Array(84000).fill({ id: "a", name: "x" })),
  (x) => Object.setPrototypeOf(x, { x: 1 }),
  (x) => Object.defineProperty(x, "__proto__", { value: null }),
  (x) => (x.constructor = 4),
  (x) => (x.prototype = 7),
  (x) => (x.name = "✅"),
])
  await compare(() => {
    let o = base();
    action(o);
    return o;
  });
for (let k of [
  "InvalidInput",
  "UnknownParticipant",
  "GroupNotFound",
  "ExpenseNotFound",
  "ParticipantInUse",
  "DeletionRefused",
  "OutcomeUnknown",
  "Internal",
  "Other",
])
  for (let p of ["", "ApiError.", "Spliit.Api.ApiError.", "Wrong."])
    for (let details of [null, [], [1], ["x"], ["a", "b"], ["\ud800"]])
      await compare(() => ({ error: { kind: p + k, details } }), 409);
for (let m of api) {
  let reads = 0,
    src = base();
  Object.defineProperty(src, "name", {
    get() {
      if (++reads > 1) throw Error("read twice");
      return "title";
    },
  });
  let out = await m._fn$Spliit_DApi$get_group_bundle$raw({}, "g", "", {
    fetch: async () => ({ status: 200, json: async () => src }),
  });
  assert.equal(reads, 1);
  assert.notEqual(out.participants, src.participants);
  assert.notEqual(out.participants[0], src.participants[0]);
  src.participants[0].name = "mutated";
  assert.equal(out.participants[0].name, "A");
}
console.log(total, "response comparisons, getters and copy checks passed");
let input = JSON.stringify(base()),
  raw = input.replace('"total_spending":12', '"total_spending":9007199254740991.4');
for (const m of api.slice(1)) {
  assert.equal(JSON.parse(await get(m, raw, 200, true))[3], "InvalidResponse");
}
for (let r of [
  raw,
  input.replace('"total_spending":12', '"total_spending":12e0'),
  input.replace("{", '{"other":{"\\u005f_proto__":3},'),
  input.replace("{", '{"other":' + "[".repeat(33) + "1" + "]".repeat(33) + ","),
  input.replace("{", '{"other":[' + "1,".repeat(250000) + "0],"),
  new Uint8Array([255]),
  input + "x",
  "[" + input + "]",
  input.replace('"title"', '"\\ud800"'),
])
  assert.equal(JSON.parse(await get(api[2], r, 200, true))[3], "InvalidResponse");
assert.deepEqual(await get(api[2], input, 200, true), await get(api[0], input, 200, true));
console.log("wire checks passed");
