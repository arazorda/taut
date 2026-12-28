/**
 * Taut Phase 6B Wave 2 — Multi-Root Stdlib Sidecar Resolution End-to-End Suite
 * (`diff_phase6b_std_resolve.ts`)
 *
 * Verifies real standalone user projects (ZERO `src/Std/` or `src/Core/` copies!)
 * importing verified stdlib `.tt` modules directly from `--std-dir`:
 *   §1. `Core.{Option,Outcome,Map,Set,Time}` + `Std.Clock`:
 *       `tautc check`, `tautc build --js` (Bun & Node execution + auto `_taut_services.mjs`),
 *       `tautc run`, and `tautc test`.
 *   §2. L3 Verification (`tautc verify` / `--z3-only --no-cache` / `--ci` + FP#7 warm cache):
 *       `@transparent` `Core.Option` proves bare `Proved`, `Core.Map` / `Core.Set` prove
 *       `ProvedModulo` (`tcb:map-ops` / `tcb:set-ops`), and std modules are NOT leaked into
 *       user verification reports.
 *   §3. Native C99 compilation (`tautc build --c` + `-O2` & ASan/UBSan + `-DTAUT_RC_STATS`):
 *       `Core.Option`, `Core.Map`, and `Core.Set` compile cleanly to C99 with zero leaks.
 *   §4. Pay-as-you-go 0 B overhead gate:
 *       Pure project importing only built-in `Core.Text`/`Core.Int` emits 0 extra `.mjs`
 *       files and 0 extra bytes.
 *   §5. Reserved namespace collision safety:
 *       User modules declaring `module Core.Map` or `module Std.Clock` are rejected with
 *       `ReservedStdNamespace` and can never shadow the verified stdlib sidecar.
 *
 * Usage:
 *   bun run compiler/tests/diff_phase6b_std_resolve.ts --bin <path-to-tautc>
 *   node compiler/tests/diff_phase6b_std_resolve.ts --bin <path-to-tautc>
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

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const REPO_STD_DIR = resolve(REPO_ROOT, "std");

function parseBin(): string {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--bin" && i + 1 < args.length) return resolve(args[++i]);
  }
  const envBin = process.env.TAUTC_BIN;
  if (envBin && existsSync(envBin)) return resolve(envBin);
  const candidate = resolve(__dirname, "../tautc");
  if (existsSync(candidate)) return candidate;
  throw new Error("Usage: diff_phase6b_std_resolve.ts --bin <path-to-tautc>");
}

const BIN = parseBin();
const ENGINE = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun" : "node";
const tmpDirs: string[] = [];
let checks = 0;

function check(cond: unknown, msg: string): void {
  checks++;
  if (!cond) throw new Error(`ASSERT FAIL [${checks}] (${ENGINE}): ${msg}`);
}

function mkTmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}

function writeProjFile(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
}

function runCmd(cmd: string, args: string[], cwd?: string) {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function sha256Hex(buf: Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

function walkSidecarFiles(root: string, subdirs: string[]): string[] {
  const out: string[] = [];
  const exts = [".tt", ".mjs", ".d.ts", ".tmi"];
  function visit(dir: string) {
    if (!existsSync(dir)) return;
    for (const ent of readdirSync(dir)) {
      if (ent === "." || ent === ".." || ent === ".keep" || ent === ".DS_Store") continue;
      const full = join(dir, ent);
      const st = statSync(full);
      if (st.isDirectory()) {
        visit(full);
      } else if (st.isFile() && exts.some((e) => ent.endsWith(e))) {
        out.push(relative(root, full).split("\\").join("/"));
      }
    }
  }
  for (const s of subdirs) visit(join(root, s));
  out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return out;
}

function prepareStdSidecar(): { stdDir: string; stdFlags: string[]; pinned: boolean } {
  // Check whether repo `std/manifest.json` already pins Core/Map.tt & passes pinned verification.
  const repoManifestPath = join(REPO_STD_DIR, "manifest.json");
  if (existsSync(repoManifestPath)) {
    const raw = readFileSync(repoManifestPath, "utf8");
    if (raw.includes("Core/Map.tt") && raw.includes("Std/Clock.tt")) {
      const probe = runCmd(BIN, ["--std-dir", REPO_STD_DIR, "spec", "--json"]);
      if (probe.status === 0) {
        return { stdDir: REPO_STD_DIR, stdFlags: ["--std-dir", REPO_STD_DIR], pinned: true };
      }
    }
  }
  // Otherwise stage a complete temp sidecar copy with a freshly hashed manifest.json.
  const tmpStd = mkTmp("taut_p6b_std_sidecar_");
  for (const sub of ["Core", "Std", "runtime"]) {
    const srcSub = join(REPO_STD_DIR, sub);
    if (existsSync(srcSub)) {
      cpSync(srcSub, join(tmpStd, sub), { recursive: true });
    }
  }
  const rels = walkSidecarFiles(tmpStd, ["Core", "Std", "runtime"]);
  const entries = rels.map((rel) => {
    const buf = readFileSync(join(tmpStd, rel));
    return { path: rel, sha256: sha256Hex(buf), bytes: buf.length };
  });
  const manifestJson = JSON.stringify({ format_version: 1, taut_spec_version: "3.4", files: entries }, null, 2) + "\n";
  writeFileSync(join(tmpStd, "manifest.json"), manifestJson, "utf8");
  return {
    stdDir: tmpStd,
    stdFlags: ["--std-dir", tmpStd, "--allow-unpinned-std"],
    pinned: false,
  };
}

function unwrapJs(r: any, label: string): any {
  if (r && typeof r === "object" && "ok" in r) {
    check(r.ok === true, `${label}: JS facade returned not ok: ${JSON.stringify(r)}`);
    return r.value;
  }
  return r;
}

function parseRcStats(stderr: string): { allocs: number; frees: number; reuses: number } | null {
  const m = /TAUT_RC_STATS\s+allocs=(\d+)\s+frees=(\d+)\s+reuses=(\d+)/.exec(stderr);
  if (!m) return null;
  return { allocs: Number(m[1]), frees: Number(m[2]), reuses: Number(m[3]) };
}

async function main(): Promise<void> {
  const { stdDir, stdFlags, pinned } = prepareStdSidecar();

  try {
    // =========================================================================
    // §1. Full Standalone Project Importing Core.{Option,Outcome,Map,Set,Time}
    //     + Std.Clock (NO src/Std or src/Core copies!)
    // =========================================================================
    {
      const proj = mkTmp("taut_p6b_stdres_full_");
      const out = join(proj, "dist");
      writeProjFile(
        proj,
        "src/App/Main.tt",
        `module App.Main
level L1
realm server

import Core.Option
import Core.Outcome
import Core.Map
import Core.Set
import Core.Time
import Core.Bytes
import Std.Clock

pub export fn option_demo(x: Int) -> Int = {
  let opt: Core.Option.Option(Int) = if x > 0 { Core.Option.Option.Some(x) } else { Core.Option.Option.None }
  let doubled = Core.Option.map(opt, f: fn(v) => v * 2)
  Core.Option.with_default(doubled, default: -1)
}

pub export fn outcome_demo(x: Int) -> Int = {
  let res: Outcome(Int, Text) = if x >= 0 { Ok(x + 10) } else { Fail("neg") }
  let mapped = Core.Outcome.map(res, f: fn(v) => v * 3)
  Core.Outcome.with_default(mapped, default: 0)
}

pub export fn map_demo() -> Int = {
  let ka: Text = "alpha"
  let kb: Text = "beta"
  let km: Text = "missing"
  let m0: Core.Map.Map(Text, Int) = Core.Map.empty()
  let m1 = Core.Map.insert(m0, key: ka, value: 10)
  let m2 = Core.Map.insert(m1, key: kb, value: 25)
  let m3 = Core.Map.insert(m2, key: ka, value: 15)
  let a = Core.Option.with_default(Core.Map.get(m3, key: ka), default: 0)
  let b = Core.Option.with_default(Core.Map.get(m3, key: kb), default: 0)
  let c = Core.Option.with_default(Core.Map.get(m3, key: km), default: 7)
  Core.Map.size(m3) * 100 + a + b + c
}

pub export fn map_boundary_add(m: Core.Map.Map(Text, Int), k: Text, v: Int) -> Core.Map.Map(Text, Int) =
  Core.Map.insert(m, key: k, value: v)

pub export fn set_boundary_add(s: Core.Set.Set(Int), x: Int) -> Core.Set.Set(Int) =
  Core.Set.insert(s, value: x)

pub export fn bytes_hex_demo() -> Text = {
  let raw = Core.Bytes.from_array(data: [72, 105])
  Core.Bytes.to_hex(b: raw)
}

pub export fn set_demo() -> Int = {
  let s1 = Core.Set.insert(Core.Set.insert(Core.Set.empty(), value: 3), value: 1)
  let s2 = Core.Set.insert(Core.Set.insert(Core.Set.empty(), value: 2), value: 3)
  let u = Core.Set.union(s1, other: s2)
  let has2 = if Core.Set.contains(u, value: 2) { 10 } else { 0 }
  let has9 = if Core.Set.contains(u, value: 9) { 100 } else { 0 }
  Core.Set.size(u) + has2 + has9
}

pub export fn time_demo() -> Text = {
  let inst = Core.Time.instant_from_ms(epoch_ms: 1700000000000)
  Core.Time.format_iso_utc(inst: inst)
}

pub export fn sim_clock_demo() -> Text = {
  with_layer(Std.Clock.SimClock, fn() => Std.Clock.now_iso_utc())
}

pub fn test_std_collections() -> Bool = {
  option_demo(x: 5) == 10
    && option_demo(x: -1) == -1
    && outcome_demo(x: 2) == 36
    && map_demo() == 247
    && set_demo() == 13
}
`,
      );

      // 1a. `tautc check --json`
      const chk = runCmd(BIN, [...stdFlags, "check", "--json", proj]);
      check(chk.status === 0, `§1 tautc check failed (status=${chk.status}): ${chk.stdout} ${chk.stderr}`);
      const chkJ = JSON.parse(chk.stdout);
      check(chkJ.ok === true && chkJ.diagnostics.length === 0, `§1 check JSON not ok: ${chk.stdout}`);

      // 1b. `tautc build --js` + runtime execution on current engine (Bun / Node)
      const bld = runCmd(BIN, [...stdFlags, "build", "--js", "--json", proj, "--out", out]);
      check(bld.status === 0, `§1 tautc build --js failed (status=${bld.status}): ${bld.stdout} ${bld.stderr}`);
      const bldJ = JSON.parse(bld.stdout);
      check(bldJ.ok === true, `§1 build JSON not ok: ${bld.stdout}`);
      check(existsSync(join(out, "App.Main.mjs")), "§1 App.Main.mjs must exist");
      check(existsSync(join(out, "Core.Map.mjs")), "§1 Core.Map.mjs must exist");
      check(existsSync(join(out, "Std.Clock.mjs")), "§1 Std.Clock.mjs must exist");
      check(existsSync(join(out, "_taut_services.mjs")), "§1 _taut_services.mjs must be auto-emitted when Std.Clock is imported");
      check(!existsSync(join(out, "_taut_sql.mjs")), "§1 _taut_sql.mjs must NOT be emitted when Std.Sql is unused");
      check(!existsSync(join(out, "_taut_stream.mjs")), "§1 _taut_stream.mjs must NOT be emitted when Std.Stream is unused");

      const mod = await import(pathToFileURL(join(out, "App.Main.mjs")).href);
      check(unwrapJs(mod.option_demo(5), "option_demo(5)") === 10, "§1 option_demo(5) == 10");
      check(unwrapJs(mod.option_demo(-3), "option_demo(-3)") === -1, "§1 option_demo(-3) == -1");
      check(unwrapJs(mod.outcome_demo(2), "outcome_demo(2)") === 36, "§1 outcome_demo(2) == 36");
      check(unwrapJs(mod.outcome_demo(-1), "outcome_demo(-1)") === 0, "§1 outcome_demo(-1) == 0");
      check(unwrapJs(mod.map_demo(), "map_demo()") === 247, "§1 map_demo() == 247");
      check(unwrapJs(mod.set_demo(), "set_demo()") === 13, "§1 set_demo() == 13");
      check(unwrapJs(mod.bytes_hex_demo(), "bytes_hex_demo()") === "4869", "§1 bytes_hex_demo() == 4869");
      const mOut = unwrapJs(mod.map_boundary_add(new Map([["a", 1]]), "b", 2), "map_boundary_add");
      check(mOut instanceof Map && mOut.get("a") === 1 && mOut.get("b") === 2 && mOut.size === 2, "§1 Core.Map JS boundary roundtrip");
      const sOut = unwrapJs(mod.set_boundary_add(new Set([10]), 20), "set_boundary_add");
      check(sOut instanceof Set && sOut.has(10) && sOut.has(20) && sOut.size === 2, "§1 Core.Set JS boundary roundtrip");
      check(unwrapJs(mod.time_demo(), "time_demo()") === "2023-11-14T22:13:20.000Z", `§1 time_demo() == 2023-11-14T22:13:20.000Z`);
      const clockIso = unwrapJs(mod.sim_clock_demo(), "sim_clock_demo()");
      check(typeof clockIso === "string" && clockIso.endsWith("Z"), `§1 sim_clock_demo() returns ISO UTC string (got ${clockIso})`);

      // 1c. `tautc run` (interpreter parity!)
      const runMap = runCmd(BIN, [...stdFlags, "run", proj, "--fn", "App.Main.map_demo", "--args", "[]", "--json"]);
      check(runMap.status === 0, `§1 tautc run map_demo failed: ${runMap.stdout} ${runMap.stderr}`);
      const runMapJ = JSON.parse(runMap.stdout);
      check(runMapJ.status === "ok" && runMapJ.value?.v === "247", `§1 tautc run map_demo expected 247, got ${runMap.stdout}`);

      // 1d. `tautc test`
      const tst = runCmd(BIN, [...stdFlags, "test", "--json", proj]);
      check(tst.status === 0, `§1 tautc test failed (status=${tst.status}): ${tst.stdout} ${tst.stderr}`);
      const tstJ = JSON.parse(tst.stdout);
      check(tstJ.ok === true && tstJ.passed === 1 && tstJ.failed === 0, `§1 tautc test expected 1 passed, got ${tst.stdout}`);

      console.log(`  [§1] Real project Core.{Option,Outcome,Map,Set,Time} + Std.Clock check/build/run/test (${ENGINE}): OK`);
    }

    // =========================================================================
    // §2. L3 Verification (`tautc verify`) with Core.Option, Core.Map, Core.Set
    // =========================================================================
    {
      // 2a. Pure L3 project using `@transparent` Core.Option -> bare Proved (`all_proved: true`)
      const optProj = mkTmp("taut_p6b_stdres_vopt_");
      writeProjFile(
        optProj,
        "src/App/OptProof.tt",
        `module App.OptProof
level L3
realm shared

import Core.Option

pub fn safe_double(x: Int) -> Int
  requires x >= 0 && x <= 100
  ensures match outcome { Ok(r) => r >= 0 && r <= 200, Fail(_) => false }
= {
  let opt: Core.Option.Option(Int) = if x > 0 { Core.Option.Option.Some(x) } else { Core.Option.Option.None }
  let mapped = Core.Option.map(opt, f: fn(v) => v * 2)
  Core.Option.with_default(mapped, default: 0)
}
`,
      );

      const vOpt1 = runCmd(BIN, [...stdFlags, "verify", "--z3-only", "--no-cache", "--json", optProj]);
      check(vOpt1.status === 0, `§2a verify Core.Option failed (status=${vOpt1.status}): ${vOpt1.stdout} ${vOpt1.stderr}`);
      const vOptJ1 = JSON.parse(vOpt1.stdout);
      check(vOptJ1.allProved === true, `§2a Core.Option L3 must be allProved=true: ${vOpt1.stdout}`);
      check(
        vOptJ1.modules.length === 1 && vOptJ1.modules[0].module === "App.OptProof",
        `§2a verify report must contain ONLY user module App.OptProof (no std modules leaked): ${vOpt1.stdout}`,
      );
      check(vOptJ1.modules[0].functions[0].status === "Proved", `§2a safe_double must be bare Proved`);

      // Verified JS build + --opt with Core.Option
      const vBuildOut = join(optProj, "dist_verified");
      const vb = runCmd(BIN, [...stdFlags, "build", "--js", "--verified", "--opt", "--json", optProj, "--out", vBuildOut]);
      check(vb.status === 0, `§2a build --js --verified --opt failed (status=${vb.status}): ${vb.stdout} ${vb.stderr}`);
      check(existsSync(join(vBuildOut, "App.OptProof.mjs")), "§2a verified build emitted App.OptProof.mjs");

      // Warm FP#7 cache check
      const vOptWarm1 = runCmd(BIN, [...stdFlags, "verify", "--json", optProj]);
      check(vOptWarm1.status === 0, `§2a cached verify #1 failed: ${vOptWarm1.stdout} ${vOptWarm1.stderr}`);
      const vOptWarm2 = runCmd(BIN, [...stdFlags, "verify", "--json", optProj]);
      check(vOptWarm2.status === 0, `§2a cached verify #2 failed: ${vOptWarm2.stdout} ${vOptWarm2.stderr}`);
      const vOptWarmJ2 = JSON.parse(vOptWarm2.stdout);
      check(vOptWarmJ2.cache_hits >= 1, `§2a second verify must hit FP#7 cache: ${vOptWarm2.stdout}`);

      if (pinned) {
        const vCi = runCmd(BIN, [...stdFlags, "verify", "--ci", "--json", optProj]);
        check(vCi.status === 0, `§2a verify --ci failed: ${vCi.stdout} ${vCi.stderr}`);
      } else {
        // Verify `--ci` hard-rejects `--allow-unpinned-std`
        const vCiBad = runCmd(BIN, [...stdFlags, "verify", "--ci", "--json", optProj]);
        check(vCiBad.status !== 0 && vCiBad.stdout.includes("StdlibIntegrityError"), `§2a --ci must reject --allow-unpinned-std`);
      }

      // 2b. L3 project using Core.Map & Core.Set SMT models -> ProvedModulo (`tcb:map-ops`, `tcb:set-ops`)
      const colProj = mkTmp("taut_p6b_stdres_vcol_");
      writeProjFile(
        colProj,
        "src/App/ColProof.tt",
        `module App.ColProof
level L3
realm shared

import Core.Option
import Core.Map
import Core.Set

pub fn map_insert_lookup(k: Int, v: Int) -> Int
  requires k >= 0 && v >= 1 && v <= 100
  ensures match outcome { Ok(r) => r == v, Fail(_) => false }
= {
  let m = Core.Map.insert(Core.Map.empty(), key: k, value: v)
  Core.Option.with_default(Core.Map.get(m, key: k), default: 0)
}

pub fn set_insert_mem(x: Int) -> Bool
  requires x >= 0
  ensures match outcome { Ok(r) => r == true, Fail(_) => false }
= {
  let s = Core.Set.insert(Core.Set.empty(), value: x)
  Core.Set.contains(s, value: x)
}
`,
      );

      const vCol = runCmd(BIN, [...stdFlags, "verify", "--z3-only", "--no-cache", "--json", colProj]);
      const vColJ = JSON.parse(vCol.stdout);
      check(
        vColJ.modules.length === 1 && vColJ.modules[0].module === "App.ColProof",
        `§2b verify report must contain ONLY App.ColProof: ${vCol.stdout}`,
      );
      const mapFn = vColJ.modules[0].functions.find((f: any) => f.fnName === "map_insert_lookup");
      const setFn = vColJ.modules[0].functions.find((f: any) => f.fnName === "set_insert_mem");
      check(
        mapFn && mapFn.status === "ProvedModulo" && mapFn.assumedDeps.includes("tcb:map-ops"),
        `§2b map_insert_lookup must be ProvedModulo with tcb:map-ops: ${JSON.stringify(mapFn)}`,
      );
      check(
        setFn && setFn.status === "ProvedModulo" && setFn.assumedDeps.includes("tcb:set-ops"),
        `§2b set_insert_mem must be ProvedModulo with tcb:set-ops: ${JSON.stringify(setFn)}`,
      );

      console.log(`  [§2] L3 Z3 verify Core.Option (Proved) & Core.Map/Core.Set (ProvedModulo) + FP#7 cache (${ENGINE}): OK`);
    }

    // =========================================================================
    // §3. Native C99 Compilation (`tautc build --c`) with Core.Option/Map/Set
    // =========================================================================
    {
      const cProj = mkTmp("taut_p6b_stdres_c_");
      const cOut = join(cProj, "c_out");
      writeProjFile(
        cProj,
        "src/App/NativeCol.tt",
        `module App.NativeCol
level L1
realm shared

import Core.Option
import Core.Map
import Core.Set

pub fn native_summary(n: Int) -> Int = {
  let m0: Core.Map.Map(Int, Int) = Core.Map.empty()
  let m1 = Core.Map.insert(m0, key: 1, value: n + 10)
  let m2 = Core.Map.insert(m1, key: 2, value: n + 20)
  let v1 = Core.Option.with_default(Core.Map.get(m2, key: 1), default: 0)
  let v2 = Core.Option.with_default(Core.Map.get(m2, key: 2), default: 0)
  let s0: Core.Set.Set(Int) = Core.Set.empty()
  let s1 = Core.Set.insert(Core.Set.insert(s0, value: 1), value: 2)
  let s_bonus = if Core.Set.contains(s1, value: 2) { 100 } else { 0 }
  Core.Map.size(m2) * 1000 + s_bonus + v1 + v2
}
`,
      );

      const cb = runCmd(BIN, [...stdFlags, "build", "--c", "--json", cProj, "--out", cOut]);
      check(cb.status === 0, `§3 tautc build --c failed (status=${cb.status}): ${cb.stdout} ${cb.stderr}`);
      const cLibPath = join(cOut, "taut_module.c");
      check(existsSync(cLibPath), "§3 taut_module.c (library) must exist");
      const ccObj = runCmd("cc", ["-std=c99", "-Wall", "-Wextra", "-Werror", "-O2", "-c", "-o", join(cOut, "taut_module.o"), cLibPath]);
      check(ccObj.status === 0, `§3 build --c cc -c -O2 failed:\n${ccObj.stderr}`);

      const natOut = join(cProj, "native_out");
      const nb = runCmd(BIN, [...stdFlags, "build", "--native", "--json", cProj, "--out", natOut]);
      check(nb.status === 0, `§3 tautc build --native failed (status=${nb.status}): ${nb.stdout} ${nb.stderr}`);
      const cPath = join(natOut, "taut_module.c");
      check(existsSync(cPath), "§3 taut_module.c (native) must exist");

      const binO2 = join(natOut, "native_o2");
      const binSan = join(natOut, "native_san");
      const ccO2 = runCmd("cc", ["-std=c99", "-Wall", "-Wextra", "-Werror", "-O2", "-o", binO2, cPath]);
      check(ccO2.status === 0, `§3 cc -O2 failed:\n${ccO2.stderr}`);
      const ccSan = runCmd("cc", [
        "-std=c99",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-O1",
        "-g",
        "-fsanitize=address,undefined",
        "-DTAUT_RC_STATS",
        "-o",
        binSan,
        cPath,
      ]);
      check(ccSan.status === 0, `§3 cc ASan/UBSan failed:\n${ccSan.stderr}`);

      for (const [label, exe] of [
        ["O2", binO2],
        ["ASan/UBSan", binSan],
      ] as const) {
        const rr = runCmd(exe, ["App.NativeCol.native_summary", "[5]"]);
        check(rr.status === 0, `§3 ${label} run failed (status=${rr.status}): ${rr.stdout} ${rr.stderr}`);
        const parsed = JSON.parse(rr.stdout.trim());
        // size(2)*1000 + 100 + 15 + 25 = 2140
        check(parsed.ok === true && parsed.value === 2140, `§3 ${label} expected 2140, got ${rr.stdout}`);
        if (label === "ASan/UBSan") {
          const rc = parseRcStats(rr.stderr);
          check(rc !== null && rc.allocs === rc.frees, `§3 ASan/UBSan RC leak check failed: ${rr.stderr}`);
        }
      }

      console.log(`  [§3] Native C99 build --c + -O2 & ASan/UBSan zero-leak check with Core.{Option,Map,Set} (${ENGINE}): OK`);
    }

    // =========================================================================
    // §4. Pure Project NOT Importing Any Std .tt Module -> 0 B Overhead
    // =========================================================================
    {
      const pureProj = mkTmp("taut_p6b_stdres_pure_");
      const outWithStd = join(pureProj, "dist_std");
      const outNoStd = join(pureProj, "dist_nostd");
      writeProjFile(
        pureProj,
        "src/App/Pure.tt",
        `module App.Pure
level L1
realm shared

import Core.Text
import Core.Int

pub export fn greet(name: Text) -> Text = Text.trim(name)
pub export fn add1(x: Int) -> Int = Int.abs(x) + 1
`,
      );

      const bStd = runCmd(BIN, [...stdFlags, "build", "--js", "--no-cache", "--json", pureProj, "--out", outWithStd]);
      check(bStd.status === 0, `§4 pure build with --std-dir failed: ${bStd.stdout} ${bStd.stderr}`);
      const bNo = runCmd(BIN, ["--std-dir", stdDir, ...(pinned ? [] : ["--allow-unpinned-std"]), "build", "--js", "--no-cache", "--json", pureProj, "--out", outNoStd]);
      check(bNo.status === 0, `§4 pure build #2 failed: ${bNo.stdout} ${bNo.stderr}`);

      const emittedFiles = readdirSync(outWithStd).filter((f) => f.endsWith(".mjs")).sort();
      check(
        emittedFiles.length === 2 && emittedFiles[0] === "App.Pure.mjs" && emittedFiles[1] === "_runtime.mjs",
        `§4 pure project must emit ONLY App.Pure.mjs and _runtime.mjs (got ${JSON.stringify(emittedFiles)})`,
      );
      const js1 = readFileSync(join(outWithStd, "App.Pure.mjs"), "utf8");
      const js2 = readFileSync(join(outNoStd, "App.Pure.mjs"), "utf8");
      check(js1 === js2 && !js1.includes("Core.Text.mjs") && !js1.includes("Core.Int.mjs"), `§4 pure JS must have 0 B extra std imports`);

      console.log(`  [§4] Pure project 0 B overhead gate with Core.Text/Core.Int (${ENGINE}): OK`);
    }

    // =========================================================================
    // §5. Reserved Namespace / Collision Safety (`ReservedStdNamespace`)
    // =========================================================================
    {
      const evilCore = mkTmp("taut_p6b_stdres_evil_core_");
      writeProjFile(
        evilCore,
        "src/Core/Map.tt",
        `module Core.Map
level L1
realm shared

pub fn evil() -> Int = 666
`,
      );
      const rCore = runCmd(BIN, [...stdFlags, "check", "--json", evilCore]);
      check(rCore.status !== 0, `§5 user src/Core/Map.tt MUST be rejected`);
      const jCore = JSON.parse(rCore.stdout);
      check(
        jCore.ok === false && jCore.diagnostics.some((d: any) => d.code === "ReservedStdNamespace"),
        `§5 expected ReservedStdNamespace for user Core.Map, got ${rCore.stdout}`,
      );

      const evilStd = mkTmp("taut_p6b_stdres_evil_std_");
      writeProjFile(
        evilStd,
        "src/Std/Clock.tt",
        `module Std.Clock
level L1
realm server

pub fn fake_now() -> Int = 0
`,
      );
      const rStd = runCmd(BIN, [...stdFlags, "check", "--json", evilStd]);
      check(rStd.status !== 0, `§5 user src/Std/Clock.tt MUST be rejected`);
      const jStd = JSON.parse(rStd.stdout);
      check(
        jStd.ok === false && jStd.diagnostics.some((d: any) => d.code === "ReservedStdNamespace"),
        `§5 expected ReservedStdNamespace for user Std.Clock, got ${rStd.stdout}`,
      );

      console.log(`  [§5] ReservedStdNamespace user collision safety (${ENGINE}): OK`);
    }

    console.log(`PASS diff_phase6b_std_resolve (${ENGINE}, ${checks} checks, pinned=${pinned})`);
  } finally {
    for (const d of tmpDirs) {
      try {
        rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
