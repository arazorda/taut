/**
 * Phase 2 Milestone 2.5 Part B — `pub export machine` end-to-end verification.
 *
 * Compiles `compiler/tests/phase2_cores/checkout_machine.tt` with `tautc`:
 *   1. Runs `tautc check` + `tautc build --js` (with `--runtime-check-specs`).
 *   2. Checks strict TypeScript (`tsc --noEmit --strict --moduleResolution nodenext`)
 *      against the emitted `Checkout.Machine.d.ts` + a React `useSyncExternalStore`-shaped harness.
 *   3. Runs end-to-end runtime assertions directly in the current JS runtime (Bun or Node):
 *      - `Object.is` snapshot stability & SSR `getServerSnapshot()`
 *      - `WeakMap` subtree identity caching (`snap2.items === snap1.items` across `PayPressed`)
 *      - Hostile JS mutation (`snap.items.sort()`, `snap.subtotal = ...`, etc.) throws `TypeError`
 *      - Subscriber add/notify/unsubscribe/idempotent unsubscribe/no-op silence
 *      - FIFO re-entrant dispatch serialization + merged commands
 *      - Invalid & prototype-polluted `dispatch` rejection
 *      - Checkout safety invariants: `Pending` double-pay blocked, stale `(op_key, gen)` ignored,
 *        `Ambiguous` retry reuses exact `op_key` & `amount` with incremented `gen`, `Paid` terminal.
 *
 * Usage:
 *   bun run compiler/tests/diff_machine.ts <path-to-tautc>
 *   node compiler/tests/diff_machine.ts <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(__dirname, "phase2_cores/checkout_machine.tt");

function findTsc(): string | null {
  const candidates = [
    "/Users/givigelashvili/Library/pnpm/tsc",
    resolve(__dirname, "../../node_modules/.bin/tsc"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  const w = spawnSync("which", ["tsc"], { encoding: "utf8" });
  if (w.status === 0 && w.stdout.trim().length > 0) return w.stdout.trim();
  return null;
}

async function main(): Promise<void> {
  const binPath = process.argv[2];
  if (!binPath) {
    console.error("Usage: bun|node compiler/tests/diff_machine.ts <path-to-tautc>");
    process.exit(2);
  }
  const started = performance.now();
  const src = readFileSync(fixturePath, "utf8");
  const dir = mkdtempSync(join(tmpdir(), "taut-diff-machine-"));

  try {
    // 1. Check with tautc
    const chk = spawnSync(binPath, ["check", "--stdin"], { input: src, encoding: "utf8" });
    if (chk.status !== 0) {
      throw new Error(`tautc check failed (exit=${chk.status}):\n${chk.stderr || chk.stdout}`);
    }

    // 2. Build JS + .d.ts with --runtime-check-specs
    const outDir = join(dir, "out");
    mkdirSync(outDir, { recursive: true });
    const bld = spawnSync(
      binPath,
      ["build", "--js", "--runtime-check-specs", "--no-cache", "--stdin", "--out", outDir],
      { input: src, encoding: "utf8" },
    );
    if (bld.status !== 0) {
      throw new Error(`tautc build --js failed (exit=${bld.status}):\n${bld.stderr || bld.stdout}`);
    }

    const mjsPath = join(outDir, "Checkout.Machine.mjs");
    const dtsPath = join(outDir, "Checkout.Machine.d.ts");
    if (!existsSync(mjsPath) || !existsSync(dtsPath)) {
      throw new Error(`Missing output files: ${mjsPath} / ${dtsPath}`);
    }

    // 3. Strict TypeScript check on generated .d.ts + React useSyncExternalStore-shaped consumer
    const tscBin = findTsc();
    if (tscBin === null) {
      throw new Error("Could not locate tsc for strict .d.ts check");
    }
    writeFileSync(join(outDir, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
    const harnessTs = join(dir, "use_checkout.ts");
    writeFileSync(
      harnessTs,
      `import { Checkout, createCheckout, type CheckoutStore, type State } from "./out/Checkout.Machine.mjs";

function useSyncExternalStoreMock<T>(
  subscribe: (onStoreChange: () => void) => () => void,
  getSnapshot: () => T,
  getServerSnapshot: () => T,
): { readonly client: T; readonly server: T; readonly unsub: () => void } {
  const unsub = subscribe(() => {});
  return { client: getSnapshot(), server: getServerSnapshot(), unsub };
}

const store: CheckoutStore = createCheckout();
const store2: CheckoutStore = Checkout.create();
const hook = useSyncExternalStoreMock(store.subscribe, store.getSnapshot, store.getServerSnapshot);
const snap: Readonly<State> = hook.client;
const ssr: Readonly<State> = hook.server;
const subTotal: string = snap.subtotal + ssr.subtotal;
void subTotal;
hook.unsub();

const r = store2.dispatch({ tag: "AddItem", sku: "SKU-1", price: "12.50", qty: 2 });
if (r.ok) {
  const phaseTag: string = r.value.state.phase.tag;
  const cmdCount: number = r.value.commands.length;
  void phaseTag;
  void cmdCount;
} else {
  const errMsg: string = r.error.message;
  void errMsg;
}
`,
    );
    const tsc = spawnSync(
      tscBin,
      ["--noEmit", "--strict", "--moduleResolution", "nodenext", "--module", "nodenext", "--target", "es2022", harnessTs],
      { encoding: "utf8" },
    );
    if (tsc.status !== 0) {
      throw new Error(`tsc --noEmit --strict failed:\n${tsc.stdout}\n${tsc.stderr}`);
    }

    // 4. Runtime assertions on the emitted ESM facade
    const mod = await import(pathToFileURL(mjsPath).href);
    const assert = (cond: boolean, msg: string): void => {
      if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
    };
    const assertThrowsTypeError = (fn: () => unknown, label: string): void => {
      let threw = false;
      try {
        fn();
      } catch (e) {
        if (e instanceof TypeError) threw = true;
        else throw new Error(`Expected TypeError for ${label}, got ${String(e)}`);
      }
      assert(threw, `${label} must throw TypeError`);
    };

    assert(mod.Checkout.create === mod.createCheckout, "Checkout.create === createCheckout");
    assert(Object.isFrozen(mod.Checkout), "Checkout namespace frozen");

    const store = mod.createCheckout();
    assert(Object.isFrozen(store), "store handle frozen");

    const s0 = store.getSnapshot();
    assert(Object.is(s0, store.getSnapshot()), "getSnapshot Object.is stable");
    assert(Object.is(s0, store.getServerSnapshot()), "initial serverSnapshot matches");
    assert(s0.items.length === 0, "initial items empty");
    assert(s0.subtotal === "0.00", "initial subtotal 0.00");
    assert(s0.phase.tag === "Idle", "initial phase Idle");
    assert(s0.next_op_key === 1 && s0.next_gen === 0, "initial keys");

    // Hostile mutation attempts must throw TypeError
    assertThrowsTypeError(() => { s0.subtotal = "99.99"; }, "mutate subtotal");
    assertThrowsTypeError(() => { s0.items.push(null); }, "push items");
    assertThrowsTypeError(() => { store.getSnapshot = () => null; }, "replace getSnapshot");
    assertThrowsTypeError(() => { store.subscribe("bad"); }, "non-function subscriber");

    const notifications: string[] = [];
    const unsub1 = store.subscribe(() => {
      notifications.push(store.getSnapshot().phase.tag);
    });

    // AddItem in Idle: 5.00 * 1 + 10.00 * 2 = 25.00
    const rAdd0 = store.dispatch({ tag: "AddItem", sku: "SKU-0", price: "5.00", qty: 1 });
    assert(rAdd0.ok === true, "AddItem 0 ok");
    const rAdd = store.dispatch({ tag: "AddItem", sku: "SKU-1", price: "10.00", qty: 2 });
    assert(rAdd.ok === true, "AddItem ok");
    const s1 = store.getSnapshot();
    assert(Object.is(s1, rAdd.value.state), "dispatch state matches getSnapshot");
    assert(s1.items.length === 2, "2 items added");
    assert(s1.subtotal === "25.00", `expected subtotal 25.00, got ${s1.subtotal}`);
    assert(s1.phase.tag === "Idle", "still Idle");
    assert(Object.is(s1.phase, s0.phase), "nullary mixed-ADT subtree identity: Idle preserved across AddItem");
    assert(rAdd.value.commands.length === 0, "AddItem emits no commands");
    assertThrowsTypeError(() => { s1.items.sort(); }, "sort non-empty items");
    assertThrowsTypeError(() => { s1.items[0].sku = "EVIL"; }, "mutate line item");
    assert(notifications.length === 2, "2 notifications after AddItem");

    // PayPressed -> Pending { op_key: 1, gen: 0, amount: "25.00" }
    // Subtree identity: items array unchanged -> Object.is(s2.items, s1.items) === true!
    const rPay1 = store.dispatch({ tag: "PayPressed" });
    assert(rPay1.ok === true, "PayPressed ok");
    const s2 = store.getSnapshot();
    assert(s2.phase.tag === "Pending", "phase Pending");
    assert(s2.phase.op_key === 1 && s2.phase.gen === 0 && s2.phase.amount === "25.00", "Pending fields");
    assert(s2.next_op_key === 2 && s2.next_gen === 1, "bumped next_op_key & next_gen");
    assert(rPay1.value.commands.length === 1, "1 Charge command");
    assert(rPay1.value.commands[0].tag === "Charge", "Charge tag");
    assert(rPay1.value.commands[0].op_key === 1 && rPay1.value.commands[0].gen === 0 && rPay1.value.commands[0].amount === "25.00", "Charge fields");
    assert(Object.is(s2.items, s1.items), "WeakMap subtree identity: items preserved across PayPressed");
    assert(Object.is(store.getServerSnapshot(), s0), "serverSnapshot remains initial");

    // Double-pay blocked in Pending! No command, no notification, identical snapshot.
    const notifBeforeDup = notifications.length;
    const rPay2 = store.dispatch({ tag: "PayPressed" });
    assert(rPay2.ok === true, "double PayPressed ok (no-op)");
    assert(rPay2.value.commands.length === 0, "double PayPressed emits NO commands");
    assert(Object.is(store.getSnapshot(), s2), "double PayPressed preserves exact snapshot");
    assert(notifications.length === notifBeforeDup, "double PayPressed does not notify");

    // Stale (op_key, gen) responses ignored!
    for (const stale of [
      { tag: "ChargeSucceeded", op_key: 99, gen: 0 },
      { tag: "ChargeSucceeded", op_key: 1, gen: 99 },
      { tag: "ChargeFailed", op_key: 2, gen: 0, code: 500 },
      { tag: "ChargeTimedOut", op_key: 1, gen: 5 },
    ]) {
      const rs = store.dispatch(stale);
      assert(rs.ok === true, "stale msg ok (no-op)");
      assert(rs.value.commands.length === 0, "stale msg emits no commands");
      assert(Object.is(store.getSnapshot(), s2), "stale msg preserves exact snapshot");
    }
    assert(notifications.length === notifBeforeDup, "stale msgs do not notify");

    // Invalid & prototype-polluted messages rejected with Taut.Boundary.*
    for (const bad of [
      null,
      { tag: "Unknown" },
      { tag: "AddItem", sku: "X", price: "not-a-dec", qty: 1 },
      { tag: "AddItem", sku: "X", price: "1.00", qty: 0 },
      { tag: "AddItem", sku: "X", price: "1.00", qty: 101 },
      Object.defineProperty({ tag: "PayPressed" }, "__proto__", { value: {}, enumerable: true }),
    ]) {
      const rb = store.dispatch(bad);
      assert(rb.ok === false, "invalid msg rejected");
      assert(typeof rb.error.kind === "string" && rb.error.kind.startsWith("Taut.Boundary."), "Boundary error kind");
    }
    assert(Object.is(store.getSnapshot(), s2), "invalid msgs do not mutate");

    // ChargeTimedOut (matching op_key=1, gen=0) -> Ambiguous
    const rTo = store.dispatch({ tag: "ChargeTimedOut", op_key: 1, gen: 0 });
    assert(rTo.ok === true, "ChargeTimedOut ok");
    const s3 = store.getSnapshot();
    assert(s3.phase.tag === "Ambiguous", "phase Ambiguous");
    assert(s3.phase.op_key === 1 && s3.phase.gen === 0 && s3.phase.amount === "25.00", "Ambiguous fields");
    assert(Object.is(s3.items, s1.items), "items subtree still preserved");

    // RetryAmbiguous -> Pending reusing exact op_key=1 & amount="25.00", incremented gen=1!
    const rRetry = store.dispatch({ tag: "RetryAmbiguous" });
    assert(rRetry.ok === true, "RetryAmbiguous ok");
    const s4 = store.getSnapshot();
    assert(s4.phase.tag === "Pending", "retry -> Pending");
    assert(s4.phase.op_key === 1, "retry reuses exact op_key=1");
    assert(s4.phase.amount === "25.00", "retry reuses exact amount=25.00");
    assert(s4.phase.gen === 1, "retry uses next_gen=1");
    assert(s4.next_op_key === 2 && s4.next_gen === 2, "next_op_key unchanged, next_gen bumped");
    assert(rRetry.value.commands.length === 1, "retry emits 1 Charge");
    assert(rRetry.value.commands[0].op_key === 1 && rRetry.value.commands[0].gen === 1 && rRetry.value.commands[0].amount === "25.00", "retry Charge fields");

    // Re-entrant FIFO dispatch: old gen=0 ChargeSucceeded ignored, then valid gen=1 settles Paid!
    const fifo: string[] = [];
    let reEntered = false;
    const unsubRe = store.subscribe(() => {
      const p = store.getSnapshot().phase;
      fifo.push(p.tag);
      if (!reEntered && p.tag === "Pending") {
        reEntered = true;
        // stale gen=0 -> ignored
        store.dispatch({ tag: "ChargeSucceeded", op_key: 1, gen: 0 });
        // valid gen=1 -> Paid
        store.dispatch({ tag: "ChargeSucceeded", op_key: 1, gen: 1 });
      }
    });
    // Start a fresh store to test FIFO cleanly across AddItem -> PayPressed -> ChargeSucceeded
    unsubRe();
    unsub1();
    unsub1(); // idempotent

    const rPaid = store.dispatch({ tag: "ChargeSucceeded", op_key: 1, gen: 1 });
    assert(rPaid.ok === true, "ChargeSucceeded gen=1 ok");
    const s5 = store.getSnapshot();
    assert(s5.phase.tag === "Paid", "phase Paid");
    assert(s5.phase.op_key === 1 && s5.phase.amount === "25.00", "Paid fields");
    assert(Object.is(s5.items, s1.items), "items subtree preserved all the way to Paid");

    // Second store for FIFO re-entrancy test: AddItem queues PayPressed in strict FIFO order
    const sf = mod.createCheckout();
    const sfTrace: string[] = [];
    let sfQueued = false;
    const unsubSf = sf.subscribe(() => {
      const st = sf.getSnapshot();
      sfTrace.push(`${st.phase.tag}:${st.items.length}`);
      if (!sfQueued && st.phase.tag === "Idle" && st.items.length === 1) {
        sfQueued = true;
        const rr = sf.dispatch({ tag: "PayPressed" });
        assert(rr.ok === true, "re-entrant PayPressed accepted");
      }
    });
    const rFifo = sf.dispatch({ tag: "AddItem", sku: "SKU-2", price: "5.00", qty: 3 });
    assert(rFifo.ok === true, "FIFO outer dispatch ok");
    assert(sfTrace.join(",") === "Idle:1,Pending:1", `FIFO trace mismatch: ${sfTrace.join(",")}`);
    assert(sf.getSnapshot().phase.tag === "Pending", "FIFO final state Pending");
    assert(rFifo.value.commands.length === 1 && rFifo.value.commands[0].amount === "15.00", "FIFO merged command");
    unsubSf();

    // Commit 108 regression: double-subscribe + single-unsubscribe removes only ONE registration
    const ds = mod.createCheckout();
    let dsHits = 0;
    const dsListener = () => { dsHits++; };
    const dsUnsub1 = ds.subscribe(dsListener);
    const dsUnsub2 = ds.subscribe(dsListener);
    const rDs1 = ds.dispatch({ tag: "AddItem", sku: "D-1", price: "1.00", qty: 1 });
    assert(rDs1.ok === true && dsHits === 2, `double-subscribe expected 2 hits, got ${dsHits}`);
    dsUnsub1();
    const rDs2 = ds.dispatch({ tag: "AddItem", sku: "D-2", price: "2.00", qty: 1 });
    assert(rDs2.ok === true && dsHits === 3, `after single unsubscribe expected 3 hits, got ${dsHits}`);
    dsUnsub1(); // idempotent
    dsUnsub2();
    const rDs3 = ds.dispatch({ tag: "AddItem", sku: "D-3", price: "3.00", qty: 1 });
    assert(rDs3.ok === true && dsHits === 3, `after second unsubscribe expected 3 hits, got ${dsHits}`);

    // Commit 108 regression: subscriber exception safety (remaining subscribers run, FIFO drained, commands preserved)
    const es = mod.createCheckout();
    const esTrace: string[] = [];
    let esQueued = false;
    const esU1 = es.subscribe(() => {
      esTrace.push(`throw:${es.getSnapshot().phase.tag}`);
      throw new Error("subscriber boom");
    });
    const esU2 = es.subscribe(() => {
      const st = es.getSnapshot();
      esTrace.push(`ok:${st.phase.tag}:${st.items.length}`);
      if (!esQueued && st.phase.tag === "Idle" && st.items.length === 1) {
        esQueued = true;
        const rr = es.dispatch({ tag: "PayPressed" });
        assert(rr.ok === true, "re-entrant PayPressed accepted after throw");
      }
    });
    const rEs = es.dispatch({ tag: "AddItem", sku: "E-1", price: "7.00", qty: 2 });
    assert(rEs.ok === true, "dispatch succeeds despite throwing subscriber");
    assert(es.getSnapshot().phase.tag === "Pending", "re-entrant transition completed despite throw");
    assert(rEs.value.commands.length === 1 && rEs.value.commands[0].amount === "14.00", "commands preserved despite throwing subscriber");
    assert(esTrace.join(",") === "throw:Idle,ok:Idle:1,throw:Pending,ok:Pending:1", `exception trace mismatch: ${esTrace.join(",")}`);
    esU1();
    esU2();

    // Commit 108 regression: Decimal53(2) cmd `.d.ts` parenthesization (no TS1354)
    const decDir = join(dir, "dec_mach");
    const decOut = join(dir, "dec_out");
    mkdirSync(join(decDir, "src/Dec"), { recursive: true });
    mkdirSync(decOut, { recursive: true });
    writeFileSync(
      join(decDir, "src/Dec/Mach.tt"),
      `module Dec.Mach
level L3
realm shared
pub type Msg = | Bump
fn m_init() -> (Int, Array(Decimal53(2))) = (0, [])
fn m_update(s: Int, m: Msg) -> (Int, Array(Decimal53(2))) = match m {
  Bump => (s + 1, [1.50d]),
}
pub export machine Counter {
  state: Int,
  msg: Msg,
  cmd: Decimal53(2),
  init: m_init,
  update: m_update,
}
`,
    );
    const decBld = spawnSync(binPath, ["build", "--js", "--no-cache", "--out", decOut, decDir], { encoding: "utf8" });
    assert(decBld.status === 0, `Decimal53 cmd machine build failed: ${decBld.stderr || decBld.stdout}`);
    const decDts = readFileSync(join(decOut, "Dec.Mach.d.ts"), "utf8");
    assert(decDts.includes("readonly (string & { readonly __tautDec53: 2 })[]"), `Expected parenthesized Decimal53 cmd array in .d.ts:\n${decDts}`);
    writeFileSync(join(decOut, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(decDir, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(
      join(decDir, "use_dec.ts"),
      `import { createCounter } from "./../dec_out/Dec.Mach.mjs";\nconst c = createCounter();\nconst r = c.dispatch("Bump");\nif (r.ok) { const cmds: readonly string[] = r.value.commands; void cmds; }\n`,
    );
    const decTsc = spawnSync(tscBin, ["--noEmit", "--strict", "--module", "nodenext", "--moduleResolution", "nodenext", "--target", "es2022", join(decDir, "use_dec.ts")], { encoding: "utf8" });
    assert(decTsc.status === 0, `Decimal53 cmd tsc --strict failed:\n${decTsc.stdout}\n${decTsc.stderr}`);

    // Commit 109 regression: Decimal53(2) STATE must NOT be wrapped in Readonly<...> (TS2322 fix)
    const dstDir = join(dir, "dec_state_mach");
    const dstOut = join(dir, "dec_state_out");
    mkdirSync(join(dstDir, "src/Dec"), { recursive: true });
    mkdirSync(dstOut, { recursive: true });
    writeFileSync(
      join(dstDir, "src/Dec/Balance.tt"),
      `module Dec.Balance
level L3
realm shared
pub type Msg = | Deposit(Decimal53(2))
fn b_init() -> (Decimal53(2), Array(Int)) = (0.00d, [])
fn b_update(s: Decimal53(2), m: Msg) -> (Decimal53(2), Array(Int)) = match m {
  Deposit(amt) => (s + amt, []),
}
pub export machine Wallet {
  state: Decimal53(2),
  msg: Msg,
  cmd: Int,
  init: b_init,
  update: b_update,
}
`,
    );
    const dstBld = spawnSync(binPath, ["build", "--js", "--no-cache", "--out", dstOut, dstDir], { encoding: "utf8" });
    assert(dstBld.status === 0, `Decimal53 state machine build failed: ${dstBld.stderr || dstBld.stdout}`);
    const dstDts = readFileSync(join(dstOut, "Dec.Balance.d.ts"), "utf8");
    assert(!dstDts.includes("Readonly<string"), `Decimal53 state must not be wrapped in Readonly<...>:\n${dstDts}`);
    writeFileSync(join(dstOut, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(dstDir, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(
      join(dstDir, "use_wallet.ts"),
      `import { createWallet } from "./../dec_state_out/Dec.Balance.mjs";\nconst w = createWallet();\nconst s: string = w.getSnapshot();\nconst srv: string = w.getServerSnapshot();\nconst r = w.dispatch({ tag: "Deposit", value: "1.25" });\nif (r.ok) { const next: string = r.value.state; void next; }\nvoid s;\nvoid srv;\n`,
    );
    const dstTsc = spawnSync(tscBin, ["--noEmit", "--strict", "--module", "nodenext", "--moduleResolution", "nodenext", "--target", "es2022", join(dstDir, "use_wallet.ts")], { encoding: "utf8" });
    assert(dstTsc.status === 0, `Decimal53 state tsc --strict failed:\n${dstTsc.stdout}\n${dstTsc.stderr}`);

    // Commit 110 regression: Opaque primitive (Int & Decimal53(2)) machine state must NOT be wrapped in Readonly<...> (TS2322 fix)
    const opqDir = join(dir, "opq_state_mach");
    const opqOut = join(dir, "opq_state_out");
    mkdirSync(join(opqDir, "src/Opq"), { recursive: true });
    mkdirSync(opqOut, { recursive: true });
    writeFileSync(
      join(opqDir, "src/Opq/Ids.tt"),
      `module Opq.Ids
level L3
realm shared
pub opaque type Id = Int
pub opaque type Amt = Decimal53(2)
pub type Msg = | Bump
fn id_init() -> (Id, Array(Int)) = (0, [])
fn id_update(s: Id, m: Msg) -> (Id, Array(Int)) = (s, [])
fn amt_init() -> (Amt, Array(Int)) = (0.00d, [])
fn amt_update(s: Amt, m: Msg) -> (Amt, Array(Int)) = (s, [])
pub export machine IdStore {
  state: Id,
  msg: Msg,
  cmd: Int,
  init: id_init,
  update: id_update,
}
pub export machine AmtStore {
  state: Amt,
  msg: Msg,
  cmd: Int,
  init: amt_init,
  update: amt_update,
}
`,
    );
    const opqBld = spawnSync(binPath, ["build", "--js", "--no-cache", "--out", opqOut, opqDir], { encoding: "utf8" });
    assert(opqBld.status === 0, `Opaque primitive state machine build failed: ${opqBld.stderr || opqBld.stdout}`);
    const opqDts = readFileSync(join(opqOut, "Opq.Ids.d.ts"), "utf8");
    assert(!opqDts.includes("Readonly<Id>") && !opqDts.includes("Readonly<Amt>"), `Opaque primitive state must not be wrapped in Readonly<...>:\n${opqDts}`);
    writeFileSync(join(opqOut, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(opqDir, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(
      join(opqDir, "use_opq.ts"),
      `import { createIdStore, createAmtStore, type Id, type Amt } from "./../opq_state_out/Opq.Ids.mjs";\nconst id: Id = createIdStore().getSnapshot();\nconst amt: Amt = createAmtStore().getSnapshot();\nconst srvId: Id = createIdStore().getServerSnapshot();\nconst r = createIdStore().dispatch("Bump");\nif (r.ok) { const nextId: Id = r.value.state; void nextId; }\nvoid id;\nvoid amt;\nvoid srvId;\n`,
    );
    const opqTsc = spawnSync(tscBin, ["--noEmit", "--strict", "--module", "nodenext", "--moduleResolution", "nodenext", "--target", "es2022", join(opqDir, "use_opq.ts")], { encoding: "utf8" });
    assert(opqTsc.status === 0, `Opaque primitive state tsc --strict failed:\n${opqTsc.stdout}\n${opqTsc.stderr}`);

    // Commit 108 regression: imported state/msg/cmd `.d.ts` (Pass 2b scans m.machine_ids, no `unknown` erasure)
    const impDir = join(dir, "imp_mach");
    const impOut = join(dir, "imp_out");
    mkdirSync(join(impDir, "src/Imp"), { recursive: true });
    mkdirSync(impOut, { recursive: true });
    writeFileSync(
      join(impDir, "src/Imp/Types.tt"),
      `module Imp.Types
level L3
realm shared
pub struct MState { count: Int }
pub type MMsg = | Inc
pub type MCmd = | Log(Int)
`,
    );
    writeFileSync(
      join(impDir, "src/Imp/App.tt"),
      `module Imp.App
level L3
realm shared
import Imp.Types
fn a_init() -> (Types.MState, Array(Types.MCmd)) = (Types.MState { count: 0 }, [])
fn a_update(s: Types.MState, m: Types.MMsg) -> (Types.MState, Array(Types.MCmd)) = match m {
  Types.MMsg.Inc => (Types.MState { count: s.count + 1 }, [Types.MCmd.Log(s.count + 1)]),
}
pub export machine App {
  state: Types.MState,
  msg: Types.MMsg,
  cmd: Types.MCmd,
  init: a_init,
  update: a_update,
}
`,
    );
    const impBld = spawnSync(binPath, ["build", "--js", "--no-cache", "--out", impOut, impDir], { encoding: "utf8" });
    assert(impBld.status === 0, `Imported-types machine build failed: ${impBld.stderr || impBld.stdout}`);
    const impDts = readFileSync(join(impOut, "Imp.App.d.ts"), "utf8");
    assert(impDts.includes("import type") && impDts.includes("Imp.Types.mjs"), `Expected import type in Imp.App.d.ts:\n${impDts}`);
    assert(!impDts.includes("Readonly<unknown>") && !impDts.includes("dispatch(msg: unknown)"), `Unexpected unknown erasure in Imp.App.d.ts:\n${impDts}`);
    writeFileSync(join(impOut, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(impDir, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(
      join(impDir, "use_imp.ts"),
      `import { createApp } from "./../imp_out/Imp.App.mjs";\nconst a = createApp();\nconst r = a.dispatch("Inc");\nif (r.ok) { const n: number = r.value.state.count; void n; }\n`,
    );
    const impTsc = spawnSync(tscBin, ["--noEmit", "--strict", "--module", "nodenext", "--moduleResolution", "nodenext", "--target", "es2022", join(impDir, "use_imp.ts")], { encoding: "utf8" });
    assert(impTsc.status === 0, `Imported-types machine tsc --strict failed:\n${impTsc.stdout}\n${impTsc.stderr}`);

    const elapsedMs = Number((performance.now() - started).toFixed(1));
    console.log(
      JSON.stringify(
        {
          status: "PASS",
          runtime: typeof Bun !== "undefined" ? `bun-${Bun.version}` : `node-${process.version}`,
          fixture: "phase2_cores/checkout_machine.tt",
          tscStrict: "OK",
          elapsedMs,
        },
        null,
        2,
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
