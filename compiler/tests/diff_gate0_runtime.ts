/**
 * Gate 0 Wave A Track 2 — Runtime Honesty Fixes Dual-Runtime Test Suite
 * (RFC-0001 P0-3 `_taut_ui.mjs`, P0-4 `_taut_sim.mjs`, P0-7 `_taut_rpc.mjs`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_gate0_runtime.ts
 *   node compiler/tests/diff_gate0_runtime.ts
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

let checks = 0;
function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
  checks++;
}

function findTsc(): string | null {
  const candidates = [
    "/Users/givigelashvili/Library/pnpm/tsc",
    resolve(REPO_ROOT, "node_modules/.bin/tsc"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  const w = spawnSync("which", ["tsc"], { encoding: "utf8" });
  return w.status === 0 && w.stdout.trim() ? w.stdout.trim() : null;
}

function findTautc(): string | null {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) return resolve(args[++i]);
  }
  if (process.env.TAUTC_BIN && existsSync(process.env.TAUTC_BIN)) return resolve(process.env.TAUTC_BIN);
  for (const c of [resolve(__dirname, "../tautc"), "/tmp/tautc-g0-rt", "/tmp/tautc-g0-std"]) {
    if (existsSync(c)) return c;
  }
  return null;
}

const flushMicrotasks = () => new Promise<void>((r) => setTimeout(r, 5));

async function runSuite(): Promise<void> {
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  const ui = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_ui.mjs")).href);
  const sim = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_sim.mjs")).href);
  const rpc = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_rpc.mjs")).href);

  const tempDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(d);
    return d;
  };

  try {
    // =========================================================================
    // §1 P0-3: `_taut_ui.mjs` Unified 6-Step Transition Contract
    // =========================================================================
    {
      // 1a. Nested re-entrant dispatch inside subscriber preserves committed FIFO command order
      // (perform A MUST start strictly before perform B, and A -> B -> C preserves order)
      const performed: string[] = [];
      const observedSteps: Array<{ step: number; rev: number }> = [];
      const ctrl = ui.createTautController({
        init: () => ({ step: 0 }),
        update: (s: { step: number }, m: string) => {
          if (m === "A") return { state: { step: 1 }, cmds: ["cmdA1", "cmdA2"] };
          if (m === "B") return { state: { step: 2 }, cmds: ["cmdB1", "cmdB2"] };
          if (m === "C") return { state: { step: 3 }, cmds: ["cmdC"] };
          return s;
        },
        perform: async (cmd: string) => {
          performed.push(cmd);
        },
      });
      ctrl.subscribe(() => {
        const snap = ctrl.getSnapshot();
        observedSteps.push({ step: snap.state.step, rev: snap.revision });
        if (snap.state.step === 1) ctrl.dispatch("B");
        if (snap.state.step === 2) ctrl.dispatch("C");
      });
      ctrl.dispatch("A");
      await flushMicrotasks();
      check(
        JSON.stringify(performed) === '["cmdA1","cmdA2","cmdB1","cmdB2","cmdC"]',
        `nested dispatch reordered commands: expected [cmdA1,cmdA2,cmdB1,cmdB2,cmdC], got ${JSON.stringify(performed)}`,
      );
      check(
        JSON.stringify(observedSteps) === '[{"step":1,"rev":1},{"step":2,"rev":2},{"step":3,"rev":3}]',
        `nested dispatch subscriber observation order wrong: ${JSON.stringify(observedSteps)}`,
      );
      ctrl.destroy();

      // 1b. autoStart: false does NOT start reads/subs/cmds or accept dispatches before start();
      // post-destroy() dispatches are ignored
      let preLoads = 0;
      let preSubs = 0;
      let prePerforms = 0;
      let preUpdates = 0;
      const ctrlDelayed = ui.createTautController({
        autoStart: false,
        init: () => ({ state: { n: 0 }, cmds: ["boot"] }),
        update: (s: { n: number }, m: string) => {
          preUpdates++;
          return m === "inc" ? { state: { n: s.n + 1 }, cmds: ["afterInc"] } : s;
        },
        needs: (s: { n: number }) => [{ key: "item", req: s.n }],
        load: async () => {
          preLoads++;
          return undefined;
        },
        subscriptions: (s: { n: number }) => [
          {
            key: "tick",
            sourceId: s.n,
            start: () => {
              preSubs++;
              return () => {};
            },
          },
        ],
        perform: async () => {
          prePerforms++;
        },
      });
      check(ctrlDelayed.started === false, "autoStart:false controller must start with started=false");
      ctrlDelayed.dispatch("inc");
      ctrlDelayed.dispatchServer("inc");
      ctrlDelayed.settle("inc");
      await flushMicrotasks();
      check(
        preUpdates === 0 && preLoads === 0 && preSubs === 0 && prePerforms === 0 && ctrlDelayed.getSnapshot().revision === 0,
        `autoStart:false ran work before start(): updates=${preUpdates} loads=${preLoads} subs=${preSubs} performs=${prePerforms} rev=${ctrlDelayed.getSnapshot().revision}`,
      );
      ctrlDelayed.start();
      await flushMicrotasks();
      check(
        ctrlDelayed.started === true && Number(preLoads) === 1 && Number(preSubs) === 1 && Number(prePerforms) === 1,
        `start() did not kick off initial effects: started=${ctrlDelayed.started} loads=${preLoads} subs=${preSubs} performs=${prePerforms}`,
      );
      ctrlDelayed.dispatch("inc");
      await flushMicrotasks();
      check(ctrlDelayed.getSnapshot().state.n === 1 && ctrlDelayed.getSnapshot().revision === 1, "dispatch after start() failed");
      ctrlDelayed.destroy();
      const revAtDestroy = ctrlDelayed.getSnapshot().revision;
      ctrlDelayed.dispatch("inc");
      ctrlDelayed.dispatchServer("inc");
      ctrlDelayed.settle("inc");
      ctrlDelayed.start();
      ctrlDelayed.resume();
      await flushMicrotasks();
      check(
        ctrlDelayed.destroyed === true &&
          ctrlDelayed.getSnapshot().state.n === 1 &&
          ctrlDelayed.getSnapshot().revision === revAtDestroy,
        "post-destroy() dispatches must be ignored",
      );

      // 1c. Epoch retirement BEFORE Scope abort drops synchronous abort-time callbacks
      // (both `needs`/`load` AND `subscriptions`)
      const deliveredMsgs: string[] = [];
      let loadAbortSawCancelled = false;
      let subAbortSawCancelled = false;
      let subCleanupSawCancelled = false;
      let liveSubSend: ((m: string) => void) | null = null;
      const ctrlEpoch = ui.createTautController({
        init: () => ({ room: "A" }),
        on_ui: (s: { room: string }, m: { tag: "Switch"; room: string }) => ({ room: m.room }),
        on_server: (s: { room: string }, m: string) => {
          deliveredMsgs.push(m);
          return s;
        },
        needs: (s: { room: string }) => (s.room === "NONE" ? [] : [{ key: "roomLoad", req: s.room }]),
        load: (req: string, sc: any, send: (m: string) => void) =>
          new Promise<string | undefined>((resolve) => {
            sc.signal.addEventListener(
              "abort",
              () => {
                loadAbortSawCancelled = sc.isCancelled() === true;
                // Synchronous callback fired during abort MUST be dropped because epoch was retired first!
                send(`STALE_LOAD_ABORT:${req}`);
                sc.dispatch?.(`STALE_LOAD_SC:${req}`);
                resolve(`STALE_LOAD_RES:${req}`);
              },
              { once: true },
            );
          }),
        subscriptions: (s: { room: string }) =>
          s.room === "NONE"
            ? []
            : [
                {
                  key: "roomSub",
                  sourceId: s.room,
                  start: (send: (m: string) => void, sc: any) => {
                    liveSubSend = send;
                    sc.signal.addEventListener(
                      "abort",
                      () => {
                        subAbortSawCancelled = sc.isCancelled() === true;
                        send(`STALE_SUB_ABORT:${s.room}`);
                      },
                      { once: true },
                    );
                    return () => {
                      subCleanupSawCancelled = sc.isCancelled() === true;
                      send(`STALE_SUB_CLEANUP:${s.room}`);
                    };
                  },
                },
              ],
      });
      await flushMicrotasks();
      ctrlEpoch.dispatch({ tag: "Switch", room: "B" });
      await flushMicrotasks();
      check(loadAbortSawCancelled, "load abort listener must observe retired epoch (isCancelled()===true)");
      check(subAbortSawCancelled, "subscription abort listener must observe retired epoch");
      check(subCleanupSawCancelled, "subscription cleanup must observe retired epoch");
      check(
        deliveredMsgs.length === 0,
        `abort-time callbacks leaked through retired epoch: ${JSON.stringify(deliveredMsgs)}`,
      );
      // Active epoch B subscription MUST still deliver normally
      liveSubSend!("LIVE_B");
      check(
        JSON.stringify(deliveredMsgs) === '["LIVE_B"]',
        `live epoch B callback failed: ${JSON.stringify(deliveredMsgs)}`,
      );
      // Removing the need/subscription completely also drops synchronous abort callbacks
      ctrlEpoch.dispatch({ tag: "Switch", room: "NONE" });
      await flushMicrotasks();
      check(
        JSON.stringify(deliveredMsgs) === '["LIVE_B"]',
        `removal abort callbacks leaked: ${JSON.stringify(deliveredMsgs)}`,
      );
      ctrlEpoch.destroy();

      // Duplicate subscription keys deterministically trigger Defect -> onDefect
      let dupSubDefect: any = null;
      const ctrlDupSub = ui.createTautController({
        init: () => ({ on: true }),
        update: (s: any) => s,
        subscriptions: () => [
          { key: "k", sourceId: 1, start: () => {} },
          { key: "k", sourceId: 2, start: () => {} },
        ],
        onDefect: (e: any) => {
          dupSubDefect = e;
          return undefined;
        },
      });
      check(
        dupSubDefect instanceof ui.TautDefect && dupSubDefect.tag === "DuplicateSubscriptionKey",
        `duplicate subscription keys must trigger TautDefect(DuplicateSubscriptionKey), got ${String(dupSubDefect)}`,
      );
      ctrlDupSub.destroy();

      // 1d. Split-channel isolation (`on_ui` vs `on_server`)
      const channelLog: string[] = [];
      const ctrlSplit = ui.createTautController({
        init: () => ({ v: 0 }),
        on_ui: (s: { v: number }, m: string) => {
          channelLog.push("ui:" + m);
          return { state: { v: s.v + 1 }, cmds: ["cmd:" + m] };
        },
        on_server: (s: { v: number }, m: string) => {
          channelLog.push("sv:" + m);
          return { v: s.v + 10 };
        },
        perform: async (c: string) => "ack:" + c,
      });
      ctrlSplit.dispatch("click");
      await flushMicrotasks();
      ctrlSplit.settle("push");
      check(
        JSON.stringify(channelLog) === '["ui:click","sv:ack:cmd:click","sv:push"]' &&
          ctrlSplit.getSnapshot().state.v === 21,
        `split-channel routing wrong: log=${JSON.stringify(channelLog)} v=${ctrlSplit.getSnapshot().state.v}`,
      );
      ctrlSplit.destroy();

      // 1e. NO per-dispatch full-state deepEq (O(1) ref check + rev bump + frozen subtree skip)
      let getterHits = 0;
      const deepShared = {
        arr: Array.from({ length: 10000 }, (_, i) => i),
        get probe() {
          getterHits++;
          return 42;
        },
      };
      let notifications = 0;
      const ctrlRef = ui.createTautController({
        init: () => ({ count: 0, shared: deepShared }),
        update: (s: any, m: string) => {
          if (m === "noop") return s; // exact same ref -> no rev bump
          if (m === "sameValueNewRef") return { count: s.count, shared: s.shared }; // new ref, equal value -> MUST bump rev!
          if (m === "inc") return { ...s, count: s.count + 1 };
          return s;
        },
      });
      ctrlRef.subscribe(() => notifications++);
      getterHits = 0; // reset after initial deep-freeze
      for (let i = 0; i < 50; i++) ctrlRef.dispatch("inc");
      check(
        getterHits === 0,
        `per-dispatch traversal touched untouched shared subtree ${getterHits} times (deepEq or full deepFreeze ran!)`,
      );
      check(ctrlRef.getSnapshot().revision === 50 && notifications === 50, "rev/notify mismatch on 50 dispatches");
      ctrlRef.dispatch("noop");
      check(ctrlRef.getSnapshot().revision === 50 && notifications === 50, "same-ref return must not bump rev or notify");
      ctrlRef.dispatch("sameValueNewRef");
      check(
        ctrlRef.getSnapshot().revision === 51 && Number(notifications) === 51,
        "new-ref structurally-equal return must bump rev (proving deepEq is NOT run per dispatch)",
      );
      check(getterHits === 0, `sameValueNewRef touched shared subtree ${getterHits} times`);
      ctrlRef.destroy();

      // 1f. `keyedList` Eq-consistent canonicalization (shared vs unshared sub-objects)
      const leaf = { x: 1, nested: [2, 3] };
      const sharedKey = { a: leaf, b: leaf };
      const unsharedKey = { a: { x: 1, nested: [2, 3] }, b: { x: 1, nested: [2, 3] } };
      check(ui.deepEq(sharedKey, unsharedKey) === true, "sharedKey and unsharedKey must be deepEq");
      check(
        ui.canonicalKey(sharedKey) === ui.canonicalKey(unsharedKey),
        `canonicalKey diverged on shared vs unshared: ${ui.canonicalKey(sharedKey)} vs ${ui.canonicalKey(unsharedKey)}`,
      );
      let caughtSharedDup = false;
      try {
        ui.keyedList([sharedKey, unsharedKey], (k: any) => k, () => ui.text("row"));
      } catch (e: any) {
        caughtSharedDup = e instanceof ui.TautDefect && e.tag === "DuplicateKey";
      }
      check(caughtSharedDup, "keyedList MUST reject structurally equal keys with different internal ref sharing");

      // Array DAG shared vs unshared
      let caughtArrDup = false;
      try {
        ui.keyedList([[leaf, leaf], [{ x: 1, nested: [2, 3] }, { x: 1, nested: [2, 3] }]], (k: any) => k, () => ui.text("r"));
      } catch (e: any) {
        caughtArrDup = e instanceof ui.TautDefect && e.tag === "DuplicateKey";
      }
      check(caughtArrDup, "keyedList MUST reject structurally equal array keys with shared vs unshared elems");

      // Key-order invariance on objects
      let caughtOrderDup = false;
      try {
        ui.keyedList([{ a: 1, b: 2 }, { b: 2, a: 1 }], (k: any) => k, () => ui.text("r"));
      } catch (e: any) {
        caughtOrderDup = e instanceof ui.TautDefect && e.tag === "DuplicateKey";
      }
      check(caughtOrderDup, "keyedList MUST reject equal objects with different key insertion order");

      // Primitive fast path & type separation (1, "1", 1n, null, Infinity are distinct; 0/-0 and NaN/NaN duplicate)
      const primList = ui.keyedList([1, "1", 1n, null, Infinity, -Infinity, true, false], (k: any) => k, (k: any) => ui.text(String(k)));
      check(primList.children.length === 8, "distinct primitive types must all be accepted");
      let caughtNanDup = false;
      try {
        ui.keyedList([NaN, NaN], (k: any) => k, () => ui.text("nan"));
      } catch (e: any) {
        caughtNanDup = e instanceof ui.TautDefect && e.tag === "DuplicateKey";
      }
      check(caughtNanDup, "NaN and NaN must be treated as duplicate keys");

      // Diamond DAG O(N) memoization check (14 levels = 16,384 tree paths, 15 unique nodes)
      let dag: any = { v: 1 };
      for (let i = 0; i < 14; i++) dag = { l: dag, r: dag };
      const tDag0 = Date.now();
      const dagKey = ui.canonicalKey(dag);
      const tDagMs = Date.now() - tDag0;
      check(dagKey.length > 0 && tDagMs < 200, `diamond DAG canonicalKey took ${tDagMs}ms`);

      console.log(`  [§1] _taut_ui.mjs (6-step FIFO, autoStart/destroy, epoch-before-abort, split-channel, O(1) ref check, keyedList Eq-keys, ${engine}): OK`);
    }

    // =========================================================================
    // §2 P0-4: `_taut_sim.mjs` Equal-Deadline Timer DPOR Fix + Small-Model Oracle
    // =========================================================================
    {
      const makeReservationSim = (delay1: number, delay2: number, split1 = false) => async (ctx: any) => {
        let stock = 1;
        let reserved = 0;
        await ctx.withScope(async (s: any) => {
          const f1 = s.spawn(async (c: any) => {
            if (split1) {
              await c.sleep(delay1 / 2);
              await c.sleep(delay1 / 2);
            } else {
              await c.sleep(delay1);
            }
            const seen = await c.step({ op: "read", key: "inv:sku1", kind: "read" }, () => stock);
            if (seen >= 1) {
              await c.step({ op: "write", key: "inv:sku1", kind: "write" }, () => {
                stock = seen - 1;
                reserved += 1;
              });
            }
          });
          const f2 = s.spawn(async (c: any) => {
            await c.sleep(delay2);
            const seen = await c.step({ op: "read", key: "inv:sku1", kind: "read" }, () => stock);
            if (seen >= 1) {
              await c.step({ op: "write", key: "inv:sku1", kind: "write" }, () => {
                stock = seen - 1;
                reserved += 1;
              });
            }
          });
          await f1.join();
          await f2.join();
        });
        if (reserved > 1) throw new Error("double reservation detected");
        return true;
      };

      // 2a. Simultaneous 10 ms sleep race detected 20/20!
      let caught10 = 0;
      for (let seed = 0; seed < 20; seed++) {
        const res = await sim.runSimulation(makeReservationSim(10, 10), {
          seed,
          maxSchedules: 32,
          dpor: true,
          shrink: true,
        });
        if (!res.ok && String(res.failure).includes("double reservation detected")) {
          caught10++;
          check(res.shrunkSwitches <= res.originalSwitches, `seed=${seed} shrunkSwitches > originalSwitches`);
          check(res.trace.some((e: any) => e.time === 10), `seed=${seed} trace missing virtual time=10`);
        }
      }
      check(caught10 === 20, `simultaneous 10ms sleep race expected 20/20, got ${caught10}/20`);

      // 2b. Simultaneous 0 ms sleep race ALSO detected 20/20!
      let caught0 = 0;
      for (let seed = 0; seed < 20; seed++) {
        const res = await sim.runSimulation(makeReservationSim(0, 0), {
          seed,
          maxSchedules: 32,
          dpor: true,
          shrink: true,
        });
        if (!res.ok && String(res.failure).includes("double reservation detected")) caught0++;
      }
      check(caught0 === 20, `simultaneous 0ms sleep race expected 20/20, got ${caught0}/20`);

      // 2c. Staggered-to-equal-deadline (sleep(5)+sleep(5) vs sleep(10)) detected 20/20!
      let caughtSplit = 0;
      for (let seed = 0; seed < 20; seed++) {
        const res = await sim.runSimulation(makeReservationSim(10, 10, true), {
          seed,
          maxSchedules: 32,
          dpor: true,
          shrink: true,
        });
        if (!res.ok && String(res.failure).includes("double reservation detected")) caughtSplit++;
      }
      check(caughtSplit === 20, `split 5+5 vs 10ms equal-deadline race expected 20/20, got ${caughtSplit}/20`);

      // 2d. Direct post-sleep wake-order conflict (NO step_read/step_write after sleep!)
      for (const failFirst of [1, 2]) {
        let caughtWake = 0;
        const wakeSim = async (ctx: any) => {
          const order: number[] = [];
          await ctx.withScope(async (s: any) => {
            const f1 = s.spawn(async (c: any) => {
              await c.sleep(10);
              order.push(1);
            });
            const f2 = s.spawn(async (c: any) => {
              await c.sleep(10);
              order.push(2);
            });
            await f1.join();
            await f2.join();
          });
          if (order[0] === failFirst) throw new Error(`wake order ${failFirst} first`);
          return true;
        };
        for (let seed = 0; seed < 20; seed++) {
          const r = await sim.runSimulation(wakeSim, { seed, maxSchedules: 16, dpor: true, shrink: true });
          if (!r.ok && String(r.failure).includes(`wake order ${failFirst} first`)) caughtWake++;
        }
        check(caughtWake === 20, `direct equal-deadline wake order (${failFirst} first) expected 20/20, got ${caughtWake}/20`);
      }

      // 2e. 3-fiber equal-deadline sleep(10) race detected 20/20
      let caught3 = 0;
      const sim3 = async (ctx: any) => {
        let stock = 2;
        let reserved = 0;
        await ctx.withScope(async (s: any) => {
          const spawnWorker = () =>
            s.spawn(async (c: any) => {
              await c.sleep(10);
              const seen = await c.step({ op: "read", key: "inv:sku3", kind: "read" }, () => stock);
              if (seen >= 1) {
                await c.step({ op: "write", key: "inv:sku3", kind: "write" }, () => {
                  stock = seen - 1;
                  reserved++;
                });
              }
            });
          const a = spawnWorker(), b = spawnWorker(), c = spawnWorker();
          await a.join(); await b.join(); await c.join();
        });
        if (reserved > 2) throw new Error("3-fiber over-reservation");
        return true;
      };
      for (let seed = 0; seed < 20; seed++) {
        const r = await sim.runSimulation(sim3, { seed, maxSchedules: 64, dpor: true, shrink: true });
        if (!r.ok && String(r.failure).includes("3-fiber over-reservation")) caught3++;
      }
      check(caught3 === 20, `3-fiber equal-deadline race expected 20/20, got ${caught3}/20`);

      // 2f. Exhaustive small-model oracle parity on BOTH buggy & CAS-fixed equal-deadline models!
      // Small-model exhaustive DFS oracle for 2 fibers:
      //   Each fiber executes: read(stock, ver) -> if stock>=1: cas_write(stock-1, ver+1, winner=id)
      //   Buggy model (no ver check): reachable (reserved, winnerOrder) includes reserved=2!
      //   CAS model (with ver check): reachable final outcomes = { "winner=1,stock=0,reserved=1", "winner=2,stock=0,reserved=1" }
      const exhaustiveOracle = (useCas: boolean): Set<string> => {
        const outcomes = new Set<string>();
        interface S {
          pc1: number; pc2: number;
          s1: number; v1: number; s2: number; v2: number;
          stock: number; ver: number; reserved: number; winner: number;
        }
        const dfs = (st: S) => {
          if (st.pc1 === 2 && st.pc2 === 2) {
            outcomes.add(`w=${st.winner},s=${st.stock},r=${st.reserved}`);
            return;
          }
          if (st.pc1 === 0) {
            dfs({ ...st, pc1: 1, s1: st.stock, v1: st.ver });
          } else if (st.pc1 === 1) {
            if (st.s1 >= 1 && (!useCas || (st.ver === st.v1 && st.stock >= 1))) {
              dfs({ ...st, pc1: 2, stock: useCas ? st.stock - 1 : st.s1 - 1, ver: st.ver + 1, reserved: st.reserved + 1, winner: st.winner || 1 });
            } else {
              dfs({ ...st, pc1: 2 });
            }
          }
          if (st.pc2 === 0) {
            dfs({ ...st, pc2: 1, s2: st.stock, v2: st.ver });
          } else if (st.pc2 === 1) {
            if (st.s2 >= 1 && (!useCas || (st.ver === st.v2 && st.stock >= 1))) {
              dfs({ ...st, pc2: 2, stock: useCas ? st.stock - 1 : st.s2 - 1, ver: st.ver + 1, reserved: st.reserved + 1, winner: st.winner || 2 });
            } else {
              dfs({ ...st, pc2: 2 });
            }
          }
        };
        dfs({ pc1: 0, pc2: 0, s1: 0, v1: 0, s2: 0, v2: 0, stock: 1, ver: 0, reserved: 0, winner: 0 });
        return outcomes;
      };

      const oracleBuggy = exhaustiveOracle(false);
      const oracleCas = exhaustiveOracle(true);
      check(
        [...oracleBuggy].some((o) => o.includes("r=2")),
        `oracle sanity: buggy model must have r=2 outcome: ${[...oracleBuggy]}`,
      );
      check(
        oracleCas.size === 2 && oracleCas.has("w=1,s=0,r=1") && oracleCas.has("w=2,s=0,r=1"),
        `oracle sanity: CAS model expected 2 outcomes, got ${[...oracleCas]}`,
      );

      // Run DPOR over equal-deadline CAS-fixed model and verify it visits EXACTLY the oracle's outcome set!
      const dporCasOutcomes = new Set<string>();
      const casRes = await sim.runSimulation(
        async (ctx: any) => {
          let stock = 1, ver = 0, reserved = 0, winner = 0;
          await ctx.withScope(async (s: any) => {
            const runF = (fid: number) =>
              s.spawn(async (c: any) => {
                await c.sleep(10);
                const snap = await c.step({ op: "read", key: "inv:cas", kind: "read" }, () => ({ stock, ver }));
                if (snap.stock >= 1) {
                  await c.step({ op: "write", key: "inv:cas", kind: "write" }, () => {
                    if (ver === snap.ver && stock >= 1) {
                      stock -= 1;
                      ver += 1;
                      reserved += 1;
                      if (!winner) winner = fid;
                    }
                  });
                }
              });
            const f1 = runF(1), f2 = runF(2);
            await f1.join();
            await f2.join();
          });
          dporCasOutcomes.add(`w=${winner},s=${stock},r=${reserved}`);
          return reserved === 1 && stock === 0;
        },
        { seed: 7, maxSchedules: 64, dpor: true, shrink: true },
      );
      check(
        casRes.ok === true &&
          casRes.schedulesExplored >= 2 &&
          dporCasOutcomes.size === oracleCas.size &&
          [...oracleCas].every((o) => dporCasOutcomes.has(o)),
        `DPOR CAS outcomes ${JSON.stringify([...dporCasOutcomes])} != exhaustive oracle ${JSON.stringify([...oracleCas])} (explored=${casRes.schedulesExplored})`,
      );

      // 2g. Same-deadline timeout(10) + inner sleep(10) cleanly times out while sibling sleep(10) still succeeds
      let sibWoke = false;
      const toSim = await sim.runSimulation(
        async (ctx: any) =>
          ctx.withScope(async (s: any) => {
            const sib = s.spawn(async (c: any) => {
              await c.sleep(10);
              sibWoke = true;
            });
            let timedOut = false;
            try {
              await s.timeout(10, async (ts: any) => {
                await ts.sleep(10);
                return "no";
              });
            } catch (e: any) {
              timedOut = e instanceof sim.TautTimeoutError;
            }
            await sib.join();
            return timedOut && sibWoke;
          }),
        { seed: 0, maxSchedules: 8, dpor: true },
      );
      check(toSim.ok === true && sibWoke, `same-deadline timeout+sleep failed: ${JSON.stringify(toSim)}`);

      // 2h. Determinism: identical seed yields byte-identical counterexample trace
      const d1 = await sim.runSimulation(makeReservationSim(10, 10), { seed: 13, maxSchedules: 32, dpor: true, shrink: true });
      const d2 = await sim.runSimulation(makeReservationSim(10, 10), { seed: 13, maxSchedules: 32, dpor: true, shrink: true });
      check(
        !d1.ok && !d2.ok && JSON.stringify(d1.trace) === JSON.stringify(d2.trace),
        "equal-deadline DPOR must be 100% deterministic for identical seed",
      );

      console.log(`  [§2] _taut_sim.mjs (10ms 20/20, 0ms 20/20, 5+5v10 20/20, wake-only 20/20, 3-fiber 20/20, oracle parity, ${engine}): OK`);
    }

    // =========================================================================
    // §3 P0-7: `_taut_rpc.mjs` Bounded Lexeme-Preserving JSON + No __taut_bigint + <script> Escaper
    // =========================================================================
    {
      // 3a. Global `__taut_bigint` reviver is GONE (no sentinel object spoofing!)
      const spoofed = rpc.rpcJsonParse('{"val":{"__taut_bigint":"12345"}}') as any;
      check(
        typeof spoofed.val === "object" &&
          spoofed.val !== null &&
          typeof spoofed.val !== "bigint" &&
          spoofed.val.__taut_bigint === "12345",
        `__taut_bigint sentinel MUST NOT revive to BigInt: got ${typeof spoofed.val} ${String(spoofed.val)}`,
      );
      const bigStr = rpc.rpcJsonStringify({ n: 9007199254740993n });
      check(
        bigStr === '{"n":9007199254740993}' && !bigStr.includes("__taut_bigint"),
        `rpcJsonStringify emitted sentinel or wrong bigint: ${bigStr}`,
      );
      const bigBack = rpc.decodeWireJson(bigStr) as any;
      check(bigBack.n === 9007199254740993n, `BigInt round-trip failed: ${String(bigBack.n)}`);

      // 3b. "9007199254740991.4" is NEVER silently rounded into safe integer 9007199254740991!
      const sneaky = rpc.decodeWireJson('{"n":9007199254740991.4}') as any;
      check(sneaky.n instanceof rpc.WireNumber, `9007199254740991.4 must decode to WireNumber, got ${typeof sneaky.n}`);
      check(sneaky.n.kind === "decimal" && sneaky.n.lexeme === "9007199254740991.4", `wrong lexeme: ${JSON.stringify(sneaky.n)}`);
      check(typeof sneaky.n !== "number" && !Number.isSafeInteger(sneaky.n), "9007199254740991.4 must NOT pass Number.isSafeInteger");
      let rejectedSneakyInt = false;
      try {
        rpc.parseWireInt(sneaky.n);
      } catch (e: any) {
        rejectedSneakyInt = e instanceof rpc.TautDefect && e.tag === "InvalidInt";
      }
      check(rejectedSneakyInt, "parseWireInt MUST reject 9007199254740991.4");
      check(rpc.parseWireDecimal(sneaky.n) === "9007199254740991.4", "parseWireDecimal must preserve exact lexeme");
      check(rpc.rpcJsonStringify(sneaky) === '{"n":9007199254740991.4}', "WireNumber stringify must preserve exact lexeme");

      // Also reject 1.0 and 1e3 as Int
      for (const badIntJson of ['{"n":1.0}', '{"n":1e3}', '{"n":-0.0}']) {
        const parsed = rpc.decodeWireJson(badIntJson) as any;
        check(parsed.n instanceof rpc.WireNumber && parsed.n.kind === "decimal", `${badIntJson} must decode as decimal WireNumber`);
        let threw = false;
        try {
          rpc.parseWireInt(parsed.n);
        } catch (e: any) {
          threw = e instanceof rpc.TautDefect && e.tag === "InvalidInt";
        }
        check(threw, `parseWireInt must reject ${badIntJson}`);
      }

      // Exact integer lexemes: safe int -> number, > MAX_SAFE_INTEGER -> BigInt, lexeme mode -> WireNumber("int")
      const intCases = rpc.decodeWireJson('{"safe":9007199254740991,"minSafe":-9007199254740991,"big":9007199254740992,"negBig":-9007199254740993,"z":0,"nz":-0}') as any;
      check(intCases.safe === 9007199254740991 && typeof intCases.safe === "number", "MAX_SAFE_INTEGER mismatch");
      check(intCases.minSafe === -9007199254740991 && typeof intCases.minSafe === "number", "MIN_SAFE_INTEGER mismatch");
      check(intCases.big === 9007199254740992n && typeof intCases.big === "bigint", "MAX_SAFE_INTEGER+1 must be BigInt");
      check(intCases.negBig === -9007199254740993n && typeof intCases.negBig === "bigint", "negBig must be BigInt");
      check(rpc.parseWireInt(intCases.safe) === 9007199254740991n && rpc.parseWireInt(intCases.big) === 9007199254740992n, "parseWireInt failed on valid ints");
      const lexMode = rpc.parseBoundedJson('{"a":42,"b":12.34}', { preserveLexemes: true }) as any;
      check(
        lexMode.a instanceof rpc.WireNumber && lexMode.a.kind === "int" && lexMode.a.lexeme === "42" && lexMode.a.bigint === 42n,
        `preserveLexemes int failed: kind=${lexMode.a?.kind} lex=${lexMode.a?.lexeme} bi=${String(lexMode.a?.bigint)}`,
      );
      check(
        lexMode.b instanceof rpc.WireNumber && lexMode.b.kind === "decimal" && lexMode.b.lexeme === "12.34",
        `preserveLexemes decimal failed: kind=${lexMode.b?.kind} lex=${lexMode.b?.lexeme}`,
      );
      // Decimal scale check
      check(rpc.parseWireDecimal("12.50", 2) === "12.50", "parseWireDecimal scale 2 failed");
      let badScale = false;
      try {
        rpc.parseWireDecimal("12.505", 2);
      } catch (e: any) {
        badScale = e instanceof rpc.TautDefect && e.tag === "InvalidDecimal";
      }
      check(badScale, "parseWireDecimal must reject exceeded scale");

      // 3c. Bounded limits: depth <= 32, maxNodes <= 250_000, maxBytes <= 32 MiB
      const makeNestedObj = (depth: number) => '{"a":'.repeat(depth) + "1" + "}".repeat(depth);
      const makeNestedArr = (depth: number) => "[".repeat(depth) + "1" + "]".repeat(depth);
      check(rpc.parseBoundedJson(makeNestedObj(32)) !== null, "depth 32 object must succeed");
      check(rpc.parseBoundedJson(makeNestedArr(32)) !== null, "depth 32 array must succeed");
      for (const [lbl, payload] of [
        ["depth 33 obj", makeNestedObj(33)],
        ["depth 33 arr", makeNestedArr(33)],
      ]) {
        let caught = false;
        try {
          rpc.parseBoundedJson(payload);
        } catch (e: any) {
          caught = e instanceof rpc.TautDefect && e.tag === "DepthLimitExceeded";
        }
        check(caught, `${lbl} must throw TautDefect(DepthLimitExceeded)`);
      }

      // maxNodes enforcement (both custom limit and default 250_000 limit)
      let caughtSmallNodes = false;
      try {
        rpc.parseBoundedJson("[" + "1,".repeat(50) + "1]", { maxNodes: 20 });
      } catch (e: any) {
        caughtSmallNodes = e instanceof rpc.TautDefect && e.tag === "NodeLimitExceeded";
      }
      check(caughtSmallNodes, "custom maxNodes must throw NodeLimitExceeded");

      let caughtDefaultNodes = false;
      try {
        // 250,000 array elements + 1 root array = 250,001 nodes > 250,000
        rpc.parseBoundedJson("[" + "0,".repeat(249999) + "0]");
      } catch (e: any) {
        caughtDefaultNodes = e instanceof rpc.TautDefect && e.tag === "NodeLimitExceeded";
      }
      check(caughtDefaultNodes, "default maxNodes=250_000 must reject 250,001 nodes");

      // maxBytes enforcement (custom ASCII, multibyte UTF-8, and default >32 MiB Uint8Array fast reject)
      let caughtBytesStr = false;
      try {
        rpc.parseBoundedJson('"0123456789abcdef"', { maxBytes: 10 });
      } catch (e: any) {
        caughtBytesStr = e instanceof rpc.TautDefect && e.tag === "PayloadTooLarge";
      }
      check(caughtBytesStr, "maxBytes string must throw PayloadTooLarge");

      let caughtBytesUtf8 = false;
      try {
        // "éééé" = 4 UTF-16 chars, 8 UTF-8 bytes; with quotes = 10 UTF-8 bytes > 8
        rpc.parseBoundedJson('"éééé"', { maxBytes: 8 });
      } catch (e: any) {
        caughtBytesUtf8 = e instanceof rpc.TautDefect && e.tag === "PayloadTooLarge";
      }
      check(caughtBytesUtf8, "maxBytes must count exact UTF-8 bytes for multibyte strings");

      const hugeBytes = new Uint8Array(32 * 1024 * 1024 + 1);
      const tHuge0 = Date.now();
      let caughtHuge = false;
      try {
        rpc.parseBoundedJson(hugeBytes);
      } catch (e: any) {
        caughtHuge = e instanceof rpc.TautDefect && e.tag === "PayloadTooLarge";
      }
      const tHugeMs = Date.now() - tHuge0;
      check(caughtHuge && tHugeMs < 100, `>32MiB Uint8Array must fast-fail before decode: caught=${caughtHuge} ms=${tHugeMs}`);

      // 3d. Prototype pollution rejection (`__proto__`, `constructor`, `prototype`, incl. Unicode-escaped keys!)
      for (const badKey of ["__proto__", "constructor", "prototype", "\\u005f\\u005fproto\\u005f\\u005f"]) {
        let caughtProto = false;
        try {
          rpc.parseBoundedJson(`{"ok":1,"nested":{"${badKey}":{"polluted":true}}}`);
        } catch (e: any) {
          caughtProto = e instanceof rpc.TautDefect && e.tag === "PrototypePollution";
        }
        check(caughtProto, `key '${badKey}' must throw TautDefect(PrototypePollution)`);
      }
      check((Object.prototype as any).polluted === undefined, "Object.prototype must remain clean");

      // 3e. RFC 8259 malformed JSON rejection
      for (const bad of ["", "01", "[1,]", '{"a":1,}', "1.", "1e", "1e+", '"\n"', "1 2", "'a'", '"\\u123g"', "NaN", "Infinity", '{"a":}']) {
        let threw = false;
        try {
          rpc.parseBoundedJson(bad);
        } catch (e: any) {
          threw = e instanceof rpc.TautDefect;
        }
        check(threw, `malformed JSON '${bad}' must throw TautDefect`);
      }
      // Valid unicode & escapes
      const escObj = rpc.parseBoundedJson('{"s":"a\\nb\\tc\\"\\\\\\/\\u003c\\u2028\\u2029"}') as any;
      check(escObj.s === 'a\nb\tc"\\/\u003c\u2028\u2029', `string escape parsing failed: ${JSON.stringify(escObj.s)}`);

      // 3f. Single-pass `<script>` escaper (`escapeScriptText` & `escapeScriptJson`)
      const trapPayload = {
        close: "</script><script>alert(1)</script>",
        html5Comment: "<!--<script>var x = '</script>';</script>-->",
        amp: "a & b &amp; c",
        seps: "line1\u2028line2\u2029line3",
        big: 9007199254740993n,
      };
      const escapedJson = rpc.escapeScriptJson(trapPayload);
      check(!/[<>&\u2028\u2029]/.test(escapedJson), `escapeScriptJson leaked unsafe char: ${escapedJson}`);
      check(!escapedJson.includes("</script") && !escapedJson.includes("<!--"), `escapeScriptJson leaked script/comment tag: ${escapedJson}`);
      check(escapedJson.includes("\\u003c") && escapedJson.includes("\\u003e") && escapedJson.includes("\\u0026") && escapedJson.includes("\\u2028") && escapedJson.includes("\\u2029"), "escapeScriptJson missing expected escape sequences");
      const roundTripped = rpc.decodeWireJson(escapedJson) as any;
      check(
        roundTripped.close === trapPayload.close &&
          roundTripped.html5Comment === trapPayload.html5Comment &&
          roundTripped.amp === trapPayload.amp &&
          roundTripped.seps === trapPayload.seps &&
          roundTripped.big === trapPayload.big,
        `escapeScriptJson failed lossless round-trip: ${JSON.stringify(roundTripped, (_, v) => typeof v === "bigint" ? String(v) : v)}`,
      );
      const escTxt = rpc.escapeScriptText("</SCRIPT></script><!--&>\u2028\u2029");
      check(
        escTxt === "\\u003c/SCRIPT\\u003e\\u003c/script\\u003e\\u003c!--\\u0026\\u003e\\u2028\\u2029",
        `escapeScriptText mismatch: ${escTxt}`,
      );

      // 3g. createRemoteClient + createRemoteHandler end-to-end with bounded parser
      const handler = rpc.createRemoteHandler({
        name: "Demo.add",
        validateArgs: (raw: any) => {
          if (typeof raw?.a !== "number" || !Number.isSafeInteger(raw.a)) return false;
          return { ok: true, value: raw };
        },
        impl: (a: { a: number }) => a.a + 1,
      });
      // Wire request containing 9007199254740991.4 is parsed as WireNumber("decimal") and REJECTED as 400 InvalidInput!
      const badReqObj = rpc.decodeWireJson('{"fn":"Demo.add","args":{"a":9007199254740991.4}}');
      const badResp = await handler(badReqObj);
      check(badResp.ok === false && badResp.status === 400 && badResp.error === "InvalidInput", `9007199254740991.4 must fail handler with 400 InvalidInput: ${JSON.stringify(badResp)}`);
      // Wire request containing spoofed __taut_bigint is REJECTED as 400 InvalidInput!
      const spoofReqObj = rpc.decodeWireJson('{"fn":"Demo.add","args":{"a":{"__taut_bigint":"5"}}}');
      const spoofResp = await handler(spoofReqObj);
      check(spoofResp.ok === false && spoofResp.status === 400 && spoofResp.error === "InvalidInput", `spoofed __taut_bigint must fail handler with 400 InvalidInput: ${JSON.stringify(spoofResp)}`);
      // Valid safe int succeeds via createRemoteClient fetch path
      const client = rpc.createRemoteClient("/rpc", {
        fetchImpl: async (_url: any, init: any) => {
          const parsedReq = rpc.decodeWireJson(String(init.body));
          const res = await handler(parsedReq);
          return new Response(rpc.rpcJsonStringify(res), { status: res.status });
        },
      });
      const okVal = await client.call("Demo.add", { a: 41 });
      check(okVal === 42, `createRemoteClient expected 42, got ${String(okVal)}`);

      // Server returning spoofed __taut_bigint in response body MUST NOT revive to BigInt on client
      const clientNoRevive = rpc.createRemoteClient("/rpc", {
        fetchImpl: async () => new Response('{"ok":true,"status":200,"value":{"__taut_bigint":"7"}}', { status: 200 }),
      });
      const noRevVal = await clientNoRevive.call("Demo.raw", {}) as any;
      check(typeof noRevVal === "object" && noRevVal.__taut_bigint === "7", `client revived __taut_bigint: ${String(noRevVal)}`);

      console.log(`  [§3] _taut_rpc.mjs (no __taut_bigint, 9007199254740991.4 lexeme rejection, depth/node/byte limits, proto-pollution, <script> escaper, ${engine}): OK`);
    }

    // =========================================================================
    // §4 Strict TypeScript `.d.ts` Verification & Compiled Taut E2E (`--allow-unpinned-std`)
    // =========================================================================
    {
      const tscBin = findTsc();
      check(tscBin !== null, "Could not locate tsc for strict .d.ts check");
      const tsDir = mkTmp("taut_g0_rt_dts_");
      // Copy .d.ts + .mjs to temp dir as .d.mts/.mjs for NodeNext strict check
      const uiDtsPath = join(STD_DIR, "runtime/_taut_ui.d.ts");
      const rpcDtsPath = join(STD_DIR, "runtime/_taut_rpc.d.ts");
      writeFileSync(
        join(tsDir, "check_dts.ts"),
        `import type {
  TautController,
  TautControllerSpec,
  SubscriptionEntry,
} from ${JSON.stringify(uiDtsPath.replace(/\.d\.ts$/, ""))};
import type {
  BoundedJsonOpts,
  WireNumber,
} from ${JSON.stringify(rpcDtsPath.replace(/\.d\.ts$/, ""))};
import {
  createTautController,
  canonicalKey,
  keyedList,
  text,
} from ${JSON.stringify(uiDtsPath.replace(/\.d\.ts$/, ""))};
import {
  parseBoundedJson,
  decodeWireJson,
  parseWireInt,
  parseWireDecimal,
  escapeScriptJson,
  escapeScriptText,
} from ${JSON.stringify(rpcDtsPath.replace(/\.d\.ts$/, ""))};

const sub: SubscriptionEntry<string> = { key: "k", sourceId: 1, start: (send) => { send("ok"); } };
const spec: TautControllerSpec<{ n: number }, { tag: "Inc" }, string, number, string> = {
  init: () => ({ n: 0 }),
  on_ui: (s) => ({ state: { n: s.n + 1 }, cmds: ["c"] }),
  on_server: (s) => s,
  subscriptions: () => [sub],
  autoStart: false,
};
const ctrl: TautController<{ n: number }, { tag: "Inc" }, string, string> = createTautController(spec);
ctrl.dispatch({ tag: "Inc" });
ctrl.dispatchServer("srv");
ctrl.settle("srv");
const ck: string = canonicalKey({ a: 1 });
const kl = keyedList([1, 2], (x) => x, (x) => text(x));
const opts: BoundedJsonOpts = { maxDepth: 32, maxNodes: 250000, maxBytes: 33554432, preserveLexemes: true };
const v = parseBoundedJson('{"x":1}', opts);
const w = decodeWireJson('{"x":1}');
const bi: bigint = parseWireInt(1);
const dec: string = parseWireDecimal("12.50", 2);
const s1: string = escapeScriptJson({ x: "</script>" });
const s2: string = escapeScriptText("<!--");
declare const wn: WireNumber;
void [ctrl, ck, kl, v, w, bi, dec, s1, s2, wn.lexeme];
`,
        "utf8",
      );
      const tc = spawnSync(
        tscBin,
        ["--noEmit", "--strict", "--target", "ES2022", "--module", "ESNext", "--moduleResolution", "Bundler", join(tsDir, "check_dts.ts")],
        { encoding: "utf8", cwd: tsDir },
      );
      check(tc.status === 0, `strict tsc check on _taut_ui.d.ts & _taut_rpc.d.ts failed:\n${tc.stdout}\n${tc.stderr}`);

      // If tautc binary is available, stage a temp stdlib copy with regenerated manifest
      // (without modifying repo's std/manifest.json) and verify compiled remote fn rejects
      // 9007199254740991.4 and __taut_bigint end-to-end!
      const tautcBin = findTautc();
      if (tautcBin) {
        const proj = mkTmp("taut_g0_rt_e2e_");
        const outDir = join(proj, "out");
        const tmpStd = join(proj, "std_stage");
        cpSync(STD_DIR, tmpStd, { recursive: true });
        const mf = JSON.parse(readFileSync(join(tmpStd, "manifest.json"), "utf8")) as {
          format_version: number;
          taut_spec_version: string;
          files: Array<{ path: string; sha256: string; bytes: number }>;
        };
        for (const entry of mf.files) {
          const buf = readFileSync(join(tmpStd, entry.path));
          entry.sha256 = createHash("sha256").update(buf).digest("hex");
          entry.bytes = buf.byteLength;
        }
        writeFileSync(join(tmpStd, "manifest.json"), JSON.stringify(mf, null, 2) + "\n", "utf8");
        mkdirSync(join(proj, "src"), { recursive: true });
        writeFileSync(
          join(proj, "src/Api.tt"),
          `module Api
realm shared
pub remote fn double_int(n: Int) -> Int uses { Async }
`,
          "utf8",
        );
        writeFileSync(
          join(proj, "src/Srv.tt"),
          `module Srv
realm server
import Api
pub remote fn double_int(n: Int) -> Int uses { Async } = n + n
`,
          "utf8",
        );
        const br = spawnSync(
          tautcBin,
          ["build", "--js", "--allow-unpinned-std", "--std-dir", tmpStd, proj, "--out", outDir],
          { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
        );
        check(br.status === 0, `tautc E2E build failed: ${br.stdout}\n${br.stderr}`);
        const srvMod = await import(pathToFileURL(join(outDir, "Srv.mjs")).href);
        const emittedRpc = await import(pathToFileURL(join(outDir, "_taut_rpc.mjs")).href);
        check(typeof emittedRpc.decodeWireJson === "function", "emitted _taut_rpc.mjs must come from updated std/runtime");
        const rGood = await srvMod.double_int_handler(emittedRpc.decodeWireJson('{"fn":"Api.double_int","args":{"n":21}}'));
        check(rGood.ok === true && rGood.value === 42, `compiled remote fn valid int failed: ${JSON.stringify(rGood)}`);
        const rFrac = await srvMod.double_int_handler(emittedRpc.decodeWireJson('{"fn":"Api.double_int","args":{"n":9007199254740991.4}}'));
        check(rFrac.ok === false && rFrac.status === 400 && rFrac.error === "InvalidInput", `compiled remote fn MUST reject 9007199254740991.4: ${JSON.stringify(rFrac)}`);
        const rSpoof = await srvMod.double_int_handler(emittedRpc.decodeWireJson('{"fn":"Api.double_int","args":{"n":{"__taut_bigint":"21"}}}'));
        check(rSpoof.ok === false && rSpoof.status === 400 && rSpoof.error === "InvalidInput", `compiled remote fn MUST reject __taut_bigint spoof: ${JSON.stringify(rSpoof)}`);
        console.log(`  [§4] strict .d.ts tsc + compiled Taut E2E (--allow-unpinned-std, ${engine}): OK`);
      } else {
        console.log(`  [§4] strict .d.ts tsc (${engine}): OK (no tautc binary found for optional E2E compile)`);
      }
    }

    console.log(`PASS diff_gate0_runtime (${engine}): ${checks}/${checks} checks`);
  } finally {
    for (const d of tempDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }
}

runSuite().catch((e) => {
  console.error(String(e));
  process.exit(1);
});
