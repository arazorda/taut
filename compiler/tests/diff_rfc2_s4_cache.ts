/**
 * RFC-0002 Stage 4 (Phase 7B) — Hardened Singleflight `Std.Cache` Suite
 * (`std/Std/Cache.tt`, `std/runtime/_taut_cache.{mjs,d.ts}`)
 *
 * Runs cleanly under BOTH Bun (JSC) and Node (V8):
 *   bun run compiler/tests/diff_rfc2_s4_cache.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_rfc2_s4_cache.ts --bin <path-to-tautc>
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

interface CmdResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

let passed = 0;
let failed = 0;

function check(cond: unknown, msg: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERT FAIL: ${msg}`);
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
      "/tmp/tautc-s1b",
      "/tmp/tautc_s0_opt3",
      "/tmp/tautc-s0-rfc2",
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

function runBin(bin: string, args: string[], cwd?: string): CmdResult {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeProjFile(root: string, rel: string, content: string): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, "utf8");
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

/**
 * Stages a temporary sidecar copy containing all live `std/` files (including
 * `Std/Cache.tt`, `runtime/_taut_cache.mjs`, `runtime/_taut_cache.d.ts`) with a
 * freshly hashed temporary `manifest.json` so we test real `import Std.Cache`
 * with `--allow-unpinned-std` without modifying `std/manifest.json`.
 */
function createStage4StdSidecar(baseTmp: string): string {
  const stdCopy = join(baseTmp, "std_s4");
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

function errKind(res: any): string {
  return String(res?.error?.kind ?? res?.error?.message ?? res?.failure ?? "");
}

async function main(): Promise<void> {
  const bin = parseBin();
  const engine = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : "Node";
  console.log(`=== RFC-0002 Stage 4 Std.Cache Suite (${engine}, bin=${bin}) ===`);

  const tmpDirs: string[] = [];
  const mkTmp = (prefix: string): string => {
    const d = mkdtempSync(join(tmpdir(), prefix));
    tmpDirs.push(d);
    return d;
  };

  const baseTmp = mkTmp("taut_s4_cache_");
  const stdDir = createStage4StdSidecar(baseTmp);

  try {
    // -------------------------------------------------------------------------
    // §0. Format, tsc --strict, Gzip-9 Budget, 0 shift(), 0 B Unused & Realm
    // -------------------------------------------------------------------------
    {
      const cacheTt = join(STD_DIR, "Std/Cache.tt");
      const cacheMjs = join(STD_DIR, "runtime/_taut_cache.mjs");
      const cacheDts = join(STD_DIR, "runtime/_taut_cache.d.ts");

      check(existsSync(cacheTt), "§0 missing std/Std/Cache.tt");
      check(existsSync(cacheMjs), "§0 missing std/runtime/_taut_cache.mjs");
      check(existsSync(cacheDts), "§0 missing std/runtime/_taut_cache.d.ts");

      const fmt = runBin(bin, ["fmt", "--check", cacheTt]);
      check(fmt.status === 0, `§0 tautc fmt --check failed on std/Std/Cache.tt: ${fmt.stdout}\n${fmt.stderr}`);

      const tsc = runBin("tsc", ["--noEmit", "--strict", cacheDts]);
      check(tsc.status === 0, `§0 tsc --noEmit --strict failed on _taut_cache.d.ts: ${tsc.stdout}\n${tsc.stderr}`);

      const cacheBytes = readFileSync(cacheMjs);
      const cacheGz9 = gzipSync(cacheBytes, { level: 9 }).length;
      check(
        cacheGz9 <= 2253,
        `§0 _taut_cache.mjs gzip-9 ${cacheGz9} B exceeds 2,253 B (2.2 KiB) budget (raw=${cacheBytes.length} B)`,
      );

      const cacheSrc = cacheBytes.toString("utf8");
      check(!/\.shift\s*\(/.test(cacheSrc), "§0 _taut_cache.mjs must have ZERO Array.shift() calls");
      check(!/\bimport\b|\brequire\s*\(/.test(cacheSrc), "§0 _taut_cache.mjs must have ZERO external dependencies");

      const ttSrc = readFileSync(cacheTt, "utf8");
      check(ttSrc.includes("module Std.Cache"), "§0 Std/Cache.tt must declare module Std.Cache");
      check(ttSrc.includes("level L1"), "§0 Std/Cache.tt must declare level L1");
      check(ttSrc.includes("realm shared"), "§0 Std/Cache.tt must declare realm shared");

      // Pure module emits 0 B of `_taut_cache.mjs`
      const pureProj = mkTmp("taut_s4_pure_");
      const pureOut = join(pureProj, "out");
      writeProjFile(
        pureProj,
        "src/App/Pure.tt",
        `module App.Pure
level L3
realm shared
pub export fn inc(x: Int) -> Int
  requires x >= -1000 && x <= 1000
= x + 1
`,
      );
      const bp = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "build", "--js", "--no-cache", pureProj, "--out", pureOut]);
      check(bp.status === 0, `§0 pure build failed: ${bp.stderr}`);
      const pureJs = readFileSync(join(pureOut, "_internal/App.Pure.mjs"), "utf8");
      check(!pureJs.includes("_taut_cache.mjs"), "§0 pure project must NOT import _taut_cache.mjs (0 B unused)");
      check(!existsSync(join(pureOut, "_taut_cache.mjs")), "§0 pure project must NOT emit _taut_cache.mjs");

      // Client-realm compatibility (`realm shared` usable in `realm client`)
      const clientProj = mkTmp("taut_s4_client_");
      writeProjFile(
        clientProj,
        "src/App/ClientUse.tt",
        `module App.ClientUse
level L1
realm client
import Std.Cache
pub fn lookup() -> Int fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make_sync(
      scope: s,
      config: Std.Cache.default_config(max_entries: 4, ttl_ms: 0),
      loader: fn(_k) => Ok(7),
    )?
    match Std.Cache.get(cache: c, key: "a").await? {
      Ok(v) => v,
      Fail(_) => -1,
    }
  }).await
}
`,
      );
      const cChk = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "check", "--json", clientProj]);
      check(cChk.status === 0, `§0 realm client must be allowed to import Std.Cache: ${cChk.stdout}`);

      console.log(
        `  [§0] fmt --check, tsc --strict, gzip-9 (${cacheGz9} B <= 2,253 B, raw=${cacheBytes.length} B), 0 shift(), 0 B unused, realm shared (${engine}): OK`,
      );
    }

    // -------------------------------------------------------------------------
    // §1. Static Region Safety (ScopeEscapeForbidden) & Effect Charging
    // -------------------------------------------------------------------------
    {
      const runNeg = (name: string, src: string, expectedCodes: string[]): void => {
        const negProj = mkTmp(`taut_s4_neg_${name}_`);
        writeProjFile(negProj, "src/App/Neg.tt", src);
        const r = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "check", "--json", negProj]);
        check(r.status !== 0, `§1 negative '${name}' must fail tautc check`);
        let codes: string[] = [];
        try {
          const parsed = JSON.parse(r.stdout.trim()) as { diagnostics?: Array<{ code: string }> };
          codes = (parsed.diagnostics ?? []).map((d) => d.code);
        } catch {
          codes = [];
        }
        check(
          expectedCodes.some((c) => codes.includes(c)),
          `§1 negative '${name}' expected one of [${expectedCodes.join(", ")}], got [${codes.join(", ")}]\n${r.stdout}`,
        );
      };

      runNeg(
        "cache_escape_sync",
        `module App.Neg
level L1
realm server
import Std.Cache
pub fn leak() -> Std.Cache.Cache(StaticText, Int, StaticText) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    Std.Cache.make_sync(
      scope: s,
      config: Std.Cache.default_config(max_entries: 4, ttl_ms: 0),
      loader: fn(_k) => Ok(1),
    )?
  }).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      runNeg(
        "cache_escape_async",
        `module App.Neg
level L1
realm server
import Std.Cache
pub fn leak() -> Std.Cache.Cache(StaticText, Int, StaticText) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    Std.Cache.make(
      scope: s,
      config: Std.Cache.default_config(max_entries: 4, ttl_ms: 0),
      loader: fn(_k) => {
        Scope.sleep(1).await
        Ok(1)
      },
    ).await?
  }).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      runNeg(
        "cache_escape_ref",
        `module App.Neg
level L1
realm server
import Core.Option
import Std.Cache
pub fn leak() -> Unit fails Std.Cache.CacheError uses { Async } = {
  let slot: Ref(Core.Option.Option(Std.Cache.Cache(StaticText, Int, StaticText))) = Ref.new(Core.Option.Option.None)
  with_scope(fn(s) => {
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make_sync(
      scope: s,
      config: Std.Cache.default_config(max_entries: 4, ttl_ms: 0),
      loader: fn(_k) => Ok(1),
    )?
    Ref.set(slot, Core.Option.Option.Some(c))
  }).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      runNeg(
        "cache_escape_outer_spawn",
        `module App.Neg
level L1
realm server
import Std.Cache
pub fn leak() -> Unit fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(outer) => {
    with_scope(fn(inner) => {
      let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make_sync(
        scope: inner,
        config: Std.Cache.default_config(max_entries: 4, ttl_ms: 0),
        loader: fn(_k) => Ok(1),
      )?
      let _t = Scope.spawn(outer, fn() => {
        let _ = Std.Cache.peek(cache: c, key: "k")
        ()
      })
      ()
    }).await
  }).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      runNeg(
        "cache_escape_option_wrap",
        `module App.Neg
level L1
realm server
import Core.Option
import Std.Cache
pub fn leak() -> Core.Option.Option(Std.Cache.Cache(StaticText, Int, StaticText)) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make_sync(
      scope: s,
      config: Std.Cache.default_config(max_entries: 4, ttl_ms: 0),
      loader: fn(_k) => Ok(1),
    )?
    Core.Option.Option.Some(c)
  }).await
}
`,
        ["ScopeEscapeForbidden", "RegionEscape"],
      );

      // Effect charging: loader uses `Backend` cap, caller omits `Backend` -> rejected!
      runNeg(
        "cache_missing_loader_cap",
        `module App.Neg
level L1
realm server
import Std.Cache
pub cap Backend in realm server {
  pub fn load(k: StaticText) -> Int
}
pub fn bad_make() -> Unit fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let _c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make(
      scope: s,
      config: Std.Cache.default_config(max_entries: 4, ttl_ms: 0),
      loader: fn(k) => Ok(Backend.load(k)),
    ).await?
    ()
  }).await
}
`,
        ["MissingCapability", "EffectViolation", "UnhandledEffect", "CapabilityNotInScope"],
      );

      console.log(`  [§1] Static region safety (5 ScopeEscapeForbidden vectors + effect charging, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // Build Full Integrated Cache Harness (`App.CacheHarness`)
    // -------------------------------------------------------------------------
    const proj = mkTmp("taut_s4_full_");
    const outDir = join(proj, "out");

    writeProjFile(
      proj,
      "src/App/CacheHarness.tt",
      `module App.CacheHarness
level L1
realm server

import Core.Array
import Core.Option
import Std.Cache
import Std.Sync

pub cap Store in realm server {
  pub fn fetch(k: StaticText) -> Int
}

pub layer StaticStore provides { Store } = provide {
  Store: { fetch: fn(k) => if k == "a" { 111 } else { 222 } },
}

pub layer OtherStore provides { Store } = provide {
  Store: { fetch: fn(_k) => 999 },
}

pub struct UserKey {
  tenant: Text,
  id: Int,
}

fn opt_or(opt: Core.Option.Option(Int), fallback: Int) -> Int = match opt {
  Core.Option.Option.Some(v) => v,
  Core.Option.Option.None => fallback,
}

fn out_or(res: Outcome(Int, StaticText), fallback: Int) -> Int = match res {
  Ok(v) => v,
  Fail(_) => fallback,
}

fn repeat_async(
  i: Int,
  n: Int,
  f: fn(Int) -> Unit uses { Async },
) -> Unit
  uses { Async }
= if i >= n {
  ()
} else {
  f(i).await
  repeat_async(i: i + 1, n: n, f: f).await
}

fn repeat_sync(
  i: Int,
  n: Int,
  f: fn(Int) -> Unit,
) -> Unit
= if i >= n {
  ()
} else {
  f(i)
  repeat_sync(i: i + 1, n: n, f: f)
}

-- =========================================================================
-- §2. Config validation, sync/async/cap loaders, key_of, peek, set, inv
-- =========================================================================
pub export fn cfg_bad(max_e: Int, ttl: Int, nttl: Int, max_inf: Int) -> Unit fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let _c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make_sync(
      scope: s,
      config: Std.Cache.CacheConfig {
        max_entries: max_e,
        ttl_ms: ttl,
        negative_ttl_ms: nttl,
        max_inflight: max_inf,
      },
      loader: fn(_k) => Ok(1),
    )?
    ()
  }).await
}

pub export fn sync_and_cap_loaders() -> (Int, Int, Int, Int, Int, Int) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    -- Pure sync loader via make_sync
    let sc: Std.Cache.Cache(Int, Int, StaticText) = Std.Cache.make_sync(
      scope: s,
      config: Std.Cache.default_config(max_entries: 8, ttl_ms: 0),
      loader: fn(k) => Ok(k * 10),
    )?
    let p0 = opt_or(opt: Std.Cache.peek(cache: sc, key: 5), fallback: -1)
    let v1 = out_or(res: Std.Cache.get(cache: sc, key: 5).await?, fallback: -2)
    let p1 = opt_or(opt: Std.Cache.peek(cache: sc, key: 5), fallback: -3)

    -- Pure sync loader passed to make_sync_with_key
    let sk: Std.Cache.Cache(UserKey, Int, StaticText) = Std.Cache.make_sync_with_key(
      scope: s,
      config: Std.Cache.default_config(max_entries: 8, ttl_ms: 0),
      key_of: fn(u) => u.tenant,
      loader: fn(u) => Ok(u.id + 7),
    )?
    let v_sk = out_or(res: Std.Cache.get(cache: sk, key: UserKey { tenant: "x", id: 3 }).await?, fallback: -5)

    -- Pure sync loader passed directly to make (eta-adapted automatically!)
    let sp: Std.Cache.Cache(Int, Int, StaticText) = Std.Cache.make(
      scope: s,
      config: Std.Cache.default_config(max_entries: 8, ttl_ms: 0),
      loader: fn(k) => Ok(k + 7),
    ).await?
    let v_sp = out_or(res: Std.Cache.get(cache: sp, key: 10).await?, fallback: -6)

    -- Cross-tenant capability isolation: construct under StaticStore (111),
    -- invoke get under OtherStore (999) -> MUST still use StaticStore (111)!
    let cc: Std.Cache.Cache(StaticText, Int, StaticText) = with_layer(StaticStore, fn() => {
      Std.Cache.make(
        scope: s,
        config: Std.Cache.default_config(max_entries: 8, ttl_ms: 0),
        loader: fn(k) => Ok(Store.fetch(k)),
      ).await?
    }).await
    let v2 = with_layer(OtherStore, fn() => {
      out_or(res: Std.Cache.get(cache: cc, key: "a").await?, fallback: -4)
    }).await
    (p0, v1, p1, v2, v_sk, v_sp)
  }).await
}

pub export fn custom_key_of_coalesces() -> (Int, Int, Int, Int) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let calls = Ref.new(0)
    let c: Std.Cache.Cache(UserKey, Int, StaticText) = Std.Cache.make_with_key(
      scope: s,
      config: Std.Cache.default_config(max_entries: 8, ttl_ms: 0),
      key_of: fn(u) => u.tenant,
      loader: fn(u) => {
        Ref.set(calls, Ref.get(calls) + 1)
        Scope.sleep(10).await
        Ok(u.id + 100)
      },
    ).await?
    -- Two distinct UserKey structs sharing tenant "t1" map to same canonical key!
    let t1 = Scope.spawn(s, fn() => out_or(res: Std.Cache.get(cache: c, key: UserKey { tenant: "t1", id: 1 }).await?, fallback: -1))
    let t2 = Scope.spawn(s, fn() => out_or(res: Std.Cache.get(cache: c, key: UserKey { tenant: "t1", id: 2 }).await?, fallback: -1))
    let r1 = Task.join(t1).await
    let r2 = Task.join(t2).await
    let st = Std.Cache.stats(cache: c)
    (Ref.get(calls), r1, r2, st.entries)
  }).await
}

pub export fn set_invalidate_and_epoch() -> (Int, Bool, Bool, Int, Int, Int) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let gen = Ref.new(0)
    let started = Std.Sync.latch_make(scope: s, open: false)
    let release = Std.Sync.latch_make(scope: s, open: false)
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make_async(
      scope: s,
      config: Std.Cache.default_config(max_entries: 8, ttl_ms: 0),
      loader: fn(_k) => {
        let g = Ref.get(gen) + 1
        Ref.set(gen, g)
        if g == 1 {
          Std.Sync.latch_open(l: started).await
          Std.Sync.latch_await(l: release).await
          Ok(100)
        } else {
          Ok(g * 100)
        }
      },
    ).await?

    -- Start inflight gen 1, then overwrite with set("k", 999) BEFORE gen 1 finishes!
    let t1 = Scope.spawn(s, fn() => out_or(res: Std.Cache.get(cache: c, key: "k").await?, fallback: -1))
    Std.Sync.latch_await(l: started).await
    Std.Cache.set(cache: c, key: "k", value: 999)
    Std.Sync.latch_open(l: release).await
    let _ = Task.join(t1).await
    -- Stale gen 1 (100) MUST NOT overwrite set("k", 999)!
    let after_set = opt_or(opt: Std.Cache.peek(cache: c, key: "k"), fallback: -1)

    let inv1 = Std.Cache.invalidate(cache: c, key: "k")
    let inv2 = Std.Cache.invalidate(cache: c, key: "k")
    let after_inv = opt_or(opt: Std.Cache.peek(cache: c, key: "k"), fallback: -1)

    Std.Cache.set(cache: c, key: "x", value: 1)
    Std.Cache.set(cache: c, key: "y", value: 2)
    Std.Cache.invalidate_all(cache: c)
    let st = Std.Cache.stats(cache: c)
    let fresh = out_or(res: Std.Cache.get(cache: c, key: "x").await?, fallback: -1)
    (after_set, inv1, inv2, after_inv, st.entries, fresh)
  }).await
}

pub export fn max_inflight_bounds_distinct_misses() -> (Bool, Int, Int) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let started = Std.Sync.latch_make(scope: s, open: false)
    let release = Std.Sync.latch_make(scope: s, open: false)
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make(
      scope: s,
      config: Std.Cache.CacheConfig { max_entries: 8, ttl_ms: 0, negative_ttl_ms: 0, max_inflight: 1 },
      loader: fn(k) => {
        Std.Sync.latch_open(l: started).await
        Std.Sync.latch_await(l: release).await
        Ok(if k == "k1" { 10 } else { 20 })
      },
    ).await?

    let t1 = Scope.spawn(s, fn() => out_or(res: Std.Cache.get(cache: c, key: "k1").await?, fallback: -1))
    Std.Sync.latch_await(l: started).await
    -- Coalesced waiter on SAME key "k1" must still join even at max_inflight = 1!
    let t1b = Scope.spawn(s, fn() => out_or(res: Std.Cache.get(cache: c, key: "k1").await?, fallback: -1))
    -- Distinct key "k2" must fail fast with InflightLimitExceeded!
    let rejected = Ref.new(false)
    try {
      let _ = Std.Cache.get(cache: c, key: "k2").await?
      ()
    } catch {
      Std.Cache.CacheError.InflightLimitExceeded => Ref.set(rejected, true),
      Std.Cache.CacheError.InvalidConfig => (),
      Std.Cache.CacheError.Closed => (),
    }
    Std.Sync.latch_open(l: release).await
    let v1 = Task.join(t1).await
    let v1b = Task.join(t1b).await
    (Ref.get(rejected), v1, v1b)
  }).await
}

-- =========================================================================
-- §3. Singleflight 100 Concurrent Waiters -> Exactly 1 Loader Call
-- =========================================================================
pub export fn singleflight_100_waiters() -> (Int, Int, Int, Int, Int, Int, Int, Int) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let calls = Ref.new(0)
    let sum = Ref.new(0)
    let bad = Ref.new(0)
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make(
      scope: s,
      config: Std.Cache.default_config(max_entries: 16, ttl_ms: 0),
      loader: fn(_k) => {
        Ref.set(calls, Ref.get(calls) + 1)
        Scope.sleep(20).await
        Ok(42)
      },
    ).await?
    with_scope(fn(ws) => {
      repeat_async(i: 0, n: 100, f: fn(_idx) => {
        let _t = Scope.spawn(ws, fn() => {
          try {
            let v = out_or(res: Std.Cache.get(cache: c, key: "hot").await?, fallback: -99)
            Ref.set(sum, Ref.get(sum) + v)
            if v != 42 { Ref.set(bad, Ref.get(bad) + 1) } else { () }
          } catch {
            Std.Cache.CacheError.InvalidConfig => Ref.set(bad, Ref.get(bad) + 1),
            Std.Cache.CacheError.Closed => Ref.set(bad, Ref.get(bad) + 1),
            Std.Cache.CacheError.InflightLimitExceeded => Ref.set(bad, Ref.get(bad) + 1),
          }
        })
        ()
      }).await
    }).await
    let st1 = Std.Cache.stats(cache: c)
    -- Follow-up warm get must be a cache hit!
    let warm = out_or(res: Std.Cache.get(cache: c, key: "hot").await?, fallback: -1)
    let st2 = Std.Cache.stats(cache: c)
    (Ref.get(calls), Ref.get(sum), Ref.get(bad), st1.misses, st1.loads, st1.inflight, warm, st2.hits)
  }).await
}

-- =========================================================================
-- §4. Ref-Counted Cancellation: 1/100, 99/100, 100/100, Stale Gen Discarded
-- =========================================================================
pub export fn cancel_1_of_100_continues() -> (Int, Int, Int, Int, Int) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let calls = Ref.new(0)
    let sum = Ref.new(0)
    let bad = Ref.new(0)
    let started = Std.Sync.latch_make(scope: s, open: false)
    let release = Std.Sync.latch_make(scope: s, open: false)
    let fm: Std.Sync.FiberMap(Int) = Std.Sync.fibermap_make(scope: s)
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make(
      scope: s,
      config: Std.Cache.default_config(max_entries: 16, ttl_ms: 0),
      loader: fn(_k) => {
        Ref.set(calls, Ref.get(calls) + 1)
        Std.Sync.latch_open(l: started).await
        Std.Sync.latch_await(l: release).await
        Ok(77)
      },
    ).await?

    -- Start waiter #0 first and wait until loader has started
    try {
      Std.Sync.fibermap_run_latest(fm: fm, key: 0, body: fn() => {
        try {
          let _ = Std.Cache.get(cache: c, key: "k").await?
          ()
        } catch {
          Std.Cache.CacheError.InvalidConfig => (),
          Std.Cache.CacheError.Closed => (),
          Std.Cache.CacheError.InflightLimitExceeded => (),
        }
      }).await?
    } catch {
      Std.Sync.SyncError.InvalidPermits => (),
      Std.Sync.SyncError.ExceedsMaxPermits => (),
      Std.Sync.SyncError.Closed => (),
      Std.Sync.SyncError.EmptyTasks => (),
      Std.Sync.SyncError.AllFailed => (),
      Std.Sync.SyncError.CrashLoop => (),
      Std.Sync.SyncError.InvalidConfig => (),
    }
    Std.Sync.latch_await(l: started).await

    -- Spawn waiters #1..#99 (99 more waiters joining same inflight!)
    repeat_async(i: 1, n: 100, f: fn(idx) => {
      try {
        Std.Sync.fibermap_run_latest(fm: fm, key: idx, body: fn() => {
          try {
            let v = out_or(res: Std.Cache.get(cache: c, key: "k").await?, fallback: -99)
            Ref.set(sum, Ref.get(sum) + v)
            if v != 77 { Ref.set(bad, Ref.get(bad) + 1) } else { () }
          } catch {
            Std.Cache.CacheError.InvalidConfig => Ref.set(bad, Ref.get(bad) + 1),
            Std.Cache.CacheError.Closed => Ref.set(bad, Ref.get(bad) + 1),
            Std.Cache.CacheError.InflightLimitExceeded => Ref.set(bad, Ref.get(bad) + 1),
          }
        }).await?
      } catch {
        Std.Sync.SyncError.InvalidPermits => (),
        Std.Sync.SyncError.ExceedsMaxPermits => (),
        Std.Sync.SyncError.Closed => (),
        Std.Sync.SyncError.EmptyTasks => (),
        Std.Sync.SyncError.AllFailed => (),
        Std.Sync.SyncError.CrashLoop => (),
        Std.Sync.SyncError.InvalidConfig => (),
      }
    }).await
    Scope.sleep(10).await

    -- Cancel waiter #0! Loader MUST continue for #1..#99!
    let _ = Std.Sync.fibermap_cancel(fm: fm, key: 0).await
    Std.Sync.latch_open(l: release).await
    Std.Sync.fibermap_await_all(fm: fm).await
    let st = Std.Cache.stats(cache: c)
    (Ref.get(calls), Ref.get(sum), Ref.get(bad), st.cancelled_loads, st.inflight)
  }).await
}

pub export fn cancel_99_of_100_survivor_wins() -> (Int, Int, Int, Int, Int) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let calls = Ref.new(0)
    let survivor_val = Ref.new(-1)
    let started = Std.Sync.latch_make(scope: s, open: false)
    let release = Std.Sync.latch_make(scope: s, open: false)
    let fm: Std.Sync.FiberMap(Int) = Std.Sync.fibermap_make(scope: s)
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make(
      scope: s,
      config: Std.Cache.default_config(max_entries: 16, ttl_ms: 0),
      loader: fn(_k) => {
        Ref.set(calls, Ref.get(calls) + 1)
        Std.Sync.latch_open(l: started).await
        Std.Sync.latch_await(l: release).await
        Ok(88)
      },
    ).await?

    repeat_async(i: 0, n: 100, f: fn(idx) => {
      try {
        Std.Sync.fibermap_run_latest(fm: fm, key: idx, body: fn() => {
          try {
            let v = out_or(res: Std.Cache.get(cache: c, key: "k").await?, fallback: -99)
            if idx == 50 { Ref.set(survivor_val, v) } else { () }
          } catch {
            Std.Cache.CacheError.InvalidConfig => (),
            Std.Cache.CacheError.Closed => (),
            Std.Cache.CacheError.InflightLimitExceeded => (),
          }
        }).await?
      } catch {
        Std.Sync.SyncError.InvalidPermits => (),
        Std.Sync.SyncError.ExceedsMaxPermits => (),
        Std.Sync.SyncError.Closed => (),
        Std.Sync.SyncError.EmptyTasks => (),
        Std.Sync.SyncError.AllFailed => (),
        Std.Sync.SyncError.CrashLoop => (),
        Std.Sync.SyncError.InvalidConfig => (),
      }
    }).await
    Std.Sync.latch_await(l: started).await
    Scope.sleep(10).await

    -- Cancel waiters 0..49 and 51..99, leaving ONLY middle waiter #50 alive!
    repeat_async(i: 0, n: 50, f: fn(idx) => {
      let _ = Std.Sync.fibermap_cancel(fm: fm, key: idx).await
      ()
    }).await
    repeat_async(i: 51, n: 100, f: fn(idx) => {
      let _ = Std.Sync.fibermap_cancel(fm: fm, key: idx).await
      ()
    }).await

    Std.Sync.latch_open(l: release).await
    Std.Sync.fibermap_await_all(fm: fm).await
    let st = Std.Cache.stats(cache: c)
    (Ref.get(calls), Ref.get(survivor_val), st.cancelled_loads, st.inflight, st.entries)
  }).await
}

pub export fn cancel_all_100_aborts_loader_and_fresh_gen_wins() -> (Int, Bool, Int, Int, Int, Int) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let calls = Ref.new(0)
    let gen1_aborted = Ref.new(false)
    let g1_started = Std.Sync.latch_make(scope: s, open: false)
    let fm: Std.Sync.FiberMap(Int) = Std.Sync.fibermap_make(scope: s)
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make(
      scope: s,
      config: Std.Cache.default_config(max_entries: 16, ttl_ms: 0),
      loader: fn(_k) => {
        let g = Ref.get(calls) + 1
        Ref.set(calls, g)
        if g == 1 {
          with_scope(fn(ls) => {
            Scope.on_abort(ls, fn() => Ref.set(gen1_aborted, true))
            Std.Sync.latch_open(l: g1_started).await
            Scope.sleep(5000).await
            Ok(111)
          }).await
        } else {
          Scope.sleep(5).await
          Ok(222)
        }
      },
    ).await?

    repeat_async(i: 0, n: 100, f: fn(idx) => {
      try {
        Std.Sync.fibermap_run_latest(fm: fm, key: idx, body: fn() => {
          try {
            let _ = Std.Cache.get(cache: c, key: "k").await?
            ()
          } catch {
            Std.Cache.CacheError.InvalidConfig => (),
            Std.Cache.CacheError.Closed => (),
            Std.Cache.CacheError.InflightLimitExceeded => (),
          }
        }).await?
      } catch {
        Std.Sync.SyncError.InvalidPermits => (),
        Std.Sync.SyncError.ExceedsMaxPermits => (),
        Std.Sync.SyncError.Closed => (),
        Std.Sync.SyncError.EmptyTasks => (),
        Std.Sync.SyncError.AllFailed => (),
        Std.Sync.SyncError.CrashLoop => (),
        Std.Sync.SyncError.InvalidConfig => (),
      }
    }).await
    Std.Sync.latch_await(l: g1_started).await
    Scope.sleep(10).await

    -- Cancel ALL 100 waiters -> waiters == 0 -> loader child scope aborted & inflight retired!
    repeat_async(i: 0, n: 100, f: fn(idx) => {
      let _ = Std.Sync.fibermap_cancel(fm: fm, key: idx).await
      ()
    }).await
    Scope.sleep(15).await
    let st_mid = Std.Cache.stats(cache: c)
    -- Fresh waiter starts generation 2 and gets 222!
    let fresh = out_or(res: Std.Cache.get(cache: c, key: "k").await?, fallback: -1)
    let st_end = Std.Cache.stats(cache: c)
    (Ref.get(calls), Ref.get(gen1_aborted), st_mid.inflight, st_mid.cancelled_loads, fresh, st_end.entries)
  }).await
}

pub export fn simultaneous_timeout_100_aborts_loader() -> (Bool, Int, Int, Int) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let aborted = Ref.new(false)
    let started = Std.Sync.latch_make(scope: s, open: false)
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make(
      scope: s,
      config: Std.Cache.default_config(max_entries: 8, ttl_ms: 0),
      loader: fn(_k) => {
        with_scope(fn(ls) => {
          Scope.on_abort(ls, fn() => Ref.set(aborted, true))
          Std.Sync.latch_open(l: started).await
          Scope.sleep(5000).await
          Ok(1)
        }).await
      },
    ).await?

    -- Race 100 waiters in a single inner scope against a 15ms timer -> ALL 100 abort simultaneously!
    let _ = Std.Sync.race(
      scope: s,
      left: fn() => {
        with_scope(fn(ws) => {
          repeat_async(i: 0, n: 100, f: fn(_idx) => {
            let _t = Scope.spawn(ws, fn() => {
              try {
                let _ = Std.Cache.get(cache: c, key: "sim_cancel").await?
                ()
              } catch {
                Std.Cache.CacheError.InvalidConfig => (),
                Std.Cache.CacheError.Closed => (),
                Std.Cache.CacheError.InflightLimitExceeded => (),
              }
            })
            ()
          }).await
        }).await
        1
      },
      right: fn() => {
        Std.Sync.latch_await(l: started).await
        Scope.sleep(15).await
        2
      },
    ).await
    Scope.sleep(10).await
    let st = Std.Cache.stats(cache: c)
    (Ref.get(aborted), st.inflight, st.cancelled_loads, st.entries)
  }).await
}

pub export fn invalidate_during_inflight_gen2_wins() -> (Int, Int, Int, Int) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let gen = Ref.new(0)
    let g1_started = Std.Sync.latch_make(scope: s, open: false)
    let g1_release = Std.Sync.latch_make(scope: s, open: false)
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make(
      scope: s,
      config: Std.Cache.default_config(max_entries: 8, ttl_ms: 0),
      loader: fn(_k) => {
        let g = Ref.get(gen) + 1
        Ref.set(gen, g)
        if g == 1 {
          Std.Sync.latch_open(l: g1_started).await
          Std.Sync.latch_await(l: g1_release).await
          Ok(101)
        } else {
          Ok(202)
        }
      },
    ).await?

    let t1 = Scope.spawn(s, fn() => out_or(res: Std.Cache.get(cache: c, key: "k").await?, fallback: -1))
    Std.Sync.latch_await(l: g1_started).await
    -- Invalidate detaches inflight gen 1; fresh gen 2 runs and caches 202!
    let _ = Std.Cache.invalidate(cache: c, key: "k")
    let v2 = out_or(res: Std.Cache.get(cache: c, key: "k").await?, fallback: -1)
    -- Release slow gen 1 (101); it MUST NOT overwrite 202 in cache!
    Std.Sync.latch_open(l: g1_release).await
    let v1 = Task.join(t1).await
    let cached = opt_or(opt: Std.Cache.peek(cache: c, key: "k"), fallback: -1)
    let st = Std.Cache.stats(cache: c)
    (v1, v2, cached, st.inflight)
  }).await
}

-- =========================================================================
-- §5. CLOCK (Second-Chance) Eviction & 10,000-Insert Bounded Memory
-- =========================================================================
pub export fn clock_second_chance_eviction() -> (Int, Int, Int, Int, Int, Int, Int, Int) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make_sync(
      scope: s,
      config: Std.Cache.default_config(max_entries: 4, ttl_ms: 0),
      loader: fn(k) => Ok(if k == "k1" { 1 } else if k == "k2" { 2 } else if k == "k3" { 3 } else if k == "k4" { 4 } else if k == "k5" { 5 } else { 6 }),
    )?
    -- Fill 4 slots: [k1(0), k2(0), k3(0), k4(0)], hand = 0
    let _ = Std.Cache.get(cache: c, key: "k1").await?
    let _ = Std.Cache.get(cache: c, key: "k2").await?
    let _ = Std.Cache.get(cache: c, key: "k3").await?
    let _ = Std.Cache.get(cache: c, key: "k4").await?
    -- Make k1 and k3 HOT (ref = 1); peek k2 MUST NOT make k2 hot!
    let _ = Std.Cache.get(cache: c, key: "k1").await?
    let _ = Std.Cache.get(cache: c, key: "k3").await?
    let _ = Std.Cache.peek(cache: c, key: "k2")
    -- Insert k5 -> k1 gets second chance, cold k2 is evicted!
    let _ = Std.Cache.get(cache: c, key: "k5").await?
    -- Insert k6 -> k3 gets second chance, cold k4 is evicted!
    let _ = Std.Cache.get(cache: c, key: "k6").await?
    let st = Std.Cache.stats(cache: c)
    (
      opt_or(opt: Std.Cache.peek(cache: c, key: "k1"), fallback: 0),
      opt_or(opt: Std.Cache.peek(cache: c, key: "k2"), fallback: 0),
      opt_or(opt: Std.Cache.peek(cache: c, key: "k3"), fallback: 0),
      opt_or(opt: Std.Cache.peek(cache: c, key: "k4"), fallback: 0),
      opt_or(opt: Std.Cache.peek(cache: c, key: "k5"), fallback: 0),
      opt_or(opt: Std.Cache.peek(cache: c, key: "k6"), fallback: 0),
      st.entries,
      st.evictions,
    )
  }).await
}

pub export fn clock_10000_inserts_bounded() -> (Int, Int, Int) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let c: Std.Cache.Cache(Int, Int, StaticText) = Std.Cache.make_sync(
      scope: s,
      config: Std.Cache.default_config(max_entries: 4, ttl_ms: 0),
      loader: fn(k) => Ok(k),
    )?
    repeat_sync(i: 0, n: 10000, f: fn(i) => Std.Cache.set(cache: c, key: i, value: i * 3))
    let st = Std.Cache.stats(cache: c)
    let last_v = opt_or(opt: Std.Cache.peek(cache: c, key: 9999), fallback: -1)
    (st.entries, st.evictions, last_v)
  }).await
}

-- =========================================================================
-- §6. Deterministic Virtual-Clock TTL & Negative Caching (--sim 0ms wall!)
-- =========================================================================
pub export fn sim_virtual_clock_ttl() -> Bool fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let seq = Ref.new(0)
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make_sync(
      scope: s,
      config: Std.Cache.default_config(max_entries: 8, ttl_ms: 100),
      loader: fn(_k) => {
        let v = Ref.get(seq) + 1
        Ref.set(seq, v)
        Ok(v * 10)
      },
    )?
    -- t = 0: miss -> loads 10 (expires at t = 100)
    let v1 = out_or(res: Std.Cache.get(cache: c, key: "a").await?, fallback: -1)
    Scope.sleep(50).await
    -- t = 50 (< 100): peek hits, get hits
    let p_before = opt_or(opt: Std.Cache.peek(cache: c, key: "a"), fallback: -1)
    let v1_hit = out_or(res: Std.Cache.get(cache: c, key: "a").await?, fallback: -1)
    Scope.sleep(50).await
    -- t = 100 (== 100, exact expiry boundary!): peek misses, get reloads 20 (expires at t = 200)
    let p_at = opt_or(opt: Std.Cache.peek(cache: c, key: "a"), fallback: -1)
    let v2 = out_or(res: Std.Cache.get(cache: c, key: "a").await?, fallback: -1)
    Scope.sleep(150).await
    -- t = 250 (> 200): peek misses, get reloads 30
    let p_after = opt_or(opt: Std.Cache.peek(cache: c, key: "a"), fallback: -1)
    let v3 = out_or(res: Std.Cache.get(cache: c, key: "a").await?, fallback: -1)
    let st = Std.Cache.stats(cache: c)
    v1 == 10
      && p_before == 10
      && v1_hit == 10
      && p_at == -1
      && v2 == 20
      && p_after == -1
      && v3 == 30
      && st.hits == 1
      && st.misses == 3
      && st.loads == 3
      && st.entries == 1
  }).await
}

pub export fn sim_negative_caching_ttl() -> Bool fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    -- (a) negative_ttl_ms = 0: Fail is NOT cached
    let calls0 = Ref.new(0)
    let c0: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make_sync(
      scope: s,
      config: Std.Cache.CacheConfig { max_entries: 4, ttl_ms: 100, negative_ttl_ms: 0, max_inflight: 0 },
      loader: fn(_k) => {
        Ref.set(calls0, Ref.get(calls0) + 1)
        Fail("not_found")
      },
    )?
    let _ = Std.Cache.get(cache: c0, key: "missing").await?
    let _ = Std.Cache.get(cache: c0, key: "missing").await?
    let st0 = Std.Cache.stats(cache: c0)

    -- (b) negative_ttl_ms = 100: Fail IS cached for 100ms, then reloads
    let calls1 = Ref.new(0)
    let c1: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make_sync(
      scope: s,
      config: Std.Cache.CacheConfig { max_entries: 4, ttl_ms: 100, negative_ttl_ms: 100, max_inflight: 0 },
      loader: fn(_k) => {
        let n = Ref.get(calls1) + 1
        Ref.set(calls1, n)
        if n == 1 { Fail("temp_missing") } else { Ok(555) }
      },
    )?
    let r1 = out_or(res: Std.Cache.get(cache: c1, key: "m").await?, fallback: -1)
    Scope.sleep(50).await
    let p_neg = opt_or(opt: Std.Cache.peek(cache: c1, key: "m"), fallback: -9)
    let r2 = out_or(res: Std.Cache.get(cache: c1, key: "m").await?, fallback: -1)
    Scope.sleep(50).await
    -- At t = 100 negative entry expires -> reloads and gets Ok(555)!
    let r3 = out_or(res: Std.Cache.get(cache: c1, key: "m").await?, fallback: -1)
    let st1 = Std.Cache.stats(cache: c1)

    Ref.get(calls0) == 2
      && st0.load_failures == 2
      && st0.hits == 0
      && Ref.get(calls1) == 2
      && r1 == -1
      && p_neg == -9
      && r2 == -1
      && r3 == 555
      && st1.hits == 1
      && st1.misses == 2
      && st1.loads == 2
      && st1.load_failures == 1
      && st1.entries == 1
  }).await
}

-- =========================================================================
-- §7. Comprehensive Exact CacheStats Accounting
-- =========================================================================
pub export fn exact_stats_all_counters() -> (Int, Int, Int, Int, Int, Int, Int, Int) fails Std.Cache.CacheError uses { Async } = {
  with_scope(fn(s) => {
    let cancel_started = Std.Sync.latch_make(scope: s, open: false)
    let fm: Std.Sync.FiberMap(Int) = Std.Sync.fibermap_make(scope: s)
    let c: Std.Cache.Cache(StaticText, Int, StaticText) = Std.Cache.make(
      scope: s,
      config: Std.Cache.default_config(max_entries: 2, ttl_ms: 0),
      loader: fn(k) => {
        if k == "fail" {
          Fail("boom")
        } else if k == "cancel" {
          Std.Sync.latch_open(l: cancel_started).await
          Scope.sleep(5000).await
          Ok(0)
        } else {
          Scope.sleep(10).await
          Ok(1)
        }
      },
    ).await?

    -- 1. Coalesced 3 waiters on "a": +3 misses, +1 load, entries=1
    let a1 = Scope.spawn(s, fn() => out_or(res: Std.Cache.get(cache: c, key: "a").await?, fallback: -1))
    let a2 = Scope.spawn(s, fn() => out_or(res: Std.Cache.get(cache: c, key: "a").await?, fallback: -1))
    let a3 = Scope.spawn(s, fn() => out_or(res: Std.Cache.get(cache: c, key: "a").await?, fallback: -1))
    let _ = Task.join(a1).await
    let _ = Task.join(a2).await
    let _ = Task.join(a3).await

    -- 2. Two hits on "a": +2 hits
    let _ = Std.Cache.get(cache: c, key: "a").await?
    let _ = Std.Cache.get(cache: c, key: "a").await?

    -- 3. One failure on "fail": +1 miss, +1 load, +1 load_failure
    let _ = Std.Cache.get(cache: c, key: "fail").await?

    -- 4. One cancelled load on "cancel": +1 miss, +1 load, +1 cancelled_load
    try {
      Std.Sync.fibermap_run_latest(fm: fm, key: 1, body: fn() => {
        try {
          let _ = Std.Cache.get(cache: c, key: "cancel").await?
          ()
        } catch {
          Std.Cache.CacheError.InvalidConfig => (),
          Std.Cache.CacheError.Closed => (),
          Std.Cache.CacheError.InflightLimitExceeded => (),
        }
      }).await?
    } catch {
      Std.Sync.SyncError.InvalidPermits => (),
      Std.Sync.SyncError.ExceedsMaxPermits => (),
      Std.Sync.SyncError.Closed => (),
      Std.Sync.SyncError.EmptyTasks => (),
      Std.Sync.SyncError.AllFailed => (),
      Std.Sync.SyncError.CrashLoop => (),
      Std.Sync.SyncError.InvalidConfig => (),
    }
    Std.Sync.latch_await(l: cancel_started).await
    let _ = Std.Sync.fibermap_cancel(fm: fm, key: 1).await
    Scope.sleep(5).await

    -- 5. Fill slot 2 ("b") and trigger 1 eviction ("c"): +2 misses, +2 loads, +1 eviction, entries=2
    let _ = Std.Cache.get(cache: c, key: "b").await?
    let _ = Std.Cache.get(cache: c, key: "c").await?

    let st = Std.Cache.stats(cache: c)
    (st.hits, st.misses, st.inflight, st.entries, st.evictions, st.loads, st.load_failures, st.cancelled_loads)
  }).await
}
`,
    );

    const chk = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "check", "--json", proj]);
    check(chk.status === 0, `full cache harness check failed:\n${chk.stdout}\n${chk.stderr}`);
    assert(chk.status === 0, "Cannot continue without passing tautc check");

    const bld = runBin(bin, ["--std-dir", stdDir, "--allow-unpinned-std", "build", "--js", "--no-cache", proj, "--out", outDir]);
    check(bld.status === 0, `full cache harness build failed:\n${bld.stdout}\n${bld.stderr}`);
    assert(bld.status === 0, "Cannot continue without passing tautc build");

    cpSync(join(STD_DIR, "runtime/_taut_cache.mjs"), join(outDir, "_taut_cache.mjs"));
    cpSync(join(STD_DIR, "runtime/_taut_coord.mjs"), join(outDir, "_taut_coord.mjs"));

    const mod = await import(pathToFileURL(join(outDir, "App.CacheHarness.mjs")).href);
    const internalMod = await import(pathToFileURL(join(outDir, "_internal/App.CacheHarness.mjs")).href);
    const cacheRt = await import(pathToFileURL(join(outDir, "_taut_cache.mjs")).href);
    const asyncRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_async.mjs")).href);
    const simRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_sim.mjs")).href);

    // -------------------------------------------------------------------------
    // §2. Config validation, sync/async/cap loaders, key_of, peek, set, inv
    // -------------------------------------------------------------------------
    {
      for (const [me, ttl, nttl, mi] of [
        [0, 0, 0, 0],
        [-1, 0, 0, 0],
        [4, -1, 0, 0],
        [4, 0, -5, 0],
        [4, 0, 0, -1],
      ]) {
        const r = await mod.cfg_bad(me, ttl, nttl, mi);
        check(!r.ok && errKind(r).includes("InvalidConfig"), `§2 cfg_bad(${me},${ttl},${nttl},${mi}) must fail InvalidConfig: ${JSON.stringify(r)}`);
      }

      const sc = await mod.sync_and_cap_loaders();
      check(
        sc.ok &&
          sc.value[0] === -1 &&
          sc.value[1] === 50 &&
          sc.value[2] === 50 &&
          sc.value[3] === 111 &&
          sc.value[4] === 10 &&
          sc.value[5] === 17,
        `§2 sync_and_cap_loaders (incl. cross-tenant cap isolation & make_sync_with_key) mismatch: ${JSON.stringify(sc)}`,
      );

      const ko = await mod.custom_key_of_coalesces();
      check(
        ko.ok && ko.value[0] === 1 && ko.value[1] === ko.value[2] && ko.value[3] === 1,
        `§2 custom_key_of_coalesces mismatch: ${JSON.stringify(ko)}`,
      );

      const si = await mod.set_invalidate_and_epoch();
      check(
        si.ok &&
          si.value[0] === 999 &&
          si.value[1] === true &&
          si.value[2] === false &&
          si.value[3] === -1 &&
          si.value[4] === 0 &&
          si.value[5] === 200,
        `§2 set_invalidate_and_epoch mismatch: ${JSON.stringify(si)}`,
      );

      const miRes = await mod.max_inflight_bounds_distinct_misses();
      check(
        miRes.ok && miRes.value[0] === true && miRes.value[1] === 10 && miRes.value[2] === 10,
        `§2 max_inflight_bounds_distinct_misses mismatch: ${JSON.stringify(miRes)}`,
      );

      console.log(`  [§2] Config validation, sync/async/cap loaders, key_of, peek/set/invalidate, max_inflight (${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §3. Singleflight 100 Concurrent Waiters -> 1 Loader Call (Live & --sim)
    // -------------------------------------------------------------------------
    {
      const sfLive = await mod.singleflight_100_waiters();
      check(
        sfLive.ok &&
          sfLive.value[0] === 1 &&
          sfLive.value[1] === 4200 &&
          sfLive.value[2] === 0 &&
          sfLive.value[3] === 100 &&
          sfLive.value[4] === 1 &&
          sfLive.value[5] === 0 &&
          sfLive.value[6] === 42 &&
          sfLive.value[7] === 1,
        `§3 singleflight_100_waiters (live) mismatch: ${JSON.stringify(sfLive)}`,
      );

      const sfSim = await simRt.runSimulation(
        async (ctx: unknown) => {
          const r = await internalMod._fn$App_DCacheHarness$singleflight_100_waiters$raw(ctx);
          return (
            r[0] === 1 &&
            r[1] === 4200 &&
            r[2] === 0 &&
            r[3] === 100 &&
            r[4] === 1 &&
            r[5] === 0 &&
            r[6] === 42 &&
            r[7] === 1
          );
        },
        { seed: 7, maxSchedules: 4, dpor: false },
      );
      check(sfSim.ok === true, `§3 singleflight_100_waiters (--sim) failed: ${JSON.stringify(sfSim)}`);

      console.log(`  [§3] Singleflight 100 concurrent waiters -> 1 loader call (Live + --sim, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §4. Exhaustive Cancel-Order & Stale-Generation Tests (Live & --sim)
    // -------------------------------------------------------------------------
    {
      const c1 = await mod.cancel_1_of_100_continues();
      check(
        c1.ok &&
          c1.value[0] === 1 &&
          c1.value[1] === 77 * 99 &&
          c1.value[2] === 0 &&
          c1.value[3] === 0 &&
          c1.value[4] === 0,
        `§4 cancel_1_of_100_continues mismatch: ${JSON.stringify(c1)}`,
      );

      const c99 = await mod.cancel_99_of_100_survivor_wins();
      check(
        c99.ok &&
          c99.value[0] === 1 &&
          c99.value[1] === 88 &&
          c99.value[2] === 0 &&
          c99.value[3] === 0 &&
          c99.value[4] === 1,
        `§4 cancel_99_of_100_survivor_wins mismatch: ${JSON.stringify(c99)}`,
      );

      const c100 = await mod.cancel_all_100_aborts_loader_and_fresh_gen_wins();
      check(
        c100.ok &&
          c100.value[0] === 2 &&
          c100.value[1] === true &&
          c100.value[2] === 0 &&
          c100.value[3] === 1 &&
          c100.value[4] === 222 &&
          c100.value[5] === 1,
        `§4 cancel_all_100_aborts_loader_and_fresh_gen_wins mismatch: ${JSON.stringify(c100)}`,
      );

      const simCancel100 = await mod.simultaneous_timeout_100_aborts_loader();
      check(
        simCancel100.ok &&
          simCancel100.value[0] === true &&
          simCancel100.value[1] === 0 &&
          simCancel100.value[2] === 1 &&
          simCancel100.value[3] === 0,
        `§4 simultaneous_timeout_100_aborts_loader mismatch: ${JSON.stringify(simCancel100)}`,
      );

      const invRace = await mod.invalidate_during_inflight_gen2_wins();
      check(
        invRace.ok &&
          invRace.value[0] === 101 &&
          invRace.value[1] === 202 &&
          invRace.value[2] === 202 &&
          invRace.value[3] === 0,
        `§4 invalidate_during_inflight_gen2_wins mismatch: ${JSON.stringify(invRace)}`,
      );

      // Adversarial stale-generation test:
      // Gen 1 loader IGNORES abort signal and resolves with "STALE_G1" AFTER
      // all gen-1 waiters cancelled and gen-2 already started/finished with "FRESH_G2"!
      for (const mode of ["live", "sim"] as const) {
        const runScenario = async (root: any): Promise<boolean> => {
          let gen = 0;
          let resolveStale!: () => void;
          const staleReady = new Promise<void>((r) => {
            resolveStale = r;
          });
          let releaseGen1!: () => void;
          const gen1Gate = new Promise<void>((r) => {
            releaseGen1 = r;
          });
          let gen1Aborted = false;

          const [cid] = cacheRt.c_mk(
            root,
            8,
            0,
            0,
            0,
            false,
            undefined,
            async (fc: any, _k: string) => {
              const myGen = ++gen;
              if (myGen === 1) {
                fc.signal.addEventListener("abort", () => {
                  gen1Aborted = true;
                });
                resolveStale();
                await gen1Gate;
                // Deliberately ignore abort and return a stale value!
                return { ok: true, value: "STALE_G1" };
              }
              return { ok: true, value: "FRESH_G2" };
            },
          );

          // Waiter 1 & 2 start gen 1, then cancel BOTH in order
          const t1 = root.spawn((c: any) => cacheRt.c_get(c, cid, "same"));
          const t2 = root.spawn((c: any) => cacheRt.c_get(c, cid, "same"));
          await staleReady;
          // Cancel waiter 1 -> gen 1 MUST still be inflight & NOT aborted yet!
          t1.cancel("w1");
          await t1.join().catch(() => {});
          const midStats1 = cacheRt.c_stats(cid);
          if (midStats1[2] !== 1 || midStats1[7] !== 0 || gen1Aborted) return false;

          // Cancel last waiter 2 -> gen 1 retired IMMEDIATELY & aborted!
          t2.cancel("w2");
          await t2.join().catch(() => {});
          const midStats2 = cacheRt.c_stats(cid);
          if (midStats2[2] !== 0 || midStats2[7] !== 1 || !gen1Aborted) return false;

          // Start gen 2 immediately BEFORE gen 1 returns its stale value!
          const g2Res = await cacheRt.c_get(root, cid, "same");
          if (g2Res[0] !== 3 || g2Res[2]?.value !== "FRESH_G2") return false;

          // Now release stale gen 1! It MUST be discarded and NEVER overwrite "FRESH_G2"!
          releaseGen1();
          await Promise.resolve();
          await Promise.resolve();
          if (mode === "live") await new Promise((r) => setTimeout(r, 5));

          const pk = cacheRt.c_peek(cid, "same");
          const endStats = cacheRt.c_stats(cid);
          return pk[0] === true && pk[1] === "FRESH_G2" && endStats[2] === 0 && endStats[3] === 1;
        };

        if (mode === "live") {
          const ok = await asyncRt.runAsync(runScenario);
          check(ok === true, "§4 stale-generation discard (live) failed");
        } else {
          const sr = await simRt.runSimulation(runScenario, { seed: 13, maxSchedules: 4, dpor: false });
          check(sr.ok === true, `§4 stale-generation discard (sim) failed: ${JSON.stringify(sr)}`);
        }
      }

      // Abort-during-handoff + pre-aborted waiter + scope-close during inflight
      for (const mode of ["live", "sim"] as const) {
        const runEdge = async (root: any): Promise<boolean> => {
          let calls = 0;
          const [cid] = cacheRt.c_mk(
            root,
            4,
            0,
            0,
            0,
            false,
            undefined,
            async (fc: any, k: string) => {
              calls++;
              await fc.sleep(10);
              return { ok: true, value: k + ":" + calls };
            },
          );

          // 1) Pre-aborted caller must NOT start a load or leak waiters
          let preAbortedErr = false;
          await root.withScope(async (sc: any) => {
            sc.scope.abort ? sc.scope.abort("pre") : sc.scope.ab("pre");
            try {
              await cacheRt.c_get(sc, cid, "never");
            } catch (e: any) {
              preAbortedErr = Boolean(e?._tautInterrupt);
            }
          });
          if (!preAbortedErr || calls !== 0) return false;

          // 2) Cancel simultaneously at handoff: 3 waiters, cancel 2 at t=5ms, 1 survives
          const w1 = root.spawn((c: any) => cacheRt.c_get(c, cid, "handoff"));
          const w2 = root.spawn((c: any) => cacheRt.c_get(c, cid, "handoff"));
          const w3 = root.spawn((c: any) => cacheRt.c_get(c, cid, "handoff"));
          await root.sleep(5);
          w1.cancel("c1");
          w2.cancel("c2");
          await w1.join().catch(() => {});
          await w2.join().catch(() => {});
          const r3 = await w3.join();
          if (r3[0] !== 3 || r3[2]?.value !== "handoff:1") return false;

          // 3) Owning inner scope aborts while external waiter is waiting -> waiter wakes with Interrupt & 0 leaks
          let innerCid = 0;
          const innerTask = root.spawn(async (isc: any) => {
            [innerCid] = cacheRt.c_mk(
              isc,
              4,
              0,
              0,
              0,
              false,
              undefined,
              async (fc: any) => {
                await fc.sleep(500);
                return { ok: true, value: "never" };
              },
            );
            await isc.sleep(500);
          });
          await root.sleep(1);
          const extWait = root.spawn((c: any) => cacheRt.c_get(c, innerCid, "k"));
          await root.sleep(5);
          innerTask.cancel("close_cache");
          let extInterrupted = false;
          try {
            await extWait.join();
          } catch (e: any) {
            extInterrupted = Boolean(e?._tautInterrupt);
          }
          await innerTask.join().catch(() => {});
          return extInterrupted;
        };

        if (mode === "live") {
          const ok = await asyncRt.runAsync(runEdge);
          check(ok === true, "§4 abort-during-handoff & scope-close (live) failed");
        } else {
          const sr = await simRt.runSimulation(runEdge, { seed: 19, maxSchedules: 8, dpor: true });
          check(sr.ok === true, `§4 abort-during-handoff & scope-close (sim+DPOR) failed: ${JSON.stringify(sr)}`);
        }
      }

      console.log(`  [§4] Exhaustive cancel orders (1/100, 99/100, 100/100, stale-gen discard, handoff, scope-close, Live + --sim, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §5. CLOCK (Second-Chance) Eviction & 10,000-Insert Bounded Memory
    // -------------------------------------------------------------------------
    {
      const clk = await mod.clock_second_chance_eviction();
      check(
        clk.ok &&
          clk.value[0] === 1 && // k1 kept (hot second-chance!)
          clk.value[1] === 0 && // k2 evicted (cold; peek did NOT mark hot!)
          clk.value[2] === 3 && // k3 kept (hot second-chance!)
          clk.value[3] === 0 && // k4 evicted (cold!)
          clk.value[4] === 5 && // k5 kept
          clk.value[5] === 6 && // k6 kept
          clk.value[6] === 4 && // entries == 4
          clk.value[7] === 2, // evictions == 2
        `§5 clock_second_chance_eviction mismatch: ${JSON.stringify(clk)}`,
      );

      const bulk = await mod.clock_10000_inserts_bounded();
      check(
        bulk.ok && bulk.value[0] === 4 && bulk.value[1] === 9996 && bulk.value[2] === 29997,
        `§5 clock_10000_inserts_bounded mismatch: ${JSON.stringify(bulk)}`,
      );

      console.log(`  [§5] CLOCK second-chance eviction (hot kept, cold evicted, 10,000 inserts -> entries=4, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §6. Deterministic Virtual-Clock TTL & Negative Caching (--sim)
    // -------------------------------------------------------------------------
    {
      const simTtl = await simRt.runSimulation(
        (ctx: unknown) => internalMod._fn$App_DCacheHarness$sim_virtual_clock_ttl$raw(ctx),
        { seed: 23, maxSchedules: 4, dpor: false },
      );
      check(simTtl.ok === true, `§6 sim_virtual_clock_ttl failed: ${JSON.stringify(simTtl)}`);

      const simNeg = await simRt.runSimulation(
        (ctx: unknown) => internalMod._fn$App_DCacheHarness$sim_negative_caching_ttl$raw(ctx),
        { seed: 29, maxSchedules: 4, dpor: false },
      );
      check(simNeg.ok === true, `§6 sim_negative_caching_ttl failed: ${JSON.stringify(simNeg)}`);

      // Defect/Interrupt NEVER cached even with negative_ttl_ms > 0!
      const simNoCacheDefect = await simRt.runSimulation(
        async (root: any) => {
          let calls = 0;
          const [cid] = cacheRt.c_mk(
            root,
            4,
            100,
            100,
            0,
            false,
            undefined,
            async () => {
              calls++;
              if (calls === 1) throw new simRt.TautDefect("TransientBoom");
              return { ok: true, value: 999 };
            },
          );
          let caughtDefect = false;
          try {
            await cacheRt.c_get(root, cid, "d");
          } catch (e: any) {
            caughtDefect = Boolean(e?._tautDefect);
          }
          const r2 = await cacheRt.c_get(root, cid, "d");
          const st = cacheRt.c_stats(cid);
          return caughtDefect && calls === 2 && r2[0] === 3 && r2[2]?.value === 999 && st[6] === 1 && st[0] === 0;
        },
        { seed: 31, maxSchedules: 4, dpor: false },
      );
      check(simNoCacheDefect.ok === true, `§6 defect must never be negatively cached: ${JSON.stringify(simNoCacheDefect)}`);

      console.log(`  [§6] Virtual-clock TTL expiration + negative caching TTL + defect non-caching (--sim, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §7. Exact CacheStats Accounting & Global Zero-Leak Invariant
    // -------------------------------------------------------------------------
    {
      const st = await mod.exact_stats_all_counters();
      // Expected: hits=2, misses=7 (3+1+1+2), inflight=0, entries=2, evictions=1, loads=5 (1+1+1+2), load_failures=1, cancelled_loads=1
      check(
        st.ok &&
          st.value[0] === 2 &&
          st.value[1] === 7 &&
          st.value[2] === 0 &&
          st.value[3] === 2 &&
          st.value[4] === 1 &&
          st.value[5] === 5 &&
          st.value[6] === 1 &&
          st.value[7] === 1,
        `§7 exact_stats_all_counters mismatch (expected [2,7,0,2,1,5,1,1]): ${JSON.stringify(st)}`,
      );

      // Strict ZERO-LEAK check across §2..§7!
      const rtStats = cacheRt.getCacheRuntimeStats();
      check(
        rtStats.handles === 0 &&
          rtStats.waiters === 0 &&
          rtStats.listeners === 0 &&
          rtStats.inflight === 0,
        `§7 ZERO-LEAK invariant violated: ${JSON.stringify(rtStats)}`,
      );

      console.log(`  [§7] Exact CacheStats ([2,7,0,2,1,5,1,1]) & global 0-leak check (${JSON.stringify(rtStats)}, ${engine}): OK`);
    }

    // -------------------------------------------------------------------------
    // §8. Opus P1-10 Regression: Special-Float & Bytes Key Canonicalization
    // -------------------------------------------------------------------------
    {
      const bytesRt = await import(pathToFileURL(join(STD_DIR, "runtime/_taut_bytes.mjs")).href);
      const p110Ok = await asyncRt.runAsync(async (root: any) => {
        let seq = 0;
        const [cid] = cacheRt.c_mk(
          root,
          64,
          0,
          0,
          0,
          true,
          undefined,
          (_k: unknown) => ({ ok: true, value: ++seq }),
        );

        // 1. Top-level special floats & null must all produce distinct cache entries
        const topKeys: unknown[] = [NaN, Infinity, -Infinity, -0, 0, null];
        const topVals: number[] = [];
        for (const k of topKeys) {
          const r = await cacheRt.c_get(root, cid, k);
          topVals.push(r[0] === 0 ? r[1] : r[2]?.value);
        }
        if (new Set(topVals).size !== 6) return false;

        // Re-fetching each special float must hit its exact entry!
        for (let i = 0; i < topKeys.length; i++) {
          const r = await cacheRt.c_get(root, cid, topKeys[i]);
          if (r[0] !== 0 || r[1] !== topVals[i]) return false;
        }

        // 2. Nested struct & array special floats must NEVER collapse to "null"/"0"!
        const objKeys = [{ x: NaN }, { x: Infinity }, { x: -Infinity }, { x: -0 }, { x: 0 }, { x: null }];
        const objVals: number[] = [];
        for (const k of objKeys) {
          const r = await cacheRt.c_get(root, cid, k);
          objVals.push(r[0] === 0 ? r[1] : r[2]?.value);
        }
        if (new Set(objVals).size !== 6) return false;

        const arrKeys = [[NaN], [Infinity], [-Infinity], [-0], [0], [null]];
        const arrVals: number[] = [];
        for (const k of arrKeys) {
          const r = await cacheRt.c_get(root, cid, k);
          arrVals.push(r[0] === 0 ? r[1] : r[2]?.value);
        }
        if (new Set(arrVals).size !== 6) return false;

        // 3. Core.Bytes cross-rep keys (TautBytes vs Uint8Array vs { data: [...] }) MUST hit same key!
        const tb = bytesRt.from_utf8("ab");
        const u8 = new Uint8Array([97, 98]);
        const objB = { data: [97, 98] };
        const b1 = await cacheRt.c_get(root, cid, tb);
        const b1v = b1[2]?.value;
        const b2 = await cacheRt.c_get(root, cid, u8);
        const b3 = await cacheRt.c_get(root, cid, objB);
        if (b2[0] !== 0 || b2[1] !== b1v || b3[0] !== 0 || b3[1] !== b1v) return false;

        // Nested Bytes inside structs must also normalize identically
        const nb1 = await cacheRt.c_get(root, cid, { k: tb, n: 1 });
        const nb2 = await cacheRt.c_get(root, cid, { n: 1, k: objB });
        if (nb2[0] !== 0 || nb2[1] !== nb1[2]?.value) return false;

        // Non-byte structs with `data` must NOT collide with Uint8Array
        const notB = await cacheRt.c_get(root, cid, { data: [97, 98], extra: 1 });
        if (notB[0] === 0) return false;

        return true;
      });
      check(p110Ok === true, "§8 P1-10 Cache special-float (NaN/±Inf/-0/+0/null) & Bytes cross-rep key canonicalization failed");

      const rtAfter = cacheRt.getCacheRuntimeStats();
      check(
        rtAfter.handles === 0 && rtAfter.waiters === 0 && rtAfter.listeners === 0 && rtAfter.inflight === 0,
        `§8 ZERO-LEAK invariant violated after P1-10 checks: ${JSON.stringify(rtAfter)}`,
      );
      console.log(`  [§8] P1-10 Cache key canonicalization (NaN/±Inf/-0/+0/null distinct + Bytes cross-rep normalized, ${engine}): OK`);
    }
  } finally {
    for (const d of tmpDirs) {
      rmSync(d, { recursive: true, force: true });
    }
  }

  console.log(`\nSummary (${engine}): ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
