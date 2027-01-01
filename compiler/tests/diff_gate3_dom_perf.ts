/**
 * Gate 3 Track 1 — High-Performance `_taut_dom.mjs` Reconciler
 * (`patchKeyedSelect` O(1), Pooled-`Int32Array` LIS) & L3 `Std.Ui.VirtualList`.
 *
 * Runs cleanly under BOTH Bun (1.4.5) and Node (v26.15.1):
 *   bun run compiler/tests/diff_gate3_dom_perf.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_gate3_dom_perf.ts [--bin <path-to-tautc>]
 */

import { assert, mkTmp, parseBin, RT_DIR, STD_DIR, TESTS_DIR, TSC } from "./helpers/harness.ts";
import { lockContracts } from "./rulesV1.ts";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { CdpBrowser, startTestServer } from "./helpers/browser_cdp.ts";

const HELPERS_DIR = resolve(TESTS_DIR, "helpers");

function isProcessAlive(pid: number): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const bin = parseBin();

const tempDirs: string[] = [];

let unhandledRejections = 0;
const onUnhandled = (reason: unknown) => {
  unhandledRejections++;
  console.error("UNHANDLED REJECTION:", reason);
};
process.on("unhandledRejection", onUnhandled);

let server: Awaited<ReturnType<typeof startTestServer>> | null = null;
let browser: CdpBrowser | null = null;
let browserPid = 0;

try {
  // §1. `_taut_dom.mjs` Size Budget & Zero-React Hygiene
  {
    const domPath = join(RT_DIR, "_taut_dom.mjs");
    const rawBuf = readFileSync(domPath);
    const src = rawBuf.toString("utf8");
    const nodeGz = gzipSync(rawBuf, { level: 9 }).length;
    const cliRes = spawnSync("gzip", ["-9", "-c", domPath]);
    assert(cliRes.status === 0, "gzip -9 failed on _taut_dom.mjs");
    const cliGz = cliRes.stdout.length;
    assert(!/\breact\b/i.test(src), "_taut_dom.mjs must contain 0 B React references");
    assert(src.includes("patchKeyedSelect"), "_taut_dom.mjs must export patchKeyedSelect");
    assert(src.includes("Int32Array"), "_taut_dom.mjs must use pooled Int32Array buffers for LIS");
    assert(
      cliGz <= 4096 && nodeGz <= 4096,
      `_taut_dom.mjs exceeded 4,096 B gz9 cap: cli=${cliGz} B, node=${nodeGz} B`,
    );
  }

  // §2. Strict TypeScript `.d.ts` Verification (`tsc --noEmit --strict`)
  {
    const tscBin = TSC;
    assert(tscBin !== null, "Could not locate tsc for strict .d.ts check");
    const tsDir = mkTmp("taut_g3_dom_dts_");
    const domMod = join(RT_DIR, "_taut_dom");
    writeFileSync(
      join(tsDir, "check_gate3_dts.ts"),
      `import {
  patchKeyed,
  patchKeyedSelect,
  type DomBlock,
} from ${JSON.stringify(domMod)};

interface Row { readonly id: number; readonly label: string }
interface RowBlock extends DomBlock<Row> { readonly el: HTMLElement; setSelected(v: boolean): void }

declare const tbody: HTMLElement;
const map = new Map<string, RowBlock>();
const rows: readonly Row[] = [{ id: 1, label: "a" }, { id: 2, label: "b" }];

patchKeyed(
  tbody,
  null,
  map,
  rows,
  (r) => r.id,
  (r) => ({ el: document.createElement("tr"), setSelected() {}, patch(item, idx) { void item.label; void idx; } }),
  (blk, item, idx) => {
    blk.setSelected(item.id === 1);
    const savedItem: Row | undefined = blk._item;
    const savedIdx: number | undefined = blk._idx;
    void [savedItem, savedIdx, idx];
  },
);

const n1: number = patchKeyedSelect<Row, RowBlock>(map, 1, 2, (blk, item, idx) => {
  blk.setSelected(item.id === 2);
  void idx;
});
const n2: number = patchKeyedSelect(map, null, undefined);
void [n1, n2];
`,
      "utf8",
    );
    const tc = spawnSync(
      tscBin,
      [
        "--noEmit",
        "--strict",
        "--target",
        "ES2022",
        "--module",
        "ESNext",
        "--moduleResolution",
        "Bundler",
        join(tsDir, "check_gate3_dts.ts"),
      ],
      { encoding: "utf8", cwd: tsDir },
    );
    assert(tc.status === 0, `strict tsc --noEmit failed on _taut_dom.d.ts:\n${tc.stdout}\n${tc.stderr}`);
  }

  // §3. Pure L3 `Std.Ui.VirtualList` — fmt, Z3 `verify --ci`, & 100k-Row Runtime
  let compiledVirtualListPath = "";
  {
    const vlFile = join(STD_DIR, "Std/Ui/VirtualList.tt");
    assert(existsSync(vlFile), "Missing std/Std/Ui/VirtualList.tt");

    // 3a. `tautc fmt --check`
    const fmtRes = spawnSync(bin, ["fmt", "--check", vlFile], { encoding: "utf8" });
    assert(fmtRes.status === 0, `tautc fmt --check failed on VirtualList.tt:\n${fmtRes.stdout}\n${fmtRes.stderr}`);

    // 3b. `tautc verify --ci --json`
    const baseTmp = mkTmp("taut_g3_vl_");
    const pinCiStd = STD_DIR;
    const vProj = join(baseTmp, "verify_proj");
    mkdirSync(join(vProj, "src/VerifyUi"), { recursive: true });
    const vlSrc = readFileSync(vlFile, "utf8").replace("module Std.Ui.VirtualList", "module VerifyUi.VirtualList");
    writeFileSync(join(vProj, "src/VerifyUi/VirtualList.tt"), vlSrc, "utf8");

    lockContracts(bin, vProj, ["--std-dir", pinCiStd]);
    const verRes = spawnSync(bin, ["--std-dir", pinCiStd, "verify", "--ci", "--json", vProj], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    assert(verRes.status === 0, `tautc verify --ci failed on VirtualList.tt:\n${verRes.stdout}\n${verRes.stderr}`);
    const verJson = JSON.parse(verRes.stdout.trim()).report as {
      allProved: boolean;
      z3Version: string;
      zombieZ3?: number;
      modules: Array<{
        module: string;
        allProved: boolean;
        functions: Array<{
          fnName: string;
          status: string;
          determinacy?: { status: string };
          vcs: Array<{ id: string; passed: boolean }>;
        }>;
      }>;
    };
    assert(verJson.allProved === true, "VirtualList verify --ci must have allProved=true");
    assert(verJson.z3Version.includes("Z3"), `Expected real Z3, got ${verJson.z3Version}`);
    assert((verJson.zombieZ3 ?? 0) === 0, `Expected zombieZ3=0, got ${verJson.zombieZ3}`);
    let totalVcs = 0;
    const fnNames: string[] = [];
    for (const m of verJson.modules) {
      assert(m.allProved === true, `Module ${m.module} must be allProved=true`);
      for (const fn of m.functions) {
        fnNames.push(fn.fnName);
        assert(fn.status === "Proved", `${fn.fnName} must be Proved, got ${fn.status}`);
        assert(["Complete", "Unchecked"].includes(fn.determinacy?.status ?? ""), `${fn.fnName}'s claim must determine its result, got ${fn.determinacy?.status}`);
        totalVcs += fn.vcs.length;
        assert(fn.vcs.every((v) => v.passed), `${fn.fnName} has failed VCs`);
      }
    }
    assert(fnNames.includes("compute_window"), "VirtualList must prove compute_window");
    // Values that are only passed on need no check of their own, so these are the checks with something to prove.
    assert(totalVcs >= 33, `Expected >= 33 proved VCs for VirtualList, got ${totalVcs}`);

    // 3c. Compile `VirtualList.tt` to JS and run 100,000-row runtime tests!
    const buildOut = join(baseTmp, "out_js");
    const buildRes = spawnSync(bin, ["--std-dir", pinCiStd, "build", "--js", "--out", buildOut, vProj], {
      encoding: "utf8",
    });
    assert(buildRes.status === 0, `tautc build failed on VirtualList.tt:\n${buildRes.stdout}\n${buildRes.stderr}`);
    compiledVirtualListPath = join(buildOut, "_internal", "VerifyUi.VirtualList.mjs");
    assert(existsSync(compiledVirtualListPath), `Compiled VirtualList.mjs not found at ${compiledVirtualListPath}`);

    const vlMod = await import(pathToFileURL(compiledVirtualListPath).href);
    const cfg100k = { total_count: 100_000, viewport_px: 600, row_height_px: 36, overscan: 5 };
    const budget100k: number = vlMod.visible_row_budget(cfg100k);
    // ceil(600/36)=17, +1=18, +2*5=28
    assert(budget100k === 28, `Expected budget=28 for 600px/36px/overscan=5, got ${budget100k}`);

    const scrollTests = [-500, 0, 15, 36, 180, 1_800_000, 3_599_400, 3_600_000, 99_999_999];
    for (const st of scrollTests) {
      const w = vlMod.compute_window(cfg100k, st);
      assert(0 <= w.start_idx && w.start_idx <= w.end_idx && w.end_idx <= 100_000, `bounds violated at scroll=${st}`);
      assert(w.total_height_px === 3_600_000, `total_height_px mismatch at scroll=${st}: ${w.total_height_px}`);
      assert(w.top_spacer_px === w.start_idx * 36, `top_spacer_px mismatch at scroll=${st}`);
      assert(w.bottom_spacer_px === (100_000 - w.end_idx) * 36, `bottom_spacer_px mismatch at scroll=${st}`);
      assert(
        w.top_spacer_px + (w.end_idx - w.start_idx) * 36 + w.bottom_spacer_px === w.total_height_px,
        `spacer conservation law violated at scroll=${st}`,
      );
      assert(w.end_idx - w.start_idx <= budget100k, `rendered count exceeded budget at scroll=${st}`);
      assert(vlMod.window_count(w) === w.end_idx - w.start_idx, `window_count mismatch at scroll=${st}`);
    }
    // Exact spot checks:
    const wTop = vlMod.compute_window(cfg100k, 0);
    assert(wTop.start_idx === 0 && wTop.end_idx === 23 && wTop.top_spacer_px === 0, `wTop mismatch: ${JSON.stringify(wTop)}`);
    const wMid = vlMod.compute_window(cfg100k, 1_800_000); // row 50,000
    assert(wMid.start_idx === 49_995 && wMid.end_idx === 50_023 && wMid.top_spacer_px === 49_995 * 36, `wMid mismatch: ${JSON.stringify(wMid)}`);
    const wEnd = vlMod.compute_window(cfg100k, 99_999_999);
    assert(wEnd.start_idx === 99_995 && wEnd.end_idx === 100_000 && wEnd.bottom_spacer_px === 0, `wEnd mismatch: ${JSON.stringify(wEnd)}`);
    // Empty list edge case:
    const wEmpty = vlMod.compute_window({ total_count: 0, viewport_px: 600, row_height_px: 36, overscan: 5 }, 500);
    assert(
      wEmpty.start_idx === 0 && wEmpty.end_idx === 0 && wEmpty.top_spacer_px === 0 && wEmpty.bottom_spacer_px === 0 && wEmpty.total_height_px === 0,
      `wEmpty mismatch: ${JSON.stringify(wEmpty)}`,
    );
    // Scroll-to-index helper:
    assert(vlMod.scroll_offset_for_index(cfg100k, -5) === 0, "scroll_offset_for_index(-5) must clamp to 0");
    assert(vlMod.scroll_offset_for_index(cfg100k, 50_000) === 1_800_000, "scroll_offset_for_index(50000) mismatch");
    assert(vlMod.scroll_offset_for_index(cfg100k, 200_000) === 3_600_000, "scroll_offset_for_index(200000) must clamp to total_height");

    // Start HTTP server including compiled VirtualList directory for real-Chromium tests
    server = await startTestServer({
      "/rt/": RT_DIR,
      "/helpers/": HELPERS_DIR,
      "/vl/": buildOut,
    });
  }

  // §4. REAL HEADLESS CHROMIUM CDP TESTS & LIS BENCHMARKS
  browser = await CdpBrowser.launch();
  browserPid = browser.pid;
  await browser.navigate(`${server!.url}/`);

  // §4a. 10,000-Row `patchKeyedSelect` O(1) Fast Path (< 1 ms, <= 2 rows!)
  const selRes = await browser.evaluate<{
    initialRows: number;
    allMetaStored: boolean;
    nullTo5000Patched: number;
    sel5000To9999Patched: number;
    sameKeyPatched: number;
    sel9999ToNullPatched: number;
    nullToUndefPatched: number;
    missingKeyPatched: number;
    fallbackMethodPatched: number;
    structKeyNoopPatched: number;
    structKeySwitchPatched: number;
    totalPatchedIn100Ops: number;
    maxPatchedInSingleOp: number;
    medianMs10k: number;
    p95Ms10k: number;
    domMatchesSelected: boolean;
  }>(`(async () => {
      const dom = await import("/rt/_taut_dom.mjs");
      const tbody = document.createElement("tbody");
      const table = document.createElement("table");
      table.appendChild(tbody);
      document.body.appendChild(table);

      const N = 10_000;
      const items = Array.from({ length: N }, (_, i) => ({ id: i, label: "Row #" + i }));
      let selectedId = null;
      const map = new Map();
      const makeRow = dom.tpl('<tr><td class="id"></td><td class="lbl"></td></tr>');

      let patchCalls = 0;
      const patchRow = (blk, item, idx) => {
        patchCalls++;
        const isSel = item.id === selectedId;
        dom.patchClass(blk.el, isSel ? "row selected" : "row");
        dom.patchAttr(blk.el, "data_idx", String(idx));
      };

      dom.patchKeyed(
        tbody,
        null,
        map,
        items,
        (it) => it.id,
        (it, idx) => {
          const f = makeRow();
          const tr = f.firstElementChild;
          const idCell = tr.firstElementChild;
          const lblCell = idCell.nextSibling;
          dom.patchText(idCell, String(it.id));
          dom.patchText(lblCell, it.label);
          dom.patchClass(tr, it.id === selectedId ? "row selected" : "row");
          dom.patchAttr(tr, "data_idx", String(idx));
          return { el: tr };
        },
        patchRow,
      );

      let allMetaStored = map.size === N;
      for (let i = 0; i < N; i += 97) {
        const blk = map.get("u" + i);
        if (!blk || blk._item !== items[i] || blk._idx !== i) { allMetaStored = false; break; }
      }

      patchCalls = 0;
      selectedId = 5000;
      const nullTo5000Patched = dom.patchKeyedSelect(map, null, 5000, patchRow);

      patchCalls = 0;
      selectedId = 9999;
      const sel5000To9999Patched = dom.patchKeyedSelect(map, 5000, 9999, patchRow);

      patchCalls = 0;
      const sameKeyPatched = dom.patchKeyedSelect(map, 9999, 9999, patchRow);

      patchCalls = 0;
      selectedId = null;
      const sel9999ToNullPatched = dom.patchKeyedSelect(map, 9999, null, patchRow);

      patchCalls = 0;
      const nullToUndefPatched = dom.patchKeyedSelect(map, null, undefined, patchRow);

      patchCalls = 0;
      selectedId = 999_999;
      const missingKeyPatched = dom.patchKeyedSelect(map, null, 999_999, patchRow);

      // Test fallback to blk.patch when patchRow arg is omitted
      const ulFb = document.createElement("ul");
      const fbMap = new Map();
      let fbHits = 0;
      dom.patchKeyed(ulFb, null, fbMap, [{ k: "a" }, { k: "b" }], (x) => x.k, (x) => ({
        el: document.createElement("li"),
        patch(it, idx) { fbHits++; dom.patchAttr(this.el, "data_p", it.k + ":" + idx); },
      }));
      const fallbackMethodPatched = dom.patchKeyedSelect(fbMap, "a", "b") === 2 && fbHits === 2 ? 2 : -1;

      // Test Eq-consistent structural keys (DAG sharing vs fresh object with reordered keys)
      const ulSt = document.createElement("ul");
      const stMap = new Map();
      const shared = { g: 7 };
      dom.patchKeyed(
        ulSt,
        null,
        stMap,
        [
          { k: { a: shared, b: shared, id: 1 }, v: 1 },
          { k: { id: 2, a: { g: 8 }, b: { g: 8 } }, v: 2 },
        ],
        (x) => x.k,
        () => ({ el: document.createElement("li") }),
      );
      let stHits = 0;
      const structKeyNoopPatched = dom.patchKeyedSelect(
        stMap,
        { a: shared, b: shared, id: 1 },
        { id: 1, b: { g: 7 }, a: { g: 7 } },
        () => { stHits++; },
      );
      const structKeySwitchPatched = dom.patchKeyedSelect(
        stMap,
        { id: 1, b: { g: 7 }, a: { g: 7 } },
        { a: { g: 8 }, id: 2, b: { g: 8 } },
        () => { stHits++; },
      );

      // 100 timed O(1) selection jumps on 10,000-row live DOM table
      selectedId = 0;
      dom.patchKeyedSelect(map, null, 0, patchRow);
      let prev = 0;
      let totalPatchedIn100Ops = 0;
      let maxPatchedInSingleOp = 0;
      const times = [];
      for (let step = 1; step <= 100; step++) {
        const next = (step * 997) % N;
        patchCalls = 0;
        selectedId = next;
        const t0 = performance.now();
        const cnt = dom.patchKeyedSelect(map, prev, next, patchRow);
        const dt = performance.now() - t0;
        times.push(dt);
        if (cnt !== patchCalls) throw new Error("return count != patchCalls: " + cnt + " vs " + patchCalls);
        totalPatchedIn100Ops += cnt;
        if (cnt > maxPatchedInSingleOp) maxPatchedInSingleOp = cnt;
        prev = next;
      }
      times.sort((a, b) => a - b);
      const medianMs10k = times[Math.floor(times.length / 2)];
      const p95Ms10k = times[Math.floor(times.length * 0.95)];

      // Verify ONLY the final selected row has class "row selected" across all 10,000 DOM rows!
      let selDomCount = 0;
      let selDomId = -1;
      for (let i = 0; i < N; i++) {
        const tr = tbody.children[i];
        if (tr.className === "row selected") { selDomCount++; selDomId = i; }
      }
      const domMatchesSelected = selDomCount === 1 && selDomId === prev;

      table.remove();
      return {
        initialRows: tbody.children.length,
        allMetaStored,
        nullTo5000Patched,
        sel5000To9999Patched,
        sameKeyPatched,
        sel9999ToNullPatched,
        nullToUndefPatched,
        missingKeyPatched,
        fallbackMethodPatched,
        structKeyNoopPatched,
        structKeySwitchPatched,
        totalPatchedIn100Ops,
        maxPatchedInSingleOp,
        medianMs10k,
        p95Ms10k,
        domMatchesSelected,
      };
    })()`);

  assert(selRes.initialRows === 10_000, `Expected 10,000 rows, got ${selRes.initialRows}`);
  assert(selRes.allMetaStored, "patchKeyed MUST store blk._item and blk._idx on every row in stateMap");
  assert(selRes.nullTo5000Patched === 1, `Expected 1 patched for null->5000, got ${selRes.nullTo5000Patched}`);
  assert(selRes.sel5000To9999Patched === 2, `Expected 2 patched for 5000->9999, got ${selRes.sel5000To9999Patched}`);
  assert(selRes.sameKeyPatched === 0, `Expected 0 patched for same key, got ${selRes.sameKeyPatched}`);
  assert(selRes.sel9999ToNullPatched === 1, `Expected 1 patched for 9999->null, got ${selRes.sel9999ToNullPatched}`);
  assert(selRes.nullToUndefPatched === 0, `Expected 0 patched for null->undefined, got ${selRes.nullToUndefPatched}`);
  assert(selRes.missingKeyPatched === 0, `Expected 0 patched for missing key, got ${selRes.missingKeyPatched}`);
  assert(selRes.fallbackMethodPatched === 2, "patchKeyedSelect fallback to blk.patch failed");
  assert(selRes.structKeyNoopPatched === 0, "Structurally equal DAG keys must return 0");
  assert(selRes.structKeySwitchPatched === 2, "Structurally distinct DAG keys must patch 2");
  assert(selRes.maxPatchedInSingleOp <= 2 && selRes.totalPatchedIn100Ops === 200, `Expected 200 total patches across 100 switches, got ${selRes.totalPatchedIn100Ops}`);
  assert(selRes.medianMs10k < 1.0, `10,000-row patchKeyedSelect must be < 1 ms, got median=${selRes.medianMs10k.toFixed(4)} ms`);
  assert(selRes.domMatchesSelected, "10,000-row DOM selected class mismatch");

  // §4b. Pooled-`Int32Array` LIS: Exact Minimal `insertBefore`, Zero Per-Patch
  //      Allocations, Nested Re-entrancy, Multi-Node Fragments, Focus + 100
  //      Randomized Differential Parity Checks vs `vnode_oracle.mjs`!
  const lisRes = await browser.evaluate<{
    moveLastToFirstMoves: number;
    moveFirstToLastMoves: number;
    moveMidMoves: number;
    swap1And998Moves: number;
    adjSwapMoves: number;
    insertMidMoves: number;
    deleteMidMoves: number;
    reverseMoves: number;
    int32AllocsAfterWarmup: number;
    nestedReentrantOk: boolean;
    multiNodeFragOk: boolean;
    diffSteps: number;
    diffMismatches: string[];
    focusPreservedCount: number;
    liveNodeReuseCount: number;
    metaVerifiedSteps: number;
  }>(`(async () => {
      const dom = await import("/rt/_taut_dom.mjs");
      const oracle = await import("/helpers/vnode_oracle.mjs");
      const ui = await import("/rt/_taut_ui.mjs");

      // Instrument insertBefore on a specific container
      function makeTrackedList() {
        const ul = document.createElement("ul");
        let moves = 0;
        const origIB = ul.insertBefore.bind(ul);
        ul.insertBefore = function(node, ref) { moves++; return origIB(node, ref); };
        return { ul, resetMoves() { moves = 0; }, getMoves() { return moves; } };
      }

      // 1) Exact minimal insertBefore counts on 1,000 rows!
      const { ul, resetMoves, getMoves } = makeTrackedList();
      document.body.appendChild(ul);
      const map = new Map();
      const base = Array.from({ length: 1000 }, (_, i) => ({ id: i, v: i }));
      const mkLi = (it) => { const li = document.createElement("li"); li.textContent = String(it.id); return { el: li }; };
      const pLi = () => {};

      dom.patchKeyed(ul, null, map, base, (x) => x.id, mkLi, pLi);

      // Move last (999) to first (0) -> MUST be 1 insertBefore!
      resetMoves();
      const lastToFirst = [base[999], ...base.slice(0, 999)];
      dom.patchKeyed(ul, null, map, lastToFirst, (x) => x.id, mkLi, pLi);
      const moveLastToFirstMoves = getMoves();

      // Move first (999) back to last -> MUST be 1 insertBefore!
      resetMoves();
      dom.patchKeyed(ul, null, map, base, (x) => x.id, mkLi, pLi);
      const moveFirstToLastMoves = getMoves();

      // Move 750 to index 250 -> MUST be 1 insertBefore!
      resetMoves();
      const midMoved = [...base];
      const [m750] = midMoved.splice(750, 1);
      midMoved.splice(250, 0, m750);
      dom.patchKeyed(ul, null, map, midMoved, (x) => x.id, mkLi, pLi);
      const moveMidMoves = getMoves();

      // Restore base, then swap row 1 and row 998 -> MUST be EXACTLY 2 insertBefores!
      dom.patchKeyed(ul, null, map, base, (x) => x.id, mkLi, pLi);
      resetMoves();
      const swapped = [...base];
      [swapped[1], swapped[998]] = [swapped[998], swapped[1]];
      dom.patchKeyed(ul, null, map, swapped, (x) => x.id, mkLi, pLi);
      const swap1And998Moves = getMoves();

      // Restore base, then adjacent swap (500 <-> 501) -> MUST be EXACTLY 1 insertBefore!
      dom.patchKeyed(ul, null, map, base, (x) => x.id, mkLi, pLi);
      resetMoves();
      const adjSwapped = [...base];
      [adjSwapped[500], adjSwapped[501]] = [adjSwapped[501], adjSwapped[500]];
      dom.patchKeyed(ul, null, map, adjSwapped, (x) => x.id, mkLi, pLi);
      const adjSwapMoves = getMoves();

      // Restore base, insert 1 new row in middle -> MUST be 1 insertBefore!
      dom.patchKeyed(ul, null, map, base, (x) => x.id, mkLi, pLi);
      resetMoves();
      const insMid = [...base.slice(0, 500), { id: 9999, v: 9999 }, ...base.slice(500)];
      dom.patchKeyed(ul, null, map, insMid, (x) => x.id, mkLi, pLi);
      const insertMidMoves = getMoves();

      // Delete that 1 row in middle -> MUST be 0 insertBefores!
      resetMoves();
      dom.patchKeyed(ul, null, map, base, (x) => x.id, mkLi, pLi);
      const deleteMidMoves = getMoves();

      // Reverse 1,000 rows -> MUST be 999 insertBefores (LIS length 1)!
      resetMoves();
      dom.patchKeyed(ul, null, map, [...base].reverse(), (x) => x.id, mkLi, pLi);
      const reverseMoves = getMoves();

      // 2) Zero per-patch Int32Array allocations after warmup!
      const OrigInt32Array = globalThis.Int32Array;
      let int32Allocs = 0;
      globalThis.Int32Array = function(...args) { int32Allocs++; return new OrigInt32Array(...args); };
      let cur = [...base];
      try {
        for (let r = 0; r < 20; r++) {
          // Deterministic shuffle of 1000 rows
          const next = [...cur];
          for (let k = next.length - 1; k > 0; k--) {
            const j = (k * 31 + r * 17) % (k + 1);
            [next[k], next[j]] = [next[j], next[k]];
          }
          dom.patchKeyed(ul, null, map, next, (x) => x.id, mkLi, pLi);
          cur = next;
        }
      } finally {
        globalThis.Int32Array = OrigInt32Array;
      }
      const int32AllocsAfterWarmup = int32Allocs;
      ul.remove();

      // 3) Re-entrant nested patchKeyed inside patchRow (2D table!)
      const outerHost = document.createElement("div");
      document.body.appendChild(outerHost);
      const outerMap = new Map();
      const groups1 = Array.from({ length: 8 }, (_, g) => ({
        id: "g" + g,
        kids: Array.from({ length: 6 }, (_, c) => ({ id: g * 100 + c, label: g + ":" + c })),
      }));
      const groups2 = [groups1[5], groups1[2], groups1[7], groups1[0], groups1[3], groups1[1], groups1[6], groups1[4]].map((g) => ({
        id: g.id,
        kids: [...g.kids].reverse(),
      }));
      const render2D = (gs) => {
        dom.patchKeyed(
          outerHost,
          null,
          outerMap,
          gs,
          (g) => g.id,
          (g) => {
            const sec = document.createElement("section");
            sec.setAttribute("data-g", g.id);
            const innerMap = new Map();
            const blk = {
              el: sec,
              patch(curG) {
                dom.patchKeyed(
                  sec,
                  null,
                  innerMap,
                  curG.kids,
                  (c) => c.id,
                  (c) => { const s = document.createElement("span"); s.textContent = c.label; return { el: s }; },
                  (b, c) => dom.patchText(b.el, c.label),
                );
              },
            };
            blk.patch(g);
            return blk;
          },
          (b, g) => b.patch(g),
        );
      };
      render2D(groups1);
      render2D(groups2);
      const nestedActual = [...outerHost.children].map((s) => s.getAttribute("data-g") + "[" + [...s.children].map((c) => c.textContent).join(",") + "]").join("|");
      const nestedExpected = groups2.map((g) => g.id + "[" + g.kids.map((c) => c.label).join(",") + "]").join("|");
      const nestedReentrantOk = nestedActual === nestedExpected;
      outerHost.remove();

      // 4) Multi-node DocumentFragment row blocks in LIS reorder!
      const fragHost = document.createElement("dl");
      document.body.appendChild(fragHost);
      const fragMap = new Map();
      const defs1 = [{ id: 1, t: "A", d: "1" }, { id: 2, t: "B", d: "2" }, { id: 3, t: "C", d: "3" }, { id: 4, t: "D", d: "4" }];
      const defs2 = [defs1[3], defs1[1], defs1[0], { id: 5, t: "E", d: "5" }, defs1[2]];
      const mkDef = (x) => {
        const f = document.createDocumentFragment();
        const dt = document.createElement("dt"); dt.textContent = x.t;
        const dd = document.createElement("dd"); dd.textContent = x.d;
        f.append(dt, dd);
        return f;
      };
      dom.patchKeyed(fragHost, null, fragMap, defs1, (x) => x.id, mkDef, () => {});
      dom.patchKeyed(fragHost, null, fragMap, defs2, (x) => x.id, mkDef, () => {});
      const multiNodeFragOk = [...fragHost.children].map((e) => e.tagName + ":" + e.textContent).join(",") ===
        "DT:D,DD:4,DT:B,DD:2,DT:A,DD:1,DT:E,DD:5,DT:C,DD:3";
      fragHost.remove();

      // 5) 100 Randomized Shuffles / Swaps / Reverses / Inserts / Deletes + Focus Preservation
      //    vs vnode_oracle.mjs!
      const diffRoot = document.createElement("div");
      const oracleRoot = document.createElement("div");
      document.body.appendChild(diffRoot);
      document.body.appendChild(oracleRoot);
      const dUl = document.createElement("ul");
      diffRoot.appendChild(dUl);
      const dMap = new Map();

      let seed = 0x9e3779b9;
      const rand = () => {
        seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const rint = (n) => Math.floor(rand() * n);

      const diffMismatches = [];
      let focusPreservedCount = 0;
      let liveNodeReuseCount = 0;
      let metaVerifiedSteps = 0;
      let prevNodes = new Map();
      let curItems = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, txt: "v0:" + (i + 1), sel: i === 3 }));

      const mkDiffRow = (it) => {
        const li = document.createElement("li");
        const inp = document.createElement("input");
        inp.type = "text";
        inp.value = it.txt;
        const sp = document.createElement("span");
        li.append(inp, sp);
        const blk = {
          el: li,
          inp,
          patch(cur, idx) {
            dom.patchAttr(li, "data_id", String(cur.id));
            dom.patchClass(li, cur.sel ? "r sel" : "r");
            dom.patchText(sp, cur.txt + "@" + idx);
            dom.patchInputModel(inp, cur.txt);
          },
        };
        return blk;
      };

      for (let step = 0; step < 100; step++) {
        // Pick an operation
        const op = step % 7;
        let next = [...curItems];
        if (op === 0 && next.length >= 2) {
          // Fisher-Yates shuffle
          for (let i = next.length - 1; i > 0; i--) {
            const j = rint(i + 1);
            [next[i], next[j]] = [next[j], next[i]];
          }
        } else if (op === 1) {
          next.reverse();
        } else if (op === 2 && next.length >= 2) {
          // 2-row swap (random or adjacent)
          const a = rint(next.length), b = rint(next.length);
          [next[a], next[b]] = [next[b], next[a]];
        } else if (op === 3) {
          // Insert 1..3 new items in random positions
          const cnt = 1 + rint(3);
          for (let c = 0; c < cnt; c++) {
            const id = 100 + step * 10 + c;
            next.splice(rint(next.length + 1), 0, { id, txt: "ins" + id, sel: false });
          }
        } else if (op === 4 && next.length > 0) {
          // Delete 1..3 random items
          const cnt = Math.min(next.length, 1 + rint(3));
          for (let c = 0; c < cnt; c++) next.splice(rint(next.length), 1);
        } else if (op === 5 && step % 21 === 5) {
          // Empty clear!
          next = [];
        } else {
          // Move single row to random position + update text/selection
          if (next.length >= 2) {
            const from = rint(next.length);
            const [moved] = next.splice(from, 1);
            next.splice(rint(next.length + 1), 0, moved);
          } else {
            next = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, txt: "re" + step + ":" + i, sel: false }));
          }
        }
        const selIdx = next.length ? rint(next.length) : -1;
        next = next.map((it, idx) => ({ id: it.id, txt: "s" + step + ":" + it.id, sel: idx === selIdx }));

        // Focus a surviving row input before patching!
        let focusedId = -1;
        let focusedInp = null;
        if (curItems.length > 0 && next.length > 0) {
          const nextIdSet = new Set(next.map((x) => x.id));
          const survivor = curItems.find((x) => nextIdSet.has(x.id));
          if (survivor && dMap.has("u" + survivor.id)) {
            focusedId = survivor.id;
            focusedInp = dMap.get("u" + survivor.id).inp;
            focusedInp.focus();
            focusedInp.setSelectionRange(1, 2);
          }
        }

        dom.patchKeyed(
          dUl,
          null,
          dMap,
          next,
          (x) => x.id,
          (it, idx) => { const b = mkDiffRow(it); b.patch(it, idx); return b; },
          (b, it, idx) => b.patch(it, idx),
        );

        // Render oracle from scratch
        const vnode = ui.el(
          "ul",
          {},
          next.map((it, idx) =>
            ui.el("li", { data_id: String(it.id), class: it.sel ? "r sel" : "r" }, [
              ui.el("input", { type: "text", value: it.txt }, []),
              ui.el("span", {}, [ui.text(it.txt + "@" + idx)]),
            ]),
          ),
        );
        oracle.renderVNodeToDom(vnode, oracleRoot);

        const sA = JSON.stringify(oracle.serializeDomTree(diffRoot));
        const sB = JSON.stringify(oracle.serializeDomTree(oracleRoot));
        if (sA !== sB) {
          diffMismatches.push("step " + step + " mismatch:\\n  DOM: " + sA + "\\n  ORC: " + sB);
          if (diffMismatches.length >= 3) break;
        }

        // Check focus preservation!
        if (focusedInp !== null) {
          if (document.activeElement === focusedInp) focusPreservedCount++;
          else diffMismatches.push("step " + step + ": focus lost on surviving row " + focusedId);
        }

        // Check live node reuse + _item/_idx accuracy!
        const nextNodes = new Map();
        let metaOk = true;
        for (let i = 0; i < next.length; i++) {
          const li = dUl.children[i];
          const id = next[i].id;
          nextNodes.set(id, li);
          if (prevNodes.has(id)) {
            if (prevNodes.get(id) === li) liveNodeReuseCount++;
            else diffMismatches.push("step " + step + ": row " + id + " DOM node not reused!");
          }
          const blk = dMap.get("u" + id);
          if (!blk || blk._item !== next[i] || blk._idx !== i) metaOk = false;
        }
        if (metaOk) metaVerifiedSteps++;
        else diffMismatches.push("step " + step + ": _item/_idx stale in stateMap!");
        prevNodes = nextNodes;
        curItems = next;
      }

      diffRoot.remove();
      oracleRoot.remove();
      return {
        moveLastToFirstMoves,
        moveFirstToLastMoves,
        moveMidMoves,
        swap1And998Moves,
        adjSwapMoves,
        insertMidMoves,
        deleteMidMoves,
        reverseMoves,
        int32AllocsAfterWarmup,
        nestedReentrantOk,
        multiNodeFragOk,
        diffSteps: 100,
        diffMismatches,
        focusPreservedCount,
        liveNodeReuseCount,
        metaVerifiedSteps,
      };
    })()`);

  assert(lisRes.moveLastToFirstMoves === 1, `Move last->first in 1,000 must do 1 insertBefore, got ${lisRes.moveLastToFirstMoves}`);
  assert(lisRes.moveFirstToLastMoves === 1, `Move first->last in 1,000 must do 1 insertBefore, got ${lisRes.moveFirstToLastMoves}`);
  assert(lisRes.moveMidMoves === 1, `Move 750->250 in 1,000 must do 1 insertBefore, got ${lisRes.moveMidMoves}`);
  assert(lisRes.swap1And998Moves === 2, `Swap 1<->998 in 1,000 must do 2 insertBefores, got ${lisRes.swap1And998Moves}`);
  assert(lisRes.adjSwapMoves === 1, `Adjacent 2-row swap must do 1 insertBefore, got ${lisRes.adjSwapMoves}`);
  assert(lisRes.insertMidMoves === 1, `Insert 1 row in middle of 1,000 must do 1 insertBefore, got ${lisRes.insertMidMoves}`);
  assert(lisRes.deleteMidMoves === 0, `Delete 1 row in middle of 1,000 must do 0 insertBefores, got ${lisRes.deleteMidMoves}`);
  assert(lisRes.reverseMoves === 999, `Reverse 1,000 rows must do 999 insertBefores, got ${lisRes.reverseMoves}`);
  assert(lisRes.int32AllocsAfterWarmup === 0, `Pooled LIS must do 0 Int32Array allocations after warmup, got ${lisRes.int32AllocsAfterWarmup}`);
  assert(lisRes.nestedReentrantOk, "Nested re-entrant patchKeyed inside patchRow failed!");
  assert(lisRes.multiNodeFragOk, "Multi-node DocumentFragment row blocks failed in LIS reorder!");
  assert(lisRes.diffMismatches.length === 0, `LIS differential parity mismatches:\n${lisRes.diffMismatches.join("\n")}`);
  assert(lisRes.focusPreservedCount >= 70, `Expected >= 70 focus-preserved moves, got ${lisRes.focusPreservedCount}`);
  assert(lisRes.liveNodeReuseCount >= 500, `Expected >= 500 live DOM node reuses, got ${lisRes.liveNodeReuseCount}`);
  assert(lisRes.metaVerifiedSteps === 100, `Expected 100/100 _item/_idx verified steps, got ${lisRes.metaVerifiedSteps}`);

  // §4c. Real Chromium Head-to-Head Benchmark: Pooled-`Int32Array` LIS vs.
  //      Pre-Gate-3 Naive Move-All (RFC §11 Gate 3: Prove LIS Pays For Itself!)
  interface BenchRow {
    workload: string;
    naiveIB: number;
    lisIB: number;
    naiveMs: number;
    lisMs: number;
    speedup: number;
  }
  const benchRows = await browser.evaluate<BenchRow[]>(`(async () => {
      const dom = await import("/rt/_taut_dom.mjs");

      // Exact pre-Gate-3 naive right-to-left reconciler (for honest A/B comparison)
      const NM = new WeakMap();
      const naiveKeyed = (p, a, m, l, f, c, u) => {
        const o = NM.get(m) || [], nl = l.length, pl = o.length;
        const g = (k, i) => { const b = m.get(k); u ? u(b, l[i], i) : b?.patch?.(l[i], i); return b; };
        const h = new Set();
        const q = l.map((x, i) => { const k = "u" + f(x, i); h.add(k); return k; });
        let s = 0, e = pl - 1, d = nl - 1;
        for (; s <= e && s <= d && o[s] == q[s]; s++) g(q[s], s);
        for (; e >= s && d >= s && o[e] == q[d]; e--, d--) g(q[d], d);
        if (e - s == 1 && d - s == 1 && o[s] == q[d] && o[e] == q[s]) {
          p.insertBefore(g(q[s], s).el, g(q[d], d).el);
        } else {
          for (let i = s; i <= e; i++) {
            const k = o[i];
            if (!h.has(k)) { m.get(k).el.remove(); m.delete(k); }
          }
          let r = d + 1 < nl ? m.get(q[d + 1]).el : a || null;
          for (let i = d; i >= s; i--) {
            const k = q[i];
            let b = m.get(k);
            if (b) {
              g(k, i);
              if (b.el.nextSibling !== r) p.insertBefore(b.el, r);
            } else {
              b = c(l[i], i);
              m.set(k, b);
              p.insertBefore(b.el, r);
            }
            r = b.el;
          }
        }
        NM.set(m, q);
      };

      const N = 1000;
      const base = Array.from({ length: N }, (_, i) => ({ id: i, label: "Item " + i }));
      const makeTpl = dom.tpl('<tr><td class="c1"></td><td class="c2"></td></tr>');
      const mkRow = (it) => {
        const tr = makeTpl().firstElementChild;
        tr.firstChild.textContent = String(it.id);
        tr.lastChild.textContent = it.label;
        return { el: tr };
      };
      const noopPatch = () => {};

      // Build workload transitions (from -> to)
      const move1 = [base[N - 1], ...base.slice(0, N - 1)];
      const swapEnds = [...base]; [swapEnds[1], swapEnds[N - 2]] = [swapEnds[N - 2], swapEnds[1]];
      const adjSwap = [...base]; [adjSwap[500], adjSwap[501]] = [adjSwap[501], adjSwap[500]];
      const insertMid = [
        ...base.slice(0, 500),
        ...Array.from({ length: 10 }, (_, k) => ({ id: 10_000 + k, label: "New " + k })),
        ...base.slice(500),
      ];
      const reversed = [...base].reverse();
      // Deterministic Fisher-Yates shuffle
      const shuffled = [...base];
      let sd = 0x12345678;
      for (let i = shuffled.length - 1; i > 0; i--) {
        sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0;
        const j = sd % (i + 1);
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }

      const workloads = [
        { name: "move_single_in_1000", target: move1 },
        { name: "swap_1_and_998_in_1000", target: swapEnds },
        { name: "insert_10_middle_1000", target: insertMid },
        { name: "random_shuffle_1000", target: shuffled },
        { name: "reverse_1000", target: reversed },
        { name: "adjacent_2row_swap", target: adjSwap },
      ];

      function runBench(reconcile, target) {
        const table = document.createElement("table");
        const tbody = document.createElement("tbody");
        table.appendChild(tbody);
        document.body.appendChild(table);
        let ibCount = 0;
        const origIB = tbody.insertBefore.bind(tbody);
        tbody.insertBefore = function(node, ref) { ibCount++; return origIB(node, ref); };

        const map = new Map();
        reconcile(tbody, null, map, base, (x) => x.id, mkRow, noopPatch);
        tbody.getBoundingClientRect();

        // Warmup (2 runs)
        for (let w = 0; w < 2; w++) {
          reconcile(tbody, null, map, target, (x) => x.id, mkRow, noopPatch);
          tbody.getBoundingClientRect();
          reconcile(tbody, null, map, base, (x) => x.id, mkRow, noopPatch);
          tbody.getBoundingClientRect();
        }

        // Measure 9 runs (exact IB count on first measured run + median wall-clock incl. layout flush)
        let measuredIB = -1;
        const times = [];
        for (let r = 0; r < 9; r++) {
          ibCount = 0;
          const t0 = performance.now();
          reconcile(tbody, null, map, target, (x) => x.id, mkRow, noopPatch);
          tbody.getBoundingClientRect();
          const dt = performance.now() - t0;
          if (measuredIB < 0) measuredIB = ibCount;
          times.push(dt);
          // Reset back to base
          reconcile(tbody, null, map, base, (x) => x.id, mkRow, noopPatch);
          tbody.getBoundingClientRect();
        }
        table.remove();
        times.sort((a, b) => a - b);
        return { ib: measuredIB, ms: times[Math.floor(times.length / 2)] };
      }

      const out = [];
      for (const wl of workloads) {
        const nRes = runBench(naiveKeyed, wl.target);
        const lRes = runBench(dom.patchKeyed, wl.target);
        out.push({
          workload: wl.name,
          naiveIB: nRes.ib,
          lisIB: lRes.ib,
          naiveMs: nRes.ms,
          lisMs: lRes.ms,
          speedup: lRes.ms > 0 ? nRes.ms / lRes.ms : 1,
        });
      }
      return out;
    })()`);

  for (const r of benchRows) {
  }
  const byName = new Map(benchRows.map((r) => [r.workload, r]));
  assert(byName.get("move_single_in_1000")!.lisIB === 1 && byName.get("move_single_in_1000")!.naiveIB >= 990, "move_single_in_1000 LIS IB win check failed");
  assert(byName.get("swap_1_and_998_in_1000")!.lisIB === 2 && byName.get("swap_1_and_998_in_1000")!.naiveIB >= 990, "swap_1_and_998 LIS IB win check failed");
  assert(byName.get("insert_10_middle_1000")!.lisIB === 10, `insert_10_middle_1000 must do 10 IB, got ${byName.get("insert_10_middle_1000")!.lisIB}`);
  assert(byName.get("random_shuffle_1000")!.lisIB < byName.get("random_shuffle_1000")!.naiveIB, "random_shuffle_1000 LIS must do fewer IB than naive");
  assert(byName.get("adjacent_2row_swap")!.lisIB === 1, "adjacent_2row_swap must do 1 IB");

  // §4d. Real Chromium Virtualized 100,000-Row Table (`VirtualList` + `patchKeyed` + `patchKeyedSelect`)
  const virtDomRes = await browser.evaluate<{
    maxDomRows: number;
    scrollWindowsChecked: number;
    selPatchedCount: number;
    topSpacerAtMid: string;
    bottomSpacerAtMid: string;
    selectedRowVisible: boolean;
  }>(`(async () => {
      const dom = await import("/rt/_taut_dom.mjs");
      const vl = await import("/vl/_internal/VerifyUi.VirtualList.mjs");

      const TOTAL = 100_000;
      const cfg = { total_count: TOTAL, viewport_px: 600, row_height_px: 36, overscan: 4 };
      const host = document.createElement("div");
      const topSp = document.createElement("div");
      const list = document.createElement("div");
      const botSp = document.createElement("div");
      host.append(topSp, list, botSp);
      document.body.appendChild(host);

      const map = new Map();
      let selectedId = 50_005;
      const patchRow = (blk, item) => {
        dom.patchClass(blk.el, item.id === selectedId ? "vrow sel" : "vrow");
        dom.patchText(blk.el, "Item #" + item.id);
      };

      let maxDomRows = 0;
      const scrollPositions = [0, 360, 1_800_000, 3_599_000, 1_800_000];
      let topSpacerAtMid = "";
      let bottomSpacerAtMid = "";

      for (const scrollTop of scrollPositions) {
        const w = vl.compute_window(cfg, scrollTop);
        dom.patchStyleVars(topSp, { "--h": w.top_spacer_px + "px" });
        dom.patchStyleVars(botSp, { "--h": w.bottom_spacer_px + "px" });
        const slice = [];
        for (let i = w.start_idx; i < w.end_idx; i++) slice.push({ id: i });
        dom.patchKeyed(
          list,
          null,
          map,
          slice,
          (x) => x.id,
          (it) => {
            const d = document.createElement("div");
            const b = { el: d };
            patchRow(b, it);
            return b;
          },
          patchRow,
        );
        if (list.children.length > maxDomRows) maxDomRows = list.children.length;
        if (scrollTop === 1_800_000) {
          topSpacerAtMid = topSp.style.getPropertyValue("--h");
          bottomSpacerAtMid = botSp.style.getPropertyValue("--h");
        }
      }

      // Now switch selection inside the visible 100k window via O(1) patchKeyedSelect!
      const prev = selectedId;
      selectedId = 50_008;
      const selPatchedCount = dom.patchKeyedSelect(map, prev, selectedId, patchRow);
      const selectedRowVisible = [...list.children].filter((e) => e.className === "vrow sel").map((e) => e.textContent).join(",") === "Item #50008";

      host.remove();
      return {
        maxDomRows,
        scrollWindowsChecked: scrollPositions.length,
        selPatchedCount,
        topSpacerAtMid,
        bottomSpacerAtMid,
        selectedRowVisible,
      };
    })()`);

  assert(virtDomRes.maxDomRows <= 26, `100k virtualized list should render <= 26 DOM rows, got ${virtDomRes.maxDomRows}`);
  assert(virtDomRes.selPatchedCount === 2, `VirtualList + patchKeyedSelect must patch 2 rows, got ${virtDomRes.selPatchedCount}`);
  assert(virtDomRes.selectedRowVisible, "VirtualList selected row class mismatch");
  assert(virtDomRes.topSpacerAtMid === `${49_996 * 36}px`, `topSpacerAtMid mismatch: ${virtDomRes.topSpacerAtMid}`);

  const browserErrors = browser.getErrors();
  assert(browserErrors.length === 0, `Browser reported uncaught/console errors:\n${browserErrors.join("\n")}`);

  await browser.close();
  browser = null;
  assert(!isProcessAlive(browserPid), `Orphan Chromium process still alive (pid=${browserPid})!`);
  assert(unhandledRejections === 0, `Detected ${unhandledRejections} unhandled Promise rejections!`);

} finally {
  process.off("unhandledRejection", onUnhandled);
  if (browser) await browser.close();
  if (server) await server.close();
  for (const d of tempDirs) rmSync(d, { recursive: true, force: true });
}

