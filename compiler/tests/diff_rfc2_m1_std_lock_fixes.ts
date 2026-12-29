/**
 * RFC-0002 Milestone 1 Regression Suite (`diff_rfc2_m1_std_lock_fixes.ts`):
 *   §1. Opus P0-9 — `Core.Bytes` cross-representation equality in `_taut_runtime.mjs`
 *       (`_tautEq`, `_cEq`, `_cEqOp`): `TautBytes` / `Uint8Array` vs `{ data: [...] }`
 *       both direct and in compiled Taut modules (without breaking structs/arrays).
 *   §2. Opus P1-10 — `Std.Batch` canonical key encoding in `_taut_batch.mjs`:
 *       gzip-9 `<= 1,536 B`, distinct `NaN`/`+Infinity`/`-Infinity`/`-0`/`+0`/`null`
 *       (top-level & nested), `Uint8Array`/`TautBytes` vs `{ data: [...] }` dedup,
 *       compiled `Std.Batch` module & 0-leak check.
 *   §3. Opus P1-8 — `taut.lock` full-directory hashing (`pkg_lock.blood`):
 *       catches tamper of `runtime/x.js`, `runtime/helper.cjs`, root `helper_root.js`,
 *       `assets/data.json`, and newly added files (`LockfileMismatch`), while ignoring
 *       only `.git/`, `.blood/`, `node_modules/`, `dist/`, `.taut-cache/`, and root `taut.lock`.
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_m1_std_lock_fixes.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_m1_std_lock_fixes.ts --bin <path-to-tautc>
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const STD_DIR = resolve(REPO_ROOT, "std");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun
  ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
  : `Node ${process.version}`;

let passed = 0;
let failed = 0;
const tmpDirs: string[] = [];

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL (${ENGINE}): ${msg}`);
  }
}

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
}

function parseBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    }
  }
  if (!bin) {
    for (const cand of [
      resolve(__dirname, "../tautc"),
      resolve(__dirname, "../taut_driver"),
      resolve(__dirname, "../.blood/bin/tautc"),
    ]) {
      if (existsSync(cand)) {
        bin = cand;
        break;
      }
    }
  }
  if (!bin || !existsSync(bin)) {
    throw new Error("Missing --bin <path-to-tautc> (binary not found)");
  }
  return bin;
}

function runBin(bin: string, args: string[], cwd?: string) {
  const r = spawnSync(bin, args, {
    cwd: cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function collectStdFiles(root: string, dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === "manifest.json" || name === "build_manifest.ts" || name === ".keep") continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) collectStdFiles(root, p, out);
    else if (st.isFile()) out.push(relative(root, p).replace(/\\/g, "/"));
  }
}

function createLiveStdSidecar(baseTmp: string): string {
  const stdCopy = join(baseTmp, "std_live");
  cpSync(STD_DIR, stdCopy, { recursive: true });
  const rels: string[] = [];
  collectStdFiles(stdCopy, stdCopy, rels);
  rels.sort();
  const manifest = {
    format_version: 1,
    taut_spec_version: "3.4",
    files: rels.map((rel) => {
      const buf = readFileSync(join(stdCopy, rel));
      return {
        path: rel,
        sha256: createHash("sha256").update(buf).digest("hex"),
        bytes: buf.length,
      };
    }),
  };
  writeFileSync(join(stdCopy, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return stdCopy;
}

async function main(): Promise<void> {
  const bin = parseBin();
  console.log(`=== RFC-0002 M1 Std & Lockfile Fixes Suite (${ENGINE}, bin=${bin}) ===`);

  const baseTmp = mkTmp("taut_m1_fixes_");
  const liveStd = createLiveStdSidecar(baseTmp);

  try {
    // -------------------------------------------------------------------------
    // §1. Opus P0-9 — `Core.Bytes` cross-representation equality (`_tautEq`)
    // -------------------------------------------------------------------------
    {
      const rt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_runtime.mjs")).href);
      const bytesRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_bytes.mjs")).href);

      const tbAb = bytesRt.from_utf8("ab");
      const u8Ab = new Uint8Array([97, 98]);
      const objAb = { data: [97, 98] };
      const objAbU8 = { data: new Uint8Array([97, 98]) };

      // Direct _tautEq, _cEq, _cEqOp across all Bytes representations
      for (const [fnName, eq] of [
        ["_tautEq", rt._tautEq],
        ["_cEq", rt._cEq],
        ["_cEqOp", rt._cEqOp],
      ] as const) {
        check(eq(tbAb, objAb) === true, `§1 ${fnName}(TautBytes, {data:[...]}) must be true`);
        check(eq(objAb, tbAb) === true, `§1 ${fnName}({data:[...]}, TautBytes) must be true`);
        check(eq(tbAb, u8Ab) === true, `§1 ${fnName}(TautBytes, Uint8Array) must be true`);
        check(eq(u8Ab, objAb) === true, `§1 ${fnName}(Uint8Array, {data:[...]}) must be true`);
        check(eq(tbAb, objAbU8) === true, `§1 ${fnName}(TautBytes, {data:Uint8Array}) must be true`);
        check(eq(bytesRt.empty(), { data: [] }) === true, `§1 ${fnName}(EMPTY_BYTES, {data:[]}) must be true`);
        check(eq({ id: 7, payload: tbAb }, { id: 7, payload: objAb }) === true, `§1 ${fnName} nested struct with Bytes must be true`);

        // Mismatching lengths/contents/types MUST be false
        check(eq(tbAb, { data: [97, 99] }) === false, `§1 ${fnName} different byte value must be false`);
        check(eq(tbAb, { data: [97] }) === false, `§1 ${fnName} different length must be false`);
        check(eq(tbAb, [97, 98]) === false, `§1 ${fnName}(Bytes, raw Array) must be false`);
        check(eq(tbAb, { data: [97, 98], extra: 1 }) === false, `§1 ${fnName}(Bytes, extra-field struct) must be false`);
        check(eq(tbAb, { data: ["97", "98"] }) === false, `§1 ${fnName}(Bytes, string-array data) must be false`);
        check(eq({ a: 1, b: [2, 3] }, { a: 1, b: [2, 3] }) === true, `§1 ${fnName} regular struct must still be true`);
        check(eq({ a: 1, b: [2, 3] }, { a: 1, b: [2, 4] }) === false, `§1 ${fnName} differing regular struct must be false`);
      }

      // Compiled Taut program using live `_taut_runtime.mjs` comparing `Bytes` literal vs `Bytes.from_utf8`
      const proj = mkTmp("taut_m1_bytes_eq_");
      const outDir = join(proj, "out");
      writeProjFile(
        proj,
        "src/App/BytesEq.tt",
        `module App.BytesEq
level L3
realm shared

import Core.Bytes

pub struct Packet {
  id: Int,
  body: Core.Bytes.Bytes,
}

pub export fn cross_rep_checks() -> (Bool, Bool, Bool, Bool, Bool) = {
  let a = Core.Bytes.from_utf8(s: "ab")
  let b = Core.Bytes.Bytes { data: [97, 98] }
  let c = Core.Bytes.Bytes { data: [97, 99] }
  let e1 = Core.Bytes.empty()
  let e2 = Core.Bytes.Bytes { data: [] }
  let p1 = Packet { id: 1, body: a }
  let p2 = Packet { id: 1, body: b }
  (a == b, b == a, a == c, e1 == e2, p1 == p2)
}
`,
      );
      const bld = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "build", "--js", "--no-cache", proj, "--out", outDir]);
      check(bld.status === 0, `§1 BytesEq build failed: ${bld.stdout}\n${bld.stderr}`);
      cpSync(join(STD_DIR, "runtime/_taut_bytes.mjs"), join(outDir, "_taut_bytes.mjs"));
      const mod = await import(pathToFileURL(join(outDir, "App.BytesEq.mjs")).href + `?t=${Date.now()}`);
      const res = mod.cross_rep_checks();
      check(
        res.ok &&
          res.value[0] === true &&
          res.value[1] === true &&
          res.value[2] === false &&
          res.value[3] === true &&
          res.value[4] === true,
        `§1 compiled cross_rep_checks mismatch: ${JSON.stringify(res)}`,
      );

      console.log(`  [§1] P0-9 Core.Bytes cross-rep _tautEq/_cEq/_cEqOp + compiled Taut parity (${ENGINE}): OK`);
    }

    // -------------------------------------------------------------------------
    // §2. Opus P1-10 — `Std.Batch` canonical key encoding & gzip-9 budget
    // -------------------------------------------------------------------------
    {
      const batchMjs = join(STD_DIR, "runtime/_taut_batch.mjs");
      const batchBytes = readFileSync(batchMjs);
      const batchGz9 = gzipSync(batchBytes, { level: 9 }).length;
      check(
        batchGz9 <= 1536,
        `§2 _taut_batch.mjs gzip-9 ${batchGz9} B exceeds 1,536 B budget (raw=${batchBytes.length} B)`,
      );

      const batchRt = await import(pathToFileURL(batchMjs).href);
      const asyncRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_async.mjs")).href);
      const bytesRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_bytes.mjs")).href);

      const batchResult = await asyncRt.runAsync(async (root: any) => {
        const batchesSeen: unknown[][] = [];
        const bid = batchRt.mk(root, 64, 0, async (_fc: any, keys: unknown[]) => {
          batchesSeen.push(keys);
          return keys.map((_k, idx) => ({ ok: true, value: idx + 1 }));
        });

        // 1. All 6 top-level special floats/null in one batch window MUST NOT collapse!
        const specialTop: unknown[] = [NaN, Infinity, -Infinity, -0, 0, null];
        const rTop = await Promise.all(specialTop.map((k) => batchRt.req(root.signal, bid, k)));
        const topVals = rTop.map((x: any) => x.i?.value);
        const topOk =
          batchesSeen.length === 1 &&
          batchesSeen[0].length === 6 &&
          new Set(topVals).size === 6;

        // 2. Duplicate NaN + duplicate -0 + duplicate Infinity DO deduplicate properly
        const dupKeys: unknown[] = [NaN, NaN, -0, -0, Infinity, Infinity];
        const rDup = await Promise.all(dupKeys.map((k) => batchRt.req(root.signal, bid, k)));
        const dupOk =
          batchesSeen.length === 2 &&
          batchesSeen[1].length === 3 &&
          rDup[0].i.value === rDup[1].i.value &&
          rDup[2].i.value === rDup[3].i.value &&
          rDup[4].i.value === rDup[5].i.value &&
          new Set([rDup[0].i.value, rDup[2].i.value, rDup[4].i.value]).size === 3;

        // 3. Nested special floats inside objects & arrays MUST all stay distinct!
        const nestedFloats: unknown[] = [
          { f: NaN },
          { f: Infinity },
          { f: -Infinity },
          { f: -0 },
          { f: 0 },
          { f: null },
        ];
        const rNested = await Promise.all(nestedFloats.map((k) => batchRt.req(root.signal, bid, k)));
        const nestedOk =
          batchesSeen.length === 3 &&
          batchesSeen[2].length === 6 &&
          new Set(rNested.map((x: any) => x.i.value)).size === 6;

        // 4. Core.Bytes cross-rep keys (TautBytes vs Uint8Array vs { data: [...] }) MUST deduplicate!
        const tb = bytesRt.from_utf8("xy");
        const u8 = new Uint8Array([120, 121]);
        const objB = { data: [120, 121] };
        const extraB = { data: [120, 121], extra: 1 };
        const rBytes = await Promise.all([
          batchRt.req(root.signal, bid, tb),
          batchRt.req(root.signal, bid, u8),
          batchRt.req(root.signal, bid, objB),
          batchRt.req(root.signal, bid, extraB),
        ]);
        const bytesOk =
          batchesSeen.length === 4 &&
          batchesSeen[3].length === 2 &&
          rBytes[0].i.value === rBytes[1].i.value &&
          rBytes[0].i.value === rBytes[2].i.value &&
          rBytes[0].i.value !== rBytes[3].i.value;

        const st = batchRt.stats(bid);
        return { topOk, dupOk, nestedOk, bytesOk, st };
      });

      check(batchResult.topOk === true, `§2 top-level special floats collapsed in Batch: ${JSON.stringify(batchResult)}`);
      check(batchResult.dupOk === true, `§2 identical special floats failed to dedup in Batch: ${JSON.stringify(batchResult)}`);
      check(batchResult.nestedOk === true, `§2 nested special floats collapsed in Batch: ${JSON.stringify(batchResult)}`);
      check(batchResult.bytesOk === true, `§2 Bytes cross-rep keys failed to dedup (or collided with extra-field struct): ${JSON.stringify(batchResult)}`);

      const rtSt = batchRt.rtStats();
      check(
        rtSt[0] === 0 && rtSt[1] === 0 && rtSt[2] === 0 && rtSt[3] === 0,
        `§2 Batch runtime leaked resources: ${JSON.stringify(rtSt)}`,
      );

      // Compiled Std.Batch Taut test verifying Bytes cross-rep dedup end-to-end
      const bProj = mkTmp("taut_m1_batch_tt_");
      const bOut = join(bProj, "out");
      writeProjFile(
        bProj,
        "src/App/BatchBytes.tt",
        `module App.BatchBytes
level L1
realm server

import Core.Array
import Core.Bytes
import Std.Batch

pub export fn batch_bytes_cross_rep() -> (Int, Int, Int) uses { Async } = {
  with_scope(fn(s) => {
    let calls = Ref.new(0)
    let made: Outcome(Std.Batch.Batcher(Core.Bytes.Bytes, Int, StaticText), Std.Batch.BatchError(StaticText)) = Std.Batch.make(
      scope: s,
      config: Std.Batch.default_config(),
      resolve_batch: fn(keys: Array(Core.Bytes.Bytes)) => {
        Ref.set(calls, Ref.get(calls) + 1)
        Array.map(keys, fn(b) => Ok(Core.Bytes.len(b: b)))
      },
    )
    match made {
      Fail(err) => {
        let _ = err
        (-1, -1, -1)
      },
      Ok(b) => {
        let k1 = Core.Bytes.from_utf8(s: "hello")
        let k2 = Core.Bytes.Bytes { data: [104, 101, 108, 108, 111] }
        let res = Std.Batch.request_many(batcher: b, keys: [k1, k2]).await
        let st = Std.Batch.stats(batcher: b)
        let n0 = match res[0] {
          Ok(n) => n,
          Fail(e) => {
            let _ = e
            -9
          },
        }
        (Ref.get(calls), st.deduplicated_requests, n0)
      },
    }
  }).await
}
`,
      );
      const bBld = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "build", "--js", "--no-cache", bProj, "--out", bOut]);
      check(bBld.status === 0, `§2 BatchBytes build failed: ${bBld.stdout}\n${bBld.stderr}`);
      cpSync(batchMjs, join(bOut, "_taut_batch.mjs"));
      cpSync(join(STD_DIR, "runtime/_taut_bytes.mjs"), join(bOut, "_taut_bytes.mjs"));
      const bMod = await import(pathToFileURL(join(bOut, "App.BatchBytes.mjs")).href + `?t=${Date.now()}`);
      const bRes = await bMod.batch_bytes_cross_rep();
      check(
        bRes.ok && bRes.value[0] === 1 && bRes.value[1] === 1 && bRes.value[2] === 5,
        `§2 compiled Std.Batch Bytes cross-rep dedup mismatch: ${JSON.stringify(bRes)}`,
      );

      console.log(`  [§2] P1-10 Std.Batch canonical keys (gz9=${batchGz9} B <= 1,536 B, special floats distinct, Bytes dedup, 0 leaks, ${ENGINE}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. Opus P1-8 — `taut.lock` hashes ALL dependency files (incl. .js/.cjs/root/data)
    // -------------------------------------------------------------------------
    {
      const ws = mkTmp("taut_m1_lock_allfiles_");
      const depDir = join(ws, "dep_pkg");
      const appDir = join(ws, "app");

      writeProjFile(depDir, "taut.toml", `[package]\nname = "dep_pkg"\nversion = "0.1.0"\n`);
      writeProjFile(
        depDir,
        "src/DepPkg/Lib.tt",
        `module DepPkg.Lib\nlevel L3\nrealm shared\npub fn val() -> Int = 42\n`,
      );
      writeProjFile(depDir, "runtime/rt.mjs", `export const rt = 1;\n`);
      writeProjFile(depDir, "runtime/x.js", `export const x = 1;\n`);
      writeProjFile(depDir, "runtime/helper.cjs", `module.exports = { c: 1 };\n`);
      writeProjFile(depDir, "helper_root.js", `export const rootHelper = 1;\n`);
      writeProjFile(depDir, "assets/data.json", `{"k":1}\n`);
      // Excluded directories and dep's own root taut.lock
      writeProjFile(depDir, ".git/config", `[core]\n`);
      writeProjFile(depDir, ".blood/cache.bin", `cached`);
      writeProjFile(depDir, "node_modules/foo/index.js", `module.exports = 1;\n`);
      writeProjFile(depDir, "dist/bundle.js", `console.log(1);\n`);
      writeProjFile(depDir, ".taut-cache/entry.json", `{}`);
      writeProjFile(depDir, "taut.lock", `lockfile_version = 1\npackage = "dep_pkg"\n`);

      writeProjFile(
        appDir,
        "taut.toml",
        `[package]\nname = "lock_test_app"\nversion = "0.1.0"\n\n[dependencies]\ndep_pkg = { path = "../dep_pkg" }\n`,
      );
      writeProjFile(
        appDir,
        "src/App/Main.tt",
        `module App.Main\nlevel L3\nrealm shared\nimport DepPkg.Lib\npub export fn run() -> Int = DepPkg.Lib.val()\n`,
      );

      const lockRes = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "lock", "--json", appDir]);
      check(lockRes.status === 0, `§3 tautc lock failed: ${lockRes.stdout}\n${lockRes.stderr}`);
      const lj = JSON.parse(lockRes.stdout.trim()) as {
        ok: boolean;
        packages: Array<{ name: string; file_count: number; sha256: string }>;
      };
      check(
        lj.ok && lj.packages.length === 1 && lj.packages[0].file_count === 7,
        `§3 expected exact file_count=7 (all non-excluded files), got ${JSON.stringify(lj.packages)}`,
      );

      // Modifying ANY excluded path MUST NOT invalidate taut.lock
      writeProjFile(depDir, ".git/config", `[core]\nbare = false\n`);
      writeProjFile(depDir, ".blood/cache.bin", `cached-v2`);
      writeProjFile(depDir, "node_modules/foo/index.js", `module.exports = 2;\n`);
      writeProjFile(depDir, "dist/bundle.js", `console.log(2);\n`);
      writeProjFile(depDir, ".taut-cache/entry.json", `{"v":2}`);
      writeProjFile(depDir, "taut.lock", `lockfile_version = 1\npackage = "dep_pkg"\n# touched\n`);

      const chkExcl = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "lock", "--check", "--json", appDir]);
      check(chkExcl.status === 0, `§3 excluded path edits must NOT break lock --check: ${chkExcl.stdout}\n${chkExcl.stderr}`);
      const bldOk = runBin(bin, [
        "--std-dir",
        liveStd,
        "--allow-unpinned-std",
        "build",
        "--js",
        "--locked",
        "--no-cache",
        "--out",
        join(appDir, "out-ok"),
        appDir,
      ]);
      check(bldOk.status === 0, `§3 build --locked failed before tamper: ${bldOk.stdout}\n${bldOk.stderr}`);

      // Tampering EACH of: runtime/x.js, runtime/helper.cjs, helper_root.js, assets/data.json
      const tamperTargets: Array<[string, string, string]> = [
        ["runtime/x.js", `export const x = 1;\n`, `export const x = 999; // TAMPERED\n`],
        ["runtime/helper.cjs", `module.exports = { c: 1 };\n`, `module.exports = { c: 999 };\n`],
        ["helper_root.js", `export const rootHelper = 1;\n`, `export const rootHelper = 999;\n`],
        ["assets/data.json", `{"k":1}\n`, `{"k":999}\n`],
      ];
      for (const [rel, orig, tampered] of tamperTargets) {
        writeProjFile(depDir, rel, tampered);
        const lc = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "lock", "--check", "--json", appDir]);
        check(
          lc.status === 1 && lc.stdout.includes("LockfileMismatch"),
          `§3 P1-8 lock --check MUST reject tampered ${rel} with LockfileMismatch: status=${lc.status} out=${lc.stdout}`,
        );
        const bl = runBin(bin, [
          "--std-dir",
          liveStd,
          "--allow-unpinned-std",
          "build",
          "--js",
          "--locked",
          "--no-cache",
          "--json",
          "--out",
          join(appDir, "out-bad"),
          appDir,
        ]);
        check(
          bl.status === 1 && bl.stdout.includes("LockfileMismatch"),
          `§3 P1-8 build --locked MUST reject tampered ${rel} with LockfileMismatch: status=${bl.status} out=${bl.stdout}`,
        );
        writeProjFile(depDir, rel, orig);
        const rest = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "lock", "--check", "--json", appDir]);
        check(rest.status === 0, `§3 lock --check should pass after restoring ${rel}: ${rest.stdout}`);
      }

      // Adding a brand-new unexpected file inside dep MUST also trigger LockfileMismatch
      writeProjFile(depDir, "runtime/injected.js", `export const evil = 1;\n`);
      const addRes = runBin(bin, ["--std-dir", liveStd, "--allow-unpinned-std", "lock", "--check", "--json", appDir]);
      check(
        addRes.status === 1 && addRes.stdout.includes("LockfileMismatch"),
        `§3 P1-8 adding runtime/injected.js MUST trigger LockfileMismatch: ${addRes.stdout}`,
      );

      console.log(`  [§3] P1-8 taut.lock full-dir hashing (catches runtime/x.js, .cjs, root helper, data.json, new files; ignores excluded, ${ENGINE}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\nSummary (${ENGINE}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
