/**
 * Taut RFC-0002 Stage 5 Batteries Suite (`diff_rfc2_batch_cron_intl_dts.ts`)
 *   - `std/Std/Batch.tt` + `std/runtime/_taut_batch.{mjs,d.ts}` (`<= 1.5 KiB` gz9)
 *   - `packages/taut-cron/` (`TautCron.{Clause,Field,Expr,Lease,Parse,Runner}`)
 *   - `packages/taut-intl/` (`TautIntl.{Locale,Intl}`, `LiveIntl` + `SimIntl`)
 *   - `packages/taut-dts-gen/` (`TautDts.Abi`, `bin/taut_dts_gen.mjs`)
 *
 * Verifies on BOTH Bun (JSC) and Node (V8):
 *   §1. `tautc fmt --check`, `tautc check`, `_taut_batch.mjs <= 1.5 KiB` gz9, `0 B` unused
 *       runtime tax, `realm shared` client-realm check, `Scope(r)` region-escape rejection,
 *       and `tautc verify --ci --no-cache` on all pure modules (`TautCron.{Clause,Field,Expr,Lease}`,
 *       `TautIntl.Locale`, `TautDts.Abi`) — 100% bare `Proved`, `0` `ProvedModulo`.
 *   §2. `Std.Batch`: 50 concurrent same-key deduplication -> 1 batch call, macrotask flushing
 *       (non-microtask), multi-key `max_batch_size` chunk splitting, per-key `Outcome` errors,
 *       partial-caller cancellation vs all-caller cancellation, pending cancellation, scope
 *       cleanup (`0` leaks), under BOTH live runtime and deterministic `--sim` (`SimClock`).
 *   §3. `taut-cron`: 5-field parsing (wildcards, ranges, steps, lists, DOW 7=Sun, invalid specs),
 *       Vixie DOM/DOW matching, `next_tick_epoch_ms` (month rollovers, leap year Feb 29 -> 2028,
 *       DOW), `CronLease` fencing & failover, and 2-node competing runner under `SimClock`
 *       (`0` duplicate ticks, `0` leaked stores).
 *   §4. `taut-intl`: explicit `Locale`/`TimeZone`/`CurrencyCode` validation, deterministic
 *       `SimIntl` (currency, decimal, percent, timezone-shifted DateTime, CLDR PluralRules,
 *       RelativeTimeFormat, Collator) and real host `LiveIntl`.
 *   §5. `taut-dts-gen`: generates strict, zero-`any` `.d.ts` from `std/Std/Batch.tt`,
 *       `packages/taut-cron/**`, `packages/taut-intl/**`, and a real multi-type compiled Taut
 *       module; verified via `tsc --noEmit --strict` (both default & `--int-mode bigint`) AND
 *       against real runtime JS values emitted by `tautc build --js`.
 *   §6. Process hygiene: `zombieZ3 == 0`.
 *
 * Usage:
 *   bun run compiler/tests/diff_rfc2_batch_cron_intl_dts.ts [--bin <path-to-tautc>]
 *   node compiler/tests/diff_rfc2_batch_cron_intl_dts.ts [--bin <path-to-tautc>]
 */

import { countTestZ3 as countLiveZ3 } from "./helpers/process_leaks.ts";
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
const COMPILER_DIR = resolve(REPO_ROOT, "compiler");
const STD_DIR = resolve(REPO_ROOT, "std");

const PKG_CRON = resolve(REPO_ROOT, "packages/taut-cron");
const PKG_INTL = resolve(REPO_ROOT, "packages/taut-intl");
const PKG_DTS = resolve(REPO_ROOT, "packages/taut-dts-gen");
const DTS_CLI = resolve(PKG_DTS, "bin/taut_dts_gen.mjs");

const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const ENGINE = isBun
  ? `Bun ${(globalThis as { Bun: { version: string } }).Bun.version}`
  : `Node ${process.version}`;

let passed = 0;
let failed = 0;
const temps: string[] = [];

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
  temps.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
}

function resolveBin(): string {
  const args = process.argv.slice(2);
  let bin = process.env.TAUTC_BIN ?? "";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) {
      bin = resolve(args[++i]);
    } else if (!args[i].startsWith("--") && !bin && existsSync(args[i])) {
      bin = resolve(args[i]);
    }
  }
  if (bin && existsSync(bin)) return bin;
  for (const cand of [
    resolve(COMPILER_DIR, ".blood/bin/tautc"),
    resolve(COMPILER_DIR, "tautc"),
    resolve(COMPILER_DIR, "taut_driver"),
  ]) {
    if (existsSync(cand)) return cand;
  }
  throw new Error("Missing tautc binary (pass --bin <path-to-tautc>)");
}

/**
 * Reconstructs a strict pinned `std/` matching `std/manifest.json` for `--ci` verification
 * (for packages that don't depend on unpinned `Std.Batch`), without touching `std/manifest.json`.
 */
function resolvePinnedStdDir(): string {
  const manifest = JSON.parse(readFileSync(join(STD_DIR, "manifest.json"), "utf8")) as {
    files: Array<{ path: string; sha256: string }>;
  };
  let allMatch = true;
  for (const entry of manifest.files) {
    const p = join(STD_DIR, entry.path);
    if (!existsSync(p)) {
      allMatch = false;
      break;
    }
    const h = createHash("sha256").update(readFileSync(p)).digest("hex");
    if (h !== entry.sha256) {
      allMatch = false;
      break;
    }
  }
  if (allMatch) return STD_DIR;

  const pinStd = mkTmp("taut_s5_pin_std_");
  cpSync(join(STD_DIR, "manifest.json"), join(pinStd, "manifest.json"));
  for (const entry of manifest.files) {
    const dst = join(pinStd, entry.path);
    mkdirSync(dirname(dst), { recursive: true });
    const livePath = join(STD_DIR, entry.path);
    const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null;
    const liveHash = liveBuf ? createHash("sha256").update(liveBuf).digest("hex") : "";
    if (liveBuf && liveHash === entry.sha256) {
      writeFileSync(dst, liveBuf);
      continue;
    }
    const revList = spawnSync("git", ["rev-list", "-n", "20", "HEAD", "--", `std/${entry.path}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const commits = revList.status === 0 ? revList.stdout.trim().split(/\s+/).filter(Boolean) : [];
    let matchedBuf: Buffer | null = null;
    for (const sha of commits) {
      const blob = spawnSync("git", ["show", `${sha}:std/${entry.path}`], {
        cwd: REPO_ROOT,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (blob.status === 0 && blob.stdout) {
        const h = createHash("sha256").update(blob.stdout).digest("hex");
        if (h === entry.sha256) {
          matchedBuf = blob.stdout;
          break;
        }
      }
    }
    if (!matchedBuf) {
      throw new Error(`Could not locate pinned std blob for ${entry.path} (sha256=${entry.sha256})`);
    }
    writeFileSync(dst, matchedBuf);
  }
  return pinStd;
}

/**
 * Creates a temp `std/` copy including our new `Std/Batch.tt` & `runtime/_taut_batch.{mjs,d.ts}`
 * with an updated temp `manifest.json` (used strictly with `--allow-unpinned-std` outside `--ci`).
 */
function createLiveStdWithBatch(): string {
  const stdCopy = mkTmp("taut_s5_live_std_");
  cpSync(STD_DIR, stdCopy, { recursive: true });
  const manifestPath = join(stdCopy, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    format_version: number;
    taut_spec_version: string;
    files: Array<{ path: string; sha256: string; bytes: number }>;
  };
  const files: Array<{ path: string; sha256: string; bytes: number }> = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith(".")) continue;
      const abs = join(dir, entry);
      const st = statSync(abs);
      if (st.isDirectory()) {
        walk(abs);
      } else {
        const rel = relative(stdCopy, abs).split("\\").join("/");
        if (!/^(Core|Std)\/.+\.tt$/.test(rel) && !/^runtime\/.+\.(mjs|d\.ts)$/.test(rel)) continue;
        const buf = readFileSync(abs);
        files.push({
          path: rel,
          sha256: createHash("sha256").update(buf).digest("hex"),
          bytes: buf.length,
        });
      }
    }
  };
  walk(stdCopy);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  manifest.files = files;
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  return stdCopy;
}

function runTautc(
  bin: string,
  stdDir: string,
  args: string[],
  opts: { allowUnpinned?: boolean; cwd?: string } = {},
) {
  const prefix =
    args[0] === "fmt"
      ? []
      : opts.allowUnpinned
        ? ["--std-dir", stdDir, "--allow-unpinned-std"]
        : ["--std-dir", stdDir];
  const r = spawnSync(bin, [...prefix, ...args], {
    cwd: opts.cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

interface VerifyJson {
  allProved: boolean;
  modules: Array<{
    module: string;
    allProved: boolean;
    functions: Array<{
      fnName: string;
      status: string;
      vcs: Array<{ id: string; kind: string; passed: boolean }>;
    }>;
  }>;
}

function moduleReport(stdout: string, name: string): VerifyJson {
  const rep = JSON.parse(stdout.trim()).report as VerifyJson;
  const modules = rep.modules.filter((m) => m.module === name);
  check(modules.length === 1, `verify report must cover ${name}`);
  return { ...rep, allProved: modules.every((m) => m.allProved), modules };
}

function summarizeVerify(rep: VerifyJson) {
  let mods = 0;
  let fns = 0;
  let vcs = 0;
  const nonBare: string[] = [];
  for (const m of rep.modules) {
    mods++;
    for (const f of m.functions) {
      fns++;
      vcs += f.vcs.length;
      if (f.status !== "Proved") nonBare.push(`${m.module}.${f.fnName}:${f.status}`);
      for (const v of f.vcs) {
        if (!v.passed) nonBare.push(`${m.module}.${f.fnName}:${v.id}`);
      }
    }
  }
  return { mods, fns, vcs, nonBare };
}

async function main(): Promise<void> {
  const bin = resolveBin();
  const z3Before = countLiveZ3();
  const pinStd = resolvePinnedStdDir();
  const liveStd = createLiveStdWithBatch();

  console.log(
    `=== RFC-0002 Stage 5 Suite: Std.Batch, taut-cron, taut-intl, taut-dts-gen (${ENGINE}, bin=${bin}) ===`,
  );

  try {
    // =========================================================================
    // §1. Formatting, Runtime Budget, Static Guards & Z3 verification
    // =========================================================================
    {
      for (const target of [
        join(STD_DIR, "Std/Batch.tt"),
        PKG_CRON,
        PKG_INTL,
        PKG_DTS,
      ]) {
        const fr = runTautc(bin, pinStd, ["fmt", "--check", target]);
        check(fr.status === 0, `§1 fmt --check ${target} failed:\n${fr.stdout}\n${fr.stderr}`);
      }

      // `_taut_batch.mjs` gzip-9 budget <= 1.5 KiB (1536 B)
      const batchRtBuf = readFileSync(join(STD_DIR, "runtime/_taut_batch.mjs"));
      const batchGz = gzipSync(batchRtBuf, { level: 9 }).length;
      check(
        existsSync(join(STD_DIR, "runtime/_taut_batch.d.ts")),
        "§1 missing std/runtime/_taut_batch.d.ts",
      );
      check(
        batchGz <= 1536,
        `§1 _taut_batch.mjs gzip-9 must be <= 1536 B (1.5 KiB), got ${batchGz} B`,
      );

      // Pure module not importing Std.Batch must ship 0 B of `_taut_batch.mjs`
      const pureDir = mkTmp("taut_s5_pure_");
      const pureOut = join(pureDir, "out");
      writeFiles(pureDir, {
        "src/Pure/Id.tt": `module Pure.Id\nrealm shared\npub export fn id(x: Int) -> Int = x\n`,
      });
      const bp = runTautc(
        bin,
        liveStd,
        ["build", "--js", "--no-cache", pureDir, "--out", pureOut],
        { allowUnpinned: true },
      );
      check(bp.status === 0, `§1 pure build failed: ${bp.stderr}`);
      const pureJs = readFileSync(join(pureOut, "_internal/Pure.Id.mjs"), "utf8");
      check(!pureJs.includes("_taut_batch.mjs"), "§1 pure module must NOT import _taut_batch.mjs");

      // Check all 3 packages cleanly
      for (const pkg of [PKG_CRON, PKG_INTL, PKG_DTS]) {
        const cr = runTautc(bin, pinStd, ["check", pkg]);
        check(cr.status === 0, `§1 check ${pkg} failed:\n${cr.stdout}\n${cr.stderr}`);
      }

      // Static negative test: Std.Batch.Batcher cannot escape `with_scope`!
      const escDir = mkTmp("taut_s5_batch_esc_");
      writeFiles(escDir, {
        "src/Neg/Escape.tt": `module Neg.Escape
realm shared
import Core.Array
import Core.Outcome
import Std.Batch

pub fn leak() -> Outcome(Std.Batch.Batcher(Int, Int, Text), Std.Batch.BatchError(Text)) uses { Async } =
  with_scope(fn(sc) => Std.Batch.make(scope: sc, config: Std.Batch.default_config(), resolve_batch: fn(ks: Array(Int)) => Array.map(ks, fn(k) => {
    let ok_res: Outcome(Int, Text) = Ok(k)
    ok_res
  }))).await
`,
      });
      const escChk = runTautc(bin, liveStd, ["check", escDir], { allowUnpinned: true });
      const escOut = `${escChk.stdout}\n${escChk.stderr}`;
      check(
        escChk.status !== 0 && escOut.includes("ScopeEscapeForbidden"),
        `§1 Std.Batch.Batcher escape must fail with ScopeEscapeForbidden, got rc=${escChk.status}:\n${escOut}`,
      );

      // Static positive check: ALL 4 batteries work in `realm client` (`realm shared`)!
      const cliDir = mkTmp("taut_s5_client_realm_");
      const relCron = relative(cliDir, PKG_CRON).split("\\").join("/");
      const relIntl = relative(cliDir, PKG_INTL).split("\\").join("/");
      const relDts = relative(cliDir, PKG_DTS).split("\\").join("/");
      writeFiles(cliDir, {
        "taut.toml": `[package]
name = "s5_client_check"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-cron = { path = "${relCron}", version = "0.1.0" }
taut-intl = { path = "${relIntl}", version = "0.1.0" }
taut-dts-gen = { path = "${relDts}", version = "0.1.0" }
`,
        "src/Client/Check.tt": `module Client.Check
realm client

import Std.Batch
import TautCron.Expr
import TautCron.Lease
import TautIntl.Intl
import TautDts.Abi

pub fn ok_client() -> Int = {
  let _ = Std.Batch.default_config()
  let _ = TautCron.Lease.empty_lease(job_id: "j1")
  let _ = TautIntl.Intl.utc_timezone()
  let _ = TautDts.Abi.wraps_in_promise(has_async: true)
  1
}
`,
      });
      const cliChk = runTautc(bin, liveStd, ["check", cliDir], { allowUnpinned: true });
      check(cliChk.status === 0, `§1 realm client check failed:\n${cliChk.stdout}\n${cliChk.stderr}`);

      // Z3 verification (--ci --no-cache): 100% bare Proved, 0 ProvedModulo!
      const verCron = runTautc(bin, pinStd, [
        "verify",
        "--ci",
        "--no-cache",
        "--json",
        PKG_CRON,
      ]);
      const cron = JSON.parse(verCron.stdout.trim()) as {
        report: VerifyJson;
        rules: Array<{ status: string; required: string; cached: boolean; admitted: number }>;
      };
      check(verCron.status === 0 && cron.rules.length >= 20 && cron.rules.every(r =>
        r.required === "Proved" && r.status === "Proved" && !r.cached && r.admitted > 0),
      "§1 every Cron rule must have an uncached proof and witness");
      const cronRep = cron.report;
      // `Runner` performs effects. The other five modules are pure.
      const cronProofs = summarizeVerify({ ...cronRep, modules: cronRep.modules.filter((m) => m.module !== "TautCron.Runner") });
      check(
        cronProofs.mods === 5 && cronProofs.nonBare.length === 0,
        `§1 TautCron must be 5 pure modules 100% bare Proved (0 ProvedModulo), got ${JSON.stringify(cronProofs)}`,
      );
      // Reusing checked field types can remove many duplicate conditions.
      // Count the functions with actual postconditions and protect fencing.
      const proved = new Set(cronRep.modules.flatMap(m => m.functions
        .filter(f => f.status === "Proved" && f.vcs.some(vc => vc.kind === "Ensures" && vc.passed))
        .map(f => m.module + "." + f.fnName)));
      check(cronProofs.fns >= 29 && proved.size >= 20, `§1 incomplete Cron coverage: ${cronProofs.fns} functions, ${proved.size} summaries`);
      for (const fn of ["mutual_exclusion_holds", "acquire_lease", "renew_lease", "release_lease", "try_claim_tick"]) {
        check(proved.has("TautCron.Lease." + fn), `§1 missing lease proof for ${fn}`);
      }

      const verIntl = runTautc(bin, pinStd, [
        "verify",
        "--ci",
        "--no-cache",
        "--json",
        PKG_INTL,
      ]);
      check(verIntl.status === 0, `§1 TautIntl.Locale verify --ci failed: ${verIntl.stderr}`);
      const intlRep = moduleReport(verIntl.stdout, "TautIntl.Locale");
      const intlProofs = summarizeVerify(intlRep);
      check(
        intlRep.allProved === true && intlProofs.nonBare.length === 0,
        `§1 TautIntl.Locale must be 100% bare Proved, got ${JSON.stringify(intlProofs)}`,
      );

      const verDts = runTautc(bin, pinStd, [
        "verify",
        "--ci",
        "--no-cache",
        "--json",
        PKG_DTS,
      ]);
      check(verDts.status === 0, `§1 TautDts.Abi verify --ci failed: ${verDts.stderr}`);
      const dtsRep = moduleReport(verDts.stdout, "TautDts.Abi");
      const dtsProofs = summarizeVerify(dtsRep);
      check(
        dtsRep.allProved === true && dtsProofs.nonBare.length === 0,
        `§1 TautDts.Abi must be 100% bare Proved, got ${JSON.stringify(dtsProofs)}`,
      );

      console.log(
        `  [§1] fmt/check/realm/escape=OK, _taut_batch.mjs=${batchRtBuf.length}B (${batchGz}B gz9), Z3 bare Proved: TautCron (${cronProofs.mods} mods, ${cronProofs.fns} fns, ${cronProofs.vcs} VCs), TautIntl.Locale (${intlProofs.fns} fns, ${intlProofs.vcs} VCs), TautDts.Abi (${dtsProofs.fns} fns, ${dtsProofs.vcs} VCs)`,
      );
    }

    // =========================================================================
    // Build Unified Consumer Project Exercising Std.Batch + taut-cron + taut-intl
    // =========================================================================
    const consumerDir = mkTmp("taut_s5_consumer_");
    const distDir = join(consumerDir, "dist");
    const relCron = relative(consumerDir, PKG_CRON).split("\\").join("/");
    const relIntl = relative(consumerDir, PKG_INTL).split("\\").join("/");

    writeFiles(consumerDir, {
      "taut.toml": `[package]
name = "s5_batteries_consumer"
version = "0.1.0"
edition = "2026"

[dependencies]
taut-cron = { path = "${relCron}", version = "0.1.0" }
taut-intl = { path = "${relIntl}", version = "0.1.0" }
`,
      "src/Harness/BatchTests.tt": `module Harness.BatchTests
realm shared

import Core.Array
import Core.Int
import Core.Option
import Core.Outcome
import Core.Text
import Core.Time
import Std.Batch
import Std.Clock

fn make_n_same(
  n: Int,
  val: Text,
) -> Array(Text)
= if n <= 0 {
  []
} else {
  Array.push(make_n_same(n: n - 1, val: val), value: val)
}

fn count_ok_matching(
  xs: Array(Outcome(Text, Std.Batch.BatchError(Text))),
  expected: Text,
) -> Int
= Array.fold(
  xs,
  init: 0,
  step: fn(acc, r) => match r {
    Ok(v) => if v == expected {
      acc + 1
    } else {
      acc
    },
    Fail(err) => {
      let _ = err
      acc
    },
  },
)

-- §2a. 50 concurrent identical-key requests -> 1 single batch call!
pub export fn batch_dedup_50() -> Text uses { Async } =
  with_scope(fn(sc) => {
    let calls_ref = Ref.new(0)
    let empty_txt: Text = ""
    let sizes_ref = Ref.new(empty_txt)
    match Std.Batch.make(
      scope: sc,
      config: Std.Batch.BatchConfig { max_batch_size: 16, flush_delay_ms: 5 },
      resolve_batch: fn(keys: Array(Text)) => {
        Ref.set(calls_ref, Ref.get(calls_ref) + 1)
        let prev = Ref.get(sizes_ref)
        let sep = if Text.is_empty(prev) { "" } else { "," }
        Ref.set(sizes_ref, prev ++ sep ++ Int.to_text(Array.len(keys)))
        Array.map(keys, fn(k) => {
          let r: Outcome(Text, Text) = Ok("val:" ++ k)
          r
        })
      },
    ) {
      Fail(e) => {
        let _ = e
        "MAKE_FAIL"
      },
      Ok(b) => {
        let keys50 = make_n_same(n: 50, val: "user:42")
        let results = Std.Batch.request_many(batcher: b, keys: keys50).await
        let ok_cnt = count_ok_matching(xs: results, expected: "val:user:42")
        let st = Std.Batch.stats(batcher: b)
        "ok=" ++ Int.to_text(ok_cnt)
          ++ "|calls=" ++ Int.to_text(Ref.get(calls_ref))
          ++ "|sizes=" ++ Ref.get(sizes_ref)
          ++ "|st_calls=" ++ Int.to_text(st.batch_calls)
          ++ "|st_total=" ++ Int.to_text(st.total_requests)
          ++ "|st_dedup=" ++ Int.to_text(st.deduplicated_requests)
      },
    }
  }).await

-- §2b. Multi-key splitting into max_batch_size=3 chunks (10 unique keys -> [3,3,3,1]) + per-key error!
pub export fn batch_chunk_split_and_errors() -> Text uses { Async } =
  with_scope(fn(sc) => {
    let empty_txt: Text = ""
    let sizes_ref = Ref.new(empty_txt)
    match Std.Batch.make(
      scope: sc,
      config: Std.Batch.BatchConfig { max_batch_size: 3, flush_delay_ms: 5 },
      resolve_batch: fn(keys: Array(Text)) => {
        let prev = Ref.get(sizes_ref)
        let sep = if Text.is_empty(prev) { "" } else { "," }
        Ref.set(sizes_ref, prev ++ sep ++ Int.to_text(Array.len(keys)))
        Array.map(keys, fn(k) => {
          let r: Outcome(Text, Text) = if k == "k4" {
            Fail("missing:" ++ k)
          } else {
            Ok("ok:" ++ k)
          }
          r
        })
      },
    ) {
      Fail(e) => {
        let _ = e
        "MAKE_FAIL"
      },
      Ok(b) => {
        let keys: Array(Text) = ["k0", "k1", "k2", "k3", "k4", "k5", "k6", "k7", "k8", "k9", "k0", "k4"]
        let res = Std.Batch.request_many(batcher: b, keys: keys).await
        let ok_n = Array.fold(res, init: 0, step: fn(acc, r) => match r {
          Ok(v) => {
            let _ = v
            acc + 1
          },
          Fail(e) => {
            let _ = e
            acc
          },
        })
        let err_n = Array.fold(res, init: 0, step: fn(acc, r) => match r {
          Ok(v) => {
            let _ = v
            acc
          },
          Fail(Std.Batch.BatchError.ResolverError(m)) => if m == "missing:k4" { acc + 1 } else { acc },
          Fail(Std.Batch.BatchError.Closed) => acc,
          Fail(Std.Batch.BatchError.Cancelled) => acc,
          Fail(Std.Batch.BatchError.InvalidConfig) => acc,
          Fail(Std.Batch.BatchError.ResultLengthMismatch) => acc,
          Fail(Std.Batch.BatchError.ResolverDefect(m)) => {
            let _ = m
            acc
          },
        })
        let st = Std.Batch.stats(batcher: b)
        "ok=" ++ Int.to_text(ok_n)
          ++ "|err=" ++ Int.to_text(err_n)
          ++ "|sizes=" ++ Ref.get(sizes_ref)
          ++ "|calls=" ++ Int.to_text(st.batch_calls)
          ++ "|dedup=" ++ Int.to_text(st.deduplicated_requests)
      },
    }
  }).await

-- §2c. SimClock virtual flush timing check (flush_delay_ms=25 advances SimClock deterministically!)
pub export fn batch_sim_clock_check() -> Text uses { Async } =
  with_layer(Std.Clock.SimClock, fn() =>
    with_scope(fn(sc) => {
      let t0 = Core.Time.instant_to_ms(t: Std.Clock.Clock.now())
      match Std.Batch.make(
        scope: sc,
        config: Std.Batch.BatchConfig { max_batch_size: 4, flush_delay_ms: 25 },
        resolve_batch: fn(keys: Array(Text)) => Array.map(keys, fn(k) => {
          let r: Outcome(Text, Text) = Ok("sim:" ++ k)
          r
        }),
      ) {
        Fail(e) => {
          let _ = e
          "MAKE_FAIL"
        },
        Ok(b) => {
          let ks = make_n_same(n: 20, val: "k")
          let res = Std.Batch.request_many(batcher: b, keys: ks).await
          let t1 = Core.Time.instant_to_ms(t: Std.Clock.Clock.now())
          let ok_n = count_ok_matching(xs: res, expected: "sim:k")
          let st = Std.Batch.stats(batcher: b)
          "ok=" ++ Int.to_text(ok_n)
            ++ "|calls=" ++ Int.to_text(st.batch_calls)
            ++ "|dedup=" ++ Int.to_text(st.deduplicated_requests)
            ++ "|dt=" ++ Int.to_text(t1 - t0)
        },
      }
    }).await)

-- §2d. Compiled batcher helpers for direct partial/all-caller cancellation verification
pub export fn batch_new_ref() -> Ref(Int) = Ref.new(0)
pub export fn batch_read_ref(r: Ref(Int)) -> Int = Ref.get(r)

pub export fn batch_make_slow(
  scope: Scope(r),
  flush_delay_ms: Int,
  work_ms: Int,
  started_ref: Ref(Int),
  completed_ref: Ref(Int),
) -> Outcome(Std.Batch.Batcher(Text, Text, Text), Std.Batch.BatchError(Text)) =
  Std.Batch.make(
    scope: scope,
    config: Std.Batch.BatchConfig { max_batch_size: 8, flush_delay_ms: flush_delay_ms },
    resolve_batch: fn(keys: Array(Text)) => {
      Ref.set(started_ref, Ref.get(started_ref) + 1)
      Scope.sleep(work_ms).await
      Ref.set(completed_ref, Ref.get(completed_ref) + 1)
      Array.map(keys, fn(k) => {
        let r: Outcome(Text, Text) = Ok("done:" ++ k)
        r
      })
    },
  )

pub export fn batch_req_one(
  b: Std.Batch.Batcher(Text, Text, Text),
  key: Text,
) -> Outcome(Text, Std.Batch.BatchError(Text)) uses { Async } =
  Std.Batch.request(batcher: b, key: key).await

pub export fn batch_get_stats(
  b: Std.Batch.Batcher(Text, Text, Text),
) -> Std.Batch.BatchStats =
  Std.Batch.stats(batcher: b)
`,
      "src/Harness/CronTests.tt": `module Harness.CronTests
realm shared

import Core.Array
import Core.Int
import Core.Option
import Core.Outcome
import Core.Text
import Core.Time
import Std.Clock
import TautCron.Clause
import TautCron.Expr
import TautCron.Lease
import TautCron.Parse
import TautCron.Runner

fn fmt_cron_err(_ e: TautCron.Clause.CronError) -> Text = match e {
  TautCron.Clause.CronError.EmptyExpression => "EmptyExpression",
  TautCron.Clause.CronError.WrongFieldCount => "WrongFieldCount",
  TautCron.Clause.CronError.EmptyField => "EmptyField",
  TautCron.Clause.CronError.InvalidCharacter => "InvalidCharacter",
  TautCron.Clause.CronError.NumberOutOfRange => "NumberOutOfRange",
  TautCron.Clause.CronError.InvalidRange => "InvalidRange",
  TautCron.Clause.CronError.InvalidStep => "InvalidStep",
  TautCron.Clause.CronError.InvalidList => "InvalidList",
}

pub export fn cron_parse_status(spec: Text) -> Text = match TautCron.Parse.parse(spec: spec) {
  Ok(expr) => {
    let _ = expr
    "OK"
  },
  Fail(e) => "ERR:" ++ fmt_cron_err(e),
}

pub export fn cron_matches(spec: Text, minute: Int, hour: Int, dom: Int, month: Int, dow: Int) -> Text =
  match TautCron.Parse.parse(spec: spec) {
    Fail(e) => "ERR:" ++ fmt_cron_err(e),
    Ok(expr) => if TautCron.Parse.matches(expr: expr, minute: minute, hour: hour, dom: dom, month: month, dow: dow) {
      "true"
    } else {
      "false"
    },
  }

pub export fn cron_next_iso(spec: Text, after_iso: Text, max_scan_minutes: Int) -> Text =
  match TautCron.Parse.parse(spec: spec) {
    Fail(e) => "PARSE_ERR:" ++ fmt_cron_err(e),
    Ok(expr) => match Outcome.attempt(fn() => Core.Time.parse_iso_utc(raw: after_iso)) {
      Fail(te) => {
        let _ = te
        "BAD_ISO"
      },
      Ok(inst) => match TautCron.Parse.next_tick_epoch_ms(expr: expr, after_ms: Core.Time.instant_to_ms(t: inst), max_scan_minutes: max_scan_minutes) {
        Core.Option.Option.None => "NONE",
        Core.Option.Option.Some(ms) => Core.Time.format_iso_utc(inst: Core.Time.instant_from_ms(epoch_ms: ms)),
      },
    },
  }

pub export fn cron_lease_state_machine() -> Text = {
  let l0 = TautCron.Lease.empty_lease(job_id: "billing")
  match TautCron.Lease.acquire_lease(lease: l0, node_id: "node-a", now_ms: 1000, ttl_ms: 5000) {
    TautCron.Lease.LeaseAcquireOutcome.HeldByOther { .. } => "FAIL_ACQ_A",
    TautCron.Lease.LeaseAcquireOutcome.Acquired { lease: l1, token: tok_a } => {
      let b_blocked = match TautCron.Lease.acquire_lease(lease: l1, node_id: "node-b", now_ms: 2000, ttl_ms: 5000) {
        TautCron.Lease.LeaseAcquireOutcome.HeldByOther { current_holder, .. } => current_holder,
        TautCron.Lease.LeaseAcquireOutcome.Acquired { .. } => "ERR_B_STOLE",
      }
      match TautCron.Lease.try_claim_tick(lease: l1, node_id: "node-a", token: tok_a, tick_ms: 300000, now_ms: 3000) {
        TautCron.Lease.TickClaimOutcome.Claimed { lease: l2, .. } => {
          let dup_a = match TautCron.Lease.try_claim_tick(lease: l2, node_id: "node-a", token: tok_a, tick_ms: 300000, now_ms: 3100) {
            TautCron.Lease.TickClaimOutcome.AlreadyFired { .. } => "AlreadyFired",
            TautCron.Lease.TickClaimOutcome.Claimed { .. } => "BAD_DUP_A",
            TautCron.Lease.TickClaimOutcome.NotLeader { .. } => "BAD_DUP_A",
          }
          match TautCron.Lease.acquire_lease(lease: l2, node_id: "node-b", now_ms: 7000, ttl_ms: 5000) {
            TautCron.Lease.LeaseAcquireOutcome.HeldByOther { .. } => "FAIL_TAKEOVER_B",
            TautCron.Lease.LeaseAcquireOutcome.Acquired { lease: l3, token: tok_b } => {
              let stale_renew = match TautCron.Lease.renew_lease(lease: l3, node_id: "node-a", token: tok_a, now_ms: 7100, ttl_ms: 5000) {
                TautCron.Lease.LeaseRenewOutcome.LeaseLost { .. } => "LeaseLost",
                TautCron.Lease.LeaseRenewOutcome.Renewed { .. } => "BAD_STALE_RENEW",
              }
              let dup_b = match TautCron.Lease.try_claim_tick(lease: l3, node_id: "node-b", token: tok_b, tick_ms: 300000, now_ms: 7200) {
                TautCron.Lease.TickClaimOutcome.AlreadyFired { .. } => "AlreadyFired",
                TautCron.Lease.TickClaimOutcome.Claimed { .. } => "BAD_DUP_B",
                TautCron.Lease.TickClaimOutcome.NotLeader { .. } => "BAD_DUP_B",
              }
              let next_b = match TautCron.Lease.try_claim_tick(lease: l3, node_id: "node-b", token: tok_b, tick_ms: 600000, now_ms: 7300) {
                TautCron.Lease.TickClaimOutcome.Claimed { tick_ms, .. } => Int.to_text(tick_ms),
                TautCron.Lease.TickClaimOutcome.AlreadyFired { .. } => "BAD_NEXT_B",
                TautCron.Lease.TickClaimOutcome.NotLeader { .. } => "BAD_NEXT_B",
              }
              "tokA=" ++ Int.to_text(tok_a)
                ++ "|tokB=" ++ Int.to_text(tok_b)
                ++ "|blocked=" ++ b_blocked
                ++ "|dupA=" ++ dup_a
                ++ "|stale=" ++ stale_renew
                ++ "|dupB=" ++ dup_b
                ++ "|nextB=" ++ next_b
            },
          }
        },
        TautCron.Lease.TickClaimOutcome.AlreadyFired { .. } => "FAIL_CLAIM_A",
        TautCron.Lease.TickClaimOutcome.NotLeader { .. } => "FAIL_CLAIM_A",
      }
    },
  }
}

-- Two competing cron nodes under SimClock (every 5 min from t=0 to t=25m -> ticks 5,10,15,20,25m).
-- Node A stops after 11m (letting lease expire!) so Node B takes over for 15,20,25m!
-- Proves 0 duplicate ticks and seamless failover!
pub export fn cron_two_node_sim() -> Text uses { Async } =
  with_layer(Std.Clock.SimClock, fn() =>
    with_scoped_layer(TautCron.Runner.InMemoryLeaseStore, fn() =>
      with_scope(fn(sc) => {
        match TautCron.Parse.parse(spec: "*/5 * * * *") {
          Fail(e) => {
            let _ = e
            "PARSE_FAIL"
          },
          Ok(expr) => {
            let cfg_a = TautCron.Runner.RunnerConfig {
              job_id: "heartbeat",
              node_id: "node-a",
              lease_ttl_ms: 120000,
              poll_interval_ms: 60000,
              max_scan_minutes: 1440,
            }
            let cfg_b = TautCron.Runner.RunnerConfig {
              job_id: "heartbeat",
              node_id: "node-b",
              lease_ttl_ms: 120000,
              poll_interval_ms: 60000,
              max_scan_minutes: 1440,
            }
            let ta = Scope.spawn(sc, fn() => TautCron.Runner.run_node_until(cfg: cfg_a, expr: expr, until_ms: 660000, max_steps: 40, on_fire: fn(ft) => {
              let _ = ft
              ()
            }).await)
            let tb = Scope.spawn(sc, fn() => TautCron.Runner.run_node_until(cfg: cfg_b, expr: expr, until_ms: 1500000, max_steps: 80, on_fire: fn(ft) => {
              let _ = ft
              ()
            }).await)
            let _ = Task.join(ta).await
            let _ = Task.join(tb).await
            let fires = TautCron.Runner.LeaseStore.fired_ticks(job_id: "heartbeat")
            let empty_s: Text = ""
            let summary = Array.fold(
              fires,
              init: empty_s,
              step: fn(acc, ft) => {
                let sep = if Text.is_empty(acc) { "" } else { "," }
                acc ++ sep ++ ft.node_id ++ "@" ++ Int.to_text(ft.tick_ms) ++ "#" ++ Int.to_text(ft.fencing_token)
              },
            )
            Int.to_text(Array.len(fires)) ++ "|" ++ summary
          },
        }
      }).await))

-- Opus P1-27 regression: atomic compare_and_swap on LeaseStore prevents concurrent
-- competing acquire races, duplicate same-tick claims, and stale-fence writes!
pub export fn cron_cas_contention() -> Text uses { Async } =
  with_scoped_layer(TautCron.Runner.InMemoryLeaseStore, fn() => {
    let l0 = TautCron.Runner.LeaseStore.read_lease(job_id: "cas-job")
    let acq_a_ok = match TautCron.Lease.acquire_lease(lease: l0, node_id: "node-a", now_ms: 1000, ttl_ms: 60000) {
      TautCron.Lease.LeaseAcquireOutcome.Acquired { lease: nl, .. } =>
        TautCron.Runner.LeaseStore.compare_and_swap(key: "cas-job", expected_fence: l0.fencing_token, next_lease: nl),
      TautCron.Lease.LeaseAcquireOutcome.HeldByOther { .. } => false,
    }
    -- Node B read the SAME stale l0 (fencing_token=0) and races with CAS!
    let acq_b_ok = match TautCron.Lease.acquire_lease(lease: l0, node_id: "node-b", now_ms: 1000, ttl_ms: 60000) {
      TautCron.Lease.LeaseAcquireOutcome.Acquired { lease: nl, .. } =>
        TautCron.Runner.LeaseStore.compare_and_swap(key: "cas-job", expected_fence: l0.fencing_token, next_lease: nl),
      TautCron.Lease.LeaseAcquireOutcome.HeldByOther { .. } => false,
    }
    -- Both competing tick-claim attempts read the SAME l1 (fence=1, last_fired=-1) and race on tick 300000!
    let l1 = TautCron.Runner.LeaseStore.read_lease(job_id: "cas-job")
    let claim1_ok = match TautCron.Lease.try_claim_tick(lease: l1, node_id: "node-a", token: l1.fencing_token, tick_ms: 300000, now_ms: 2000) {
      TautCron.Lease.TickClaimOutcome.Claimed { lease: nl, .. } =>
        TautCron.Runner.LeaseStore.compare_and_swap(key: "cas-job", expected_fence: l1.fencing_token, next_lease: nl),
      TautCron.Lease.TickClaimOutcome.AlreadyFired { .. } | TautCron.Lease.TickClaimOutcome.NotLeader { .. } => false,
    }
    let claim2_ok = match TautCron.Lease.try_claim_tick(lease: l1, node_id: "node-a", token: l1.fencing_token, tick_ms: 300000, now_ms: 2000) {
      TautCron.Lease.TickClaimOutcome.Claimed { lease: nl, .. } =>
        TautCron.Runner.LeaseStore.compare_and_swap(key: "cas-job", expected_fence: l1.fencing_token, next_lease: nl),
      TautCron.Lease.TickClaimOutcome.AlreadyFired { .. } | TautCron.Lease.TickClaimOutcome.NotLeader { .. } => false,
    }
    -- Concurrent same-tick fibers calling try_execute_due_tick directly -> at most 1 winner!
    let cfg_a = TautCron.Runner.RunnerConfig {
      job_id: "cas-race",
      node_id: "node-a",
      lease_ttl_ms: 60000,
      poll_interval_ms: 1000,
      max_scan_minutes: 60,
    }
    let cfg_b = TautCron.Runner.RunnerConfig {
      job_id: "cas-race",
      node_id: "node-b",
      lease_ttl_ms: 60000,
      poll_interval_ms: 1000,
      max_scan_minutes: 60,
    }
    let race_fires = with_scope(fn(sc) => {
      let fa = Scope.spawn(sc, fn() => TautCron.Runner.try_execute_due_tick(cfg: cfg_a, scheduled_tick_ms: 60000, now_ms: 60000, current_token: 0))
      let fb = Scope.spawn(sc, fn() => TautCron.Runner.try_execute_due_tick(cfg: cfg_b, scheduled_tick_ms: 60000, now_ms: 60000, current_token: 0))
      let _ = Task.join(fa).await
      let _ = Task.join(fb).await
      Array.len(TautCron.Runner.LeaseStore.fired_ticks(job_id: "cas-race"))
    }).await
    let b2t = fn(b: Bool) => if b { "1" } else { "0" }
    "acq=" ++ b2t(acq_a_ok) ++ "," ++ b2t(acq_b_ok)
      ++ "|claim=" ++ b2t(claim1_ok) ++ "," ++ b2t(claim2_ok)
      ++ "|race=" ++ Int.to_text(race_fires)
  })
`,
      "src/Harness/IntlTests.tt": `module Harness.IntlTests
realm shared

import Core.Int
import Core.Outcome
import Core.Text
import TautIntl.Intl
import TautIntl.Locale

fn fmt_plural(_ p: TautIntl.Locale.PluralCategory) -> Text = match p {
  TautIntl.Locale.PluralCategory.Zero => "zero",
  TautIntl.Locale.PluralCategory.One => "one",
  TautIntl.Locale.PluralCategory.Two => "two",
  TautIntl.Locale.PluralCategory.Few => "few",
  TautIntl.Locale.PluralCategory.Many => "many",
  TautIntl.Locale.PluralCategory.Other => "other",
}

fn unwrap_t(_ r: Outcome(Text, TautIntl.Intl.IntlError)) -> Text = match r {
  Ok(s) => s,
  Fail(TautIntl.Intl.IntlError.InvalidLocale(m)) => "ERR:Locale:" ++ m,
  Fail(TautIntl.Intl.IntlError.InvalidTimeZone(m)) => "ERR:TZ:" ++ m,
  Fail(TautIntl.Intl.IntlError.InvalidCurrency(m)) => "ERR:Cur:" ++ m,
  Fail(TautIntl.Intl.IntlError.FormatError(m)) => "ERR:Fmt:" ++ m,
}

fn must_locale(_ tag: Text) -> TautIntl.Intl.Locale = match TautIntl.Intl.parse_locale(tag: tag) {
  Ok(v) => v,
  Fail(e) => {
    let _ = e
    unreachable
  },
}

fn must_tz(_ iana: Text) -> TautIntl.Intl.TimeZone = match TautIntl.Intl.parse_timezone(iana: iana) {
  Ok(v) => v,
  Fail(e) => {
    let _ = e
    unreachable
  },
}

fn must_cur(_ code: Text) -> TautIntl.Intl.CurrencyCode = match TautIntl.Intl.parse_currency(code: code) {
  Ok(v) => v,
  Fail(e) => {
    let _ = e
    unreachable
  },
}

pub export fn intl_validate(kind: Text, raw: Text) -> Text =
  if kind == "locale" {
    match TautIntl.Intl.parse_locale(tag: raw) {
      Ok(l) => "OK:" ++ TautIntl.Intl.locale_tag(l),
      Fail(e) => {
        let _ = e
        "ERR"
      },
    }
  } else if kind == "tz" {
    match TautIntl.Intl.parse_timezone(iana: raw) {
      Ok(z) => "OK:" ++ TautIntl.Intl.timezone_iana(z),
      Fail(e) => {
        let _ = e
        "ERR"
      },
    }
  } else {
    match TautIntl.Intl.parse_currency(code: raw) {
      Ok(c) => "OK:" ++ TautIntl.Intl.currency_code(c),
      Fail(e) => {
        let _ = e
        "ERR"
      },
    }
  }

fn run_intl_suite() -> Text uses { TautIntl.Intl.Intl } = {
  let en = must_locale("en-US")
  let de = must_locale("de-DE")
  let ja = must_locale("ja-JP")
  let pl = must_locale("pl-PL")
  let ar = must_locale("ar-EG")
  let usd = must_cur("USD")
  let eur = must_cur("EUR")
  let jpy = must_cur("JPY")
  let tz_utc = TautIntl.Intl.utc_timezone()
  let tz_ny = must_tz("America/New_York")
  let tz_tok = must_tz("Asia/Tokyo")
  -- 2025-01-15T12:30:00.000Z = 1736944200000
  let ts = 1736944200000
  let d_utc = unwrap_t(TautIntl.Intl.Intl.format_date_time(locale: en, tz: tz_utc, date_style: TautIntl.Intl.DateStyle.Medium, time_style: TautIntl.Intl.TimeStyle.Short, epoch_ms: ts))
  let d_ny = unwrap_t(TautIntl.Intl.Intl.format_date_time(locale: en, tz: tz_ny, date_style: TautIntl.Intl.DateStyle.Medium, time_style: TautIntl.Intl.TimeStyle.Short, epoch_ms: ts))
  let d_tok = unwrap_t(TautIntl.Intl.Intl.format_date_time(locale: ja, tz: tz_tok, date_style: TautIntl.Intl.DateStyle.Medium, time_style: TautIntl.Intl.TimeStyle.Short, epoch_ms: ts))
  let c_usd = unwrap_t(TautIntl.Intl.format_currency(locale: en, currency: usd, value: 1234.56))
  let c_eur = unwrap_t(TautIntl.Intl.format_currency(locale: de, currency: eur, value: 1234.56))
  let c_jpy = unwrap_t(TautIntl.Intl.format_currency(locale: ja, currency: jpy, value: 1235.0))
  let pct = unwrap_t(TautIntl.Intl.format_percent(locale: en, value: 0.425, max_frac: 1))
  let p_en = fmt_plural(TautIntl.Intl.Intl.select_plural(locale: en, rule_type: TautIntl.Intl.PluralType.Cardinal, n: 1))
    ++ "," ++ fmt_plural(TautIntl.Intl.Intl.select_plural(locale: en, rule_type: TautIntl.Intl.PluralType.Cardinal, n: 2))
    ++ "," ++ fmt_plural(TautIntl.Intl.Intl.select_plural(locale: en, rule_type: TautIntl.Intl.PluralType.Ordinal, n: 2))
    ++ "," ++ fmt_plural(TautIntl.Intl.Intl.select_plural(locale: en, rule_type: TautIntl.Intl.PluralType.Ordinal, n: 3))
  let p_pl = fmt_plural(TautIntl.Intl.Intl.select_plural(locale: pl, rule_type: TautIntl.Intl.PluralType.Cardinal, n: 1))
    ++ "," ++ fmt_plural(TautIntl.Intl.Intl.select_plural(locale: pl, rule_type: TautIntl.Intl.PluralType.Cardinal, n: 3))
    ++ "," ++ fmt_plural(TautIntl.Intl.Intl.select_plural(locale: pl, rule_type: TautIntl.Intl.PluralType.Cardinal, n: 5))
  let p_ar = fmt_plural(TautIntl.Intl.Intl.select_plural(locale: ar, rule_type: TautIntl.Intl.PluralType.Cardinal, n: 0))
    ++ "," ++ fmt_plural(TautIntl.Intl.Intl.select_plural(locale: ar, rule_type: TautIntl.Intl.PluralType.Cardinal, n: 2))
    ++ "," ++ fmt_plural(TautIntl.Intl.Intl.select_plural(locale: ar, rule_type: TautIntl.Intl.PluralType.Cardinal, n: 5))
  let r_en = unwrap_t(TautIntl.Intl.Intl.format_relative(locale: en, style: TautIntl.Intl.RelativeStyle.Long, value: -1, unit: TautIntl.Intl.RelativeUnit.Day))
  let r_de = unwrap_t(TautIntl.Intl.Intl.format_relative(locale: de, style: TautIntl.Intl.RelativeStyle.Long, value: 3, unit: TautIntl.Intl.RelativeUnit.Hour))
  let col_base = Int.to_text(TautIntl.Intl.Intl.compare(locale: en, sensitivity: TautIntl.Intl.CollatorSensitivity.Base, a: "cafe", b: "Café"))
  let col_var = Int.to_text(TautIntl.Intl.Intl.compare(locale: en, sensitivity: TautIntl.Intl.CollatorSensitivity.Variant, a: "apple", b: "banana"))
  d_utc ++ "|" ++ d_ny ++ "|" ++ d_tok ++ "|" ++ c_usd ++ "|" ++ c_eur ++ "|" ++ c_jpy ++ "|" ++ pct ++ "|" ++ p_en ++ "|" ++ p_pl ++ "|" ++ p_ar ++ "|" ++ r_en ++ "|" ++ r_de ++ "|" ++ col_base ++ "|" ++ col_var
}

pub export fn intl_sim_suite() -> Text = with_layer(TautIntl.Intl.SimIntl, fn() => run_intl_suite())
pub export fn intl_live_suite() -> Text = with_layer(TautIntl.Intl.LiveIntl, fn() => run_intl_suite())
`,
    });

    const bld = runTautc(
      bin,
      liveStd,
      ["build", "--js", "--no-cache", consumerDir, "--out", distDir],
      { allowUnpinned: true },
    );
    check(bld.status === 0, `consumer build --js failed:\n${bld.stdout}\n${bld.stderr}`);

    // Stage package runtimes + `_taut_batch.mjs` at `<dist>/`
    cpSync(join(STD_DIR, "runtime/_taut_batch.mjs"), join(distDir, "_taut_batch.mjs"));
    cpSync(join(PKG_CRON, "runtime/taut_cron.mjs"), join(distDir, "taut_cron.mjs"));
    cpSync(join(PKG_INTL, "runtime/taut_intl.mjs"), join(distDir, "taut_intl.mjs"));

    // Prepare a dedicated `--sim` dist copy where `_taut_async.mjs` is `_taut_sim.mjs`
    // (matching `tautc test --sim` so `_tautBox`/`_tautUnbox` share one `_B` class!)
    const simDistDir = join(consumerDir, "dist_sim");
    cpSync(distDir, simDistDir, { recursive: true });
    cpSync(join(STD_DIR, "runtime/_taut_sim.mjs"), join(simDistDir, "_taut_async.mjs"));

    const batchMod = (await import(pathToFileURL(join(distDir, "Harness.BatchTests.mjs")).href)) as Record<
      string,
      (...args: unknown[]) => Promise<{ ok: boolean; value?: unknown; error?: unknown }>
    >;
    const batchInternal = (await import(
      pathToFileURL(join(distDir, "_internal/Harness.BatchTests.mjs")).href
    )) as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const batchSimInternal = (await import(
      pathToFileURL(join(simDistDir, "_internal/Harness.BatchTests.mjs")).href
    )) as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const batchRt = (await import(pathToFileURL(join(distDir, "_taut_batch.mjs")).href)) as {
      rtStats: () => [number, number, number, number];
      mk: (...args: unknown[]) => number;
      req: (...args: unknown[]) => Promise<unknown>;
      cls: (id: number) => void;
    };
    const batchSimRt = (await import(pathToFileURL(join(simDistDir, "_taut_batch.mjs")).href)) as {
      rtStats: () => [number, number, number, number];
    };
    const cronMod = (await import(pathToFileURL(join(distDir, "Harness.CronTests.mjs")).href)) as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const cronSimInternal = (await import(
      pathToFileURL(join(simDistDir, "_internal/Harness.CronTests.mjs")).href
    )) as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const cronSimRt = (await import(pathToFileURL(join(simDistDir, "taut_cron.mjs")).href)) as {
      getActiveCronStoreCount: () => number;
      store_create: () => number;
      store_compare_and_swap: (storeId: number, key: string, expectedFence: number, nextLease: Record<string, unknown>) => boolean;
      store_destroy: (storeId: number) => void;
    };
    const intlMod = (await import(pathToFileURL(join(distDir, "Harness.IntlTests.mjs")).href)) as Record<
      string,
      (...args: unknown[]) => { ok: boolean; value?: unknown; error?: unknown }
    >;
    const simRt = (await import(pathToFileURL(join(simDistDir, "_taut_async.mjs")).href)) as {
      runSimulation: (
        fn: (ctx: unknown) => Promise<unknown>,
        opts?: { seed?: number; maxSchedules?: number; dpor?: boolean },
      ) => Promise<{ ok: boolean; failure?: string; error?: unknown }>;
    };
    const servicesSimRt = (await import(pathToFileURL(join(simDistDir, "_taut_services.mjs")).href)) as {
      bindSimContext: (ctx: unknown) => () => void;
    };

    const getInternalFn = (
      mod: Record<string, unknown>,
      name: string,
    ): ((...args: unknown[]) => unknown) => {
      if (typeof mod[name] === "function") return mod[name] as (...args: unknown[]) => unknown;
      const keys = Object.keys(mod);
      const key =
        keys.find((k) => k.endsWith(`$${name}$raw`)) ??
        keys.find((k) => k.endsWith(`$$${name}`) || k.endsWith(`$${name}`));
      if (!key || typeof mod[key] !== "function") {
        throw new Error(`Internal fn '${name}' not found in [${keys.join(", ")}]`);
      }
      return mod[key] as (...args: unknown[]) => unknown;
    };

    const unwrapOk = (res: unknown, label: string): unknown => {
      const o = res as { ok?: boolean; value?: unknown; error?: unknown };
      check(o && o.ok === true, `${label} expected ok:true, got ${JSON.stringify(o)}`);
      return o?.value;
    };

    // =========================================================================
    // §2. Std.Batch (LIVE runtime + macrotask check + `--sim` SimClock!)
    // =========================================================================
    {
      // §2a. 50 concurrent same-key deduplication -> 1 batch call (LIVE)
      const r50 = unwrapOk(await batchMod.batch_dedup_50(), "§2a live dedup 50");
      check(
        r50 === "ok=50|calls=1|sizes=1|st_calls=1|st_total=50|st_dedup=49",
        `§2a live dedup 50 mismatch: got ${String(r50)}`,
      );

      // §2a-macrotask: verify flush happens on macrotask (NOT microtask starvation!)
      {
        const events: string[] = [];
        const { runAsync } = (await import(
          pathToFileURL(join(STD_DIR, "runtime/_taut_async.mjs")).href
        )) as { runAsync: (fn: (ctx: unknown) => Promise<unknown>) => Promise<unknown> };
        await runAsync(async (ctx) => {
          const bid = batchRt.mk(ctx, 8, 0, async (_fc: unknown, keys: string[]) => {
            events.push("flush:" + keys.join(","));
            return keys.map((k) => ({ _tag: 0, value: k }));
          });
          const p = batchRt.req(undefined, bid, "m1");
          queueMicrotask(() => events.push("microtask"));
          await p;
          batchRt.cls(bid);
        });
        check(
          events[0] === "microtask" && events[1] === "flush:m1",
          `§2a macrotask check failed: expected microtask before flush, got ${JSON.stringify(events)}`,
        );
      }

      // §2b. Multi-key chunk splitting + per-key error propagation (LIVE)
      const rSplit = unwrapOk(await batchMod.batch_chunk_split_and_errors(), "§2b live chunk split");
      check(
        rSplit === "ok=10|err=2|sizes=3,3,3,1|calls=4|dedup=2",
        `§2b live chunk split mismatch: got ${String(rSplit)}`,
      );

      // §2c/§2d/§2e. Partial-caller cancellation, all-caller cancellation, and pending cancellation
      // Exercised on compiled Taut `Std.Batch` under BOTH LIVE `runAsync` AND `--sim` `runSimulation`!
      const { runAsync } = (await import(
        pathToFileURL(join(distDir, "_taut_async.mjs")).href
      )) as {
        runAsync: (fn: (ctx: {
          withScope: (b: (sc: unknown) => Promise<unknown>) => Promise<unknown>;
          spawn: (f: (fc: unknown) => Promise<unknown>) => { join: () => Promise<unknown>; cancel: () => void };
          sleep: (ms: number) => Promise<void>;
        }) => Promise<unknown>) => Promise<unknown>;
      };

      const runCancelSuite = async (
        mod: Record<string, unknown>,
        ctx: {
          withScope: (b: (sc: unknown) => Promise<unknown>) => Promise<unknown>;
          spawn: (f: (fc: unknown) => Promise<unknown>) => { join: () => Promise<unknown>; cancel: () => void };
          sleep: (ms: number) => Promise<void>;
        },
        label: string,
      ) => {
        const fnNewRef = getInternalFn(mod, "batch_new_ref");
        const fnReadRef = getInternalFn(mod, "batch_read_ref");
        const fnMakeSlow = getInternalFn(mod, "batch_make_slow");
        const fnReqOne = getInternalFn(mod, "batch_req_one");
        const fnGetStats = getInternalFn(mod, "batch_get_stats");

        // Partial-caller cancel: cancel t1 while in-flight -> batch NOT aborted, t2 still receives Ok("done:shared")!
        await ctx.withScope(async (sc) => {
          const started = fnNewRef();
          const completed = fnNewRef();
          const mk = fnMakeSlow(sc, 5, 25, started, completed) as { value: unknown };
          const b = mk.value;
          const t1 = (sc as typeof ctx).spawn((fc) => fnReqOne(fc, b, "shared") as Promise<unknown>);
          const t2 = (sc as typeof ctx).spawn((fc) => fnReqOne(fc, b, "shared") as Promise<unknown>);
          await (sc as typeof ctx).sleep(12);
          t1.cancel();
          const r2 = (await t2.join()) as { value?: string };
          const st = fnGetStats(b) as {
            aborted_batches: number;
            cancelled_requests: number;
          };
          const compN = Number(fnReadRef(completed));
          check(
            r2?.value === "done:shared" && compN === 1 && st.aborted_batches === 0 && st.cancelled_requests === 1,
            `${label} partial cancel mismatch: r2=${JSON.stringify(r2)}, completed=${compN}, stats=${JSON.stringify(st)}`,
          );
        });

        // All-caller cancel: cancel BOTH t1 and t2 while in-flight -> batch IS aborted, resolver never completes!
        await ctx.withScope(async (sc) => {
          const started = fnNewRef();
          const completed = fnNewRef();
          const mk = fnMakeSlow(sc, 5, 100, started, completed) as { value: unknown };
          const b = mk.value;
          const t1 = (sc as typeof ctx).spawn((fc) => fnReqOne(fc, b, "abort_me") as Promise<unknown>);
          const t2 = (sc as typeof ctx).spawn((fc) => fnReqOne(fc, b, "abort_me") as Promise<unknown>);
          await (sc as typeof ctx).sleep(15);
          t1.cancel();
          t2.cancel();
          await (sc as typeof ctx).sleep(15);
          const st = fnGetStats(b) as {
            aborted_batches: number;
            cancelled_requests: number;
          };
          const startN = Number(fnReadRef(started));
          const compN = Number(fnReadRef(completed));
          check(
            startN === 1 && compN === 0 && st.aborted_batches === 1 && st.cancelled_requests === 2,
            `${label} all-cancel mismatch: started=${startN}, completed=${compN}, stats=${JSON.stringify(st)}`,
          );
        });

        // Pending cancel: cancel before flush_delay_ms expires -> resolver NEVER called!
        await ctx.withScope(async (sc) => {
          const started = fnNewRef();
          const completed = fnNewRef();
          const mk = fnMakeSlow(sc, 40, 20, started, completed) as { value: unknown };
          const b = mk.value;
          const t1 = (sc as typeof ctx).spawn((fc) => fnReqOne(fc, b, "ephemeral") as Promise<unknown>);
          await (sc as typeof ctx).sleep(5);
          t1.cancel();
          await (sc as typeof ctx).sleep(50);
          const st = fnGetStats(b) as {
            batch_calls: number;
            cancelled_requests: number;
          };
          const startN = Number(fnReadRef(started));
          check(
            startN === 0 && st.batch_calls === 0 && st.cancelled_requests === 1,
            `${label} pending-cancel mismatch: started=${startN}, stats=${JSON.stringify(st)}`,
          );
        });
      };

      await runAsync(async (ctx) => {
        await runCancelSuite(batchInternal, ctx, "§2c-e LIVE");
      });

      // §2f. Zero leaks after LIVE runs
      const liveLeaks = batchRt.rtStats();
      check(
        liveLeaks.every((n) => n === 0),
        `§2f LIVE Std.Batch leaked resources [batchers,timers,waiters,listeners]=${JSON.stringify(liveLeaks)}`,
      );

      // §2g. Deterministic `--sim` scheduler (`SimClock`) execution!
      let simDedupOut = "";
      let simChunkOut = "";
      let simClockOut = "";
      const simRes = await simRt.runSimulation(
        async (ctx) => {
          const unbind = servicesSimRt.bindSimContext(ctx);
          try {
            simDedupOut = String(await getInternalFn(batchSimInternal, "batch_dedup_50")(ctx));
            simChunkOut = String(await getInternalFn(batchSimInternal, "batch_chunk_split_and_errors")(ctx));
            simClockOut = String(await getInternalFn(batchSimInternal, "batch_sim_clock_check")(ctx));
            await runCancelSuite(batchSimInternal, ctx as Parameters<typeof runCancelSuite>[1], "§2g --sim");
            return true;
          } finally {
            unbind();
          }
        },
        { seed: 7, maxSchedules: 1, dpor: false },
      );
      check(simRes.ok === true, `§2g --sim Std.Batch simulation failed: ${simRes.failure ?? simRes.error}`);
      check(
        simDedupOut === "ok=50|calls=1|sizes=1|st_calls=1|st_total=50|st_dedup=49",
        `§2g --sim dedup 50 mismatch: ${simDedupOut}`,
      );
      const simChunkParts = Object.fromEntries(simChunkOut.split("|").map((p) => p.split("=")));
      const simChunkSizesSorted = String(simChunkParts.sizes ?? "").split(",").sort().join(",");
      check(
        simChunkParts.ok === "10" &&
          simChunkParts.err === "2" &&
          simChunkSizesSorted === "1,3,3,3" &&
          simChunkParts.calls === "4" &&
          simChunkParts.dedup === "2",
        `§2g --sim chunk split mismatch: ${simChunkOut}`,
      );
      check(
        simClockOut === "ok=20|calls=1|dedup=19|dt=25",
        `§2g --sim SimClock flush delay mismatch: ${simClockOut}`,
      );
      const simLeaks = batchSimRt.rtStats();
      check(
        simLeaks.every((n) => n === 0),
        `§2g --sim Std.Batch leaked resources=${JSON.stringify(simLeaks)}`,
      );
      console.log(`  [§2] Std.Batch LIVE + macrotask + --sim SimClock (dedup 50->1, chunks, partial/all cancel, 0 leaks, ${ENGINE}): OK`);
    }

    // =========================================================================
    // §3. taut-cron (Parser, Matches, Next-Tick Rollovers/Leap Year, 2-Node Lease)
    // =========================================================================
    {
      // Valid expressions
      for (const spec of [
        "* * * * *",
        "0 0 1 1 *",
        "*/15 * * * *",
        "10-30/5 9-17 * * 1-5",
        "0,15,30,45 8,12,18 * * 0,7",
        "5/20 * * * 5-7",
        "  */5\t*\t*\t*\t*  ",
      ]) {
        const st = unwrapOk(cronMod.cron_parse_status(spec), `§3a parse valid '${spec}'`);
        check(st === "OK", `§3a expected OK for '${spec}', got ${String(st)}`);
      }

      // Invalid expressions rejected with typed CronError
      const invalidCases: Array<[string, string]> = [
        ["", "ERR:EmptyExpression"],
        ["* * * *", "ERR:WrongFieldCount"],
        ["* * * * * *", "ERR:WrongFieldCount"],
        ["60 * * * *", "ERR:NumberOutOfRange"],
        ["* 24 * * *", "ERR:NumberOutOfRange"],
        ["* * 0 * *", "ERR:NumberOutOfRange"],
        ["* * 32 * *", "ERR:NumberOutOfRange"],
        ["* * * 13 *", "ERR:NumberOutOfRange"],
        ["* * * * 8", "ERR:NumberOutOfRange"],
        ["*/0 * * * *", "ERR:InvalidStep"],
        ["10-5 * * * *", "ERR:InvalidRange"],
        ["1,,2 * * * *", "ERR:InvalidList"],
        ["abc * * * *", "ERR:InvalidCharacter"],
      ];
      for (const [spec, exp] of invalidCases) {
        const st = unwrapOk(cronMod.cron_parse_status(spec), `§3a parse invalid '${spec}'`);
        check(st === exp, `§3a invalid '${spec}': expected ${exp}, got ${String(st)}`);
      }

      // Vixie DOM/DOW matching semantics
      check(
        unwrapOk(cronMod.cron_matches("0 0 15 * 1", 0, 0, 15, 3, 3), "§3b dom|dow dom hit") === "true",
        "§3b DOM=15 OR DOW=Mon must match 15th (Wed)",
      );
      check(
        unwrapOk(cronMod.cron_matches("0 0 15 * 1", 0, 0, 10, 3, 1), "§3b dom|dow dow hit") === "true",
        "§3b DOM=15 OR DOW=Mon must match Monday 10th",
      );
      check(
        unwrapOk(cronMod.cron_matches("0 0 15 * 1", 0, 0, 10, 3, 2), "§3b dom|dow miss") === "false",
        "§3b DOM=15 OR DOW=Mon must reject Tuesday 10th",
      );
      check(
        unwrapOk(cronMod.cron_matches("0 0 * * 7", 0, 0, 4, 1, 0), "§3b dow 7=Sun") === "true",
        "§3b DOW=7 must match Sunday (0)",
      );

      // next_tick_epoch_ms accuracy (minute rollover, month rollover, leap year Feb 29, DOW)
      const tickCases: Array<[string, string, number, string]> = [
        ["* * * * *", "2025-01-01T00:00:30.000Z", 120, "2025-01-01T00:01:00.000Z"],
        ["*/15 * * * *", "2025-01-01T00:15:00.000Z", 120, "2025-01-01T00:30:00.000Z"],
        ["0 0 1 * *", "2025-01-31T23:59:00.000Z", 1440, "2025-02-01T00:00:00.000Z"],
        ["0 0 31 * *", "2025-02-01T00:00:00.000Z", 90000, "2025-03-31T00:00:00.000Z"],
        ["0 0 29 2 *", "2024-02-28T12:00:00.000Z", 4000, "2024-02-29T00:00:00.000Z"],
        ["0 0 29 2 *", "2024-02-29T00:00:00.000Z", 2200000, "2028-02-29T00:00:00.000Z"],
        ["0 9 * * 1", "2025-01-01T00:00:00.000Z", 20000, "2025-01-06T09:00:00.000Z"],
      ];
      for (const [spec, afterIso, scanMins, expIso] of tickCases) {
        const got = unwrapOk(cronMod.cron_next_iso(spec, afterIso, scanMins), `§3c next(${spec})`);
        check(got === expIso, `§3c next('${spec}', '${afterIso}'): expected ${expIso}, got ${String(got)}`);
      }

      // CronLease state machine
      const leaseRes = unwrapOk(cronMod.cron_lease_state_machine(), "§3d CronLease state machine");
      check(
        leaseRes === "tokA=1|tokB=2|blocked=node-a|dupA=AlreadyFired|stale=LeaseLost|dupB=AlreadyFired|nextB=600000",
        `§3d CronLease mismatch: got ${String(leaseRes)}`,
      );

      // 2-node competing runner under deterministic SimClock (`--sim`)
      let twoNodeOut = "";
      const simCron = await simRt.runSimulation(
        async (ctx) => {
          const unbind = servicesSimRt.bindSimContext(ctx);
          try {
            twoNodeOut = String(await getInternalFn(cronSimInternal, "cron_two_node_sim")(ctx));
            return true;
          } finally {
            unbind();
          }
        },
        { seed: 1, maxSchedules: 4, dpor: true },
      );
      check(simCron.ok === true, `§3e 2-node SimClock cron failed: ${simCron.failure ?? simCron.error}`);
      const [cntStr, firesStr] = twoNodeOut.split("|");
      const entries = (firesStr ?? "").split(",").filter(Boolean);
      const tickSet = new Set(entries.map((e) => e.split("@")[1]?.split("#")[0]));
      check(cntStr === "5" && entries.length === 5, `§3e expected exactly 5 fires (5m..25m), got ${twoNodeOut}`);
      check(tickSet.size === 5, `§3e ZERO duplicate ticks allowed across 2 nodes, got ${twoNodeOut}`);
      check(
        ["300000", "600000", "900000", "1200000", "1500000"].every((t) => tickSet.has(t)),
        `§3e expected exact 5m ticks 300k..1500k, got ${twoNodeOut}`,
      );
      check(
        cronSimRt.getActiveCronStoreCount() === 0,
        `§3e leaked cron store count=${cronSimRt.getActiveCronStoreCount()}`,
      );

      // §3f. Opus P1-27 regression: atomic CAS contention (compiled Taut + direct runtime)
      const casRes = unwrapOk(await cronMod.cron_cas_contention(), "§3f P1-27 CAS contention");
      check(
        casRes === "acq=1,0|claim=1,0|race=1",
        `§3f P1-27 expected acq=1,0|claim=1,0|race=1, got ${String(casRes)}`,
      );
      {
        const sid = cronSimRt.store_create();
        try {
          const w1 = cronSimRt.store_compare_and_swap(sid, "k1", 0, {
            job_id: "k1",
            holder_id: "n1",
            fencing_token: 1,
            expires_at_ms: 5000,
            last_fired_tick_ms: -1,
          });
          const w2 = cronSimRt.store_compare_and_swap(sid, "k1", 0, {
            job_id: "k1",
            holder_id: "n2",
            fencing_token: 1,
            expires_at_ms: 5000,
            last_fired_tick_ms: -1,
          });
          const t1 = cronSimRt.store_compare_and_swap(sid, "k1", 1, {
            job_id: "k1",
            holder_id: "n1",
            fencing_token: 1,
            expires_at_ms: 5000,
            last_fired_tick_ms: 60000,
          });
          const t2 = cronSimRt.store_compare_and_swap(sid, "k1", 1, {
            job_id: "k1",
            holder_id: "n1",
            fencing_token: 1,
            expires_at_ms: 5000,
            last_fired_tick_ms: 60000,
          });
          const stale = cronSimRt.store_compare_and_swap(sid, "k1", 0, {
            job_id: "k1",
            holder_id: "n2",
            fencing_token: 2,
            expires_at_ms: 9000,
            last_fired_tick_ms: 60000,
          });
          check(
            w1 === true && w2 === false && t1 === true && t2 === false && stale === false,
            `§3f P1-27 direct CAS results mismatch: w1=${w1}, w2=${w2}, t1=${t1}, t2=${t2}, stale=${stale}`,
          );
        } finally {
          cronSimRt.store_destroy(sid);
        }
        check(cronSimRt.getActiveCronStoreCount() === 0, "§3f P1-27 zero leaked cron stores");
      }
      console.log(`  [§3] taut-cron parse/matches/next_tick (incl. Feb 29->2028) + atomic CAS + 2-node SimClock failover (${twoNodeOut}, 0 dupes, ${ENGINE}): OK`);
    }

    // =========================================================================
    // §4. taut-intl (Validation, Deterministic SimIntl & LiveIntl)
    // =========================================================================
    {
      check(unwrapOk(intlMod.intl_validate("locale", "en-US"), "§4a locale ok") === "OK:en-US", "§4a en-US valid");
      check(unwrapOk(intlMod.intl_validate("locale", "zh-Hans-CN"), "§4a zh-Hans-CN") === "OK:zh-Hans-CN", "§4a zh-Hans-CN valid");
      check(unwrapOk(intlMod.intl_validate("locale", ""), "§4a empty locale") === "ERR", "§4a empty locale rejected");
      check(unwrapOk(intlMod.intl_validate("locale", "en--US"), "§4a double dash") === "ERR", "§4a en--US rejected");
      check(unwrapOk(intlMod.intl_validate("tz", "America/New_York"), "§4a tz ok") === "OK:America/New_York", "§4a NY valid");
      check(unwrapOk(intlMod.intl_validate("tz", ""), "§4a tz empty") === "ERR", "§4a empty tz rejected");
      check(unwrapOk(intlMod.intl_validate("tz", "/UTC"), "§4a tz slash") === "ERR", "§4a /UTC rejected");
      check(unwrapOk(intlMod.intl_validate("currency", "EUR"), "§4a EUR") === "OK:EUR", "§4a EUR valid");
      check(unwrapOk(intlMod.intl_validate("currency", "usd"), "§4a usd") === "ERR", "§4a lowercase usd rejected");

      const simParts = String(unwrapOk(intlMod.intl_sim_suite(), "§4b SimIntl")).split("|");
      check(simParts[0] === "Jan 15, 2025, 12:30", `§4b SimIntl UTC datetime: got '${simParts[0]}'`);
      check(simParts[1] === "Jan 15, 2025, 07:30", `§4b SimIntl NY (-05:00) datetime: got '${simParts[1]}'`);
      check(simParts[2] === "2025年1月15日, 21:30", `§4b SimIntl Tokyo (+09:00) datetime: got '${simParts[2]}'`);
      check(simParts[3] === "$1,234.56", `§4b SimIntl USD: got '${simParts[3]}'`);
      check(simParts[4] === "1.234,56 €", `§4b SimIntl EUR de-DE: got '${simParts[4]}'`);
      check(simParts[5] === "¥1,235", `§4b SimIntl JPY: got '${simParts[5]}'`);
      check(simParts[6] === "42.5%", `§4b SimIntl percent: got '${simParts[6]}'`);
      check(simParts[7] === "one,other,two,few", `§4b SimIntl en plural: got '${simParts[7]}'`);
      check(simParts[8] === "one,few,many", `§4b SimIntl pl plural: got '${simParts[8]}'`);
      check(simParts[9] === "zero,two,few", `§4b SimIntl ar plural: got '${simParts[9]}'`);
      check(simParts[10] === "yesterday", `§4b SimIntl en relative: got '${simParts[10]}'`);
      check(simParts[11] === "in 3 Stunden", `§4b SimIntl de relative: got '${simParts[11]}'`);
      check(simParts[12] === "0", `§4b SimIntl base collator cafe==Café: got '${simParts[12]}'`);
      check(simParts[13] === "-1", `§4b SimIntl variant collator apple<banana: got '${simParts[13]}'`);

      const liveParts = String(unwrapOk(intlMod.intl_live_suite(), "§4c LiveIntl")).split("|");
      check(liveParts.length === 14 && liveParts.every((p) => p.length > 0 && !p.startsWith("ERR:")), `§4c LiveIntl all 14 outputs non-error: ${JSON.stringify(liveParts)}`);
      check(liveParts[0] !== liveParts[1], `§4c LiveIntl explicit UTC vs America/New_York must differ: '${liveParts[0]}' vs '${liveParts[1]}'`);
      check(liveParts[3].includes("1,234.56") && liveParts[3].includes("$"), `§4c LiveIntl USD: got '${liveParts[3]}'`);
      check(liveParts[7] === "one,other,two,few", `§4c LiveIntl en plural: got '${liveParts[7]}'`);
      check(liveParts[8] === "one,few,many", `§4c LiveIntl pl plural: got '${liveParts[8]}'`);
      check(liveParts[12] === "0" && liveParts[13] === "-1", `§4c LiveIntl collator: ${liveParts[12]}, ${liveParts[13]}`);
      console.log(`  [§4] taut-intl validation + SimIntl (deterministic) + LiveIntl (host JS Intl, ${ENGINE}): OK`);
    }

    // =========================================================================
    // §5. taut-dts-gen (Real std/ & packages/ + Multi-Type Runtime ABI + tsc --strict)
    // =========================================================================
    {
      const dtsWork = mkTmp("taut_s5_dts_");
      const demoProj = join(dtsWork, "demo_proj");
      const demoDist = join(dtsWork, "demo_dist");
      const demoSrcPath = join(demoProj, "src/Demo/Api.tt");

      writeFiles(demoProj, {
        "taut.toml": `[package]\nname = "demo_dts_api"\nversion = "0.1.0"\nedition = "2026"\n`,
        "src/Demo/Api.tt": `module Demo.Api
realm shared

import Core.Array
import Core.Bytes
import Core.Option
import Core.Outcome

pub opaque type AccountId = Text

pub struct LineItem {
  sku: Text,
  qty: Int,
  big_id: BigInt,
}

pub type OrderStatus =
  | Draft
  | Submitted(Int)
  | Split(Text, Int)
  | Shipped { carrier: Text, tag: Text }

pub error OrderError =
  | InvalidQty
  | NotFound(Text)

pub export fn make_order(sku: Text, qty: Int, big_id: BigInt) -> LineItem =
  LineItem { sku: sku, qty: qty, big_id: big_id }

pub export fn describe_status(code: Int) -> OrderStatus =
  if code == 0 {
    OrderStatus.Draft
  } else if code == 1 {
    OrderStatus.Submitted(42)
  } else if code == 2 {
    OrderStatus.Split("part-a", 3)
  } else {
    OrderStatus.Shipped { carrier: "UPS", tag: "priority" }
  }

pub export fn echo_bytes_len(payload: Core.Bytes.Bytes) -> Int =
  Core.Bytes.len(b: payload)

pub export fn fetch_async_status(code: Int) -> OrderStatus uses { Async } =
  describe_status(code: code)

pub export fn checked_qty(qty: Int) -> Int fails OrderError =
  if qty < 1 {
    fail OrderError.InvalidQty
  } else {
    qty
  }
`,
      });

      // Compile Demo.Api with `tautc build --js`
      const bDemo = runTautc(
        bin,
        liveStd,
        ["build", "--js", "--no-cache", demoProj, "--out", demoDist],
        { allowUnpinned: true },
      );
      check(bDemo.status === 0, `§5 Demo.Api build --js failed:\n${bDemo.stdout}\n${bDemo.stderr}`);
      cpSync(join(STD_DIR, "runtime/_taut_bytes.mjs"), join(demoDist, "_taut_bytes.mjs"));

      // Generate `.d.ts` via CLI on real `std/`, `packages/`, AND `Demo.Api.tt`!
      const genCases = [
        { name: "Std.Batch", inPath: join(STD_DIR, "Std/Batch.tt"), outPath: join(dtsWork, "Std.Batch.d.ts") },
        { name: "TautCron.Expr", inPath: join(PKG_CRON, "src/TautCron/Expr.tt"), outPath: join(dtsWork, "TautCron.Expr.d.ts") },
        { name: "TautCron.Lease", inPath: join(PKG_CRON, "src/TautCron/Lease.tt"), outPath: join(dtsWork, "TautCron.Lease.d.ts") },
        { name: "TautIntl.Intl", inPath: join(PKG_INTL, "src/TautIntl/Intl.tt"), outPath: join(dtsWork, "TautIntl.Intl.d.ts") },
        { name: "Demo.Api", inPath: demoSrcPath, outPath: join(dtsWork, "Demo.Api.d.ts") },
      ];

      for (const gc of genCases) {
        const cliRes = spawnSync(process.execPath, [DTS_CLI, gc.inPath, "--out", gc.outPath], {
          encoding: "utf8",
        });
        check(cliRes.status === 0, `§5 CLI failed on ${gc.name}: ${cliRes.stderr}`);
        const dts = readFileSync(gc.outPath, "utf8");
        check(!/\bany\b/.test(dts), `§5 generated ${gc.name}.d.ts must have 0 'any'`);
        check(dts.includes("readonly "), `§5 generated ${gc.name}.d.ts must emit readonly fields`);
      }

      // Also test `--int-mode bigint` + Schema declaration parsing
      const schemaDemoPath = join(dtsWork, "SchemaDemo.tt");
      const schemaDtsPath = join(dtsWork, "SchemaDemo.d.ts");
      writeFileSync(
        schemaDemoPath,
        `module Demo.SchemaMod
realm shared
pub struct User { id: Int, raw: Bytes }
pub schema UserSchema = User
pub fn load_user(id: Int) -> Outcome(User, Text) uses { Async } = Ok(User { id: id, raw: Bytes.empty() })
`,
        "utf8",
      );
      const cliBig = spawnSync(
        process.execPath,
        [DTS_CLI, schemaDemoPath, "--out", schemaDtsPath, "--int-mode", "bigint"],
        { encoding: "utf8" },
      );
      check(cliBig.status === 0, `§5 CLI --int-mode bigint failed: ${cliBig.stderr}`);
      const schemaDts = readFileSync(schemaDtsPath, "utf8");
      check(schemaDts.includes("readonly id: bigint;"), "§5 --int-mode bigint must emit bigint for Int");
      check(schemaDts.includes("readonly raw: Uint8Array;"), "§5 must emit Uint8Array for Bytes");
      check(schemaDts.includes("export declare const UserSchema: TautSchema<User>;"), "§5 must emit TautSchema<User>");
      check(schemaDts.includes("Promise<TautOutcome<User, string>>"), "§5 must emit Promise<TautOutcome<...>>");

      const demoDts = readFileSync(join(dtsWork, "Demo.Api.d.ts"), "utf8");
      check(demoDts.includes('readonly tag: "Draft"'), "§5 Demo.Api.d.ts unit variant tag");
      check(demoDts.includes('readonly tag: "Submitted"; readonly value: number'), "§5 Demo.Api.d.ts single-tuple variant");
      check(demoDts.includes('readonly tag: "Split"; readonly values: readonly [string, number]'), "§5 Demo.Api.d.ts multi-tuple variant");
      check(demoDts.includes('readonly tag: "Shipped"; readonly carrier: string; readonly $tag: string'), "§5 Demo.Api.d.ts record variant with $tag escape");
      check(demoDts.includes('readonly kind: "Demo.Api.OrderError.InvalidQty"; readonly message: string'), "§5 Demo.Api.d.ts error envelope kind/message");
      check(demoDts.includes("readonly big_id: bigint;"), "§5 Demo.Api.d.ts bigint for BigInt");
      check(demoDts.includes("payload: Uint8Array"), "§5 Demo.Api.d.ts Uint8Array for Bytes");
      check(demoDts.includes("Promise<TautOutcome<OrderStatus, TautBoundaryError>>"), "§5 Demo.Api.d.ts Promise<TautOutcome<...>> for async export");

      // Strict TypeScript check (`tsc --noEmit --strict`) across ALL generated `.d.ts` + consumer `.ts`!
      const tsConsumerPath = join(dtsWork, "consumer_check.ts");
      writeFileSync(
        tsConsumerPath,
        `import type { Batcher, BatchConfig, BatchError } from "./Std.Batch.js";
import type { CronExpr } from "./TautCron.Expr.js";
import type { CronLease, TickClaimOutcome } from "./TautCron.Lease.js";
import type { Locale, TimeZone, NumberStyle } from "./TautIntl.Intl.js";
import type { User } from "./SchemaDemo.js";
import * as Demo from "./Demo.Api.js";

function verifyTypes(
  b: Batcher<string, number, string>,
  cfg: BatchConfig,
  err: BatchError<string>,
  ce: CronExpr,
  cl: CronLease,
  tc: TickClaimOutcome,
  loc: Locale,
  tz: TimeZone,
  ns: NumberStyle,
  u: User,
): void {
  const _n: number = cfg.max_batch_size;
  const _id: bigint = u.id;
  const _raw: Uint8Array = u.raw;
  const _r = Demo.make_order("SKU-1", 3, 99n);
  if (_r.ok) {
    const _sku: string = _r.value.sku;
    const _qty: number = _r.value.qty;
    const _bid: bigint = _r.value.big_id;
    void [_sku, _qty, _bid];
  }
  const _s = Demo.describe_status(3);
  if (_s.ok && _s.value.tag === "Shipped") {
    const _carrier: string = _s.value.carrier;
    const _t: string = _s.value.$tag;
    void [_carrier, _t];
  }
  const _p: Promise<Demo.TautOutcome<Demo.OrderStatus, Demo.TautBoundaryError>> = Demo.fetch_async_status(1);
  void [b, err, ce, cl, tc, loc, tz, ns, _n, _id, _raw, _p];
}
export { verifyTypes };
`,
        "utf8",
      );

      const tscCheck = spawnSync(
        "tsc",
        [
          "--noEmit",
          "--strict",
          "--target",
          "ES2022",
          "--module",
          "NodeNext",
          "--moduleResolution",
          "NodeNext",
          "--skipLibCheck",
          tsConsumerPath,
        ],
        { cwd: dtsWork, encoding: "utf8" },
      );
      check(
        tscCheck.status === 0,
        `§5 tsc --noEmit --strict failed on generated .d.ts files:\n${tscCheck.stdout}\n${tscCheck.stderr}`,
      );

      // Verify generated `.d.ts` shapes match REAL compiled `Demo.Api.mjs` runtime JS values!
      const demoRt = (await import(pathToFileURL(join(demoDist, "Demo.Api.mjs")).href)) as {
        make_order: (sku: string, qty: number, big_id: bigint) => { ok: boolean; value: { sku: string; qty: number; big_id: bigint } };
        describe_status: (code: number) => { ok: boolean; value: Record<string, unknown> };
        fetch_async_status: (code: number) => Promise<{ ok: boolean; value: Record<string, unknown> }>;
        checked_qty: (qty: number) => { ok: boolean; value?: number; error?: Record<string, unknown> };
      };
      const ord = demoRt.make_order("SKU-9", 5, 1234567890123456789n);
      check(
        ord.ok === true &&
          ord.value.sku === "SKU-9" &&
          ord.value.qty === 5 &&
          ord.value.big_id === 1234567890123456789n &&
          Object.isFrozen(ord.value),
        `§5 runtime make_order ABI mismatch: ${JSON.stringify(ord, (_, v) => (typeof v === "bigint" ? `${v}n` : v))}`,
      );
      const st0 = demoRt.describe_status(0);
      const st1 = demoRt.describe_status(1);
      const st2 = demoRt.describe_status(2);
      const st3 = demoRt.describe_status(3);
      check(st0.ok && st0.value.tag === "Draft", `§5 runtime Draft ABI: ${JSON.stringify(st0)}`);
      check(st1.ok && st1.value.tag === "Submitted" && st1.value.value === 42, `§5 runtime Submitted ABI: ${JSON.stringify(st1)}`);
      check(
        st2.ok && st2.value.tag === "Split" && JSON.stringify(st2.value.values) === '["part-a",3]',
        `§5 runtime Split ABI: ${JSON.stringify(st2)}`,
      );
      check(
        st3.ok && st3.value.tag === "Shipped" && st3.value.carrier === "UPS" && st3.value.$tag === "priority",
        `§5 runtime Shipped ABI ($tag): ${JSON.stringify(st3)}`,
      );
      const stAsync = await demoRt.fetch_async_status(1);
      check(
        stAsync.ok && stAsync.value.tag === "Submitted" && stAsync.value.value === 42,
        `§5 runtime async Promise<TautOutcome> ABI: ${JSON.stringify(stAsync)}`,
      );
      const badQty = demoRt.checked_qty(0);
      check(
        badQty.ok === false && badQty.error?.kind === "Demo.Api.OrderError.InvalidQty",
        `§5 runtime fails OrderError ABI: ${JSON.stringify(badQty)}`,
      );
      console.log(`  [§5] taut-dts-gen (6 real modules, 0 'any', tsc --strict PASS, exact JS runtime ABI parity, ${ENGINE}): OK`);
    }

    // =========================================================================
    // §6. Process Hygiene (`zombieZ3 == 0`)
    // =========================================================================
    const z3After = countLiveZ3();
    check(z3After <= z3Before, `§6 zombie Z3 processes detected: before=${z3Before}, after=${z3After}`);
    console.log(`  [§6] Process hygiene: zombieZ3=${Math.max(0, z3After - z3Before)} (${ENGINE}): OK`);
  } finally {
    for (const d of temps) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\nSUMMARY (${ENGINE}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(`FATAL (${ENGINE}):`, err);
  process.exit(1);
});
