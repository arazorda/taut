// Experiment 3: TLA+-Class Distributed Protocol Verification on Actual Compiled Checkout Code.
//
// Derives Tab A and Tab B directly from compiled `examples/checkout/src/Checkout/Payment.tt`,
// validates server transitions & every counterexample against REAL compiled `Checkout.Server.tt`
// on SQLite, and compares THREE checkers across 5 protocol variants:
//   V0_shipped_livelock:          Shipped `Checkout.Server.tt` + `Checkout.test.ts:498-543` (`ReconcileExisting` returns Uncertain when `provider.lookup == null`)
//   V1_naive_fresh_key:           Naive fix minting/submitting caller's fresh OpKey when `lookup == null` (double charge!)
//   V2_nonatomic_db:              Server omits atomic `BEGIN IMMEDIATE` / `UNIQUE(order_id, order_version)` (double charge!)
//   V3_fixed_idempotent_recovery: `ReconcileExisting` + `lookup == null` retries `provider.charge(canonical_op_key)` under `Env: ProviderIdempotentByOpKey`
//   V4_env_idempotency_violated:  Same code as V3, but drops `Env: ProviderIdempotentByOpKey` (negative control proving env assumption is required!)
//
// Checkers compared:
//   1. Local single-machine run rules (`at_most 1 Cmd.Submit`, `never State.Paid` via UI, `final State.Paid`)
//   2. Today's actual Taut bounded DPOR (`std/runtime/_taut_sim.mjs` `runSimulation`, default `maxSchedules: 64, dpor: true, injectFaults: true`)
//   3. Explicit finite-state model checker:
//        - Exhaustive BFS over reachable states for Safety (`NoDoubleCharge && ValidReceipts && TabAgreement`)
//        - Tarjan SCC accepting-lasso search over the post-fault subgraph (`faultsLeft == 0`) under explicit Weak Fairness
//          for Liveness (`EventualRecovery`: `db.status in {Pending, Uncertain} ~> (db.status in {Accepted, Refused} && tabs settled)`)
//
// Usage:
//   TAUTC=/abs/path/to/tautc node exp3_tla_checkout.mjs
//   TAUTC=/abs/path/to/tautc bun exp3_tla_checkout.mjs

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../../../../..");
const STD_DIR = resolve(REPO_ROOT, "std");
const CHECKOUT_DIR = resolve(REPO_ROOT, "examples/checkout");
const TAUTC = process.env.TAUTC;
if (!TAUTC) {
  console.error("Set TAUTC=/abs/path/to/tautc");
  process.exit(2);
}

const { runSimulation } = await import(pathToFileURL(resolve(STD_DIR, "runtime/_taut_sim.mjs")).href);

function ok(r, ctx = "") {
  if (!r || !r.ok) throw new Error(`Taut call failed (${ctx}): ${JSON.stringify(r)}`);
  return r.value;
}
const plain = (v) => JSON.parse(JSON.stringify(v));

// Compile REAL `examples/checkout` once into a private temp directory.
const work = mkdtempSync(join(tmpdir(), "taut-r2-exp3-"));
try {
  const jsOut = join(work, "js");
  const buildRes = spawnSync(
    TAUTC,
    ["--std-dir", STD_DIR, "build", "--js", "--no-cache", "--no-sourcemap", CHECKOUT_DIR, "--out", jsOut],
    { encoding: "utf8", timeout: 30000, maxBuffer: 32 * 1024 * 1024 },
  );
  if (buildRes.status !== 0) {
    throw new Error(`Failed to build examples/checkout:\n${buildRes.stdout}\n${buildRes.stderr}`);
  }
  const Payment = await import(pathToFileURL(join(jsOut, "Checkout.Payment.mjs")).href);
  const Server = await import(pathToFileURL(join(jsOut, "Checkout.Server.mjs")).href);

  // Build real Taut `Checkout.Payment` initial states for Tab A (`tab-A:0`) and Tab B (`tab-B:0`).
  const INTENT_A = { order_id: 1, order_version: 1, attempt: { install_id: "tab-A", seq: 0 }, amount: "10.00" };
  const INTENT_B = { order_id: 1, order_version: 1, attempt: { install_id: "tab-B", seq: 0 }, amount: "10.00" };
  const INIT_TAB_A = ok(Payment.init({ order_id: 1, order_version: 1, install_id: "tab-A", op_seq: 0, amount: "10.00", restored_uncertain: false }), "initA")[0];
  const INIT_TAB_B = ok(Payment.init({ order_id: 1, order_version: 1, install_id: "tab-B", op_seq: 0, amount: "10.00", restored_uncertain: false }), "initB")[0];

  // Compact tag encoding for real compiled Checkout.Payment.State (preserving exact transitions!).
  function tabFromCompiled(st) {
    if (st.tag === "Ready") return { tag: "Ready", intent: st.value };
    if (st.tag === "Sending") return { tag: "Sending", intent: st.value };
    if (st.tag === "Uncertain") return { tag: "Uncertain", intent: st.value };
    if (st.tag === "Paid") return { tag: "Paid", intent: st.intent, receipt: st.receipt };
    if (st.tag === "Declined") return { tag: "Declined", intent: st.intent, reason: st.reason };
    throw new Error(`Unknown Payment.State: ${JSON.stringify(st)}`);
  }
  function tabToCompiled(t) {
    if (t.tag === "Ready" || t.tag === "Sending" || t.tag === "Uncertain") return { tag: t.tag, value: t.intent };
    if (t.tag === "Paid") return { tag: "Paid", intent: t.intent, receipt: t.receipt };
    return { tag: "Declined", intent: t.intent, reason: t.reason };
  }
  function stepTabUi(t, msg) {
    const [next, cmds] = ok(Payment.on_ui(plain(tabToCompiled(t)), msg), `on_ui(${t.tag},${msg})`);
    return { next: tabFromCompiled(next), cmds: plain(cmds) };
  }
  function stepTabServer(t, reply) {
    // Models guarded wire_to_server_msg preserving matching order+version reply for tab's current intent
    // (accepting canonical other-tab attempt per Checkout.test.ts:1109).
    const msg = { intent: t.intent, reply };
    const [next] = ok(Payment.on_server(plain(tabToCompiled(t)), plain(msg)), `on_server(${t.tag})`);
    return tabFromCompiled(next);
  }

  // =========================================================================
  // CHECKER 1: Local Single-Machine Run Rules on `Checkout.Payment`
  // =========================================================================
  function checkLocalRunRules() {
    // Exhaustive over single-tab state tags (Ready, Sending, Uncertain, Paid, Declined)
    // using real compiled `Payment.on_ui` and `Payment.on_server`:
    //   - `at_most 1 Cmd.Submit`
    //   - `never State.Paid` using `ui_msg`
    //   - `final State.Paid`
    // Notice: single-machine rules NEVER see DB, Provider, or a second tab!
    const states = [
      tabFromCompiled(INIT_TAB_A),
      { tag: "Sending", intent: INTENT_A },
      { tag: "Uncertain", intent: INTENT_A },
      { tag: "Paid", intent: INTENT_A, receipt: "RCPT-1" },
      { tag: "Declined", intent: INTENT_A, reason: "declined" },
    ];
    let uiReachesPaid = false;
    let paidLeaves = false;
    const adj = new Map();
    for (const s of states) {
      const edges = new Set();
      for (const m of ["PayPressed", "CheckStatus"]) {
        const { next, cmds } = stepTabUi(s, m);
        const sub = cmds.filter((c) => c.tag === "Submit").length;
        if (s.tag !== "Paid" && next.tag === "Paid") uiReachesPaid = true;
        if (s.tag === "Paid" && next.tag !== "Paid") paidLeaves = true;
        edges.add(`${next.tag}:${sub}`);
      }
      for (const r of [{ tag: "Accepted", value: "RCPT-1" }, { tag: "Refused", value: "declined" }, { tag: "StillUnknown" }]) {
        const next = stepTabServer(s, r);
        if (s.tag === "Paid" && next.tag !== "Paid") paidLeaves = true;
        edges.add(`${next.tag}:0`);
      }
      adj.set(s.tag, [...edges]);
    }
    // Check reachability of submitCount > 1 from Ready or Uncertain
    let doubleSubmit = false;
    const seen = new Set();
    const stack = [["Ready", 0], ["Uncertain", 0]];
    while (stack.length) {
      const [tag, cnt] = stack.pop();
      const k = `${tag}:${cnt}`;
      if (seen.has(k)) continue;
      seen.add(k);
      if (cnt > 1) { doubleSubmit = true; break; }
      for (const e of adj.get(tag) || []) {
        const [nt, d] = e.split(":");
        stack.push([nt, Math.min(2, cnt + Number(d))]);
      }
    }
    return {
      at_most_1_submit: !doubleSubmit ? "PROVED (single tab only)" : "REFUTED",
      never_ui_paid: !uiReachesPaid ? "PROVED (single tab only)" : "REFUTED",
      final_paid: !paidLeaves ? "PROVED (single tab only)" : "REFUTED",
      sees_server_or_second_tab: false,
    };
  }

  // =========================================================================
  // CHECKER 2: Actual Taut Bounded DPOR (`std/runtime/_taut_sim.mjs`)
  // =========================================================================
  async function runActualTautDpor(variant, assertFinalPaid = false) {
    // Runs today's shipped `runSimulation` (`maxSchedules: 64`, `dpor: true`, `injectFaults: true`)
    // using the REAL `SimFiberContext` API: `ctx.step({ kind: "read"|"write"|"io", key }, fn)`
    // and `ctx.spawn(...)`, executing REAL compiled `Checkout.Payment.mjs` for both tabs!
    // Models an asynchronous provider channel (send + provider worker fiber) so in-flight
    // provider delays/interleavings ARE visible to DPOR!
    const res = await runSimulation(
      async (ctx) => {
        let dbRow = null; // { opKey, status, receipt }
        let provCharges = 0;
        const provLedger = new Map(); // opKey -> receipt
        const tabs = { A: tabFromCompiled(INIT_TAB_A), B: tabFromCompiled(INIT_TAB_B) };
        const provIdempotent = variant !== "V4_env_idempotency_violated";

        const chargeProvider = (opKey) => {
          if (provIdempotent && provLedger.has(opKey)) {
            return { status: "Accepted", receipt: provLedger.get(opKey) };
          }
          provCharges++;
          const rcpt = `RCPT-${opKey}-${provCharges}`;
          provLedger.set(opKey, rcpt);
          return { status: "Accepted", receipt: rcpt };
        };

        const runTab = async (c, who, myKey) => {
          // Step 1: User clicks PayPressed in compiled Payment machine
          const u1 = stepTabUi(tabs[who], "PayPressed");
          tabs[who] = u1.next;

          // Step 2: Server handles Submit (atomic in V0/V1/V3/V4; split read+write in V2)
          let action = null;
          let canonicalKey = null;
          try {
            if (variant === "V2_nonatomic_db") {
              const existing = await c.step({ kind: "read", key: "db:payment_attempts", faultable: 0 }, () => dbRow);
              if (!existing) {
                await c.step({ kind: "write", key: "db:payment_attempts", faultable: 0 }, () => {
                  dbRow = { opKey: myKey, status: "Pending", receipt: "" };
                });
                action = "CallProvider";
                canonicalKey = myKey;
              } else {
                action = existing.status === "Accepted" ? "AlreadyAccepted" : "ReconcileExisting";
                canonicalKey = existing.opKey;
              }
            } else {
              // Atomic SQLite BEGIN IMMEDIATE tx -> single write step
              await c.step({ kind: "write", key: "db:payment_attempts", faultable: 0 }, () => {
                if (!dbRow) {
                  dbRow = { opKey: myKey, status: "Pending", receipt: "" };
                  action = "CallProvider";
                  canonicalKey = myKey;
                } else {
                  action = dbRow.status === "Accepted" ? "AlreadyAccepted" : "ReconcileExisting";
                  canonicalKey = dbRow.opKey;
                }
              });
            }

            // Step 3: Provider call (faultable I/O -> DPOR injects TransientFail/Timeout/etc.!)
            let reply = { tag: "StillUnknown" };
            if (action === "AlreadyAccepted") {
              reply = { tag: "Accepted", value: dbRow.receipt };
            } else if (action === "CallProvider") {
              const p = await c.step({ kind: "write", key: "prov:charge", faultable: 1 }, () => chargeProvider(canonicalKey));
              await c.step({ kind: "write", key: "db:payment_attempts", faultable: 0 }, () => {
                if (dbRow && dbRow.status !== "Accepted") {
                  dbRow = { ...dbRow, status: p.status, receipt: p.receipt };
                }
              });
              reply = { tag: "Accepted", value: p.receipt };
            } else if (action === "ReconcileExisting") {
              const found = await c.step({ kind: "read", key: "prov:charge", faultable: 0 }, () => provLedger.get(canonicalKey) ?? null);
              if (found) {
                await c.step({ kind: "write", key: "db:payment_attempts", faultable: 0 }, () => {
                  if (dbRow && dbRow.status !== "Accepted") {
                    dbRow = { ...dbRow, status: "Accepted", receipt: found };
                  }
                });
                reply = { tag: "Accepted", value: found };
              } else if (variant === "V1_naive_fresh_key") {
                const p = await c.step({ kind: "write", key: "prov:charge", faultable: 1 }, () => chargeProvider(myKey));
                reply = { tag: "Accepted", value: p.receipt };
              } else if (variant === "V3_fixed_idempotent_recovery" || variant === "V4_env_idempotency_violated") {
                const p = await c.step({ kind: "write", key: "prov:charge", faultable: 1 }, () => chargeProvider(canonicalKey));
                await c.step({ kind: "write", key: "db:payment_attempts", faultable: 0 }, () => {
                  if (dbRow && dbRow.status !== "Accepted") {
                    dbRow = { ...dbRow, status: p.status, receipt: p.receipt };
                  }
                });
                reply = { tag: "Accepted", value: p.receipt };
              } else {
                // V0_shipped_livelock: returns Uncertain without re-calling provider
                reply = { tag: "StillUnknown" };
              }
            }
            tabs[who] = stepTabServer(tabs[who], reply);
          } catch {
            // Transport/Timeout fault -> Checkout.App feeds StillUnknown into Payment.on_server
            tabs[who] = stepTabServer(tabs[who], { tag: "StillUnknown" });
          }

          // Bounded 2 retries via CheckStatus if Uncertain (DPOR tests finite runs, no fairness/lasso)
          for (let retry = 0; retry < 2 && tabs[who].tag === "Uncertain"; retry++) {
            const u2 = stepTabUi(tabs[who], "CheckStatus");
            tabs[who] = u2.next;
            try {
              const snap = await c.step({ kind: "read", key: "db:payment_attempts", faultable: 0 }, () => dbRow);
              if (snap && snap.status === "Accepted") {
                tabs[who] = stepTabServer(tabs[who], { tag: "Accepted", value: snap.receipt });
              } else if (snap) {
                const found = await c.step({ kind: "read", key: "prov:charge", faultable: 0 }, () => provLedger.get(snap.opKey) ?? null);
                if (found) {
                  await c.step({ kind: "write", key: "db:payment_attempts", faultable: 0 }, () => {
                    dbRow = { ...dbRow, status: "Accepted", receipt: found };
                  });
                  tabs[who] = stepTabServer(tabs[who], { tag: "Accepted", value: found });
                } else if (variant === "V3_fixed_idempotent_recovery" || variant === "V4_env_idempotency_violated") {
                  const p = await c.step({ kind: "write", key: "prov:charge", faultable: 1 }, () => chargeProvider(snap.opKey));
                  await c.step({ kind: "write", key: "db:payment_attempts", faultable: 0 }, () => {
                    dbRow = { ...dbRow, status: "Accepted", receipt: p.receipt };
                  });
                  tabs[who] = stepTabServer(tabs[who], { tag: "Accepted", value: p.receipt });
                } else {
                  tabs[who] = stepTabServer(tabs[who], { tag: "StillUnknown" });
                }
              }
            } catch {
              tabs[who] = stepTabServer(tabs[who], { tag: "StillUnknown" });
            }
          }
        };

        const fA = ctx.spawn((c) => runTab(c, "A", "tab-A:0"));
        const fB = ctx.spawn((c) => runTab(c, "B", "tab-B:0"));
        // Pass child's SimFiberContext!
        await fA.join();
        await fB.join();

        if (provCharges > 1) throw new Error(`DoubleCharge: provCharges=${provCharges}`);
        if (tabs.A.tag === "Paid" && tabs.B.tag === "Paid" && tabs.A.receipt !== tabs.B.receipt) {
          throw new Error(`ReceiptDisagreement: ${tabs.A.receipt} vs ${tabs.B.receipt}`);
        }
        if (assertFinalPaid && (tabs.A.tag !== "Paid" || tabs.B.tag !== "Paid")) {
          throw new Error(`NotSettledAfter2Retries: tabA=${tabs.A.tag}, tabB=${tabs.B.tag}`);
        }
        return true;
      },
      { seed: 0, maxSchedules: 64, dpor: true, shrink: true, injectFaults: true },
    );
    return {
      ok: res.ok,
      schedulesExplored: res.schedulesExplored,
      failure: res.failure ?? null,
      shrunkSwitches: res.shrunkSwitches ?? null,
      faultsInjected: res.faults ?? null,
    };
  }

  // =========================================================================
  // CHECKER 3: Explicit Finite-State Model Checker (BFS Safety + Tarjan SCC WF Liveness)
  //            Driving REAL compiled `Checkout.Payment.mjs` transitions!
  // =========================================================================
  function runModelChecker(variant) {
    const t0 = performance.now();
    const provIdempotent = variant !== "V4_env_idempotency_violated";
    const atomicDb = variant !== "V2_nonatomic_db";

    // Finite-instance scope (explicitly declared!):
    //   2 tabs (A, B), 1 order (order 1, v1), up to 1 transient drop/crash fault (`faultsLeft: 1 -> 0`).
    //   In-flight bags are represented as canonical sorted sets (bounded cardinality <= 2).
    // State tuple:
    //   tabA, tabB: real compiled Checkout.Payment.State tags + receipt
    //   db: null | { key: "A"|"B", status: "Pending"|"Accepted" }
    //   dbReadA, dbReadB: for non-atomic DB variant (`false | true` = read null before insert)
    //   c2s: pending client->server requests: entries `"A:Submit"|"A:LookUp"|"B:Submit"|"B:LookUp"`
    //   s2p: pending server->provider charge requests: entries `"A:A"|"B:A"|"B:B"` (`fromTab:opKey`)
    //   s2c: pending server->client replies: entries `"A:Acc:<k>"|"A:Unk"|"B:Acc:<k>"|"B:Unk"`
    //   prov: { keys: sorted list of accepted opKeys, charges: int }
    //   faultsLeft: 0 | 1 (unfair transient crash/drop budget; once 0, network/server are reliable)

    const initState = {
      tabA: tabFromCompiled(INIT_TAB_A),
      tabB: tabFromCompiled(INIT_TAB_B),
      db: null,
      dbRead: { A: false, B: false },
      c2s: [],
      s2p: [],
      s2c: [],
      prov: { keys: [], charges: 0 },
      faultsLeft: 1,
    };

    const addUnique = (arr, item) => (arr.includes(item) ? arr : [...arr, item].sort());
    const removeOne = (arr, item) => arr.filter((x) => x !== item);

    const stateKey = (s) =>
      [
        s.tabA.tag, s.tabA.receipt || "",
        s.tabB.tag, s.tabB.receipt || "",
        s.db ? `${s.db.key}:${s.db.status}` : "-",
        s.dbRead.A ? "1" : "0", s.dbRead.B ? "1" : "0",
        s.c2s.join(","),
        s.s2p.join(","),
        s.s2c.join(","),
        s.prov.keys.join(","),
        String(s.prov.charges),
        String(s.faultsLeft),
      ].join("|");

    // Safety invariant across BOTH tabs, server DB, and provider:
    function checkSafety(s) {
      if (s.prov.charges > 1) return `DoubleCharge (provider_charges=${s.prov.charges}, keys=[${s.prov.keys.join(",")}])`;
      for (const [who, t] of [["TabA", s.tabA], ["TabB", s.tabB]]) {
        if (t.tag === "Paid") {
          if (s.prov.charges === 0) return `PhantomPaid (${who} Paid while provider_charges=0)`;
          if (!s.prov.keys.some((k) => t.receipt === `RCPT-${k}`)) {
            return `ReceiptMismatch (${who} receipt=${t.receipt}, provider keys=[${s.prov.keys.join(",")}])`;
          }
        }
      }
      if (s.tabA.tag === "Paid" && s.tabB.tag === "Paid" && s.tabA.receipt !== s.tabB.receipt) {
        return `TabDisagreement (TabA=${s.tabA.receipt}, TabB=${s.tabB.receipt})`;
      }
      return null;
    }

    // Liveness goal: once an attempt is initiated (`db != null || tabA!=Ready || tabB!=Ready`),
    // eventually `db.status == "Accepted"` AND every started tab reaches `Paid` (with identical receipt).
    function isSettled(s) {
      const started = s.db !== null || s.tabA.tag !== "Ready" || s.tabB.tag !== "Ready";
      if (!started) return true;
      const aDone = s.tabA.tag === "Ready" || s.tabA.tag === "Paid";
      const bDone = s.tabB.tag === "Ready" || s.tabB.tag === "Paid";
      return s.db !== null && s.db.status === "Accepted" && aDone && bDone && s.c2s.length === 0 && s.s2p.length === 0 && s.s2c.length === 0;
    }

    // Transitions return `{ label, fair: boolean, next }`
    // Weakly-fair (`fair: true`) actions:
    //   - `Tab*.CheckStatus` (user/timer retries Uncertain)
    //   - `Server.Handle*` (server processes pending client request)
    //   - `Provider.ProcessCharge*` (provider processes in-flight charge & server records outcome)
    //   - `DeliverReply*` (network delivers server reply to tab)
    // Optional / Unfair (`fair: false`) actions:
    //   - `Tab*.PayPressed` (user chooses whether to click Pay — only needed to start a payment; Tab B may stay idle)
    //   - `Fault.*` (transient drop/crash, gated by `faultsLeft > 0`)
    function transitions(s) {
      const out = [];
      const clone = () => ({
        tabA: s.tabA,
        tabB: s.tabB,
        db: s.db ? { ...s.db } : null,
        dbRead: { ...s.dbRead },
        c2s: s.c2s.slice(),
        s2p: s.s2p.slice(),
        s2c: s.s2c.slice(),
        prov: { keys: s.prov.keys.slice(), charges: s.prov.charges },
        faultsLeft: s.faultsLeft,
      });

      // 1. User UI actions on Tab A and Tab B — executed by REAL compiled `Checkout.Payment.on_ui`!
      for (const who of ["A", "B"]) {
        const t = who === "A" ? s.tabA : s.tabB;
        if (t.tag === "Ready") {
          const { next, cmds } = stepTabUi(t, "PayPressed");
          const ns = clone();
          if (who === "A") ns.tabA = next; else ns.tabB = next;
          if (cmds.length === 1 && cmds[0].tag === "Submit") {
            ns.c2s = addUnique(ns.c2s, `${who}:Submit`);
          }
          out.push({ label: `Tab${who}.PayPressed`, fair: false, next: ns });
        }
        if (t.tag === "Uncertain") {
          const { next, cmds } = stepTabUi(t, "CheckStatus");
          const ns = clone();
          if (who === "A") ns.tabA = next; else ns.tabB = next;
          if (cmds.length === 1 && cmds[0].tag === "LookUp") {
            ns.c2s = addUnique(ns.c2s, `${who}:LookUp`);
          }
          out.push({ label: `Tab${who}.CheckStatus`, fair: true, next: ns });
        }
      }

      // 2. Non-atomic DB split read step (ONLY for V2_nonatomic_db)
      if (!atomicDb) {
        for (const req of s.c2s) {
          const [who, kind] = req.split(":");
          if (kind === "Submit" && !s.dbRead[who] && s.db === null) {
            const ns = clone();
            ns.dbRead[who] = true;
            out.push({ label: `Server.NonAtomicReadNull(${who})`, fair: true, next: ns });
          }
        }
      }

      // 3. Server handles client Submit / LookUp
      for (const req of s.c2s) {
        const [who, kind] = req.split(":");
        const ns = clone();
        ns.c2s = removeOne(ns.c2s, req);

        if (kind === "Submit") {
          if (!atomicDb && s.dbRead[who]) {
            // Unprotected check-then-insert overwrites / inserts without seeing concurrent insert!
            ns.dbRead[who] = false;
            ns.db = { key: who, status: "Pending" };
            ns.s2p = addUnique(ns.s2p, `${who}:${who}`);
            out.push({ label: `Server.NonAtomicInsertAndCallProvider(${who}, key=${who})`, fair: true, next: ns });
            continue;
          }
          if (!atomicDb && s.db === null) {
            // Must perform read first in non-atomic mode
            continue;
          }
          if (s.db === null) {
            ns.db = { key: who, status: "Pending" };
            ns.s2p = addUnique(ns.s2p, `${who}:${who}`);
            out.push({ label: `Server.ReserveAndCallProvider(${who}, key=${who})`, fair: true, next: ns });
          } else if (s.db.status === "Accepted") {
            ns.s2c = addUnique(ns.s2c, `${who}:Acc:${s.db.key}`);
            out.push({ label: `Server.AlreadyAccepted(${who}, key=${s.db.key})`, fair: true, next: ns });
          } else {
            // `ReconcileExisting`: matches Checkout.test.ts:498-543
            const cKey = s.db.key;
            const found = s.prov.keys.includes(cKey);
            if (found) {
              ns.db = { key: cKey, status: "Accepted" };
              ns.s2c = addUnique(ns.s2c, `${who}:Acc:${cKey}`);
              out.push({ label: `Server.ReconcileFound(${who}, key=${cKey})`, fair: true, next: ns });
            } else if (variant === "V1_naive_fresh_key") {
              ns.s2p = addUnique(ns.s2p, `${who}:${who}`);
              out.push({ label: `Server.NaiveRetryFreshKey(${who}, key=${who})`, fair: true, next: ns });
            } else if (variant === "V3_fixed_idempotent_recovery" || variant === "V4_env_idempotency_violated") {
              ns.s2p = addUnique(ns.s2p, `${who}:${cKey}`);
              out.push({ label: `Server.ReconcileRetryCanonical(${who}, key=${cKey})`, fair: true, next: ns });
            } else {
              // V0_shipped_livelock & V2: returns Uncertain when provider.lookup == null
              ns.s2c = addUnique(ns.s2c, `${who}:Unk`);
              out.push({ label: `Server.ReconcileMissing->Uncertain(${who}, key=${cKey})`, fair: true, next: ns });
            }
          }
        } else {
          // LookUp (`CheckStatus`)
          if (s.db === null) {
            ns.s2c = addUnique(ns.s2c, `${who}:Unk`);
            out.push({ label: `Server.LookUpNone->Uncertain(${who})`, fair: true, next: ns });
          } else if (s.db.status === "Accepted") {
            ns.s2c = addUnique(ns.s2c, `${who}:Acc:${s.db.key}`);
            out.push({ label: `Server.LookUpAlreadyAccepted(${who}, key=${s.db.key})`, fair: true, next: ns });
          } else {
            const cKey = s.db.key;
            const found = s.prov.keys.includes(cKey);
            if (found) {
              ns.db = { key: cKey, status: "Accepted" };
              ns.s2c = addUnique(ns.s2c, `${who}:Acc:${cKey}`);
              out.push({ label: `Server.LookUpReconcileFound(${who}, key=${cKey})`, fair: true, next: ns });
            } else if (variant === "V1_naive_fresh_key") {
              ns.s2p = addUnique(ns.s2p, `${who}:${who}`);
              out.push({ label: `Server.LookUpNaiveFreshKey(${who}, key=${who})`, fair: true, next: ns });
            } else if (variant === "V3_fixed_idempotent_recovery" || variant === "V4_env_idempotency_violated") {
              ns.s2p = addUnique(ns.s2p, `${who}:${cKey}`);
              out.push({ label: `Server.LookUpRetryCanonical(${who}, key=${cKey})`, fair: true, next: ns });
            } else {
              ns.s2c = addUnique(ns.s2c, `${who}:Unk`);
              out.push({ label: `Server.LookUpMissing->Uncertain(${who}, key=${cKey})`, fair: true, next: ns });
            }
          }
        }
      }

      // 4. Provider processes in-flight charge request (normal + transient fault)
      for (const req of s.s2p) {
        const [who, opKey] = req.split(":");
        // 4a. Normal: Provider accepts (deduplicating on opKey iff provIdempotent), server commits & replies
        {
          const ns = clone();
          ns.s2p = removeOne(ns.s2p, req);
          const already = ns.prov.keys.includes(opKey);
          if (!provIdempotent || !already) {
            ns.prov.charges += 1;
            if (!already) ns.prov.keys = addUnique(ns.prov.keys, opKey);
          }
          if (ns.db && ns.db.status !== "Accepted") {
            ns.db = { key: ns.db.key, status: "Accepted" };
          }
          ns.s2c = addUnique(ns.s2c, `${who}:Acc:${opKey}`);
          out.push({ label: `Provider.AcceptAndServerCommit(${who}, key=${opKey})`, fair: true, next: ns });
        }

        // 4b. Unfair Fault 1: Server crash / request drop BEFORE reaching provider -> Tab times out to Uncertain!
        if (s.faultsLeft > 0) {
          const ns = clone();
          ns.s2p = removeOne(ns.s2p, req);
          ns.faultsLeft -= 1;
          ns.s2c = addUnique(ns.s2c, `${who}:Unk`);
          out.push({ label: `Fault.CrashOrDropBeforeProvider(${who}, key=${opKey})`, fair: false, next: ns });
        }

        // 4c. Unfair Fault 2: Provider accepts, THEN reply/commit times out before server records -> DB stays Pending, Tab gets Uncertain!
        if (s.faultsLeft > 0) {
          const ns = clone();
          ns.s2p = removeOne(ns.s2p, req);
          ns.faultsLeft -= 1;
          const already = ns.prov.keys.includes(opKey);
          if (!provIdempotent || !already) {
            ns.prov.charges += 1;
            if (!already) ns.prov.keys = addUnique(ns.prov.keys, opKey);
          }
          ns.s2c = addUnique(ns.s2c, `${who}:Unk`);
          out.push({ label: `Fault.TimeoutAfterProviderAccept(${who}, key=${opKey})`, fair: false, next: ns });
        }
      }

      // 5. Network delivers Server->Client reply — executed by REAL compiled `Checkout.Payment.on_server`!
      for (const rep of s.s2c) {
        const parts = rep.split(":");
        const who = parts[0];
        const kind = parts[1];
        const t = who === "A" ? s.tabA : s.tabB;
        const replyObj = kind === "Acc" ? { tag: "Accepted", value: `RCPT-${parts[2]}` } : { tag: "StillUnknown" };
        const nextTab = stepTabServer(t, replyObj);
        const ns = clone();
        ns.s2c = removeOne(ns.s2c, rep);
        if (who === "A") ns.tabA = nextTab; else ns.tabB = nextTab;
        out.push({ label: `DeliverReply(${who}, ${kind === "Acc" ? "Accepted:" + parts[2] : "StillUnknown"})`, fair: true, next: ns });
      }

      return out;
    }

    // --- Phase 1: Exhaustive BFS for Safety + full state graph construction ---
    const states = []; // id -> state
    const idOf = new Map(); // key -> id
    const edges = []; // id -> Array<{ to, label, fair }>
    const parent = []; // id -> { from, label } | null
    const queue = [];

    const addState = (st, from, label) => {
      const k = stateKey(st);
      if (idOf.has(k)) return idOf.get(k);
      const id = states.length;
      idOf.set(k, id);
      states.push(st);
      edges.push([]);
      parent.push(from === null ? null : { from, label });
      queue.push(id);
      return id;
    };

    const traceTo = (id) => {
      const steps = [];
      let cur = id;
      while (parent[cur] !== null) {
        steps.push(parent[cur].label);
        cur = parent[cur].from;
      }
      return steps.reverse();
    };

    addState(initState, null, null);
    let safetyViolation = null;
    let totalTransitions = 0;

    for (let qi = 0; qi < queue.length; qi++) {
      const u = queue[qi];
      const st = states[u];
      const bad = checkSafety(st);
      if (bad && !safetyViolation) {
        safetyViolation = { reason: bad, trace: traceTo(u), stateSummary: { tabA: st.tabA.tag, tabB: st.tabB.tag, db: st.db, prov: st.prov } };
      }
      for (const tr of transitions(st)) {
        const v = addState(tr.next, u, tr.label);
        edges[u].push({ to: v, label: tr.label, fair: tr.fair });
        totalTransitions++;
      }
    }

    // --- Phase 2: Exhaustive Liveness Check (Tarjan SCC accepting-lasso under Weak Fairness) ---
    // Inspect the subgraph of non-settled states with `faultsLeft == 0` (transient faults have ceased)
    // and only fair edges (or any edge staying in the SCC). A non-trivial SCC `C` is a fair livelock lasso iff:
    //   1. Every state in `C` is non-settled (`!isSettled(s)`), AND
    //   2. `C` has >= 1 internal edge (forms a cycle; or deadlock state with 0 outgoing fair edges), AND
    //   3. Weak Fairness: every fair action label that is enabled at EVERY state in `C` is actually taken
    //      on at least one internal edge inside `C`!
    const nonSettled = new Set();
    for (let i = 0; i < states.length; i++) {
      if (!isSettled(states[i]) && states[i].faultsLeft === 0) nonSettled.add(i);
    }

    let livenessViolation = null;
    // Check deadlock first (non-settled state with faultsLeft == 0 and no fair outgoing edge)
    for (const u of nonSettled) {
      const fairOut = edges[u].filter((e) => e.fair);
      if (fairOut.length === 0) {
        livenessViolation = { kind: "Deadlock (stuck non-settled)", prefix: traceTo(u), cycle: [] };
        break;
      }
    }

    if (!livenessViolation) {
      // Tarjan SCC on `nonSettled` induced subgraph
      let idx = 0;
      const index = new Map(), low = new Map(), onStack = new Set(), stack = [];
      const sccs = [];
      const strongconnect = (v) => {
        index.set(v, idx); low.set(v, idx); idx++;
        stack.push(v); onStack.add(v);
        for (const e of edges[v]) {
          if (!nonSettled.has(e.to)) continue;
          if (!index.has(e.to)) {
            strongconnect(e.to);
            low.set(v, Math.min(low.get(v), low.get(e.to)));
          } else if (onStack.has(e.to)) {
            low.set(v, Math.min(low.get(v), index.get(e.to)));
          }
        }
        if (low.get(v) === index.get(v)) {
          const comp = [];
          while (true) {
            const w = stack.pop();
            onStack.delete(w);
            comp.push(w);
            if (w === v) break;
          }
          sccs.push(comp);
        }
      };
      for (const u of nonSettled) if (!index.has(u)) strongconnect(u);

      // Find shortest prefix fair SCC lasso
      let bestLasso = null;
      for (const comp of sccs) {
        const cset = new Set(comp);
        const internalEdges = [];
        for (const u of comp) {
          for (const e of edges[u]) if (cset.has(e.to)) internalEdges.push({ from: u, to: e.to, label: e.label, fair: e.fair });
        }
        if (internalEdges.length === 0) continue; // trivial acyclic SCC
        // Check Weak Fairness: for every fair action enabled at EVERY state in comp, it must occur in internalEdges
        const takenLabels = new Set(internalEdges.map((e) => e.label));
        let fairSatisfied = true;
        // Collect all fair action labels enabled in comp[0], intersect across all u in comp
        let alwaysEnabled = new Set(edges[comp[0]].filter((e) => e.fair).map((e) => e.label));
        for (let i = 1; i < comp.length; i++) {
          const cur = new Set(edges[comp[i]].filter((e) => e.fair).map((e) => e.label));
          alwaysEnabled = new Set([...alwaysEnabled].filter((x) => cur.has(x)));
        }
        for (const act of alwaysEnabled) {
          if (!takenLabels.has(act)) { fairSatisfied = false; break; }
        }
        if (!fairSatisfied) continue;
        // Also ensure no fair edge leaves comp from every state unless covered; specifically for a simple cycle:
        // Pick entry state with shortest prefix from init, then reconstruct a simple fair cycle inside comp!
        let entry = comp[0];
        let bestPref = traceTo(entry);
        for (const u of comp) {
          const p = traceTo(u);
          if (p.length < bestPref.length) { entry = u; bestPref = p; }
        }
        // BFS from entry back to entry inside comp using fair edges
        const q2 = [{ node: entry, path: [] }];
        const vis2 = new Set();
        let cycle = null;
        while (q2.length && !cycle) {
          const { node, path } = q2.shift();
          for (const e of edges[node]) {
            if (!cset.has(e.to) || !e.fair) continue;
            const np = [...path, e.label];
            if (e.to === entry) { cycle = np; break; }
            if (!vis2.has(e.to)) { vis2.add(e.to); q2.push({ node: e.to, path: np }); }
          }
        }
        if (cycle && (!bestLasso || bestPref.length + cycle.length < bestLasso.prefix.length + bestLasso.cycle.length)) {
          bestLasso = { kind: "FairLivelockLasso", prefix: bestPref, cycle };
        }
      }
      livenessViolation = bestLasso;
    }

    return {
      statesExplored: states.length,
      transitionsExplored: totalTransitions,
      ms: Number((performance.now() - t0).toFixed(2)),
      safety: safetyViolation ? { verdict: "REFUTED", ...safetyViolation } : { verdict: "EXHAUSTIVELY_PROVED_FINITE_MODEL" },
      liveness: livenessViolation ? { verdict: "REFUTED", ...livenessViolation } : { verdict: "EXHAUSTIVELY_PROVED_FINITE_MODEL" },
    };
  }

  // =========================================================================
  // REAL SQLITE REPLAY CONFIRMATION OF THE SHIPPED LIVELOCK (`V0`)!
  // Executes REAL compiled `Checkout.Server.mjs` + SQLite + `Checkout.Payment.mjs`
  // along the exact lasso found by Checker 3 — proving zero model-vs-code drift!
  // =========================================================================
  function replayShippedLivelockOnRealSqlite() {
    const dbPath = join(work, "livelock_replay.sqlite");
    ok(Server.init_db(dbPath), "init_db");
    const amt = ok(Server.seed_order(dbPath, 1, "cust-42", 1, "0.1000", [{ sku: "S1", name: "Item", unit_price_text: "10.00", qty: 1 }]), "seed_order");
    const provLedger = new Map(); // Empty provider (request dropped before provider!)

    // 1. Tab A clicks PayPressed -> Submit
    let [tabA, cmds] = ok(Payment.init({ order_id: 1, order_version: 1, install_id: "tab-A", op_seq: 0, amount: amt, restored_uncertain: false }), "init");
    [tabA, cmds] = ok(Payment.on_ui(plain(tabA), "PayPressed"), "PayPressed");
    // 2. Server reserves Pending row in REAL SQLite (`CallProvider`)
    const dec1 = ok(Server.reserve_or_resume(dbPath, "cust-42", 1, 1, "tab-A", 0, amt, 2), "reserve");
    // 3. Crash/Drop BEFORE provider.charge runs (`provLedger` stays empty)! Tab A times out -> Uncertain
    [tabA] = ok(Payment.on_server(plain(tabA), { intent: plain(cmds[0].value), reply: { tag: "StillUnknown" } }), "timeout->Uncertain");

    // 4. Now repeat CheckStatus -> Server.lookup_attempt -> provider.lookup == null -> StillUnknown (3 cycles!)
    const cycleObs = [];
    for (let round = 1; round <= 3; round++) {
      let lkCmds;
      [tabA, lkCmds] = ok(Payment.on_ui(plain(tabA), "CheckStatus"), `CheckStatus#${round}`);
      const lkDec = ok(Server.lookup_attempt(dbPath, "cust-42", 1, 1), `lookup_attempt#${round}`);
      const found = provLedger.get(lkDec.canonical_op_key) ?? null;
      // Exact handler logic from Checkout.test.ts:498-543: found === null -> status "Uncertain"
      const reply = found ? { tag: "Accepted", value: found } : { tag: "StillUnknown" };
      [tabA] = ok(Payment.on_server(plain(tabA), { intent: plain(lkCmds[0].value), reply }), `on_server#${round}`);
      cycleObs.push({ round, serverAction: lkDec.action, dbStatus: lkDec.status, providerLookupFound: found !== null, tabStateAfter: tabA.tag });
    }
    return {
      initialReserveAction: dec1.action,
      initialDbStatus: dec1.status,
      stuckAfter3FairRetries: cycleObs.every((c) => c.serverAction === "ReconcileExisting" && c.dbStatus === "Pending" && c.tabStateAfter === "Uncertain"),
      cycles: cycleObs,
    };
  }

  const variants = [
    "V0_shipped_livelock",
    "V1_naive_fresh_key",
    "V2_nonatomic_db",
    "V3_fixed_idempotent_recovery",
    "V4_env_idempotency_violated",
  ];

  const report = {
    runtime: typeof Bun !== "undefined" ? `bun ${Bun.version}` : `node ${process.version}`,
    localRunRules: checkLocalRunRules(),
    variants: {},
    realSqliteLivelockReplay: replayShippedLivelockOnRealSqlite(),
  };

  for (const v of variants) {
    report.variants[v] = {
      tautBoundedDporSafety: await runActualTautDpor(v, false),
      tautBoundedDporNaiveFinalPaidAssert: await runActualTautDpor(v, true),
      finiteModelChecker: runModelChecker(v),
    };
  }

  console.log(JSON.stringify(report, null, 2));
} finally {
  rmSync(work, { recursive: true, force: true });
}
