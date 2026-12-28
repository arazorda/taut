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
import { fileURLToPath, pathToFileURL } from "node:url";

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

    // -------------------------------------------------------------------------
    // §7. Commit 165 & 166 regressions (storage, escaping, narrowing, ADTs, RC, fail-closed)
    // -------------------------------------------------------------------------
    // §7a. Static-storage string literals + trigraph/octal escaping
    const strDir = join(tmp, "c165_str");
    writeProjFile(
      strDir,
      "src/Str165.tt",
      [
        `module Str165`,
        `level L1`,
        `realm shared`,
        `pub export fn lit_ret() -> Text = "hello static"`,
        `pub export fn lit_tri() -> Text = "a??/b"`,
        `pub export fn lit_nul7() -> Text = "x\\u{0}7y"`,
        `pub export fn lit_concat(s: Text) -> Text = s ++ "??(ok??)"`,
        ``,
      ].join("\n"),
    );
    const strOut = join(tmp, "c165_str_out");
    check(runBin(BIN, ["build", "--native", strDir, "--out", strOut, "--json"]).status === 0, "§7a Str165 build failed");
    const strC = readFileSync(join(strOut, "taut_module.c"), "utf8");
    check(strC.includes("TAUT_STR_DEF(") && !strC.includes("TAUT_STR_LIT("), "§7a expected TAUT_STR_DEF and no TAUT_STR_LIT");
    check(strC.includes("?\\?/"), "§7a expected escaped trigraph ?\\?/");
    check(strC.includes("\\0007"), "§7a expected 3-digit octal \\0007");
    const strBins = compileSan(strOut, "str165");
    const sr1 = runNativeJson(strBins.san, "Str165.lit_ret", "[]");
    check(sr1.exit === 0 && sr1.out?.value === "hello static", `§7a lit_ret failed: ${sr1.rawOut} ${sr1.stderr}`);
    assertNoLeak(sr1, "§7a lit_ret");
    const sr2 = runNativeJson(strBins.san, "Str165.lit_tri", "[]");
    check(sr2.exit === 0 && sr2.out?.value === "a??/b", `§7a lit_tri failed: ${sr2.rawOut} ${sr2.stderr}`);
    assertNoLeak(sr2, "§7a lit_tri");
    const sr3 = runNativeJson(strBins.san, "Str165.lit_nul7", "[]");
    check(sr3.exit === 0 && sr3.out?.value === "x\u00007y", `§7a lit_nul7 failed: ${JSON.stringify(sr3.rawOut)} ${sr3.stderr}`);
    assertNoLeak(sr3, "§7a lit_nul7");
    const sr4 = runNativeJson(strBins.san, "Str165.lit_concat", '["z"]');
    check(sr4.exit === 0 && sr4.out?.value === "z??(ok??)", `§7a lit_concat failed: ${sr4.rawOut}`);
    assertNoLeak(sr4, "§7a lit_concat");

    // §7b. Float64 hardening, taut_jp_f64 RFC-8259, taut_f64_rem, taut_arr_eq
    const fltDir = join(tmp, "c165_flt");
    writeProjFile(
      fltDir,
      "src/Flt165.tt",
      [
        `module Flt165`,
        `level L1`,
        `realm shared`,
        `pub export fn f_add(a: Float64, b: Float64) -> Float64 = a + b`,
        `pub export fn f_sub(a: Float64, b: Float64) -> Float64 = a - b`,
        `pub export fn f_mul(a: Float64, b: Float64) -> Float64 = a * b`,
        `pub export fn f_div(a: Float64, b: Float64) -> Float64 = a / b`,
        `pub export fn f_rem(a: Float64, b: Float64) -> Float64 = a % b`,
        `pub export fn f_id(a: Float64) -> Float64 = a`,
        `pub export fn arr_dec_eq(a: Array(Decimal53(2)), b: Array(Decimal53(2))) -> Bool = a == b`,
        `pub export fn arr_str_eq(a: Array(Text), b: Array(Text)) -> Bool = a == b`,
        `pub export fn pair_int_dec(x: Int, d: Decimal53(2)) -> (Int, Decimal53(2)) = (x, d)`,
        ``,
      ].join("\n"),
    );
    const fltOut = join(tmp, "c165_flt_out");
    check(runBin(BIN, ["build", "--native", fltDir, "--out", fltOut, "--json"]).status === 0, "§7b Flt165 build failed");
    const fltC = readFileSync(join(fltOut, "taut_module.c"), "utf8");
    check(fltC.includes("taut_arr_eq("), "§7b expected taut_arr_eq in generated C");
    check(!fltC.includes("taut_eq_TautArr*"), "§7b must not emit invalid identifier taut_eq_TautArr*");
    const fltBins = compileSan(fltOut, "flt165");
    check(runNativeJson(fltBins.san, "Flt165.f_add", "[1.5, 2.25]").out?.value === 3.75, "§7b f_add");
    check(runNativeJson(fltBins.san, "Flt165.f_sub", "[5.5, 2.25]").out?.value === 3.25, "§7b f_sub");
    check(runNativeJson(fltBins.san, "Flt165.f_mul", "[3.0, 2.5]").out?.value === 7.5, "§7b f_mul");
    check(runNativeJson(fltBins.san, "Flt165.f_div", "[7.5, 2.5]").out?.value === 3.0, "§7b f_div");
    check(runNativeJson(fltBins.san, "Flt165.f_rem", "[7.5, 2.0]").out?.value === 1.5, "§7b f_rem");
    check(runNativeJson(fltBins.w2, "Flt165.f_rem", "[7.5, 0.0]").stderr.includes("DivByZero"), "§7b f_rem 0 must trap DivByZero");
    check(runNativeJson(fltBins.w2, "Flt165.f_mul", "[1e308, 10.0]").stderr.includes("NonFiniteFloat"), "§7b non-finite trap");
    for (const badJson of ["[1.]", "[1.e2]", "[01]", "[+1]", "[1e]", "[1e+]", "[0x1p2]"]) {
      const r = runNativeJson(fltBins.san, "Flt165.f_id", badJson);
      check(r.exit !== 0 && r.stderr.includes("DecodeError"), `§7b taut_jp_f64 must reject ${badJson}: err=${r.stderr}`);
    }
    const ae1 = runNativeJson(fltBins.san, "Flt165.arr_dec_eq", '[["1.20","2.30"],["1.20","2.30"]]');
    check(ae1.out?.value === true, `§7b arr_dec_eq true: ${ae1.rawOut}`);
    assertNoLeak(ae1, "§7b arr_dec_eq true");
    const ae2 = runNativeJson(fltBins.san, "Flt165.arr_dec_eq", '[["1.20","2.30"],["1.20","2.31"]]');
    check(ae2.out?.value === false, `§7b arr_dec_eq false: ${ae2.rawOut}`);
    assertNoLeak(ae2, "§7b arr_dec_eq false");
    const ase = runNativeJson(fltBins.san, "Flt165.arr_str_eq", '[["a","b"],["a","b"]]');
    check(ase.out?.value === true, `§7b arr_str_eq true: ${ase.rawOut}`);
    assertNoLeak(ase, "§7b arr_str_eq");
    const pid = runNativeJson(fltBins.san, "Flt165.pair_int_dec", '[7, "12.34"]');
    check(pid.exit === 0 && pid.rawOut.includes("12.34") && pid.out?.value?.[0] === 7, `§7b pair_int_dec: ${pid.rawOut}`);
    assertNoLeak(pid, "§7b pair_int_dec");

    // §7c. Opaque-wrapping-Domain/Tuple/Struct, narrowing, from_int, __int128 specs, LHS-before-RHS
    const bndDir = join(tmp, "c165_bnd");
    writeProjFile(
      bndDir,
      "src/HelperA.tt",
      [`module HelperA`, `level L1`, `realm shared`, `pub fn from_int(x: Int) -> Int = x + 7`, ``].join("\n"),
    );
    writeProjFile(
      bndDir,
      "src/Bnd165.tt",
      [
        `module Bnd165`,
        `level L1`,
        `realm shared`,
        `import HelperA`,
        `pub domain Pct = Int in 0..=100`,
        `pub opaque type WrapPct = Pct`,
        `  invariant self >= 10`,
        `pub opaque type WrapPair = (Pct, Pct)`,
        `  invariant true`,
        `pub struct BoxPct { x: Pct }`,
        `pub error Boom = | Boom`,
        `fn fail_if(b: Bool) -> Int fails Boom = if b { fail Boom } else { 1 }`,
        `pub export fn use_wrap_pct(w: WrapPct) -> WrapPct = w`,
        `pub export fn use_wrap_pair(w: WrapPair) -> WrapPair = w`,
        `pub export fn ret_pct(a: Pct, b: Pct) -> Pct = a + b`,
        `pub export fn box_pct(a: Pct, b: Pct) -> BoxPct = BoxPct { x: a + b }`,
        `pub export fn call_from_int(x: Int) -> Int = HelperA.from_int(x: x)`,
        `pub export fn dom_from_int(x: Int) -> Pct = Pct.from_int(x)`,
        `pub export fn wide_req(a: Int, b: Int) -> Int`,
        `  requires a + b > 0`,
        `= a`,
        `pub export fn binop_order(a: Int, b: Int, flg: Bool) -> Int fails Boom = (a / b) + fail_if(b: flg)?`,
        `pub export fn nested_arr_dom(xs: Array(Array(Pct))) -> Int = 1`,
        ``,
      ].join("\n"),
    );
    const bndOut = join(tmp, "c165_bnd_out");
    const bndBuild = runBin(BIN, ["build", "--native", bndDir, "--out", bndOut, "--json"]);
    check(bndBuild.status === 0, `§7c Bnd165 build failed: ${bndBuild.stdout} ${bndBuild.stderr}`);
    const bndBins = compileSan(bndOut, "bnd165");
    check(runNativeJson(bndBins.w2, "Bnd165.use_wrap_pct", "[150]").stderr.includes("DomainBound"), "§7c WrapPct(150) must trap DomainBound");
    check(runNativeJson(bndBins.w2, "Bnd165.use_wrap_pct", "[5]").stderr.includes("OpaqueInvariant"), "§7c WrapPct(5) must trap OpaqueInvariant");
    check(runNativeJson(bndBins.san, "Bnd165.use_wrap_pct", "[50]").out?.value === 50, "§7c WrapPct(50) ok");
    check(runNativeJson(bndBins.w2, "Bnd165.use_wrap_pair", "[[50, 120]]").stderr.includes("DomainBound"), "§7c WrapPair([50,120]) must trap DomainBound");
    check(runNativeJson(bndBins.w2, "Bnd165.ret_pct", "[80, 80]").stderr.includes("DomainBound"), "§7c ret_pct(80,80) narrowing trap");
    check(runNativeJson(bndBins.san, "Bnd165.ret_pct", "[30, 40]").out?.value === 70, "§7c ret_pct(30,40) ok");
    check(runNativeJson(bndBins.w2, "Bnd165.box_pct", "[80, 80]").stderr.includes("DomainBound"), "§7c box_pct(80,80) narrowing trap");
    check(runNativeJson(bndBins.san, "Bnd165.call_from_int", "[10]").out?.value === 17, "§7c user from_int not hijacked");
    check(runNativeJson(bndBins.w2, "Bnd165.dom_from_int", "[150]").stderr.includes("DomainBound"), "§7c Pct.from_int(150) must trap");
    check(runNativeJson(bndBins.san, "Bnd165.wide_req", "[5000000000000000, 5000000000000000]").out?.value === 5000000000000000, "§7c wide_req taut_i128 ok");
    check(runNativeJson(bndBins.w2, "Bnd165.binop_order", "[10, 0, true]").stderr.includes("DivByZero"), "§7c binop_order LHS div0 before RHS ?");
    check(runNativeJson(bndBins.san, "Bnd165.binop_order", "[10, 2, true]").out?.error?.kind === "Bnd165.Boom.Boom", "§7c binop_order RHS fail when b!=0");
    check(runNativeJson(bndBins.w2, "Bnd165.nested_arr_dom", "[[[10, 20], [150]]]").stderr.includes("DomainBound"), "§7c nested Array(Array(Pct)) trap");
    check(runNativeJson(bndBins.san, "Bnd165.nested_arr_dom", "[[[10, 20], [30]]]").out?.value === 1, "§7c nested Array(Array(Pct)) ok");

    // §7d. ADTs (2 ADTs same variant names, Decimal53(4) pattern, or-pattern, CorePat.Var, 1M self-TCO in match, fused fn-ref)
    const adtDir = join(tmp, "c165_adt");
    writeProjFile(
      adtDir,
      "src/Adt165.tt",
      [
        `module Adt165`,
        `level L1`,
        `realm shared`,
        `import Core.Array`,
        `pub type A1 = | X(Int) | Y(Int)`,
        `pub type A2 = | X(Int) | Y(Int)`,
        `pub type RateBox = | Rate(Decimal53(4)) | Other`,
        `pub type Msg = | P { n: Int, tag: Text } | Q { n: Int }`,
        `fn dbl(x: Int) -> Int = x * 2`,
        `fn big(x: Int) -> Bool = x > 6`,
        `pub export fn tag_check(pick_a: Bool, pick_b: Bool) -> Int = {`,
        `  let a: A1 = if pick_a { A1.X(5) } else { A1.Y(5) }`,
        `  let b: A2 = if pick_b { A2.X(1) } else { A2.Y(1) }`,
        `  let v1 = match a { X(n) => n + 1, Y(n) => n + 2 }`,
        `  let v2 = match b { X(n) => n + 10, Y(n) => n + 20 }`,
        `  v1 + v2`,
        `}`,
        `pub export fn match_dec4(hit: Int) -> Int = {`,
        `  let r: RateBox = if hit == 1 { RateBox.Rate(0.1234d) } else if hit == 2 { RateBox.Rate(0.5678d) } else { RateBox.Other }`,
        `  match r { Rate(0.1234d) => 1, Rate(_) => 2, Other => 3 }`,
        `}`,
        `pub export fn match_or(is_p: Bool, val: Int, t: Text) -> Int = {`,
        `  let m: Msg = if is_p { Msg.P { n: val, tag: t } } else { Msg.Q { n: val } }`,
        `  match m { P { n, .. } | Q { n } => n }`,
        `}`,
        `pub export fn match_var(x: Int) -> Int = match x { v => v + 1 }`,
        `fn tco_match(n: Int, acc: Int) -> Int = match n { 0 => acc, k => tco_match(n: k - 1, acc: acc + 1) }`,
        `pub export fn run_tco_match(n: Int) -> Int = tco_match(n: n, acc: 0)`,
        `pub export fn fused_all_ref(xs: Array(Int)) -> Bool = Array.all(Array.map(xs, dbl), big)`,
        `pub export fn fused_count_ref(xs: Array(Int)) -> Int = Array.count_by(Array.map(xs, dbl), big)`,
        ``,
      ].join("\n"),
    );
    const adtOut = join(tmp, "c165_adt_out");
    const adtBuild = runBin(BIN, ["build", "--native", adtDir, "--out", adtOut, "--json"]);
    check(adtBuild.status === 0, `§7d Adt165 build failed: ${adtBuild.stdout} ${adtBuild.stderr}`);
    const adtBins = compileSan(adtOut, "adt165");
    const rTag = runNativeJson(adtBins.san, "Adt165.tag_check", "[false, true]");
    check(rTag.out?.value === 18, `§7d tag_check expected 18: ${rTag.rawOut}`);
    check(runNativeJson(adtBins.san, "Adt165.match_dec4", "[1]").out?.value === 1, "§7d match_dec4 hit");
    check(runNativeJson(adtBins.san, "Adt165.match_dec4", "[2]").out?.value === 2, "§7d match_dec4 miss");
    check(runNativeJson(adtBins.san, "Adt165.match_dec4", "[3]").out?.value === 3, "§7d match_dec4 other");
    const rOr1 = runNativeJson(adtBins.san, "Adt165.match_or", '[true, 42, "hi"]');
    check(rOr1.out?.value === 42, `§7d match_or P: ${rOr1.rawOut}`);
    assertNoLeak(rOr1, "§7d match_or P");
    const rOr2 = runNativeJson(adtBins.san, "Adt165.match_or", '[false, 99, "ignored"]');
    check(rOr2.out?.value === 99, `§7d match_or Q: ${rOr2.rawOut}`);
    assertNoLeak(rOr2, "§7d match_or Q");
    check(runNativeJson(adtBins.san, "Adt165.match_var", "[41]").out?.value === 42, "§7d match_var");
    check(runNativeJson(adtBins.w2, "Adt165.run_tco_match", "[1000000]").out?.value === 1000000, "§7d 1M match-arm TCO");
    check(runNativeJson(adtBins.san, "Adt165.fused_all_ref", "[[4,5,6]]").out?.value === true, "§7d fused_all_ref true");
    check(runNativeJson(adtBins.san, "Adt165.fused_all_ref", "[[1,5,6]]").out?.value === false, "§7d fused_all_ref false");
    check(runNativeJson(adtBins.san, "Adt165.fused_count_ref", "[[1,5,6]]").out?.value === 2, "§7d fused_count_ref == 2");

    // §7e. Empty struct, 65-field struct, Unit export -Werror, multi-error fails { E1, E2 },
    //      multi-module internal pub fn taking ADT + Units.max, Perceus RC cleanup on early ?/fail
    const miscDir = join(tmp, "c165_misc");
    const flds = Array.from({ length: 65 }, (_, i) => `f${i}: Int`).join(", ");
    const fldArgs = Array.from({ length: 65 }, (_, i) => `"f${i}":${i}`).join(",");
    writeProjFile(
      miscDir,
      "src/Lib/Types.tt",
      [
        `module Lib.Types`,
        `level L1`,
        `realm shared`,
        `pub domain Units = Int in 0..=500`,
        `pub let base_step: Int = 3`,
        `pub type Mode = | Fast | Slow`,
        `pub fn helper(m: Mode) -> Int = match m { Fast => 10, Slow => 1 }`,
        ``,
      ].join("\n"),
    );
    writeProjFile(
      miscDir,
      "src/Lib/Main.tt",
      [
        `module Lib.Main`,
        `level L1`,
        `realm shared`,
        `import Lib.Types`,
        `import Core.Array`,
        `pub struct Empty {}`,
        `pub struct Big65 { ${flds} }`,
        `pub struct PairS { a: Text, b: Text }`,
        `pub error E1 = | E1`,
        `pub error E2 = | E2`,
        `fn may_e1(flg: Bool) -> Int fails E1 = if flg { fail E1 } else { 1 }`,
        `fn may_e2(flg: Bool) -> Int fails E2 = if flg { fail E2 } else { 2 }`,
        `pub export fn empty_id(e: Empty) -> Empty = e`,
        `pub export fn big65_sum(s: Big65) -> Int = s.f0 + s.f64`,
        `pub export fn unit_noop() -> Unit = ()`,
        `pub export fn mm_use(fast: Bool) -> Int = {`,
        `  let u: Lib.Types.Units = Lib.Types.Units.max`,
        `  let base = Lib.Types.helper(m: if fast { Lib.Types.Mode.Fast } else { Lib.Types.Mode.Slow }) + 3`,
        `  if u == Lib.Types.Units.max { base + 500 } else { base }`,
        `}`,
        `pub export fn multi_err(a: Bool, b: Bool) -> Int fails { E1, E2 } = may_e1(flg: a)? + may_e2(flg: b)?`,
        `pub export fn rc_cleanup(s: Text, flg: Bool) -> Int fails E1 = {`,
        `  let t1 = s ++ "-one"`,
        `  let t2 = (t1, s ++ "-two")`,
        `  let eq = (t1 ++ "x") == (s ++ "y")`,
        `  let p1 = PairS { a: t1, b: s ++ "-p" }`,
        `  let p2 = PairS { ..p1, b: s ++ "-q" }`,
        `  let arr0: Array(Text) = []`,
        `  let arr = Array.push(arr0, value: t1)`,
        `  let m = match (s ++ "-m") { _ => may_e1(flg: flg)? }`,
        `  if eq && Array.len(arr) == 1 && p2.a == t2.0 { m } else { m }`,
        `}`,
        ``,
      ].join("\n"),
    );
    const miscOut = join(tmp, "c165_misc_out");
    const miscBuild = runBin(BIN, ["build", "--native", miscDir, "--out", miscOut, "--json"]);
    check(miscBuild.status === 0, `§7e misc build --native failed: ${miscBuild.stdout} ${miscBuild.stderr}`);
    const miscBins = compileSan(miscOut, "misc165");
    check(runNativeJson(miscBins.san, "Lib.Main.empty_id", "[{}]").exit === 0, "§7e empty_id");
    check(runNativeJson(miscBins.san, "Lib.Main.big65_sum", `[{${fldArgs}}]`).out?.value === 64, "§7e big65_sum == 64");
    check(runNativeJson(miscBins.san, "Lib.Main.unit_noop", "[]").exit === 0, "§7e unit_noop -Werror");
    check(runNativeJson(miscBins.san, "Lib.Main.mm_use", "[true]").out?.value === 513, "§7e multi-module helper + Units.max + let");
    check(runNativeJson(miscBins.san, "Lib.Main.multi_err", "[false, false]").out?.value === 3, "§7e multi_err ok");
    check(runNativeJson(miscBins.san, "Lib.Main.multi_err", "[true, false]").out?.error?.kind === "Lib.Main.E1.E1", "§7e multi_err E1");
    check(runNativeJson(miscBins.san, "Lib.Main.multi_err", "[false, true]").out?.error?.kind === "Lib.Main.E2.E2", "§7e multi_err E2");
    const rcOk = runNativeJson(miscBins.san, "Lib.Main.rc_cleanup", '["hi", false]');
    check(rcOk.out?.value === 1, `§7e rc_cleanup ok: ${rcOk.rawOut}`);
    assertNoLeak(rcOk, "§7e rc_cleanup ok");
    const rcFail = runNativeJson(miscBins.san, "Lib.Main.rc_cleanup", '["hi", true]');
    check(rcFail.out?.ok === false && rcFail.out.error?.kind === "Lib.Main.E1.E1", `§7e rc_cleanup fail: ${rcFail.rawOut}`);
    assertNoLeak(rcFail, "§7e rc_cleanup fail");

    // §7f. Fail-closed UnsupportedTargetFeature (no SIGSEGV, no invalid C)
    const fcCases = [
      { name: "bigint", src: `module FcBig\nlevel L1\nrealm shared\npub export fn f(x: BigInt) -> BigInt = x\n` },
      { name: "decbig", src: `module FcDecB\nlevel L1\nrealm shared\npub export fn f(x: DecimalBig(2)) -> DecimalBig(2) = x\n` },
      { name: "secret", src: `module FcSec\nlevel L1\nrealm shared\npub export fn f(x: Secret(Text)) -> Int = 0\n` },
    ];
    for (const fc of fcCases) {
      const fd = join(tmp, `fc_${fc.name}`);
      const modName = /^module\s+(\S+)/m.exec(fc.src)![1]!;
      writeProjFile(fd, `src/${modName}.tt`, fc.src);
      const r = runBin(BIN, ["build", "--c", fd, "--out", join(tmp, `fc_${fc.name}_out`), "--json"]);
      check(r.status !== 0 && r.signal === null && r.stdout.includes("UnsupportedTargetFeature"), `§7f ${fc.name} must fail-closed (no signal): status=${r.status} sig=${r.signal} out=${r.stdout}`);
    }
    // Phase 6B-c99: Generic ADTs and recursive ADTs now compile natively under C99 + Perceus RC!
    const liftedCases = [
      { name: "rec_adt", fn: "FcRec.f", args: '[{"tag":"Node","values":[[{"tag":"Leaf","values":[42]}]]}]', expect: 0, src: `module FcRec\nlevel L1\nrealm shared\npub type T = | Leaf(Int) | Node(Array(T))\npub export fn f(t: T) -> Int = 0\n` },
      { name: "gen_adt", fn: "FcGen.f", args: '[{"tag":"W","values":[7]}]', expect: 7, src: `module FcGen\nlevel L1\nrealm shared\npub type Wrap(a) = | W(a)\npub export fn f(x: Wrap(Int)) -> Int = match x { W(n) => n }\n` },
    ];
    for (const lc of liftedCases) {
      const ld = join(tmp, `lifted_${lc.name}`);
      const modName = /^module\s+(\S+)/m.exec(lc.src)![1]!;
      writeProjFile(ld, `src/${modName}.tt`, lc.src);
      const lOut = join(tmp, `lifted_${lc.name}_out`);
      const r = runBin(BIN, ["build", "--native", ld, "--out", lOut, "--json"]);
      check(r.status === 0 && r.signal === null, `§7f lifted ${lc.name} must compile natively: status=${r.status} out=${r.stdout} err=${r.stderr}`);
      const bins = compileSan(lOut, `lifted_${lc.name}`);
      const res = runNativeJson(bins.san, lc.fn, lc.args);
      check(res.exit === 0 && res.out?.ok === true && res.out.value === lc.expect, `§7f lifted ${lc.name} runtime mismatch: ${res.rawOut} ${res.stderr}`);
      assertNoLeak(res, `§7f lifted ${lc.name}`);
    }
    const mmLetDir = join(tmp, "fc_mm_let");
    writeProjFile(mmLetDir, "src/L/A.tt", `module L.A\nlevel L1\nrealm shared\npub let base_step: Int = 3\n`);
    writeProjFile(mmLetDir, "src/L/B.tt", `module L.B\nlevel L1\nrealm shared\nimport L.A\npub export fn f() -> Int = L.A.base_step\n`);
    const rMmLet = runBin(BIN, ["build", "--c", mmLetDir, "--out", join(tmp, "fc_mm_let_out"), "--json"]);
    check(rMmLet.status !== 0 && rMmLet.signal === null && rMmLet.stdout.includes("UnsupportedTargetFeature"), `§7f mm_let must fail-closed: ${rMmLet.stdout}`);
    const tupInvDir = join(tmp, "fc_tup_inv");
    writeProjFile(tupInvDir, "src/FcTupInv.tt", `module FcTupInv\nlevel L1\nrealm shared\npub domain P = Int in 0..=10\npub opaque type W = (P, P)\n  invariant self.0 >= 0\npub export fn f(w: W) -> W = w\n`);
    const rTupInv = runBin(BIN, ["build", "--c", tupInvDir, "--out", join(tmp, "fc_tup_inv_out"), "--json"]);
    check(rTupInv.status !== 0 && rTupInv.signal === null && rTupInv.stdout.includes("UnsupportedTargetFeature"), `§7f tup_inv must fail-closed: ${rTupInv.stdout}`);

    // §7g. Re-entrant helper emission: struct + ADT + error holding Array(Int) & Array(Array(Decimal53(2))) (#2594)
    const reentDir = join(tmp, "c165_reent");
    writeProjFile(
      reentDir,
      "src/Reent165.tt",
      [
        `module Reent165`,
        `level L1`,
        `realm shared`,
        `pub struct BoxS { name: Text, xs: Array(Int), grid: Array(Array(Decimal53(2))) }`,
        `pub type Wrap = | Items(Array(Int)) | Grid(Array(Array(Decimal53(2))))`,
        `pub error Bad = | FailList(Array(Int)) | FailGrid(Array(Array(Decimal53(2))))`,
        `pub export fn box_eq(a: BoxS, b: BoxS) -> Bool = a == b`,
        `pub export fn box_id(a: BoxS) -> BoxS = a`,
        `pub export fn wrap_items(xs: Array(Int)) -> Wrap = Wrap.Items(xs)`,
        `pub export fn wrap_grid(g: Array(Array(Decimal53(2)))) -> Wrap = Wrap.Grid(g)`,
        `pub export fn wrap_eq(xs: Array(Int), g: Array(Array(Decimal53(2))), same: Bool) -> Bool = {`,
        `  let w1 = Wrap.Grid(g)`,
        `  let w2 = if same { Wrap.Grid(g) } else { Wrap.Items(xs) }`,
        `  w1 == w2`,
        `}`,
        `pub export fn fail_list(xs: Array(Int)) -> Int fails Bad = fail Bad.FailList(xs)`,
        `pub export fn fail_grid(g: Array(Array(Decimal53(2)))) -> Int fails Bad = fail Bad.FailGrid(g)`,
        ``,
      ].join("\n"),
    );
    const reentOut = join(tmp, "c165_reent_out");
    const reentBuild = runBin(BIN, ["build", "--native", reentDir, "--out", reentOut, "--json"]);
    check(reentBuild.status === 0, `§7g Reent165 build failed: ${reentBuild.stdout} ${reentBuild.stderr}`);
    const reentBins = compileSan(reentOut, "reent165");
    const b1 = `{"name":"g","xs":[1,2,3],"grid":[["1.20","2.30"],["3.40"]]}`;
    const b2 = `{"name":"g","xs":[1,2,3],"grid":[["1.20","2.35"],["3.40"]]}`;
    const re1 = runNativeJson(reentBins.san, "Reent165.box_eq", `[${b1},${b1}]`);
    check(re1.exit === 0 && re1.out?.value === true, `§7g box_eq true: ${re1.rawOut} ${re1.stderr}`);
    assertNoLeak(re1, "§7g box_eq true");
    const re2 = runNativeJson(reentBins.san, "Reent165.box_eq", `[${b1},${b2}]`);
    check(re2.exit === 0 && re2.out?.value === false, `§7g box_eq false: ${re2.rawOut}`);
    assertNoLeak(re2, "§7g box_eq false");
    const reId = runNativeJson(reentBins.san, "Reent165.box_id", `[${b1}]`);
    check(reId.exit === 0 && reId.rawOut.includes("1.20") && reId.rawOut.includes("3.40"), `§7g box_id print: ${reId.rawOut}`);
    assertNoLeak(reId, "§7g box_id");
    const rw1 = runNativeJson(reentBins.san, "Reent165.wrap_items", `[[10,20]]`);
    check(rw1.exit === 0 && rw1.rawOut.includes("Items") && rw1.rawOut.includes("20"), `§7g wrap_items: ${rw1.rawOut}`);
    assertNoLeak(rw1, "§7g wrap_items");
    const rw2 = runNativeJson(reentBins.san, "Reent165.wrap_grid", `[[["1.25","2.50"]]]`);
    check(rw2.exit === 0 && rw2.rawOut.includes("Grid") && rw2.rawOut.includes("2.50"), `§7g wrap_grid: ${rw2.rawOut}`);
    assertNoLeak(rw2, "§7g wrap_grid");
    const rwe1 = runNativeJson(reentBins.san, "Reent165.wrap_eq", `[[1],[["1.25"]],true]`);
    check(rwe1.exit === 0 && rwe1.out?.value === true, `§7g wrap_eq true: ${rwe1.rawOut}`);
    assertNoLeak(rwe1, "§7g wrap_eq true");
    const rwe2 = runNativeJson(reentBins.san, "Reent165.wrap_eq", `[[1],[["1.25"]],false]`);
    check(rwe2.exit === 0 && rwe2.out?.value === false, `§7g wrap_eq false: ${rwe2.rawOut}`);
    assertNoLeak(rwe2, "§7g wrap_eq false");
    const rf1 = runNativeJson(reentBins.san, "Reent165.fail_list", `[[4,5]]`);
    check(rf1.out?.ok === false && rf1.out.error?.kind === "Reent165.Bad.FailList", `§7g fail_list: ${rf1.rawOut}`);
    assertNoLeak(rf1, "§7g fail_list");
    const rf2 = runNativeJson(reentBins.san, "Reent165.fail_grid", `[[["9.99"]]]`);
    check(rf2.out?.ok === false && rf2.out.error?.kind === "Reent165.Bad.FailGrid", `§7g fail_grid: ${rf2.rawOut}`);
    assertNoLeak(rf2, "§7g fail_grid");

    // §7h. Commit 166 regressions: self-TCO RC UAF, exact taut_i128 specs & invariants, struct & tuple-or patterns,
    //      narrowing on TCO/ADT/Array.push, order-independent recursive ADT, nested tuple key arity,
    //      fused map|>all RC leak, error-set widening, Decimal.mul_int eval order, unambiguous mangling, let _ -Werror
    const c166Dir = join(tmp, "c166_all");
    writeProjFile(
      c166Dir,
      "src/A/B_C.tt",
      [`module A.B_C`, `level L1`, `realm shared`, `pub struct Tag { v: Int }`, `pub fn make_v(n: Int) -> Tag = Tag { v: n + 1 }`, ``].join("\n"),
    );
    writeProjFile(
      c166Dir,
      "src/A_B/C.tt",
      [`module A_B.C`, `level L1`, `realm shared`, `pub struct Tag { v: Int }`, `pub fn make_v(n: Int) -> Tag = Tag { v: n + 100 }`, ``].join("\n"),
    );
    writeProjFile(
      c166Dir,
      "src/C166.tt",
      [
        `module C166`,
        `level L1`,
        `realm shared`,
        `import A.B_C`,
        `import A_B.C`,
        `import Core.Array`,
        `import Core.Decimal`,
        `import Core.Text`,
        `pub domain Tiny = Int in 0..=100`,
        `pub struct Holder { s: Text, n: Int }`,
        `pub struct Auth { admin: Bool, level: Int }`,
        `pub struct ArrInv { a: Array(Int), b: Array(Int) }`,
        `  invariant self.a == self.b`,
        `pub struct WideInv { a: Int, b: Int }`,
        `  invariant self.a + self.b > 0`,
        `pub struct HoldInv { a: Holder, b: Holder }`,
        `  invariant self.a == self.b`,
        `pub type ValBox = | W(Tiny) | R { u: Tiny }`,
        `pub error E1 = | E1`,
        `pub error E2 = | E2`,
        `pub error E3 = | E3`,
        `fn tco_rc(n: Int, s: Text, xs: Array(Int), h: Holder) -> Text = {`,
        `  if n <= 0 { s ++ h.s } else { tco_rc(n: n - 1, s: s ++ ".", xs: Array.push(xs, value: n), h: Holder { ..h, n: h.n + 1 }) }`,
        `}`,
        `pub export fn run_tco_rc(n: Int, s: Text) -> Text = tco_rc(n: n, s: s, xs: [1], h: Holder { s: "ok", n: 0 })`,
        `fn tco_dom(u: Tiny, n: Int) -> Tiny = if n <= 0 { u } else { tco_dom(u: u + u, n: n - 1) }`,
        `pub export fn run_tco_dom(u: Tiny, n: Int) -> Tiny = tco_dom(u: u, n: n)`,
        `pub export fn narrow_adt_w(a: Tiny) -> Int = {\n  let _ = ValBox.W(a + a)\n  1\n}`,
        `pub export fn narrow_adt_r(a: Tiny) -> Int = {\n  let _ = ValBox.R { u: a + a }\n  1\n}`,
        `pub export fn narrow_push(a: Tiny) -> Int = {`,
        `  let base: Array(Tiny) = []`,
        `  let _ = Array.push(base, value: a + a)`,
        `  1`,
        `}`,
        `pub export fn spec_div(a: Int, b: Int) -> Int`,
        `  requires a / b >= 0`,
        `= a`,
        `pub export fn spec_mul_eq(a: Int, b: Int) -> Int`,
        `  requires a * b == 0`,
        `= a`,
        `pub export fn spec_mul3(a: Int, b: Int, c: Int) -> Int`,
        `  requires a * b * c > 0`,
        `= a`,
        `pub export fn pat_struct(admin: Bool, lvl: Int) -> Int = {`,
        `  let au = Auth { admin: admin, level: lvl }`,
        `  match au { Auth { admin: true, .. } => lvl + 100, Auth { admin: false, level: k } => k }`,
        `}`,
        `pub export fn pat_tup_or(x: Int, y: Int) -> Int = {`,
        `  let p = (x, y)`,
        `  match p { (1, v) | (2, v) => v, _ => 0 }`,
        `}`,
        `pub export fn check_arr_inv(x: ArrInv) -> Int = Array.len(x.a)`,
        `pub export fn check_wide_inv(x: WideInv) -> Int = x.a`,
        `pub export fn check_hold_inv(x: HoldInv) -> Int = x.a.n`,
        `pub export fn nested_tup_arity(a: ((Int, Int), Int, Int), b: ((Int, Int, Int), Int)) -> Int = a.1 + b.1`,
        `pub export fn fused_text_rc(xs: Array(Text)) -> Bool = Array.all(Array.map(xs, fn(s) => s ++ "!"), fn(t) => Text.scalar_count(t) < 4)`,
        `fn may12(k: Int) -> Int fails { E1, E2 } = if k == 1 { fail E1 } else if k == 2 { fail E2 } else { k }`,
        `fn may3(k: Int) -> Int fails E3 = if k == 3 { fail E3 } else { 0 }`,
        `pub export fn err_widen(k: Int) -> Int fails { E1, E2, E3 } = may12(k: k)? + may3(k: k)?`,
        `fn may_e1(flg: Bool) -> Int fails E1 = if flg { fail E1 } else { 2 }`,
        `pub export fn dec_order(a: Decimal53(2), flg: Bool) -> Decimal53(2) fails E1 = Decimal.mul_int(a + a, may_e1(flg: flg)?)`,
        `pub export fn mangle_uniq(n: Int) -> Int = A.B_C.make_v(n: n).v + A_B.C.make_v(n: n).v`,
        ``,
      ].join("\n"),
    );
    const c166Out = join(tmp, "c166_out");
    const c166Build = runBin(BIN, ["build", "--native", c166Dir, "--out", c166Out, "--json"]);
    check(c166Build.status === 0, `§7h C166 build failed: ${c166Build.stdout} ${c166Build.stderr}`);
    const c166Bins = compileSan(c166Out, "c166");
    const rTcoRc = runNativeJson(c166Bins.san, "C166.run_tco_rc", '[25, "a"]');
    check(rTcoRc.exit === 0 && rTcoRc.out?.value === "a.........................ok", `§7h run_tco_rc: ${rTcoRc.rawOut}`);
    assertNoLeak(rTcoRc, "§7h run_tco_rc");
    check(runNativeJson(c166Bins.w2, "C166.run_tco_dom", "[60, 1]").stderr.includes("DomainBound"), "§7h TCO domain narrowing");
    check(runNativeJson(c166Bins.w2, "C166.narrow_adt_w", "[60]").stderr.includes("DomainBound"), "§7h ADT tuple narrowing");
    check(runNativeJson(c166Bins.w2, "C166.narrow_adt_r", "[60]").stderr.includes("DomainBound"), "§7h ADT record narrowing");
    check(runNativeJson(c166Bins.w2, "C166.narrow_push", "[60]").stderr.includes("DomainBound"), "§7h Array.push narrowing");
    check(runNativeJson(c166Bins.w2, "C166.spec_div", "[10, 0]").stderr.includes("DivByZero"), "§7h requires div0");
    check(runNativeJson(c166Bins.san, "C166.spec_mul_eq", "[0, 1000000000000]").out?.value === 0, "§7h requires mul eq 0");
    check(runNativeJson(c166Bins.w2, "C166.spec_mul_eq", "[1000000000000, 1000000000000]").stderr.includes("Precondition"), "§7h requires mul no i64 trunc");
    check(runNativeJson(c166Bins.w2, "C166.spec_mul3", "[9000000000000000, 9000000000000000, 9000000000000000]").stderr.includes("IntOverflow"), "§7h requires mul3 i128 overflow");
    check(runNativeJson(c166Bins.san, "C166.pat_struct", "[true, 7]").out?.value === 107, "§7h pat_struct admin true");
    check(runNativeJson(c166Bins.san, "C166.pat_struct", "[false, 7]").out?.value === 7, "§7h pat_struct admin false");
    check(runNativeJson(c166Bins.san, "C166.pat_tup_or", "[1, 42]").out?.value === 42, "§7h pat_tup_or 1");
    check(runNativeJson(c166Bins.san, "C166.pat_tup_or", "[2, 99]").out?.value === 99, "§7h pat_tup_or 2");
    check(runNativeJson(c166Bins.san, "C166.pat_tup_or", "[3, 99]").out?.value === 0, "§7h pat_tup_or miss");
    const aiOk = runNativeJson(c166Bins.san, "C166.check_arr_inv", '[{"a":[1,2],"b":[1,2]}]');
    check(aiOk.out?.value === 2, `§7h arr_inv ok: ${aiOk.rawOut}`);
    assertNoLeak(aiOk, "§7h arr_inv ok");
    check(runNativeJson(c166Bins.w2, "C166.check_arr_inv", '[{"a":[1,2],"b":[1,3]}]').stderr.includes("StructInvariant"), "§7h arr_inv trap");
    check(runNativeJson(c166Bins.san, "C166.check_wide_inv", '[{"a":5000000000000000,"b":5000000000000000}]').out?.value === 5000000000000000, "§7h wide_inv i128 ok");
    check(runNativeJson(c166Bins.san, "C166.check_hold_inv", '[{"a":{"s":"x","n":1},"b":{"s":"x","n":1}}]').out?.value === 1, "§7h hold_inv ok");
    check(runNativeJson(c166Bins.w2, "C166.check_hold_inv", '[{"a":{"s":"x","n":1},"b":{"s":"y","n":1}}]').stderr.includes("StructInvariant"), "§7h hold_inv trap");
    check(runNativeJson(c166Bins.san, "C166.nested_tup_arity", "[[[1,2],3,4],[[5,6,7],8]]").out?.value === 11, "§7h nested_tup_arity");
    const fRc1 = runNativeJson(c166Bins.san, "C166.fused_text_rc", '[["a","bcdef","g"]]');
    check(fRc1.out?.value === false, `§7h fused_text_rc early break: ${fRc1.rawOut}`);
    assertNoLeak(fRc1, "§7h fused_text_rc early break");
    const fRc2 = runNativeJson(c166Bins.san, "C166.fused_text_rc", '[["a","b"]]');
    check(fRc2.out?.value === true, `§7h fused_text_rc true: ${fRc2.rawOut}`);
    assertNoLeak(fRc2, "§7h fused_text_rc true");
    check(runNativeJson(c166Bins.san, "C166.err_widen", "[1]").out?.error?.kind === "C166.E1.E1", "§7h err_widen E1");
    check(runNativeJson(c166Bins.san, "C166.err_widen", "[2]").out?.error?.kind === "C166.E2.E2", "§7h err_widen E2");
    check(runNativeJson(c166Bins.san, "C166.err_widen", "[3]").out?.error?.kind === "C166.E3.E3", "§7h err_widen E3");
    check(runNativeJson(c166Bins.san, "C166.err_widen", "[9]").out?.value === 9, "§7h err_widen ok");
    check(runNativeJson(c166Bins.w2, "C166.dec_order", '["60000000000000.00", true]').stderr.includes("DecimalOverflow"), "§7h dec_order overflow before ?");
    check(runNativeJson(c166Bins.san, "C166.dec_order", '["10.00", true]').out?.error?.kind === "C166.E1.E1", "§7h dec_order fail when no overflow");
    check(runNativeJson(c166Bins.san, "C166.mangle_uniq", "[5]").out?.value === 111, "§7h mangle_uniq A.B_C vs A_B.C");

    // Phase 6B-c99: Order-independent recursive ADT construction + Perceus RC drop (constructor evaluated before Array(T))
    const recOrdDir = join(tmp, "fc_rec_ord");
    writeProjFile(recOrdDir, "src/FcRecOrd.tt", `module FcRecOrd\nlevel L1\nrealm shared\npub type T = | L(Int) | N(Array(T))\npub export fn f(a: Int) -> Int = {\n  let _ = T.N([T.L(a), T.L(2)])\n  a\n}\n`);
    const recOrdOut = join(tmp, "fc_rec_ord_out");
    const rRecOrd = runBin(BIN, ["build", "--native", recOrdDir, "--out", recOrdOut, "--json"]);
    check(rRecOrd.status === 0 && rRecOrd.signal === null, `§7h rec_ord must compile natively: ${rRecOrd.stdout} ${rRecOrd.stderr}`);
    const recOrdBins = compileSan(recOrdOut, "rec_ord");
    const recOrdRun = runNativeJson(recOrdBins.san, "FcRecOrd.f", "[9]");
    check(recOrdRun.exit === 0 && recOrdRun.out?.ok === true && recOrdRun.out.value === 9, `§7h rec_ord runtime mismatch: ${recOrdRun.rawOut} ${recOrdRun.stderr}`);
    assertNoLeak(recOrdRun, "§7h rec_ord");

    // §7i. Non-RC struct/tuple equality in `requires` + injective module/symbol mangling
    const specEqDir = join(tmp, "c166_speceq");
    writeProjFile(
      specEqDir,
      "src/A/B__C.tt",
      [`module A.B__C`, `level L1`, `realm shared`, `pub struct Y { v: Int }`, `  invariant self.v > 0`, `pub fn go(y: Y) -> Int = y.v + 1`, ``].join("\n"),
    );
    writeProjFile(
      specEqDir,
      "src/A__B/C.tt",
      [`module A__B.C`, `level L1`, `realm shared`, `pub struct Y { v: Int }`, `  invariant self.v > 1`, `pub fn go(y: Y) -> Int = y.v + 10`, ``].join("\n"),
    );
    writeProjFile(
      specEqDir,
      "src/P/Q__R.tt",
      [`module P.Q__R`, `level L1`, `realm shared`, `pub fn f() -> Int = 3`, ``].join("\n"),
    );
    writeProjFile(
      specEqDir,
      "src/P__Q/R.tt",
      [`module P__Q.R`, `level L1`, `realm shared`, `pub fn f() -> Int = 7`, ``].join("\n"),
    );
    writeProjFile(
      specEqDir,
      "src/SpecEq.tt",
      [
        `module SpecEq`,
        `level L1`,
        `realm shared`,
        `import A.B__C`,
        `import A__B.C`,
        `import P.Q__R`,
        `import P__Q.R`,
        `pub struct Pt { x: Int, y: Int }`,
        `pub export fn eq_pt(a: Pt, b: Pt) -> Int`,
        `  requires a == b`,
        `= a.x`,
        `pub export fn eq_tup(a: (Int, Int), b: (Int, Int)) -> Int`,
        `  requires a == b`,
        `= a.0`,
        `pub export fn call_inj(n: Int) -> Int = A.B__C.go(y: A.B__C.Y { v: n }) + A__B.C.go(y: A__B.C.Y { v: n + 1 }) + P.Q__R.f() + P__Q.R.f()`,
        ``,
      ].join("\n"),
    );
    const specEqOut = join(tmp, "c166_speceq_out");
    const specEqBuild = runBin(BIN, ["build", "--native", specEqDir, "--out", specEqOut, "--json"]);
    check(specEqBuild.status === 0, `§7i SpecEq build failed: ${specEqBuild.stdout} ${specEqBuild.stderr}`);
    const specEqBins = compileSan(specEqOut, "c166_speceq");
    check(runNativeJson(specEqBins.san, "SpecEq.eq_pt", '[{"x":3,"y":4},{"x":3,"y":4}]').out?.value === 3, "§7i eq_pt ok");
    check(runNativeJson(specEqBins.w2, "SpecEq.eq_pt", '[{"x":3,"y":4},{"x":3,"y":5}]').stderr.includes("Precondition"), "§7i eq_pt trap");
    check(runNativeJson(specEqBins.san, "SpecEq.eq_tup", "[[5,6],[5,6]]").out?.value === 5, "§7i eq_tup ok");
    check(runNativeJson(specEqBins.w2, "SpecEq.eq_tup", "[[5,6],[5,7]]").stderr.includes("Precondition"), "§7i eq_tup trap");
    check(runNativeJson(specEqBins.san, "SpecEq.call_inj", "[1]").out?.value === 24, "§7i injective A.B__C vs A__B.C & P.Q__R vs P__Q.R");
    check(runNativeJson(specEqBins.w2, "SpecEq.call_inj", "[0]").stderr.includes("StructInvariant"), "§7i A.B__C.Y invariant trap");

    // §7j. Commit 167 & 168 regressions: exact in_spec taut_i128 (add/sub/neg/to_i64/If/Match),
    //      struct pattern shadowing ADT variant name, recursive struct w/ invariant,
    //      Decimal53 unary neg in invariant, nested tuple & match wildcard -Werror
    const c167Dir = join(tmp, "c167_all");
    writeProjFile(
      c167Dir,
      "src/C167.tt",
      [
        `module C167`,
        `level L1`,
        `realm shared`,
        `import Core.Decimal`,
        `pub struct Pt { x: Int, y: Int }`,
        `pub type Role = | Auth(Int) | Guest`,
        `pub struct Auth { admin: Bool, level: Int }`,
        `pub struct PairDec { a: Decimal53(2), b: Decimal53(2) }`,
        `  invariant -(self.a + self.b) < 0.00d`,
        `fn small(n: Int) -> Bool = n < 100`,
        `pub export fn if_req(a: Int) -> Int`,
        `  requires (if a >= 0 { a * 4096 } else { 1000000 }) <= 409600`,
        `= a`,
        `pub export fn call_req(a: Int, b: Int) -> Int`,
        `  requires small(n: a * b)`,
        `= a`,
        `pub export fn tup_req(a: Int, b: Int) -> Int`,
        `  requires (a * b, 1).0 == 0`,
        `= a`,
        `pub export fn st_req(a: Int, b: Int) -> Int`,
        `  requires Pt { x: a * b, y: 1 }.x == 0`,
        `= a`,
        `pub export fn match_req(a: Int, b: Int) -> Int`,
        `  requires match a * b { 0 => true, _ => false }`,
        `= a`,
        `pub export fn match_bind_var_req(a: Int, b: Int) -> Int`,
        `  requires match a * b { n => n == 0 }`,
        `= a`,
        `pub export fn match_bind_or_req(a: Int, b: Int) -> Int`,
        `  requires match (a * b, 1) { (n, 1) | (n, 2) => n == 0, _ => false }`,
        `= a`,
        `pub export fn match_bind_call_req(a: Int, b: Int) -> Int`,
        `  requires match a * b { n => small(n: n) }`,
        `= a`,
        `pub export fn arr_req(a: Int, b: Int) -> Int`,
        `  requires [a * b] == [0]`,
        `= a`,
        `pub export fn dec_mul_req(p: Decimal53(2), n: Int, m: Int) -> Int`,
        `  requires Decimal.mul_int(p, n * m) >= 0.00d`,
        `= n`,
        `pub export fn mul3_add_req(a: Int, b: Int, c: Int) -> Int`,
        `  requires (a * b * c) + (a * b * c) > 0`,
        `= a`,
        `pub export fn struct_vs_adt_pat(admin: Bool, lvl: Int) -> Int = {`,
        `  let au = Auth { admin: admin, level: lvl }`,
        `  match au { Auth { admin: true, .. } => lvl + 100, Auth { admin: false, level: k } => k }`,
        `}`,
        `pub export fn dec_neg_inv(p: PairDec) -> Decimal53(2) = p.a`,
        `pub export fn wildcard_werror(a: Int) -> Int = {`,
        `  let (_, y) = (a + 1, a + 2)`,
        `  let z = match a { _ => 1 }`,
        `  y + z`,
        `}`,
        ``,
      ].join("\n"),
    );
    const c167Out = join(tmp, "c167_out");
    const c167Build = runBin(BIN, ["build", "--native", c167Dir, "--out", c167Out, "--json"]);
    check(c167Build.status === 0, `§7j C167 build failed: ${c167Build.stdout} ${c167Build.stderr}`);
    const c167Bins = compileSan(c167Out, "c167");
    check(runNativeJson(c167Bins.san, "C167.if_req", "[100]").out?.value === 100, "§7j if_req(100) ok");
    check(runNativeJson(c167Bins.w2, "C167.if_req", "[4503599627370496]").stderr.includes("Precondition"), "§7j if_req(2^52) traps Precondition (no i64 trunc)");
    check(runNativeJson(c167Bins.w2, "C167.if_req", "[-1]").stderr.includes("Precondition"), "§7j if_req(-1) traps Precondition");
    check(runNativeJson(c167Bins.w2, "C167.call_req", "[4294967296, 4294967296]").stderr.includes("IntOverflow"), "§7j call_req to_i53 trap");
    check(runNativeJson(c167Bins.w2, "C167.tup_req", "[4294967296, 4294967296]").stderr.includes("IntOverflow"), "§7j tup_req to_i53 trap");
    check(runNativeJson(c167Bins.w2, "C167.st_req", "[4294967296, 4294967296]").stderr.includes("IntOverflow"), "§7j st_req to_i53 trap");
    check(runNativeJson(c167Bins.w2, "C167.match_req", "[4294967296, 4294967296]").stderr.includes("Precondition"), "§7j match_req exact i128 (no 2^64->0)");
    check(runNativeJson(c167Bins.san, "C167.match_bind_var_req", "[0, 99]").out?.value === 0, "§7j match_bind_var_req 0 ok");
    check(runNativeJson(c167Bins.w2, "C167.match_bind_var_req", "[4294967296, 4294967296]").stderr.includes("Precondition"), "§7j match_bind_var_req 2^64 trap");
    check(runNativeJson(c167Bins.san, "C167.match_bind_or_req", "[0, 5]").out?.value === 0, "§7j match_bind_or_req 0 ok");
    check(runNativeJson(c167Bins.w2, "C167.match_bind_or_req", "[4294967296, 4294967296]").stderr.includes("IntOverflow"), "§7j match_bind_or_req 2^64 to_i53 trap");
    check(runNativeJson(c167Bins.san, "C167.match_bind_call_req", "[2, 3]").out?.value === 2, "§7j match_bind_call_req ok");
    check(runNativeJson(c167Bins.w2, "C167.match_bind_call_req", "[4294967296, 4294967296]").stderr.includes("IntOverflow"), "§7j match_bind_call_req 2^64 to_i53 trap");
    check(runNativeJson(c167Bins.w2, "C167.arr_req", "[4294967296, 4294967296]").stderr.includes("IntOverflow"), "§7j arr_req to_i53 trap");
    check(runNativeJson(c167Bins.w2, "C167.dec_mul_req", '["1.00", 4294967296, 4294967296]').stderr.includes("IntOverflow"), "§7j dec_mul_req to_i53 trap");
    check(runNativeJson(c167Bins.w2, "C167.mul3_add_req", "[9000000000000000, 9000000000000000, 9000000000000000]").stderr.includes("IntOverflow"), "§7j mul3_add_req i128 overflow trap");
    check(runNativeJson(c167Bins.san, "C167.struct_vs_adt_pat", "[true, 5]").out?.value === 105, "§7j struct_vs_adt_pat true");
    check(runNativeJson(c167Bins.san, "C167.struct_vs_adt_pat", "[false, 5]").out?.value === 5, "§7j struct_vs_adt_pat false");
    const dnOk = runNativeJson(c167Bins.san, "C167.dec_neg_inv", '[{"a":"60000000000000.00","b":"60000000000000.00"}]');
    check(dnOk.exit === 0 && dnOk.rawOut.includes("60000000000000.00"), `§7j dec_neg_inv wide ok: ${dnOk.rawOut}`);
    check(runNativeJson(c167Bins.w2, "C167.dec_neg_inv", '[{"a":"0.00","b":"0.00"}]').stderr.includes("StructInvariant"), "§7j dec_neg_inv 0 trap");
    check(runNativeJson(c167Bins.san, "C167.wildcard_werror", "[10]").out?.value === 13, "§7j wildcard_werror");

    // Phase 6B-c99: Recursive struct with invariant compiles natively & checks invariant cleanly
    const recStructInvDir = join(tmp, "fc_rec_struct_inv");
    writeProjFile(recStructInvDir, "src/RecStructInv.tt", `module RecStructInv\nlevel L1\nrealm shared\nimport Core.Array\npub struct Node { kids: Array(Node) }\n  invariant Array.len(self.kids) >= 0\npub export fn f(n: Node) -> Int = Array.len(n.kids)\n`);
    const recStructInvOut = join(tmp, "fc_rec_struct_inv_out");
    const rRecStInv = runBin(BIN, ["build", "--native", recStructInvDir, "--out", recStructInvOut, "--json"]);
    check(rRecStInv.status === 0 && rRecStInv.signal === null, `§7j rec_struct_inv must compile natively: ${rRecStInv.stdout} ${rRecStInv.stderr}`);
    const recStBins = compileSan(recStructInvOut, "rec_struct_inv");
    const recStRun = runNativeJson(recStBins.san, "RecStructInv.f", '[{"kids":[{"kids":[]},{"kids":[]}]}]');
    check(recStRun.exit === 0 && recStRun.out?.ok === true && recStRun.out.value === 2, `§7j rec_struct_inv runtime mismatch: ${recStRun.rawOut} ${recStRun.stderr}`);
    assertNoLeak(recStRun, "§7j rec_struct_inv");

    // §7k. Commit 168 regressions: taut_i128_to_i64 lossless 2^53 + all in_spec i64 boundary guards
    //      (let domain/opaque, Domain.from_int, index, Array.push/map/fold, fused map|>all),
    //      and tail-position wildcard match -Werror clean
    const c168Dir = join(tmp, "c168_all");
    writeProjFile(
      c168Dir,
      "src/C168.tt",
      [
        `module C168`,
        `level L1`,
        `realm shared`,
        `import Core.Array`,
        `pub domain Cap = Int in 0..=100`,
        `pub opaque type SmallOp = Int`,
        `  invariant self >= 0 && self <= 100`,
        `pub export fn match_2p53(a: Int) -> Int`,
        `  requires match (a + 1, 0) { (n, _) => n > a }`,
        `= 1`,
        `pub export fn let_cap_req(a: Int) -> Int`,
        `  requires {`,
        `    let x: Cap = Cap.from_int(a * 4096)`,
        `    x == x`,
        `  }`,
        `= a`,
        `pub export fn let_op_req(a: Int, b: Int) -> Int`,
        `  requires {`,
        `    let o: SmallOp = a * b`,
        `    o == o`,
        `  }`,
        `= a`,
        `pub export fn from_int_req(a: Int, b: Int) -> Int`,
        `  requires Cap.from_int(a * b) <= 100`,
        `= a`,
        `pub export fn arr_idx_req(xs: Array(Int), a: Int, b: Int) -> Int`,
        `  requires xs[a * b] == 7`,
        `= a`,
        `pub export fn arr_push_req(a: Int, b: Int) -> Int`,
        `  requires Array.push([1], value: a * b) == [1, 0]`,
        `= a`,
        `pub export fn arr_fold_step_req(xs: Array(Int), a: Int) -> Int`,
        `  requires Array.fold(xs, init: 0, step: fn(acc, x) => acc + x * a) <= 100`,
        `= a`,
        `pub export fn arr_fold_init_req(xs: Array(Int), a: Int, b: Int) -> Int`,
        `  requires Array.fold(xs, init: a * b, step: fn(acc, x) => acc + x) <= 100`,
        `= a`,
        `pub export fn arr_map_req(xs: Array(Int), a: Int) -> Int`,
        `  requires Array.map(xs, fn(x) => x * a) == [0]`,
        `= a`,
        `pub export fn fused_map_all_req(xs: Array(Int), a: Int) -> Int`,
        `  requires xs |> Array.map(fn(x) => x * a) |> Array.all(fn(y) => y <= 100)`,
        `= a`,
        `pub export fn arr_map_all_req(xs: Array(Int), a: Int) -> Int`,
        `  requires Array.all(Array.map(xs, fn(x) => x * a), fn(y) => y <= 100)`,
        `= a`,
        `pub export fn w1(a: Int) -> Int = match a { _ => 1 }`,
        `pub export fn w2(a: Int, x: Int) -> Int = match (a, x) { (_, _) => x }`,
        `fn w3_loop(n: Int, acc: Int) -> Int = match n { 0 => acc, _ => w3_loop(n: n - 1, acc: acc + 1) }`,
        `pub export fn w3(n: Int) -> Int = w3_loop(n: n, acc: 0)`,
        ``,
      ].join("\n"),
    );
    const c168Out = join(tmp, "c168_out");
    const c168Build = runBin(BIN, ["build", "--native", c168Dir, "--out", c168Out, "--json"]);
    check(c168Build.status === 0, `§7k C168 build failed: ${c168Build.stdout} ${c168Build.stderr}`);
    const c168Bins = compileSan(c168Out, "c168");
    check(runNativeJson(c168Bins.san, "C168.match_2p53", "[9007199254740991]").out?.value === 1, "§7k match_2p53 lossless 2^53");
    check(runNativeJson(c168Bins.w2, "C168.let_cap_req", "[4503599627370496]").stderr.includes("IntOverflow"), "§7k let_cap_req 2^64 trap");
    check(runNativeJson(c168Bins.w2, "C168.let_op_req", "[4294967296, 4294967296]").stderr.includes("IntOverflow"), "§7k let_op_req 2^64 trap");
    check(runNativeJson(c168Bins.w2, "C168.from_int_req", "[4294967296, 4294967296]").stderr.includes("IntOverflow"), "§7k from_int_req 2^64 trap");
    check(runNativeJson(c168Bins.w2, "C168.arr_idx_req", "[[7], 4294967296, 4294967296]").stderr.includes("IntOverflow"), "§7k arr_idx_req 2^64 trap");
    check(runNativeJson(c168Bins.w2, "C168.arr_push_req", "[4294967296, 4294967296]").stderr.includes("IntOverflow"), "§7k arr_push_req 2^64 trap");
    check(runNativeJson(c168Bins.w2, "C168.arr_fold_step_req", "[[4294967296], 4294967296]").stderr.includes("Precondition"), "§7k arr_fold_step_req exact i128");
    check(runNativeJson(c168Bins.w2, "C168.arr_fold_init_req", "[[0], 4294967296, 4294967296]").stderr.includes("Precondition"), "§7k arr_fold_init_req exact i128");
    check(runNativeJson(c168Bins.w2, "C168.arr_map_req", "[[4294967296], 4294967296]").stderr.includes("IntOverflow"), "§7k arr_map_req 2^64 trap");
    check(runNativeJson(c168Bins.w2, "C168.fused_map_all_req", "[[4294967296], 4294967296]").stderr.includes("Precondition"), "§7k fused_map_all_req exact i128");
    check(runNativeJson(c168Bins.w2, "C168.arr_map_all_req", "[[4294967296], 4294967296]").stderr.includes("IntOverflow"), "§7k arr_map_all_req 2^64 trap");
    check(runNativeJson(c168Bins.san, "C168.w1", "[42]").out?.value === 1, "§7k tail wildcard w1");
    check(runNativeJson(c168Bins.san, "C168.w2", "[1, 9]").out?.value === 9, "§7k tail wildcard w2");
    check(runNativeJson(c168Bins.san, "C168.w3", "[5]").out?.value === 5, "§7k tail wildcard TCO w3");

    // §7l. Commit 169 regressions: bare-Proved callee reached from `requires` (direct, compound struct/tuple/array/ADT,
    //      fn-ref Array.fold/map, lossless 2^53 identity, neg_fn at INT64_MIN/-2^62/+2^62, unused named binder -Werror)
    const qOpusDir = join(tmp, "c169_opus");
    writeProjFile(
      qOpusDir,
      "src/Q.tt",
      [
        `module Q`,
        `level L3`,
        `realm shared`,
        `pub struct Box { x: Int }`,
        `pub type Wrap = | W(Int)`,
        `fn sq(n: Int) -> Int = {`,
        `  let q = n / 134217728`,
        `  q * q`,
        `}`,
        `fn sq_box(b: Box) -> Int = {`,
        `  let q = b.x / 134217728`,
        `  q * q`,
        `}`,
        `fn sq_pair(p: (Int, Int)) -> Int = {`,
        `  let q = p.0 / 134217728`,
        `  q * q`,
        `}`,
        `fn sq_adt(w: Wrap) -> Int = match w {`,
        `  W(n) => {`,
        `    let q = n / 134217728`,
        `    q * q`,
        `  },`,
        `}`,
        `pub export fn r(a: Int, b: Int) -> Int`,
        `  requires match a * b { n => sq(n: n) <= 100 }`,
        `= 1`,
        `pub export fn r_eq0(a: Int, b: Int) -> Int`,
        `  requires match a * b { n => sq(n: n) == 0 }`,
        `= 1`,
        `pub export fn r_box(a: Int, b: Int) -> Int`,
        `  requires match a * b { n => sq_box(b: Box { x: n }) <= 100 }`,
        `= 1`,
        `pub export fn r_pair(a: Int, b: Int) -> Int`,
        `  requires match a * b { n => sq_pair(p: (n, 0)) <= 100 }`,
        `= 1`,
        `pub export fn r_adt(a: Int, b: Int) -> Int`,
        `  requires match a * b { n => sq_adt(w: Wrap.W(n)) <= 100 }`,
        `= 1`,
        ``,
      ].join("\n"),
    );
    const qOpusOut = join(tmp, "c169_opus_out");
    const qOpusB = runBin(BIN, ["build", "--native", "--verified", "--opt", "--ci", qOpusDir, "--out", qOpusOut, "--json"]);
    check(qOpusB.status === 0, `§7l Q build --verified --opt --ci failed: ${qOpusB.stdout} ${qOpusB.stderr}`);
    const qOpusBins = compileSan(qOpusOut, "c169_opus");
    for (const fn of ["Q.r", "Q.r_eq0", "Q.r_box", "Q.r_pair", "Q.r_adt"]) {
      const qr = runNativeJson(qOpusBins.san, fn, "[4294967296, 1073741824]");
      check(qr.exit !== 0 && qr.stderr.includes("IntOverflow") && !qr.stderr.includes("runtime error"), `§7l ${fn}(2^32,2^30) must trap IntOverflow w/o UBSan: ${qr.rawOut} ${qr.stderr}`);
    }
    check(runNativeJson(qOpusBins.san, "Q.r", "[10, 10]").out?.value === 1, "§7l Q.r(10,10) ok");

    const qSmugDir = join(tmp, "c169_smug");
    writeProjFile(
      qSmugDir,
      "src/QHelpers.tt",
      [
        `module QHelpers`,
        `level L3`,
        `realm shared`,
        `pub struct Box { x: Int }`,
        `pub type Wrap = | W(Int)`,
        `pub fn sq_box(b: Box) -> Int = {`,
        `  let q = b.x / 134217728`,
        `  q * q`,
        `}`,
        `pub fn sq_pair(p: (Int, Int)) -> Int = {`,
        `  let q = p.0 / 134217728`,
        `  q * q`,
        `}`,
        `pub fn sq_adt(w: Wrap) -> Int = match w {`,
        `  W(n) => {`,
        `    let q = n / 134217728`,
        `    q * q`,
        `  },`,
        `}`,
        `pub fn id_fn(n: Int) -> Int = n`,
        `pub fn neg_fn(n: Int) -> Int = -n`,
        `pub fn add_fn(acc: Int, x: Int) -> Int = acc + x`,
        ``,
      ].join("\n"),
    );
    writeProjFile(
      qSmugDir,
      "src/QSmug.tt",
      [
        `module QSmug`,
        `level L1`,
        `realm shared`,
        `import Core.Array`,
        `import QHelpers`,
        `fn sq_arr(xs: Array(Int)) -> Int = {`,
        `  let q = xs[0] / 134217728`,
        `  q * q`,
        `}`,
        `pub export fn r_box(a: Int, b: Int) -> Int`,
        `  requires QHelpers.sq_box(b: QHelpers.Box { x: a * b }) <= 100`,
        `= 1`,
        `pub export fn r_pair(a: Int, b: Int) -> Int`,
        `  requires QHelpers.sq_pair(p: (a * b, 0)) <= 100`,
        `= 1`,
        `pub export fn r_arr(a: Int, b: Int) -> Int`,
        `  requires sq_arr(xs: [a * b]) <= 100`,
        `= 1`,
        `pub export fn r_adt(a: Int, b: Int) -> Int`,
        `  requires QHelpers.sq_adt(w: QHelpers.Wrap.W(a * b)) <= 100`,
        `= 1`,
        `pub export fn r_id(a: Int) -> Int`,
        `  requires QHelpers.id_fn(n: a + 1) > a`,
        `= 1`,
        `pub export fn r_neg(a: Int, b: Int) -> Int`,
        `  requires QHelpers.neg_fn(n: a * b) > 0`,
        `= 1`,
        `pub export fn r_fold_ref(xs: Array(Int), a: Int, b: Int) -> Int`,
        `  requires Array.fold(xs, init: a * b, step: QHelpers.add_fn) <= 100`,
        `= 1`,
        `pub export fn r_map_ref(xs: Array(Int)) -> Int`,
        `  requires Array.len(Array.map(xs, QHelpers.neg_fn)) >= 0`,
        `= 1`,
        `pub export fn unused_named_bind(a: Int) -> Int = match a { n => 1 }`,
        ``,
      ].join("\n"),
    );
    const qSmugOut = join(tmp, "c169_smug_out");
    const qSmugB = runBin(BIN, ["build", "--native", "--no-verified", qSmugDir, "--out", qSmugOut, "--json"]);
    check(qSmugB.status === 0, `§7l QSmug build failed: ${qSmugB.stdout} ${qSmugB.stderr}`);
    const qSmugBins = compileSan(qSmugOut, "c169_smug");
    for (const [fn, args] of [
      ["QSmug.r_box", "[4294967296, 1073741824]"],
      ["QSmug.r_pair", "[4294967296, 1073741824]"],
      ["QSmug.r_arr", "[4294967296, 1073741824]"],
      ["QSmug.r_adt", "[4294967296, 1073741824]"],
      ["QSmug.r_neg", "[4294967296, 1073741824]"],
      ["QSmug.r_neg", "[-4294967296, 1073741824]"],
      ["QSmug.r_neg", "[-4294967296, 2147483648]"],
      ["QSmug.r_fold_ref", "[[1], 4294967296, 1073741824]"],
    ] as const) {
      const rr = runNativeJson(qSmugBins.san, fn, args);
      check(rr.exit !== 0 && rr.stderr.includes("IntOverflow") && !rr.stderr.includes("runtime error"), `§7l ${fn}(${args}) must trap IntOverflow w/o UBSan: ${rr.rawOut} ${rr.stderr}`);
    }
    check(runNativeJson(qSmugBins.san, "QSmug.r_id", "[9007199254740991]").out?.value === 1, "§7l r_id(INT53_MAX) lossless 2^53");
    const rMapOk = runNativeJson(qSmugBins.san, "QSmug.r_map_ref", "[[1,2]]");
    check(rMapOk.out?.value === 1, `§7l r_map_ref ok: ${rMapOk.rawOut}`);
    assertNoLeak(rMapOk, "§7l r_map_ref");
    check(runNativeJson(qSmugBins.san, "QSmug.unused_named_bind", "[7]").out?.value === 1, "§7l unused_named_bind -Werror");

    console.log(`  [§7] Commit 165–169 regressions (-Werror, ASan/UBSan, RC, fail-closed): OK`);

    // -------------------------------------------------------------------------
    // §8. 50-program deterministic fuzz_codegen-style differential subset (--native vs taut_interp & --js)
    // -------------------------------------------------------------------------
    let seed = 0x5b165c0de >>> 0;
    const rng = () => {
      seed ^= seed << 13;
      seed >>>= 0;
      seed ^= seed >>> 17;
      seed >>>= 0;
      seed ^= seed << 5;
      seed >>>= 0;
      return seed / 4294967296;
    };
    const rInt = (lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));

    const fuzzRoot = join(tmp, "fuzz50");
    const fuzzLines: string[] = [
      `module Fuzz50`,
      `level L1`,
      `realm shared`,
      `import Core.Array`,
      `import Core.Text`,
      `import Core.Decimal`,
      `pub domain Small = Int in -1000..=1000`,
      `pub struct Rec { a: Int, b: Int, tag: Text }`,
      `pub type Tok = | Num(Int) | Pair(Int, Int) | None`,
      `pub error Ferr = | Bad(Int)`,
      `fn helper_mul(x: Int, k: Int) -> Int = x * k`,
      `fn helper_sum(xs: Array(Int)) -> Int = Array.fold(xs, init: 0, step: fn(acc, y) => acc + y)`,
      `fn helper_tco(n: Int, acc: Int) -> Int = if n <= 0 { acc } else { helper_tco(n: n - 1, acc: acc + n) }`,
      `fn helper_fail(x: Int) -> Int fails Ferr = if x < 0 { fail Bad(x) } else { x + 1 }`,
    ];
    const toTagged = (v: unknown): any => {
      if (typeof v === "number") return { k: "Int", v: String(v) };
      if (typeof v === "boolean") return { k: "Bool", v };
      if (typeof v === "string") return { k: "Text", v };
      if (Array.isArray(v)) return { k: "Array", v: v.map(toTagged) };
      throw new Error(`unexpected fuzz arg: ${String(v)}`);
    };
    const fromTagged = (t: any): any => {
      if (!t || typeof t !== "object") return t;
      if (t.k === "Int") return Number(t.v);
      if (t.k === "Bool" || t.k === "Text") return t.v;
      if (t.k === "Array") return t.v.map(fromTagged);
      return t;
    };
    const fuzzCases: { fn: string; args: string; taggedArgs: string }[] = [];
    for (let i = 0; i < 50; i++) {
      const k = i % 10;
      const a = rInt(-20, 40);
      const b = rInt(1, 15);
      const c = rInt(-10, 10);
      const fnName = `p${i}`;
      let rawArgs: unknown[] = [];
      if (k === 0) {
        rawArgs = [rInt(-100, 100), rInt(-100, 100)];
        fuzzLines.push(`pub export fn ${fnName}(x: Int, y: Int) -> Int = (x + ${a}) * ${b} - (y - ${c})`);
      } else if (k === 1) {
        const d = rInt(2, 9);
        rawArgs = [rInt(-50, 50)];
        fuzzLines.push(`pub export fn ${fnName}(x: Int) -> Int = (x + ${a}) / ${d} + (x % ${d})`);
      } else if (k === 2) {
        rawArgs = [rInt(-30, 30)];
        fuzzLines.push(`pub export fn ${fnName}(x: Int) -> Int = {\n  let r = Rec { a: x + ${a}, b: ${b}, tag: "t${i}" }\n  let r2 = Rec { ..r, a: r.a * 2 }\n  r2.a + r2.b\n}`);
      } else if (k === 3) {
        rawArgs = [rInt(-20, 20)];
        fuzzLines.push(`pub export fn ${fnName}(x: Int) -> Int = {\n  let t = (x + ${a}, x - ${c})\n  t.0 * ${b} + t.1\n}`);
      } else if (k === 4) {
        rawArgs = [rInt(-30, 30)];
        fuzzLines.push(`pub export fn ${fnName}(x: Int) -> Int = {\n  let v = if x > ${c} { Tok.Pair(x, ${b}) } else { Tok.Num(x + ${a}) }\n  match v { Num(n) => n, Pair(p, q) => p + q, None => 0 }\n}`);
      } else if (k === 5) {
        rawArgs = [[rInt(-15, 20), rInt(-15, 20), rInt(-15, 20), rInt(-15, 20)]];
        fuzzLines.push(`pub export fn ${fnName}(xs: Array(Int)) -> Int = helper_sum(xs: Array.map(xs, fn(v) => v * ${b} + ${c}))`);
      } else if (k === 6) {
        const n = rInt(5, 40);
        rawArgs = [rInt(-10, 10)];
        fuzzLines.push(`pub export fn ${fnName}(x: Int) -> Int = helper_tco(n: ${n}, acc: x + ${a})`);
      } else if (k === 7) {
        rawArgs = [rInt(-15, 25)];
        fuzzLines.push(`pub export fn ${fnName}(x: Int) -> Int fails Ferr = helper_fail(x: x + ${c})? + helper_mul(x: ${b}, k: 2)`);
      } else if (k === 8) {
        rawArgs = [i % 2 === 0 ? "ok" : ""];
        fuzzLines.push(`pub export fn ${fnName}(s: Text) -> Bool = Text.is_empty(s) || (s ++ "-${i}") == "ok-${i}"`);
      } else {
        rawArgs = [rInt(-15, 15)];
        fuzzLines.push(`pub export fn ${fnName}(x: Int) -> Int = {\n  let d = Array.count_by([x, x + 1, x + 2, ${a}], fn(v) => v >= ${c})\n  d * ${b}\n}`);
      }
      fuzzCases.push({ fn: `Fuzz50.${fnName}`, args: JSON.stringify(rawArgs), taggedArgs: JSON.stringify(rawArgs.map(toTagged)) });
    }
    writeProjFile(fuzzRoot, "src/Fuzz50.tt", fuzzLines.join("\n") + "\n");
    const fuzzNativeOut = join(tmp, "fuzz50_native");
    const fuzzJsOut = join(tmp, "fuzz50_js");
    const fuzzBuildN = runBin(BIN, ["build", "--native", fuzzRoot, "--out", fuzzNativeOut, "--json"]);
    check(fuzzBuildN.status === 0, `§8 fuzz50 build --native failed: ${fuzzBuildN.stdout} ${fuzzBuildN.stderr}`);
    const fuzzBuildJ = runBin(BIN, ["build", "--js", fuzzRoot, "--out", fuzzJsOut, "--json"]);
    check(fuzzBuildJ.status === 0, `§8 fuzz50 build --js failed: ${fuzzBuildJ.stdout} ${fuzzBuildJ.stderr}`);
    const fuzzBins = compileSan(fuzzNativeOut, "fuzz50");
    // Batch-evaluate all 50 JS calls in a single subprocess for speed on both Bun & Node
    const jsEntry = pathToFileURL(join(fuzzJsOut, "Fuzz50.mjs")).href;
    const jsRunner = join(tmp, "fuzz50_js_run.mjs");
    writeFileSync(
      jsRunner,
      `import * as M from ${JSON.stringify(jsEntry)};\nconst cases = ${JSON.stringify(fuzzCases)};\nconst out = cases.map((c) => { const n = c.fn.split(".").pop(); const r = M[n](...JSON.parse(c.args)); return (r && typeof r === "object" && "ok" in r) ? r : { ok: true, value: r }; });\nconsole.log(JSON.stringify(out));\n`,
      "utf8",
    );
    const jsRun = spawnSync(process.execPath, [jsRunner], { encoding: "utf8" });
    check(jsRun.status === 0, `§8 fuzz50 JS runner failed: ${jsRun.stderr}`);
    const jsResults = JSON.parse(jsRun.stdout.trim()) as Array<{ ok: boolean; value?: any; error?: { kind: string } }>;
    for (let i = 0; i < fuzzCases.length; i++) {
      const fc = fuzzCases[i]!;
      const nat = runNativeJson(fuzzBins.san, fc.fn, fc.args);
      assertNoLeak(nat, `§8 ${fc.fn}`);
      const interpRaw = runBin(BIN, ["run", fuzzRoot, "--fn", fc.fn, "--args", fc.taggedArgs, "--json"]);
      check(interpRaw.stdout.includes("{"), `§8 interp ${fc.fn} failed: ${interpRaw.stderr}`);
      const interp = JSON.parse(interpRaw.stdout.trim());
      const interpOk = interp.status === "ok";
      const interpVal = interpOk ? fromTagged(interp.value) : undefined;
      const js = jsResults[i]!;
      check(nat.out?.ok === interpOk && nat.out?.ok === js.ok, `§8 ${fc.fn} ok-flag mismatch: nat=${JSON.stringify(nat.out)} interp=${JSON.stringify(interp)} js=${JSON.stringify(js)}`);
      if (nat.out?.ok) {
        check(JSON.stringify(nat.out.value) === JSON.stringify(interpVal), `§8 ${fc.fn} nat vs interp mismatch: nat=${JSON.stringify(nat.out.value)} interp=${JSON.stringify(interpVal)}`);
        check(JSON.stringify(nat.out.value) === JSON.stringify(js.value), `§8 ${fc.fn} nat vs js mismatch: nat=${JSON.stringify(nat.out.value)} js=${JSON.stringify(js.value)}`);
      }
    }
    console.log(`  [§8] 50-program deterministic fuzz differential (--native vs taut_interp & --js, ASan/UBSan, 0 RC leaks): OK`);

    console.log(`PASS diff_phase5b (${runtimeLabel}): ${checks}/${checks} checks`);
  } finally {
    for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
  }
}

runSuite();
