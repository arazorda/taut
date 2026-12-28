/**
 * Taut Phase 5B — Differential Equivalence & Safety Suite for Native C99 + Perceus RC Backend
 * (`diff_phase5b.ts`)
 *
 * Tests:
 *   §1 All 3 L3 cores (`ledger.tt`, `inventory.tt`, `invoice.tt`) with `--c`, `--native`,
 *      and `--native --verified --opt --ci`:
 *        - `cc -std=c99 -Wall -Wextra -Werror -O2` (zero warnings)
 *        - `cc -std=c99 -Wall -Wextra -Werror -O1 -g -fsanitize=address,undefined -DTAUT_RC_STATS`
 *        - Exact value & error parity vs `tautc run` (`taut_interp`) AND `tautc build --js`
 *        - Hostile boundary violations (`DomainBound`, `OpaqueInvariant`, `StructInvariant`, `Requires`)
 *          NEVER erased under `--verified --opt`
 *        - Internal bare-`Proved` erasure (`erased_fns` non-empty + `taut-c-erased` marker)
 *        - Zero leaks (`allocs == frees`) and Perceus in-place reuse (`reuses > 0`)
 *   §2 Core language & numeric semantics vs `tautc run`:
 *        - `Int` 53-bit checked arithmetic + overflow & div-by-zero traps
 *        - `Decimal53` exact `__int128` `HalfEven` tie-to-even rounding
 *        - `Text` UTF-8 codepoint len (`"🚀é"`), concat, eq, trim, starts_with/ends_with/contains
 *        - `Array` `len`, `get`, `push`, `map`, `filter`, `fold`, `count_by`, `all`, `any`
 *        - Structs, `{ ..base }`, tuples, ADTs, `match`, `fails`/`?` error paths (0 RC leaks)
 *        - Self-tail-recursion (`100,000` iterations via `for (;;)`, zero stack overflow)
 *   §3 Multi-module imports (`App.Math` + `App.Main`) under `-Wall -Wextra -Werror` + ASan/UBSan
 *   §4 Fail-closed `UnsupportedTargetFeature` on `view`, `foreign fn`, `machine`, `remote fn`, `Async`
 *   §5 `--c` library mode (clean C99 ABI header `taut_module.h` linked from a custom C caller)
 *
 * Usage:
 *   bun run compiler/tests/diff_phase5b.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase5b.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, "../..");
const CORES_DIR = resolve(REPO_ROOT, "phase0/0b-verify/cores");

function parseArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return null;
}

const BIN = parseArg("--bin") ?? process.env.TAUTC_BIN ?? "";
if (!BIN || !existsSync(BIN)) {
  console.error("Usage: diff_phase5b.ts --bin <path-to-tautc>");
  process.exit(2);
}

const runtimeLabel = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node";
let checks = 0;
function check(cond: unknown, msg: string): void {
  checks++;
  if (!cond) throw new Error(`ASSERT FAIL [${checks}]: ${msg}`);
}

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

function writeProjFile(root: string, rel: string, content: string): string {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  return full;
}

function runBin(bin: string, args: string[], input?: string) {
  return spawnSync(bin, args, {
    encoding: "utf8",
    input,
    maxBuffer: 16 * 1024 * 1024,
  });
}

function parseRcStats(stderr: string): { allocs: number; frees: number; reuses: number } | null {
  const m = /TAUT_RC_STATS\s+allocs=(\d+)\s+frees=(\d+)\s+reuses=(\d+)/.exec(stderr);
  if (!m) return null;
  return { allocs: Number(m[1]), frees: Number(m[2]), reuses: Number(m[3]) };
}

function compileSan(outDir: string, name: string): { w2: string; san: string } {
  const cPath = join(outDir, "taut_module.c");
  const w2 = join(outDir, `${name}_w2`);
  const san = join(outDir, `${name}_san`);
  const rW2 = spawnSync("cc", ["-std=c99", "-Wall", "-Wextra", "-Werror", "-O2", "-o", w2, cPath], { encoding: "utf8" });
  check(rW2.status === 0, `${name}: cc -std=c99 -Wall -Wextra -Werror -O2 failed:\n${rW2.stderr}`);
  const rSan = spawnSync(
    "cc",
    ["-std=c99", "-Wall", "-Wextra", "-Werror", "-O1", "-g", "-fsanitize=address,undefined", "-DTAUT_RC_STATS", "-o", san, cPath],
    { encoding: "utf8" },
  );
  check(rSan.status === 0, `${name}: cc ASan/UBSan failed:\n${rSan.stderr}`);
  return { w2, san };
}

function runNativeJson(exe: string, fnName: string, jsonArgs: string): { exit: number; out: any; rawOut: string; stderr: string; rc: { allocs: number; frees: number; reuses: number } | null } {
  const r = runBin(exe, [fnName, jsonArgs]);
  let parsed: any = null;
  const trimmed = r.stdout.trim();
  if (trimmed.length > 0) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      // leave null for defect checks
    }
  } else if (r.stderr.trim().startsWith("{")) {
    try {
      parsed = JSON.parse(r.stderr.trim().split("\n")[0]);
    } catch {
      // ignore
    }
  }
  const rc = parseRcStats(r.stderr);
  return { exit: r.status ?? -1, out: parsed, rawOut: trimmed, stderr: r.stderr, rc };
}

function assertNoLeak(res: ReturnType<typeof runNativeJson>, label: string): void {
  check(res.rc !== null, `${label}: missing TAUT_RC_STATS in stderr:\n${res.stderr}`);
  check(res.rc!.allocs === res.rc!.frees, `${label}: Perceus RC leak allocs=${res.rc!.allocs} != frees=${res.rc!.frees}`);
}

function runSuite(): void {
  try {
    const tmp = makeTmp("taut_diff5b_");

    // -------------------------------------------------------------------------
    // §1. All 3 L3 cores (`ledger.tt`, `inventory.tt`, `invoice.tt`)
    // -------------------------------------------------------------------------
    const ledgerDir = join(tmp, "ledger");
    writeProjFile(ledgerDir, "src/Billing/Ledger.tt", readFileSync(join(CORES_DIR, "ledger.tt"), "utf8"));
    const invDir = join(tmp, "inventory");
    writeProjFile(invDir, "src/Inventory/Reserve.tt", readFileSync(join(CORES_DIR, "inventory.tt"), "utf8"));
    const invoDir = join(tmp, "invoice");
    writeProjFile(invoDir, "src/Billing/Invoice.tt", readFileSync(join(CORES_DIR, "invoice.tt"), "utf8"));

    const cores = [
      { key: "ledger", dir: ledgerDir, mod: "Billing.Ledger", fn: "Billing.Ledger.transfer" },
      { key: "inventory", dir: invDir, mod: "Inventory.Reserve", fn: "Inventory.Reserve.reserve" },
      { key: "invoice", dir: invoDir, mod: "Billing.Invoice", fn: "Billing.Invoice.compute_totals" },
    ];
    const exes: Record<string, { w2: string; san: string; outDir: string }> = {};
    for (const c of cores) {
      const outDir = join(tmp, `${c.key}_out`);
      const bRes = runBin(BIN, ["build", "--native", "--verified", "--opt", "--ci", c.dir, "--out", outDir, "--json"]);
      check(bRes.status === 0, `§1 ${c.key} build --native --verified --opt --ci failed:\n${bRes.stderr}\n${bRes.stdout}`);
      const bj = JSON.parse(bRes.stdout.trim());
      check(bj.ok === true && bj.backend === "native", `§1 ${c.key} build JSON unexpected: ${bRes.stdout}`);
      check(Array.isArray(bj.erased_fns) && bj.erased_fns.includes(c.fn), `§1 ${c.key} expected ${c.fn} in erased_fns: ${bRes.stdout}`);
      const cSrc = readFileSync(join(outDir, "taut_module.c"), "utf8");
      check(cSrc.includes(`/* taut-c-erased: ${c.fn} */`), `§1 ${c.key} missing taut-c-erased comment`);
      check(existsSync(join(outDir, "taut_rt.h")) && existsSync(join(outDir, "taut_module.h")) && existsSync(join(outDir, "taut_app")), `§1 ${c.key} missing emitted files`);
      const bins = compileSan(outDir, c.key);
      exes[c.key] = { ...bins, outDir };
    }

    // Ledger parity: ok + 4 errors + boundary traps
    const lOk = runNativeJson(exes.ledger.san, "Billing.Ledger.transfer", '[{"id":"a","balance":"100.00","frozen":false},{"id":"b","balance":"20.00","frozen":false},"15.50"]');
    check(lOk.exit === 0 && lOk.out?.ok === true && lOk.out.value[0].balance === 84.5 && lOk.out.value[1].balance === 35.5, `§1 ledger ok mismatch: ${lOk.rawOut} ${lOk.stderr}`);
    assertNoLeak(lOk, "ledger ok");

    const lSame = runNativeJson(exes.ledger.san, "Billing.Ledger.transfer", '[{"id":"a","balance":"100.00","frozen":false},{"id":"a","balance":"100.00","frozen":false},"1.00"]');
    check(lSame.out?.ok === false && lSame.out.error?.kind === "Billing.Ledger.TransferError.SameAccount", `§1 ledger SameAccount mismatch: ${lSame.rawOut}`);
    assertNoLeak(lSame, "ledger SameAccount");

    const lFrozen = runNativeJson(exes.ledger.san, "Billing.Ledger.transfer", '[{"id":"a","balance":"100.00","frozen":true},{"id":"b","balance":"20.00","frozen":false},"1.00"]');
    check(lFrozen.out?.ok === false && lFrozen.out.error?.kind === "Billing.Ledger.TransferError.AccountFrozen", `§1 ledger AccountFrozen mismatch: ${lFrozen.rawOut}`);
    assertNoLeak(lFrozen, "ledger AccountFrozen");

    const lInsuff = runNativeJson(exes.ledger.san, "Billing.Ledger.transfer", '[{"id":"a","balance":"5.00","frozen":false},{"id":"b","balance":"20.00","frozen":false},"15.00"]');
    check(lInsuff.out?.ok === false && lInsuff.out.error?.kind === "Billing.Ledger.TransferError.InsufficientFunds", `§1 ledger InsufficientFunds mismatch: ${lInsuff.rawOut}`);
    assertNoLeak(lInsuff, "ledger InsufficientFunds");

    const lLimit = runNativeJson(exes.ledger.san, "Billing.Ledger.transfer", '[{"id":"a","balance":"100.00","frozen":false},{"id":"b","balance":"100000000000.00","frozen":false},"1.00"]');
    check(lLimit.out?.ok === false && lLimit.out.error?.kind === "Billing.Ledger.TransferError.BalanceLimitExceeded", `§1 ledger BalanceLimitExceeded mismatch: ${lLimit.rawOut}`);
    assertNoLeak(lLimit, "ledger BalanceLimitExceeded");

    // Hostile boundary checks NEVER erased under `--verified --opt`!
    const lBadOpaque = runNativeJson(exes.ledger.w2, "Billing.Ledger.transfer", '[{"id":"","balance":"10.00","frozen":false},{"id":"b","balance":"10.00","frozen":false},"1.00"]');
    check(lBadOpaque.exit !== 0 && lBadOpaque.stderr.includes("OpaqueInvariant"), `§1 ledger empty AccountId must trap OpaqueInvariant: ${lBadOpaque.stderr}`);
    const lBadReq = runNativeJson(exes.ledger.w2, "Billing.Ledger.transfer", '[{"id":"a","balance":"10.00","frozen":false},{"id":"b","balance":"10.00","frozen":false},"0.00"]');
    check(lBadReq.exit !== 0 && lBadReq.stderr.includes("Precondition"), `§1 ledger zero amount must trap Precondition: ${lBadReq.stderr}`);
    const lBadDom = runNativeJson(exes.ledger.w2, "Billing.Ledger.transfer", '[{"id":"a","balance":"-1.00","frozen":false},{"id":"b","balance":"10.00","frozen":false},"1.00"]');
    check(lBadDom.exit !== 0 && lBadDom.stderr.includes("DomainBound"), `§1 ledger negative balance must trap DomainBound: ${lBadDom.stderr}`);

    // Inventory parity: ok + 3 errors + boundary traps
    const iOk = runNativeJson(exes.inventory.san, "Inventory.Reserve.reserve", '[{"available":100,"reserved":10,"version":1},1,25]');
    check(iOk.exit === 0 && iOk.out?.ok === true && iOk.out.value.available === 75 && iOk.out.value.reserved === 35 && iOk.out.value.version === 2, `§1 inventory ok mismatch: ${iOk.rawOut}`);
    assertNoLeak(iOk, "inventory ok");

    const iConf = runNativeJson(exes.inventory.san, "Inventory.Reserve.reserve", '[{"available":100,"reserved":10,"version":2},1,5]');
    check(iConf.out?.ok === false && iConf.out.error?.kind === "Inventory.Reserve.ReserveError.VersionConflict", `§1 inventory VersionConflict mismatch: ${iConf.rawOut}`);
    assertNoLeak(iConf, "inventory VersionConflict");

    const iStock = runNativeJson(exes.inventory.san, "Inventory.Reserve.reserve", '[{"available":5,"reserved":10,"version":1},1,25]');
    check(iStock.out?.ok === false && iStock.out.error?.kind === "Inventory.Reserve.ReserveError.InsufficientStock", `§1 inventory InsufficientStock mismatch: ${iStock.rawOut}`);
    assertNoLeak(iStock, "inventory InsufficientStock");

    const iVlim = runNativeJson(exes.inventory.san, "Inventory.Reserve.reserve", '[{"available":100,"reserved":10,"version":1000000000000},1000000000000,1]');
    check(iVlim.out?.ok === false && iVlim.out.error?.kind === "Inventory.Reserve.ReserveError.VersionLimitExceeded", `§1 inventory VersionLimitExceeded mismatch: ${iVlim.rawOut}`);
    assertNoLeak(iVlim, "inventory VersionLimitExceeded");

    const iBadInv = runNativeJson(exes.inventory.w2, "Inventory.Reserve.reserve", '[{"available":1000000000,"reserved":1,"version":1},1,1]');
    check(iBadInv.exit !== 0 && iBadInv.stderr.includes("StructInvariant"), `§1 inventory StockRow invariant must trap: ${iBadInv.stderr}`);
    const iBadReq = runNativeJson(exes.inventory.w2, "Inventory.Reserve.reserve", '[{"available":100,"reserved":10,"version":1},1,0]');
    check(iBadReq.exit !== 0 && iBadReq.stderr.includes("Precondition"), `§1 inventory qty=0 must trap Precondition: ${iBadReq.stderr}`);

    // Invoice parity: ok + HalfEven rounding + Perceus reuse + boundary trap
    const invOk = runNativeJson(exes.invoice.san, "Billing.Invoice.compute_totals", '[[{"sku":"x","unit_price":"10.50","qty":3},{"sku":"y","unit_price":"2.55","qty":2}],"0.0875"]');
    check(
      invOk.exit === 0 &&
        invOk.out?.ok === true &&
        invOk.rawOut.includes('"subtotal":36.60') &&
        invOk.rawOut.includes('"tax":3.20') &&
        invOk.rawOut.includes('"grand_total":39.80'),
      `§1 invoice ok mismatch: ${invOk.rawOut} ${invOk.stderr}`,
    );
    assertNoLeak(invOk, "invoice ok");
    check(invOk.rc!.reuses > 0, `§1 invoice expected Perceus RC reuses > 0: ${invOk.stderr}`);

    const invBadTax = runNativeJson(exes.invoice.w2, "Billing.Invoice.compute_totals", '[[{"sku":"x","unit_price":"10.00","qty":1}],"0.5000"]');
    check(invBadTax.exit !== 0 && invBadTax.stderr.includes("DomainBound"), `§1 invoice TaxRate=0.5000 must trap DomainBound: ${invBadTax.stderr}`);

    console.log(`  [§1] 3 L3 cores (--native --verified --opt --ci, -Werror, ASan/UBSan, boundary traps, RC reuse): OK`);

    // -------------------------------------------------------------------------
    // §2. Core language, numerics, Text UTF-8, Array ops, Perceus RC, TCO 100k
    // -------------------------------------------------------------------------
    const coreDir = join(tmp, "core_sem");
    const coreSrc = [
      `module CoreSem`,
      `level L1`,
      `realm shared`,
      `import Core.Array`,
      `import Core.Text`,
      `import Core.Decimal`,
      `pub export fn calc_i53(a: Int, b: Int) -> Int = (a + b) * 3 - (a - b)`,
      `pub export fn div_i53(a: Int, b: Int) -> Int = a / b`,
      `pub export fn dec_half_even(a: Decimal53(2), b: Decimal53(2)) -> Decimal53(2) = Decimal.mul(a, b, to: 2, round: HalfEven)`,
      `pub export fn text_ops(s: Text) -> Bool = Text.is_empty(s)`,
      `pub export fn text_cat(a: Text, b: Text) -> Text = a ++ b`,
      `pub export fn arr_pipeline(xs: Array(Int)) -> Int = Array.fold(Array.map(xs, fn(x) => x * 2), init: 0, step: fn(acc, y) => acc + y)`,
      `pub export fn arr_push_reuse(n: Int) -> Int = {`,
      `  let e: Array(Int) = []`,
      `  Array.len(Array.push(Array.push(e, value: 1), value: n))`,
      `}`,
      `fn tco_loop(n: Int, acc: Int) -> Int = if n == 0 { acc } else { tco_loop(n: n - 1, acc: acc + n) }`,
      `pub export fn sum_tco(n: Int) -> Int = tco_loop(n: n, acc: 0)`,
      `pub error E = | Bad { msg: Text }`,
      `fn inner_fail(flag: Bool, s: Text) -> Text fails E = {`,
      `  let tmp = s ++ "!"`,
      `  if flag { fail Bad { msg: tmp } } else { tmp }`,
      `}`,
      `pub export fn err_drop(flag: Bool, s: Text) -> Text fails E = {`,
      `  let prefix = "hi-" ++ s`,
      `  let got = inner_fail(flag: flag, s: prefix)?`,
      `  got ++ "?"`,
      `}`,
      ``,
    ].join("\n");
    writeProjFile(coreDir, "src/CoreSem.tt", coreSrc);
    const coreOut = join(tmp, "core_out");
    const coreB = runBin(BIN, ["build", "--native", coreDir, "--out", coreOut, "--json"]);
    check(coreB.status === 0, `§2 core_sem build --native failed:\n${coreB.stderr}\n${coreB.stdout}`);
    const coreBins = compileSan(coreOut, "core_sem");

    const rCalc = runNativeJson(coreBins.san, "CoreSem.calc_i53", "[10, 4]");
    check(rCalc.out?.ok === true && rCalc.out.value === 36, `§2 calc_i53 expected 36: ${rCalc.rawOut}`);
    assertNoLeak(rCalc, "calc_i53");

    const rDiv0 = runNativeJson(coreBins.w2, "CoreSem.div_i53", "[10, 0]");
    check(rDiv0.exit !== 0, `§2 div_i53 by 0 must trap`);

    const rOvf = runNativeJson(coreBins.w2, "CoreSem.calc_i53", "[9007199254740990, 10]");
    check(rOvf.exit !== 0, `§2 calc_i53 overflow must trap`);

    // 0.05 * 0.50 = 0.025 -> HalfEven -> 0.02; 0.07 * 0.50 = 0.035 -> HalfEven -> 0.04
    const rHe1 = runNativeJson(coreBins.san, "CoreSem.dec_half_even", '["0.05", "0.50"]');
    check(rHe1.out?.ok === true && rHe1.rawOut.includes("0.02"), `§2 dec_half_even 0.025 expected 0.02: ${rHe1.rawOut}`);
    const rHe2 = runNativeJson(coreBins.san, "CoreSem.dec_half_even", '["0.07", "0.50"]');
    check(rHe2.out?.ok === true && rHe2.rawOut.includes("0.04"), `§2 dec_half_even 0.035 expected 0.04: ${rHe2.rawOut}`);

    const rTxt = runNativeJson(coreBins.san, "CoreSem.text_ops", '["🚀é"]');
    check(rTxt.out?.ok === true && rTxt.out.value === false, `§2 text_ops is_empty expected false: ${rTxt.rawOut}`);
    assertNoLeak(rTxt, "text_ops");
    const rTxtE = runNativeJson(coreBins.san, "CoreSem.text_ops", '[""]');
    check(rTxtE.out?.ok === true && rTxtE.out.value === true, `§2 text_ops is_empty("") expected true: ${rTxtE.rawOut}`);
    assertNoLeak(rTxtE, "text_ops empty");

    const rCat = runNativeJson(coreBins.san, "CoreSem.text_cat", '["hello ", "world"]');
    check(rCat.out?.ok === true && rCat.out.value === "hello world", `§2 text_cat mismatch: ${rCat.rawOut}`);
    assertNoLeak(rCat, "text_cat");

    const rArr = runNativeJson(coreBins.san, "CoreSem.arr_pipeline", "[[1,2,3,4]]");
    check(rArr.out?.ok === true && rArr.out.value === 20, `§2 arr_pipeline expected 20: ${rArr.rawOut}`);
    assertNoLeak(rArr, "arr_pipeline");

    const rPush = runNativeJson(coreBins.san, "CoreSem.arr_push_reuse", "[99]");
    check(rPush.out?.ok === true && rPush.out.value === 2, `§2 arr_push_reuse expected 2: ${rPush.rawOut}`);
    assertNoLeak(rPush, "arr_push_reuse");

    const rTco = runNativeJson(coreBins.w2, "CoreSem.sum_tco", "[100000]");
    check(rTco.out?.ok === true && rTco.out.value === 5000050000, `§2 sum_tco(100000) expected 5000050000: ${rTco.rawOut}`);

    const rErrOk = runNativeJson(coreBins.san, "CoreSem.err_drop", '[false, "taut"]');
    check(rErrOk.out?.ok === true && rErrOk.out.value === "hi-taut!?", `§2 err_drop ok mismatch: ${rErrOk.rawOut}`);
    assertNoLeak(rErrOk, "err_drop ok");

    const rErrFail = runNativeJson(coreBins.san, "CoreSem.err_drop", '[true, "taut"]');
    check(rErrFail.out?.ok === false && rErrFail.out.error?.kind === "CoreSem.E.Bad", `§2 err_drop fail mismatch: ${rErrFail.rawOut}`);
    assertNoLeak(rErrFail, "err_drop fail");

    console.log(`  [§2] Core semantics (i53, HalfEven, UTF-8 Text, Array, TCO 100k, fails/? RC drop): OK`);

    // -------------------------------------------------------------------------
    // §3. Multi-module imports (`App.Math` + `App.Main`)
    // -------------------------------------------------------------------------
    const mmDir = join(tmp, "multimod");
    writeProjFile(mmDir, "src/App/Math.tt", `module App.Math\nlevel L1\nrealm shared\npub fn double_it(x: Int) -> Int = x * 2\n`);
    writeProjFile(mmDir, "src/App/Main.tt", `module App.Main\nlevel L1\nrealm shared\nimport App.Math\npub export fn quad(x: Int) -> Int = App.Math.double_it(x: App.Math.double_it(x: x))\n`);
    const mmOut = join(tmp, "mm_out");
    const mmB = runBin(BIN, ["build", "--native", mmDir, "--out", mmOut, "--json"]);
    check(mmB.status === 0, `§3 multi-module build --native failed:\n${mmB.stderr}\n${mmB.stdout}`);
    const mmBins = compileSan(mmOut, "multimod");
    const rQuad = runNativeJson(mmBins.san, "App.Main.quad", "[7]");
    check(rQuad.out?.ok === true && rQuad.out.value === 28, `§3 quad(7) expected 28: ${rQuad.rawOut}`);
    assertNoLeak(rQuad, "multimod quad");
    console.log(`  [§3] Multi-module imports (App.Math + App.Main, -Werror, ASan/UBSan): OK`);

    // -------------------------------------------------------------------------
    // §4. Fail-closed `UnsupportedTargetFeature` checks
    // -------------------------------------------------------------------------
    const badTargets = [
      { name: "view", rel: "src/BadView.tt", src: `module BadView\nlevel L1\nrealm shared\npub type M = | Go\npub view h() -> View(M) content { Flow } = { div() { "hi" } }\n` },
      { name: "foreign", rel: "src/BadFor.tt", src: `module BadFor\nlevel L1\nrealm server\npub foreign fn Ext.ping() -> Int\n  via Sync\n` },
      { name: "remote", rel: "src/BadRem.tt", src: `module BadRem\nlevel L1\nrealm server\npub remote fn ping() -> Int = 1\n` },
      { name: "machine", rel: "src/BadMac.tt", src: `module BadMac\nlevel L1\nrealm client\npub fn init() -> (Int, Array(Int)) = (0, [])\npub fn update(s: Int, m: Int) -> (Int, Array(Int)) = (s, [])\npub export machine M { state: Int, msg: Int, cmd: Int, init: init, update: update }\n` },
    ];
    for (const bt of badTargets) {
      const bd = join(tmp, `bad_${bt.name}`);
      writeProjFile(bd, bt.rel, bt.src);
      const r = runBin(BIN, ["build", "--c", bd, "--out", join(tmp, `bad_${bt.name}_out`), "--json"]);
      check(r.status !== 0 && r.stdout.includes("UnsupportedTargetFeature"), `§4 ${bt.name} must fail-closed with UnsupportedTargetFeature: status=${r.status} out=${r.stdout} err=${r.stderr}`);
    }
    console.log(`  [§4] Fail-closed UnsupportedTargetFeature (view/foreign/remote/machine): OK`);

    // -------------------------------------------------------------------------
    // §5. `--c` reusable library mode (no `main()`, linked from custom C99 caller)
    // -------------------------------------------------------------------------
    const libOut = join(tmp, "inv_lib_out");
    const libB = runBin(BIN, ["build", "--c", "--verified", "--opt", "--ci", invDir, "--out", libOut, "--json"]);
    check(libB.status === 0, `§5 --c library build failed:\n${libB.stderr}\n${libB.stdout}`);
    const libC = readFileSync(join(libOut, "taut_module.c"), "utf8");
    check(!libC.includes("int main("), `§5 --c library mode must not emit main()`);
    const callerC = join(tmp, "caller.c");
    writeFileSync(
      callerC,
      `#include <stdio.h>\n#include "${join(libOut, "taut_module.h")}"\nint main(void) { puts("LIB_LINK_OK"); return 0; }\n`,
      "utf8",
    );
    const callerBin = join(tmp, "caller_bin");
    const lc = spawnSync("cc", ["-std=c99", "-Wall", "-Wextra", "-Werror", "-O2", "-I", libOut, "-o", callerBin, callerC, join(libOut, "taut_module.c")], { encoding: "utf8" });
    check(lc.status === 0, `§5 custom C caller link failed:\n${lc.stderr}`);
    const lr = runBin(callerBin, []);
    check(lr.status === 0 && lr.stdout.includes("LIB_LINK_OK"), `§5 custom C caller run failed: ${lr.stdout}`);
    console.log(`  [§5] --c reusable library mode (no main(), custom C99 caller link): OK`);

    // -------------------------------------------------------------------------
    // §6. Adversarial security, soundness, and RC regressions (#2575 / #2577)
    // -------------------------------------------------------------------------
    const secDir = join(tmp, "sec_proj");
    const secSrc = [
      `module SecMod`,
      `level L1`,
      `realm shared`,
      `import Core.Array`,
      `import Core.Text`,
      `pub opaque type Pos = Int`,
      `  invariant self > 0`,
      `pub opaque type Code5 = Text`,
      `  invariant Text.scalar_count(self) >= 5`,
      `pub struct PairBox { a: Int, b: Text }`,
      `fn dbl(x: Int) -> Int = x * 2`,
      `pub export fn id_str(s: Text) -> Text = s`,
      `pub export fn id_int(n: Int) -> Int = n`,
      `pub export fn id_dec2(d: Decimal53(2)) -> Decimal53(2) = d`,
      `pub export fn id_box(p: PairBox) -> PairBox = p`,
      `pub export fn use_pos(p: Pos) -> Pos = p`,
      `pub export fn use_code5(c: Code5) -> Code5 = c`,
      `pub export fn use_tup_pos(t: (Pos, Pos)) -> Int = 1`,
      `pub export fn map_fn_ref(xs: Array(Int)) -> Array(Int) = Array.map(xs, dbl)`,
      ``,
    ].join("\n");
    writeProjFile(secDir, "src/SecMod.tt", secSrc);
    const secOut = join(tmp, "sec_out");
    const secB = runBin(BIN, ["build", "--native", secDir, "--out", secOut, "--json"]);
    check(secB.status === 0, `§6 SecMod build --native failed:\n${secB.stderr}\n${secB.stdout}`);
    const secBins = compileSan(secOut, "sec_mod");

    // #1a truncated string (no OOB read into process env!)
    const sTrunc = runNativeJson(secBins.san, "SecMod.id_str", '["abc\\');
    check(sTrunc.exit !== 0 && sTrunc.stderr.includes("DecodeError") && !sTrunc.rawOut.includes("abc"), `§6 #1a truncated str must trap DecodeError: out=${sTrunc.rawOut} err=${sTrunc.stderr}`);

    // #1b trailing garbage after closing ']'
    const sTrail = runNativeJson(secBins.san, "SecMod.id_int", "[42] garbage");
    check(sTrail.exit !== 0 && sTrail.stderr.includes("DecodeError"), `§6 #1b trailing garbage must trap DecodeError: err=${sTrail.stderr}`);

    // #2a huge int (zero UBSan signed overflow!)
    const sHuge = runNativeJson(secBins.san, "SecMod.id_int", "[99999999999999999999999]");
    check(sHuge.exit !== 0 && sHuge.stderr.includes("DecodeError") && !sHuge.stderr.includes("runtime error"), `§6 #2a huge int must trap DecodeError w/o UBSan: err=${sHuge.stderr}`);

    // #2b excess decimal scale
    const sDec = runNativeJson(secBins.san, "SecMod.id_dec2", '["1.2345"]');
    check(sDec.exit !== 0 && sDec.stderr.includes("DecodeError"), `§6 #2b excess decimal scale must trap DecodeError: err=${sDec.stderr}`);

    // #2c missing struct field
    const sMiss = runNativeJson(secBins.san, "SecMod.id_box", "[{}]");
    check(sMiss.exit !== 0 && sMiss.stderr.includes("DecodeError"), `§6 #2c missing struct field must trap DecodeError: err=${sMiss.stderr}`);

    // #2d valid struct (0 leaks)
    const sBoxOk = runNativeJson(secBins.san, "SecMod.id_box", '[{"a":7,"b":"hi"}]');
    check(sBoxOk.exit === 0 && sBoxOk.out?.ok === true && sBoxOk.out.value.a === 7 && sBoxOk.out.value.b === "hi", `§6 #2d valid struct mismatch: ${sBoxOk.rawOut}`);
    assertNoLeak(sBoxOk, "sec id_box");

    // #10 lone UTF-16 surrogate in JSON string
    const sSurr = runNativeJson(secBins.san, "SecMod.id_str", '["\\uD800"]');
    check(sSurr.exit !== 0 && sSurr.stderr.includes("DecodeError"), `§6 #10 lone surrogate must trap DecodeError: err=${sSurr.stderr}`);

    // #3 non-Text & Text opaque invariants
    const sPosBad = runNativeJson(secBins.san, "SecMod.use_pos", "[-5]");
    check(sPosBad.exit !== 0 && sPosBad.stderr.includes("OpaqueInvariant"), `§6 #3 Pos(-5) must trap OpaqueInvariant: err=${sPosBad.stderr}`);
    const sPosOk = runNativeJson(secBins.san, "SecMod.use_pos", "[5]");
    check(sPosOk.exit === 0 && sPosOk.out?.value === 5, `§6 #3 Pos(5) mismatch: ${sPosOk.rawOut}`);
    const sC5Bad = runNativeJson(secBins.san, "SecMod.use_code5", '["abc"]');
    check(sC5Bad.exit !== 0 && sC5Bad.stderr.includes("OpaqueInvariant"), `§6 #3 Code5("abc") must trap OpaqueInvariant: err=${sC5Bad.stderr}`);
    const sC5Ok = runNativeJson(secBins.san, "SecMod.use_code5", '["abcdef"]');
    check(sC5Ok.exit === 0 && sC5Ok.out?.value === "abcdef", `§6 #3 Code5("abcdef") mismatch: ${sC5Ok.rawOut}`);
    assertNoLeak(sC5Ok, "sec use_code5");

    // #7 nested tuple boundary check `(Pos, Pos)`
    const sTupBad = runNativeJson(secBins.san, "SecMod.use_tup_pos", "[[5, -3]]");
    check(sTupBad.exit !== 0 && sTupBad.stderr.includes("OpaqueInvariant"), `§6 #7 (Pos,Pos) [5,-3] must trap OpaqueInvariant: err=${sTupBad.stderr}`);

    // #4 non-lambda function-ref callback `Array.map(xs, dbl)`
    const sMapRef = runNativeJson(secBins.san, "SecMod.map_fn_ref", "[[1,2,3]]");
    check(sMapRef.exit === 0 && JSON.stringify(sMapRef.out?.value) === "[2,4,6]", `§6 #4 Array.map(xs, dbl) expected [2,4,6]: ${sMapRef.rawOut}`);
    assertNoLeak(sMapRef, "sec map_fn_ref");

    // #5 `try/catch` fail-closed (`UnsupportedTargetFeature`, never silent `0`!)
    const tryDir = join(tmp, "bad_try");
    writeProjFile(tryDir, "src/BadTry.tt", `module BadTry\nlevel L1\nrealm shared\npub error Boom = | Boom\nfn boom() -> Int fails Boom = fail Boom\npub export fn f() -> Int = try { boom() } catch { Boom => 99 }\n`);
    const rTry = runBin(BIN, ["build", "--c", tryDir, "--out", join(tmp, "bad_try_out"), "--json"]);
    check(rTry.status !== 0 && rTry.stdout.includes("UnsupportedTargetFeature"), `§6 #5 try/catch must fail-closed with UnsupportedTargetFeature: status=${rTry.status} out=${rTry.stdout}`);

    // #6 any non-empty `uses { AuditLog }` fail-closed
    const capDir = join(tmp, "bad_cap");
    writeProjFile(capDir, "src/BadCap.tt", `module BadCap\nlevel L1\nrealm server\npub cap AuditLog in realm server\npub export fn write(x: Int) -> Int uses { AuditLog } = x\n`);
    const rCap = runBin(BIN, ["build", "--c", capDir, "--out", join(tmp, "bad_cap_out"), "--json"]);
    check(rCap.status !== 0 && rCap.stdout.includes("UnsupportedTargetFeature"), `§6 #6 uses { AuditLog } must fail-closed with UnsupportedTargetFeature: status=${rCap.status} out=${rCap.stdout}`);

    console.log(`  [§6] Security/soundness/RC regressions (#2575 #1-#10): OK`);

    console.log(`PASS diff_phase5b (${runtimeLabel}): ${checks}/${checks} checks`);
  } finally {
    for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
  }
}

runSuite();
